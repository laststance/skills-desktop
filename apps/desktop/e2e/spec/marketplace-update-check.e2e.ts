import { mkdtempSync, realpathSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

import { test, expect } from '@playwright/test'

import { launchIsolatedElectron } from '../fixtures/electron-app'

const REPO = 'matrix/repo'
const NAMES = ['alpha-skill', 'beta-skill']

interface FixtureEntry {
  path: string
  type: 'file' | 'directory'
  mode: number
  content?: Buffer
}

function writeOctalField(
  block: Buffer,
  value: number,
  offset: number,
  length: number,
): void {
  const octal = value.toString(8).padStart(length - 1, '0')
  block.write(octal, offset, length - 1, 'ascii')
  block[offset + length - 1] = 0
}

function tarHeader(entry: FixtureEntry): Buffer {
  const block = Buffer.alloc(512)
  const size = entry.type === 'file' ? (entry.content?.length ?? 0) : 0
  block.write(entry.path, 0, Math.min(entry.path.length, 100), 'ascii')
  writeOctalField(block, entry.mode, 100, 8)
  writeOctalField(block, 0, 108, 8)
  writeOctalField(block, 0, 116, 8)
  writeOctalField(block, size, 124, 12)
  writeOctalField(block, 1700000000, 136, 12)
  for (let i = 148; i < 156; i++) block[i] = 0x20
  block.write(entry.type === 'directory' ? '5' : '0', 156, 1, 'ascii')
  block.write('ustar', 257, 'ascii')
  block.write('00', 263, 'ascii')
  const checksum = block.reduce((sum, byte) => sum + byte, 0)
  block.write(checksum.toString(8).padStart(6, '0'), 148, 'ascii')
  block[154] = 0
  block[155] = 0x20
  return block
}

function fileEntry(path: string, content: string): FixtureEntry {
  return { path, type: 'file', mode: 0o644, content: Buffer.from(content) }
}

function dirEntry(path: string): FixtureEntry {
  return { path, type: 'directory', mode: 0o755 }
}

function tarball(version: 'v1' | 'v2' | 'v3'): Buffer {
  const entries: FixtureEntry[] = [dirEntry('skills')]
  for (const name of NAMES) {
    entries.push(dirEntry(`skills/${name}`))
    entries.push(
      fileEntry(
        `skills/${name}/SKILL.md`,
        `---\nname: ${name}\ndescription: fixture ${version}\n---\n\n${version}\n`,
      ),
    )
  }
  const chunks: Buffer[] = []
  for (const entry of entries.map((entry) => ({
    ...entry,
    path: `repo-main/${entry.path}`,
  }))) {
    chunks.push(tarHeader(entry))
    if (entry.type === 'file' && entry.content) {
      chunks.push(entry.content)
      const padding = (512 - (entry.content.length % 512)) % 512
      if (padding > 0) chunks.push(Buffer.alloc(padding))
    }
  }
  chunks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(chunks))
}

async function startServer() {
  const routes = new Map<string, Buffer | string>()
  const server: Server = createServer((req, res) => {
    const body = req.url ? routes.get(req.url) : undefined
    if (body === undefined) {
      res.writeHead(404).end('not found')
      return
    }
    res.writeHead(200).end(body)
  })
  return new Promise<{
    server: Server
    baseUrl: string
    route: (version: 'v1' | 'v2' | 'v3') => void
  }>((resolveServer) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      resolveServer({
        server,
        baseUrl: `http://127.0.0.1:${port}`,
        route: (version) => {
          routes.set(
            `/repos/${REPO}`,
            JSON.stringify({ default_branch: 'main' }),
          )
          routes.set(`/${REPO}/tar.gz/main`, tarball(version))
        },
      })
    })
  })
}

test('Marketplace checks updates without mutating files, then applies Update all', async ({
  browserName,
}, testInfo) => {
  // Arrange — install v1 from a loopback GitHub fixture, then move upstream to v2.
  // Playwright requires a destructured fixture object even though this spec
  // launches Electron itself; browserName is the cheapest built-in fixture.
  void browserName
  test.setTimeout(30_000)
  const fixture = await startServer()
  const home = realpathSync(
    mkdtempSync(join(tmpdir(), 'skills-desktop-update-visual-')),
  )
  fixture.route('v1')
  const app = await launchIsolatedElectron(home, {
    SKILLS_MANAGER_GITHUB_API_URL: fixture.baseUrl,
    SKILLS_MANAGER_CODELOAD_URL: fixture.baseUrl,
    SKILLS_API_URL: fixture.baseUrl,
    XDG_STATE_HOME: join(home, 'qa-state'),
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    const install = await page.evaluate(async () => {
      return window.electron.skillsCli.install({
        repo: 'matrix/repo',
        global: true,
        agents: [],
        skills: ['alpha-skill', 'beta-skill'],
      })
    })
    expect(install.success, install.userMessage).toBe(true)
    const lockPath = join(home, 'qa-state', 'skills', '.skill-lock.json')
    const lockBeforeCheck = await readFile(lockPath, 'utf8')
    fixture.route('v2')
    await page.getByRole('tab', { name: 'Marketplace' }).click()
    await page.getByRole('button', { name: 'Check for updates' }).click()
    const dialog = page.getByRole('dialog', { name: 'Skill updates' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('alpha-skill')).toBeVisible({
      timeout: 10_000,
    })
    await expect(dialog.getByText('beta-skill')).toBeVisible()
    await expect(dialog.getByText('Update available').first()).toBeVisible()
    await expect(
      dialog.getByRole('button', { name: 'Update all (2)' }),
    ).toBeVisible()
    await dialog.screenshot({
      path: testInfo.outputPath('update-ui-modal.png'),
    })
    expect(await readFile(lockPath, 'utf8')).toBe(lockBeforeCheck)
    for (const name of NAMES) {
      expect(
        await readFile(
          join(home, '.agents', 'skills', name, 'SKILL.md'),
          'utf8',
        ),
      ).toContain('v1')
    }

    // Upstream moves again between inspection and acceptance. The mutation must
    // re-resolve upstream instead of applying the stale v2 bytes the check saw.
    fixture.route('v3')

    // Act — the user accepts every available update after inspecting the dry-run outcome.
    await dialog.getByRole('button', { name: 'Update all (2)' }).click()

    // Assert — the dialog closes on success and both canonical copies reach v3.
    await expect(dialog).toHaveCount(0, { timeout: 10_000 })
    for (const name of NAMES) {
      expect(
        await readFile(
          join(home, '.agents', 'skills', name, 'SKILL.md'),
          'utf8',
        ),
      ).toContain('v3')
    }
  } finally {
    await app.close()
    fixture.server.close()
    await rm(home, { recursive: true, force: true })
  }
})
