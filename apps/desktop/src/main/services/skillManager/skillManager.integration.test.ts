import { spawn } from 'node:child_process'
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'

/**
 * Real-filesystem, real-HTTP integration tests for the skill manager. The
 * fixture repo travels as a gzip tarball built in-test — the same bytes
 * layout codeload serves — through a loopback HTTP server standing in for
 * api.github.com and codeload.github.com. Nothing is mocked except homedir,
 * so every assertion reads the real install: file bytes, symlink targets,
 * and the lock JSON the `npx skills` CLI must keep understanding.
 *
 * The alpha-skill fixture reproduces — byte for byte — a tree whose
 * `skillFolderHash` the REAL CLI (v1.7.4) computed as
 * `86c7d60fd8a19f54b7ca7f33887bd232eb21d1dc0c919dd5a9aeaf52eb22422b`
 * (captured from a lock the CLI itself wrote). That hard-coded hex is the
 * byte-compat pin: if the port's hashing diverges from the CLI, it fails.
 */

// Stamped synchronously at module load: `main/constants` computes SOURCE_DIR
// from homedir() at import time, so the mock has to exist before that import.
const sharedHome = realpathSync(
  mkdtempSync(join(tmpdir(), 'skill-manager-it-')),
)
const sourceDir = join(sharedHome, '.agents', 'skills')
const lockPath = join(sharedHome, '.agents', '.skill-lock.json')

vi.mock('node:os', async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  const actual = await vi.importActual<typeof import('node:os')>('node:os')
  return { ...actual, homedir: () => sharedHome }
})

// `main/constants` imports from the bare `'os'` specifier — both need mocking.
vi.mock('os', async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  const actual = await vi.importActual<typeof import('os')>('os')
  return { ...actual, homedir: () => sharedHome }
})

const managerModule = import('./index')

// ── Fixture bytes ────────────────────────────────────────────────────────
// Byte-identical to the tree the real CLI hashed for the compat pin above.

const ALPHA_SKILL_MD =
  '---\n' +
  'name: alpha-skill\n' +
  'description: Alpha test skill for hash compat\n' +
  '---\n' +
  '\n' +
  '# Alpha\n' +
  'Body text here.\n'
const ALPHA_RUN_SH = 'echo hello\n'
const ALPHA_DATA_BIN = Buffer.from([
  0x62, 0x69, 0x6e, 0x61, 0x72, 0x79, 0x00, 0x01, 0x02, 0x20, 0x62, 0x79, 0x74,
  0x65, 0x73,
])
const ALPHA_NOISE_JS = 'noise'

/** Hash the real CLI wrote for exactly this tree — the byte-compat pin. */
const ALPHA_CLI_HASH =
  '86c7d60fd8a19f54b7ca7f33887bd232eb21d1dc0c919dd5a9aeaf52eb22422b'

/**
 * Git tree SHA-1 of the alpha fixture's tracked payload, verified with real
 * git. `node_modules` is outside the payload just as it is in the CLI's
 * content hash, and codeload archives normally do not carry it either.
 */
const ALPHA_LEGACY_TREE_HASH = '8b8a498380ec870465908196ca4350aa11ed7fc1'

const BETA_SKILL_MD =
  '---\n' +
  'name: Beta Skill\n' +
  'description: Beta test skill with spaces\n' +
  '---\n' +
  '\n' +
  '# Beta\n'

// ── Minimal ustar writer ─────────────────────────────────────────────────
// Correct checksums and padding, because the point is that the reader sees
// exactly what codeload would emit. Names stay under 100 bytes so no prefix
// or pax extension is needed; those paths are covered by unit tests instead.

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
  // The checksum field participates in the checksum as spaces.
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

function buildTar(entries: FixtureEntry[]): Buffer {
  const chunks: Buffer[] = []
  for (const entry of entries) {
    chunks.push(tarHeader(entry))
    if (entry.type === 'file' && entry.content) {
      chunks.push(entry.content)
      const padding = (512 - (entry.content.length % 512)) % 512
      if (padding > 0) chunks.push(Buffer.alloc(padding))
    }
  }
  // Two zero blocks end the archive.
  chunks.push(Buffer.alloc(1024))
  return Buffer.concat(chunks)
}

/**
 * Gzip a fixture tree the way codeload wraps it: everything under a single
 * top-level `<repo>-<ref>/` directory.
 */
function buildRepoTarball(entries: FixtureEntry[]): Buffer {
  const wrapped: FixtureEntry[] = entries.map((entry) => ({
    ...entry,
    path: `repo-main/${entry.path}`,
  }))
  return gzipSync(buildTar(wrapped))
}

function fileEntry(
  path: string,
  content: string | Buffer,
  mode = 0o644,
): FixtureEntry {
  return {
    path,
    type: 'file',
    mode,
    content:
      typeof content === 'string' ? Buffer.from(content, 'utf-8') : content,
  }
}

function dirEntry(path: string, mode = 0o755): FixtureEntry {
  return { path, type: 'directory', mode }
}

/** The alpha fixture tree, repo-relative, byte-identical to the CLI pin. */
function alphaFixtureEntries(): FixtureEntry[] {
  return [
    dirEntry('skills'),
    dirEntry('skills/alpha-skill'),
    fileEntry('skills/alpha-skill/SKILL.md', ALPHA_SKILL_MD),
    dirEntry('skills/alpha-skill/scripts'),
    fileEntry('skills/alpha-skill/scripts/run.sh', ALPHA_RUN_SH, 0o755),
    fileEntry('skills/alpha-skill/data.bin', ALPHA_DATA_BIN),
    dirEntry('skills/alpha-skill/node_modules'),
    dirEntry('skills/alpha-skill/node_modules/ignored'),
    fileEntry('skills/alpha-skill/node_modules/ignored/x.js', ALPHA_NOISE_JS),
  ]
}

function betaFixtureEntries(): FixtureEntry[] {
  return [
    dirEntry('skills'),
    dirEntry('skills/beta-skill'),
    fileEntry('skills/beta-skill/SKILL.md', BETA_SKILL_MD),
  ]
}

// ── Loopback GitHub fixture server ───────────────────────────────────────

interface FixtureRoute {
  status: number
  body: Buffer | string
  contentType?: string
  /** Extra response headers, e.g. a lying content-length. */
  headers?: Record<string, string>
  /** Raw chunks written without a content-length — forces chunked encoding. */
  chunks?: Buffer[]
  /** Never respond at all — the client only escapes via its own abort. */
  hang?: boolean
}

interface FixtureServer {
  server: Server
  baseUrl: string
  /** Per-test route table; first match wins. */
  routes: Map<string, FixtureRoute>
}

async function startFixtureServer(): Promise<FixtureServer> {
  const routes = new Map<string, FixtureRoute>()
  const server = createServer((req, res) => {
    const route = req.url ? routes.get(req.url) : undefined
    if (!route) {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('not found')
      return
    }
    // A hanging route leaves the socket open so the test can abort mid-fetch.
    if (route.hang) return
    res.writeHead(route.status, {
      'content-type': route.contentType ?? 'application/octet-stream',
      ...route.headers,
    })
    if (route.chunks) {
      // No content-length header: Node falls back to chunked encoding, which
      // is exactly the lying-server shape the stream cap exists for.
      for (const chunk of route.chunks) res.write(chunk)
      res.end()
      return
    }
    res.end(route.body)
  })
  return new Promise<FixtureServer>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      resolve({ server, baseUrl: `http://127.0.0.1:${port}`, routes })
    })
  })
}

let fixture: FixtureServer

beforeAll(async () => {
  fixture = await startFixtureServer()
  vi.stubEnv('SKILLS_MANAGER_GITHUB_API_URL', fixture.baseUrl)
  vi.stubEnv('SKILLS_MANAGER_CODELOAD_URL', fixture.baseUrl)
  vi.stubEnv('SKILLS_API_URL', fixture.baseUrl)
})

afterAll(async () => {
  await new Promise((resolve) => fixture.server.close(resolve))
  await rm(sharedHome, { recursive: true, force: true })
})

