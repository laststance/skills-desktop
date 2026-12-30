import { mkdtempSync, realpathSync } from 'node:fs'
import type { PathLike } from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import {
  access,
  chmod,
  link,
  mkdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import type * as NodeOs from 'node:os'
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

import { toSkillName, toAbsolutePath } from '@/shared/types'

import { writeInstalledSkill } from './installedSkillFixture'
import type { SkillLockEntry, SkillLockFile } from './lockFile'

/**
 * Recovery of a skill update that v0.37.0 did not finish. That version moved the
 * lock aside, recorded the new row in a publication journal, and then wrote the
 * lock again; quitting in between leaves the journal and its side files. This
 * version never starts such a write, so each test puts those files on disk.
 *
 * The filesystem stays real. The only seam is a one-time callback after chosen
 * calls, because no healthy filesystem produces another writer on demand.
 */

// Stamped synchronously at module load, before `main/constants` evaluates.
const sharedHome = realpathSync(
  mkdtempSync(join(tmpdir(), 'skill-lock-recovery-test-')),
)
const sourceDir = join(sharedHome, '.agents', 'skills')
const lockPath = join(sharedHome, '.agents', '.skill-lock.json')
const journalPath = `${lockPath}.publication-journal`
const displacedPath = `${lockPath}.displaced-v0370`
const temporaryPath = `${lockPath}.tmp-v0370`
const proposalPath = `${lockPath}.proposal-v0370`

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: () => sharedHome }
})

// `main/constants` imports from the bare `'os'` specifier — both need mocking.
vi.mock('os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('os')
  return { ...actual, homedir: () => sharedHome }
})

/** Another writer's action, run once at a chosen point; null leaves the call alone. */
type InterferenceOnce = null | (() => Promise<void>)

const fsControl = vi.hoisted(() => ({
  /** Run once after the live lock is read, even when that read reports absence. */
  afterLockReadOnce: null as InterferenceOnce,
  /** Run once after the publication journal is read. */
  afterJournalReadOnce: null as InterferenceOnce,
  /** Run once after recovery links its result to the live lock path. */
  afterLockPublishedOnce: null as InterferenceOnce,
  /** Run once after the app wrote its next lock, before it replaces the live one. */
  afterNextLockWrittenOnce: null as InterferenceOnce,
  /** Run once after the app gave an open repair the lock it is about to publish. */
  afterRecoveryCopyReplacedOnce: null as InterferenceOnce,
  /** Run once instead of the rename that replaces the live lock. */
  insteadOfLockRenameOnce: null as InterferenceOnce,
}))

vi.mock('node:fs/promises', async () => {
  const actual =
    await vi.importActual<typeof NodeFsPromises>('node:fs/promises')
  return {
    ...actual,
    readFile: async (path: PathLike, options?: never) => {
      try {
        return await actual.readFile(path, options)
      } finally {
        if (String(path) === lockPath) {
          const callback = fsControl.afterLockReadOnce
          fsControl.afterLockReadOnce = null
          await callback?.()
        }
        if (String(path) === journalPath) {
          const callback = fsControl.afterJournalReadOnce
          fsControl.afterJournalReadOnce = null
          await callback?.()
        }
      }
    },
    writeFile: async (
      path: PathLike,
      data: string,
      options?: never,
    ): Promise<void> => {
      await actual.writeFile(path, data, options)
      if (String(path).startsWith(`${lockPath}.tmp-`)) {
        const callback = fsControl.afterNextLockWrittenOnce
        fsControl.afterNextLockWrittenOnce = null
        await callback?.()
      }
    },
    rename: async (oldPath: PathLike, newPath: PathLike): Promise<void> => {
      if (String(newPath) === lockPath && fsControl.insteadOfLockRenameOnce) {
        const callback = fsControl.insteadOfLockRenameOnce
        fsControl.insteadOfLockRenameOnce = null
        await callback()
        return
      }
      await actual.rename(oldPath, newPath)
      // Repair replaces its copy too; only the one without `beta` is a removal's.
      if (
        String(newPath) === `${lockPath}.recovering` &&
        fsControl.afterRecoveryCopyReplacedOnce &&
        !(await actual.readFile(newPath, 'utf-8')).includes('"beta"')
      ) {
        const callback = fsControl.afterRecoveryCopyReplacedOnce
        fsControl.afterRecoveryCopyReplacedOnce = null
        await callback()
      }
    },
    link: async (existingPath: PathLike, newPath: PathLike): Promise<void> => {
      await actual.link(existingPath, newPath)
      if (String(newPath) === lockPath) {
        const callback = fsControl.afterLockPublishedOnce
        fsControl.afterLockPublishedOnce = null
        await callback?.()
      }
    },
  }
})

const lockFileModule = import('./lockFile')

