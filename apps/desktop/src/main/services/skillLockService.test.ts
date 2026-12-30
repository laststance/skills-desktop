import { mkdtempSync, realpathSync } from 'node:fs'
import {
  access,
  chmod,
  mkdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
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

import { toSkillFolderName } from '@/main/services/skillManager/skillLayout'
import { toSkillName } from '@/shared/types'

import type * as SkillLayout from './skillManager/skillLayout'

// Stamped synchronously at module load: `main/constants` computes SOURCE_DIR
// and TRASH_DIR from homedir() at import time, so the value has to exist
// before the mock factory below is evaluated.
const sharedHome = realpathSync(mkdtempSync(join(tmpdir(), 'skills-lock-it-')))
const sourceDir = join(sharedHome, '.agents', 'skills')
const trashDir = join(sharedHome, '.agents', '.trash')
const lockPath = join(sharedHome, '.agents', '.skill-lock.json')

vi.mock('node:os', async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  const actual = await vi.importActual<typeof import('node:os')>('node:os')
  return { ...actual, homedir: () => sharedHome }
})

// `main/constants` imports from the bare `'os'` specifier, so SOURCE_DIR and
// TRASH_DIR need this second mock or they still point at the real home dir.
vi.mock('os', async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  const actual = await vi.importActual<typeof import('os')>('os')
  return { ...actual, homedir: () => sharedHome }
})

/**
 * Stands in for the skill manager's `remove`. Rewrites the lock exactly like
 * the real implementation does so the service's verify-by-re-reading-the-lock
 * logic runs for real instead of trusting a stubbed return value — the
 * orchestration under test is the lock service's, not the manager's, which
 * has its own real-filesystem integration tests.
 */
const { removeSkillsMock } = vi.hoisted(() => ({
  removeSkillsMock: vi.fn<
    (names: readonly string[]) => Promise<{
      success: boolean
      results: { name: string; success: boolean }[]
    }>
  >(),
}))

vi.mock('./skillManager', async () => {
  const skillLayout = await vi.importActual<typeof SkillLayout>(
    './skillManager/skillLayout',
  )
  return {
    skillManager: {
      remove: async (names: readonly string[]) => removeSkillsMock(names),
    },
    // The name canonicalization must stay real: half the service's job is
    // comparing raw lock keys against the sanitized directories they own.
    sanitizeName: skillLayout.sanitizeName,
  }
})

const serviceModule = import('./skillLockService')

/**
 * Write a v3 lock containing the given keys, matching the CLI's on-disk shape.
 * @param names - Raw lock keys, exactly as `skills add` would record them.
 * @example await writeLock(['tdd-workflow'])
 */
async function writeLock(names: readonly string[]): Promise<void> {
  const skills = Object.fromEntries(
    names.map((name) => [
      name,
      { source: 'owner/repo', sourceUrl: 'https://example.com', agents: [] },
    ]),
  )
  await mkdir(join(sharedHome, '.agents'), { recursive: true })
  await writeFile(lockPath, JSON.stringify({ version: 3, skills }), 'utf-8')
}

/**
 * Create an installed skill directory under the mocked `~/.agents/skills`.
 * @param dirName - Directory basename, i.e. the sanitized lock key.
 * @example await makeSourceSkill('tdd-workflow')
 */
async function makeSourceSkill(dirName: string): Promise<void> {
  const dir = join(sourceDir, dirName)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'SKILL.md'), '# skill\n', 'utf-8')
}

/**
 * Stage a source-backed tombstone so the skill looks like it is inside its
 * undo window.
 * @param dirName - Basename of the source directory that was moved to trash.
 * @example await makeTombstone('tdd-workflow')
 */
async function makeTombstone(dirName: string): Promise<void> {
  const entryDir = join(trashDir, `1700000000000-${dirName}-aaaaaaaa`)
  await mkdir(entryDir, { recursive: true })
  await writeFile(
    join(entryDir, 'manifest.json'),
    JSON.stringify({
      schemaVersion: 2,
      kind: 'source-backed',
      deletedAt: 1700000000000,
      skillName: 'Display Name Not The Directory',
      sourcePath: join(sourceDir, dirName),
      symlinks: [],
    }),
    'utf-8',
  )
}

/**
 * Stage a trash entry that failed its automatic restore, exactly as
 * `trashService` leaves one: the marker is written while no manifest exists,
 * because both source-backed writers fire on paths that never wrote one.
 * @param dirName - Basename of the source directory the entry was staged from.
 * @param withManifest - Also write a valid manifest (a shape today's writers never produce).
 * @example await makeManualRecoveryEntry('stuck-skill')
 */
async function makeManualRecoveryEntry(
  dirName: string,
  withManifest = false,
): Promise<void> {
  if (withManifest) await makeTombstone(dirName)
  const entryDir = join(trashDir, `1700000000000-${dirName}-aaaaaaaa`)
  await mkdir(entryDir, { recursive: true })
  await writeFile(
    join(entryDir, '.manual-recovery'),
    'manual recovery required\nreason: test\n',
    'utf-8',
  )
}

/**
 * Give an agent a REAL directory (not a symlink) under a skill name, the state
 * that makes `skills remove --global` destructive.
 * @param dirName - Sanitized skill directory name.
 * @example await makeAgentOwnedDir('agent-owned')
 */
async function makeAgentOwnedDir(dirName: string): Promise<void> {
  const dir = join(sharedHome, '.claude', 'skills', dirName)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'SKILL.md'), '# local\n', 'utf-8')
}

/** Read the lock keys straight off disk, bypassing the service under test. */
async function readLockKeys(): Promise<string[]> {
  const raw = await readFile(lockPath, 'utf-8')
  return Object.keys(JSON.parse(raw).skills)
}

beforeEach(async () => {
  await rm(join(sharedHome, '.agents'), { recursive: true, force: true })
  // `.claude` too: the agent-copy tests stage a real directory there, and one
  // surviving into a later test would refuse every prune that followed it.
  // Clearing both trees here is what lets those tests skip their own cleanup.
  await rm(join(sharedHome, '.claude'), { recursive: true, force: true })
  await mkdir(sourceDir, { recursive: true })
  removeSkillsMock.mockReset()
  // Default fake CLI: removes every requested key from the lock.
  removeSkillsMock.mockImplementation(async (names) => {
    const raw = await readFile(lockPath, 'utf-8')
    const lock = JSON.parse(raw)
    for (const name of names) delete lock.skills[name]
    await writeFile(lockPath, JSON.stringify(lock), 'utf-8')
    return {
      success: true,
      results: names.map((name) => ({ name, success: true })),
    }
  })
  const { __resetPruneQueueForTests } = await serviceModule
  __resetPruneQueueForTests()
  // Clear on the way in as well as out: the afterEach only protects tests that
  // run after one of ours, not against a value already in the dev's shell.
  delete process.env.XDG_STATE_HOME
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(sharedHome, '.claude'))
})

afterEach(async () => {
  vi.unstubAllEnvs()
  delete process.env.XDG_STATE_HOME
  // One test drops write permission on `.agents` to make the lock repair fail.
  // Restoring it here rather than in that test keeps a failure there from
  // poisoning every test after it: `rm -rf` cannot empty a 0o500 directory.
  await chmod(join(sharedHome, '.agents'), 0o700).catch(() => {})
})

// `sharedHome` is created once at module load and every test writes inside it,
// so nothing may remove it until the file is done. Without this each run leaves
// another `skills-lock-it-*` directory behind in the system temp dir.
afterAll(async () => {
  await rm(sharedHome, { recursive: true, force: true })
})