beforeEach(async () => {
  fixture.routes.clear()
  await rm(join(sharedHome, '.agents'), { recursive: true, force: true })
  await rm(join(sharedHome, '.claude'), { recursive: true, force: true })
  await rm(join(sharedHome, '.cursor'), { recursive: true, force: true })
  await rm(join(sharedHome, '.gemini'), { recursive: true, force: true })
  await rm(join(sharedHome, 'local-source'), { recursive: true, force: true })
  await mkdir(sourceDir, { recursive: true })
  delete process.env.XDG_STATE_HOME
  // `.claude` resolution honors CLAUDE_CONFIG_DIR; pin it inside the sandbox
  // so a developer machine's own setting can never leak into the assertions.
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(sharedHome, '.claude'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  // vi.unstubAllEnvs drops the beforeAll stubs too — restore the server seams.
  vi.stubEnv('SKILLS_MANAGER_GITHUB_API_URL', fixture.baseUrl)
  vi.stubEnv('SKILLS_MANAGER_CODELOAD_URL', fixture.baseUrl)
  vi.stubEnv('SKILLS_API_URL', fixture.baseUrl)
  delete process.env.XDG_STATE_HOME
})

/**
 * Route one repo fixture the way GitHub would answer it: metadata on the API
 * path, the gzip tarball on the codeload path.
 * @param ownerRepo - `owner/repo` slug the install will request.
 * @param entries - Repo-relative fixture entries.
 */
function routeRepo(ownerRepo: string, entries: FixtureEntry[]): void {
  fixture.routes.set(`/repos/${ownerRepo}`, {
    status: 200,
    body: JSON.stringify({ default_branch: 'main' }),
    contentType: 'application/json',
  })
  fixture.routes.set(`/${ownerRepo}/tar.gz/main`, {
    status: 200,
    body: buildRepoTarball(entries),
  })
}

/** Route the recursive git-tree API for legacy 40-hex lock hashes. */
function routeRepoTree(
  ownerRepo: string,
  folderPath: string,
  treeSha: string,
  rootSha = 'c'.repeat(40),
): void {
  fixture.routes.set(`/repos/${ownerRepo}/git/trees/main?recursive=1`, {
    status: 200,
    body: JSON.stringify({
      sha: rootSha,
      tree: [{ path: folderPath, type: 'tree', sha: treeSha }],
      truncated: false,
    }),
    contentType: 'application/json',
  })
}

/** Read and parse the global lock straight off disk. */
async function readLock(): Promise<{
  version: number
  skills: Record<string, Record<string, unknown>>
  [extra: string]: unknown
}> {
  return JSON.parse(await readFile(lockPath, 'utf-8'))
}

describe('install from a GitHub tarball', () => {
  test('installs a single skill with canonical copy, relative symlink, and a CLI-compatible lock entry', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })

    // Assert — outcome reports verified success
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([{ name: 'alpha-skill', success: true }])

    // Assert — canonical copy carries the real bytes, including the binary
    // file verbatim and the executable bit on the script.
    const canonicalDir = join(sourceDir, 'alpha-skill')
    expect(await readFile(join(canonicalDir, 'SKILL.md'), 'utf-8')).toBe(
      ALPHA_SKILL_MD,
    )
    expect(await readFile(join(canonicalDir, 'data.bin'))).toEqual(
      ALPHA_DATA_BIN,
    )
    const scriptStat = await stat(join(canonicalDir, 'scripts', 'run.sh'))
    expect(scriptStat.mode & 0o111).not.toBe(0)

    // Assert — the agent slot is a symlink whose target is the RELATIVE path
    // back to the canonical copy, exactly what the CLI writes.
    const linkPath = join(sharedHome, '.claude', 'skills', 'alpha-skill')
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true)
    expect(await readlink(linkPath)).toBe(
      join('..', '..', '.agents', 'skills', 'alpha-skill'),
    )

    // Assert — the lock entry is field-for-field what the CLI writes, with
    // the hard-coded hash the real CLI computed for this tree.
    const lock = await readLock()
    expect(lock.version).toBe(3)
    expect(lock.dismissed).toEqual({})
    const entry = lock.skills['alpha-skill']
    expect(entry.source).toBe('acme/skills')
    expect(entry.sourceType).toBe('github')
    expect(entry.sourceUrl).toBe('https://github.com/acme/skills.git')
    expect(entry.skillPath).toBe('skills/alpha-skill/SKILL.md')
    expect(entry.skillFolderHash).toBe(ALPHA_CLI_HASH)
    expect(entry.ref).toBeUndefined()
    expect(typeof entry.installedAt).toBe('string')
    expect(typeof entry.updatedAt).toBe('string')
  })

  test('keeps node_modules noise out of the hash but copies it into the canonical tree', async () => {
    // Arrange — the fixture ships node_modules/ignored/x.js. The CLI's hash
    // skips node_modules content (the compat pin above only matches because
    // it does), while the copy exclusions do not list it.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: [],
    })

    // Assert
    expect(outcome.success).toBe(true)
    expect(
      await readFile(
        join(sourceDir, 'alpha-skill', 'node_modules', 'ignored', 'x.js'),
        'utf-8',
      ),
    ).toBe('noise')
    const lock = await readLock()
    expect(lock.skills['alpha-skill'].skillFolderHash).toBe(ALPHA_CLI_HASH)
  })

  test('installs only the filtered skill out of a multi-skill repo', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', [
      ...alphaFixtureEntries(),
      ...betaFixtureEntries(),
    ])

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      skillNames: ['Beta Skill'],
      agents: [],
    })

    // Assert — the raw name keys the lock while the directory is sanitized.
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([{ name: 'Beta Skill', success: true }])
    expect(
      await readFile(join(sourceDir, 'beta-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(BETA_SKILL_MD)
    const lock = await readLock()
    expect(Object.keys(lock.skills)).toEqual(['Beta Skill'])
    await expect(stat(join(sourceDir, 'alpha-skill'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  test('matches the skill filter case-insensitively like the CLI does', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      skillNames: ['ALPHA-SKILL'],
      agents: [],
    })

    // Assert
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([{ name: 'alpha-skill', success: true }])
  })

  test('fails with the available names when the filter matches nothing', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', [
      ...alphaFixtureEntries(),
      ...betaFixtureEntries(),
    ])

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      skillNames: ['no-such-skill'],
      agents: [],
    })

    // Assert — nothing touches disk, and the user sees what they could have picked.
    expect(outcome.success).toBe(false)
    expect(outcome.userMessage).toBe(
      'No matching skills found. Available in this source: Beta Skill, alpha-skill',
    )
    await expect(stat(lockPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('applies the @skill fragment carried by the source string itself', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', [
      ...alphaFixtureEntries(),
      ...betaFixtureEntries(),
    ])

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills@beta skill',
      agents: [],
    })

    // Assert
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([{ name: 'Beta Skill', success: true }])
  })

  test('records a user-pinned ref in the lock entry and fetches that ref', async () => {
    // Arrange — only the pinned ref is routed, so a wrong ref fetch 404s.
    const { skillManager } = await managerModule
    fixture.routes.set('/repos/acme/skills', {
      status: 200,
      body: JSON.stringify({ default_branch: 'main' }),
      contentType: 'application/json',
    })
    fixture.routes.set('/acme/skills/tar.gz/v1.2.3', {
      status: 200,
      body: buildRepoTarball(alphaFixtureEntries()),
    })

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills#v1.2.3',
      agents: [],
    })

    // Assert
    expect(outcome.success).toBe(true)
    const lock = await readLock()
    expect(lock.skills['alpha-skill'].ref).toBe('v1.2.3')
  })

  test('scopes discovery to the subpath carried by a tree URL', async () => {
    // Arrange — alpha lives outside the scoped subpath and must not install.
    const { skillManager } = await managerModule
    const entries = [
      dirEntry('plugins'),
      dirEntry('plugins/beta'),
      fileEntry('plugins/beta/SKILL.md', BETA_SKILL_MD),
      ...alphaFixtureEntries(),
    ]
    routeRepo('acme/skills', entries)

    // Act
    const outcome = await skillManager.install({
      source: 'https://github.com/acme/skills/tree/main/plugins/beta',
      agents: [],
    })

    // Assert
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([{ name: 'Beta Skill', success: true }])
    const lock = await readLock()
    // The SKILL.md path is still repo-relative — update checks depend on it.
    expect(lock.skills['Beta Skill'].skillPath).toBe('plugins/beta/SKILL.md')
  })

  test('refuses to install over a real folder in an agent slot and writes nothing', async () => {
    // Arrange — the user's own copy sits where the link would go. The CLI
    // deletes it; the app must not, because nothing could bring it back.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    const occupiedDir = join(sharedHome, '.claude', 'skills', 'alpha-skill')
    await mkdir(occupiedDir, { recursive: true })
    await writeFile(join(occupiedDir, 'MINE.md'), 'my own notes\n', 'utf-8')

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })

    // Assert
    const userMessage = `"alpha-skill" could not be installed: ${occupiedDir} is a real file or folder, and installing would delete it. Move or delete it, then install again.`
    expect(outcome).toEqual({
      success: false,
      results: [{ name: 'alpha-skill', success: false, userMessage }],
      userMessage,
    })
    expect(await readFile(join(occupiedDir, 'MINE.md'), 'utf-8')).toBe(
      'my own notes\n',
    )
    await expect(lstat(join(sourceDir, 'alpha-skill'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await expect(lstat(lockPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('installs over a slot again once the user has moved their folder away', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    const slot = join(sharedHome, '.claude', 'skills', 'alpha-skill')
    await mkdir(slot, { recursive: true })
    const refused = await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })
    await rm(slot, { recursive: true })

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })

    // Assert
    expect(refused.success).toBe(false)
    expect(outcome.success).toBe(true)
    expect((await lstat(slot)).isSymbolicLink()).toBe(true)
  })

  test('keeps the shared copy intact when the picked agent folder is a link to the shared source', async () => {
    // Arrange — `~/.claude/skills` is another name for `~/.agents/skills`, so
    // the slot IS the shared copy. Linking there would replace it with itself.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await mkdir(join(sharedHome, '.claude'), { recursive: true })
    await symlink(sourceDir, join(sharedHome, '.claude', 'skills'))
    await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })

    // Act — a reinstall meets the shared copy through the agent folder.
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })

    // Assert
    expect(outcome).toEqual({
      success: true,
      results: [{ name: 'alpha-skill', success: true }],
    })
    expect((await lstat(join(sourceDir, 'alpha-skill'))).isDirectory()).toBe(
      true,
    )
    expect(
      await readFile(
        join(sharedHome, '.claude', 'skills', 'alpha-skill', 'SKILL.md'),
        'utf-8',
      ),
    ).toBe(ALPHA_SKILL_MD)
  })

  test('installs for the first time through an agent folder linked to the not yet existing shared source', async () => {
    // Arrange — a dotfiles setup made the link before any skill was installed.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await rm(sourceDir, { recursive: true })
    await mkdir(join(sharedHome, '.claude'), { recursive: true })
    await symlink(sourceDir, join(sharedHome, '.claude', 'skills'))

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })

    // Assert
    expect(outcome).toEqual({
      success: true,
      results: [{ name: 'alpha-skill', success: true }],
    })
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(ALPHA_SKILL_MD)
  })

  test('fails when the link from the agent folder to the shared source is replaced during the install', async () => {
    // Arrange — the agent folder is another name for the shared source, so it
    // needs no link of its own, until something turns it into a plain folder.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    const claudeSkills = join(sharedHome, '.claude', 'skills')
    await mkdir(join(sharedHome, '.claude'), { recursive: true })
    await symlink(sourceDir, claudeSkills)

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
      onProgress: ({ phase }) => {
        if (phase !== 'linking') return
        rmSync(claudeSkills)
        mkdirSync(claudeSkills)
      },
    })

    // Assert — Claude Code cannot see the skill, so this is no success.
    expect(outcome.success).toBe(false)
    expect(outcome.results[0].userMessage).toContain(
      `Install verification failed; missing: ${join(claudeSkills, 'alpha-skill')}`,
    )
  })

  test('wipes stale files out of the canonical tree on reinstall and keeps installedAt', async () => {
    // Arrange — v1 ships a file the v2 fixture drops.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', [
      ...alphaFixtureEntries(),
      fileEntry('skills/alpha-skill/ONLY-IN-V1.md', 'v1 only\n'),
    ])
    const first = await skillManager.install({
      source: 'acme/skills',
      agents: [],
    })
    expect(first.success).toBe(true)
    const firstLock = await readLock()
    const firstInstalledAt = firstLock.skills['alpha-skill'].installedAt

    // Act — reinstall the same source without the extra file.
    routeRepo('acme/skills', alphaFixtureEntries())
    const second = await skillManager.install({
      source: 'acme/skills',
      agents: [],
    })

    // Assert
    expect(second.success).toBe(true)
    await expect(
      stat(join(sourceDir, 'alpha-skill', 'ONLY-IN-V1.md')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
    const lock = await readLock()
    // The CLI preserves installedAt across reinstalls and bumps updatedAt.
    expect(lock.skills['alpha-skill'].installedAt).toBe(firstInstalledAt)
    expect(typeof lock.skills['alpha-skill'].updatedAt).toBe('string')
  })

  test('preserves unknown lock fields the CLI or a newer tool wrote', async () => {
    // Arrange — seed a lock carrying prompt-dismissal state, agent memory,
    // and an entry with a field this build does not know.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await mkdir(join(sharedHome, '.agents'), { recursive: true })
    await writeFile(
      lockPath,
      JSON.stringify(
        {
          version: 3,
          skills: {
            'other-skill': {
              source: 'acme/other',
              sourceType: 'github',
              futureField: { nested: true },
            },
          },
          dismissed: { 'find-skills': true },
          lastSelectedAgents: ['claude-code'],
        },
        null,
        2,
      ),
      'utf-8',
    )

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: [],
    })

    // Assert
    expect(outcome.success).toBe(true)
    const lock = await readLock()
    expect(lock.dismissed).toEqual({ 'find-skills': true })
    expect(lock.lastSelectedAgents).toEqual(['claude-code'])
    expect(lock.skills['other-skill'].futureField).toEqual({ nested: true })
    expect(lock.skills['alpha-skill'].sourceType).toBe('github')
  })

  test('writes the lock byte-compatibly: two-space JSON with no trailing newline', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())

    // Act
    await skillManager.install({ source: 'acme/skills', agents: [] })

    // Assert — the CLI's writer is `JSON.stringify(lock, null, 2)` and nothing else.
    const raw = await readFile(lockPath, 'utf-8')
    expect(raw.endsWith('\n')).toBe(false)
    expect(raw).toBe(JSON.stringify(JSON.parse(raw), null, 2))
  })

  test('reports a GitHub 404 as a dialog-safe failure and writes nothing', async () => {
    // Arrange — no routes at all: every answer is the server's 404.
    const { skillManager } = await managerModule

    // Act
    const outcome = await skillManager.install({
      source: 'acme/missing',
      agents: ['claude-code'],
    })

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.results).toEqual([])
    expect(outcome.userMessage).toBe(
      'Repository "acme/missing" was not found on GitHub. Check the owner and repo name, or sign in if it is private.',
    )
    await expect(stat(lockPath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(join(sourceDir, 'missing'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  test('reports a corrupt tarball as a failure instead of crashing', async () => {
    // Arrange — valid gzip framing around bytes that are not a tar stream is
    // one variant; here the body is not even gzip.
    const { skillManager } = await managerModule
    fixture.routes.set('/repos/acme/skills', {
      status: 200,
      body: JSON.stringify({ default_branch: 'main' }),
      contentType: 'application/json',
    })
    fixture.routes.set('/acme/skills/tar.gz/main', {
      status: 200,
      body: Buffer.from('this is not gzip data at all'),
    })

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: [],
    })

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.userMessage).toBe(
      'The repository archive is corrupt or is not a valid gzip stream.',
    )
    await expect(stat(lockPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('rejects an unsupported source before touching network or disk', async () => {
    // Arrange
    const { skillManager } = await managerModule

    // Act
    const outcome = await skillManager.install({
      source: 'https://gitlab.com/acme/skills',
      agents: [],
    })

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.userMessage).toBe(
      'This source type is not supported. Use a GitHub repository ' +
        '(owner/repo or a github.com URL) or a local directory path.',
    )
    await expect(stat(lockPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('emits the structured progress phases in pipeline order', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    const phases: string[] = []

    // Act
    await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
      onProgress: (progress) => phases.push(progress.phase),
    })

    // Assert — the renderer drives its progress line off these; order matters.
    expect(phases).toEqual([
      'fetching',
      'extracting',
      'copying',
      'linking',
      'writing-lock',
      'complete',
    ])
  })

  test('stops before fetching when the cancel signal is already aborted', async () => {
    // Arrange — no routes: any fetch would surface as a 404 failure instead.
    const { skillManager } = await managerModule
    const controller = new AbortController()
    controller.abort()

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: [],
      signal: controller.signal,
    })

    // Assert — cancelled, not "not found": the abort wins over every other error.
    expect(outcome.success).toBe(false)
    expect(outcome.userMessage).toBe('Installation cancelled.')
  })
})

describe('install from a local directory', () => {
  test('copies a local skill into the canonical tree with a local lock entry', async () => {
    // Arrange — a real directory on disk, the way a user would point at a checkout.
    const { skillManager } = await managerModule
    const localDir = join(sharedHome, 'local-source')
    await mkdir(join(localDir, 'skills', 'alpha-skill', 'scripts'), {
      recursive: true,
    })
    await writeFile(
      join(localDir, 'skills', 'alpha-skill', 'SKILL.md'),
      ALPHA_SKILL_MD,
      'utf-8',
    )
    await writeFile(
      join(localDir, 'skills', 'alpha-skill', 'scripts', 'run.sh'),
      ALPHA_RUN_SH,
      'utf-8',
    )
    await writeFile(
      join(localDir, 'skills', 'alpha-skill', 'data.bin'),
      ALPHA_DATA_BIN,
    )
    await mkdir(
      join(localDir, 'skills', 'alpha-skill', 'node_modules', 'ignored'),
      {
        recursive: true,
      },
    )
    await writeFile(
      join(
        localDir,
        'skills',
        'alpha-skill',
        'node_modules',
        'ignored',
        'x.js',
      ),
      ALPHA_NOISE_JS,
      'utf-8',
    )

    // Act
    const outcome = await skillManager.install({
      source: localDir,
      agents: ['claude-code'],
    })

    // Assert — same canonical+symlink layout as a GitHub install…
    expect(outcome.success).toBe(true)
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(ALPHA_SKILL_MD)
    expect(
      (
        await lstat(join(sharedHome, '.claude', 'skills', 'alpha-skill'))
      ).isSymbolicLink(),
    ).toBe(true)

    // Assert — …but the lock entry is the CLI's local shape: no skillPath,
    // source and sourceUrl both the resolved directory path, and the same
    // content hash the CLI wrote for this tree.
    const lock = await readLock()
    const entry = lock.skills['alpha-skill']
    expect(entry.source).toBe(localDir)
    expect(entry.sourceType).toBe('local')
    expect(entry.sourceUrl).toBe(localDir)
    expect(entry.skillPath).toBeUndefined()
    expect(entry.skillFolderHash).toBe(ALPHA_CLI_HASH)
  })

  test('fails cleanly when the local path does not exist', async () => {
    // Arrange
    const { skillManager } = await managerModule
    const missing = join(sharedHome, 'no-such-place')

    // Act
    const outcome = await skillManager.install({ source: missing, agents: [] })

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.userMessage).toBe(`No directory exists at ${missing}.`)
  })
})

describe('remove', () => {
  test('removes the canonical copy, the agent symlinks, and the lock entry', async () => {
    // Arrange — a full install to dismantle.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })

    // Act
    const outcome = await skillManager.remove(['alpha-skill'])

    // Assert
    expect(outcome.success).toBe(true)
    await expect(stat(join(sourceDir, 'alpha-skill'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await expect(
      lstat(join(sharedHome, '.claude', 'skills', 'alpha-skill')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
    const lock = await readLock()
    expect(lock.skills['alpha-skill']).toBeUndefined()
  })

  test('resolves a raw lock key that differs from its sanitized directory name', async () => {
    // Arrange — 'Beta Skill' keys the lock while 'beta-skill' names the dir.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', betaFixtureEntries())
    await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })

    // Act — the prune flow hands raw lock keys; resolution must not require
    // the caller to know the sanitized form.
    const outcome = await skillManager.remove(['Beta Skill'])

    // Assert
    expect(outcome.success).toBe(true)
    await expect(stat(join(sourceDir, 'beta-skill'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    const lock = await readLock()
    expect(lock.skills['Beta Skill']).toBeUndefined()
  })

  test('preserves the canonical tree a sibling row still claims when removal collides', async () => {
    // Arrange — 'Foo Bar' and 'foo-bar' sanitize onto one canonical directory:
    // removing either row must not strand the sibling's record and tree. The
    // shared `foo-bar` tree exists on disk exactly as their installs left it.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', betaFixtureEntries())
    await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })
    const lock = await readLock()
    const row = lock.skills['Beta Skill']
    const colliding = structuredClone(lock)
    delete colliding.skills['Beta Skill']
    colliding.skills['Foo Bar'] = row
    colliding.skills['foo-bar'] = { ...row, source: 'external/repo' }
    const { writeFile, rename } = await import('node:fs/promises')
    await rename(join(sourceDir, 'beta-skill'), join(sourceDir, 'foo-bar'))
    await rename(
      join(sharedHome, '.claude', 'skills', 'beta-skill'),
      join(sharedHome, '.claude', 'skills', 'foo-bar'),
    )
    await writeFile(
      join(sharedHome, '.agents', '.skill-lock.json'),
      JSON.stringify(colliding),
      'utf-8',
    )

    // Act
    const outcome = await skillManager.remove(['Foo Bar'])

    // Assert — the row goes but the shared canonical tree and sibling survive.
    expect(outcome.success).toBe(true)
    const after = await readLock()
    expect(after.skills['Foo Bar']).toBeUndefined()
    expect(after.skills['foo-bar']).toBeDefined()
    await stat(join(sourceDir, 'foo-bar'))
    await stat(join(sourceDir, 'foo-bar', 'SKILL.md'))
    await lstat(join(sharedHome, '.claude', 'skills', 'foo-bar'))
  })

  test('removes the shared canonical tree once the final colliding owner is removed', async () => {
    // Arrange — same sanitization collision as the sibling-preservation test,
    // but the batch removes BOTH rows: once the last owner is gone, nothing may
    // keep the shared tree or the agent slots alive.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', betaFixtureEntries())
    await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })
    const lock = await readLock()
    const row = lock.skills['Beta Skill']
    const colliding = structuredClone(lock)
    delete colliding.skills['Beta Skill']
    colliding.skills['Foo Bar'] = row
    colliding.skills['foo-bar'] = { ...row, source: 'external/repo' }
    const { writeFile, rename } = await import('node:fs/promises')
    await rename(join(sourceDir, 'beta-skill'), join(sourceDir, 'foo-bar'))
    await rename(
      join(sharedHome, '.claude', 'skills', 'beta-skill'),
      join(sharedHome, '.claude', 'skills', 'foo-bar'),
    )
    await writeFile(
      join(sharedHome, '.agents', '.skill-lock.json'),
      JSON.stringify(colliding),
      'utf-8',
    )

    // Act
    const outcome = await skillManager.remove(['Foo Bar', 'foo-bar'])

    // Assert — both rows, the shared canonical tree, and the agent slot all go.
    expect(outcome.success).toBe(true)
    const after = await readLock()
    expect(after.skills['Foo Bar']).toBeUndefined()
    expect(after.skills['foo-bar']).toBeUndefined()
    await expect(stat(join(sourceDir, 'foo-bar'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await expect(
      lstat(join(sharedHome, '.claude', 'skills', 'foo-bar')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('removes real copies in agent directories, not just symlinks', async () => {
    // Arrange — the fallback-copy outcome a failed symlink would have left.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })
    const agentPath = join(sharedHome, '.claude', 'skills', 'alpha-skill')
    await rm(agentPath, { force: true })
    await mkdir(agentPath, { recursive: true })
    await writeFile(join(agentPath, 'COPIED.md'), 'copied\n', 'utf-8')

    // Act
    const outcome = await skillManager.remove(['alpha-skill'])

    // Assert — matches the CLI: whatever occupies the agent slot is deleted.
    // (Unattended callers guard real directories upstream; remove itself is faithful.)
    expect(outcome.success).toBe(true)
    await expect(lstat(agentPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('removes links an older install left in folders installs no longer use', async () => {
    // Arrange — Cursor reads the shared source now, and Antigravity moved to
    // another folder, but links from older installs are still in both.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const cursorSkills = join(sharedHome, '.cursor', 'skills')
    const oldAntigravitySkills = join(
      sharedHome,
      '.gemini',
      'antigravity',
      'skills',
    )
    await mkdir(cursorSkills, { recursive: true })
    await mkdir(oldAntigravitySkills, { recursive: true })
    await symlink(
      join('..', '..', '.agents', 'skills', 'alpha-skill'),
      join(cursorSkills, 'alpha-skill'),
    )
    await symlink(
      join(sourceDir, 'alpha-skill'),
      join(oldAntigravitySkills, 'alpha-skill'),
    )

    // Act
    const outcome = await skillManager.remove(['alpha-skill'])

    // Assert
    expect(outcome.success).toBe(true)
    expect(await readdir(cursorSkills)).toEqual([])
    expect(await readdir(oldAntigravitySkills)).toEqual([])
  })

  test('removes a leftover link even when the skill folder is already gone', async () => {
    // Arrange — pruning a stale lock entry starts from exactly this state.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const leftoverLink = join(sharedHome, '.cursor', 'skills', 'alpha-skill')
    await mkdir(join(sharedHome, '.cursor', 'skills'), { recursive: true })
    await symlink(
      join('..', '..', '.agents', 'skills', 'alpha-skill'),
      leftoverLink,
    )
    await rm(join(sourceDir, 'alpha-skill'), { recursive: true })

    // Act
    const outcome = await skillManager.remove(['alpha-skill'])

    // Assert
    expect(outcome.success).toBe(true)
    await expect(lstat(leftoverLink)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('keeps real folders and links to other places in folders installs no longer use', async () => {
    // Arrange — neither entry is a link to the removed skill, so both belong to
    // the user.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const cursorCopy = join(sharedHome, '.cursor', 'skills', 'alpha-skill')
    await mkdir(cursorCopy, { recursive: true })
    await writeFile(join(cursorCopy, 'SKILL.md'), 'my copy\n', 'utf-8')
    const ownProject = join(sharedHome, 'local-source', 'alpha-skill')
    await mkdir(ownProject, { recursive: true })
    const geminiLink = join(sharedHome, '.gemini', 'skills', 'alpha-skill')
    await mkdir(join(sharedHome, '.gemini', 'skills'), { recursive: true })
    await symlink(ownProject, geminiLink)

    // Act
    const outcome = await skillManager.remove(['alpha-skill'])

    // Assert
    expect(outcome.success).toBe(true)
    expect(await readFile(join(cursorCopy, 'SKILL.md'), 'utf-8')).toBe(
      'my copy\n',
    )
    expect(await readlink(geminiLink)).toBe(ownProject)
  })

  test('keeps a link whose text passes through another link to a different folder', async () => {
    // Arrange — read as plain text, `<shared>/jump/../alpha-skill` looks like
    // the removed skill. On disk, `jump` leads into the user's project, so the
    // link opens the project's own alpha-skill.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const project = join(sharedHome, 'local-source')
    await mkdir(join(project, 'sub'), { recursive: true })
    await mkdir(join(project, 'alpha-skill'), { recursive: true })
    await symlink(join(project, 'sub'), join(sourceDir, 'jump'))
    const cursorLink = join(sharedHome, '.cursor', 'skills', 'alpha-skill')
    await mkdir(join(sharedHome, '.cursor', 'skills'), { recursive: true })
    await symlink(`${sourceDir}/jump/../alpha-skill`, cursorLink)

    // Act
    const outcome = await skillManager.remove(['alpha-skill'])

    // Assert
    expect(outcome.success).toBe(true)
    // `.native` asks the OS; the plain version folds `jump/..` as text.
    expect(realpathSync.native(cursorLink)).toBe(join(project, 'alpha-skill'))
  })

  test('keeps a link that reaches the same files without going through the removed skill', async () => {
    // Arrange — the shared entry is itself a link to the user's project, and
    // Cursor links to that project directly. Removing the shared entry leaves
    // the Cursor link working, so it must stay.
    const { skillManager } = await managerModule
    const ownProject = join(sharedHome, 'local-source', 'linked-skill')
    await mkdir(ownProject, { recursive: true })
    await symlink(ownProject, join(sourceDir, 'linked-skill'))
    await writeFile(
      lockPath,
      JSON.stringify({
        version: 3,
        skills: {
          'linked-skill': { source: 'acme/skills', sourceType: 'github' },
        },
      }),
      'utf-8',
    )
    const cursorLink = join(sharedHome, '.cursor', 'skills', 'linked-skill')
    await mkdir(join(sharedHome, '.cursor', 'skills'), { recursive: true })
    await symlink(ownProject, cursorLink)

    // Act
    const outcome = await skillManager.remove(['linked-skill'])

    // Assert
    expect(outcome.success).toBe(true)
    expect((await stat(cursorLink)).isDirectory()).toBe(true)
  })

  test('reports a per-item failure and deletes nothing when the skill lock cannot be read', async () => {
    // Arrange — a directory at the lock path makes readFile fail with EISDIR,
    // standing in for a hard I/O failure rather than a missing lock.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    await rm(lockPath, { force: true })
    await mkdir(lockPath)

    // Act
    const outcome = await skillManager.remove(['alpha-skill'])

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.results).toHaveLength(1)
    expect(outcome.results[0]).toMatchObject({
      name: 'alpha-skill',
      success: false,
    })
    expect(outcome.results[0].userMessage).toContain(
      '"alpha-skill" could not be removed because the skill lock could not be read:',
    )
    expect((await stat(join(sourceDir, 'alpha-skill'))).isDirectory()).toBe(
      true,
    )
  })

  test('reports an unknown name as a per-item failure', async () => {
    // Arrange
    const { skillManager } = await managerModule

    // Act
    const outcome = await skillManager.remove(['never-installed'])

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.results).toEqual([
      {
        name: 'never-installed',
        success: false,
        error: 'No matching skill found for: never-installed',
        userMessage: '"never-installed" is not installed.',
      },
    ])
  })
})

describe('search', () => {
  test('maps the skills.sh response onto ranked marketplace results', async () => {
    // Arrange — deliberately unsorted: the port sorts by installs descending.
    const { skillManager } = await managerModule
    fixture.routes.set('/api/search?q=react&limit=20', {
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        skills: [
          {
            name: 'small-skill',
            id: 'acme/tools/small-skill',
            source: 'acme/tools',
            installs: 12,
          },
          {
            name: 'react-best-practices',
            id: 'vercel-labs/agent-skills/react-best-practices',
            source: 'vercel-labs/agent-skills',
            installs: 402700,
          },
        ],
      }),
    })

    // Act
    const results = await skillManager.search('react')

    // Assert
    expect(results).toEqual([
      {
        rank: 1,
        name: 'react-best-practices',
        repo: 'vercel-labs/agent-skills',
        url: 'https://skills.sh/vercel-labs/agent-skills/react-best-practices',
        installCount: 402700,
      },
      {
        rank: 2,
        name: 'small-skill',
        repo: 'acme/tools',
        url: 'https://skills.sh/acme/tools/small-skill',
        installCount: 12,
      },
    ])
  })

  test('drops entries whose name or repo would be unsafe downstream', async () => {
    // Arrange — the same rejection rule the old CLI-output parser enforced.
    const { skillManager } = await managerModule
    fixture.routes.set('/api/search?q=x&limit=20', {
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        skills: [
          {
            name: '../traversal',
            id: 'acme/tools/traversal',
            source: 'acme/tools',
            installs: 99,
          },
          {
            name: 'good-skill',
            id: 'acme/tools/good-skill',
            source: 'acme/tools',
            installs: 5,
          },
        ],
      }),
    })

    // Act
    const results = await skillManager.search('x')

    // Assert — only the safe entry survives, re-ranked from 1.
    expect(results).toHaveLength(1)
    expect(results[0].name).toBe('good-skill')
    expect(results[0].rank).toBe(1)
  })

  test('throws on a network-level failure so the UI never confuses it with no-results', async () => {
    // Arrange — point the API at a port nothing listens on.
    const { skillManager } = await managerModule
    vi.stubEnv('SKILLS_API_URL', 'http://127.0.0.1:1')

    // Act + Assert
    await expect(skillManager.search('react')).rejects.toThrow(
      'The skill search could not reach skills.sh. Check your network connection.',
    )
  })

  test('throws on an HTTP error status', async () => {
    // Arrange
    const { skillManager } = await managerModule
    fixture.routes.set('/api/search?q=react&limit=20', {
      status: 500,
      body: 'server error',
    })

    // Act + Assert
    await expect(skillManager.search('react')).rejects.toThrow(
      'The skill search failed (HTTP 500). Try again later.',
    )
  })
})

describe('lock byte-compatibility', () => {
  test('reads a pre-v3 lock as empty exactly like the CLI', async () => {
    // Arrange — a v2 lock the CLI would wipe on its next read.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await mkdir(join(sharedHome, '.agents'), { recursive: true })
    await writeFile(
      lockPath,
      JSON.stringify({ version: 2, skills: { legacy: { source: 'x' } } }),
      'utf-8',
    )

    // Act — installing must not carry the legacy entry forward.
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: [],
    })

    // Assert
    expect(outcome.success).toBe(true)
    const lock = await readLock()
    expect(lock.version).toBe(3)
    expect(lock.skills.legacy).toBeUndefined()
    expect(lock.skills['alpha-skill']).toBeDefined()
  })

  test('a corrupt lock reads as empty and is replaced by a valid write', async () => {
    // Arrange — torn bytes, the CLI kill-mid-write signature.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await mkdir(join(sharedHome, '.agents'), { recursive: true })
    await writeFile(lockPath, '{ "version": 3, "skills": { ', 'utf-8')

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: [],
    })

    // Assert
    expect(outcome.success).toBe(true)
    const lock = await readLock()
    expect(lock.skills['alpha-skill']).toBeDefined()
  })
})

describe('install edge paths', () => {
  test('skips a broken symlink inside a local skill instead of failing the install', async () => {
    // Arrange — a skill tree carrying a symlink whose target does not exist.
    const { skillManager } = await managerModule
    const skillDir = join(sharedHome, 'local-source', 'broken-link-skill')
    await mkdir(skillDir, { recursive: true })
    await writeFile(
      join(skillDir, 'SKILL.md'),
      '---\nname: broken-link-skill\ndescription: Carries a dangling link\n---\n',
      'utf-8',
    )
    await symlink(
      join(skillDir, 'missing-target'),
      join(skillDir, 'dangling.sh'),
    )

    // Act
    const outcome = await skillManager.install({
      source: join(sharedHome, 'local-source'),
      agents: [],
    })

    // Assert — the install succeeds and the dangling link is simply absent.
    expect(outcome.success).toBe(true)
    expect(outcome.results[0]).toEqual({
      name: 'broken-link-skill',
      success: true,
    })
    const copied = await stat(join(sourceDir, 'broken-link-skill', 'SKILL.md'))
    expect(copied.isFile()).toBe(true)
    expect(
      await lstat(join(sourceDir, 'broken-link-skill', 'dangling.sh')).catch(
        () => null,
      ),
    ).toBeNull()
  })

  test('reports a per-skill failure when a source file cannot be read', async () => {
    // Arrange — one payload file is unreadable even though the SKILL.md parses.
    const { skillManager } = await managerModule
    const skillDir = join(sharedHome, 'local-source', 'unreadable-skill')
    await mkdir(skillDir, { recursive: true })
    await writeFile(
      join(skillDir, 'SKILL.md'),
      '---\nname: unreadable-skill\ndescription: One file cannot be read\n---\n',
      'utf-8',
    )
    const secretFile = join(skillDir, 'secret.txt')
    await writeFile(secretFile, 'secret', 'utf-8')
    await chmod(secretFile, 0o000)

    try {
      // Act
      const outcome = await skillManager.install({
        source: join(sharedHome, 'local-source'),
        agents: [],
      })

      // Assert — the copy error surfaces as a per-skill failure, not a crash.
      expect(outcome.success).toBe(false)
      expect(outcome.results[0].success).toBe(false)
      expect(outcome.results[0].userMessage).toContain(
        '"unreadable-skill" could not be installed:',
      )
    } finally {
      // Restore readability so the sandbox teardown can delete the file.
      await chmod(secretFile, 0o644)
    }
  })

  test('leaves an already-correct agent symlink in place on reinstall', async () => {
    // Arrange — an installed skill whose agent link already points correctly.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    const first = await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })
    expect(first.success).toBe(true)
    const linkPath = join(sharedHome, '.claude', 'skills', 'alpha-skill')
    const targetBefore = await readlink(linkPath)

    // Act — reinstall the very same skill into the very same agent.
    const second = await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })

    // Assert — success, and the relative link target is byte-identical.
    expect(second.success).toBe(true)
    expect(second.results[0]).toEqual({ name: 'alpha-skill', success: true })
    expect(await readlink(linkPath)).toBe(targetBefore)
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true)
  })

  test('rejects a local source that is a file rather than a directory', async () => {
    // Arrange — a plain file sits where the skill collection should be.
    const { skillManager } = await managerModule
    const filePath = join(sharedHome, 'local-source')
    await mkdir(sharedHome, { recursive: true })
    await writeFile(filePath, 'not a directory', 'utf-8')

    // Act
    const outcome = await skillManager.install({
      source: filePath,
      agents: [],
    })

    // Assert
    expect(outcome).toEqual({
      success: false,
      results: [],
      userMessage: 'The local path is not a directory.',
    })
  })

  test('reports no valid skills for a local directory without any SKILL.md', async () => {
    // Arrange — an empty collection layout.
    const { skillManager } = await managerModule
    await mkdir(join(sharedHome, 'local-source', 'random', 'deep'), {
      recursive: true,
    })

    // Act
    const outcome = await skillManager.install({
      source: join(sharedHome, 'local-source'),
      agents: [],
    })

    // Assert
    expect(outcome).toEqual({
      success: false,
      results: [],
      userMessage:
        'No valid skills were found in this source. A skill needs a SKILL.md with a name and description.',
    })
  })

  test('reports a generic failure when archive paths collide with a file', async () => {
    // Arrange — a hand-built archive whose second entry nests under the first,
    // which is a regular file: the temp-dir write throws ENOTDIR, an error
    // the tarball reader never raised itself.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', [
      fileEntry('x', 'plain file content'),
      fileEntry('x/y.txt', 'unreachable child'),
    ])

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: [],
    })

    // Assert — the pipeline reports failure instead of crashing the process.
    expect(outcome.success).toBe(false)
    expect(outcome.results).toEqual([])
    expect(outcome.userMessage).toContain('Installation failed:')
  })
})

