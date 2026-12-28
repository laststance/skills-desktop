import { chmodSync, mkdtempSync, realpathSync } from 'node:fs'
import type { PathLike } from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import {
  access,
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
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

import type { SkillLockEntry } from './lockFile'

/**
 * Failure-injection tests for the install verification step. The filesystem
 * stays real everywhere; the only seam is a mutable arming flag inside the
 * `node:fs/promises` mock that turns ONE operation hostile for a narrowly
 * matched path. That is the only way to reach the post-write verification
 * failure paths — a successful copy followed by a broken stat cannot happen
 * on a healthy filesystem on its own.
 */

// Stamped synchronously at module load, before `main/constants` evaluates.
const sharedHome = realpathSync(
  mkdtempSync(join(tmpdir(), 'skill-manager-install-test-')),
)
const sourceDir = join(sharedHome, '.agents', 'skills')
const claudeSkillsDir = join(sharedHome, '.claude', 'skills')
const lockPath = join(sharedHome, '.agents', '.skill-lock.json')

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: () => sharedHome }
})

// `main/constants` imports from the bare `'os'` specifier — both need mocking.
vi.mock('os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('os')
  return { ...actual, homedir: () => sharedHome }
})

/**
 * Mutable arming state for the fs mock below. Every flag defaults off, so an
 * unarmed test exercises the completely real filesystem.
 */
const fsControl = vi.hoisted(() => ({
  /** stat() rejects with EACCES for paths containing this substring. */
  failStatFor: null as string | null,
  /** lstat() rejects with EACCES for paths containing this substring. */
  failLstatFor: null as string | null,
  /** realpath() always rejects with EACCES. */
  failRealpath: false,
  /** symlink() always rejects with EACCES. */
  failSymlink: false,
  /** Run once right before the next symlink() call, as another process would. */
  beforeSymlinkOnce: null as null | (() => Promise<void>),
  /** Run once right before the next reviewed link is renamed aside. */
  beforeLinkCleanupOnce: null as null | (() => Promise<void>),
  /** Reject the next unlink of a link that was renamed aside with EIO. */
  failLinkCleanupUnlink: false,
  /**
   * After this many matching realpath calls, replace the symlink with a
   * dangling one before resolving it. Null disables the race injection.
   */
  breakLinkAfterRealpathUses: null as {
    linkPath: string
    remainingUses: number
    danglingTarget: string
  } | null,
  /** Replace lock bytes just before the next preserving lock publication. */
  replaceLockBeforeRename: null as { bytes: string } | null,
  /** Atomically replace the lock after the updater vacates the live pathname. */
  atomicReplaceLockAfterVacate: null as { bytes: string } | null,
  /** Atomically replace the lock immediately after publication but before acceptance. */
  atomicReplaceLockAfterPublication: null as { bytes: string } | null,
  /** Write valid divergent bytes in place immediately after publication. */
  writeLockAfterPublication: null as { bytes: string } | null,
  /** Add an unrelated row in place immediately after publication. */
  mergeLockRowAfterPublication: null as {
    key: string
    entry: Record<string, unknown>
  } | null,
  /** Tear lock bytes immediately after the next preserving lock publication. */
  tearLockAfterRename: false,
  /** Run once after the live lock is read, even when that read reports absence. */
  afterLockReadOnce: null as null | (() => Promise<void>),
  /** Run once after the publication journal pathname is read. */
  afterPublicationJournalReadOnce: null as null | (() => Promise<void>),
  /** Reject the next live-lock vacating rename with EIO. */
  failLockVacatingRename: false,
  /** Reject the next publication journal removal with EIO. */
  failJournalRemoval: false,
}))

function armedError(): Error {
  return Object.assign(new Error('armed EACCES for test'), { code: 'EACCES' })
}

function armedFor(path: PathLike, substring: string | null): boolean {
  return substring !== null && String(path).includes(substring)
}

vi.mock('node:fs/promises', async () => {
  const actual =
    await vi.importActual<typeof NodeFsPromises>('node:fs/promises')
  return {
    ...actual,
    rm: async (path: PathLike, options?: never): Promise<void> => {
      if (
        String(path) === `${lockPath}.publication-journal` &&
        fsControl.failJournalRemoval
      ) {
        fsControl.failJournalRemoval = false
        throw Object.assign(new Error('armed EIO for test'), { code: 'EIO' })
      }
      return actual.rm(path, options)
    },
    unlink: async (path: PathLike): Promise<void> => {
      if (
        fsControl.failLinkCleanupUnlink &&
        String(path).includes('.cleanup-')
      ) {
        fsControl.failLinkCleanupUnlink = false
        throw Object.assign(new Error('armed EIO for test'), { code: 'EIO' })
      }
      return actual.unlink(path)
    },
    readFile: async (path: PathLike, options?: never) => {
      try {
        return await actual.readFile(path, options)
      } finally {
        if (String(path) === lockPath && fsControl.afterLockReadOnce) {
          const callback = fsControl.afterLockReadOnce
          fsControl.afterLockReadOnce = null
          await callback()
        }
        if (
          String(path) === `${lockPath}.publication-journal` &&
          fsControl.afterPublicationJournalReadOnce
        ) {
          const callback = fsControl.afterPublicationJournalReadOnce
          fsControl.afterPublicationJournalReadOnce = null
          await callback()
        }
      }
    },
    stat: async (path: PathLike) => {
      if (armedFor(path, fsControl.failStatFor)) throw armedError()
      return actual.stat(path)
    },
    lstat: async (path: PathLike) => {
      if (armedFor(path, fsControl.failLstatFor)) throw armedError()
      return actual.lstat(path)
    },
    realpath: async (path: PathLike) => {
      if (fsControl.failRealpath) throw armedError()
      const injection = fsControl.breakLinkAfterRealpathUses
      if (injection && String(path) === injection.linkPath) {
        if (injection.remainingUses > 0) {
          injection.remainingUses -= 1
        } else {
          fsControl.breakLinkAfterRealpathUses = null
          await actual.rm(injection.linkPath, { force: true })
          await actual.symlink(injection.danglingTarget, injection.linkPath)
        }
      }
      return actual.realpath(path)
    },
    rename: async (oldPath: PathLike, newPath: PathLike): Promise<void> => {
      if (String(newPath).includes('.cleanup-')) {
        const callback = fsControl.beforeLinkCleanupOnce
        fsControl.beforeLinkCleanupOnce = null
        await callback?.()
      }
      const isLockVacatingRename =
        String(oldPath) === lockPath &&
        String(newPath).includes('.skill-lock.json.displaced-')
      if (isLockVacatingRename && fsControl.replaceLockBeforeRename) {
        const injection = fsControl.replaceLockBeforeRename
        fsControl.replaceLockBeforeRename = null
        await actual.writeFile(lockPath, injection.bytes, 'utf-8')
      }
      if (isLockVacatingRename && fsControl.failLockVacatingRename) {
        fsControl.failLockVacatingRename = false
        throw Object.assign(new Error('armed EIO for test'), { code: 'EIO' })
      }
      await actual.rename(oldPath, newPath)
      if (isLockVacatingRename && fsControl.atomicReplaceLockAfterVacate) {
        const injection = fsControl.atomicReplaceLockAfterVacate
        fsControl.atomicReplaceLockAfterVacate = null
        fsControl.atomicReplaceLockAfterPublication = null
        const externalTemp = `${lockPath}.external-atomic-test`
        await actual.writeFile(externalTemp, injection.bytes, 'utf-8')
        await actual.rename(externalTemp, lockPath)
      }
    },
    link: async (oldPath: PathLike, newPath: PathLike): Promise<void> => {
      await actual.link(oldPath, newPath)
      // Any hardlink into the live lock path is a vacancy-claiming publication:
      // the strict journal fast path no longer exposes rows before tree verification,
      // so the claim happens inside reconciliation through an independent copy.
      const isLockPublication = String(newPath) === lockPath
      if (isLockPublication && fsControl.atomicReplaceLockAfterPublication) {
        const injection = fsControl.atomicReplaceLockAfterPublication
        fsControl.atomicReplaceLockAfterPublication = null
        const externalTemp = `${lockPath}.external-postpublish-test`
        await actual.writeFile(externalTemp, injection.bytes, 'utf-8')
        await actual.rename(externalTemp, lockPath)
      }
      if (isLockPublication && fsControl.writeLockAfterPublication) {
        const injection = fsControl.writeLockAfterPublication
        fsControl.writeLockAfterPublication = null
        await actual.writeFile(lockPath, injection.bytes, 'utf-8')
      }
      if (isLockPublication && fsControl.mergeLockRowAfterPublication) {
        const injection = fsControl.mergeLockRowAfterPublication
        fsControl.mergeLockRowAfterPublication = null
        const current = await actual.readFile(lockPath, 'utf-8')
        const parsed = JSON.parse(current) as {
          skills: Record<string, unknown>
        }
        parsed.skills[injection.key] = injection.entry
        await actual.writeFile(lockPath, JSON.stringify(parsed), 'utf-8')
      }
      if (isLockPublication && fsControl.tearLockAfterRename) {
        fsControl.tearLockAfterRename = false
        await actual.writeFile(lockPath, '{', 'utf-8')
      }
    },
    symlink: async (target: PathLike, path: PathLike): Promise<void> => {
      if (fsControl.failSymlink) throw armedError()
      const callback = fsControl.beforeSymlinkOnce
      fsControl.beforeSymlinkOnce = null
      await callback?.()
      return actual.symlink(target, path)
    },
  }
})