describe('scanStaleLockEntries', () => {
  test('reports a lock record whose skill was deleted outside the app', async () => {
    // Arrange
    const { scanStaleLockEntries } = await serviceModule
    await writeLock(['deleted-in-finder', 'still-here'])
    await makeSourceSkill('still-here')

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({
      status: 'ok',
      names: ['deleted-in-finder'],
      unprunable: [],
    })
  })

  test('reads the incident checkpoint when an in-flight repair holds the lock vacancy open', async () => {
    // Arrange — an interrupted first install retires nothing while its writer
    // is still in flight: the live pathname stays vacant and the checkpoint is
    // the only visible copy of the lock state.
    const { scanStaleLockEntries } = await serviceModule
    await writeFile(
      `${lockPath}.recovering`,
      JSON.stringify({ version: 3, skills: {} }),
      'utf-8',
    )
    const checkpointStats = await stat(`${lockPath}.recovering`)
    await writeFile(
      `${lockPath}.recovering.occupants`,
      JSON.stringify({
        version: 3,
        occupants: [
          {
            path: `${lockPath}.torn-occupant-inflight`,
            checkpointDev: checkpointStats.dev,
            checkpointIno: checkpointStats.ino,
            checkpointCtimeMs: checkpointStats.ctimeMs,
            checkpointBirthtimeMs: checkpointStats.birthtimeMs,
          },
        ],
      }),
      'utf-8',
    )

    // Act
    const result = await scanStaleLockEntries()

    // Assert — the scan observes the checkpoint rows instead of reporting the
    // lock unavailable.
    expect(result).toEqual({ status: 'ok', names: [], unprunable: [] })
  })

  test('settles a queued prune before counting, so it never offers work already in flight', async () => {
    // Arrange — evict() queues the prune behind a 500ms debounce. A scan fired
    // the moment the undo window closes would otherwise show a "Prune lock"
    // CTA for a record the trash is in the middle of removing.
    const { scanStaleLockEntries, queuePrune } = await serviceModule
    await writeLock(['evicted-skill'])
    queuePrune(toSkillName('evicted-skill'))

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({ status: 'ok', names: [], unprunable: [] })
    expect(await readLockKeys()).toEqual([])
  })

  test('does not report a skill still waiting out its undo window in the trash', async () => {
    // Arrange
    // The source folder is already gone (moveToTrash renamed it away), but the
    // record is still doing its job: restore has to be able to put it back.
    const { scanStaleLockEntries } = await serviceModule
    await writeLock(['pending-undo'])
    await makeTombstone('pending-undo')

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({ status: 'ok', names: [], unprunable: [] })
  })

  test('uses the recovering checkpoint when the live lock is inside the torn-recovery vacancy', async () => {
    // Arrange — recovery writes `.recovering` before moving the torn occupant
    // aside. A restart inside that vacancy must not read the lock as empty.
    const { scanStaleLockEntries } = await serviceModule
    await writeLock(['recovery-checkpoint'])
    const checkpoint = await readFile(lockPath, 'utf-8')
    await writeFile(`${lockPath}.recovering`, checkpoint, 'utf-8')
    await rm(lockPath)

    // Act
    const result = await scanStaleLockEntries()

    // Assert — the checkpoint row is visible, so its missing source is honestly stale.
    expect(result).toEqual({
      status: 'ok',
      names: ['recovery-checkpoint'],
      unprunable: [],
    })
  })

  test('reports unavailable rather than flagging every record when the source dir cannot be read', async () => {
    // Arrange
    // This is the destructive false positive: with the source side missing,
    // a naive diff offers to delete the user's entire lock.
    const { scanStaleLockEntries } = await serviceModule
    await writeLock(['skill-a', 'skill-b'])
    await rm(sourceDir, { recursive: true, force: true })

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({ status: 'unavailable' })
  })

  test('reports unavailable rather than flagging a mid-undo skill when a trash entry cannot be read', async () => {
    // Arrange
    // The trash is the only proof a deleted skill is still restorable. Reading
    // an unreadable trash as "nothing staged" reports the record stale, and
    // Undo then puts the skill back with its lock record already pruned.
    const { scanStaleLockEntries } = await serviceModule
    await writeLock(['pending-undo'])
    // A directory where manifest.json belongs makes readFile fail with EISDIR:
    // an error that is emphatically not "absent", which is the distinction here.
    await mkdir(join(trashDir, '1700000000000-x-aaaaaaaa', 'manifest.json'), {
      recursive: true,
    })

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({ status: 'unavailable' })
  })

  test('reports no stale entries when the lock predates the version the CLI reads', async () => {
    // Arrange
    // The CLI wipes any lock below version 3 on its next read, so these records
    // can never trigger a reinstall. Offering to prune them would be busywork.
    const { scanStaleLockEntries } = await serviceModule
    await mkdir(join(sharedHome, '.agents'), { recursive: true })
    await writeFile(
      lockPath,
      JSON.stringify({ version: 2, skills: { 'ancient-skill': {} } }),
      'utf-8',
    )

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({ status: 'ok', names: [], unprunable: [] })
  })

  test('reports unavailable when the lock was written by a CLI newer than this build', async () => {
    // Arrange
    // A version we have never seen may key its records differently, so
    // `sanitizeName` can no longer say which directory answers for a record.
    // Reporting `ok` would offer every entry in it for deletion.
    const { scanStaleLockEntries } = await serviceModule
    await mkdir(join(sharedHome, '.agents'), { recursive: true })
    await writeFile(
      lockPath,
      JSON.stringify({ version: 4, skills: { 'future-skill': {} } }),
      'utf-8',
    )

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({ status: 'unavailable' })
  })

  test('reports unavailable when the lock file is JSON of another shape', async () => {
    // Arrange
    const { scanStaleLockEntries } = await serviceModule
    await mkdir(join(sharedHome, '.agents'), { recursive: true })
    await writeFile(lockPath, JSON.stringify(['not', 'a', 'lock']), 'utf-8')

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({ status: 'unavailable' })
  })

  test('reports unavailable rather than zero when the lock file is corrupt', async () => {
    // Arrange
    const { scanStaleLockEntries } = await serviceModule
    await mkdir(join(sharedHome, '.agents'), { recursive: true })
    await writeFile(lockPath, '{ this is not json', 'utf-8')

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({ status: 'unavailable' })
  })

  test('reports no stale entries on a fresh install with no lock file', async () => {
    // Arrange
    const { scanStaleLockEntries } = await serviceModule

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({ status: 'ok', names: [], unprunable: [] })
  })

  test('matches a lock key against its sanitized directory name', async () => {
    // Arrange
    // The lock is keyed by the raw install name; the directory on disk is the
    // sanitized form. Comparing them literally would report this as deleted.
    const { scanStaleLockEntries } = await serviceModule
    await writeLock(['CE:Review'])
    await makeSourceSkill('ce-review')

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({ status: 'ok', names: [], unprunable: [] })
  })

  test('reports both lock keys that normalize onto the same directory name as blocked rather than dropping them', async () => {
    // Arrange
    // One directory cannot answer "is this record's skill gone" for two keys,
    // so neither may be offered for deletion. Dropping them silently is what
    // left the pair unprunable forever with nothing in the UI saying why.
    const { scanStaleLockEntries } = await serviceModule
    await writeLock(['Ambiguous', 'ambiguous'])

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({
      status: 'ok',
      names: [],
      unprunable: [
        { name: 'Ambiguous', reason: 'name-collision' },
        { name: 'ambiguous', reason: 'name-collision' },
      ],
    })
  })

  test('blocks a record an agent still holds a real folder for instead of offering it for deletion', async () => {
    // Arrange
    // `skills remove --global` rm -rf's <agent>/skills/<name> with no symlink
    // check, so delegating here would delete the user's own files. Offering the
    // record anyway meant the only way to learn that was to click Remove and
    // read a failure, forever.
    const { scanStaleLockEntries } = await serviceModule
    await writeLock(['agent-owned'])
    await makeAgentOwnedDir('agent-owned')

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({
      status: 'ok',
      names: [],
      unprunable: [{ name: 'agent-owned', reason: 'agent-copy' }],
    })
  })

  test('still offers a record whose only agent copy is a symlink', async () => {
    // Arrange
    // The guard is about REAL directories. A symlink is what a normal install
    // leaves behind, so treating it as blocking would make every stale record
    // unprunable and the feature would do nothing at all.
    const { scanStaleLockEntries } = await serviceModule
    await writeLock(['linked-only'])
    await mkdir(join(sharedHome, '.claude', 'skills'), { recursive: true })
    await symlink(
      join(sourceDir, 'linked-only'),
      join(sharedHome, '.claude', 'skills', 'linked-only'),
    )

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({
      status: 'ok',
      names: ['linked-only'],
      unprunable: [],
    })
  })

  test('keeps scanning when a trash entry was left for manual recovery with no manifest', async () => {
    // Arrange
    // Both source-backed writers of the marker fire on paths that never wrote a
    // manifest, so the entry reads as ENOENT. Without the marker check that looks
    // like one of our own entries with a lost manifest and takes the whole scan
    // to `unavailable` — permanently, because startup cleanup never sweeps a
    // marked entry. The feature would be dead for that user with no way back.
    const { scanStaleLockEntries } = await serviceModule
    await writeLock(['stuck-skill'])
    await makeManualRecoveryEntry('stuck-skill')

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({
      status: 'ok',
      names: ['stuck-skill'],
      unprunable: [],
    })
  })

  test('stops treating a manual-recovery entry as a live undo window', async () => {
    // Arrange
    // Its automatic restore already failed for good, so counting it as "still
    // restorable" only kept the lock record alive for `skills -g update` to
    // reinstall a skill the user deleted.
    const { scanStaleLockEntries } = await serviceModule
    await writeLock(['stuck-skill'])
    await makeManualRecoveryEntry('stuck-skill', true)

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({
      status: 'ok',
      names: ['stuck-skill'],
      unprunable: [],
    })
  })

  test('still holds a record back for an ordinary tombstone inside its undo window', async () => {
    // Arrange
    // The discriminating case for the two tests above: without the marker, a
    // staged delete is restorable and its record must NOT be reported stale.
    const { scanStaleLockEntries } = await serviceModule
    await writeLock(['undoable'])
    await makeTombstone('undoable')

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({ status: 'ok', names: [], unprunable: [] })
  })

  test('does not report a skill whose folder exists but has no readable SKILL.md', async () => {
    // Arrange
    // Only a confirmed ENOENT/ENOTDIR proves absence. A folder we cannot fully
    // read is still a folder, and its record is still correct.
    const { scanStaleLockEntries } = await serviceModule
    await writeLock(['unreadable-contents'])
    await mkdir(join(sourceDir, 'unreadable-contents'), { recursive: true })

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({ status: 'ok', names: [], unprunable: [] })
  })

  test('reads the lock from XDG_STATE_HOME when the CLI would', async () => {
    // Arrange
    // Detection and prune have to agree on which file is the lock, or the app
    // reports drift against one file and edits another.
    const { scanStaleLockEntries } = await serviceModule
    const xdgHome = join(sharedHome, 'xdg-state')
    await mkdir(join(xdgHome, 'skills'), { recursive: true })
    await writeFile(
      join(xdgHome, 'skills', '.skill-lock.json'),
      JSON.stringify({ version: 3, skills: { 'xdg-only-skill': {} } }),
      'utf-8',
    )
    process.env.XDG_STATE_HOME = xdgHome

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({
      status: 'ok',
      names: ['xdg-only-skill'],
      unprunable: [],
    })
  })

  test('treats a manifest-less tombstone as unreadable rather than foreign', async () => {
    // Arrange
    // A published entry normally always carries its manifest, but one written by
    // the pre-staging build — or one whose manifest was deleted after the fact —
    // does not. Reading that as a foreign file would report a skill whose undo is
    // still live as stale.
    const { scanStaleLockEntries } = await serviceModule
    await writeLock(['mid-staging'])
    await mkdir(join(trashDir, '1700000000000-mid-staging-bbbbbbbb'), {
      recursive: true,
    })

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({ status: 'unavailable' })
  })
  test('reports the lock as unavailable when the file exists but cannot be read', async () => {
    // Arrange: a directory where the lock file belongs makes readFile throw
    // EISDIR — a real error, not the benign "no lock yet" ENOENT.
    const { scanStaleLockEntries } = await serviceModule
    await mkdir(lockPath, { recursive: true })

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({ status: 'unavailable' })
  })

  test('reports the scan as unavailable when the trash directory cannot be listed', async () => {
    // Arrange: a self-referential symlink makes readdir throw ELOOP. ENOTDIR
    // would NOT work here — `isMissingPathError` counts it as proof of
    // absence, so it takes the benign "no trash yet" branch by design.
    const { scanStaleLockEntries } = await serviceModule
    await writeLock(['deleted-in-finder'])
    await symlink('.trash', trashDir)

    // Act
    const result = await scanStaleLockEntries()

    // Assert: no record can be called stale while half the picture is missing.
    expect(result).toEqual({ status: 'unavailable' })
  })

  test('treats a trash entry with an unparseable manifest as holding nothing back', async () => {
    // Arrange: Undo reads the same manifest, so an entry it cannot parse
    // cannot restore this skill either.
    const { scanStaleLockEntries } = await serviceModule
    await writeLock(['deleted-in-finder'])
    const entryDir = join(trashDir, '1700000000000-deleted-in-finder-aaaaaaaa')
    await mkdir(entryDir, { recursive: true })
    await writeFile(join(entryDir, 'manifest.json'), '{ truncated', 'utf-8')

    // Act
    const result = await scanStaleLockEntries()

    // Assert
    expect(result).toEqual({
      status: 'ok',
      names: ['deleted-in-finder'],
      unprunable: [],
    })
  })
})