describe('agent slot replacement', () => {
  test('replaces a symlink that points at the wrong target with the correct one', async () => {
    // Arrange — the agent slot already holds a symlink, but it points at a
    // stale directory rather than the canonical copy.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    const staleTarget = join(sharedHome, 'stale-copy')
    await mkdir(staleTarget, { recursive: true })
    const claudeSkills = join(sharedHome, '.claude', 'skills')
    await mkdir(claudeSkills, { recursive: true })
    await symlink(staleTarget, join(claudeSkills, 'alpha-skill'))

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })

    // Assert — success, and the link now resolves into the canonical tree.
    expect(outcome).toEqual({
      success: true,
      results: [{ name: 'alpha-skill', success: true }],
    })
    expect(
      (await lstat(join(claudeSkills, 'alpha-skill'))).isSymbolicLink(),
    ).toBe(true)
    expect(await readlink(join(claudeSkills, 'alpha-skill'))).toBe(
      join('..', '..', '.agents', 'skills', 'alpha-skill'),
    )
    // The stale directory itself was left alone — only the link was replaced.
    expect((await stat(staleTarget)).isDirectory()).toBe(true)
  })

  test('repairs a link that names the shared copy through a missing folder', async () => {
    // Arrange — as plain text `missing/..` folds away and the link looks right,
    // but the OS cannot follow it, so the agent never loads the skill.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    const claudeSkills = join(sharedHome, '.claude', 'skills')
    const slot = join(claudeSkills, 'alpha-skill')
    await mkdir(claudeSkills, { recursive: true })
    await symlink('../../missing/../.agents/skills/alpha-skill', slot)

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })

    // Assert
    expect(outcome.success).toBe(true)
    expect(await readFile(join(slot, 'SKILL.md'), 'utf-8')).toBe(ALPHA_SKILL_MD)
  })

  test('fails the skill when neither the symlink nor the copy fallback can be written', async () => {
    // Arrange — the agent skills dir turns read-only after the first install
    // layout exists, so the symlink fails with EACCES and the copy fallback
    // cannot create its directory either.
    const { skillManager } = await managerModule
    const skillDir = join(sharedHome, 'local-source', 'skills', 'blocked-skill')
    await mkdir(skillDir, { recursive: true })
    await writeFile(
      join(skillDir, 'SKILL.md'),
      '---\nname: blocked-skill\ndescription: Agent slot is readonly\n---\n',
      'utf-8',
    )
    const claudeSkills = join(sharedHome, '.claude', 'skills')
    await mkdir(claudeSkills, { recursive: true })
    await chmod(claudeSkills, 0o555)

    try {
      // Act
      const outcome = await skillManager.install({
        source: join(sharedHome, 'local-source'),
        agents: ['claude-code'],
      })

      // Assert — the per-skill failure names the agent that resisted.
      expect(outcome.success).toBe(false)
      expect(outcome.results[0].success).toBe(false)
      expect(outcome.results[0].userMessage).toContain(
        '"blocked-skill" could not be installed:',
      )
      expect(outcome.results[0].userMessage).toContain('.claude')
    } finally {
      await chmod(claudeSkills, 0o755)
    }
  })
})

describe('lock write failure', () => {
  test('fails the skill install when the lock file cannot be written', async () => {
    // Arrange — the lock directory turns read-only after the canonical copy
    // location already exists, so only the atomic lock write itself can fail.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    const agentsDir = join(sharedHome, '.agents')
    await chmod(agentsDir, 0o555)

    try {
      // Act
      const outcome = await skillManager.install({
        source: 'acme/skills',
        agents: [],
      })

      // Assert — the per-skill failure names the skill, and no lock exists.
      expect(outcome.success).toBe(false)
      expect(outcome.results[0].success).toBe(false)
      expect(outcome.results[0].userMessage).toContain(
        '"alpha-skill" could not be installed:',
      )
      expect(await readLock().catch(() => null)).toBeNull()
    } finally {
      // Restore writability so later tests can use the sandbox again.
      await chmod(agentsDir, 0o755)
    }
  })

  test('reads a structurally invalid lock as empty even though the JSON parses', async () => {
    // Arrange — valid JSON, but the version is a string: outside the schema.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await writeFile(
      lockPath,
      JSON.stringify({ version: '3', skills: { ghost: { source: 'x' } } }),
      'utf-8',
    )

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: [],
    })

    // Assert — the ghost entry never carries forward, the write is clean v3.
    expect(outcome.success).toBe(true)
    const lock = await readLock()
    expect(lock.version).toBe(3)
    expect(lock.skills.ghost).toBeUndefined()
    expect(lock.skills['alpha-skill']).toBeDefined()
  })
})

describe('remove edge paths', () => {
  test('removes a lock-only skill even when the canonical root is missing entirely', async () => {
    // Arrange — a lock record survives, but the whole skills root is gone.
    const { skillManager } = await managerModule
    await writeFile(
      lockPath,
      JSON.stringify({
        version: 3,
        skills: {
          'ghost-skill': {
            source: 'acme/skills',
            sourceType: 'github',
          },
        },
      }),
      'utf-8',
    )
    await rm(sourceDir, { recursive: true, force: true })

    // Act
    const outcome = await skillManager.remove(['ghost-skill'])

    // Assert — resolution falls back to lock keys alone and still succeeds.
    expect(outcome).toEqual({
      success: true,
      results: [{ name: 'ghost-skill', success: true }],
    })
    const lock = JSON.parse(await readFile(lockPath, 'utf-8'))
    expect(lock.skills['ghost-skill']).toBeUndefined()
  })

  test('still removes the skill when one agent directory refuses cleanup', async () => {
    // Arrange — an installed skill whose agent directory is read-only, so
    // unlinking the agent symlink fails with EACCES while the rest proceeds.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    const installed = await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })
    expect(installed.success).toBe(true)
    const claudeSkills = join(sharedHome, '.claude', 'skills')
    await chmod(claudeSkills, 0o555)

    try {
      // Act
      const outcome = await skillManager.remove(['alpha-skill'])

      // Assert — the CLI semantics: a stubborn agent warns but never fails
      // the removal; canonical copy and lock entry are gone.
      expect(outcome).toEqual({
        success: true,
        results: [{ name: 'alpha-skill', success: true }],
      })
      expect(
        await stat(join(sourceDir, 'alpha-skill')).catch(() => null),
      ).toBeNull()
      const lock = JSON.parse(await readFile(lockPath, 'utf-8'))
      expect(lock.skills['alpha-skill']).toBeUndefined()
    } finally {
      await chmod(claudeSkills, 0o755)
    }
  })

  test('reports a per-item failure when the canonical directory cannot be removed', async () => {
    // Arrange — the skills root turns read-only, so deleting the canonical
    // copy inside it fails even though resolution and agent cleanup worked.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    const installed = await skillManager.install({
      source: 'acme/skills',
      agents: [],
    })
    expect(installed.success).toBe(true)
    await chmod(sourceDir, 0o555)

    try {
      // Act
      const outcome = await skillManager.remove(['alpha-skill'])

      // Assert
      expect(outcome.success).toBe(false)
      expect(outcome.results[0].success).toBe(false)
      expect(outcome.results[0].userMessage).toContain(
        '"alpha-skill" could not be removed:',
      )
      // The canonical copy survived the failed removal.
      expect((await stat(join(sourceDir, 'alpha-skill'))).isDirectory()).toBe(
        true,
      )
    } finally {
      await chmod(sourceDir, 0o755)
    }
  })
})