const managerModule = import('./index')

beforeEach(async () => {
  await rm(join(sharedHome, '.agents'), { recursive: true, force: true })
  await rm(join(sharedHome, '.claude'), { recursive: true, force: true })
  await rm(join(sharedHome, '.cursor'), { recursive: true, force: true })
  await rm(join(sharedHome, 'local-source'), { recursive: true, force: true })
  await mkdir(sourceDir, { recursive: true })
  delete process.env.XDG_STATE_HOME
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(sharedHome, '.claude'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  fsControl.failStatFor = null
  fsControl.failLstatFor = null
  fsControl.failRealpath = false
  fsControl.failSymlink = false
  fsControl.beforeSymlinkOnce = null
  fsControl.beforeLinkCleanupOnce = null
  fsControl.failLinkCleanupUnlink = false
  fsControl.breakLinkAfterRealpathUses = null
  fsControl.replaceLockBeforeRename = null
  fsControl.atomicReplaceLockAfterVacate = null
  fsControl.atomicReplaceLockAfterPublication = null
  fsControl.writeLockAfterPublication = null
  fsControl.mergeLockRowAfterPublication = null
  fsControl.tearLockAfterRename = false
  fsControl.afterLockReadOnce = null
  fsControl.afterPublicationJournalReadOnce = null
  fsControl.failLockVacatingRename = false
  fsControl.failJournalRemoval = false
})

afterAll(async () => {
  await rm(sharedHome, { recursive: true, force: true })
})

/** Write a one-skill local collection the install can copy from. */
async function stageLocalSkill(name: string): Promise<string> {
  const skillDir = join(sharedHome, 'local-source', 'skills', name)
  await mkdir(skillDir, { recursive: true })
  await writeFile(
    join(skillDir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Verification fixture\n---\n`,
    'utf-8',
  )
  return join(sharedHome, 'local-source')
}

describe('install verification', () => {
  test('fails the skill when the canonical directory cannot be verified after copying', async () => {
    // Arrange — stat() turns hostile for exactly the canonical directory, so
    // the copy succeeds but the post-write verification cannot confirm it.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('verify-stat')
    fsControl.failStatFor = join('.agents', 'skills', 'verify-stat')

    // Act
    const outcome = await skillManager.install({ source, agents: [] })

    // Assert — verification failure surfaces as a per-skill failure, and the
    // message names the skill rather than crashing the operation.
    expect(outcome.success).toBe(false)
    expect(outcome.results).toHaveLength(1)
    expect(outcome.results[0].success).toBe(false)
    expect(outcome.results[0].userMessage).toContain(
      '"verify-stat" could not be installed: Install verification failed',
    )
    expect(outcome.userMessage).toBe(outcome.results[0].userMessage)
  })

  test('fails the skill when an agent link cannot be verified after linking', async () => {
    // Arrange — lstat() turns hostile for the agent link path. The same
    // failure first hits createRelativeSymlink, which gives up on the link and
    // leaves the copy fallback to fill the slot; the verification afterwards is
    // what actually fails the install.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('verify-link')
    fsControl.failLstatFor = join('.claude', 'skills', 'verify-link')

    // Act
    const outcome = await skillManager.install({
      source,
      agents: ['claude-code'],
    })

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.results[0].success).toBe(false)
    expect(outcome.results[0].userMessage).toContain(
      '"verify-link" could not be installed: Install verification failed',
    )
  })
})

describe('update verification', () => {
  test('fails and rolls back when a correct agent link becomes dangling before final verification', async () => {
    // Arrange — install v1 normally, then move the local source to v2. The
    // update-mode reinstall sees a correct link during placement; the fs seam
    // swaps it for a dangling link exactly before verification reclassifies it.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('verify-update-link')
    await skillManager.install({ source, agents: ['claude-code'] })
    const skillFile = join(
      sharedHome,
      'local-source',
      'skills',
      'verify-update-link',
      'SKILL.md',
    )
    await writeFile(
      skillFile,
      '---\nname: verify-update-link\ndescription: Verification fixture v2\n---\n',
      'utf-8',
    )
    const { discoverSkills } = await import('./discover')
    const { installOneSkill } = await import('./install')
    const discovered = (await discoverSkills(source))[0]
    expect(discovered?.name).toBe('verify-update-link')
    const linkPath = join(claudeSkillsDir, 'verify-update-link')
    const danglingTarget = join(sharedHome, 'missing-target')

    // Act — one matching realpath use is placement's classification; the next
    // is final verification, where the external mutation lands.
    const result = await installOneSkill(
      discovered,
      { type: 'local', localPath: source, url: source },
      undefined,
      [{ installDir: '.claude', skillsDir: claudeSkillsDir }],
      (progress) => {
        if (progress.phase !== 'linking') return
        fsControl.breakLinkAfterRealpathUses = {
          linkPath,
          remainingUses: 1,
          danglingTarget,
        }
      },
      undefined,
      { preserveRealAgentEntries: true },
    )

    // Assert — strict update verification rejects the dangling link, restores
    // canonical v1, and leaves the foreign dangling link in place.
    expect(result.success).toBe(false)
    expect(result.userMessage).toContain('Install verification failed')
    expect(
      await readFile(
        join(sourceDir, 'verify-update-link', 'SKILL.md'),
        'utf-8',
      ),
    ).toContain('Verification fixture\n')
    expect(await readlink(linkPath)).toBe(danglingTarget)
  })
})

describe('update lock publication races', () => {
  test('reads the independent proposal lock when a crash interrupts publication', async () => {
    // Arrange — install a row, then reproduce the crash shape exactly: live
    // lock vacated, displaced bytes present, and the publication journal durable.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('journal-crash')
    await skillManager.install({ source, agents: [] })
    const beforeBytes = await readFile(lockPath, 'utf-8')
    const displacedPath = `${lockPath}.displaced-test-crash`
    const temporaryPath = `${lockPath}.tmp-test-crash`
    const proposalPath = `${lockPath}.proposal-test-crash`
    const beforeLock = JSON.parse(beforeBytes) as {
      skills: Record<string, SkillLockEntry>
    }
    await rename(lockPath, displacedPath)
    await writeFile(temporaryPath, beforeBytes, 'utf-8')
    await writeFile(proposalPath, beforeBytes, 'utf-8')
    await writeFile(
      `${lockPath}.publication-journal`,
      JSON.stringify({
        version: 3,
        displacedPath,
        temporaryPath,
        proposalPath,
        rowKey: 'journal-crash',
        expectedPublishedEntry: beforeLock.skills['journal-crash'],
        canonicalDir: join(sourceDir, 'journal-crash'),
      }),
      'utf-8',
    )
    const { readSkillLock } = await import('./lockFile')

    // Act
    const lock = await readSkillLock()

    // Assert — the read-only fallback exposes the pre-crash lock even though
    // the live pathname is absent.
    expect(Object.keys(lock.skills)).toContain('journal-crash')
    expect(JSON.stringify(lock)).toBe(JSON.stringify(JSON.parse(beforeBytes)))
  })

  test('retries a read-only vacancy when recovery finishes during evaluation', async () => {
    // Arrange — the first live read observes the publication vacancy. Before
    // the journal probe completes, recovery installs live bytes and retires
    // the journal. The read must not treat that first vacancy as an empty lock.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('journal-race-retired')
    await skillManager.install({ source, agents: [] })
    const liveBytes = await readFile(lockPath, 'utf-8')
    const beforeLock = JSON.parse(liveBytes) as {
      skills: Record<string, SkillLockEntry>
    }
    const displacedPath = `${lockPath}.displaced-race-retired`
    const temporaryPath = `${lockPath}.tmp-race-retired`
    const proposalPath = `${lockPath}.proposal-race-retired`
    const journalPath = `${lockPath}.publication-journal`
    await rename(lockPath, displacedPath)
    await writeFile(temporaryPath, liveBytes, 'utf-8')
    await writeFile(proposalPath, liveBytes, 'utf-8')
    await writeFile(
      journalPath,
      JSON.stringify({
        version: 3,
        displacedPath,
        temporaryPath,
        proposalPath,
        rowKey: 'journal-race-retired',
        expectedPublishedEntry: beforeLock.skills['journal-race-retired'],
        canonicalDir: join(sourceDir, 'journal-race-retired'),
      }),
      'utf-8',
    )
    fsControl.afterLockReadOnce = async (): Promise<void> => {
      await writeFile(lockPath, liveBytes, 'utf-8')
      await rm(journalPath, { force: true })
    }
    const { readSkillLock } = await import('./lockFile')

    // Act
    const lock = await readSkillLock()

    // Assert
    expect(Object.keys(lock.skills)).toEqual(['journal-race-retired'])
  })

  test('retries a read-only evaluation when the journal gains an occupant', async () => {
    // Arrange — the first journal read parses before recovery records another
    // occupant. Returning that first merge would omit `extra`; retry must
    // evaluate the changed transaction instead.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('journal-occupant-race')
    await skillManager.install({ source, agents: [] })
    const beforeBytes = await readFile(lockPath, 'utf-8')
    const beforeLock = JSON.parse(beforeBytes) as {
      version: number
      skills: Record<string, SkillLockEntry>
    }
    const canonicalDir = join(sourceDir, 'journal-occupant-race')
    const { computeCanonicalCopyHash } = await import('./lockFile')
    const proposedLock = structuredClone(beforeLock)
    proposedLock.skills['journal-occupant-race'].canonicalCopyHash =
      await computeCanonicalCopyHash(canonicalDir)
    const proposedBytes = JSON.stringify(proposedLock, null, 2)
    const occupantLock = structuredClone(beforeLock)
    occupantLock.skills.extra = {
      source: 'owner/extra',
      sourceType: 'github',
    }
    const occupantPath = `${lockPath}.occupant-read-race`
    const displacedPath = `${lockPath}.displaced-read-race`
    const temporaryPath = `${lockPath}.tmp-read-race`
    const proposalPath = `${lockPath}.proposal-read-race`
    const journalPath = `${lockPath}.publication-journal`
    const journal = {
      version: 3,
      displacedPath,
      temporaryPath,
      proposalPath,
      rowKey: 'journal-occupant-race',
      expectedPublishedEntry: proposedLock.skills['journal-occupant-race'],
      canonicalDir,
    }
    await rename(lockPath, displacedPath)
    await writeFile(temporaryPath, proposedBytes, 'utf-8')
    await writeFile(proposalPath, proposedBytes, 'utf-8')
    await writeFile(
      occupantPath,
      JSON.stringify(occupantLock, null, 2),
      'utf-8',
    )
    await writeFile(journalPath, JSON.stringify(journal), 'utf-8')
    fsControl.afterPublicationJournalReadOnce = async (): Promise<void> => {
      await writeFile(
        journalPath,
        JSON.stringify({ ...journal, generations: [{ path: occupantPath }] }),
        'utf-8',
      )
    }
    const { readSkillLock } = await import('./lockFile')

    // Act
    const lock = await readSkillLock()

    // Assert
    expect(Object.keys(lock.skills)).toEqual(
      expect.arrayContaining(['journal-occupant-race', 'extra']),
    )
  })

  test('rolls an interrupted strict publication forward before the next ordinary lock write', async () => {
    // Arrange — canonical replacement has already happened when strict lock
    // publication starts, so the fsynced proposed temp is the tree-consistent
    // crash recovery state. The live pathname is absent to reproduce the vacancy.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('journal-rollforward')
    await skillManager.install({ source, agents: [] })
    const beforeBytes = await readFile(lockPath, 'utf-8')
    const beforeLock = JSON.parse(beforeBytes) as {
      skills: Record<string, SkillLockEntry>
    }
    await writeFile(
      join(sourceDir, 'journal-rollforward', 'SKILL.md'),
      '---\nname: journal-rollforward\ndescription: proposed v2\n---\n',
      'utf-8',
    )
    const { computeCanonicalCopyHash } = await import('./lockFile')
    const canonicalDir = join(sourceDir, 'journal-rollforward')
    const proposedLock = structuredClone(beforeLock)
    proposedLock.skills['journal-rollforward'].canonicalCopyHash =
      await computeCanonicalCopyHash(canonicalDir)
    const proposedBytes = JSON.stringify(proposedLock, null, 2)
    const displacedPath = `${lockPath}.displaced-test-rollforward`
    const temporaryPath = `${lockPath}.tmp-test-rollforward`
    const proposalPath = `${lockPath}.proposal-test-rollforward`
    const journalPath = `${lockPath}.publication-journal`
    await rename(lockPath, displacedPath)
    await writeFile(temporaryPath, proposedBytes, 'utf-8')
    await writeFile(proposalPath, proposedBytes, 'utf-8')
    // Reproduce the dangerous inode-sharing tear: live and the publication temp
    // are the same inode, so this write corrupts both. The independent proposal
    // copy must still contain the recoverable v2 bytes.
    await link(temporaryPath, lockPath)
    await writeFile(lockPath, '{', 'utf-8')
    await writeFile(
      journalPath,
      JSON.stringify({
        version: 3,
        displacedPath,
        temporaryPath,
        proposalPath,
        rowKey: 'journal-rollforward',
        expectedPublishedEntry: proposedLock.skills['journal-rollforward'],
        canonicalDir,
      }),
      'utf-8',
    )
    const { addSkillToLock, readSkillLock } = await import('./lockFile')

    // Act — the read is a read-only roll-forward view; the ordinary mutation
    // reconciles the pathname and retires the journal instead of resurrecting it later.
    const exposed = await readSkillLock()
    await addSkillToLock('journal-neighbor', {
      source: 'owner/neighbor',
      sourceType: 'github',
    })

    // Assert
    expect(exposed.skills['journal-rollforward'].canonicalCopyHash).toBe(
      proposedLock.skills['journal-rollforward'].canonicalCopyHash,
    )
    const finalLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, { canonicalCopyHash?: string }>
    }
    expect(finalLock.skills['journal-rollforward'].canonicalCopyHash).toBe(
      proposedLock.skills['journal-rollforward'].canonicalCopyHash,
    )
    expect(Object.keys(finalLock.skills)).toContain('journal-neighbor')
    await expect(access(journalPath)).rejects.toThrow()
    await expect(access(temporaryPath)).rejects.toThrow()
  })

  test('merges displaced rows before retiring an exact live publication row', async () => {
    // Arrange — the live row already matches the v2 proposal, but `neighbor`
    // exists only in the displaced pre-vacancy generation. Retiring on the
    // exact-row shortcut would make the next ordinary write lose that row.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('exact-row-merge')
    await skillManager.install({ source, agents: [] })
    const beforeLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      version: number
      skills: Record<string, SkillLockEntry>
    }
    await writeFile(
      join(sourceDir, 'exact-row-merge', 'SKILL.md'),
      '---\nname: exact-row-merge\ndescription: exact row v2\n---\n',
      'utf-8',
    )
    const { addSkillToLock, computeCanonicalCopyHash } =
      await import('./lockFile')
    const canonicalDir = join(sourceDir, 'exact-row-merge')
    const proposedLock = structuredClone(beforeLock)
    proposedLock.skills['exact-row-merge'].canonicalCopyHash =
      await computeCanonicalCopyHash(canonicalDir)
    const proposedBytes = JSON.stringify(proposedLock, null, 2)
    const displacedLock = structuredClone(beforeLock)
    displacedLock.skills['displaced-neighbor'] = {
      source: 'external/neighbor',
      sourceType: 'github',
    }
    const displacedPath = `${lockPath}.displaced-exact-merge`
    const temporaryPath = `${lockPath}.tmp-exact-merge`
    const proposalPath = `${lockPath}.proposal-exact-merge`
    const journalPath = `${lockPath}.publication-journal`
    await writeFile(lockPath, JSON.stringify(displacedLock, null, 2), 'utf-8')
    await rename(lockPath, displacedPath)
    await writeFile(lockPath, proposedBytes, 'utf-8')
    await writeFile(temporaryPath, proposedBytes, 'utf-8')
    await writeFile(proposalPath, proposedBytes, 'utf-8')
    await writeFile(
      journalPath,
      JSON.stringify({
        version: 3,
        displacedPath,
        temporaryPath,
        proposalPath,
        rowKey: 'exact-row-merge',
        expectedPublishedEntry: proposedLock.skills['exact-row-merge'],
        canonicalDir,
      }),
      'utf-8',
    )

    // Act
    await addSkillToLock('later-row', {
      source: 'owner/later',
      sourceType: 'github',
    })

    // Assert
    const finalLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, { source?: string; canonicalCopyHash?: string }>
    }
    expect(finalLock.skills['displaced-neighbor'].source).toBe(
      'external/neighbor',
    )
    expect(finalLock.skills['exact-row-merge'].canonicalCopyHash).toBe(
      proposedLock.skills['exact-row-merge'].canonicalCopyHash,
    )
    expect(finalLock.skills['later-row'].source).toBe('owner/later')
    await expect(access(journalPath)).rejects.toThrow()
  })

  test('includes a journaled occupant generation when recovery retries after a failed link', async () => {
    // Arrange — a previous repair attempt moved this valid occupant aside and
    // durably recorded its pathname before the replacement link failed. Retry
    // must merge that generation rather than merely preserving unknown bytes.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('occupant-retry')
    await skillManager.install({ source, agents: [] })
    const beforeLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      version: number
      skills: Record<string, SkillLockEntry>
    }
    await writeFile(
      join(sourceDir, 'occupant-retry', 'SKILL.md'),
      '---\nname: occupant-retry\ndescription: occupant retry v2\n---\n',
      'utf-8',
    )
    const { addSkillToLock, computeCanonicalCopyHash } =
      await import('./lockFile')
    const canonicalDir = join(sourceDir, 'occupant-retry')
    const proposedLock = structuredClone(beforeLock)
    proposedLock.skills['occupant-retry'].canonicalCopyHash =
      await computeCanonicalCopyHash(canonicalDir)
    const proposedBytes = JSON.stringify(proposedLock, null, 2)
    const occupantLock = structuredClone(beforeLock)
    occupantLock.skills['external-only'] = {
      source: 'external/only',
      sourceType: 'github',
    }
    const displacedPath = `${lockPath}.displaced-occupant-retry`
    const temporaryPath = `${lockPath}.tmp-occupant-retry`
    const proposalPath = `${lockPath}.proposal-occupant-retry`
    const occupantPath = `${lockPath}.occupant-recorded-retry`
    const journalPath = `${lockPath}.publication-journal`
    await rename(lockPath, displacedPath)
    await writeFile(temporaryPath, proposedBytes, 'utf-8')
    await writeFile(proposalPath, proposedBytes, 'utf-8')
    await writeFile(
      occupantPath,
      JSON.stringify(occupantLock, null, 2),
      'utf-8',
    )
    await writeFile(
      journalPath,
      JSON.stringify({
        version: 3,
        displacedPath,
        temporaryPath,
        proposalPath,
        rowKey: 'occupant-retry',
        expectedPublishedEntry: proposedLock.skills['occupant-retry'],
        canonicalDir,
        generations: [{ path: occupantPath }],
      }),
      'utf-8',
    )

    // Act
    await addSkillToLock('retry-trigger', {
      source: 'owner/retry',
      sourceType: 'github',
    })

    // Assert
    const finalLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, { source?: string }>
    }
    expect(finalLock.skills['external-only'].source).toBe('external/only')
    expect(finalLock.skills['retry-trigger'].source).toBe('owner/retry')
    await expect(access(journalPath)).rejects.toThrow()
  })

  test('preserves a displaced edit to an unrelated row over the fast-path proposal value', async () => {
    // Arrange — the proposal still contains `beta-old` because it was prepared
    // before displacement, while the displaced generation proves the user had
    // already completed the edit to `beta-new`. The updater's own exact live
    // hardlink must not look newer than that completed edit.
    const { skillManager } = await managerModule
    const alphaSource = await stageLocalSkill('alpha-baseline')
    const betaSource = await stageLocalSkill('beta-baseline')
    await skillManager.install({ source: alphaSource, agents: [] })
    await skillManager.install({ source: betaSource, agents: [] })
    const beforeLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      version: number
      skills: Record<string, SkillLockEntry>
    }
    await writeFile(
      join(sourceDir, 'alpha-baseline', 'SKILL.md'),
      '---\nname: alpha-baseline\ndescription: alpha v2\n---\n',
      'utf-8',
    )
    const { addSkillToLock, computeCanonicalCopyHash } =
      await import('./lockFile')
    const canonicalDir = join(sourceDir, 'alpha-baseline')
    const proposedLock = structuredClone(beforeLock)
    proposedLock.skills['alpha-baseline'].canonicalCopyHash =
      await computeCanonicalCopyHash(canonicalDir)
    const proposedBytes = JSON.stringify(proposedLock, null, 2)
    const displacedLock = structuredClone(beforeLock)
    displacedLock.skills['beta-baseline'] = {
      ...displacedLock.skills['beta-baseline'],
      source: 'external/beta-new',
    }
    const displacedPath = `${lockPath}.displaced-beta-edit`
    const temporaryPath = `${lockPath}.tmp-beta-edit`
    const proposalPath = `${lockPath}.proposal-beta-edit`
    await writeFile(lockPath, JSON.stringify(displacedLock, null, 2), 'utf-8')
    await rename(lockPath, displacedPath)
    await writeFile(lockPath, proposedBytes, 'utf-8')
    await writeFile(temporaryPath, proposedBytes, 'utf-8')
    await writeFile(proposalPath, proposedBytes, 'utf-8')
    await writeFile(
      `${lockPath}.publication-journal`,
      JSON.stringify({
        version: 3,
        displacedPath,
        temporaryPath,
        proposalPath,
        rowKey: 'alpha-baseline',
        expectedPublishedEntry: proposedLock.skills['alpha-baseline'],
        canonicalDir,
      }),
      'utf-8',
    )

    // Act
    await addSkillToLock('merge-trigger', {
      source: 'owner/merge',
      sourceType: 'github',
    })

    // Assert
    const finalLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, { source?: string }>
    }
    expect(finalLock.skills['beta-baseline'].source).toBe('external/beta-new')
  })

  test('preserves a literal __proto__ skill key during publication recovery', async () => {
    // Arrange — JSON can contain an own `__proto__` key. Recovery must build
    // the merged row dictionary without invoking the inherited object setter.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('proto-alpha')
    await skillManager.install({ source, agents: [] })
    const beforeLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      version: number
      skills: Record<string, SkillLockEntry>
    }
    await writeFile(
      join(sourceDir, 'proto-alpha', 'SKILL.md'),
      '---\nname: proto-alpha\ndescription: proto v2\n---\n',
      'utf-8',
    )
    const { addSkillToLock, computeCanonicalCopyHash } =
      await import('./lockFile')
    const canonicalDir = join(sourceDir, 'proto-alpha')
    const proposedLock = structuredClone(beforeLock)
    proposedLock.skills['proto-alpha'].canonicalCopyHash =
      await computeCanonicalCopyHash(canonicalDir)
    const proposedBytes = JSON.stringify(proposedLock, null, 2)
    const displacedLock = structuredClone(beforeLock)
    Object.defineProperty(displacedLock.skills, '__proto__', {
      value: { source: 'external/proto', sourceType: 'github' },
      enumerable: true,
      configurable: true,
      writable: true,
    })
    const displacedPath = `${lockPath}.displaced-proto-key`
    const temporaryPath = `${lockPath}.tmp-proto-key`
    const proposalPath = `${lockPath}.proposal-proto-key`
    await writeFile(lockPath, JSON.stringify(displacedLock, null, 2), 'utf-8')
    await rename(lockPath, displacedPath)
    await writeFile(temporaryPath, proposedBytes, 'utf-8')
    await writeFile(proposalPath, proposedBytes, 'utf-8')
    await writeFile(
      `${lockPath}.publication-journal`,
      JSON.stringify({
        version: 3,
        displacedPath,
        temporaryPath,
        proposalPath,
        rowKey: 'proto-alpha',
        expectedPublishedEntry: proposedLock.skills['proto-alpha'],
        canonicalDir,
      }),
      'utf-8',
    )

    // Act
    await addSkillToLock('proto-trigger', {
      source: 'owner/proto-trigger',
      sourceType: 'github',
    })

    // Assert
    const finalLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, { source?: string }>
    }
    expect(
      Object.prototype.hasOwnProperty.call(finalLock.skills, '__proto__'),
    ).toBe(true)
    expect(finalLock.skills['__proto__'].source).toBe('external/proto')
  })

  test('keeps the journal unresolved when merged rows collide on one canonical directory', async () => {
    // Arrange — the empty key and `unnamed-skill` both sanitize to the same
    // canonical directory. Introducing the collision after vacancy must fail
    // closed rather than publishing ambiguous ownership.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('collision-alpha')
    await skillManager.install({ source, agents: [] })
    const beforeLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      version: number
      skills: Record<string, SkillLockEntry>
    }
    await writeFile(
      join(sourceDir, 'collision-alpha', 'SKILL.md'),
      '---\nname: collision-alpha\ndescription: collision v2\n---\n',
      'utf-8',
    )
    const { addSkillToLock, computeCanonicalCopyHash } =
      await import('./lockFile')
    const canonicalDir = join(sourceDir, 'collision-alpha')
    const proposedLock = structuredClone(beforeLock)
    proposedLock.skills['collision-alpha'].canonicalCopyHash =
      await computeCanonicalCopyHash(canonicalDir)
    proposedLock.skills['unnamed-skill'] = {
      source: 'external/unnamed',
      sourceType: 'github',
    }
    const proposedBytes = JSON.stringify(proposedLock, null, 2)
    const displacedLock = structuredClone(proposedLock)
    displacedLock.skills[''] = {
      source: 'external/empty-key',
      sourceType: 'github',
    }
    const displacedPath = `${lockPath}.displaced-key-collision`
    const temporaryPath = `${lockPath}.tmp-key-collision`
    const proposalPath = `${lockPath}.proposal-key-collision`
    const journalPath = `${lockPath}.publication-journal`
    await writeFile(lockPath, JSON.stringify(displacedLock, null, 2), 'utf-8')
    await rename(lockPath, displacedPath)
    await writeFile(temporaryPath, proposedBytes, 'utf-8')
    await writeFile(proposalPath, proposedBytes, 'utf-8')
    await writeFile(
      journalPath,
      JSON.stringify({
        version: 3,
        displacedPath,
        temporaryPath,
        proposalPath,
        rowKey: 'collision-alpha',
        expectedPublishedEntry: proposedLock.skills['collision-alpha'],
        canonicalDir,
      }),
      'utf-8',
    )

    // Act / Assert
    await expect(
      addSkillToLock('collision-trigger', {
        source: 'owner/collision',
        sourceType: 'github',
      }),
    ).rejects.toThrow('resolve to unnamed-skill')
    await expect(access(journalPath)).resolves.toBeUndefined()
  })

  test('recovers a pending publication before removal deletes its canonical tree', async () => {
    // Arrange — a strict update crashed in the vacancy after canonical v2 was
    // already installed. Removal must reconcile that journal before deleting
    // the tree; otherwise the deferred lock mutation can no longer verify it.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('remove-journal-first')
    await skillManager.install({ source, agents: [] })
    const beforeLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      version: number
      skills: Record<string, SkillLockEntry>
    }
    await writeFile(
      join(sourceDir, 'remove-journal-first', 'SKILL.md'),
      '---\nname: remove-journal-first\ndescription: remove recovery v2\n---\n',
      'utf-8',
    )
    const { computeCanonicalCopyHash } = await import('./lockFile')
    const canonicalDir = join(sourceDir, 'remove-journal-first')
    const proposedLock = structuredClone(beforeLock)
    proposedLock.skills['remove-journal-first'].canonicalCopyHash =
      await computeCanonicalCopyHash(canonicalDir)
    const proposedBytes = JSON.stringify(proposedLock, null, 2)
    const displacedPath = `${lockPath}.displaced-remove-journal`
    const temporaryPath = `${lockPath}.tmp-remove-journal`
    const proposalPath = `${lockPath}.proposal-remove-journal`
    const journalPath = `${lockPath}.publication-journal`
    await rename(lockPath, displacedPath)
    await writeFile(temporaryPath, proposedBytes, 'utf-8')
    await writeFile(proposalPath, proposedBytes, 'utf-8')
    await writeFile(
      journalPath,
      JSON.stringify({
        version: 3,
        displacedPath,
        temporaryPath,
        proposalPath,
        rowKey: 'remove-journal-first',
        expectedPublishedEntry: proposedLock.skills['remove-journal-first'],
        canonicalDir,
      }),
      'utf-8',
    )

    // Act
    const outcome = await skillManager.remove(['remove-journal-first'])

    // Assert — recovery happened before deletion, so removal can complete and
    // a later independent write does not trip over a missing canonical tree.
    expect(outcome.success).toBe(true)
    expect(outcome.results[0]).toMatchObject({
      name: 'remove-journal-first',
      success: true,
    })
    await expect(access(canonicalDir)).rejects.toThrow()
    const finalLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, unknown>
    }
    expect(finalLock.skills).not.toHaveProperty('remove-journal-first')
    await expect(access(journalPath)).rejects.toThrow()
  })

  test('exposes exact pre-vacancy bytes when prepared rows already collide', async () => {
    // Arrange — two unrelated rows already collide under CLI name sanitization.
    // A strict update must refuse before vacancy while carrying the exact bytes
    // it observed, so an outer batch checkpoint cannot rewind them.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('collision-observed')
    await skillManager.install({ source, agents: [] })
    const observedLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      version: number
      skills: Record<string, SkillLockEntry>
    }
    observedLock.skills['A B'] = {
      source: 'owner/first-collision',
      sourceType: 'github',
    }
    observedLock.skills['a-b'] = {
      source: 'owner/second-collision',
      sourceType: 'github',
    }
    const observedBytes = JSON.stringify(observedLock, null, 2)
    await writeFile(lockPath, observedBytes, 'utf-8')
    const { addSkillToLock, getRestoredLockBytes } = await import('./lockFile')

    // Act
    const failure = await addSkillToLock(
      'collision-observed',
      { source: 'owner/updated', sourceType: 'github' },
      {
        requireExisting: true,
        expectedEntry: observedLock.skills['collision-observed'],
        canonicalDir: join(sourceDir, 'collision-observed'),
      },
    ).catch((error: unknown) => error)

    // Assert
    expect(getRestoredLockBytes(failure)).toBe(observedBytes)
    expect(JSON.parse(await readFile(lockPath, 'utf-8'))).toEqual(observedLock)
  })

  test('keeps the independent proposal when abort cleanup cannot remove its journal', async () => {
    // Arrange — publication writes its journal but the live-to-displaced rename
    // fails. If journal cleanup also fails, the surviving journal must retain
    // the independent proposal needed by the next recovery attempt.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('abort-proposal-retained')
    await skillManager.install({ source, agents: [] })
    const beforeLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, SkillLockEntry>
    }
    const { addSkillToLock, isInconclusiveLockPublication } =
      await import('./lockFile')
    fsControl.failLockVacatingRename = true
    fsControl.failJournalRemoval = true

    // Act
    const failure = await addSkillToLock(
      'abort-proposal-retained',
      {
        source: 'owner/updated',
        sourceType: 'github',
      },
      {
        requireExisting: true,
        expectedEntry: beforeLock.skills['abort-proposal-retained'],
        canonicalDir: join(sourceDir, 'abort-proposal-retained'),
      },
    ).catch((error: unknown) => error)

    // Assert
    expect(isInconclusiveLockPublication(failure)).toBe(true)
    const journal = JSON.parse(
      await readFile(`${lockPath}.publication-journal`, 'utf-8'),
    ) as { proposalPath: string }
    await expect(access(journal.proposalPath)).resolves.toBeUndefined()
  })

  test('keeps a publication journal unresolved when its canonical tree hash mismatches', async () => {
    // Arrange — a v2 row may never retire its journal while canonical bytes are
    // still v1, even when the live lock already carries that v2 row.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('journal-tree-mismatch')
    await skillManager.install({ source, agents: [] })
    const beforeLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, SkillLockEntry>
    }
    const mismatchedLock = structuredClone(beforeLock)
    mismatchedLock.skills['journal-tree-mismatch'].canonicalCopyHash =
      'not-the-v1-tree-hash'
    const mismatchedBytes = JSON.stringify(mismatchedLock, null, 2)
    const displacedPath = `${lockPath}.displaced-tree-mismatch`
    const temporaryPath = `${lockPath}.tmp-tree-mismatch`
    const proposalPath = `${lockPath}.proposal-tree-mismatch`
    const journalPath = `${lockPath}.publication-journal`
    await rename(lockPath, displacedPath)
    await writeFile(lockPath, mismatchedBytes, 'utf-8')
    await writeFile(temporaryPath, mismatchedBytes, 'utf-8')
    await writeFile(proposalPath, mismatchedBytes, 'utf-8')
    await writeFile(
      journalPath,
      JSON.stringify({
        version: 3,
        displacedPath,
        temporaryPath,
        proposalPath,
        rowKey: 'journal-tree-mismatch',
        expectedPublishedEntry: mismatchedLock.skills['journal-tree-mismatch'],
        canonicalDir: join(sourceDir, 'journal-tree-mismatch'),
      }),
      'utf-8',
    )
    const { addSkillToLock, readSkillLock } = await import('./lockFile')

    // Act / Assert — reads and mutations fail closed, and the journal remains
    // instead of retiring into a lock/tree split.
    await expect(readSkillLock()).rejects.toThrow('canonical tree mismatch')
    await expect(
      addSkillToLock('tree-mismatch-neighbor', {
        source: 'owner/neighbor',
        sourceType: 'github',
      }),
    ).rejects.toThrow('canonical tree mismatch')
    await expect(access(journalPath)).resolves.toBeUndefined()
  })

  test('fails closed instead of writing an empty lock when a publication journal is unresolved', async () => {
    // Arrange — the journal exists but neither its roll-forward temp nor its
    // displaced fallback does. That is uncertainty, not proof of an empty lock.
    const journalPath = `${lockPath}.publication-journal`
    const displacedPath = `${lockPath}.displaced-missing-test`
    const temporaryPath = `${lockPath}.tmp-missing-test`
    const proposalPath = `${lockPath}.proposal-missing-test`
    await writeFile(
      journalPath,
      JSON.stringify({
        version: 3,
        displacedPath,
        temporaryPath,
        proposalPath,
        rowKey: 'missing-journal-bytes',
        expectedPublishedEntry: {
          source: 'owner/missing',
          sourceType: 'github',
        },
        canonicalDir: join(sourceDir, 'missing-journal-bytes'),
      }),
      'utf-8',
    )
    const { addSkillToLock, readSkillLock } = await import('./lockFile')

    // Act / Assert — reads and writes both refuse to convert uncertainty into data loss.
    await expect(readSkillLock()).rejects.toThrow(
      'Skill lock publication journal has no recoverable proposal',
    )
    await expect(
      addSkillToLock('new-skill', {
        source: 'owner/new',
        sourceType: 'github',
      }),
    ).rejects.toThrow(
      'Skill lock publication journal has no recoverable proposal',
    )
    await expect(access(lockPath)).rejects.toThrow()
  })

  test('preserves an unrelated intervening row that lands after the temporary lock is written', async () => {
    // Arrange — install v1, move the source to v2, then inject a valid
    // external row edit after the update's temp file is ready but before its
    // rename publishes the stale read-modify-write result.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('lock-publication-race')
    await skillManager.install({ source, agents: [] })
    const skillFile = join(
      sharedHome,
      'local-source',
      'skills',
      'lock-publication-race',
      'SKILL.md',
    )
    await writeFile(
      skillFile,
      '---\nname: lock-publication-race\ndescription: Verification fixture v2\n---\n',
      'utf-8',
    )
    const beforeLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, SkillLockEntry>
    }
    const interveningLock = structuredClone(beforeLock)
    interveningLock.skills['external-neighbor'] = {
      source: 'external/repo',
      sourceType: 'github',
    }
    fsControl.replaceLockBeforeRename = {
      bytes: JSON.stringify(interveningLock),
    }
    const { discoverSkills } = await import('./discover')
    const { installOneSkill } = await import('./install')
    const discovered = (await discoverSkills(source))[0]

    // Act
    const result = await installOneSkill(
      discovered,
      { type: 'local', localPath: source, url: source },
      undefined,
      [],
      undefined,
      undefined,
      {
        preserveRealAgentEntries: true,
        expectedLockEntry: beforeLock.skills['lock-publication-race'],
      },
    )

    // Assert — publication rolls the updated row forward while preserving the
    // unrelated row observed in the displaced pre-vacancy generation.
    expect(result.success).toBe(true)
    const finalLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, { source?: string }>
    }
    expect(finalLock.skills['external-neighbor'].source).toBe('external/repo')
    expect(finalLock.skills['lock-publication-race'].source).toBe(source)
    expect(
      await readFile(
        join(sourceDir, 'lock-publication-race', 'SKILL.md'),
        'utf-8',
      ),
    ).toContain('Verification fixture v2')
  })

  test('preserves an atomic external save that claims the vacated lock pathname', async () => {
    // Arrange — install v1, move the source to v2, then atomically save an
    // external lock after the updater vacates the live pathname but before its
    // exclusive publication claim.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('atomic-publication-race')
    await skillManager.install({ source, agents: [] })
    const skillFile = join(
      sharedHome,
      'local-source',
      'skills',
      'atomic-publication-race',
      'SKILL.md',
    )
    await writeFile(
      skillFile,
      '---\nname: atomic-publication-race\ndescription: Verification fixture v2\n---\n',
      'utf-8',
    )
    const beforeLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, SkillLockEntry>
    }
    const interveningLock = structuredClone(beforeLock)
    interveningLock.skills['external-neighbor'] = {
      source: 'external/repo',
      sourceType: 'github',
    }
    fsControl.atomicReplaceLockAfterVacate = {
      bytes: JSON.stringify(interveningLock),
    }
    const { discoverSkills } = await import('./discover')
    const { installOneSkill } = await import('./install')
    const discovered = (await discoverSkills(source))[0]

    // Act
    const result = await installOneSkill(
      discovered,
      { type: 'local', localPath: source, url: source },
      undefined,
      [],
      undefined,
      undefined,
      {
        preserveRealAgentEntries: true,
        expectedLockEntry: beforeLock.skills['atomic-publication-race'],
      },
    )

    // Assert — the external winner is not overwritten wholesale. Its unrelated
    // row survives, while the updated row rolls forward to match canonical v2.
    expect(result.success).toBe(true)
    const finalLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, { source?: string }>
    }
    expect(finalLock.skills['external-neighbor'].source).toBe('external/repo')
    expect(finalLock.skills['atomic-publication-race'].source).toBe(source)
    expect(
      await readFile(
        join(sourceDir, 'atomic-publication-race', 'SKILL.md'),
        'utf-8',
      ),
    ).toContain('Verification fixture v2')
  })

  test('uses merged roll-forward bytes as the recovery checkpoint when the next row tears the lock', async () => {
    // Arrange — alpha merges an unrelated intervening row into its roll-forward
    // publication. Before beta commits, the live lock is torn; recovery must use
    // the merged committed bytes rather than rewinding to pre-batch bytes.
    const { skillManager } = await managerModule
    await stageLocalSkill('conflict-alpha')
    const source = await stageLocalSkill('conflict-beta')
    await skillManager.install({ source, agents: [] })
    for (const name of ['conflict-alpha', 'conflict-beta']) {
      await writeFile(
        join(sharedHome, 'local-source', 'skills', name, 'SKILL.md'),
        `---\nname: ${name}\ndescription: ${name} v2\n---\n`,
        'utf-8',
      )
    }
    const beforeLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, SkillLockEntry>
    }
    const interveningLock = structuredClone(beforeLock)
    interveningLock.skills['external-neighbor'] = {
      source: 'external/repo',
      sourceType: 'github',
    }
    fsControl.replaceLockBeforeRename = {
      bytes: JSON.stringify(interveningLock),
    }
    const { discoverSkills } = await import('./discover')
    const { installOneSkill } = await import('./install')
    const { runLockWrite } = await import('../skillLockService')
    const discovered = await discoverSkills(source)
    const byName = new Map(discovered.map((skill) => [skill.name, skill]))
    const localSource = {
      type: 'local' as const,
      localPath: source,
      url: source,
    }

    // Act
    const results = await runLockWrite(async (advanceSnapshot) => {
      const alpha = await installOneSkill(
        byName.get('conflict-alpha')!,
        localSource,
        undefined,
        [],
        undefined,
        undefined,
        {
          preserveRealAgentEntries: true,
          expectedLockEntry: beforeLock.skills['conflict-alpha'],
          onLockCommit: advanceSnapshot,
        },
      )
      await writeFile(lockPath, '{', 'utf-8')
      const beta = await installOneSkill(
        byName.get('conflict-beta')!,
        localSource,
        undefined,
        [],
        undefined,
        undefined,
        {
          preserveRealAgentEntries: true,
          expectedLockEntry: beforeLock.skills['conflict-beta'],
          onLockCommit: advanceSnapshot,
        },
      )
      return [alpha, beta]
    })

    // Assert — alpha rolls forward; beta correctly refuses to mutate through a
    // torn lock. The batch checkpoint restores alpha's merged generation.
    expect(results[0].success).toBe(true)
    expect(results[1].success).toBe(false)
    const finalLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, { source?: string }>
    }
    expect(finalLock.skills['external-neighbor'].source).toBe('external/repo')
    expect(finalLock.skills['conflict-alpha'].source).toBe(source)
    expect(finalLock.skills['conflict-beta'].source).toBe(
      beforeLock.skills['conflict-beta'].source,
    )
    expect(
      await readFile(join(sourceDir, 'conflict-alpha', 'SKILL.md'), 'utf-8'),
    ).toContain('conflict-alpha v2')
    expect(
      await readFile(join(sourceDir, 'conflict-beta', 'SKILL.md'), 'utf-8'),
    ).not.toContain('conflict-beta v2')
  })

  test('uses observed lock bytes as the recovery checkpoint when strict validation refuses a collision', async () => {
    // Arrange — the colliding empty key is already valid lock JSON. Even though
    // the strict commit correctly refuses it, torn-lock recovery must not rewind
    // that external row to the pre-batch snapshot.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('unnamed-skill')
    await skillManager.install({ source, agents: [] })
    const beforeLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, SkillLockEntry>
    }
    const row = beforeLock.skills['unnamed-skill']
    const collidingLock = structuredClone(beforeLock)
    collidingLock.skills[''] = { ...row, source: 'external/repo' }
    await writeFile(lockPath, JSON.stringify(collidingLock), 'utf-8')
    const observedBytes = await readFile(lockPath, 'utf-8')
    const { addSkillToLock, getRestoredLockBytes } = await import('./lockFile')
    const { runLockWrite } = await import('../skillLockService')

    // Act — refuse the strict row, checkpoint the exact bytes it observed, then tear.
    await runLockWrite(async (advanceSnapshot) => {
      try {
        await addSkillToLock('unnamed-skill', row, {
          requireExisting: true,
          expectedEntry: row,
        })
        throw new Error('strict commit unexpectedly succeeded')
      } catch (error) {
        const preserved = getRestoredLockBytes(error)
        expect(preserved).toBe(observedBytes)
        await advanceSnapshot(preserved)
      }
      await writeFile(lockPath, '{', 'utf-8')
    })

    // Assert — recovery restores the external collision row byte for byte.
    expect(await readFile(lockPath, 'utf-8')).toBe(observedBytes)
  })

  test('rejects an empty colliding lock key during strict commit validation', async () => {
    // Arrange — an empty raw key sanitizes to `unnamed-skill`, so it collides
    // with the real row even though `.find()` returns the falsy empty string.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('unnamed-skill')
    await skillManager.install({ source, agents: [] })
    const beforeLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, SkillLockEntry>
    }
    const row = beforeLock.skills['unnamed-skill']
    const collidingLock = structuredClone(beforeLock)
    collidingLock.skills[''] = { ...row, source: 'external/repo' }
    await writeFile(lockPath, JSON.stringify(collidingLock), 'utf-8')
    const { addSkillToLock } = await import('./lockFile')

    // Act
    const commit = addSkillToLock('unnamed-skill', row, {
      requireExisting: true,
      expectedEntry: row,
    })

    // Assert — the empty key is still a key and must block the strict commit.
    await expect(commit).rejects.toThrow('collides with')
    const finalLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, { source?: string }>
    }
    expect(finalLock.skills[''].source).toBe('external/repo')
  })

  test('rolls forward over a valid in-place row divergence after publication', async () => {
    // Arrange — hardlink publication means an in-place writer can keep the same
    // inode while replacing its bytes. Identity alone must never prove commit.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('inplace-publication-race')
    await skillManager.install({ source, agents: [] })
    await writeFile(
      join(
        sharedHome,
        'local-source',
        'skills',
        'inplace-publication-race',
        'SKILL.md',
      ),
      '---\nname: inplace-publication-race\ndescription: Verification fixture v2\n---\n',
      'utf-8',
    )
    const beforeLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, SkillLockEntry>
    }
    const interveningLock = structuredClone(beforeLock)
    interveningLock.skills['inplace-publication-race'].source = 'external/repo'
    fsControl.writeLockAfterPublication = {
      bytes: JSON.stringify(interveningLock),
    }
    const { discoverSkills } = await import('./discover')
    const { installOneSkill } = await import('./install')
    const discovered = (await discoverSkills(source))[0]

    // Act
    const result = await installOneSkill(
      discovered,
      { type: 'local', localPath: source, url: source },
      undefined,
      [],
      undefined,
      undefined,
      {
        preserveRealAgentEntries: true,
        expectedLockEntry: beforeLock.skills['inplace-publication-race'],
      },
    )

    // Assert — a same-row lock-only divergence cannot remain authoritative once
    // canonical v2 exists. The row rolls forward so lock and tree agree.
    expect(result.success).toBe(true)
    const finalLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, { source?: string }>
    }
    expect(finalLock.skills['inplace-publication-race'].source).toBe(source)
    expect(
      await readFile(
        join(sourceDir, 'inplace-publication-race', 'SKILL.md'),
        'utf-8',
      ),
    ).toContain('Verification fixture v2')
  })

  test('accepts live lock bytes when an external writer preserves the updated row and adds another', async () => {
    // Arrange — the external save is newer but incorporates this update's exact
    // row. Rolling canonical back would create the very tree/lock split the
    // publication protocol exists to prevent.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('cooperative-publication-race')
    await skillManager.install({ source, agents: [] })
    await writeFile(
      join(
        sharedHome,
        'local-source',
        'skills',
        'cooperative-publication-race',
        'SKILL.md',
      ),
      '---\nname: cooperative-publication-race\ndescription: Verification fixture v2\n---\n',
      'utf-8',
    )
    const beforeLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, SkillLockEntry>
    }
    fsControl.mergeLockRowAfterPublication = {
      key: 'external-neighbor',
      entry: { source: 'external/repo', sourceType: 'github' },
    }
    const { discoverSkills } = await import('./discover')
    const { installOneSkill } = await import('./install')
    const discovered = (await discoverSkills(source))[0]

    // Act
    const result = await installOneSkill(
      discovered,
      { type: 'local', localPath: source, url: source },
      undefined,
      [],
      undefined,
      undefined,
      {
        preserveRealAgentEntries: true,
        expectedLockEntry: beforeLock.skills['cooperative-publication-race'],
      },
    )

    // Assert — the exact updated row and external neighbor coexist, and the tree stays v2.
    expect(result.success).toBe(true)
    const finalLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, { source?: string; canonicalCopyHash?: string }>
    }
    expect(finalLock.skills['external-neighbor'].source).toBe('external/repo')
    expect(finalLock.skills['cooperative-publication-race'].source).toBe(source)
    expect(
      await readFile(
        join(sourceDir, 'cooperative-publication-race', 'SKILL.md'),
        'utf-8',
      ),
    ).toContain('Verification fixture v2')
  })

  test('rolls forward when an atomic external save replaces the published lock before acceptance', async () => {
    // Arrange — the updater wins the vacant-path claim, but an external atomic
    // save replaces that inode before the updater accepts publication.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('postpublish-race')
    await skillManager.install({ source, agents: [] })
    await writeFile(
      join(
        sharedHome,
        'local-source',
        'skills',
        'postpublish-race',
        'SKILL.md',
      ),
      '---\nname: postpublish-race\ndescription: Verification fixture v2\n---\n',
      'utf-8',
    )
    const beforeLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, SkillLockEntry>
    }
    const interveningLock = structuredClone(beforeLock)
    interveningLock.skills['postpublish-race'].source = 'external/repo'
    fsControl.atomicReplaceLockAfterPublication = {
      bytes: JSON.stringify(interveningLock),
    }
    const { discoverSkills } = await import('./discover')
    const { installOneSkill } = await import('./install')
    const discovered = (await discoverSkills(source))[0]

    // Act
    const result = await installOneSkill(
      discovered,
      { type: 'local', localPath: source, url: source },
      undefined,
      [],
      undefined,
      undefined,
      {
        preserveRealAgentEntries: true,
        expectedLockEntry: beforeLock.skills['postpublish-race'],
      },
    )

    // Assert — post-commit replacement cannot roll the tree back. Recovery
    // preserves the divergent bytes in an occupant sidecar while lock and tree
    // settle on the updated row.
    expect(result.success).toBe(true)
    const finalLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, { source?: string }>
    }
    expect(finalLock.skills['postpublish-race'].source).toBe(source)
    expect(
      await readFile(join(sourceDir, 'postpublish-race', 'SKILL.md'), 'utf-8'),
    ).toContain('Verification fixture v2')
  })

  test('recovers exact committed bytes when the lock tears before the row checkpoint', async () => {
    // Arrange — install alpha and beta v1, move both sources to v2, then tear
    // the live lock immediately after alpha's atomic rename but before the
    // update checkpoint can run. Recovery must use the bytes the writer
    // published, not a reread of the torn pathname.
    const { skillManager } = await managerModule
    await stageLocalSkill('checkpoint-alpha')
    const source = await stageLocalSkill('checkpoint-beta')
    await skillManager.install({ source, agents: [] })
    for (const name of ['checkpoint-alpha', 'checkpoint-beta']) {
      await writeFile(
        join(sharedHome, 'local-source', 'skills', name, 'SKILL.md'),
        `---\nname: ${name}\ndescription: ${name} v2\n---\n`,
        'utf-8',
      )
    }
    const beforeLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<string, SkillLockEntry>
    }
    const { discoverSkills } = await import('./discover')
    const { installOneSkill } = await import('./install')
    const { runLockWrite } = await import('../skillLockService')
    const discovered = await discoverSkills(source)
    const byName = new Map(discovered.map((skill) => [skill.name, skill]))
    const localSource = {
      type: 'local' as const,
      localPath: source,
      url: source,
    }
    fsControl.tearLockAfterRename = true

    // Act — reproduce the update row sequence inside the production mutex.
    const results = await runLockWrite(async (advanceSnapshot) => {
      const alpha = await installOneSkill(
        byName.get('checkpoint-alpha')!,
        localSource,
        undefined,
        [],
        undefined,
        undefined,
        {
          preserveRealAgentEntries: true,
          expectedLockEntry: beforeLock.skills['checkpoint-alpha'],
          onLockCommit: advanceSnapshot,
        },
      )
      const beta = await installOneSkill(
        byName.get('checkpoint-beta')!,
        localSource,
        undefined,
        [],
        undefined,
        undefined,
        {
          preserveRealAgentEntries: true,
          expectedLockEntry: beforeLock.skills['checkpoint-beta'],
          onLockCommit: advanceSnapshot,
        },
      )
      return [alpha, beta]
    })

    // Assert — alpha's confirmed torn post-link bytes are repaired from the
    // exact proposal, so both rows remain honestly committed at v2.
    expect(results[0].success).toBe(true)
    expect(results[1].success).toBe(true)
    const finalLock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
      skills: Record<
        string,
        { canonicalCopyHash?: string; skillFolderHash?: string }
      >
    }
    const { computeCanonicalCopyHash, computeSkillFolderHash } =
      await import('./lockFile')
    const alphaDir = join(sourceDir, 'checkpoint-alpha')
    expect(finalLock.skills['checkpoint-alpha'].canonicalCopyHash).toBe(
      await computeCanonicalCopyHash(alphaDir),
    )
    expect(finalLock.skills['checkpoint-alpha'].skillFolderHash).toBe(
      await computeSkillFolderHash(alphaDir),
    )
    expect(finalLock.skills['checkpoint-beta'].canonicalCopyHash).toBe(
      await computeCanonicalCopyHash(join(sourceDir, 'checkpoint-beta')),
    )
    expect(
      await readFile(join(sourceDir, 'checkpoint-alpha', 'SKILL.md'), 'utf-8'),
    ).toBe(
      '---\nname: checkpoint-alpha\ndescription: checkpoint-alpha v2\n---\n',
    )
    expect(
      await readFile(join(sourceDir, 'checkpoint-beta', 'SKILL.md'), 'utf-8'),
    ).toBe('---\nname: checkpoint-beta\ndescription: checkpoint-beta v2\n---\n')
  })
})

describe('agent link fallback', () => {
  test('falls back to a full copy when the symlink cannot be created', async () => {
    // Arrange — symlink() always fails, the way it does on Windows machines
    // without developer mode; the copy fallback must carry the install.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('copy-fallback')
    fsControl.failSymlink = true

    // Act
    const outcome = await skillManager.install({
      source,
      agents: ['claude-code'],
    })

    // Assert — success, and the agent slot is a real directory, not a link.
    expect(outcome).toEqual({
      success: true,
      results: [{ name: 'copy-fallback', success: true }],
    })
    const linkPath = join(claudeSkillsDir, 'copy-fallback')
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(false)
    expect((await lstat(linkPath)).isDirectory()).toBe(true)
  })

  test('installs again after a full copy stopped halfway', async () => {
    // Arrange — links never work here, and the source file turns unreadable
    // once the shared copy exists, so the copy into the agent folder fails.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('half-copy')
    const skillFile = join(source, 'skills', 'half-copy', 'SKILL.md')
    fsControl.failSymlink = true
    const failed = await skillManager.install({
      source,
      agents: ['claude-code'],
      onProgress: ({ phase }) => {
        if (phase === 'linking') chmodSync(skillFile, 0o000)
      },
    })
    const leftovers = await readdir(claudeSkillsDir)
    chmodSync(skillFile, 0o644)

    // Act
    const outcome = await skillManager.install({
      source,
      agents: ['claude-code'],
    })

    // Assert — the failed copy left nothing that blocks the next install.
    expect(failed.success).toBe(false)
    expect(leftovers).toEqual([])
    expect(outcome).toEqual({
      success: true,
      results: [{ name: 'half-copy', success: true }],
    })
    expect(await readdir(claudeSkillsDir)).toEqual(['half-copy'])
    expect(await readdir(join(claudeSkillsDir, 'half-copy'))).toEqual([
      'SKILL.md',
    ])
  })

  test('keeps a folder another process creates at the moment the link is written', async () => {
    // Arrange — the slot is empty at every check, then filled right before the
    // symlink call. The copy fallback must not clear it.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('late-folder')
    const slot = join(claudeSkillsDir, 'late-folder')
    fsControl.beforeSymlinkOnce = async (): Promise<void> => {
      await mkdir(slot, { recursive: true })
      await writeFile(join(slot, 'MINE.md'), 'my own notes\n', 'utf-8')
    }

    // Act
    const outcome = await skillManager.install({
      source,
      agents: ['claude-code'],
    })

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.results[0].userMessage).toContain(
      '"late-folder" could not be installed: Could not place the skill in: .claude',
    )
    expect(await readFile(join(slot, 'MINE.md'), 'utf-8')).toBe(
      'my own notes\n',
    )
  })

  test('keeps a file that replaces an outdated link at the moment install removes it', async () => {
    // Arrange
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('swapped-link')
    const slot = join(claudeSkillsDir, 'swapped-link')
    await mkdir(claudeSkillsDir, { recursive: true })
    await symlink(join(sharedHome, 'elsewhere'), slot)
    fsControl.beforeLinkCleanupOnce = async (): Promise<void> => {
      await rm(slot)
      await writeFile(slot, 'my own file\n', 'utf-8')
    }

    // Act
    const outcome = await skillManager.install({
      source,
      agents: ['claude-code'],
    })

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.results[0].userMessage).toContain(
      `${slot} is a real file or folder, and installing would delete it.`,
    )
    expect(await readFile(slot, 'utf-8')).toBe('my own file\n')
  })

  test('leaves an outdated link in place when install cannot delete it', async () => {
    // Arrange
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('stuck-link')
    const slot = join(claudeSkillsDir, 'stuck-link')
    await mkdir(claudeSkillsDir, { recursive: true })
    await symlink('/somewhere/else', slot)
    fsControl.failLinkCleanupUnlink = true

    // Act
    const outcome = await skillManager.install({
      source,
      agents: ['claude-code'],
    })

    // Assert — same name, same target, and no renamed leftover beside it.
    expect(outcome.success).toBe(false)
    expect(await readlink(slot)).toBe('/somewhere/else')
    expect(await readdir(claudeSkillsDir)).toEqual(['stuck-link'])
  })

  test('stops and names the place when a swapped-in file cannot be moved back', async () => {
    // Arrange — the new file can be renamed but not read, so the copy that
    // moves it back fails and the slot stays empty.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('unreadable-swap')
    const slot = join(claudeSkillsDir, 'unreadable-swap')
    await mkdir(claudeSkillsDir, { recursive: true })
    await symlink('/somewhere/else', slot)
    fsControl.beforeLinkCleanupOnce = async (): Promise<void> => {
      await rm(slot)
      await writeFile(slot, 'my own file\n', { mode: 0o000 })
    }

    // Act
    const outcome = await skillManager.install({
      source,
      agents: ['claude-code'],
    })

    // Assert — nothing took the slot, and the message leads to the file.
    const [keptName] = await readdir(claudeSkillsDir)
    expect(keptName).toMatch(/^\.cleanup-/)
    expect(outcome.success).toBe(false)
    expect(outcome.results[0].userMessage).toContain(
      `${slot} could not be moved back. It is kept at ${join(claudeSkillsDir, keptName)}.`,
    )
  })

  test('replaces an outdated link for a skill whose name is close to the file name limit', async () => {
    // Arrange
    const { skillManager } = await managerModule
    const longName = 'a'.repeat(240)
    const source = await stageLocalSkill(longName)
    const slot = join(claudeSkillsDir, longName)
    await mkdir(claudeSkillsDir, { recursive: true })
    await symlink('/somewhere/else', slot)

    // Act
    const outcome = await skillManager.install({
      source,
      agents: ['claude-code'],
    })

    // Assert
    expect(outcome.success).toBe(true)
    expect(await readlink(slot)).toBe(
      join('..', '..', '.agents', 'skills', longName),
    )
  })

  test('computes the relative symlink lexically when the parent realpath cannot resolve', async () => {
    // Arrange — realpath() is broken wholesale; link creation must degrade
    // to the lexical parent path rather than failing the install.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('realpath-broken')
    fsControl.failRealpath = true

    // Act
    const outcome = await skillManager.install({
      source,
      agents: ['claude-code'],
    })

    // Assert — the link still lands, pointing at the canonical copy.
    expect(outcome).toEqual({
      success: true,
      results: [{ name: 'realpath-broken', success: true }],
    })
    const linkPath = join(claudeSkillsDir, 'realpath-broken')
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true)
    expect(await readlink(linkPath)).toBe(
      join('..', '..', '.agents', 'skills', 'realpath-broken'),
    )
  })
})

describe('removal from folders installs no longer use', () => {
  test('stops and names the place when a swapped-in file cannot be moved back', async () => {
    // Arrange — Cursor's old link becomes an unreadable file of the user's
    // right before removal renames it, so it cannot be copied back.
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('unreadable-removal')
    await skillManager.install({ source, agents: [] })
    const cursorSkillsDir = join(sharedHome, '.cursor', 'skills')
    const slot = join(cursorSkillsDir, 'unreadable-removal')
    await mkdir(cursorSkillsDir, { recursive: true })
    await symlink(join(sourceDir, 'unreadable-removal'), slot)
    fsControl.beforeLinkCleanupOnce = async (): Promise<void> => {
      await rm(slot)
      await writeFile(slot, 'my own file\n', { mode: 0o000 })
    }

    // Act
    const outcome = await skillManager.remove(['unreadable-removal'])

    // Assert — the message leads to the file, and the skill is still installed.
    const [keptName] = await readdir(cursorSkillsDir)
    expect(keptName).toMatch(/^\.cleanup-/)
    expect(outcome.success).toBe(false)
    expect(outcome.results[0].userMessage).toBe(
      `"unreadable-removal" could not be removed: ${slot} could not be moved back. It is kept at ${join(cursorSkillsDir, keptName)}.`,
    )
    expect(await readdir(join(sourceDir, 'unreadable-removal'))).toEqual([
      'SKILL.md',
    ])
    expect(await readFile(lockPath, 'utf-8')).toContain('unreadable-removal')
  })
})

describe('copySkillTree overlap guard — deep symlinked ancestors', () => {
  test('refuses the copy when an uncreated destination tail hides inside the source through a symlinked ancestor', async () => {
    // Arrange — mirror of the review finding: `alias` is a symlink onto the
    // source itself, and the destination's `new` segment does not exist yet,
    // so only ancestor-level resolution can see the real copy target.
    const { copySkillTree } = await import('./copyLayout')
    const base = realpathSync(
      mkdtempSync(join(tmpdir(), 'skill-overlap-deep-')),
    )
    const src = join(base, 'demo')
    await mkdir(src, { recursive: true })
    await writeFile(
      join(src, 'SKILL.md'),
      '---\nname: demo\ndescription: x\n---\n',
    )
    await symlink(src, join(base, 'alias'))
    const dest = join(base, 'alias', 'new', 'demo')

    // Act + Assert — the guard fires before anything is wiped.
    await expect(copySkillTree(src, dest)).rejects.toThrow(
      'Install source and destination overlap',
    )
    expect((await lstat(join(src, 'SKILL.md'))).isFile()).toBe(true)
    await rm(base, { recursive: true, force: true })
  })

  test('allows the copy when the resolved destination only shares a lexical prefix', async () => {
    // Arrange — sibling directory `demo-copy` starts with the same bytes but
    // is neither the source nor inside it; the copy must proceed.
    const { copySkillTree } = await import('./copyLayout')
    const base = realpathSync(
      mkdtempSync(join(tmpdir(), 'skill-overlap-sibling-')),
    )
    const src = join(base, 'demo')
    await mkdir(src, { recursive: true })
    await writeFile(
      join(src, 'SKILL.md'),
      '---\nname: demo\ndescription: x\n---\n',
    )
    const dest = join(base, 'demo-copy')

    // Act
    await copySkillTree(src, dest)

    // Assert
    expect((await lstat(join(dest, 'SKILL.md'))).isFile()).toBe(true)
    await rm(base, { recursive: true, force: true })
  })
})

describe('agent install targets', () => {
  test('links Antigravity into ~/.gemini/config/skills once and creates no link for Antigravity CLI or Zencoder', async () => {
    // Arrange
    const { skillManager } = await managerModule
    const source = await stageLocalSkill('antigravity-shared')
    const sharedGeminiSkillsDir = join(
      sharedHome,
      '.gemini',
      'config',
      'skills',
    )

    // Act
    const outcome = await skillManager.install({
      source,
      agents: ['antigravity', 'antigravity', 'antigravity-cli', 'zencoder'],
    })

    // Assert
    expect(outcome).toEqual({
      success: true,
      results: [{ name: 'antigravity-shared', success: true }],
    })
    const linkPath = join(sharedGeminiSkillsDir, 'antigravity-shared')
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true)
    expect(await readlink(linkPath)).toBe(
      join('..', '..', '..', '.agents', 'skills', 'antigravity-shared'),
    )
    // Antigravity CLI and Zencoder read the universal source (.agents/skills), so neither gets a symlink.
    await expect(
      lstat(join(sharedHome, '.zencoder', 'skills', 'antigravity-shared')),
    ).rejects.toThrow()
    // The two agents' other folders must not get a link either.
    await expect(
      lstat(
        join(
          sharedHome,
          '.gemini',
          'antigravity',
          'skills',
          'antigravity-shared',
        ),
      ),
    ).rejects.toThrow()
    await expect(
      lstat(
        join(
          sharedHome,
          '.gemini',
          'antigravity-cli',
          'skills',
          'antigravity-shared',
        ),
      ),
    ).rejects.toThrow()
    await rm(join(sharedHome, '.gemini'), { recursive: true, force: true })
  })
})