describe('pruneLockEntries', () => {
  test('removes the record and reports it pruned', async () => {
    // Arrange
    const { pruneLockEntries } = await serviceModule
    await writeLock(['gone-skill', 'kept-skill'])
    await makeSourceSkill('kept-skill')

    // Act
    const result = await pruneLockEntries([toSkillName('gone-skill')])

    // Assert
    expect(result).toEqual({
      pruned: ['gone-skill'],
      skipped: [],
      failed: [],
    })
    expect(await readLockKeys()).toEqual(['kept-skill'])
  })

  test('changes nothing when no record was asked for', async () => {
    // Arrange
    const { pruneLockEntries } = await serviceModule
    await writeLock(['gone-skill'])

    // Act
    const result = await pruneLockEntries([])

    // Assert
    expect(result).toEqual({ pruned: [], skipped: [], failed: [] })
    expect(await readLockKeys()).toEqual(['gone-skill'])
  })

  test('passes the raw lock key to the CLI, never the sanitized directory name', async () => {
    // Arrange
    // `removeSkillFromLock` looks the record up by raw name. Handing it the
    // sanitized form silently no-ops, and the verify step then reports a
    // permanent failure on a skill that is actually still tracked.
    const { pruneLockEntries } = await serviceModule
    await writeLock(['CE:Review'])

    // Act
    await pruneLockEntries([toSkillName('CE:Review')])

    // Assert
    expect(removeSkillsMock).toHaveBeenCalledWith(['CE:Review'])
  })

  test('drops a queued name when the skill was reinstalled before the batch ran', async () => {
    // Arrange
    // Deleting X then reinstalling X inside the undo window leaves a delete
    // request in flight that is no longer true. Acting on it destroys the
    // fresh copy, and the lock re-read would still call that a success.
    const { pruneLockEntries } = await serviceModule
    await writeLock(['reinstalled'])
    await makeSourceSkill('reinstalled')

    // Act
    const result = await pruneLockEntries([toSkillName('reinstalled')])

    // Assert
    expect(removeSkillsMock).not.toHaveBeenCalled()
    expect(result).toEqual({
      pruned: [],
      skipped: ['reinstalled'],
      failed: [],
    })
    expect(await readLockKeys()).toEqual(['reinstalled'])
  })

  test('keeps the lock of a newer, still-undoable deletion when an older eviction prunes the same name', async () => {
    // Arrange
    // Delete X, reinstall X, delete X again. The first eviction already queued
    // a prune for X; by the time it runs, the second delete owns a tombstone
    // the user can still Undo. Pruning on "source is absent" alone strands
    // that restore with no lock record.
    const { pruneLockEntries } = await serviceModule
    await writeLock(['same-name'])
    await makeTombstone('same-name')

    // Act
    const result = await pruneLockEntries([toSkillName('same-name')])

    // Assert
    expect(removeSkillsMock).not.toHaveBeenCalled()
    expect(result).toEqual({
      pruned: [],
      skipped: ['same-name'],
      failed: [],
    })
    expect(await readLockKeys()).toEqual(['same-name'])
  })

  test('refuses to delegate a name that still owns a real directory inside an agent', async () => {
    // Arrange
    // `skills remove --global` rm -rf's <agent globalSkillsDir>/<name> for every
    // agent with no symlink check, and only universal-source agents point that
    // at ~/.agents/skills. A real directory under ~/.claude/skills is the
    // user's own content, which the app's delete deliberately preserves.
    const { pruneLockEntries } = await serviceModule
    const agentOwnedDir = join(sharedHome, '.claude', 'skills', 'agent-owned')
    await writeLock(['agent-owned'])
    await mkdir(agentOwnedDir, { recursive: true })
    await writeFile(join(agentOwnedDir, 'SKILL.md'), '# local\n', 'utf-8')

    // Act
    const result = await pruneLockEntries([toSkillName('agent-owned')])

    // Assert
    expect(removeSkillsMock).not.toHaveBeenCalled()
    expect(result).toEqual({
      pruned: [],
      skipped: [],
      failed: ['agent-owned'],
    })
    expect(await readLockKeys()).toEqual(['agent-owned'])
  })

  test('preserves an independent Claude skill and its lock when Claude uses a configured directory', async () => {
    // Arrange
    const { pruneLockEntries } = await serviceModule
    const configured = join(sharedHome, 'custom-claude')
    const skillDir = join(configured, 'skills', 'owned-copy')
    vi.stubEnv('CLAUDE_CONFIG_DIR', configured)
    await writeLock(['owned-copy'])
    const originalLock = await readFile(lockPath, 'utf8')
    await mkdir(skillDir, { recursive: true })
    await writeFile(join(skillDir, 'SKILL.md'), '# Independent copy\n')

    // Act
    const result = await pruneLockEntries([toSkillName('owned-copy')])

    // Assert
    expect(result.failed).toEqual(['owned-copy'])
    expect(removeSkillsMock).not.toHaveBeenCalled()
    expect(await readFile(lockPath, 'utf8')).toBe(originalLock)
    expect(await readFile(join(skillDir, 'SKILL.md'), 'utf8')).toBe(
      '# Independent copy\n',
    )
  })

  test('still prunes when the agent-side path is only a symlink to the deleted source', async () => {
    // Arrange
    // The guard must use lstat, not stat: stat follows the link and would
    // report this healthy symlink as a directory, refusing every real prune.
    const { pruneLockEntries } = await serviceModule
    const agentSkillsDir = join(sharedHome, '.claude', 'skills')
    await writeLock(['linked-only'])
    await mkdir(agentSkillsDir, { recursive: true })
    await symlink(
      join(sourceDir, 'linked-only'),
      join(agentSkillsDir, 'linked-only'),
    )

    // Act
    const result = await pruneLockEntries([toSkillName('linked-only')])

    // Assert
    expect(removeSkillsMock).toHaveBeenCalledWith(['linked-only'])
    expect(result).toEqual({
      pruned: ['linked-only'],
      skipped: [],
      failed: [],
    })
  })

  test('refuses to prune every record when the source root itself is gone', async () => {
    // Arrange
    // An unmounted volume or a renamed root makes every per-skill stat ENOENT.
    // Without a root probe that reads as "the user deleted everything" and
    // wipes the whole lock.
    const { pruneLockEntries } = await serviceModule
    await writeLock(['first-skill', 'second-skill'])
    await rm(sourceDir, { recursive: true, force: true })

    // Act
    const result = await pruneLockEntries([
      toSkillName('first-skill'),
      toSkillName('second-skill'),
    ])

    // Assert
    expect(removeSkillsMock).not.toHaveBeenCalled()
    expect(result).toEqual({
      pruned: [],
      skipped: [],
      failed: ['first-skill', 'second-skill'],
    })
    expect(await readLockKeys()).toEqual(['first-skill', 'second-skill'])
  })

  test('reports failure when a record survives the CLI call despite a zero exit code', async () => {
    // Arrange
    // `skills remove` logs per-item failures and still exits 0, so success has
    // to be decided by re-reading the lock.
    const { pruneLockEntries } = await serviceModule
    await writeLock(['stubborn-record'])
    removeSkillsMock.mockResolvedValue({ success: true, results: [] })

    // Act
    const result = await pruneLockEntries([toSkillName('stubborn-record')])

    // Assert
    expect(result).toEqual({
      pruned: [],
      skipped: [],
      failed: ['stubborn-record'],
    })
  })

  test('does not spawn the CLI when no requested name is still in the lock', async () => {
    // Arrange
    const { pruneLockEntries } = await serviceModule
    await writeLock(['unrelated'])

    // Act
    const result = await pruneLockEntries([toSkillName('already-pruned')])

    // Assert
    expect(removeSkillsMock).not.toHaveBeenCalled()
    expect(result.skipped).toEqual(['already-pruned'])
  })
  test('fails every requested name when the lock itself cannot be read', async () => {
    // Arrange
    const { pruneLockEntries } = await serviceModule
    await mkdir(lockPath, { recursive: true })

    // Act
    const result = await pruneLockEntries([toSkillName('whatever')])

    // Assert: without the lock there is no way to prove a removal is safe.
    expect(result).toEqual({
      pruned: [],
      skipped: [],
      failed: ['whatever'],
    })
    expect(removeSkillsMock).not.toHaveBeenCalled()
  })

  test('reports a delegated name as failed when the lock is unreadable after the CLI runs', async () => {
    // Arrange: the real CLI rewrites the lock with a plain writeFile, so a
    // kill mid-write leaves bytes that no longer parse.
    const { pruneLockEntries } = await serviceModule
    await writeLock(['half-written'])
    removeSkillsMock.mockImplementation(async () => {
      await writeFile(lockPath, '{ "version": 3, "skills": { ', 'utf-8')
      return { success: true, results: [] }
    })

    // Act
    const result = await pruneLockEntries([toSkillName('half-written')])

    // Assert: unverifiable is reported as failed, never as pruned.
    expect(result).toEqual({
      pruned: [],
      skipped: [],
      failed: ['half-written'],
    })
  })

  test('reports a name as failed, not skipped, when the trash cannot be read', async () => {
    // Arrange: an unreadable trash means we cannot tell whether this record is
    // still restorable, so the delete is refused. A self-referential symlink
    // gives ELOOP; ENOTDIR would be read as "no trash yet" by design.
    const { pruneLockEntries } = await serviceModule
    await writeLock(['gone-from-disk'])
    await symlink('.trash', trashDir)

    // Act
    const result = await pruneLockEntries([toSkillName('gone-from-disk')])

    // Assert: `skipped` means "nothing to do here" and the UI reports it as a
    // benign no-op. This record is still stale and still needs the user's
    // attention, so it belongs in `failed`.
    expect(result).toEqual({
      pruned: [],
      skipped: [],
      failed: ['gone-from-disk'],
    })
    expect(removeSkillsMock).not.toHaveBeenCalled()
  })

  test('reports a name as failed, not skipped, when its source dir cannot be stat-ed', async () => {
    // Arrange: a self-referential symlink makes stat throw ELOOP, so absence
    // can be neither proven nor ruled out. ENOTDIR would be read as "provably
    // absent" by design, which is why it cannot stand in here.
    const { pruneLockEntries } = await serviceModule
    await writeLock(['unreadable'])
    await symlink('unreadable', join(sourceDir, 'unreadable'))

    // Act
    const result = await pruneLockEntries([toSkillName('unreadable')])

    // Assert: `skipped` would tell the user the skill came back and hide the
    // record. It is still stale and still unverifiable, so it goes to `failed`.
    expect(result).toEqual({
      pruned: [],
      skipped: [],
      failed: ['unreadable'],
    })
    expect(removeSkillsMock).not.toHaveBeenCalled()
  })

  test('refuses a name another lock key started sharing a directory with after the scan', async () => {
    // Arrange
    // The scan offered `Ambiguous` while it was the only key sanitizing to
    // `ambiguous`. A second key arriving before the user confirms makes the
    // directory ambiguous, and upstream `removeSkillFromLock` is last-write-wins
    // over sanitized names — delegating now would delete the OTHER record.
    const { pruneLockEntries } = await serviceModule
    await writeLock(['Ambiguous', 'ambiguous'])

    // Act
    const result = await pruneLockEntries([toSkillName('Ambiguous')])

    // Assert
    expect(removeSkillsMock).not.toHaveBeenCalled()
    expect(result).toEqual({
      pruned: [],
      skipped: [],
      // Still stale and still unresolved, so it belongs in `failed`, which the
      // UI surfaces, and never in `skipped`, which reads as a benign no-op.
      failed: ['Ambiguous'],
    })
    expect(await readLockKeys()).toEqual(['Ambiguous', 'ambiguous'])
  })

  test('prunes the names it could verify and still reports the unverifiable one as failed', async () => {
    // Arrange: the shape "Remove all" produces — one batch, mixed outcomes. An
    // unverifiable name must not veto the rest, and must not vanish from the
    // report once the CLI call succeeds for the others.
    const { pruneLockEntries } = await serviceModule
    await writeLock(['unreadable', 'gone-from-disk'])
    await symlink('unreadable', join(sourceDir, 'unreadable'))

    // Act
    const result = await pruneLockEntries([
      toSkillName('unreadable'),
      toSkillName('gone-from-disk'),
    ])

    // Assert
    expect(result).toEqual({
      pruned: ['gone-from-disk'],
      skipped: [],
      failed: ['unreadable'],
    })
    expect(removeSkillsMock).toHaveBeenCalledWith(['gone-from-disk'])
    expect(await readLockKeys()).toEqual(['unreadable'])
  })
})