describe('tarball fetch edge paths', () => {
  test('reports rate limiting with the GITHUB_TOKEN hint on HTTP 403', async () => {
    // Arrange
    const { skillManager } = await managerModule
    fixture.routes.set('/repos/acme/skills', {
      status: 200,
      body: JSON.stringify({ default_branch: 'main' }),
      contentType: 'application/json',
    })
    fixture.routes.set('/acme/skills/tar.gz/main', {
      status: 403,
      body: 'rate limited',
    })

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: [],
    })

    // Assert
    expect(outcome).toEqual({
      success: false,
      results: [],
      userMessage:
        'GitHub rate-limited the download of "acme/skills". Try again later, or set GITHUB_TOKEN.',
    })
  })

  test('reports a generic GitHub error message on HTTP 500', async () => {
    // Arrange
    const { skillManager } = await managerModule
    fixture.routes.set('/acme/skills/tar.gz/main', {
      status: 500,
      body: 'server error',
    })

    // Act — a pinned ref skips the metadata call, hitting codeload directly.
    const outcome = await skillManager.install({
      source: 'acme/skills#main',
      agents: [],
    })

    // Assert
    expect(outcome).toEqual({
      success: false,
      results: [],
      userMessage:
        'GitHub returned an error (HTTP 500) while fetching "acme/skills".',
    })
  })

  test('fails clearly when the repo metadata carries no default branch', async () => {
    // Arrange — GitHub answers the repo lookup but the JSON is missing the field.
    const { skillManager } = await managerModule
    fixture.routes.set('/repos/acme/skills', {
      status: 200,
      body: JSON.stringify({}),
      contentType: 'application/json',
    })

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: [],
    })

    // Assert
    expect(outcome).toEqual({
      success: false,
      results: [],
      userMessage: 'Could not determine the default branch of "acme/skills".',
    })
  })

  test('reports a network failure when GitHub cannot be reached at all', async () => {
    // Arrange — codeload resolves to a port nothing listens on.
    const { skillManager } = await managerModule
    vi.stubEnv('SKILLS_MANAGER_CODELOAD_URL', 'http://127.0.0.1:1')

    // Act — the pinned ref keeps the metadata call on the healthy fixture.
    const outcome = await skillManager.install({
      source: 'acme/skills#main',
      agents: [],
    })

    // Assert
    expect(outcome).toEqual({
      success: false,
      results: [],
      userMessage:
        'Could not reach GitHub for "acme/skills". Check your network connection.',
    })
  })

  test('rejects a download whose content-length already exceeds the cap', async () => {
    // Arrange — the server lies cheaply: tiny body, huge declared length.
    const { skillManager } = await managerModule
    fixture.routes.set('/acme/skills/tar.gz/main', {
      status: 200,
      body: 'tiny',
      headers: { 'content-length': '200000000' },
    })

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills#main',
      agents: [],
    })

    // Assert
    expect(outcome).toEqual({
      success: false,
      results: [],
      userMessage: 'The repository archive is too large to install.',
    })
  })

  test(
    'rejects a chunked download that streams past the byte cap',
    { timeout: 30_000 },
    async () => {
      // Arrange — no content-length, just 100 MiB + 1 byte of chunked body.
      const { skillManager } = await managerModule
      const half = Buffer.alloc(51 * 1024 * 1024, 0x61)
      fixture.routes.set('/acme/skills/tar.gz/main', {
        status: 200,
        body: '',
        chunks: [half, half],
      })

      // Act
      const outcome = await skillManager.install({
        source: 'acme/skills#main',
        agents: [],
      })

      // Assert
      expect(outcome).toEqual({
        success: false,
        results: [],
        userMessage: 'The repository archive is too large to install.',
      })
    },
  )

  test('reports a failed download when the response carries no body', async () => {
    // Arrange — 204 is a success status yet forbidden from carrying a body.
    const { skillManager } = await managerModule
    fixture.routes.set('/acme/skills/tar.gz/main', {
      status: 204,
      body: '',
    })

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills#main',
      agents: [],
    })

    // Assert
    expect(outcome).toEqual({
      success: false,
      results: [],
      userMessage:
        'The download failed. Check your network connection and try again.',
    })
  })

  test('cancels cleanly when the user aborts while the download is in flight', async () => {
    // Arrange — the server accepts the request and never answers it.
    const { skillManager } = await managerModule
    fixture.routes.set('/acme/skills/tar.gz/main', {
      status: 200,
      body: '',
      hang: true,
    })
    const controller = new AbortController()

    // Act — abort once the fetch is definitely in flight.
    const pending = skillManager.install({
      source: 'acme/skills#main',
      agents: [],
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(), 150)
    const outcome = await pending

    // Assert
    expect(outcome).toEqual({
      success: false,
      results: [],
      userMessage: 'Installation cancelled.',
    })
  })
})

describe('search edge paths', () => {
  test('throws on a search response whose body is not valid JSON', async () => {
    // Arrange
    const { skillManager } = await managerModule
    fixture.routes.set('/api/search?q=react&limit=20', {
      status: 200,
      body: 'this is not json',
      contentType: 'application/json',
    })

    // Act + Assert
    await expect(skillManager.search('react')).rejects.toThrow(
      'The skill search returned an unreadable response.',
    )
  })
})

describe('destructive-operation guards', () => {
  test('refuses a local install whose source is the canonical tree itself instead of deleting copy-excluded bytes', async () => {
    // Arrange — a skill already lives in the canonical tree, and the user
    // points the install source straight at it. Without the overlap guard the
    // wipe-and-recopy would delete the source before reading it.
    const { skillManager } = await managerModule
    const canonical = join(sourceDir, 'self-skill')
    await mkdir(canonical, { recursive: true })
    await writeFile(
      join(canonical, 'SKILL.md'),
      '---\nname: self-skill\ndescription: Already canonical\n---\n',
      'utf-8',
    )
    await writeFile(
      join(canonical, 'metadata.json'),
      '{"local":true}\n',
      'utf-8',
    )

    // Act — install the canonical tree as a local source collection.
    const outcome = await skillManager.install({
      source: sourceDir,
      agents: [],
    })

    // Assert — failure, and even copy-excluded original bytes survive.
    expect(outcome.success).toBe(false)
    expect(outcome.results[0].success).toBe(false)
    expect(outcome.results[0].userMessage).toContain(
      'Install source and destination overlap:',
    )
    expect(await readFile(join(canonical, 'SKILL.md'), 'utf-8')).toContain(
      'name: self-skill',
    )
    expect(await readFile(join(canonical, 'metadata.json'), 'utf-8')).toBe(
      '{"local":true}\n',
    )
  })

  test('refuses an install when two skills sanitize to the same directory before copying anything', async () => {
    // Arrange — `My Skill` and `my--skill` are distinct frontmatter names
    // (so dedupe keeps both) but both sanitize to `my-skill`; copying the
    // second would wipe-and-recopy straight over the first. The fixture
    // directories deliberately differ in more than case so they coexist on
    // a case-insensitive filesystem.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', [
      dirEntry('skills'),
      dirEntry('skills/first'),
      fileEntry(
        'skills/first/SKILL.md',
        '---\nname: My Skill\ndescription: Collision fixture one\n---\n',
      ),
      dirEntry('skills/second'),
      fileEntry(
        'skills/second/SKILL.md',
        '---\nname: my--skill\ndescription: Collision fixture two\n---\n',
      ),
    ])

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: [],
    })

    // Assert — the whole operation fails up front and nothing is written.
    expect(outcome).toEqual({
      success: false,
      results: [],
      userMessage:
        'These skills would install into the same directory: "My Skill" and "my--skill". Rename one of them and try again.',
    })
    expect(await stat(join(sourceDir, 'my-skill')).catch(() => null)).toBeNull()
    expect(await readLock().catch(() => null)).toBeNull()
  })

  test('refuses a later install whose sanitized directory collides with an existing lock entry', async () => {
    // Arrange — install alpha-skill first, then attempt a separate install of
    // a distinct raw frontmatter name that sanitizes to the same directory.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const collidingSkillMd = ALPHA_SKILL_MD.replace(
      'name: alpha-skill',
      'name: Alpha Skill',
    )
    routeRepo('other/repo', [
      dirEntry('skills'),
      dirEntry('skills/colliding'),
      fileEntry('skills/colliding/SKILL.md', collidingSkillMd),
    ])

    // Act
    const outcome = await skillManager.install({
      source: 'other/repo',
      agents: [],
    })

    // Assert — the second install fails before copying, leaving the first
    // skill's canonical bytes and lock entry intact.
    expect(outcome.success).toBe(false)
    expect(outcome.results).toEqual([
      {
        name: 'Alpha Skill',
        success: false,
        userMessage:
          '"Alpha Skill" cannot be installed because the existing lock entry "alpha-skill" uses the same on-disk directory.',
      },
    ])
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(ALPHA_SKILL_MD)
    expect((await readLock()).skills['Alpha Skill']).toBeUndefined()
  })

  test('does not overwrite the lock when it cannot be read back for a write', async () => {
    // Arrange — a healthy lock with records turns unreadable mid-flight
    // (chmod 000 stands in for EMFILE/EIO-style transient fs failures).
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await writeFile(
      lockPath,
      JSON.stringify({
        version: 3,
        skills: {
          'existing-skill': { source: 'acme/other', sourceType: 'github' },
        },
      }),
      'utf-8',
    )
    const originalBytes = await readFile(lockPath, 'utf-8')
    await chmod(lockPath, 0o000)

    try {
      // Act
      const outcome = await skillManager.install({
        source: 'acme/skills',
        agents: [],
      })

      // Assert — the install fails rather than writing a false-empty lock.
      expect(outcome.success).toBe(false)
    } finally {
      await chmod(lockPath, 0o644)
    }
    // The pre-existing records survived untouched — no false-empty overwrite.
    expect(await readFile(lockPath, 'utf-8')).toBe(originalBytes)
  })

  test('preserves a corrupt lock aside before replacing it with a valid write', async () => {
    // Arrange — torn bytes the CLI kill-mid-write signature leaves behind.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    const tornBytes = '{ "version": 3, "skills": { '
    await writeFile(lockPath, tornBytes, 'utf-8')

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: [],
    })

    // Assert — the install recovers, and the corrupt bytes survive beside it.
    expect(outcome.success).toBe(true)
    const agentsEntries = await readdir(join(sharedHome, '.agents'))
    const backups = agentsEntries.filter((entry) =>
      entry.startsWith('.skill-lock.json.corrupt-'),
    )
    expect(backups).toHaveLength(1)
    expect(
      await readFile(join(sharedHome, '.agents', backups[0]), 'utf-8'),
    ).toBe(tornBytes)
    expect((await readLock()).skills['alpha-skill']).toBeDefined()
  })

  test('treats a well-formed-but-wrong-shaped lock as empty on the lenient display read', async () => {
    // Arrange — valid JSON whose shape is not a lock file. The lenient read
    // (used to detect already-installed skills before copying) forgives it,
    // while the strict write path still preserves the bytes as corrupt.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await writeFile(lockPath, '{ "version": 3, "skills": null }', 'utf-8')

    // Act
    const outcome = await skillManager.install({
      source: 'acme/skills',
      agents: [],
    })

    // Assert — the install treats the lock as empty and still completes.
    expect(outcome.success).toBe(true)
    expect((await readLock()).skills['alpha-skill']).toBeDefined()
    const agentsEntries = await readdir(join(sharedHome, '.agents'))
    expect(
      agentsEntries.some((entry) =>
        entry.startsWith('.skill-lock.json.corrupt-'),
      ),
    ).toBe(true)
  })

  test('removal refuses a wrong-shaped lock and preserves its bytes for repair', async () => {
    // Arrange — valid JSON that is not a lock shape. Removal must fail closed:
    // forgiving this read would rename the only bytes aside and delete the
    // canonical tree on apparent authorization.
    const { skillManager } = await managerModule
    const wrongShape = '{ "version": 3, "skills": null }'
    await writeFile(lockPath, wrongShape, 'utf-8')

    // Act
    const outcome = await skillManager.remove(['alpha-skill'])

    // Assert — the item fails, the bytes stay in place for the guard's repair,
    // and nothing is renamed aside.
    expect(outcome.results).toHaveLength(1)
    expect(outcome.results[0].success).toBe(false)
    expect(await readFile(lockPath, 'utf-8')).toBe(wrongShape)
    const agentsEntries = await readdir(join(sharedHome, '.agents'))
    expect(
      agentsEntries.some((entry) =>
        entry.startsWith('.skill-lock.json.corrupt-'),
      ),
    ).toBe(false)
  })

  test('removal refuses torn lock bytes and preserves both bytes and canonical tree', async () => {
    // Arrange — a real installed skill, then tear the lock. Removal must not
    // turn that damage into authorization to delete the canonical tree.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    const installed = await skillManager.install({
      source: 'acme/skills',
      agents: [],
    })
    expect(installed.success).toBe(true)
    const tornBytes = '{ "version": 3, "skills": { '
    await writeFile(lockPath, tornBytes, 'utf-8')

    // Act
    const outcome = await skillManager.remove(['alpha-skill'])

    // Assert — the item fails, torn bytes stay in place for repair, and the
    // canonical installation survives untouched.
    expect(outcome.results).toHaveLength(1)
    expect(outcome.results[0].success).toBe(false)
    expect(await readFile(lockPath, 'utf-8')).toBe(tornBytes)
    const canonicalEntries = await readdir(
      join(sharedHome, '.agents', 'skills'),
    )
    expect(canonicalEntries).toContain('alpha-skill')
  })

  test('still attempts the write when a corrupt lock cannot be renamed aside', async () => {
    // Arrange — corrupt bytes plus a read-only `.agents` directory, so the
    // best-effort backup rename itself fails. The write then fails too, but
    // the backup failure must only warn rather than abort the cycle early.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await writeFile(lockPath, '{ not json', 'utf-8')
    const agentsDir = join(sharedHome, '.agents')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await chmod(agentsDir, 0o555)
    let outcome
    try {
      // Act
      outcome = await skillManager.install({
        source: 'acme/skills',
        agents: [],
      })
    } finally {
      await chmod(agentsDir, 0o755)
    }

    // Assert — the backup failure surfaced as a warning and the write
    // failure — not a crash — decides the outcome.
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('could not back up corrupt lock'),
    )
    warnSpy.mockRestore()
    expect(outcome?.success).toBe(false)
  })
})

