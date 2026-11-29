/**
 * Worker-local loopback GitHub fixture server for the QA matrix lane.
 *
 * Ported from `skillManager.integration.test.ts` so matrix update/install
 * operations run fully hermetically: Electron launches with
 * `SKILLS_MANAGER_GITHUB_API_URL` / `SKILLS_MANAGER_CODELOAD_URL` /
 * `SKILLS_API_URL` pointed here, and every fetch the main process makes is
 * recorded in the request log for per-case egress assertions.
 *
 * Triggered once per matrix worker before the Electron launch; torn down in
 * the worker's cleanup. Never binds anything but 127.0.0.1 on an ephemeral
 * port.
 */

import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { gzipSync } from 'node:zlib'

// ── Minimal ustar writer (ported — correct checksums and padding so the
// production reader sees exactly what codeload would emit) ────────────────

export interface FixtureEntry {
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

export function buildTar(entries: FixtureEntry[]): Buffer {
  const chunks: Buffer[] = []
  for (const entry of entries) {
    chunks.push(tarHeader(entry))
    if (entry.type === 'file' && entry.content) {
      chunks.push(entry.content)
      const padding = (512 - (entry.content.length % 512)) % 512
      if (padding > 0) chunks.push(Buffer.alloc(padding))
    }
  }
  chunks.push(Buffer.alloc(1024))
  return Buffer.concat(chunks)
}

/**
 * Gzip a fixture tree the way codeload wraps it: everything under a single
 * top-level `<repo>-<ref>/` directory.
 */
export function buildRepoTarball(
  entries: FixtureEntry[],
  wrapper = 'repo-main',
): Buffer {
  const wrapped: FixtureEntry[] = entries.map((entry) => ({
    ...entry,
    path: `${wrapper}/${entry.path}`,
  }))
  return gzipSync(buildTar(wrapped))
}

/** Convenience builders for fixture SKILL.md content. */
export function skillMd(name: string, description: string): Buffer {
  return Buffer.from(
    `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`,
  )
}

export function skillEntries(
  skillDir: string,
  name: string,
  description: string,
): FixtureEntry[] {
  return [
    { path: skillDir, type: 'directory', mode: 0o755 },
    {
      path: `${skillDir}/SKILL.md`,
      type: 'file',
      mode: 0o644,
      content: skillMd(name, description),
    },
  ]
}

// ── Loopback server with route table and request log ─────────────────────

export interface FixtureRoute {
  status: number
  body: Buffer | string
  contentType?: string
  headers?: Record<string, string>
}

export interface ObservedRequest {
  method: string
  url: string
  at: number
}

export interface MatrixFixtureServer {
  server: Server
  baseUrl: string
  routes: Map<string, FixtureRoute>
  /** Every request the main process made — asserted per case (eng review ENG-2). */
  requestLog: ObservedRequest[]
  close: () => Promise<void>
}

export async function startMatrixFixtureServer(): Promise<MatrixFixtureServer> {
  const routes = new Map<string, FixtureRoute>()
  const requestLog: ObservedRequest[] = []
  const server = createServer((req, res) => {
    requestLog.push({
      method: req.method ?? '?',
      url: req.url ?? '?',
      at: Date.now(),
    })
    const route = req.url ? routes.get(req.url) : undefined
    if (!route) {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('not found')
      return
    }
    res.writeHead(route.status, {
      'content-type': route.contentType ?? 'application/octet-stream',
      ...route.headers,
    })
    res.end(route.body)
  })
  const baseUrl = await new Promise<string>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      resolve(`http://127.0.0.1:${port}`)
    })
  })
  return {
    server,
    baseUrl,
    routes,
    requestLog,
    close: async (): Promise<void> =>
      new Promise((resolve) => server.close(() => resolve())),
  }
}

/**
 * Register the standard three routes for one fixture repo: metadata, the
 * gzip tarball on the codeload path, and the recursive git tree.
 *
 * @param ownerRepo - e.g. `acme/matrix-fixture`.
 * @param ref - branch or tag ref, e.g. `main`.
 * @param entries - repo content BEFORE the wrapper directory is applied.
 * @param treeSha - SHA the git-tree endpoint reports for the ref.
 */
export function serveRepo(
  fixture: MatrixFixtureServer,
  ownerRepo: string,
  ref: string,
  entries: FixtureEntry[],
  treeSha: string,
): void {
  fixture.routes.set(`/repos/${ownerRepo}`, {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ default_branch: ref }),
  })
  fixture.routes.set(`/${ownerRepo}/tar.gz/${ref}`, {
    status: 200,
    body: buildRepoTarball(entries, `${ownerRepo.split('/')[1]}-${ref}`),
  })
  fixture.routes.set(`/repos/${ownerRepo}/git/trees/${ref}?recursive=1`, {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      sha: treeSha,
      tree: entries.map((entry) => ({
        path: entry.path,
        type: entry.type === 'directory' ? 'tree' : 'blob',
        sha: treeSha,
      })),
    }),
  })
}