describe('resolveLockKeyForDirectory', () => {
  test('waits out an in-flight lock rewrite instead of reading a half-written file', async () => {
    // Arrange
    // The CLI's `writeSkillLock` is a plain `writeFile`, so a reader that does
    // not join the write mutex can land on the truncated middle of it. Here a
    // null is unrecoverable rather than merely wrong: this runs from trash
    // eviction, and the tombstone that would re-queue the prune is already gone.
    const { pruneLockEntries, resolveLockKeyForDirectory } = await serviceModule
    await writeLock(['CE:Review', 'gone-from-disk'])
    await makeSourceSkill('ce-review')
    let announceTruncated: () => void
    const lockIsTruncated = new Promise<void>((resolve) => {
      announceTruncated = resolve
    })
    removeSkillsMock.mockImplementation(async (names) => {
      const raw = await readFile(lockPath, 'utf-8')
      const lock = JSON.parse(raw)
      for (const name of names) delete lock.skills[name]
      const finalContent = JSON.stringify(lock)
      // Reproduce the window a non-atomic write leaves open on disk.
      await writeFile(lockPath, finalContent.slice(0, 12), 'utf-8')
      announceTruncated()
      await new Promise((resolve) => setTimeout(resolve, 20))
      await writeFile(lockPath, finalContent, 'utf-8')
      return { success: true, results: [] }
    })

    // Act
    const pruning = pruneLockEntries([toSkillName('gone-from-disk')])
    await lockIsTruncated
    const resolved = await resolveLockKeyForDirectory(
      toSkillFolderName('ce-review'),
    )
    await pruning

    // Assert — the truncated bytes were on disk when this call was made; only
    // serializing behind the write turns them back into the raw key.
    expect(resolved).toBe('CE:Review')
  })
})