describe('update global GitHub skills', () => {
  test('reports an unchanged content-hash skill as current without mutating files or the lock hash', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const beforeBytes = await readFile(
      join(sourceDir, 'alpha-skill', 'SKILL.md'),
      'utf-8',
    )
    const beforeLock = await readLock()

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([
      { name: 'alpha-skill', status: 'current' },
    ])
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(beforeBytes)
    expect((await readLock()).skills['alpha-skill'].skillFolderHash).toBe(
      beforeLock.skills['alpha-skill'].skillFolderHash,
    )
  })

  test('updates changed upstream bytes, refreshes the content hash, and preserves installedAt', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })
    const beforeLock = await readLock()
    const changedSkillMd = ALPHA_SKILL_MD.replace(
      'Body text here.',
      'Updated body text.',
    )
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(entry.path, changedSkillMd, entry.mode)
          : entry,
      ),
    )

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([
      { name: 'alpha-skill', status: 'updated' },
    ])
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(changedSkillMd)
    const linkPath = join(sharedHome, '.claude', 'skills', 'alpha-skill')
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true)
    const afterLock = await readLock()
    const entry = afterLock.skills['alpha-skill']
    expect(entry.skillFolderHash).not.toBe(
      beforeLock.skills['alpha-skill'].skillFolderHash,
    )
    expect(entry.installedAt).toBe(beforeLock.skills['alpha-skill'].installedAt)
  })

  test('reports changed upstream bytes as update-available in dry-run without mutating files or the lock', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })
    const changedSkillMd = ALPHA_SKILL_MD.replace(
      'Body text here.',
      'Updated body text.',
    )
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(entry.path, changedSkillMd, entry.mode)
          : entry,
      ),
    )
    const canonicalPath = join(sourceDir, 'alpha-skill', 'SKILL.md')
    const linkPath = join(sharedHome, '.claude', 'skills', 'alpha-skill')
    const beforeBytes = await readFile(canonicalPath, 'utf-8')
    const beforeLockBytes = await readFile(lockPath, 'utf-8')
    const beforeLinkTarget = await readlink(linkPath)

    // Act
    const outcome = await skillManager.update({ dryRun: true })

    // Assert — availability is reported, but every writable side effect is absent.
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([
      { name: 'alpha-skill', status: 'update-available' },
    ])
    expect(await readFile(canonicalPath, 'utf-8')).toBe(beforeBytes)
    expect(await readFile(lockPath, 'utf-8')).toBe(beforeLockBytes)
    expect(await readlink(linkPath)).toBe(beforeLinkTarget)

    // Act — the later mutation remains authoritative and can still apply the update.
    const mutation = await skillManager.update()

    // Assert
    expect(mutation.results).toEqual([
      { name: 'alpha-skill', status: 'updated' },
    ])
    expect(await readFile(canonicalPath, 'utf-8')).toBe(changedSkillMd)
  })

  test('fails closed when exact-selection update is requested without any skill names', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const beforeBytes = await readFile(
      join(sourceDir, 'alpha-skill', 'SKILL.md'),
      'utf-8',
    )
    const beforeLockBytes = await readFile(lockPath, 'utf-8')

    // Act
    const outcome = await skillManager.update({ exactSkills: true })

    // Assert — a malformed exact mutation cannot widen into update-all.
    expect(outcome).toEqual({
      success: false,
      results: [],
      userMessage:
        'Mutating skill updates require a non-empty skill selection.',
    })
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(beforeBytes)
    expect(await readFile(lockPath, 'utf-8')).toBe(beforeLockBytes)
  })

  test('fails closed when a mutating update omits the exact selection', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const beforeLockBytes = await readFile(lockPath, 'utf-8')

    // Act
    const outcome = await skillManager.update({ dryRun: false })

    // Assert — direct manager callers cannot widen dryRun:false into update-all.
    expect(outcome).toEqual({
      success: false,
      results: [],
      userMessage:
        'Mutating skill updates require a non-empty skill selection.',
    })
    expect(await readFile(lockPath, 'utf-8')).toBe(beforeLockBytes)
  })

  test('surfaces the precise corrupt-lock message when a mutating update reads damaged bytes', async () => {
    // Arrange — the strict mutation reader fails closed with a generic message;
    // the update flow must re-read through the update reader so the user sees
    // exactly what is wrong with the lock instead of a bare refusal.
    const { skillManager } = await managerModule
    await writeFile(lockPath, '{ "version": 3, "skills": { ', 'utf-8')

    // Act — the journal-aware preview read fails closed before any mutation is
    // attempted, so damaged bytes can never widen into an update-all.
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.userMessage).toMatch(/corrupt|unreadable|parse|JSON/i)
  })

  test('fails closed when exact-selection names are a string instead of an array', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const beforeLockBytes = await readFile(lockPath, 'utf-8')

    // Act — a direct JavaScript caller can bypass TypeScript's array type.
    const outcome = await skillManager.update({
      exactSkills: true,
      skillNames: 'alpha' as unknown as string[],
    })

    // Assert — string inclusion cannot substring-match extra lock rows.
    expect(outcome).toEqual({
      success: false,
      results: [],
      userMessage:
        'Mutating skill updates require a non-empty skill selection.',
    })
    expect(await readFile(lockPath, 'utf-8')).toBe(beforeLockBytes)
  })

  test('accepts an uppercase canonical digest consistently across check and apply', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const lock = JSON.parse(await readFile(lockPath, 'utf-8'))
    lock.skills['alpha-skill'].canonicalCopyHash =
      lock.skills['alpha-skill'].canonicalCopyHash.toUpperCase()
    await writeFile(lockPath, JSON.stringify(lock), 'utf-8')
    const changedSkillMd = ALPHA_SKILL_MD.replace(
      'Body text here.',
      'Uppercase digest upstream v2.',
    )
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(entry.path, changedSkillMd, entry.mode)
          : entry,
      ),
    )

    // Act
    const outcome = await skillManager.update({
      skillNames: ['alpha-skill'],
      exactSkills: true,
    })

    // Assert
    expect(outcome.results).toEqual([
      { name: 'alpha-skill', status: 'updated' },
    ])
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(changedSkillMd)
  })

  test.skipIf(process.platform !== 'darwin')(
    'refuses check and apply when a macOS resource fork contains local bytes',
    async () => {
      // Arrange
      const { skillManager } = await managerModule
      routeRepo('acme/skills', alphaFixtureEntries())
      await skillManager.install({ source: 'acme/skills', agents: [] })
      const canonicalPath = join(sourceDir, 'alpha-skill', 'SKILL.md')
      const resourceForkPath = join(canonicalPath, '..namedfork', 'rsrc')
      writeFileSync(resourceForkPath, Buffer.from('resource fork notes'))
      const changedSkillMd = ALPHA_SKILL_MD.replace(
        'Body text here.',
        'Resource fork upstream v2.',
      )
      routeRepo(
        'acme/skills',
        alphaFixtureEntries().map((entry) =>
          entry.path === 'skills/alpha-skill/SKILL.md'
            ? fileEntry(entry.path, changedSkillMd, entry.mode)
            : entry,
        ),
      )

      // Act
      const check = await skillManager.update({
        dryRun: true,
        skillNames: ['alpha-skill'],
        exactSkills: true,
      })
      const apply = await skillManager.update({
        skillNames: ['alpha-skill'],
        exactSkills: true,
      })

      // Assert — the fork makes replacement unverifiable and survives both modes.
      expect(check.results[0].status).toBe('skipped')
      expect(apply.results[0].status).toBe('skipped')
      expect(await readFile(resourceForkPath)).toEqual(
        Buffer.from('resource fork notes'),
      )
    },
  )

  test('refuses check and apply when canonical files were locally edited, preserving every local byte', async () => {
    // Arrange — the user edited through an agent symlink, so the bytes live in
    // the canonical directory. Upstream then moves ahead, making a naive
    // wipe-and-recopy update destroy that edit.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const canonicalPath = join(sourceDir, 'alpha-skill', 'SKILL.md')
    const localEdit = `${ALPHA_SKILL_MD}
Local user notes that must survive.
`
    await writeFile(canonicalPath, localEdit, 'utf-8')
    const upstreamSkillMd = ALPHA_SKILL_MD.replace(
      'Body text here.',
      'Upstream replacement that must not erase local edits.',
    )
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(entry.path, upstreamSkillMd, entry.mode)
          : entry,
      ),
    )
    const beforeLockBytes = await readFile(lockPath, 'utf-8')
    const expectedSkip = {
      name: 'alpha-skill',
      status: 'skipped',
      userMessage:
        '"alpha-skill" differs from the recorded installation or cannot be verified, so automatic update refused to replace it. Review local modifications and reinstall manually if you want the upstream copy.',
    }

    // Act
    const check = await skillManager.update({ dryRun: true })

    // Assert — the check already predicts the conflict and writes nothing.
    expect(check.success).toBe(true)
    expect(check.results).toEqual([expectedSkip])
    expect(await readFile(canonicalPath, 'utf-8')).toBe(localEdit)
    expect(await readFile(lockPath, 'utf-8')).toBe(beforeLockBytes)

    // Act
    const apply = await skillManager.update()

    // Assert — mutation makes the same safe decision and preserves the edit.
    expect(apply.success).toBe(true)
    expect(apply.results).toEqual([expectedSkip])
    expect(await readFile(canonicalPath, 'utf-8')).toBe(localEdit)
    expect(await readFile(lockPath, 'utf-8')).toBe(beforeLockBytes)
  })

  test('refuses check and apply when local files were added to the canonical skill', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const addedPath = join(sourceDir, 'alpha-skill', 'local-notes.md')
    await writeFile(addedPath, 'user-added notes\n', 'utf-8')
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(
              entry.path,
              ALPHA_SKILL_MD.replace('Body text here.', 'Upstream v2.'),
              entry.mode,
            )
          : entry,
      ),
    )
    const beforeLockBytes = await readFile(lockPath, 'utf-8')

    // Act
    const check = await skillManager.update({ dryRun: true })
    const apply = await skillManager.update()

    // Assert
    expect(check.results).toEqual([
      {
        name: 'alpha-skill',
        status: 'skipped',
        userMessage:
          '"alpha-skill" differs from the recorded installation or cannot be verified, so automatic update refused to replace it. Review local modifications and reinstall manually if you want the upstream copy.',
      },
    ])
    expect(apply.results).toEqual(check.results)
    expect(await readFile(addedPath, 'utf-8')).toBe('user-added notes\n')
    expect(await readFile(lockPath, 'utf-8')).toBe(beforeLockBytes)
  })

  test('refuses check and apply when a local file hides in ignored node_modules noise', async () => {
    // Arrange — the lock hash intentionally ignores node_modules, but update
    // still deletes the whole canonical directory during replacement.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const addedPath = join(
      sourceDir,
      'alpha-skill',
      'node_modules',
      'local-note.txt',
    )
    await writeFile(addedPath, 'dependency-adjacent user notes\n', 'utf-8')
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(
              entry.path,
              ALPHA_SKILL_MD.replace(
                'Body text here.',
                'Ignored-noise upstream v2.',
              ),
              entry.mode,
            )
          : entry,
      ),
    )
    const beforeLockBytes = await readFile(lockPath, 'utf-8')
    const expectedSkip = {
      name: 'alpha-skill',
      status: 'skipped',
      userMessage:
        '"alpha-skill" differs from the recorded installation or cannot be verified, so automatic update refused to replace it. Review local modifications and reinstall manually if you want the upstream copy.',
    }

    // Act
    const check = await skillManager.update({ dryRun: true })
    const apply = await skillManager.update()

    // Assert — both modes predict the same conflict and preserve the hidden file.
    expect(check.results).toEqual([expectedSkip])
    expect(apply.results).toEqual([expectedSkip])
    expect(await readFile(addedPath, 'utf-8')).toBe(
      'dependency-adjacent user notes\n',
    )
    expect(await readFile(lockPath, 'utf-8')).toBe(beforeLockBytes)
  })

  test('refuses a legacy tree-hash update when a local file hides in ignored node_modules noise', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const lock = await readLock()
    lock.skills['alpha-skill'].skillFolderHash = ALPHA_LEGACY_TREE_HASH
    delete lock.skills['alpha-skill'].canonicalCopyHash
    await writeFile(lockPath, JSON.stringify(lock), 'utf-8')
    const addedPath = join(
      sourceDir,
      'alpha-skill',
      'node_modules',
      'legacy-local-note.txt',
    )
    await writeFile(addedPath, 'legacy dependency notes\n', 'utf-8')
    routeRepoTree('acme/skills', 'skills/alpha-skill', 'b'.repeat(40))
    const beforeLockBytes = await readFile(lockPath, 'utf-8')

    // Act
    const check = await skillManager.update({ dryRun: true })
    const apply = await skillManager.update()

    // Assert
    expect(check.results[0]).toMatchObject({
      name: 'alpha-skill',
      status: 'skipped',
    })
    expect(apply.results).toEqual(check.results)
    expect(await readFile(addedPath, 'utf-8')).toBe('legacy dependency notes\n')
    expect(await readFile(lockPath, 'utf-8')).toBe(beforeLockBytes)
  })

  test('refuses check and apply when the user restores copy-excluded metadata', async () => {
    // Arrange — metadata.json exists upstream but installation intentionally
    // omits it; restoring it is user-owned state even if bytes match upstream.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', [
      ...alphaFixtureEntries(),
      fileEntry('skills/alpha-skill/metadata.json', '{"local":true}\n'),
    ])
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const metadataPath = join(sourceDir, 'alpha-skill', 'metadata.json')
    await writeFile(metadataPath, '{"local":true}\n', 'utf-8')
    routeRepo('acme/skills', [
      ...alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(
              entry.path,
              ALPHA_SKILL_MD.replace(
                'Body text here.',
                'Metadata upstream v2.',
              ),
              entry.mode,
            )
          : entry,
      ),
      fileEntry('skills/alpha-skill/metadata.json', '{"local":true}\n'),
    ])

    // Act
    const check = await skillManager.update({ dryRun: true })
    const apply = await skillManager.update()

    // Assert
    expect(check.results[0]).toMatchObject({ status: 'skipped' })
    expect(apply.results).toEqual(check.results)
    expect(await readFile(metadataPath, 'utf-8')).toBe('{"local":true}\n')
  })

  test('refuses an update after a mode-only local canonical change', async () => {
    // Arrange — the CLI compatibility hash has no mode input; the canonical
    // digest must still prevent replacement from silently resetting 0700.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const scriptPath = join(sourceDir, 'alpha-skill', 'scripts', 'run.sh')
    await chmod(scriptPath, 0o700)
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(
              entry.path,
              ALPHA_SKILL_MD.replace('Body text here.', 'Mode upstream v2.'),
              entry.mode,
            )
          : entry,
      ),
    )

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.results[0]).toMatchObject({ status: 'skipped' })
    expect((await lstat(scriptPath)).mode & 0o777).toBe(0o700)
  })

  test('refuses to delete a user-created git directory inside the canonical skill', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const gitNotePath = join(
      sourceDir,
      'alpha-skill',
      '.git',
      'local-objects-note',
    )
    await mkdir(join(sourceDir, 'alpha-skill', '.git'), { recursive: true })
    await writeFile(gitNotePath, 'local vcs state\n', 'utf-8')
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(
              entry.path,
              ALPHA_SKILL_MD.replace(
                'Body text here.',
                'VCS-noise upstream v2.',
              ),
              entry.mode,
            )
          : entry,
      ),
    )

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.results[0]).toMatchObject({
      name: 'alpha-skill',
      status: 'skipped',
    })
    expect(await readFile(gitNotePath, 'utf-8')).toBe('local vcs state\n')
  })

  test('rejects wire-shaped update options instead of widening them into update-all', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const beforeLockBytes = await readFile(lockPath, 'utf-8')

    // Act — JavaScript callers can still pass the IPC field name directly.
    const outcome = await skillManager.update({
      dryRun: false,
      skills: ['alpha-skill'],
    } as never)

    // Assert
    expect(outcome).toEqual({
      success: false,
      results: [],
      userMessage: 'Unknown skill update option: skills',
    })
    expect(await readFile(lockPath, 'utf-8')).toBe(beforeLockBytes)
  })

  test('cancelling during pre-write verification prevents the first replacement write', async () => {
    // Arrange — abort exactly when the verification progress boundary fires;
    // the next write would otherwise be copySkillTree's wipe-and-recopy.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(
              entry.path,
              ALPHA_SKILL_MD.replace(
                'Body text here.',
                'Cancellation race upstream v2.',
              ),
              entry.mode,
            )
          : entry,
      ),
    )
    const beforeLockBytes = await readFile(lockPath, 'utf-8')
    const controller = new AbortController()
    let sawVerification = false

    // Act
    const outcome = await skillManager.update({
      signal: controller.signal,
      onProgress: (progress) => {
        if (progress.message.includes('Verifying the local installation')) {
          sawVerification = true
          controller.abort()
        }
      },
    })

    // Assert — verification ran, but no replacement crossed the write boundary.
    expect(sawVerification).toBe(true)
    expect(outcome.success).toBe(false)
    expect(outcome.userMessage).toBe('Update cancelled.')
    expect(outcome.results).toEqual([
      {
        name: 'alpha-skill',
        status: 'failed',
        userMessage: 'Update cancelled.',
      },
    ])
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(ALPHA_SKILL_MD)
    expect(await readFile(lockPath, 'utf-8')).toBe(beforeLockBytes)
  })

  test('refuses a legacy tree-hash update when the canonical skill was locally edited', async () => {
    // Arrange — the lock uses the real git-tree SHA form written by the old
    // CLI, so this exercises the legacy verification path rather than sha256.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const lock = await readLock()
    lock.skills['alpha-skill'].skillFolderHash = ALPHA_LEGACY_TREE_HASH
    delete lock.skills['alpha-skill'].canonicalCopyHash
    await writeFile(lockPath, JSON.stringify(lock), 'utf-8')
    routeRepoTree('acme/skills', 'skills/alpha-skill', 'b'.repeat(40))
    const canonicalPath = join(sourceDir, 'alpha-skill', 'SKILL.md')
    const localEdit = `${ALPHA_SKILL_MD}
Legacy local edit.
`
    await writeFile(canonicalPath, localEdit, 'utf-8')

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.results).toEqual([
      {
        name: 'alpha-skill',
        status: 'skipped',
        userMessage:
          '"alpha-skill" differs from the recorded installation or cannot be verified, so automatic update refused to replace it. Review local modifications and reinstall manually if you want the upstream copy.',
      },
    ])
    expect(await readFile(canonicalPath, 'utf-8')).toBe(localEdit)
  })

  test('reports an unsafe agent slot as skipped during dry-run without touching the user copy', async () => {
    // Arrange — replace the installed Claude symlink with a real directory,
    // then make upstream differ so a naive availability check would offer Update.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })
    const claudeSlot = join(sharedHome, '.claude', 'skills', 'alpha-skill')
    await rm(claudeSlot, { recursive: true, force: true })
    await mkdir(claudeSlot, { recursive: true })
    await writeFile(join(claudeSlot, 'SKILL.md'), 'user-owned copy\n', 'utf-8')
    const changedSkillMd = ALPHA_SKILL_MD.replace(
      'Body text here.',
      'Unsafe slot dry-run update.',
    )
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(entry.path, changedSkillMd, entry.mode)
          : entry,
      ),
    )
    const canonicalPath = join(sourceDir, 'alpha-skill', 'SKILL.md')
    const beforeCanonical = await readFile(canonicalPath, 'utf-8')
    const beforeLockBytes = await readFile(lockPath, 'utf-8')

    // Act
    const outcome = await skillManager.update({ dryRun: true })

    // Assert — the check predicts the same safe skip as mutation and writes nothing.
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([
      {
        name: 'alpha-skill',
        status: 'skipped',
        userMessage: `"alpha-skill" has an agent slot (${claudeSlot}) that is not a correct link to the recorded installation — a real file, a copy, or a broken or misdirected symlink — so automatic update refused to replace it. Inspect the slot and move it aside or remove it before updating.`,
      },
    ])
    expect(await readFile(join(claudeSlot, 'SKILL.md'), 'utf-8')).toBe(
      'user-owned copy\n',
    )
    expect(await readFile(canonicalPath, 'utf-8')).toBe(beforeCanonical)
    expect(await readFile(lockPath, 'utf-8')).toBe(beforeLockBytes)
  })

  test('updates the shared copy and names an old copy left in a folder installs no longer use', async () => {
    // Arrange — Cursor reads the shared source, but a real copy from before is
    // still in its own folder and can keep serving the old version.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const oldCopy = join(sharedHome, '.cursor', 'skills', 'alpha-skill')
    await mkdir(oldCopy, { recursive: true })
    await writeFile(join(oldCopy, 'SKILL.md'), 'old copy\n', 'utf-8')
    const changedSkillMd = ALPHA_SKILL_MD.replace(
      'Body text here.',
      'Shared copy v2.',
    )
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(entry.path, changedSkillMd, entry.mode)
          : entry,
      ),
    )
    const userMessage = `This update does not change ${oldCopy}. An agent that reads it from there can still load the old version.`

    // Act
    const check = await skillManager.update({ dryRun: true })
    const apply = await skillManager.update({
      skillNames: ['alpha-skill'],
      exactSkills: true,
    })

    // Assert — the leftover is reported, but does not block the update.
    expect(check.results).toEqual([
      { name: 'alpha-skill', status: 'update-available', userMessage },
    ])
    expect(apply).toEqual({
      success: true,
      results: [{ name: 'alpha-skill', status: 'updated', userMessage }],
    })
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(changedSkillMd)
    expect(await readFile(join(oldCopy, 'SKILL.md'), 'utf-8')).toBe(
      'old copy\n',
    )
  })

  test('says nothing about a leftover link that already loads the shared copy', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    await mkdir(join(sharedHome, '.cursor', 'skills'), { recursive: true })
    await symlink(
      join('..', '..', '.agents', 'skills', 'alpha-skill'),
      join(sharedHome, '.cursor', 'skills', 'alpha-skill'),
    )
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(
              entry.path,
              ALPHA_SKILL_MD.replace('Body text here.', 'Shared copy v2.'),
              entry.mode,
            )
          : entry,
      ),
    )

    // Act
    const outcome = await skillManager.update({
      skillNames: ['alpha-skill'],
      exactSkills: true,
    })

    // Assert
    expect(outcome.results).toEqual([
      { name: 'alpha-skill', status: 'updated' },
    ])
  })

  test('detects a legacy 40-hex upstream tree change but refuses replacement without a canonical digest', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    const oldTreeSha = ALPHA_LEGACY_TREE_HASH
    const newTreeSha = 'b'.repeat(40)
    routeRepoTree('acme/skills', 'skills/alpha-skill', newTreeSha)
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const lock = await readLock()
    lock.skills['alpha-skill'] = {
      source: 'acme/skills',
      sourceType: 'github',
      sourceUrl: 'https://github.com/acme/skills.git',
      skillPath: 'skills/alpha-skill/SKILL.md',
      skillFolderHash: oldTreeSha,
      installedAt: '2026-01-01T00:00:00.000Z',
    }
    await writeFile(lockPath, JSON.stringify(lock), 'utf-8')

    // Act
    const outcome = await skillManager.update()

    // Assert — the tree-SHA comparison detects upstream drift, but without a
    // canonical digest replacement fails closed instead of risking local bytes.
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([
      {
        name: 'alpha-skill',
        status: 'skipped',
        userMessage:
          '"alpha-skill" differs from the recorded installation or cannot be verified, so automatic update refused to replace it. Review local modifications and reinstall manually if you want the upstream copy.',
      },
    ])
    expect((await readLock()).skills['alpha-skill'].skillFolderHash).toBe(
      oldTreeSha,
    )
  })

  test('does not treat a normalized-equivalent upstream skill as the moved copy of a missing raw name', async () => {
    // Arrange — `foo_bar` and `foo-bar` normalize similarly but are distinct
    // lock keys. When only the latter remains upstream, the former is missing.
    const { skillManager } = await managerModule
    const originalSkillMd =
      '---\nname: foo_bar\ndescription: Original raw-name fixture\n---\n'
    const renamedLookalikeMd =
      '---\nname: foo-bar\ndescription: Distinct lookalike skill\n---\n'
    routeRepo('acme/skills', [
      dirEntry('skills'),
      dirEntry('skills/original'),
      fileEntry('skills/original/SKILL.md', originalSkillMd),
    ])
    await skillManager.install({ source: 'acme/skills', agents: [] })
    routeRepo('acme/skills', [
      dirEntry('skills'),
      dirEntry('skills/lookalike'),
      fileEntry('skills/lookalike/SKILL.md', renamedLookalikeMd),
    ])

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([
      {
        name: 'foo_bar',
        status: 'missing-upstream',
        userMessage:
          '"foo_bar" is missing upstream. The installed copy was left untouched.',
      },
    ])
    expect(
      await readFile(join(sourceDir, 'foo_bar', 'SKILL.md'), 'utf-8'),
    ).toBe(originalSkillMd)
  })

  test('fails instead of reporting a successful empty update when the lock has an invalid shape', async () => {
    // Arrange
    const { skillManager } = await managerModule
    await writeFile(
      lockPath,
      JSON.stringify({ version: 3, skills: null }),
      'utf-8',
    )

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.results).toEqual([])
    expect(outcome.userMessage).toBe(
      'Skill update failed: Skill lock has an invalid shape',
    )
  })

  test('fails instead of reporting a successful empty update when lock skills is an array', async () => {
    // Arrange
    const { skillManager } = await managerModule
    await writeFile(
      lockPath,
      JSON.stringify({ version: 3, skills: [] }),
      'utf-8',
    )

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.results).toEqual([])
    expect(outcome.userMessage).toBe(
      'Skill update failed: Skill lock has an invalid shape',
    )
  })

  test('fails instead of reporting a successful empty update when the lock is corrupt', async () => {
    // Arrange
    const { skillManager } = await managerModule
    await writeFile(lockPath, '{ "version": 3, "skills": { ', 'utf-8')

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.results).toEqual([])
    expect(outcome.userMessage).toBe(
      'Skill update failed: Skill lock is corrupted and cannot be checked for updates',
    )
  })

  test('follows a skill moved below the install-time discovery depth instead of reporting it missing upstream', async () => {
    // Arrange — both locations are deeper than the depth-5 fallback used for
    // install discovery; update's full-tree scan must not inherit that limit.
    const { skillManager } = await managerModule
    const originalDir = 'deep/one/two/three/four/five/six/deep-skill'
    const movedDir = 'moved/one/two/three/four/five/six/deep-skill'
    const deepSkillMd =
      '---\n' +
      'name: deep-skill\n' +
      'description: Deep moved skill\n' +
      '---\n' +
      '# Deep\n'
    routeRepo('acme/skills', [
      fileEntry(`${originalDir}/SKILL.md`, deepSkillMd),
    ])
    const installOutcome = await skillManager.install({
      source: `acme/skills/${originalDir}`,
      agents: [],
    })
    expect(installOutcome.success).toBe(true)
    routeRepo('acme/skills', [fileEntry(`${movedDir}/SKILL.md`, deepSkillMd)])

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([{ name: 'deep-skill', status: 'updated' }])
    expect((await readLock()).skills['deep-skill'].skillPath).toBe(
      `${movedDir}/SKILL.md`,
    )
  })

  test('checks a skill installed from a dist subpath instead of reporting it missing upstream', async () => {
    // Arrange — install scopes discovery directly to the dist subpath, while
    // update scans from the repo root where dist is ordinarily skipped noise.
    const { skillManager } = await managerModule
    const distSkillMd =
      '---\n' +
      'name: dist-skill\n' +
      'description: Dist subpath skill\n' +
      '---\n' +
      '# Dist\n'
    routeRepo('acme/skills', [fileEntry('dist/example/SKILL.md', distSkillMd)])
    const installOutcome = await skillManager.install({
      source: 'acme/skills/dist/example',
      agents: [],
    })
    expect(installOutcome.success).toBe(true)

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([{ name: 'dist-skill', status: 'current' }])
  })

  test('reports an upstream-missing skill without deleting the installed copy', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    routeRepo('acme/skills', betaFixtureEntries())

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(true)
    expect(outcome.results[0]).toMatchObject({
      name: 'alpha-skill',
      status: 'missing-upstream',
    })
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(ALPHA_SKILL_MD)
    expect((await readLock()).skills['alpha-skill']).toBeDefined()
  })

  test('skips local-path lock entries with a UI-safe reason', async () => {
    // Arrange
    const { skillManager } = await managerModule
    await writeFile(
      lockPath,
      JSON.stringify({
        version: 3,
        skills: {
          'local-skill': {
            source: '/tmp/local-skill',
            sourceType: 'local',
            skillPath: 'SKILL.md',
            skillFolderHash: ALPHA_CLI_HASH,
          },
        },
        dismissed: {},
      }),
      'utf-8',
    )

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([
      {
        name: 'local-skill',
        status: 'skipped',
        userMessage:
          '"local-skill" was installed from a local path and cannot be updated automatically.',
      },
    ])
  })

  test('follows a moved upstream skill path and refreshes the lock skillPath', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const movedEntries = alphaFixtureEntries().map((entry) => ({
      ...entry,
      path: entry.path.replace(/^skills\/alpha-skill/, 'moved/alpha-skill'),
    }))
    routeRepo('acme/skills', movedEntries)

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([
      { name: 'alpha-skill', status: 'updated' },
    ])
    expect((await readLock()).skills['alpha-skill'].skillPath).toBe(
      'moved/alpha-skill/SKILL.md',
    )
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(ALPHA_SKILL_MD)
  })

  test('uses the exact locked path to disambiguate duplicate upstream skill names', async () => {
    // Arrange — the original path still exists, plus a same-name copy elsewhere.
    const { skillManager } = await managerModule
    const duplicateEntries = [
      ...alphaFixtureEntries(),
      dirEntry('duplicate'),
      dirEntry('duplicate/alpha-copy'),
      fileEntry('duplicate/alpha-copy/SKILL.md', ALPHA_SKILL_MD),
    ]
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    routeRepo('acme/skills', duplicateEntries)

    // Act
    const outcome = await skillManager.update()

    // Assert — exact `skills/alpha-skill/SKILL.md` wins, so no ambiguity is reported.
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([
      { name: 'alpha-skill', status: 'current' },
    ])
  })

  test('skips a skill whose upstream name exists in multiple non-exact locations', async () => {
    // Arrange — both upstream copies moved away from the locked path.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const beforeBytes = await readFile(
      join(sourceDir, 'alpha-skill', 'SKILL.md'),
      'utf-8',
    )
    routeRepo('acme/skills', [
      dirEntry('one'),
      dirEntry('one/alpha-skill'),
      fileEntry('one/alpha-skill/SKILL.md', ALPHA_SKILL_MD),
      dirEntry('two'),
      dirEntry('two/alpha-skill'),
      fileEntry('two/alpha-skill/SKILL.md', ALPHA_SKILL_MD),
    ])

    // Act
    const outcome = await skillManager.update()

    // Assert — success remains true because a safe skip is not a failure.
    expect(outcome.success).toBe(true)
    expect(outcome.results[0]).toMatchObject({
      name: 'alpha-skill',
      status: 'skipped',
    })
    expect(outcome.results[0].userMessage).toContain(
      'multiple upstream locations',
    )
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(beforeBytes)
  })

  test('reports a fetch failure per item without changing the local install or lock', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const beforeLock = await readFile(lockPath, 'utf-8')
    fixture.routes.set('/acme/skills/tar.gz/main', {
      status: 500,
      body: 'boom',
    })

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.results[0]).toMatchObject({
      name: 'alpha-skill',
      status: 'failed',
    })
    expect(outcome.userMessage).toContain('alpha-skill')
    expect(await readFile(lockPath, 'utf-8')).toBe(beforeLock)
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(ALPHA_SKILL_MD)
  })

  test('returns a cancelled failure before fetching and leaves disk untouched', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const beforeLock = await readFile(lockPath, 'utf-8')
    const controller = new AbortController()
    controller.abort()

    // Act
    const outcome = await skillManager.update({ signal: controller.signal })

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.userMessage).toBe('Update cancelled.')
    expect(outcome.results).toEqual([
      {
        name: 'alpha-skill',
        status: 'failed',
        userMessage: 'Update cancelled.',
      },
    ])
    expect(await readFile(lockPath, 'utf-8')).toBe(beforeLock)
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(ALPHA_SKILL_MD)
  })

  test('updates only the case-insensitively selected lock entries', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', [
      ...alphaFixtureEntries(),
      ...betaFixtureEntries(),
    ])
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const changedSkillMd = ALPHA_SKILL_MD.replace(
      'Body text here.',
      'Selected update.',
    )
    routeRepo('acme/skills', [
      ...alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(entry.path, changedSkillMd, entry.mode)
          : entry,
      ),
      ...betaFixtureEntries(),
    ])

    // Act
    const outcome = await skillManager.update({
      skillNames: ['ALPHA-skill'],
    })

    // Assert
    expect(outcome.results).toEqual([
      { name: 'alpha-skill', status: 'updated' },
    ])
    expect(
      (await readLock()).skills['Beta Skill'].skillFolderHash,
    ).toBeDefined()
  })

  test('compares a root-level legacy tree hash against the repository root tree SHA', async () => {
    // Arrange — install a root SKILL.md fixture, then rewrite only the hash
    // into the legacy 40-hex form the real CLI writes.
    const { skillManager } = await managerModule
    const rootSha = 'd'.repeat(40)
    routeRepo('acme/root-skill', [
      fileEntry('SKILL.md', ALPHA_SKILL_MD),
      fileEntry('scripts/run.sh', ALPHA_RUN_SH, 0o755),
    ])
    routeRepoTree('acme/root-skill', '', 'unused-folder-sha', rootSha)
    await skillManager.install({ source: 'acme/root-skill', agents: [] })
    const lock = await readLock()
    lock.skills['alpha-skill'].skillFolderHash = rootSha
    await writeFile(lockPath, JSON.stringify(lock), 'utf-8')

    // Act
    const outcome = await skillManager.update()

    // Assert — the root sha match means no needless reinstall or lock rewrite.
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([
      { name: 'alpha-skill', status: 'current' },
    ])
    expect((await readLock()).skills['alpha-skill'].skillFolderHash).toBe(
      rootSha,
    )
  })

  test('skips a malformed lock entry without failing the whole update run', async () => {
    // Arrange — valid JSON, but the entry lacks the source string update needs.
    const { skillManager } = await managerModule
    await writeFile(
      lockPath,
      JSON.stringify({
        version: 3,
        skills: {
          'broken-skill': {
            sourceType: 'github',
            skillPath: 'skills/broken-skill/SKILL.md',
            skillFolderHash: ALPHA_CLI_HASH,
          },
        },
        dismissed: {},
      }),
      'utf-8',
    )

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([
      {
        name: 'broken-skill',
        status: 'skipped',
        userMessage:
          '"broken-skill" has no recorded source, so it cannot be checked for updates.',
      },
    ])
  })

  test('skips malformed and unsupported lock entries independently instead of failing the whole run', async () => {
    // Arrange
    const { skillManager } = await managerModule
    await writeFile(
      lockPath,
      JSON.stringify({
        version: 3,
        skills: {
          'null-entry': null,
          'unsupported-type': {
            source: 'acme/skills',
            sourceType: 'well-known',
            skillPath: 'skills/x/SKILL.md',
            skillFolderHash: ALPHA_CLI_HASH,
          },
          'missing-skill-path': {
            source: 'acme/skills',
            sourceType: 'github',
            skillFolderHash: ALPHA_CLI_HASH,
          },
          'missing-hash': {
            source: 'acme/skills',
            sourceType: 'github',
            skillPath: 'skills/x/SKILL.md',
          },
          'bad-ref': {
            source: 'acme/skills',
            sourceType: 'github',
            skillPath: 'skills/x/SKILL.md',
            skillFolderHash: ALPHA_CLI_HASH,
            ref: 42,
          },
          'empty-ref': {
            source: 'acme/skills',
            sourceType: 'github',
            skillPath: 'skills/x/SKILL.md',
            skillFolderHash: ALPHA_CLI_HASH,
            ref: '',
          },
          'unparseable-source': {
            source: 'not a github source',
            sourceType: 'github',
            skillPath: 'skills/x/SKILL.md',
            skillFolderHash: ALPHA_CLI_HASH,
          },
        },
        dismissed: {},
      }),
      'utf-8',
    )

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([
      {
        name: 'null-entry',
        status: 'skipped',
        userMessage:
          '"null-entry" has a malformed lock entry and cannot be checked for updates.',
      },
      {
        name: 'unsupported-type',
        status: 'skipped',
        userMessage:
          '"unsupported-type" uses unsupported source type "well-known" and cannot be updated automatically.',
      },
      {
        name: 'missing-skill-path',
        status: 'skipped',
        userMessage:
          '"missing-skill-path" has no recorded skill path, so its upstream location cannot be checked.',
      },
      {
        name: 'missing-hash',
        status: 'skipped',
        userMessage:
          '"missing-hash" has no recorded version hash, so it cannot be checked for updates.',
      },
      {
        name: 'bad-ref',
        status: 'skipped',
        userMessage:
          '"bad-ref" has a malformed pinned ref, so it cannot be checked safely.',
      },
      {
        name: 'empty-ref',
        status: 'skipped',
        userMessage:
          '"empty-ref" has a malformed pinned ref, so it cannot be checked safely.',
      },
      {
        name: 'unparseable-source',
        status: 'skipped',
        userMessage:
          '"unparseable-source" has an unsupported source and cannot be updated automatically.',
      },
    ])
  })

  test('does not let a malformed same-repository lock entry poison resolution for a valid skill', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const lock = await readLock()
    lock.skills['bad-neighbor'] = {
      source: 'acme/skills',
      sourceType: 'github',
      skillPath: 42,
      skillFolderHash: ALPHA_CLI_HASH,
    }
    Object.assign(lock.skills, { 'null-neighbor': null })
    lock.skills['sourceless-neighbor'] = {
      sourceType: 'github',
      skillPath: 'skills/x/SKILL.md',
      skillFolderHash: ALPHA_CLI_HASH,
    }
    lock.skills['bad-ref-neighbor'] = {
      source: 'acme/skills',
      sourceType: 'github',
      skillPath: 'skills/x/SKILL.md',
      skillFolderHash: ALPHA_CLI_HASH,
      ref: 42,
    }
    await writeFile(lockPath, JSON.stringify(lock), 'utf-8')

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([
      { name: 'alpha-skill', status: 'current' },
      {
        name: 'bad-neighbor',
        status: 'skipped',
        userMessage:
          '"bad-neighbor" has no recorded skill path, so its upstream location cannot be checked.',
      },
      {
        name: 'null-neighbor',
        status: 'skipped',
        userMessage:
          '"null-neighbor" has a malformed lock entry and cannot be checked for updates.',
      },
      {
        name: 'sourceless-neighbor',
        status: 'skipped',
        userMessage:
          '"sourceless-neighbor" has no recorded source, so it cannot be checked for updates.',
      },
      {
        name: 'bad-ref-neighbor',
        status: 'skipped',
        userMessage:
          '"bad-ref-neighbor" has a malformed pinned ref, so it cannot be checked safely.',
      },
    ])
  })

  test('skips a stale lock entry whose canonical installation is only a file', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    await rm(join(sourceDir, 'alpha-skill'), { recursive: true, force: true })
    await writeFile(join(sourceDir, 'alpha-skill'), 'not a directory', 'utf-8')

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([
      {
        name: 'alpha-skill',
        status: 'skipped',
        userMessage:
          '"alpha-skill" has a lock entry but no canonical installation, so update left it untouched.',
      },
    ])
  })

  test('skips a stale lock entry whose canonical installation is missing', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    await rm(join(sourceDir, 'alpha-skill'), { recursive: true, force: true })

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([
      {
        name: 'alpha-skill',
        status: 'skipped',
        userMessage:
          '"alpha-skill" has a lock entry but no canonical installation, so update left it untouched.',
      },
    ])
  })

  test('fails a legacy tree-hash item when GitHub tree metadata is unavailable', async () => {
    // Arrange — the tarball exists, but the recursive-tree route intentionally
    // does not, matching a private/rate-limited GitHub metadata failure.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const lock = await readLock()
    lock.skills['alpha-skill'].skillFolderHash = 'a'.repeat(40)
    delete lock.skills['alpha-skill'].canonicalCopyHash
    await writeFile(lockPath, JSON.stringify(lock), 'utf-8')

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.results).toHaveLength(1)
    expect(outcome.results[0]).toMatchObject({
      name: 'alpha-skill',
      status: 'failed',
    })
    expect(outcome.results[0].userMessage).toContain(
      '"alpha-skill" could not be checked:',
    )
  })

  test('fails a legacy tree-hash item when the upstream folder has no readable tree hash', async () => {
    // Arrange — tree metadata answers, but not for the locked skill folder.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    routeRepoTree('acme/skills', 'skills/other-skill', 'b'.repeat(40))
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const lock = await readLock()
    lock.skills['alpha-skill'].skillFolderHash = 'a'.repeat(40)
    delete lock.skills['alpha-skill'].canonicalCopyHash
    await writeFile(lockPath, JSON.stringify(lock), 'utf-8')

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.results).toEqual([
      {
        name: 'alpha-skill',
        status: 'failed',
        userMessage: '"alpha-skill" has no readable upstream tree hash.',
      },
    ])
  })

  test('fails only the affected item when an upstream file cannot be hashed', async () => {
    // Arrange — discovery reads SKILL.md successfully, while a second file in
    // the same skill is unreadable when the content hash is computed.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const changedAlphaMd = ALPHA_SKILL_MD.replace(
      '# Alpha\n',
      '# Alpha\nAlpha changed before the unreadable file.\n',
    )
    routeRepo('acme/skills', [
      ...alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(entry.path, changedAlphaMd, entry.mode)
          : entry,
      ),
      fileEntry('skills/alpha-skill/unreadable.txt', 'secret', 0o100),
    ])

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.results).toHaveLength(1)
    expect(outcome.results[0]).toMatchObject({
      name: 'alpha-skill',
      status: 'failed',
    })
    expect(outcome.results[0].userMessage).toContain(
      '"alpha-skill" could not be updated:',
    )
  })

  test('skips the update when an existing agent slot cannot be inspected safely', async () => {
    // Arrange — chmod the skills parent rather than the slot itself: lstat
    // needs execute permission on the parent, so the occupant is unreadable.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })
    const changedAlphaMd = ALPHA_SKILL_MD.replace(
      '# Alpha\n',
      '# Alpha\nAlpha changed before the unreadable slot.\n',
    )
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(entry.path, changedAlphaMd, entry.mode)
          : entry,
      ),
    )
    const claudeSkillsDir = join(sharedHome, '.claude', 'skills')
    await chmod(claudeSkillsDir, 0o000)

    try {
      // Act
      const outcome = await skillManager.update()

      // Assert
      expect(outcome.success).toBe(true)
      expect(outcome.results).toHaveLength(1)
      expect(outcome.results[0]).toMatchObject({
        name: 'alpha-skill',
        status: 'skipped',
      })
      expect(outcome.results[0].userMessage).toContain(
        'automatic update refused to replace it',
      )
    } finally {
      await chmod(claudeSkillsDir, 0o755)
    }
  })

  test('keeps the completed item updated when cancellation happens before the next item in the same repo group', async () => {
    // Arrange — both rows change upstream. Aborting during beta's pre-write
    // verification is after alpha fully completed but before beta can write.
    const { skillManager } = await managerModule
    const combinedEntries = () => [
      ...alphaFixtureEntries(),
      ...betaFixtureEntries(),
    ]
    routeRepo('acme/skills', combinedEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const changedAlphaMd = ALPHA_SKILL_MD.replace(
      '# Alpha\n',
      '# Alpha\nAlpha completed before cancellation.\n',
    )
    const changedBetaMd = BETA_SKILL_MD.replace(
      '# Beta\n',
      '# Beta\nBeta must remain untouched.\n',
    )
    routeRepo(
      'acme/skills',
      combinedEntries().map((entry) => {
        if (entry.path === 'skills/alpha-skill/SKILL.md') {
          return fileEntry(entry.path, changedAlphaMd, entry.mode)
        }
        if (entry.path === 'skills/beta-skill/SKILL.md') {
          return fileEntry(entry.path, changedBetaMd, entry.mode)
        }
        return entry
      }),
    )
    const controller = new AbortController()

    // Act
    const outcome = await skillManager.update({
      signal: controller.signal,
      onProgress: (progress) => {
        if (progress.phase === 'writing-lock') controller.abort()
      },
    })

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.userMessage).toBe('Update cancelled.')
    expect(outcome.results).toEqual([
      { name: 'alpha-skill', status: 'updated' },
      {
        name: 'Beta Skill',
        status: 'failed',
        userMessage: 'Update cancelled.',
      },
    ])
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(changedAlphaMd)
    expect(
      await readFile(join(sourceDir, 'beta-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(BETA_SKILL_MD)
  })

  test('cancels while legacy tree metadata is still fetching without reporting a successful check', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    fixture.routes.set('/repos/acme/skills/git/trees/main?recursive=1', {
      status: 200,
      body: '',
      hang: true,
    })
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const lock = await readLock()
    lock.skills['alpha-skill'].skillFolderHash = 'a'.repeat(40)
    delete lock.skills['alpha-skill'].canonicalCopyHash
    await writeFile(lockPath, JSON.stringify(lock), 'utf-8')
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 20)

    // Act
    const outcome = await skillManager.update({ signal: controller.signal })

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.userMessage).toBe('Update cancelled.')
    expect(outcome.results).toEqual([
      {
        name: 'alpha-skill',
        status: 'failed',
        userMessage: 'Update cancelled.',
      },
    ])
  })

  test('skips lock keys that sanitize to the same on-disk directory instead of letting one wipe the other', async () => {
    // Arrange — two separately-written lock records collapse to one sanitized
    // directory name, a state the install-time batch guard cannot prevent.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const lock = await readLock()
    lock.skills['Alpha-Skill'] = { ...lock.skills['alpha-skill'] }
    await writeFile(lockPath, JSON.stringify(lock), 'utf-8')

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([
      {
        name: 'alpha-skill',
        status: 'skipped',
        userMessage:
          '"alpha-skill" shares an on-disk directory name with "Alpha-Skill", so automatic update cannot choose safely.',
      },
      {
        name: 'Alpha-Skill',
        status: 'skipped',
        userMessage:
          '"Alpha-Skill" shares an on-disk directory name with "alpha-skill", so automatic update cannot choose safely.',
      },
    ])
  })

  test('does not expand the agent footprint when updating a changed skill', async () => {
    // Arrange — install with no non-universal agent targets.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const changedSkillMd = ALPHA_SKILL_MD.replace(
      'Body text here.',
      'Footprint update.',
    )
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(entry.path, changedSkillMd, entry.mode)
          : entry,
      ),
    )

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.results).toEqual([
      { name: 'alpha-skill', status: 'updated' },
    ])
    await expect(
      lstat(join(sharedHome, '.claude', 'skills', 'alpha-skill')),
    ).rejects.toThrow()
  })

  test('refuses replacement when canonical bytes change during update staging', async () => {
    // Arrange — upstream changed, then the user writes through the canonical
    // tree after verification but before the staged replacement is ready.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(
              entry.path,
              ALPHA_SKILL_MD.replace('Body text here.', 'Race upstream v2.'),
              entry.mode,
            )
          : entry,
      ),
    )
    const racePath = join(sourceDir, 'alpha-skill', 'race-note.md')

    // Act
    const outcome = await skillManager.update({
      onProgress: (progress) => {
        if (progress.phase === 'copying') {
          writeFileSync(racePath, 'saved during staging\n', 'utf-8')
        }
      },
    })

    // Assert
    expect(outcome.results[0]).toMatchObject({
      name: 'alpha-skill',
      status: 'skipped',
    })
    expect(await readFile(racePath, 'utf-8')).toBe('saved during staging\n')
  })

  test('refuses replacement when an agent symlink becomes a real directory during update staging', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(
              entry.path,
              ALPHA_SKILL_MD.replace(
                'Body text here.',
                'Agent race upstream v2.',
              ),
              entry.mode,
            )
          : entry,
      ),
    )
    const claudeSlot = join(sharedHome, '.claude', 'skills', 'alpha-skill')
    const sentinelPath = join(claudeSlot, 'sentinel.txt')

    // Act — replace the scanned symlink with a real directory during staging.
    const outcome = await skillManager.update({
      onProgress: (progress) => {
        if (progress.phase === 'copying') {
          rmSync(claudeSlot, { recursive: true, force: true })
          mkdirSync(claudeSlot, { recursive: true })
          writeFileSync(sentinelPath, 'user occupant\n', 'utf-8')
        }
      },
    })

    // Assert
    expect(outcome.results[0]).toMatchObject({
      name: 'alpha-skill',
      status: 'skipped',
    })
    expect(await readFile(sentinelPath, 'utf-8')).toBe('user occupant\n')
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(ALPHA_SKILL_MD)
  })

  test('rolls back canonical bytes when an agent slot becomes occupied during linking', async () => {
    // Arrange — the pre-replacement slot scan has already passed when the
    // occupant appears, so placement itself must refuse deletion and rollback.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(
              entry.path,
              ALPHA_SKILL_MD.replace('Body text here.', 'Late agent race v2.'),
              entry.mode,
            )
          : entry,
      ),
    )
    const claudeSlot = join(sharedHome, '.claude', 'skills', 'alpha-skill')
    const sentinelPath = join(claudeSlot, 'sentinel.txt')
    const beforeLockBytes = await readFile(lockPath, 'utf-8')

    // Act
    const outcome = await skillManager.update({
      onProgress: (progress) => {
        if (progress.phase === 'linking') {
          rmSync(claudeSlot, { recursive: true, force: true })
          mkdirSync(claudeSlot, { recursive: true })
          writeFileSync(sentinelPath, 'late user occupant\n', 'utf-8')
        }
      },
    })

    // Assert — the user occupant survives, and rollback pairs the old bytes
    // with the still-unchanged old lock instead of stranding the update.
    expect(outcome.results[0]).toMatchObject({
      name: 'alpha-skill',
      status: 'skipped',
    })
    expect(await readFile(sentinelPath, 'utf-8')).toBe('late user occupant\n')
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(ALPHA_SKILL_MD)
    expect(await readFile(lockPath, 'utf-8')).toBe(beforeLockBytes)
    const backupRoot = join(sourceDir, '.skill-backups')
    const publishedBackups = (await readdir(backupRoot)).filter((name) =>
      name.endsWith('-published'),
    )
    expect(publishedBackups).toHaveLength(1)
    expect(
      await readFile(
        join(backupRoot, publishedBackups[0], 'SKILL.md'),
        'utf-8',
      ),
    ).toContain('Late agent race v2.')
  })

  test('preserves a collided rollback symlink and reports rollback failure', async () => {
    // Arrange — a symlink added during staging is user drift, so final baseline
    // verification refuses replacement and rollback must restore it. The child
    // process waits for the canonical absent window, then claims the same child
    // symlink as soon as rollback recreates the root.
    const { skillManager } = await managerModule
    const largeEntries = alphaFixtureEntries()
    for (let index = 0; index < 80; index += 1) {
      largeEntries.push(
        fileEntry(
          `skills/alpha-skill/blob-${index}.txt`,
          `${index}:${'x'.repeat(20_000)}`,
        ),
      )
    }
    routeRepo('acme/skills', largeEntries)
    await skillManager.install({ source: 'acme/skills', agents: [] })
    routeRepo(
      'acme/skills',
      largeEntries.map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(
              entry.path,
              ALPHA_SKILL_MD.replace('Body text here.', 'Symlink rollback v2.'),
              entry.mode,
            )
          : entry,
      ),
    )
    const canonicalDir = join(sourceDir, 'alpha-skill')
    const collisionLink = join(canonicalDir, 'zz-restore-link')
    let driftAdded = false
    const racer = spawn(
      '/bin/sh',
      [
        '-c',
        'while [ -e "$CANON" ] || [ -L "$CANON" ]; do sleep 0.001; done; while [ ! -d "$CANON" ]; do sleep 0.001; done; ln -s user-target "$CANON/zz-restore-link" 2>/dev/null',
      ],
      { env: { ...process.env, CANON: canonicalDir } },
    )

    // Act
    let outcome
    try {
      outcome = await skillManager.update({
        skillNames: ['alpha-skill'],
        exactSkills: true,
        onProgress: (progress) => {
          if (progress.phase !== 'copying' || driftAdded) return
          driftAdded = true
          try {
            symlinkSync('backup-target', collisionLink)
          } catch {
            // A duplicate progress event must not fail the update itself.
          }
        },
      })
    } finally {
      racer.kill()
    }

    // Assert — rollback must not unlink the newer symlink even though the backup
    // has a different target text; both filesystem objects remain recoverable.
    expect(driftAdded).toBe(true)
    expect(outcome.results[0]).toMatchObject({
      name: 'alpha-skill',
      status: 'failed',
    })
    expect(outcome.results[0].userMessage).toContain('Rollback incomplete')
    expect(await readlink(collisionLink)).toBe('user-target')
    const backupRoot = join(sourceDir, '.skill-backups')
    const backupNames = (await readdir(backupRoot)).filter(
      (name) => !name.endsWith('-published'),
    )
    expect(backupNames.length).toBeGreaterThan(0)
    expect(
      await readlink(join(backupRoot, backupNames[0], 'zz-restore-link')),
    ).toBe('backup-target')
  }, 15_000)

  test('treats a lexically-canonical but physically broken agent symlink as unsafe', async () => {
    // Arrange — `missing/..` normalizes to the canonical path lexically, but the
    // kernel cannot traverse `missing`, so the agent-facing link is broken.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(
              entry.path,
              ALPHA_SKILL_MD.replace('Body text here.', 'Broken link v2.'),
              entry.mode,
            )
          : entry,
      ),
    )
    const claudeSlot = join(sharedHome, '.claude', 'skills', 'alpha-skill')
    await rm(claudeSlot, { force: true })
    await symlink('../../.agents/skills/alpha-skill/missing/..', claudeSlot)
    const brokenTargetText = await readlink(claudeSlot)

    // Act
    const check = await skillManager.update({ dryRun: true })
    const apply = await skillManager.update({
      skillNames: ['alpha-skill'],
      exactSkills: true,
    })

    // Assert — neither mode reuses the broken link or deletes its target text.
    expect(check.results[0]).toMatchObject({
      name: 'alpha-skill',
      status: 'skipped',
    })
    expect(apply.results[0]).toMatchObject({
      name: 'alpha-skill',
      status: 'skipped',
    })
    expect(await readlink(claudeSlot)).toBe(brokenTargetText)
  })

  test('preserves both a canonical-path collision and the backup when restoration cannot claim the path', async () => {
    // Arrange — a large tree makes the absent-path verification window real;
    // the watcher then recreates the canonical pathname as a regular file.
    const { skillManager } = await managerModule
    const largeEntries = alphaFixtureEntries()
    for (let index = 0; index < 80; index += 1) {
      largeEntries.push(
        fileEntry(
          `skills/alpha-skill/blob-${index}.txt`,
          `${index}:${'x'.repeat(20_000)}`,
        ),
      )
    }
    routeRepo('acme/skills', largeEntries)
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const changedEntries = largeEntries.map((entry) =>
      entry.path === 'skills/alpha-skill/SKILL.md'
        ? fileEntry(
            entry.path,
            ALPHA_SKILL_MD.replace('Body text here.', 'Collision upstream v2.'),
            entry.mode,
          )
        : entry,
    )
    routeRepo('acme/skills', changedEntries)
    const canonicalDir = join(sourceDir, 'alpha-skill')
    let stopWatching = false
    const collision = { created: false }
    const watcher = (async () => {
      while (!stopWatching && !collision.created) {
        try {
          await writeFile(canonicalDir, 'collision occupant\n', { flag: 'wx' })
          collision.created = true
        } catch {
          await new Promise((resolve) => setImmediate(resolve))
        }
      }
    })()

    // Act
    const outcome = await skillManager.update({
      skillNames: ['alpha-skill'],
      exactSkills: true,
    })
    stopWatching = true
    await watcher

    // Assert — the second occupant is not overwritten, and the displaced tree
    // remains recoverable under the retained backup instead of disappearing.
    expect(collision.created).toBe(true)
    expect(outcome.results[0]).toMatchObject({
      name: 'alpha-skill',
      status: 'failed',
    })
    expect(await readFile(canonicalDir, 'utf-8')).toBe('collision occupant\n')
    const backupRoot = join(sourceDir, '.skill-backups')
    const backupNames = (await readdir(backupRoot)).filter(
      (name) => !name.endsWith('-published'),
    )
    expect(backupNames.length).toBeGreaterThan(0)
    expect(
      await readFile(join(backupRoot, backupNames[0], 'SKILL.md'), 'utf-8'),
    ).toBe(ALPHA_SKILL_MD)
    expect(outcome.results[0].userMessage).toContain(
      'Rollback incomplete; previous version preserved at',
    )
  }, 15_000)

  test('treats an agent skills directory aliased to canonical storage as the same installation', async () => {
    // Arrange — `~/.cursor/skills` is only another name for `~/.agents/skills`,
    // so it must not be classified as an independent real copy.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    await mkdir(join(sharedHome, '.cursor'), { recursive: true })
    await rm(join(sharedHome, '.cursor', 'skills'), {
      recursive: true,
      force: true,
    })
    await symlink(sourceDir, join(sharedHome, '.cursor', 'skills'))
    const changedSkillMd = ALPHA_SKILL_MD.replace(
      'Body text here.',
      'Canonical alias upstream v2.',
    )
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(entry.path, changedSkillMd, entry.mode)
          : entry,
      ),
    )

    // Act
    const check = await skillManager.update({
      dryRun: true,
      skillNames: ['alpha-skill'],
      exactSkills: true,
    })
    const apply = await skillManager.update({
      skillNames: ['alpha-skill'],
      exactSkills: true,
    })

    // Assert — no dangerous advice to move or remove canonical storage appears.
    expect(check.results).toEqual([
      { name: 'alpha-skill', status: 'update-available' },
    ])
    expect(apply.results).toEqual([{ name: 'alpha-skill', status: 'updated' }])
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(changedSkillMd)
  })

  test('accepts a correct update link through a symlinked agent parent directory', async () => {
    // Arrange — `.claude` itself is a symlink into a dotfiles tree. The link
    // text can differ lexically while resolving to the canonical skill exactly.
    const { skillManager } = await managerModule
    const dotfilesClaude = join(sharedHome, 'dotfiles', 'claude')
    await mkdir(dotfilesClaude, { recursive: true })
    await rm(join(sharedHome, '.claude'), { recursive: true, force: true })
    await symlink(dotfilesClaude, join(sharedHome, '.claude'))
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })
    const changedSkillMd = ALPHA_SKILL_MD.replace(
      'Body text here.',
      'Symlinked parent upstream v2.',
    )
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(entry.path, changedSkillMd, entry.mode)
          : entry,
      ),
    )

    // Act
    const check = await skillManager.update({
      dryRun: true,
      skillNames: ['alpha-skill'],
      exactSkills: true,
    })
    const apply = await skillManager.update({
      skillNames: ['alpha-skill'],
      exactSkills: true,
    })

    // Assert
    expect(check.results).toEqual([
      { name: 'alpha-skill', status: 'update-available' },
    ])
    expect(apply.results).toEqual([{ name: 'alpha-skill', status: 'updated' }])
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(changedSkillMd)
  })

  test('refuses to replace even an incorrect agent symlink during update', async () => {
    // Arrange — update may reuse a correct link, but it must not unlink an
    // incorrect one because a real user file could replace it during removal.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })
    const claudeSlot = join(sharedHome, '.claude', 'skills', 'alpha-skill')
    const incorrectTarget = join(sharedHome, 'elsewhere')
    await rm(claudeSlot, { force: true })
    await symlink(incorrectTarget, claudeSlot)
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(
              entry.path,
              ALPHA_SKILL_MD.replace('Body text here.', 'Incorrect link v2.'),
              entry.mode,
            )
          : entry,
      ),
    )

    // Act
    const outcome = await skillManager.update({
      skillNames: ['alpha-skill'],
      exactSkills: true,
    })

    // Assert
    expect(outcome.results[0]).toMatchObject({
      name: 'alpha-skill',
      status: 'skipped',
    })
    expect(await readlink(claudeSlot)).toBe(incorrectTarget)
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(ALPHA_SKILL_MD)
  })

  test('retains a pre-update backup containing bytes written through an already-open file', async () => {
    // Arrange — the editor opens the old inode before replacement. Its later
    // save cannot be prevented, so successful update must keep it recoverable.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const canonicalPath = join(sourceDir, 'alpha-skill', 'SKILL.md')
    const originalLength = Buffer.byteLength(ALPHA_SKILL_MD)
    const fd = openSync(canonicalPath, 'r+')
    const changedSkillMd = ALPHA_SKILL_MD.replace(
      'Body text here.',
      'Open handle upstream v2.',
    )
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(entry.path, changedSkillMd, entry.mode)
          : entry,
      ),
    )

    // Act
    let outcome
    try {
      outcome = await skillManager.update({
        onProgress: (progress) => {
          if (progress.phase === 'linking') {
            writeSync(fd, '\nopen editor save\n', originalLength)
          }
        },
      })
    } finally {
      closeSync(fd)
    }

    // Assert — replacement succeeds, while the displaced inode and its late
    // save remain in the retained backup instead of being unlinked.
    expect(outcome.results).toEqual([
      { name: 'alpha-skill', status: 'updated' },
    ])
    expect(await readFile(canonicalPath, 'utf-8')).toBe(changedSkillMd)
    const backupRoot = join(sourceDir, '.skill-backups')
    const backupNames = (await readdir(backupRoot)).filter(
      (name) => !name.endsWith('-published'),
    )
    expect(backupNames).toHaveLength(1)
    const backupBytes = await readFile(
      join(backupRoot, backupNames[0], 'SKILL.md'),
      'utf-8',
    )
    expect(backupBytes.endsWith('\nopen editor save\n')).toBe(true)
  })

  test('refuses to replace a real-directory agent slot because that would destroy user edits', async () => {
    // Arrange — replace the installed Claude symlink with a real directory,
    // simulating the CLI's copy fallback footprint with possible local edits.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })
    const claudeSlot = join(sharedHome, '.claude', 'skills', 'alpha-skill')
    await rm(claudeSlot, { recursive: true, force: true })
    await mkdir(claudeSlot, { recursive: true })
    await writeFile(join(claudeSlot, 'SKILL.md'), 'stale copy\n', 'utf-8')
    const changedSkillMd = ALPHA_SKILL_MD.replace(
      'Body text here.',
      'Real directory update.',
    )
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(entry.path, changedSkillMd, entry.mode)
          : entry,
      ),
    )

    // Act
    const outcome = await skillManager.update()

    // Assert — the user-owned copy is preserved byte-for-byte, the canonical
    // install is not half-updated around it, and no absent agent is resurrected.
    expect(outcome.success).toBe(true)
    expect(outcome.results).toEqual([
      {
        name: 'alpha-skill',
        status: 'skipped',
        userMessage: `"alpha-skill" has an agent slot (${claudeSlot}) that is not a correct link to the recorded installation — a real file, a copy, or a broken or misdirected symlink — so automatic update refused to replace it. Inspect the slot and move it aside or remove it before updating.`,
      },
    ])
    expect(await readFile(join(claudeSlot, 'SKILL.md'), 'utf-8')).toBe(
      'stale copy\n',
    )
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(ALPHA_SKILL_MD)
    await expect(
      lstat(join(sharedHome, '.cursor', 'skills', 'alpha-skill')),
    ).rejects.toThrow()
  })

  test('continues updating later source groups after one repository fetch fails', async () => {
    // Arrange
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    routeRepo('other/repo', betaFixtureEntries())
    await skillManager.install({ source: 'other/repo', agents: [] })
    fixture.routes.set('/acme/skills/tar.gz/main', {
      status: 500,
      body: 'boom',
    })
    const changedBetaMd = BETA_SKILL_MD.replace(
      '# Beta\n',
      '# Beta\nBeta changed after another repo failed.\n',
    )
    routeRepo(
      'other/repo',
      betaFixtureEntries().map((entry) =>
        entry.path === 'skills/beta-skill/SKILL.md'
          ? fileEntry(entry.path, changedBetaMd, entry.mode)
          : entry,
      ),
    )

    // Act
    const outcome = await skillManager.update()

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.results).toHaveLength(2)
    expect(outcome.results[0]).toMatchObject({
      name: 'alpha-skill',
      status: 'failed',
    })
    expect(outcome.results[1]).toEqual({
      name: 'Beta Skill',
      status: 'updated',
    })
    expect(
      await readFile(join(sourceDir, 'beta-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(changedBetaMd)
  })

  test('exact Marketplace apply does not adopt a case-only replacement lock key', async () => {
    // Arrange — the lock contains lowercase alpha, while the inspected row was uppercase Alpha.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const before = await readFile(
      join(sourceDir, 'alpha-skill', 'SKILL.md'),
      'utf-8',
    )
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(
              entry.path,
              ALPHA_SKILL_MD.replace(
                'Body text here.',
                'Case-sensitive upstream v2.',
              ),
              entry.mode,
            )
          : entry,
      ),
    )

    // Act
    const outcome = await skillManager.update({
      skillNames: ['Alpha-Skill'],
      exactSkills: true,
    })

    // Assert — no replacement key is selected; the missing exact key is explicit.
    expect(outcome.results).toEqual([
      {
        name: 'Alpha-Skill',
        status: 'skipped',
        userMessage:
          '"Alpha-Skill" is no longer installed, so it cannot be updated.',
      },
    ])
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(before)
  })

  test('rolls back the canonical replacement instead of overwriting a lock row that changed mid-update', async () => {
    // Arrange — alpha v1 is installed; upstream moves to v2. At the exact
    // pre-write point a concurrent writer repoints the same lock row at a
    // different repository. Update must fail closed rather than recording v2
    // over that intervening row.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(
              entry.path,
              ALPHA_SKILL_MD.replace('Body text here.', 'Upstream v2.'),
              entry.mode,
            )
          : entry,
      ),
    )

    // Act — mutate the row synchronously inside the progress hook so the
    // write is guaranteed to land before installOneSkill re-reads the lock.
    const outcome = await skillManager.update({
      onProgress: (progress) => {
        if (progress.phase !== 'writing-lock') return
        const lock = JSON.parse(readFileSync(lockPath, 'utf-8')) as {
          skills: Record<string, Record<string, unknown>>
        }
        lock.skills['alpha-skill'].source = 'someone-else/other-repo'
        writeFileSync(lockPath, JSON.stringify(lock), 'utf-8')
      },
    })

    // Assert — the canonical tree is restored to v1, the row update failed,
    // and the intervening lock row was preserved rather than overwritten.
    expect(outcome.success).toBe(false)
    expect(outcome.results).toHaveLength(1)
    expect(outcome.results[0]).toMatchObject({
      name: 'alpha-skill',
      status: 'failed',
    })
    expect(outcome.results[0].userMessage).toContain('changed during update')
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(ALPHA_SKILL_MD)
    expect((await readLock()).skills['alpha-skill'].source).toBe(
      'someone-else/other-repo',
    )
  })

  test('rolls back when a colliding lock key appears after the initial collision scan', async () => {
    // Arrange — alpha v1 is installed and upstream moves to v2. At the final
    // write boundary another valid raw key appears whose sanitized directory
    // is also `alpha-skill`; committing alpha would make both rows point at
    // one canonical tree with incompatible baselines.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(
              entry.path,
              ALPHA_SKILL_MD.replace('Body text here.', 'Upstream v2.'),
              entry.mode,
            )
          : entry,
      ),
    )

    // Act
    const outcome = await skillManager.update({
      onProgress: (progress) => {
        if (progress.phase !== 'writing-lock') return
        const lock = JSON.parse(readFileSync(lockPath, 'utf-8')) as {
          skills: Record<string, Record<string, unknown>>
        }
        lock.skills['Alpha Skill'] = {
          ...lock.skills['alpha-skill'],
          source: 'someone-else/other-repo',
        }
        writeFileSync(lockPath, JSON.stringify(lock), 'utf-8')
      },
    })

    // Assert — commit-time validation refuses the new collision, rolls back
    // canonical v1, and preserves both lock rows rather than overwriting them.
    expect(outcome.success).toBe(false)
    expect(outcome.results).toHaveLength(1)
    expect(outcome.results[0]).toMatchObject({
      name: 'alpha-skill',
      status: 'failed',
    })
    expect(outcome.results[0].userMessage).toContain(
      'collides with Alpha Skill',
    )
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(ALPHA_SKILL_MD)
    const finalLock = await readLock()
    expect(finalLock.skills['alpha-skill'].source).toBe('acme/skills')
    expect(finalLock.skills['Alpha Skill'].source).toBe(
      'someone-else/other-repo',
    )
  })

  test('restores the latest committed row snapshot when a later row leaves the lock torn', async () => {
    // Arrange — alpha and beta both update. Alpha commits first; beta's
    // pre-write point simulates a killed external CLI write tearing the lock.
    const { skillManager } = await managerModule
    const { runLockWrite } = await import('../skillLockService')
    const combinedEntries = () => [
      ...alphaFixtureEntries(),
      ...betaFixtureEntries(),
    ]
    routeRepo('acme/skills', combinedEntries())
    await skillManager.install({ source: 'acme/skills', agents: [] })
    const beforeLock = await readLock()
    const alphaBaseline = beforeLock.skills['alpha-skill'].canonicalCopyHash
    const betaBaseline = beforeLock.skills['Beta Skill'].canonicalCopyHash
    routeRepo(
      'acme/skills',
      combinedEntries().map((entry) => {
        if (entry.path === 'skills/alpha-skill/SKILL.md') {
          return fileEntry(
            entry.path,
            ALPHA_SKILL_MD.replace('Body text here.', 'Alpha upstream v2.'),
            entry.mode,
          )
        }
        if (entry.path === 'skills/beta-skill/SKILL.md') {
          return fileEntry(
            entry.path,
            BETA_SKILL_MD.replace('# Beta\n', '# Beta\nBeta upstream v2.\n'),
            entry.mode,
          )
        }
        return entry
      }),
    )
    let writeLockEvents = 0

    // Act — use the same production composition as the IPC handler: the
    // manager checkpoints the recovery snapshot after each committed row.
    const outcome = await runLockWrite(async (advanceSnapshot) =>
      skillManager.update({
        onLockCommit: advanceSnapshot,
        onProgress: (progress) => {
          if (progress.phase !== 'writing-lock') return
          writeLockEvents += 1
          if (writeLockEvents === 2) {
            writeFileSync(lockPath, '{"version":', 'utf-8')
          }
        },
      }),
    )

    // Assert — beta failed closed, but recovery did not rewind alpha's
    // already-committed v2 row back to its pre-batch baseline.
    expect(outcome.success).toBe(false)
    expect(outcome.results).toEqual([
      { name: 'alpha-skill', status: 'updated' },
      expect.objectContaining({ name: 'Beta Skill', status: 'failed' }),
    ])
    const finalLock = await readLock()
    expect(finalLock.skills['alpha-skill'].canonicalCopyHash).not.toBe(
      alphaBaseline,
    )
    expect(finalLock.skills['Beta Skill'].canonicalCopyHash).toBe(betaBaseline)
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toContain('Alpha upstream v2.')
    expect(
      await readFile(join(sourceDir, 'beta-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(BETA_SKILL_MD)
  })

  test('refuses and rolls back an update when a dangling agent symlink appears before placement completes', async () => {
    // Arrange — alpha v1 is installed with a correct agent link. Before the
    // update, that link is replaced by a dangling symlink. Update must not
    // treat lstat success as proof the agent can open the skill.
    const { skillManager } = await managerModule
    routeRepo('acme/skills', alphaFixtureEntries())
    await skillManager.install({
      source: 'acme/skills',
      agents: ['claude-code'],
    })
    routeRepo(
      'acme/skills',
      alphaFixtureEntries().map((entry) =>
        entry.path === 'skills/alpha-skill/SKILL.md'
          ? fileEntry(
              entry.path,
              ALPHA_SKILL_MD.replace('Body text here.', 'Upstream v2.'),
              entry.mode,
            )
          : entry,
      ),
    )
    const linkPath = join(sharedHome, '.claude', 'skills', 'alpha-skill')

    // Act — the initial agent-footprint scan still sees the correct link.
    // Replace it with a dangling link only when placement starts, reproducing
    // the post-scan/pre-verification race the final verification must catch.
    const outcome = await skillManager.update({
      onProgress: (progress) => {
        if (progress.phase !== 'linking') return
        rmSync(linkPath, { force: true })
        symlinkSync(join(sharedHome, 'does-not-exist'), linkPath)
      },
    })

    // Assert — placement refuses the dangling link before verification or lock
    // commit, the published v2 tree is rolled back to v1, and the foreign
    // dangling link itself is preserved rather than deleted.
    expect(outcome.success).toBe(true)
    expect(outcome.results).toHaveLength(1)
    expect(outcome.results[0]).toMatchObject({
      name: 'alpha-skill',
      status: 'skipped',
    })
    expect(outcome.results[0].userMessage).toContain(
      'automatic update refused to replace it',
    )
    expect(
      await readFile(join(sourceDir, 'alpha-skill', 'SKILL.md'), 'utf-8'),
    ).toBe(ALPHA_SKILL_MD)
    expect(await readlink(linkPath)).toBe(join(sharedHome, 'does-not-exist'))
  })
})