beforeEach(async () => {
  await rm(join(sharedHome, '.agents'), { recursive: true, force: true })
  await rm(join(sharedHome, '.claude'), { recursive: true, force: true })
  await mkdir(sourceDir, { recursive: true })
  delete process.env.XDG_STATE_HOME
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(sharedHome, '.claude'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  fsControl.afterLockReadOnce = null
  fsControl.afterJournalReadOnce = null
  fsControl.afterLockPublishedOnce = null
  fsControl.afterNextLockWrittenOnce = null
  fsControl.insteadOfLockRenameOnce = null
  fsControl.afterRecoveryCopyReplacedOnce = null
})

afterAll(async () => {
  await rm(sharedHome, { recursive: true, force: true })
})

/** Read and parse the live lock straight off disk. */
async function readDiskLock(): Promise<SkillLockFile> {
  return JSON.parse(await readFile(lockPath, 'utf-8'))
}

/** Write a lock document the way both the CLI and the app format it. */
async function writeLockDocument(
  path: string,
  lock: SkillLockFile,
): Promise<void> {
  await writeFile(path, JSON.stringify(lock, null, 2), 'utf-8')
}

/**
 * Write the journal v0.37.0 leaves for one interrupted row.
 * @param rowKey - Lock key and folder name of the updated skill.
 * @param expectedPublishedEntry - Row the update was about to record.
 * @param before - Lock before the update; v0.37.0 stores its bytes inline first.
 * @param occupantPaths - Locks an earlier recovery moved aside and recorded.
 * @example await writeJournal('alpha', proposed.skills['alpha'], before)
 */
async function writeJournal(
  rowKey: string,
  expectedPublishedEntry: SkillLockEntry,
  before: SkillLockFile,
  occupantPaths: readonly string[] = [],
): Promise<void> {
  await writeFile(
    journalPath,
    JSON.stringify({
      version: 3,
      displacedPath,
      temporaryPath,
      proposalPath,
      rowKey,
      expectedPublishedEntry,
      canonicalDir: join(sourceDir, rowKey),
      generations: [
        { bytes: JSON.stringify(before, null, 2) },
        ...occupantPaths.map((path) => ({ path })),
      ],
    }),
    'utf-8',
  )
}

/**
 * Leave the state of a v0.37.0 update that quit while it wrote the lock: the
 * folder already holds the new files, the live lock is moved aside, and the
 * journal names the row to finish. `retired-skill` is a second installed skill
 * whose removal serves as the next lock write.
 * @param name - Lock key and folder name of the updated skill.
 * @returns The lock before the update, and the lock the update was writing.
 * @example const { proposed } = await interruptUpdate('alpha')
 */
async function interruptUpdate(
  name: string,
): Promise<{ before: SkillLockFile; proposed: SkillLockFile }> {
  await writeInstalledSkill(sharedHome, { name: 'retired-skill' })
  await writeInstalledSkill(sharedHome, { name })
  const before = await readDiskLock()
  await writeFile(
    join(sourceDir, name, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Updated by v0.37.0\n---\n`,
    'utf-8',
  )
  const { computeCanonicalCopyHash } = await lockFileModule
  const proposed = structuredClone(before)
  proposed.skills[name].canonicalCopyHash = await computeCanonicalCopyHash(
    toAbsolutePath(join(sourceDir, name)),
  )
  await rename(lockPath, displacedPath)
  await writeLockDocument(temporaryPath, proposed)
  await writeLockDocument(proposalPath, proposed)
  await writeJournal(name, proposed.skills[name], before)
  return { before, proposed }
}

describe('reading the lock while an update is unfinished', () => {
  test('reads the independent proposal lock when a crash interrupts publication', async () => {
    // Arrange — the live lock is gone and only the side files hold the rows.
    const { before, proposed } = await interruptUpdate('journal-crash')
    const { readSkillLock } = await lockFileModule

    // Act
    const lock = await readSkillLock()

    // Assert — the updated row is visible, and reading wrote nothing.
    expect(lock).toEqual(proposed)
    expect(lock.skills['journal-crash'].canonicalCopyHash).not.toBe(
      before.skills['journal-crash'].canonicalCopyHash,
    )
    await expect(access(lockPath)).rejects.toThrow()
    await expect(access(journalPath)).resolves.toBeUndefined()
  })

  test('retries a read-only vacancy when recovery finishes during evaluation', async () => {
    // Arrange — the first live read finds no lock. Before the journal is read,
    // recovery writes the live lock and removes the journal. The read must not
    // report that first absence as an empty lock.
    const { proposed } = await interruptUpdate('journal-race-retired')
    fsControl.afterLockReadOnce = async (): Promise<void> => {
      await writeLockDocument(lockPath, proposed)
      await rm(journalPath, { force: true })
    }
    const { readSkillLock } = await lockFileModule

    // Act
    const lock = await readSkillLock()

    // Assert
    expect(Object.keys(lock.skills)).toEqual([
      'retired-skill',
      'journal-race-retired',
    ])
  })

  test('retries a read-only evaluation when the journal gains an occupant', async () => {
    // Arrange — the first journal read ends before recovery records another
    // preserved lock. Returning that first result would leave out `extra`.
    const { before, proposed } = await interruptUpdate('journal-occupant-race')
    const occupantPath = `${lockPath}.occupant-read-race`
    const occupantLock = structuredClone(before)
    occupantLock.skills.extra = { source: 'owner/extra', sourceType: 'github' }
    await writeLockDocument(occupantPath, occupantLock)
    fsControl.afterJournalReadOnce = async (): Promise<void> =>
      writeJournal(
        'journal-occupant-race',
        proposed.skills['journal-occupant-race'],
        before,
        [occupantPath],
      )
    const { readSkillLock } = await lockFileModule

    // Act
    const lock = await readSkillLock()

    // Assert
    expect(Object.keys(lock.skills).sort()).toEqual([
      'extra',
      'journal-occupant-race',
      'retired-skill',
    ])
  })
})

describe('finishing an interrupted update before the next lock write', () => {
  test('rolls an interrupted strict publication forward before the next ordinary lock write', async () => {
    // Arrange — the update's temporary file and the live lock share one inode,
    // so the torn write damages both. Only the proposal still holds the row.
    const { proposed } = await interruptUpdate('journal-rollforward')
    await link(temporaryPath, lockPath)
    await writeFile(lockPath, '{', 'utf-8')
    const { removeSkillFromLock } = await lockFileModule

    // Act
    await removeSkillFromLock(toSkillName('retired-skill'))

    // Assert — the updated row is recorded, the removal is kept, and the
    // journal is gone, so a later write cannot bring `retired-skill` back.
    const finalLock = await readDiskLock()
    expect(Object.keys(finalLock.skills)).toEqual(['journal-rollforward'])
    expect(finalLock.skills['journal-rollforward']).toEqual(
      proposed.skills['journal-rollforward'],
    )
    await expect(access(journalPath)).rejects.toThrow()
    await expect(access(temporaryPath)).rejects.toThrow()
    await expect(access(proposalPath)).rejects.toThrow()
  })

  test('finishes an update that quit before it moved the live lock aside', async () => {
    // Arrange — the journal is written first, so the live lock can still hold
    // the old row while the folder already holds the new files.
    const { proposed } = await interruptUpdate('quit-before-move')
    await rename(displacedPath, lockPath)
    const { removeSkillFromLock } = await lockFileModule

    // Act
    await removeSkillFromLock(toSkillName('retired-skill'))

    // Assert
    const finalLock = await readDiskLock()
    expect(Object.keys(finalLock.skills)).toEqual(['quit-before-move'])
    expect(finalLock.skills['quit-before-move']).toEqual(
      proposed.skills['quit-before-move'],
    )
    await expect(access(journalPath)).rejects.toThrow()
  })

  test('merges displaced rows before retiring an exact live publication row', async () => {
    // Arrange — the live lock already has the updated row, but
    // `displaced-neighbor` is only in the lock that was moved aside.
    const { before, proposed } = await interruptUpdate('exact-row-merge')
    const displacedLock = structuredClone(before)
    displacedLock.skills['displaced-neighbor'] = {
      source: 'external/neighbor',
      sourceType: 'github',
    }
    await writeLockDocument(displacedPath, displacedLock)
    await writeLockDocument(lockPath, proposed)
    const { removeSkillFromLock } = await lockFileModule

    // Act
    await removeSkillFromLock(toSkillName('retired-skill'))

    // Assert
    const finalLock = await readDiskLock()
    expect(finalLock.skills['displaced-neighbor'].source).toBe(
      'external/neighbor',
    )
    expect(finalLock.skills['exact-row-merge']).toEqual(
      proposed.skills['exact-row-merge'],
    )
    expect(finalLock.skills['retired-skill']).toBeUndefined()
    await expect(access(journalPath)).rejects.toThrow()
  })

  test('includes a journaled occupant generation when recovery retries after a failed link', async () => {
    // Arrange — an earlier recovery moved this valid lock aside and recorded its
    // path, then failed to write the result. The retry must merge its rows.
    const { before, proposed } = await interruptUpdate('occupant-retry')
    const occupantPath = `${lockPath}.occupant-recorded-retry`
    const occupantLock = structuredClone(before)
    occupantLock.skills['external-only'] = {
      source: 'external/only',
      sourceType: 'github',
    }
    await writeLockDocument(occupantPath, occupantLock)
    await writeJournal(
      'occupant-retry',
      proposed.skills['occupant-retry'],
      before,
      [occupantPath],
    )
    const { removeSkillFromLock } = await lockFileModule

    // Act
    await removeSkillFromLock(toSkillName('retired-skill'))

    // Assert
    const finalLock = await readDiskLock()
    expect(finalLock.skills['external-only'].source).toBe('external/only')
    expect(finalLock.skills['retired-skill']).toBeUndefined()
    await expect(access(journalPath)).rejects.toThrow()
  })

  test('preserves a displaced edit to an unrelated row over the fast-path proposal value', async () => {
    // Arrange — the proposal was prepared before the user's edit to
    // `beta-skill`, and the live lock is a copy of that proposal. The lock moved
    // aside holds the finished edit, so the live copy must not count as newer.
    await writeInstalledSkill(sharedHome, {
      name: 'beta-skill',
      source: 'owner/beta-old',
    })
    const { before, proposed } = await interruptUpdate('alpha-skill')
    const displacedLock = structuredClone(before)
    displacedLock.skills['beta-skill'].source = 'external/beta-new'
    await writeLockDocument(displacedPath, displacedLock)
    await writeLockDocument(lockPath, proposed)
    const { removeSkillFromLock } = await lockFileModule

    // Act
    await removeSkillFromLock(toSkillName('retired-skill'))

    // Assert
    const finalLock = await readDiskLock()
    expect(finalLock.skills['beta-skill'].source).toBe('external/beta-new')
  })

  test('keeps the agents the user picked in the CLI while an update was unfinished', async () => {
    // Arrange — the CLI stores its last agent choice in the same lock file. The
    // proposal was prepared before that choice, so only the moved lock has it.
    const { before } = await interruptUpdate('alpha-skill')
    const displacedLock = structuredClone(before)
    displacedLock.lastSelectedAgents = ['codex', 'continue']
    await writeLockDocument(displacedPath, displacedLock)
    const { removeSkillFromLock } = await lockFileModule

    // Act
    await removeSkillFromLock(toSkillName('retired-skill'))

    // Assert
    expect((await readDiskLock()).lastSelectedAgents).toEqual([
      'codex',
      'continue',
    ])
  })

  test('preserves a literal __proto__ skill key during publication recovery', async () => {
    // Arrange — JSON can contain an own `__proto__` key. Recovery must build the
    // merged rows without calling the inherited object setter.
    const { before } = await interruptUpdate('proto-alpha')
    const displacedLock = structuredClone(before)
    Object.defineProperty(displacedLock.skills, '__proto__', {
      value: { source: 'external/proto', sourceType: 'github' },
      enumerable: true,
      configurable: true,
      writable: true,
    })
    await writeLockDocument(displacedPath, displacedLock)
    const { reconcileSkillLockForMutation } = await lockFileModule

    // Act
    await reconcileSkillLockForMutation()

    // Assert
    const finalLock = await readDiskLock()
    expect(
      Object.prototype.hasOwnProperty.call(finalLock.skills, '__proto__'),
    ).toBe(true)
    expect(finalLock.skills['__proto__'].source).toBe('external/proto')
  })

  test('keeps a row the skills CLI wrote into the missing lock before recovery ran', async () => {
    // Arrange — after the crash the user ran `npx skills add`. The CLI found no
    // lock, so it wrote a new one that holds only its own row.
    const { proposed } = await interruptUpdate('cli-after-crash')
    await writeLockDocument(lockPath, {
      version: 3,
      skills: { 'cli-skill': { source: 'owner/cli', sourceType: 'github' } },
      dismissed: {},
    })
    const { removeSkillFromLock } = await lockFileModule

    // Act
    await removeSkillFromLock(toSkillName('retired-skill'))

    // Assert
    const finalLock = await readDiskLock()
    expect(finalLock.skills['cli-skill'].source).toBe('owner/cli')
    expect(finalLock.skills['cli-after-crash']).toEqual(
      proposed.skills['cli-after-crash'],
    )
    expect(finalLock.skills['retired-skill']).toBeUndefined()
  })

  test('recovers a pending publication before removal deletes its canonical tree', async () => {
    // Arrange — the journal can only be checked while the folder exists, so
    // removal must finish the lock first and delete the folder second.
    await interruptUpdate('remove-journal-first')
    const { skillManager } = await import('./index')

    // Act
    const outcome = await skillManager.remove([
      toSkillName('remove-journal-first'),
    ])

    // Assert
    expect(outcome).toEqual({
      success: true,
      results: [{ name: 'remove-journal-first', success: true }],
    })
    await expect(
      access(join(sourceDir, 'remove-journal-first')),
    ).rejects.toThrow()
    const finalLock = await readDiskLock()
    expect(Object.keys(finalLock.skills)).toEqual(['retired-skill'])
    await expect(access(journalPath)).rejects.toThrow()
  })

  test('restores the recovered lock when the write after recovery leaves it torn', async () => {
    // Arrange — `displaced-neighbor` reaches the live lock only through
    // recovery. A copy of the lock taken before recovery would not have it.
    const { before, proposed } = await interruptUpdate('checkpoint-alpha')
    const displacedLock = structuredClone(before)
    displacedLock.skills['displaced-neighbor'] = {
      source: 'external/neighbor',
      sourceType: 'github',
    }
    await writeLockDocument(displacedPath, displacedLock)
    const { runLockWrite } = await import('../skillLockService')
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    // Act
    await runLockWrite(async () => {
      await writeFile(lockPath, '{', 'utf-8')
    })

    // Assert
    const finalLock = await readDiskLock()
    expect(finalLock.skills['displaced-neighbor'].source).toBe(
      'external/neighbor',
    )
    expect(finalLock.skills['checkpoint-alpha']).toEqual(
      proposed.skills['checkpoint-alpha'],
    )
    consoleWarn.mockRestore()
  })
})

describe('another writer changing the lock right after recovery publishes it', () => {
  test('puts the updated row back when another writer edits the published lock in place', async () => {
    // Arrange — the edit keeps the same inode, so file identity alone would
    // wrongly prove that the published lock is still there.
    const { proposed } = await interruptUpdate('inplace-edit')
    const editedLock = structuredClone(proposed)
    editedLock.skills['inplace-edit'].source = 'external/repo'
    fsControl.afterLockPublishedOnce = async (): Promise<void> =>
      writeLockDocument(lockPath, editedLock)
    const { reconcileSkillLockForMutation } = await lockFileModule

    // Act
    await reconcileSkillLockForMutation()

    // Assert — the row matches the folder on disk again.
    const finalLock = await readDiskLock()
    expect(finalLock.skills['inplace-edit'].source).toBe('acme/skills')
    await expect(access(journalPath)).rejects.toThrow()
  })

  test('puts the updated row back when another writer replaces the published lock file', async () => {
    // Arrange — an atomic save puts a different file at the lock path.
    const { proposed } = await interruptUpdate('atomic-replace')
    const replacementLock = structuredClone(proposed)
    replacementLock.skills['atomic-replace'].source = 'external/repo'
    fsControl.afterLockPublishedOnce = async (): Promise<void> => {
      await writeLockDocument(`${lockPath}.external-save`, replacementLock)
      await rename(`${lockPath}.external-save`, lockPath)
    }
    const { reconcileSkillLockForMutation } = await lockFileModule

    // Act
    await reconcileSkillLockForMutation()

    // Assert
    const finalLock = await readDiskLock()
    expect(finalLock.skills['atomic-replace'].source).toBe('acme/skills')
    await expect(access(journalPath)).rejects.toThrow()
  })

  test('keeps a row another writer adds next to the updated row', async () => {
    // Arrange — the other writer kept the updated row and added its own.
    const { proposed } = await interruptUpdate('cooperative-save')
    const extendedLock = structuredClone(proposed)
    extendedLock.skills['external-neighbor'] = {
      source: 'external/repo',
      sourceType: 'github',
    }
    fsControl.afterLockPublishedOnce = async (): Promise<void> =>
      writeLockDocument(lockPath, extendedLock)
    const { reconcileSkillLockForMutation } = await lockFileModule

    // Act
    await reconcileSkillLockForMutation()

    // Assert
    const finalLock = await readDiskLock()
    expect(finalLock.skills['external-neighbor'].source).toBe('external/repo')
    expect(finalLock.skills['cooperative-save']).toEqual(
      proposed.skills['cooperative-save'],
    )
  })

  test('repairs the lock when a killed writer tears it right after recovery publishes it', async () => {
    // Arrange
    const { proposed } = await interruptUpdate('torn-after-publish')
    fsControl.afterLockPublishedOnce = async (): Promise<void> =>
      writeFile(lockPath, '{', 'utf-8')
    const { reconcileSkillLockForMutation } = await lockFileModule

    // Act
    await reconcileSkillLockForMutation()

    // Assert
    expect(await readDiskLock()).toEqual(proposed)
    await expect(access(journalPath)).rejects.toThrow()
  })
})

describe('refusing to finish an update that cannot be verified', () => {
  test('keeps the journal unresolved when merged rows collide on one canonical directory', async () => {
    // Arrange — the empty key and `unnamed-skill` both use the folder
    // `unnamed-skill`. Writing both would leave one folder with two owners.
    const { proposed } = await interruptUpdate('collision-alpha')
    proposed.skills['unnamed-skill'] = {
      source: 'external/unnamed',
      sourceType: 'github',
    }
    await writeLockDocument(temporaryPath, proposed)
    await writeLockDocument(proposalPath, proposed)
    const displacedLock = structuredClone(proposed)
    displacedLock.skills[''] = {
      source: 'external/empty-key',
      sourceType: 'github',
    }
    await writeLockDocument(displacedPath, displacedLock)
    const { removeSkillFromLock } = await lockFileModule

    // Act / Assert
    await expect(
      removeSkillFromLock(toSkillName('retired-skill')),
    ).rejects.toThrow('resolve to unnamed-skill')
    await expect(access(journalPath)).resolves.toBeUndefined()
  })

  test('keeps a publication journal unresolved when its canonical tree hash mismatches', async () => {
    // Arrange — the user edited the skill after the crash. The live lock already
    // has the updated row, but that row no longer describes the folder.
    const { proposed } = await interruptUpdate('journal-tree-mismatch')
    await writeLockDocument(lockPath, proposed)
    await writeFile(
      join(sourceDir, 'journal-tree-mismatch', 'SKILL.md'),
      '---\nname: journal-tree-mismatch\ndescription: Edited by hand\n---\n',
      'utf-8',
    )
    const { readSkillLock, removeSkillFromLock } = await lockFileModule

    // Act / Assert — reads and writes both refuse, and the journal stays.
    await expect(readSkillLock()).rejects.toThrow('canonical tree mismatch')
    await expect(
      removeSkillFromLock(toSkillName('retired-skill')),
    ).rejects.toThrow('canonical tree mismatch')
    await expect(access(journalPath)).resolves.toBeUndefined()
  })

  test.each([
    {
      change: 'a changed file mode',
      makeChange: async (skillDir: string): Promise<void> =>
        chmod(join(skillDir, 'scripts', 'run.sh'), 0o700),
    },
    {
      change: 'a file added inside node_modules',
      makeChange: async (skillDir: string): Promise<void> => {
        await mkdir(join(skillDir, 'node_modules'))
        await writeFile(
          join(skillDir, 'node_modules', 'notes.md'),
          'my notes\n',
          'utf-8',
        )
      },
    },
    {
      change: 'an added link',
      makeChange: async (skillDir: string): Promise<void> =>
        symlink('SKILL.md', join(skillDir, 'README.md')),
    },
    {
      change: 'an added empty folder',
      makeChange: async (skillDir: string): Promise<void> =>
        mkdir(join(skillDir, 'references')),
    },
  ])(
    'refuses to record the update as finished when the skill folder has $change',
    async ({ makeChange }) => {
      // Arrange
      await interruptUpdate('changed-folder')
      await makeChange(join(sourceDir, 'changed-folder'))
      const { reconcileSkillLockForMutation } = await lockFileModule

      // Act / Assert
      await expect(reconcileSkillLockForMutation()).rejects.toThrow(
        'canonical tree mismatch',
      )
      await expect(access(journalPath)).resolves.toBeUndefined()
    },
  )

  // Only macOS has resource forks. v0.37.0 counted their bytes too.
  test.runIf(process.platform === 'darwin')(
    'refuses to record the update as finished when a file gained a macOS resource fork',
    async () => {
      // Arrange
      await interruptUpdate('forked-file')
      await writeFile(
        join(sourceDir, 'forked-file', 'SKILL.md', '..namedfork', 'rsrc'),
        'resource fork notes',
        'utf-8',
      )
      const { reconcileSkillLockForMutation } = await lockFileModule

      // Act / Assert
      await expect(reconcileSkillLockForMutation()).rejects.toThrow(
        'canonical tree mismatch',
      )
      await expect(access(journalPath)).resolves.toBeUndefined()
    },
  )

  test('fails closed instead of writing an empty lock when a publication journal is unresolved', async () => {
    // Arrange — the journal exists, but both files it needs are gone. That does
    // not prove that no skill is installed.
    await interruptUpdate('missing-journal-bytes')
    await rm(displacedPath)
    await rm(proposalPath)
    const { readSkillLock, removeSkillFromLock } = await lockFileModule

    // Act / Assert
    await expect(readSkillLock()).rejects.toThrow(
      'Skill lock publication journal has no recoverable proposal',
    )
    await expect(
      removeSkillFromLock(toSkillName('retired-skill')),
    ).rejects.toThrow(
      'Skill lock publication journal has no recoverable proposal',
    )
    await expect(access(lockPath)).rejects.toThrow()
  })
})

describe('the folder digest v0.37.0 recorded', () => {
  test('gives the same digest as v0.37.0, so its unfinished updates can still be finished', async () => {
    // Arrange — modes are set explicitly because the digest includes them.
    const skillDir = join(sourceDir, 'pinned-skill')
    await mkdir(join(skillDir, 'scripts'), { recursive: true })
    await mkdir(join(skillDir, 'empty'))
    await writeFile(
      join(skillDir, 'SKILL.md'),
      '---\nname: pinned-skill\ndescription: Pinned\n---\n',
      'utf-8',
    )
    await writeFile(
      join(skillDir, 'scripts', 'run.sh'),
      'echo hello\n',
      'utf-8',
    )
    await symlink('SKILL.md', join(skillDir, 'README.md'))
    await chmod(join(skillDir, 'SKILL.md'), 0o644)
    await chmod(join(skillDir, 'scripts', 'run.sh'), 0o755)
    await chmod(join(skillDir, 'scripts'), 0o755)
    await chmod(join(skillDir, 'empty'), 0o755)
    await chmod(skillDir, 0o755)
    const { computeCanonicalCopyHash } = await lockFileModule

    // Act
    const digest = await computeCanonicalCopyHash(toAbsolutePath(skillDir))

    // Assert — computed with the v0.37.0 source for exactly this folder.
    expect(digest).toBe(
      'a1454f16d943b5b19fdc9226f798a7c02cc3859ef1eaa144989ebe25cd80d89c',
    )
  })
})

/**
 * `npx skills` writes the lock in place, so killing it leaves half a file. The
 * app repairs the lock from `.recovering` and keeps that copy while the half
 * file could still be completed. A copy cannot say that a row was deleted later.
 */
describe('removing skills while the repair of a half-written lock is open', () => {
  /** Install three skills, then leave the lock half written with its recovery copy. */
  async function tearLock(): Promise<void> {
    for (const name of ['alpha', 'beta', 'gamma']) {
      await writeInstalledSkill(sharedHome, { name })
    }
    await writeFile(`${lockPath}.recovering`, await readFile(lockPath))
    await writeFile(lockPath, '{ "version": 3, "skills": { "alp', 'utf-8')
  }

  test('a removed row does not come back with the next removal', async () => {
    // Arrange
    await tearLock()
    const { skillManager } = await import('./index')

    // Act
    await skillManager.remove([toSkillName('beta')])
    await skillManager.remove([toSkillName('gamma')])

    // Assert
    const lock = await readDiskLock()
    expect(Object.keys(lock.skills)).toEqual(['alpha'])
  })

  test('a removal that stops right before its write leaves every row, and the next one works', async () => {
    // Arrange — the app quits between ending the repair and replacing the lock
    await tearLock()
    const { removeSkillFromLock } = await lockFileModule
    fsControl.insteadOfLockRenameOnce = async (): Promise<void> => {
      throw new Error('app quit')
    }

    // Act
    await expect(removeSkillFromLock(toSkillName('beta'))).rejects.toThrow(
      'app quit',
    )
    const lockAfterStop = await readDiskLock()
    await removeSkillFromLock(toSkillName('gamma'))
    const lockAfterNext = await readDiskLock()
    await removeSkillFromLock(toSkillName('beta'))

    // Assert
    expect(Object.keys(lockAfterStop.skills)).toEqual([
      'alpha',
      'beta',
      'gamma',
    ])
    expect(Object.keys(lockAfterNext.skills)).toEqual(['alpha', 'beta'])
    const finalLock = await readDiskLock()
    expect(Object.keys(finalLock.skills)).toEqual(['alpha'])
    await expect(access(`${lockPath}.recovering`)).rejects.toThrow()
  })

  test('a lock torn right before the app quits can still be repaired without the removed row', async () => {
    // Arrange — `npx skills` empties the lock while the app is about to replace it
    await tearLock()
    const { readSkillLock, removeSkillFromLock } = await lockFileModule
    fsControl.insteadOfLockRenameOnce = async (): Promise<void> => {
      await writeFile(lockPath, '', 'utf-8')
      throw new Error('power loss')
    }

    // Act
    await expect(removeSkillFromLock(toSkillName('beta'))).rejects.toThrow(
      'power loss',
    )
    const lock = await readSkillLock()

    // Assert
    expect(Object.keys(lock.skills)).toEqual(['alpha', 'gamma'])
  })

  test('a row the skills CLI records while the open repair is updated survives the removal', async () => {
    // Arrange — the CLI saves after the app gave the repair its new lock
    await tearLock()
    const { removeSkillFromLock } = await lockFileModule
    fsControl.afterRecoveryCopyReplacedOnce = async (): Promise<void> => {
      const current = await readDiskLock()
      current.skills['just-installed'] = structuredClone(current.skills.alpha)
      await writeLockDocument(lockPath, current)
    }

    // Act
    await removeSkillFromLock(toSkillName('beta'))

    // Assert
    const lock = await readDiskLock()
    expect(Object.keys(lock.skills).sort()).toEqual([
      'alpha',
      'gamma',
      'just-installed',
    ])
  })

  test('a row the skills CLI records during a removal survives it', async () => {
    // Arrange — the CLI saves a new skill while the app writes its own copy
    await writeInstalledSkill(sharedHome, { name: 'alpha' })
    await writeInstalledSkill(sharedHome, { name: 'beta' })
    const { removeSkillFromLock } = await lockFileModule
    fsControl.afterNextLockWrittenOnce = async (): Promise<void> => {
      const current = await readDiskLock()
      current.skills['just-installed'] = structuredClone(current.skills.alpha)
      await writeLockDocument(lockPath, current)
    }

    // Act
    const outcome = await removeSkillFromLock(toSkillName('beta'))

    // Assert
    expect(outcome.removed).toBe(true)
    const lock = await readDiskLock()
    expect(Object.keys(lock.skills).sort()).toEqual(['alpha', 'just-installed'])
  })
})

test('a skill installed again during its removal keeps its new record', async () => {
  // Arrange
  await writeInstalledSkill(sharedHome, { name: 'beta' })
  const { removeSkillFromLock } = await lockFileModule
  fsControl.afterNextLockWrittenOnce = async (): Promise<void> => {
    const current = await readDiskLock()
    current.skills.beta.source = 'other/repository'
    await writeLockDocument(lockPath, current)
  }

  // Act
  const outcome = await removeSkillFromLock(toSkillName('beta'))

  // Assert
  expect(outcome).toEqual({ removed: false, isRecordedAgain: true })
  expect((await readDiskLock()).skills.beta.source).toBe('other/repository')
})

test('a skill installed again after the removal was decided keeps its new record', async () => {
  // Arrange — the folder was deleted from the record the app had read before
  await writeInstalledSkill(sharedHome, { name: 'beta' })
  const { removeSkillFromLock } = await lockFileModule
  const { beta } = (await readDiskLock()).skills
  const current = await readDiskLock()
  current.skills.beta.source = 'other/repository'
  await writeLockDocument(lockPath, current)

  // Act
  const outcome = await removeSkillFromLock(toSkillName('beta'), beta)

  // Assert
  expect(outcome).toEqual({ removed: false, isRecordedAgain: true })
  expect((await readDiskLock()).skills.beta.source).toBe('other/repository')
})

/** Only v0.37.0 leaves a journal, and its skill folder can be gone by now. */
describe('finishing an update whose skill folder was deleted', () => {
  test('keeps the row as a stale record and unblocks the lock', async () => {
    // Arrange
    await interruptUpdate('deleted-later')
    await rm(join(sourceDir, 'deleted-later'), { recursive: true })
    const { readSkillLock, removeSkillFromLock } = await lockFileModule

    // Act
    const lockWhileRead = await readSkillLock()
    await removeSkillFromLock(toSkillName('retired-skill'))

    // Assert
    expect(Object.keys(lockWhileRead.skills).sort()).toEqual([
      'deleted-later',
      'retired-skill',
    ])
    const finalLock = await readDiskLock()
    expect(Object.keys(finalLock.skills)).toEqual(['deleted-later'])
    await expect(access(journalPath)).rejects.toThrow()
  })

  test('keeps a newer row that the skills CLI recorded after the update stopped', async () => {
    // Arrange — the journal is older than the row in the live lock
    const { before } = await interruptUpdate('deleted-later')
    const newer = structuredClone(before)
    newer.skills['deleted-later'].skillFolderHash = 'newer-hash'
    await writeLockDocument(lockPath, newer)
    await rm(join(sourceDir, 'deleted-later'), { recursive: true })
    const { removeSkillFromLock } = await lockFileModule

    // Act
    await removeSkillFromLock(toSkillName('retired-skill'))

    // Assert
    const finalLock = await readDiskLock()
    expect(finalLock.skills['deleted-later'].skillFolderHash).toBe('newer-hash')
    await expect(access(journalPath)).rejects.toThrow()
  })

  test.each([
    { problem: 'missing, as on a volume that is not mounted', content: null },
    { problem: 'a file by mistake', content: 'not a folder' },
  ])('waits when the whole skills folder is $problem', async ({ content }) => {
    // Arrange
    await interruptUpdate('deleted-later')
    await rm(sourceDir, { recursive: true })
    if (content !== null) await writeFile(sourceDir, content, 'utf-8')
    const { removeSkillFromLock } = await lockFileModule

    // Act / Assert
    await expect(
      removeSkillFromLock(toSkillName('retired-skill')),
    ).rejects.toThrow(`${sourceDir} is missing`)
    await expect(access(journalPath)).resolves.toBeUndefined()
  })
})

test('leaves a lock of a newer skills CLI as it is, however often the app tries', async () => {
  // Arrange — an earlier recovery already moved one lock aside
  const { before, proposed } = await interruptUpdate('deleted-later')
  await writeJournal(
    'deleted-later',
    proposed.skills['deleted-later'],
    before,
    [`${lockPath}.occupant-earlier`],
  )
  await rm(join(sourceDir, 'deleted-later'), { recursive: true })
  const newer = JSON.stringify({ ...before, version: 4, registries: ['acme'] })
  await writeFile(lockPath, newer, 'utf-8')
  const journal = await readFile(journalPath, 'utf-8')
  const { removeSkillFromLock } = await lockFileModule

  // Act
  const attempts = [
    await removeSkillFromLock(toSkillName('retired-skill')).catch(String),
    await removeSkillFromLock(toSkillName('retired-skill')).catch(String),
  ]

  // Assert — nothing was rewritten, and the journal did not grow
  expect(attempts).toEqual([
    'Error: Skill lock was written by a newer skills CLI',
    'Error: Skill lock was written by a newer skills CLI',
  ])
  expect(await readFile(lockPath, 'utf-8')).toBe(newer)
  expect(await readFile(journalPath, 'utf-8')).toBe(journal)
})

test('a read that loses the side file of a finished update starts again', async () => {
  // Arrange — another window finishes the update while this one hashes the folder
  const { proposed } = await interruptUpdate('finished-elsewhere')
  const { readSkillLock } = await lockFileModule
  fsControl.afterJournalReadOnce = async (): Promise<void> => {
    fsControl.afterJournalReadOnce = async (): Promise<void> => {
      await rm(proposalPath)
      await rm(journalPath)
      proposed.skills['added-later'] = structuredClone(
        proposed.skills['retired-skill'],
      )
      await writeLockDocument(lockPath, proposed)
    }
  }

  // Act
  const lock = await readSkillLock()

  // Assert
  expect(Object.keys(lock.skills).sort()).toEqual([
    'added-later',
    'finished-elsewhere',
    'retired-skill',
  ])
})