describe('queuePrune', () => {
  test('collapses a bulk delete into one CLI call instead of one per skill', async () => {
    // Arrange
    // Each spawn does an unsynchronized read-modify-write on the same JSON
    // file, and the CLI reads a half-written lock as an EMPTY lock.
    const { queuePrune, flushPruneQueue } = await serviceModule
    await writeLock(['bulk-a', 'bulk-b', 'bulk-c'])

    // Act
    queuePrune(toSkillName('bulk-a'))
    queuePrune(toSkillName('bulk-b'))
    queuePrune(toSkillName('bulk-c'))
    await flushPruneQueue()

    // Assert
    expect(removeSkillsMock).toHaveBeenCalledTimes(1)
    expect(removeSkillsMock).toHaveBeenCalledWith([
      'bulk-a',
      'bulk-b',
      'bulk-c',
    ])
    expect(await readLockKeys()).toEqual([])
  })
  test('flushes the queued batch once the debounce window elapses', async () => {
    // Arrange: nothing else drives the timer, so this is the only coverage of
    // the debounce actually firing rather than a direct flush call. Real
    // timers, not fake ones: the callback is `void flushPruneQueue()`, so
    // advancing fake timers returns before the fs work it starts has run.
    const { queuePrune } = await serviceModule
    await writeLock(['debounced-skill'])

    // Act
    queuePrune(toSkillName('debounced-skill'))

    // Assert: wait on the effect, not the call. `removeSkillsMock` is async and
    // rewrites the lock in its body, so waiting for the invocation alone lets
    // the read below race its `writeFile` — which is what it did on CI.
    await vi.waitFor(async () => {
      expect(await readLockKeys()).toEqual([])
    })
    expect(removeSkillsMock).toHaveBeenCalledWith(['debounced-skill'])
  })

  test('logs the surviving names when a queued prune does not remove them', async () => {
    // Arrange: `skills remove` exits 0 even when a removal failed, so the
    // service verifies by re-reading and must say so when the key survives.
    const { queuePrune, flushPruneQueue } = await serviceModule
    await writeLock(['stubborn-skill'])
    removeSkillsMock.mockImplementation(async () => ({
      success: true,
      results: [],
    }))
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    // Act
    queuePrune(toSkillName('stubborn-skill'))
    await flushPruneQueue()

    // Assert
    expect(consoleError).toHaveBeenCalledWith(
      'skillLockService: prune failed',
      expect.objectContaining({ failed: ['stubborn-skill'] }),
    )
    expect(await readLockKeys()).toEqual(['stubborn-skill'])
    consoleError.mockRestore()
  })
})

