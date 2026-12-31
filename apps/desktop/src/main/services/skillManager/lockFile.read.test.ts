import { mkdtempSync, realpathSync } from 'node:fs'
import { rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'

// Stamped synchronously at module load: `main/constants` computes SOURCE_DIR
// from homedir() at import time, so the mocked home must exist before the
// mock factories below are evaluated.
const sharedHome = realpathSync(mkdtempSync(join(tmpdir(), 'lock-read-it-')))
const lockPath = join(sharedHome, '.agents', '.skill-lock.json')

vi.mock('node:os', async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  const actual = await vi.importActual<typeof import('node:os')>('node:os')
  return { ...actual, homedir: () => sharedHome }
})

// `main/constants` imports from the bare `'os'` specifier, so both module ids
// need the mock or constants still point at the real home directory.
vi.mock('os', async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  const actual = await vi.importActual<typeof import('os')>('os')
  return { ...actual, homedir: () => sharedHome }
})

const lockFileModule = import('./lockFile')

/**
 * Build minimal valid v3 lock bytes carrying the given row keys.
 * @param keys - Row keys to include in the skills map.
 * @returns Exact JSON bytes of a valid lock document.
 */
function lockBytes(keys: readonly string[]): string {
  const skills: Record<string, unknown> = {}
  for (const key of keys) {
    skills[key] = {
      source: 'acme/skills',
      sourceType: 'github',
      canonicalCopyHash: 'a'.repeat(64),
    }
  }
  return JSON.stringify({ version: 3, skills }, null, 2)
}

beforeEach(async () => {
  const { mkdir } = await import('node:fs/promises')
  await mkdir(join(sharedHome, '.agents'), { recursive: true })
})

afterEach(async () => {
  const agentsDir = join(sharedHome, '.agents')
  const { readdir } = await import('node:fs/promises')
  const entries = await readdir(agentsDir).catch(() => [] as string[])
  for (const entry of entries) {
    if (entry === 'skills') continue
    await rm(join(agentsDir, entry), { recursive: true, force: true })
  }
})

afterAll(async () => {
  await rm(sharedHome, { recursive: true, force: true })
})

describe('readSkillLock with torn recovery evidence', () => {
  test('exposes the union of live and checkpoint rows rather than the narrower live document', async () => {
    // Arrange — the live file carries alpha; the incident checkpoint proves
    // beta existed. Preview must show exactly what the next mutation would
    // restore, or the user acts on rows that silently differ.
    await writeFile(lockPath, lockBytes(['alpha']), 'utf-8')
    await writeFile(`${lockPath}.recovering`, lockBytes(['beta']), 'utf-8')

    // Act
    const { readSkillLock } = await lockFileModule
    const lock = await readSkillLock()

    // Assert — both rows are visible through the read path.
    expect(Object.keys(lock.skills).sort()).toEqual(['alpha', 'beta'])
  })

  test('refuses to preview a union while recorded occupant evidence stays unresolved', async () => {
    // Arrange — recorded occupants bind generations the union cannot order:
    // previewing them as fact would show rows the next write may not commit.
    await writeFile(lockPath, lockBytes(['alpha']), 'utf-8')
    await writeFile(`${lockPath}.recovering`, lockBytes(['beta']), 'utf-8')
    const occupantPath = `${lockPath}.torn-occupant-recorded`
    await writeFile(occupantPath, lockBytes(['gamma']), 'utf-8')
    const checkpointStats = await stat(`${lockPath}.recovering`)
    await writeFile(
      `${lockPath}.recovering.occupants`,
      JSON.stringify({
        version: 3,
        occupants: [
          {
            path: occupantPath,
            checkpointDev: checkpointStats.dev,
            checkpointIno: checkpointStats.ino,
            checkpointCtimeMs: checkpointStats.ctimeMs,
            checkpointBirthtimeMs: checkpointStats.birthtimeMs,
          },
        ],
      }),
      'utf-8',
    )

    // Act / Assert
    const { readSkillLock } = await lockFileModule
    await expect(readSkillLock()).rejects.toThrow(
      'Skill lock recovery has unresolved recorded occupant evidence',
    )
  })

  test('returns live bytes unchanged when they already carry the whole incident union', async () => {
    // Arrange — live already contains every checkpoint row: there is nothing
    // to merge, and reserializing would only churn bytes proofs compare.
    const live = lockBytes(['alpha', 'beta'])
    await writeFile(lockPath, live, 'utf-8')
    await writeFile(`${lockPath}.recovering`, lockBytes(['beta']), 'utf-8')

    // Act
    const { readSkillLock } = await lockFileModule
    const lock = await readSkillLock()

    // Assert
    expect(Object.keys(lock.skills).sort()).toEqual(['alpha', 'beta'])
  })

  test('falls back to checkpoint bytes when the live lock is missing entirely', async () => {
    // Arrange — the deliberate vacancy window: the checkpoint is the only
    // visible copy of lock state.
    await writeFile(`${lockPath}.recovering`, lockBytes(['alpha']), 'utf-8')

    // Act
    const { readSkillLock } = await lockFileModule
    const lock = await readSkillLock()

    // Assert
    expect(Object.keys(lock.skills)).toEqual(['alpha'])
  })
})