describe('runLockWrite', () => {
  test('runs overlapping lock writes one at a time', async () => {
    // Arrange
    // Two CLI children rewriting .skill-lock.json concurrently can truncate it,
    // and the CLI treats a truncated lock as an empty one.
    const { runLockWrite } = await serviceModule
    const order: string[] = []

    /** Records entry, yields the event loop, then records exit. */
    const recordOverlap = async (label: string): Promise<void> => {
      order.push(`${label}:start`)
      await new Promise((resolve) => setTimeout(resolve, 5))
      order.push(`${label}:end`)
    }

    // Act
    await Promise.all([
      runLockWrite(async () => recordOverlap('first')),
      runLockWrite(async () => recordOverlap('second')),
    ])

    // Assert
    expect(order).toEqual([
      'first:start',
      'first:end',
      'second:start',
      'second:end',
    ])
  })

  test('keeps the chain alive after an operation rejects', async () => {
    // Arrange
    const { runLockWrite } = await serviceModule

    // Act
    const failed = runLockWrite(async () => {
      throw new Error('install exploded')
    })
    const afterFailure = runLockWrite(async () => 'still running')

    // Assert
    await expect(failed).rejects.toThrow('install exploded')
    await expect(afterFailure).resolves.toBe('still running')
  })

  test('repairs a lock torn into malformed UTF-8 instead of certifying it intact', async () => {
    // Arrange — bytes that lossy decoding would turn into U+FFFD garbage must
    // still count as damage: the finalizer must not certify them as an intact
    // envelope and skip the repair the tear actually needs.
    const { runLockWrite } = await serviceModule
    await writeFile(
      lockPath,
      JSON.stringify({
        version: 3,
        skills: {
          'alpha-skill': {
            source: 'acme/skills',
            sourceType: 'github',
            canonicalCopyHash: 'a'.repeat(64),
          },
        },
      }),
      'utf-8',
    )

    // Act — the operation tears the live lock into malformed UTF-8 mid-write.
    await runLockWrite(async () => {
      await writeFile(lockPath, Buffer.from([0x7b, 0xfe, 0xff, 0x22]))
    })

    // Assert — repair restores readable envelope bytes rather than the torn
    // malformed occupant surviving as the lock.
    const repaired = await readFile(lockPath)
    expect(() => JSON.parse(repaired.toString('utf-8'))).not.toThrow()
    expect(repaired.includes(0xfe) && repaired.includes(0xff)).toBe(false)
  })

  test('restores the install records a killed `npx skills` truncated out of the lock', async () => {
    // Arrange
    // The user can kill the CLI between its `O_TRUNC` open and its write, and
    // a zero-length lock reads as an empty one: every install record gone.
    const { runLockWrite } = await serviceModule
    await writeLock(['tdd-workflow', 'code-review'])
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    // Act
    await runLockWrite(async () => {
      await writeFile(lockPath, '', 'utf-8')
    })

    // Assert
    expect(await readLockKeys()).toEqual(['tdd-workflow', 'code-review'])
    // The truncated inode moved aside may still be a slow writer rather than a
    // dead one: retirement waits for its completion state, so the incident
    // checkpoint intentionally survives this repair for a later retry.
    await access(`${lockPath}.recovering`)
    consoleWarn.mockRestore()
  })

  test('restores checkpoint rows when syntactically valid bare JSON occupies the live lock', async () => {
    // Arrange — `{}` parses as JSON but is not a skill-lock envelope. It must
    // not retire the richer `.recovering` checkpoint as if it were a valid lock.
    const { runLockWrite } = await serviceModule
    const { removeSkillFromLock } = await import('./skillManager/lockFile')
    await writeLock(['alpha', 'neighbor', 'retired-skill'])
    const checkpoint = await readFile(lockPath, 'utf-8')
    await writeFile(`${lockPath}.recovering`, checkpoint, 'utf-8')
    await writeFile(lockPath, '{}', 'utf-8')

    // Act — an operation that writes no lock, then a removal.
    await runLockWrite(async () => undefined)
    const keysAfterRepair = await readLockKeys()
    const isRepairOpen = await access(`${lockPath}.recovering`).then(
      () => true,
      () => false,
    )
    await runLockWrite(async () => {
      await removeSkillFromLock(toSkillName('retired-skill'))
    })

    // Assert — the union brings every row back. The invalid `{}` file moved
    // aside may still belong to a slow writer, so the repair stays open until
    // the app publishes a removal: its copy would bring the removed row back.
    expect(keysAfterRepair).toEqual(['alpha', 'neighbor', 'retired-skill'])
    expect(isRepairOpen).toBe(true)
    expect(await readLockKeys()).toEqual(['alpha', 'neighbor'])
    await expect(access(`${lockPath}.recovering`)).rejects.toThrow()
  })

  test('rejects a mutation when the torn-recovery checkpoint is not a lock envelope', async () => {
    // Arrange — a checkpoint that parses as JSON but is no envelope can never
    // be incident authority; recovery must fail closed instead of guessing.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await writeFile(`${lockPath}.recovering`, '{"version":3}', 'utf-8')

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow(
      'Skill lock recovery checkpoint is invalid',
    )
  })

  test('rejects a mutation when the torn-recovery checkpoint is malformed UTF-8', async () => {
    // Arrange — malformed bytes are damage, not evidence: lossy decoding must
    // not launder them into a valid-looking checkpoint.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await writeFile(`${lockPath}.recovering`, Buffer.from([0x7b, 0xfe, 0xff]))

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow(
      'Skill lock recovery checkpoint is invalid',
    )
  })

  test('rejects a mutation when torn-occupant metadata loses its required shape', async () => {
    // Arrange — metadata missing the version/occupant identity fields is
    // uncertainty, never proof of absence.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    const checkpoint = await readFile(lockPath, 'utf-8')
    await writeFile(`${lockPath}.recovering`, checkpoint, 'utf-8')
    await writeFile(
      `${lockPath}.recovering.occupants`,
      '{"version":3,"occupants":[{"path":5}]}',
      'utf-8',
    )
    await writeFile(lockPath, '', 'utf-8')

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow()
  })

  test('rejects a mutation when the publication journal is malformed UTF-8', async () => {
    // Arrange — journal bytes that lossy decoding would launder must read as
    // corruption, never as a recoverable transaction.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await writeFile(
      `${lockPath}.publication-journal`,
      Buffer.from([0x7b, 0xfe]),
    )

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow(
      'Skill lock publication journal is corrupt',
    )
  })

  test('rejects a mutation when the publication journal is not JSON', async () => {
    // Arrange
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await writeFile(
      `${lockPath}.publication-journal`,
      'not json at all',
      'utf-8',
    )

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow(
      'Skill lock publication journal is corrupt',
    )
  })

  test('rejects a mutation when the publication journal has an invalid shape', async () => {
    // Arrange — valid JSON whose generations records violate the one-variant
    // invariant cannot drive recovery.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await writeFile(
      `${lockPath}.publication-journal`,
      JSON.stringify({
        version: 1,
        canonicalDir: join(sourceDir, 'alpha'),
        rowKey: 'alpha',
        displacedPath: `${lockPath}.displaced`,
        generations: [{ bytes: 'x', path: 'y' }],
      }),
      'utf-8',
    )

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow(
      'Skill lock publication journal has an invalid shape',
    )
  })

  /**
   * Write a shape-valid publication journal for recovery-path scenarios.
   * Exists because the fail-closed probes beyond shape validation — missing
   * proposals, row mismatches — can only be reached through a journal the
   * reader accepts as a real interrupted transaction.
   * @param overrides - Journal fields to override for the scenario.
   * @returns The journal object as written.
   */
  const writeValidJournal = async (
    overrides: Record<string, unknown> = {},
  ): Promise<void> => {
    await writeFile(
      `${lockPath}.publication-journal`,
      JSON.stringify({
        version: 3,
        displacedPath: `${lockPath}.displaced-test`,
        temporaryPath: `${lockPath}.tmp-test`,
        proposalPath: `${lockPath}.proposal-test`,
        rowKey: 'alpha',
        canonicalDir: join(sourceDir, 'alpha'),
        expectedPublishedEntry: {
          source: 'acme/skills',
          sourceType: 'github',
          canonicalCopyHash: 'a'.repeat(64),
        },
        ...overrides,
      }),
      'utf-8',
    )
  }

  test('rejects a mutation when the journal displaced evidence vanished before recovery', async () => {
    // Arrange — the proposal verifies, but the displaced sidecar the journal
    // recorded is already gone: recovery must treat the missing evidence as
    // absent rather than crashing or inventing rows.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    // The journal core validation proves the canonical directory is real
    // before recovery reads any evidence, so the target tree must exist.
    await mkdir(join(sourceDir, 'alpha'), { recursive: true })
    await writeValidJournal()
    await writeFile(
      `${lockPath}.proposal-test`,
      JSON.stringify({
        version: 3,
        skills: {
          alpha: {
            source: 'acme/skills',
            sourceType: 'github',
            canonicalCopyHash: 'a'.repeat(64),
          },
        },
      }),
      'utf-8',
    )

    // Act / Assert — recovery fails closed: the displaced bytes cannot be
    // fingerprinted, so the interrupted transaction cannot be verified.
    await expect(runLockWrite(async () => undefined)).rejects.toThrow()
  })

  test('rejects a mutation when the journal proposal file is missing', async () => {
    // Arrange — a journal without its independently fsynced proposal has no
    // recoverable baseline; guessing one would invent rows.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await writeValidJournal()

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow(
      'Skill lock publication journal has no recoverable proposal',
    )
  })

  test('rejects a mutation when the journal proposal lacks the expected row', async () => {
    // Arrange — a proposal whose bytes do not carry the journal row proves the
    // transaction metadata and its payload diverged; neither may win.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await writeValidJournal()
    await writeFile(
      `${lockPath}.proposal-test`,
      JSON.stringify({ version: 3, skills: {} }),
      'utf-8',
    )

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow(
      'Skill lock publication recovery found a row mismatch',
    )
  })

  test('snapshots the live lock when a batch checkpoint arrives without committed bytes', async () => {
    // Arrange — advanceSnapshot without arguments must read the live pathname:
    // batch writers that commit through a path other than the atomic writer
    // still checkpoint the newest durable state.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    let checkpointed: string | undefined

    // Act
    await runLockWrite(async (advanceSnapshot) => {
      await advanceSnapshot()
      checkpointed = await readFile(lockPath, 'utf-8')
    })

    // Assert — the snapshot path observed the same valid live bytes.
    expect(checkpointed).toContain('alpha')
  })

  test('skips snapshot restoration when a publication journal owns the incident', async () => {
    // Arrange — a strict publication journal appearing during the operation
    // owns reconciliation; restoring even a newer snapshot could hide the
    // tree-consistent roll-forward state it preserves.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    // Act — tear the live lock, then raise the journal inside the operation.
    await runLockWrite(async () => {
      await writeFile(lockPath, '', 'utf-8')
      await writeFile(
        `${lockPath}.publication-journal`,
        JSON.stringify({ version: 3 }),
        'utf-8',
      )
    })

    // Assert — the finalizer deferred to the journal and left the torn bytes
    // untouched rather than rewriting them from the snapshot.
    expect(await readFile(lockPath, 'utf-8')).toBe('')
    consoleWarn.mockRestore()
  })

  test('refuses a strict mutation against undecodable lock bytes', async () => {
    // Arrange
    const { readSkillLockForMutation } =
      await import('./skillManager/lockFile.js')
    await writeFile(lockPath, Buffer.from([0xff, 0xfe, 0xfd, 0x00]))

    // Act + Assert
    await expect(readSkillLockForMutation()).rejects.toThrow(
      'refusing to discard installation records',
    )
  })

  test('refuses a strict mutation against corrupt lock bytes rather than discarding them', async () => {
    // Arrange — removal writes back every row it read, so a silent empty read
    // would delete every record.
    const { readSkillLockForMutation } =
      await import('./skillManager/lockFile.js')
    await writeFile(lockPath, '{"version":3,"skills":', 'utf-8')

    // Act + Assert
    await expect(readSkillLockForMutation()).rejects.toThrow(
      'refusing to discard installation records',
    )
  })

  test('rejects a mutation when the journal entry carries no canonical hash', async () => {
    // Arrange — without the expected digest the tree verification has nothing
    // to prove the publication against; recovery must fail closed.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await mkdir(join(sourceDir, 'alpha'), { recursive: true })
    await writeValidJournal({
      expectedPublishedEntry: {
        source: 'acme/skills',
        sourceType: 'github',
      },
    })
    await writeFile(
      `${lockPath}.proposal-test`,
      JSON.stringify({
        version: 3,
        skills: {
          alpha: { source: 'acme/skills', sourceType: 'github' },
        },
      }),
      'utf-8',
    )

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow(
      'Skill lock publication journal has no canonical hash',
    )
  })

  test('rejects a mutation when a journal generation is not an object record', async () => {
    // Arrange — a malformed generations array entry fails shape validation
    // closed rather than replaying as an empty generation.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await writeValidJournal({ generations: ['not-a-record'] })

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow(
      'Skill lock publication journal has an invalid shape',
    )
  })

  test('rejects a mutation when a generation byte record parses to invalid lock content', async () => {
    // Arrange — bytes can satisfy the envelope predicate yet fail the strict
    // lock parser; replaying them would retire rows as zero evidence.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await writeValidJournal({
      generations: [{ bytes: '{"version":1,"skills":{}}' }],
    })

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow(
      'Skill lock publication journal has an invalid shape',
    )
  })

  test('rejects a mutation when a generation pathname escapes the occupant naming rule', async () => {
    // Arrange — a pathname record pointing outside the journal occupant
    // namespace must never be trusted as replay evidence.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await writeValidJournal({ generations: [{ path: '/etc/passwd' }] })

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow(
      'Skill lock publication journal has an invalid shape',
    )
  })

  test('rejects a mutation when the journal canonical path is not a real directory', async () => {
    // Arrange — the journal binds a canonical directory that is actually a
    // regular file: trusting the hash walk over it would certify nothing.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await mkdir(join(sourceDir), { recursive: true })
    await writeFile(join(sourceDir, 'alpha'), 'not a directory', 'utf-8')
    await writeValidJournal()
    await writeFile(
      `${lockPath}.proposal-test`,
      JSON.stringify({
        version: 3,
        skills: {
          alpha: {
            source: 'acme/skills',
            sourceType: 'github',
            canonicalCopyHash: 'a'.repeat(64),
          },
        },
      }),
      'utf-8',
    )

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow(
      'Skill lock publication journal canonical path is invalid',
    )
  })

  test('rejects a mutation when a journal generation is a record carrying both inline bytes and a pathname', async () => {
    // Arrange — malformed generation records must fail shape validation closed:
    // replaying them could silently discard rows the journal still retires.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await writeValidJournal({ generations: [{ bytes: '{}', path: 'x' }] })

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow(
      'Skill lock publication journal has an invalid shape',
    )
  })

  test('rejects a mutation when a journal generation is an owned record backed by a pathname', async () => {
    // Arrange — malformed generation records must fail shape validation closed:
    // replaying them could silently discard rows the journal still retires.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await writeValidJournal({ generations: [{ own: true, path: 'x' }] })

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow(
      'Skill lock publication journal has an invalid shape',
    )
  })

  test('rejects a mutation when a journal generation is a byte record that is not a valid v3 envelope', async () => {
    // Arrange — malformed generation records must fail shape validation closed:
    // replaying them could silently discard rows the journal still retires.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await writeValidJournal({ generations: [{ bytes: '{"version":1}' }] })

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow(
      'Skill lock publication journal has an invalid shape',
    )
  })

  test('rejects a mutation when the journal generations field is not an array', async () => {
    // Arrange — a scalar generations field cannot be replayed; treating it as
    // absent would retire rows whose evidence was never examined.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await writeValidJournal({ generations: 'not-an-array' })

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow(
      'Skill lock publication journal has an invalid shape',
    )
  })

  test('rejects a mutation when a journal generation marks provenance with a non-true flag', async () => {
    // Arrange — own is a provenance marker, not a boolean toggle: an explicit
    // false is malformed data that must fail closed rather than replay.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await writeValidJournal({ generations: [{ bytes: '{}', own: false }] })

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow(
      'Skill lock publication journal has an invalid shape',
    )
  })

  test('rejects a mutation when the publication journal document is not an object', async () => {
    // Arrange — valid JSON that is a scalar reaches shape validation rather
    // than the corrupt-parse path and must fail closed there.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await writeFile(
      `${lockPath}.publication-journal`,
      JSON.stringify('a scalar journal'),
      'utf-8',
    )

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow(
      'Skill lock publication journal has an invalid shape',
    )
  })

  test('rejects a mutation when the journal proposal bytes are not valid lock content', async () => {
    // Arrange — the proposal exists but its bytes fail the strict lock parser:
    // proving the expected row inside them is impossible, so recovery must
    // fail closed instead of treating the transaction as verifiable.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await writeValidJournal()
    await writeFile(
      `${lockPath}.proposal-test`,
      '{"version":1,"skills":{}}',
      'utf-8',
    )

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow()
  })

  test('rejects a mutation when a journal generation is a record carrying neither bytes nor a pathname', async () => {
    // Arrange — malformed generation records must fail shape validation closed:
    // replaying them could silently discard rows the journal still retires.
    const { runLockWrite } = await serviceModule
    await writeLock(['alpha'])
    await writeValidJournal({ generations: [{}] })

    // Act / Assert
    await expect(runLockWrite(async () => undefined)).rejects.toThrow(
      'Skill lock publication journal has an invalid shape',
    )
  })

  test('merge-repairs a valid but conflicting live occupant against the incident checkpoint', async () => {
    // Arrange — the live file is a valid envelope, yet it lacks rows the
    // incident checkpoint proves existed: accepting it verbatim would drop
    // those rows, so recovery must union-merge every generation newest-wins
    // and republish the merged document instead.
    const { runLockWrite } = await serviceModule
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await writeLock(['alpha', 'neighbor'])
    const checkpoint = await readFile(lockPath, 'utf-8')
    await writeFile(`${lockPath}.recovering`, checkpoint, 'utf-8')
    // A valid but stale generation: only one of the two checkpoint rows.
    await writeLock(['alpha'])

    // Act — mutation entry reconciliation performs the merge repair.
    await runLockWrite(async () => undefined)

    // Assert — both checkpoint rows survive in the republished live lock.
    expect(await readLockKeys()).toEqual(['alpha', 'neighbor'])
    consoleWarn.mockRestore()
  })

  test('uses a journaled torn occupant when retrying recovery after losing the live lock', async () => {
    // Arrange — the stale checkpoint still contains `removed`, while the valid
    // occupant moved aside by the first repair contains the newer `late` row.
    // No journal proves anyone intended to delete `removed`, so union-merge
    // keeps it crash-loss evidence while the occupant's newer rows still win.
    const { runLockWrite } = await serviceModule
    const { removeSkillFromLock } = await import('./skillManager/lockFile')
    await writeLock(['alpha', 'removed'])
    const staleCheckpoint = await readFile(lockPath, 'utf-8')
    await writeLock(['alpha', 'late', 'retired-skill'])
    const newerOccupant = await readFile(lockPath, 'utf-8')
    const occupantPath = `${lockPath}.torn-occupant-recorded-test`
    await writeFile(occupantPath, newerOccupant, 'utf-8')
    await writeFile(`${lockPath}.recovering`, staleCheckpoint, 'utf-8')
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
    await rm(lockPath, { force: true })

    // Act
    await runLockWrite(async () => {
      await removeSkillFromLock(toSkillName('retired-skill'))
    })

    // Assert — checkpoint rows and the occupant's rows both survive, and the
    // removal applies to the merged result.
    expect(await readLockKeys()).toEqual(['alpha', 'removed', 'late'])
    await expect(access(`${lockPath}.recovering`)).rejects.toThrow()
    await expect(access(`${lockPath}.recovering.occupants`)).rejects.toThrow()
  })

  test('exposes the journaled torn occupant rather than stale checkpoint rows in a read-only view', async () => {
    // Arrange — read-only fallback must select the same generation write-side
    // repair would select: the union of every incident generation. `removed`
    // is crash-loss evidence (no journal proves deletion), so it survives
    // alongside the occupant's newer `late` row.
    await writeLock(['alpha', 'removed'])
    const staleCheckpoint = await readFile(lockPath, 'utf-8')
    await writeLock(['alpha', 'late'])
    const newerOccupant = await readFile(lockPath, 'utf-8')
    const occupantPath = `${lockPath}.torn-occupant-readonly-test`
    await writeFile(occupantPath, newerOccupant, 'utf-8')
    await writeFile(`${lockPath}.recovering`, staleCheckpoint, 'utf-8')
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
    await rm(lockPath, { force: true })
    const { readSkillLock } = await import('./skillManager/lockFile')

    // Act
    const lock = await readSkillLock()

    // Assert
    expect(Object.keys(lock.skills)).toEqual(['alpha', 'removed', 'late'])
    await expect(access(lockPath)).rejects.toThrow()
  })

  test('exposes the recorded torn occupant when invalid bytes still occupy the live lock', async () => {
    // Arrange — write-side repair would move the invalid live bytes aside and
    // union-merge every incident generation. The read-only view must expose
    // exactly what mutation would recover: `removed` survives as crash-loss
    // evidence alongside the occupant's newer `late` row.
    await writeLock(['alpha', 'removed'])
    const staleCheckpoint = await readFile(lockPath, 'utf-8')
    await writeLock(['alpha', 'late'])
    const newerOccupant = await readFile(lockPath, 'utf-8')
    const occupantPath = `${lockPath}.torn-occupant-occupied-read-test`
    await writeFile(occupantPath, newerOccupant, 'utf-8')
    await writeFile(`${lockPath}.recovering`, staleCheckpoint, 'utf-8')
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
    await writeFile(lockPath, '{', 'utf-8')
    const { readSkillLock } = await import('./skillManager/lockFile')

    // Act
    const lock = await readSkillLock()

    // Assert
    expect(Object.keys(lock.skills)).toEqual(['alpha', 'removed', 'late'])
  })

  test('ignores torn occupant metadata bound to a superseded checkpoint incident', async () => {
    // Arrange — metadata is incident-scoped. A stale recorded occupant carrying
    // `removed` must not become authoritative merely because its bytes are valid
    // when a later checkpoint intentionally omits that row.
    const { runLockWrite } = await serviceModule
    const { removeSkillFromLock } = await import('./skillManager/lockFile')
    await writeLock(['alpha', 'retired-skill'])
    const incidentCheckpoint = await readFile(lockPath, 'utf-8')
    await writeLock(['alpha', 'removed'])
    const staleOccupantBytes = await readFile(lockPath, 'utf-8')
    const occupantPath = `${lockPath}.torn-occupant-stale-incident`
    await writeFile(occupantPath, staleOccupantBytes, 'utf-8')
    await writeFile(`${lockPath}.recovering`, incidentCheckpoint, 'utf-8')
    await writeFile(
      `${lockPath}.recovering.occupants`,
      JSON.stringify({
        version: 3,
        occupants: [
          {
            path: occupantPath,
            checkpointDev: 0,
            checkpointIno: 0,
            checkpointCtimeMs: 0,
            checkpointBirthtimeMs: 0,
          },
        ],
      }),
      'utf-8',
    )
    await rm(lockPath, { force: true })

    // Act
    await runLockWrite(async () => {
      await removeSkillFromLock(toSkillName('retired-skill'))
    })

    // Assert
    expect(await readLockKeys()).toEqual(['alpha'])
  })

  test('leaves a lock the user legitimately emptied alone', async () => {
    // Arrange
    // Removing the last skill is a real write, and its result is valid JSON.
    const { runLockWrite } = await serviceModule
    await writeLock(['tdd-workflow'])

    // Act
    await runLockWrite(async () => {
      await writeFile(lockPath, '{"version":3,"skills":{}}', 'utf-8')
    })

    // Assert
    expect(await readLockKeys()).toEqual([])
  })

  test('keeps a lock a newer CLI wrote instead of reverting it to the snapshot', async () => {
    // Arrange
    // A lock at a version this app does not support still parses, so it is a
    // successful write and not damage — judging it by `readSkillLockKeys`
    // would classify it as unavailable and clobber it with our stale copy.
    const { runLockWrite } = await serviceModule
    await writeLock(['old-skill'])

    // Act
    await runLockWrite(async () => {
      await writeFile(
        lockPath,
        '{"version":99,"skills":{"installed-by-newer-cli":{}}}',
        'utf-8',
      )
    })

    // Assert
    expect(await readLockKeys()).toEqual(['installed-by-newer-cli'])
  })

  test('deletes the zero-byte lock a killed first `npx skills add` leaves behind', async () => {
    // Arrange
    // No lock exists yet, so there are no bytes to put back — and a leftover
    // unparseable file is worse than none: a missing lock reads as empty, an
    // unparseable one reads as unavailable and blocks every prune scan.
    const { runLockWrite } = await serviceModule
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    // Act
    await runLockWrite(async () => {
      await writeFile(lockPath, '', 'utf-8')
    })

    // Assert
    await expect(access(lockPath)).rejects.toThrow()
    consoleWarn.mockRestore()
  })

  test('preserves a first-install writer that completes in the tracked torn occupant', async () => {
    // Arrange — the first repair sees a zero-byte lock with an absent snapshot,
    // moves it aside, and leaves an empty checkpoint plus incident metadata.
    const { runLockWrite } = await serviceModule
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await runLockWrite(async () => {
      await writeFile(lockPath, '', 'utf-8')
    })
    const metadata = JSON.parse(
      await readFile(`${lockPath}.recovering.occupants`, 'utf-8'),
    ) as { occupants: { path: string }[] }
    expect(metadata.occupants).toHaveLength(1)
    const occupantPath = metadata.occupants[0].path
    // Simulate the writer completing after that first read classified the
    // inode as torn. Retry must rediscover it through durable metadata.
    await writeFile(
      occupantPath,
      JSON.stringify(
        {
          version: 3,
          skills: {
            external: { source: 'owner/external', sourceType: 'github' },
            'retired-skill': { source: 'owner/retired', sourceType: 'github' },
          },
        },
        null,
        2,
      ),
      'utf-8',
    )
    const { removeSkillFromLock } = await import('./skillManager/lockFile')

    // Act
    await runLockWrite(async () => {
      await removeSkillFromLock(toSkillName('retired-skill'))
    })

    // Assert
    expect(await readLockKeys()).toEqual(['external'])
    await expect(access(`${lockPath}.recovering`)).rejects.toThrow()
    consoleWarn.mockRestore()
  })

  test('leaves an already-corrupt lock exactly as it found it', async () => {
    // Arrange
    // Nothing here knows what the good bytes were, so writing anything back
    // would be inventing them.
    const { runLockWrite } = await serviceModule
    await mkdir(join(sharedHome, '.agents'), { recursive: true })
    await writeFile(lockPath, 'corrupt before we ever ran', 'utf-8')

    // Act
    await runLockWrite(async () => undefined)

    // Assert
    expect(await readFile(lockPath, 'utf-8')).toBe('corrupt before we ever ran')
  })

  test('reports a repair it could not perform instead of failing the operation', async () => {
    // Arrange
    // The repair writes a temp file next to the lock, so a directory the app
    // cannot write to is where it runs out of options.
    const { runLockWrite } = await serviceModule
    const agentsDir = join(sharedHome, '.agents')
    await writeLock(['tdd-workflow'])
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    // Act
    const ran = await runLockWrite(async () => {
      await writeFile(lockPath, '', 'utf-8')
      await chmod(agentsDir, 0o500)
      return 'operation ran'
    })

    // Assert
    expect(ran).toBe('operation ran')
    expect(consoleError).toHaveBeenCalledWith(
      'skillLockService: torn lock could not be repaired',
      expect.objectContaining({ code: 'EACCES' }),
    )
    consoleError.mockRestore()
  })

  test('still runs the operation when the lock cannot be snapshotted', async () => {
    // Arrange
    // A missing snapshot only costs the restore. Removal reads the lock itself
    // and refuses when it cannot, so the queue does not refuse for it.
    const { runLockWrite } = await serviceModule
    await writeLock(['tdd-workflow'])
    await chmod(lockPath, 0o000)
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    // Act
    const ran = await runLockWrite(async () => 'operation ran')

    // Assert
    expect(ran).toBe('operation ran')
    // Also pins that the snapshot really failed: `chmod` does not deny for
    // root, and without this the test would pass having proven nothing.
    expect(consoleWarn).toHaveBeenCalledWith(
      'skillLockService: lock snapshot failed',
      expect.objectContaining({ code: 'EACCES' }),
    )
    await chmod(lockPath, 0o644)
    consoleWarn.mockRestore()
  })
})

describe('readSkillLockText', () => {
  // The user's own formatting, a trailing newline and broken JSON must survive.
  const lockText = '{\n  "version": 3,\n  "skills": { "日本語": {} }\n'

  beforeEach(async () => {
    await rm(sharedHome, { recursive: true, force: true })
    await mkdir(join(sharedHome, '.agents'), { recursive: true })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  test('shows the skill lock exactly as it is on the disk', async () => {
    // Arrange
    vi.stubEnv('XDG_STATE_HOME', '')
    await writeFile(lockPath, lockText, 'utf-8')
    const { readSkillLockText } = await serviceModule

    // Act
    const read = await readSkillLockText()

    // Assert
    expect(read).toMatchObject({
      status: 'ready',
      kind: 'text',
      data: { name: '.skill-lock.json', content: lockText },
    })
  })

  test('shows the skill lock of XDG_STATE_HOME when the user has set it', async () => {
    // Arrange
    const stateHome = join(sharedHome, 'state')
    vi.stubEnv('XDG_STATE_HOME', stateHome)
    await mkdir(join(stateHome, 'skills'), { recursive: true })
    await writeFile(
      join(stateHome, 'skills', '.skill-lock.json'),
      '{"from":"state"}',
      'utf-8',
    )
    await writeFile(lockPath, '{"from":"agents"}', 'utf-8')
    const { readSkillLockText } = await serviceModule

    // Act
    const read = await readSkillLockText()

    // Assert
    expect(read).toMatchObject({ data: { content: '{"from":"state"}' } })
  })

  test('shows a skill lock that is a symlink into a dotfiles folder', async () => {
    // Arrange
    vi.stubEnv('XDG_STATE_HOME', '')
    await mkdir(join(sharedHome, 'dotfiles'), { recursive: true })
    await writeFile(
      join(sharedHome, 'dotfiles', 'skills.json'),
      lockText,
      'utf-8',
    )
    await symlink(join(sharedHome, 'dotfiles', 'skills.json'), lockPath)
    const { readSkillLockText } = await serviceModule

    // Act
    const read = await readSkillLockText()

    // Assert
    expect(read).toMatchObject({ data: { content: lockText } })
  })

  test.each([
    { target: 'photo.png', content: 'not an image' },
    { target: 'lock.bin', content: 'binary' },
  ])(
    'refuses a skill lock that is a symlink to $target, which has no text to show',
    async ({ target, content }) => {
      // Arrange
      vi.stubEnv('XDG_STATE_HOME', '')
      await writeFile(join(sharedHome, target), content, 'utf-8')
      await symlink(join(sharedHome, target), lockPath)
      const { readSkillLockText } = await serviceModule

      // Act
      const read = await readSkillLockText()

      // Assert
      expect(read).toEqual({ status: 'error', code: 'denied' })
    },
  )

  test('says that the skill lock is gone when it was deleted after the last refresh', async () => {
    // Arrange
    vi.stubEnv('XDG_STATE_HOME', '')
    const { readSkillLockText } = await serviceModule

    // Act
    const read = await readSkillLockText()

    // Assert
    expect(read).toEqual({ status: 'error', code: 'missing' })
  })

  test('refuses a skill lock over the 512 KB preview limit', async () => {
    // Arrange
    vi.stubEnv('XDG_STATE_HOME', '')
    await writeFile(lockPath, ' '.repeat(512 * 1024 + 1), 'utf-8')
    const { readSkillLockText } = await serviceModule

    // Act
    const read = await readSkillLockText()

    // Assert
    expect(read).toEqual({ status: 'error', code: 'limit' })
  })
})
