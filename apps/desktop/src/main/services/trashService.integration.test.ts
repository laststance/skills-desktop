import { mkdtempSync, realpathSync } from 'node:fs'
import {
  lstat,
  mkdir,
  readFile,
  readlink,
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
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from 'vitest'

import type {
  AbsolutePath,
  FilesystemEntryIdentity,
  SkillName,
} from '@/shared/types'
import {
  toUnixTimestampMs,
  toAbsolutePath,
  toFileSizeBytes,
  toSkillName,
} from '@/shared/types'

import { filesystemIdentityFromStats } from './filesystemIdentity'
import type { MoveToTrashResult } from './trashService'

const missingDirectoryIdentity: FilesystemEntryIdentity = {
  kind: 'directory',
  dev: 1,
  ino: 1,
  size: toFileSizeBytes(96),
  ctimeMs: toUnixTimestampMs(1),
  mtimeMs: toUnixTimestampMs(1),
}

// sharedHome is stamped SYNCHRONOUSLY at module load so that the vi.mock
// factory below captures a defined value by the time `trashService` is
// imported. Previously this was `let sharedHome` seeded inside beforeAll,
// which raced with vitest's dynamic-import scheduling: on some orderings
// `trashService`'s top-level `TRASH_DIR = join(homedir(), '.agents', '.trash')`
// ran while sharedHome was still undefined and blew up inside `join`.
//
// `realpathSync` canonicalizes the tmp dir up-front: macOS reports
// `/var/folders/...` from `mkdtempSync` but `realpathSync` resolves it to
// `/private/var/...`, and `validatePath` (called inside trashService) uses
// `realpathSync` internally — without canonicalization every constructed
// path would appear to escape its declared base.
const sharedHome = realpathSync(mkdtempSync(join(tmpdir(), 'skills-trash-it-')))
const sharedSourceDir = join(sharedHome, '.agents', 'skills')
const sharedTrashDir = join(sharedHome, '.agents', '.trash')
const sharedAgentCursor = join(sharedHome, '.cursor', 'skills')
const sharedAgentClaude = join(sharedHome, '.claude', 'skills')

vi.mock('node:os', async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  const actual = await vi.importActual<typeof import('node:os')>('node:os')
  return {
    ...actual,
    homedir: () => sharedHome,
  }
})

// `../constants` (and therefore the AGENTS table) imports from the bare `'os'`
// specifier, not `'node:os'`. Without this second mock, AGENT paths still
// point at the developer's REAL `~/.claude/skills`, `~/.cursor/skills`, etc.
// at module-init time — meaning `scanLocalCopies` could never see the agent
// dirs we set up under `sharedHome` and the local-only flow would be
// untestable from this file. Mock both so both `homedir()` paths resolve
// here.
vi.mock('os', async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  const actual = await vi.importActual<typeof import('os')>('os')
  return {
    ...actual,
    homedir: () => sharedHome,
  }
})

// Import AFTER the mock registration so the module's top-level `homedir()` /
// `join(homedir(), '.agents', '.trash')` constants resolve to our tmp path.
const trashServicePromise = (async () => {
  const mod = await import('./trashService')
  return mod
})()

/**
 * Narrow a `MoveToTrashResult` to the `tombstoned` variant for the rest of the
 * caller's scope. This file exercises reviewed source-backed and local-only
 * delete paths, both of which produce `kind: 'tombstoned'`.
 *
 * @param result - Result returned by `moveToTrash` under test
 * @throws Error if the result is not a tombstoned variant
 * @example
 * const deleteResult = await moveToTrash(skillName, reviewedSkillPath)
 * assertTombstoned(deleteResult)
 * // deleteResult.tombstoneId is now type-safe to access
 */
function assertTombstoned(
  result: MoveToTrashResult,
): asserts result is Extract<MoveToTrashResult, { kind: 'tombstoned' }> {
  if (result.kind !== 'tombstoned') {
    throw new Error(`Expected tombstoned result, got kind=${result.kind}`)
  }
}

describe('trashService (integration)', () => {
  beforeAll(async () => {
    await mkdir(sharedSourceDir, { recursive: true })
    await mkdir(sharedAgentCursor, { recursive: true })
    await mkdir(sharedAgentClaude, { recursive: true })
  })

  afterAll(async () => {
    await rm(sharedHome, { recursive: true, force: true })
  })

  afterEach(async () => {
    const { __clearEvictTimersForTests } = await trashServicePromise
    __clearEvictTimersForTests()
    // Wipe trash between tests so collisions don't surface.
    await rm(sharedTrashDir, { recursive: true, force: true })
    // Reset source + agent dirs for a clean slate. Claude is needed for the
    // local-only tests; cursor is needed for the source-backed cascade tests.
    try {
      await rm(sharedSourceDir, { recursive: true, force: true })
      await rm(sharedAgentCursor, { recursive: true, force: true })
      await rm(sharedAgentClaude, { recursive: true, force: true })
    } catch {
      // ignore
    }
    await mkdir(sharedSourceDir, { recursive: true })
    await mkdir(sharedAgentCursor, { recursive: true })
    await mkdir(sharedAgentClaude, { recursive: true })
  })

  /**
   * Create a minimal source skill dir with SKILL.md so moveToTrash has something
   * tangible to rename.
   * @param skillName - Directory basename under SOURCE_DIR
   */
  async function makeSourceSkill(skillName: string): Promise<string> {
    const skillPath = join(sharedSourceDir, skillName)
    await mkdir(skillPath, { recursive: true })
    await writeFile(join(skillPath, 'SKILL.md'), `# ${skillName}\n`, 'utf-8')
    return skillPath
  }

  /**
   * Create an agent symlink pointing at the skill source. Used to validate
   * removed paths + restore rehydration.
   * @param skillName - Skill to symlink
   * @returns Absolute link path
   */
  async function makeAgentSymlink(skillName: string): Promise<string> {
    const linkPath = join(sharedAgentCursor, skillName)
    await symlink(join(sharedSourceDir, skillName), linkPath)
    return linkPath
  }

  /**
   * Create a local-only skill: a real (non-symlink) directory with SKILL.md
   * directly inside an agent dir (no `~/.agents/skills/<name>` source). Mirrors
   * the disk shape that triggered the original "Bulk delete failed - Deleted
   * 0 of 1 skill" bug for `architecture-decision-records`.
   * @param skillName - Directory basename
   * @param agentBaseDir - Absolute path to the agent's skills dir (e.g. sharedAgentClaude)
   * @returns Absolute folder path
   */
  async function makeLocalSkill(
    skillName: string,
    agentBaseDir: string,
  ): Promise<string> {
    const localPath = join(agentBaseDir, skillName)
    await mkdir(localPath, { recursive: true })
    await writeFile(join(localPath, 'SKILL.md'), `# ${skillName}\n`, 'utf-8')
    return localPath
  }

  /**
   * Call moveToTrash with the reviewed source path used by real renderer deletes.
   * @param moveToTrash - trashService function under test.
   * @param skillName - Source folder basename under the mocked SOURCE_DIR.
   * @returns moveToTrash result for the reviewed source row.
   * @example await moveReviewedSource(moveToTrash, 'task')
   */
  async function moveReviewedSource(
    moveToTrash: (
      skillName: SkillName,
      reviewedSkillPath: AbsolutePath,
      reviewedIdentity: ReturnType<typeof filesystemIdentityFromStats>,
    ) => Promise<MoveToTrashResult>,
    skillName: string,
  ): Promise<MoveToTrashResult> {
    const reviewedSkillPath = join(sharedSourceDir, skillName)
    return moveToTrash(
      toSkillName(skillName),
      toAbsolutePath(reviewedSkillPath),
      filesystemIdentityFromStats(await lstat(reviewedSkillPath)),
    )
  }

  /**
   * Call moveToTrash with a reviewed agent-local path instead of a source path.
   * @param moveToTrash - trashService function under test.
   * @param skillName - Local folder basename inside the agent skills directory.
   * @param agentBaseDir - Agent skills directory holding the local folder.
   * @returns moveToTrash result for the reviewed local row.
   * @example await moveReviewedLocal(moveToTrash, 'local-task', sharedAgentClaude)
   */
  async function moveReviewedLocal(
    moveToTrash: (
      skillName: SkillName,
      reviewedSkillPath: AbsolutePath,
      reviewedIdentity: ReturnType<typeof filesystemIdentityFromStats>,
    ) => Promise<MoveToTrashResult>,
    skillName: string,
    agentBaseDir: string,
  ): Promise<MoveToTrashResult> {
    const reviewedSkillPath = join(agentBaseDir, skillName)
    return moveToTrash(
      toSkillName(skillName),
      toAbsolutePath(reviewedSkillPath),
      filesystemIdentityFromStats(await lstat(reviewedSkillPath)),
    )
  }

  test('deletes a source skill with its agent symlink and brings both back on undo', async () => {
    // Arrange
    const { moveToTrash, restore } = await trashServicePromise

    const skillName = 'round-trip-skill'
    const sourcePath = await makeSourceSkill(skillName)
    const linkPath = await makeAgentSymlink(skillName)

    // Sanity preconditions.
    await stat(sourcePath)
    await stat(linkPath)

    // Act
    const deleteResult = await moveReviewedSource(moveToTrash, skillName)

    // Assert
    assertTombstoned(deleteResult)
    // With both `os` and `node:os` mocked, `AGENTS` paths resolve under
    // `sharedHome` so the cursor symlink we created above is actually
    // walked, recorded, and unlinked by the cascade. Only the cursor link
    // exists; other agent dirs are absent, so they add nothing to the list.
    expect(deleteResult.removed).toEqual([
      { path: sourcePath, kind: 'folder' },
      { path: linkPath, kind: 'symlink' },
    ])
    // Source is gone from SOURCE_DIR.
    await expect(stat(sourcePath)).rejects.toThrow()
    // Link was removed (or absent).
    await expect(stat(linkPath)).rejects.toThrow()
    // Trash entry exists with a manifest.
    const manifestPath = join(
      sharedTrashDir,
      deleteResult.tombstoneId,
      'manifest.json',
    )
    const manifestRaw = await readFile(manifestPath, 'utf-8')
    const manifest = JSON.parse(manifestRaw) as {
      schemaVersion: number
      kind: string
      skillName: string
    }
    expect(manifest.schemaVersion).toBe(2)
    expect(manifest.kind).toBe('source-backed')
    expect(manifest.skillName).toBe(skillName)

    // Restore it.
    const restoreResult = await restore(deleteResult.tombstoneId)
    expect(restoreResult).toEqual({ outcome: 'restored', notRestored: [] })
    // Source and link are back on disk.
    await stat(sourcePath)
    await expect(readlink(linkPath)).resolves.toBe(sourcePath)
  })

  test('deletes the exact reviewed source folder even when the SKILL.md name differs from its basename', async () => {
    const { moveToTrash } = await trashServicePromise

    // Arrange
    const metadataName = toSkillName('metadata-title-source')
    const folderName = 'folder-basename-source'
    const sourcePath = await makeSourceSkill(folderName)
    const decoyPath = await makeSourceSkill(metadataName)
    const folderLinkPath = join(sharedAgentCursor, folderName)
    const metadataLinkPath = join(sharedAgentCursor, metadataName)
    await writeFile(
      join(sourcePath, 'SKILL.md'),
      `name: ${metadataName}\n`,
      'utf-8',
    )
    await symlink(sourcePath, folderLinkPath)
    await symlink(sourcePath, metadataLinkPath)

    // Act
    const deleteResult = await moveToTrash(
      metadataName,
      toAbsolutePath(sourcePath),
      filesystemIdentityFromStats(await lstat(sourcePath)),
    )
    assertTombstoned(deleteResult)

    // Assert
    // One agent can hold two links to one skill, and neither path follows from
    // the skill name and the agent id alone.
    expect(deleteResult.removed).toEqual([
      { path: sourcePath, kind: 'folder' },
      { path: folderLinkPath, kind: 'symlink' },
      { path: metadataLinkPath, kind: 'symlink' },
    ])
    await expect(stat(sourcePath)).rejects.toThrow()
    await expect(lstat(folderLinkPath)).rejects.toThrow()
    await expect(lstat(metadataLinkPath)).rejects.toThrow()
    await expect(stat(decoyPath)).resolves.toBeDefined()
    const manifestRaw = await readFile(
      join(sharedTrashDir, deleteResult.tombstoneId, 'manifest.json'),
      'utf-8',
    )
    const manifest = JSON.parse(manifestRaw) as {
      skillName: string
      sourcePath: string
    }
    expect(manifest.skillName).toBe(metadataName)
    expect(manifest.sourcePath).toBe(sourcePath)
  })

  test('deletes a reviewed agent-local folder without touching a same-named source skill', async () => {
    const { moveToTrash } = await trashServicePromise

    // Arrange
    const skillName = 'local-source-decoy'
    const sourceDecoyPath = await makeSourceSkill(skillName)
    const localPath = await makeLocalSkill(skillName, sharedAgentClaude)

    // Act
    const deleteResult = await moveReviewedLocal(
      moveToTrash,
      skillName,
      sharedAgentClaude,
    )
    assertTombstoned(deleteResult)

    // Assert
    await expect(stat(sourceDecoyPath)).resolves.toBeDefined()
    await expect(stat(localPath)).rejects.toThrow()
    const manifestRaw = await readFile(
      join(sharedTrashDir, deleteResult.tombstoneId, 'manifest.json'),
      'utf-8',
    )
    const manifest = JSON.parse(manifestRaw) as {
      kind: string
      localCopies?: Array<{ agentId: string; linkPath: string }>
      sourcePath?: string
    }
    expect(manifest.kind).toBe('local-only')
    expect(manifest.sourcePath).toBeUndefined()
    expect(manifest.localCopies).toEqual([
      { agentId: 'claude-code', linkPath: localPath },
    ])
  })

  test('deletes a reviewed agent-local skill even when an unrelated agent root cannot be resolved', async () => {
    // Arrange — the reviewed skill lives under the cursor agent while the
    // claude agent root is a self-referential symlink loop: realpath fails
    // with ELOOP rather than ENOENT, an error that must be isolated to that
    // root instead of aborting the whole deletion review.
    const { moveToTrash } = await trashServicePromise
    const skillName = 'local-survives-unresolvable-root'
    const localPath = await makeLocalSkill(skillName, sharedAgentCursor)
    await rm(sharedAgentClaude, { recursive: true, force: true })
    await symlink(sharedAgentClaude, sharedAgentClaude)

    // Act
    const deleteResult = await moveReviewedLocal(
      moveToTrash,
      skillName,
      sharedAgentCursor,
    )

    // Assert — the review completes and the local folder is tombstoned:
    // an unrelated root that cannot be resolved simply cannot match, and a
    // hard failure there must never block a deletion whose own agent root
    // resolved correctly.
    assertTombstoned(deleteResult)
    await expect(stat(localPath)).rejects.toThrow()
  })

  test('refuses to delete a source folder that was replaced at the same path, keeping the replacement intact', async () => {
    const { moveToTrash } = await trashServicePromise

    // Arrange
    const skillName = 'source-same-path-replacement'
    const sourcePath = await makeSourceSkill(skillName)
    const reviewedIdentity = filesystemIdentityFromStats(
      await lstat(sourcePath),
    )
    await rm(sourcePath, { recursive: true, force: true })
    await mkdir(sourcePath, { recursive: true })
    await writeFile(join(sourcePath, 'SKILL.md'), '# replacement\n', 'utf-8')

    // Act + Assert
    await expect(
      moveToTrash(
        toSkillName(skillName),
        toAbsolutePath(sourcePath),
        reviewedIdentity,
      ),
    ).rejects.toMatchObject({ code: 'ESTALE' })
    await expect(readFile(join(sourcePath, 'SKILL.md'), 'utf-8')).resolves.toBe(
      '# replacement\n',
    )
    await expect(lstat(sharedTrashDir)).rejects.toThrow(/ENOENT/)
  })

  test('refuses to delete a local folder that was replaced at the same path, keeping the replacement intact', async () => {
    const { moveToTrash } = await trashServicePromise

    // Arrange
    const skillName = 'local-same-path-replacement'
    const localPath = await makeLocalSkill(skillName, sharedAgentClaude)
    const reviewedIdentity = filesystemIdentityFromStats(await lstat(localPath))
    await rm(localPath, { recursive: true, force: true })
    await mkdir(localPath, { recursive: true })
    await writeFile(join(localPath, 'SKILL.md'), '# replacement\n', 'utf-8')

    // Act + Assert
    await expect(
      moveToTrash(
        toSkillName(skillName),
        toAbsolutePath(localPath),
        reviewedIdentity,
      ),
    ).rejects.toMatchObject({ code: 'ESTALE' })
    await expect(readFile(join(localPath, 'SKILL.md'), 'utf-8')).resolves.toBe(
      '# replacement\n',
    )
    await expect(lstat(sharedTrashDir)).rejects.toThrow(/ENOENT/)
  })

  test('deletes only the reviewed agent local folder when another agent holds a same-named one', async () => {
    const { moveToTrash } = await trashServicePromise

    // Arrange
    const skillName = 'same-basename-local'
    const reviewedLocalPath = await makeLocalSkill(skillName, sharedAgentClaude)
    const siblingLocalPath = await makeLocalSkill(skillName, sharedAgentCursor)

    // Act
    const deleteResult = await moveReviewedLocal(
      moveToTrash,
      skillName,
      sharedAgentClaude,
    )

    // Assert
    assertTombstoned(deleteResult)
    expect(deleteResult.removed).toEqual([
      { path: reviewedLocalPath, kind: 'folder' },
    ])
    await expect(lstat(reviewedLocalPath)).rejects.toThrow(/ENOENT/)
    await expect(lstat(siblingLocalPath)).resolves.toBeDefined()
  })

  test('silently no-ops when evicting a tombstone that was already gone', async () => {
    // Arrange
    const { evict, tombstoneId } = await (async () => {
      const mod = await trashServicePromise
      const { tombstoneId: makeId } = await import('@/shared/types')
      return { evict: mod.evict, tombstoneId: makeId }
    })()

    // Act + Assert
    // No entry; evict should be a silent no-op.
    await expect(
      evict(tombstoneId('9999999999999-missing-00000000')),
    ).resolves.toBeUndefined()
  })

  test('fails undo with a corrupt-manifest error when the trash manifest is unreadable', async () => {
    // Arrange
    const { moveToTrash, restore } = await trashServicePromise

    const skillName = 'manifest-corrupt-skill'
    await makeSourceSkill(skillName)
    const result = await moveReviewedSource(moveToTrash, skillName)
    assertTombstoned(result)

    // Corrupt the manifest.
    const manifestPath = join(
      sharedTrashDir,
      result.tombstoneId,
      'manifest.json',
    )
    await writeFile(manifestPath, '{not json', 'utf-8')

    // Act
    const restoreResult = await restore(result.tombstoneId)

    // Assert
    expect(restoreResult.outcome).toBe('error')
    if (restoreResult.outcome === 'error') {
      // Assert on the stable sentinel code rather than regex-matching the
      // user-facing message — copy edits shouldn't break this test.
      expect(restoreResult.error.code).toBe('EMANIFEST_CORRUPT')
    }
  })

  test('refuses undo with a collision error when a new skill already sits at the original path', async () => {
    // Arrange
    const { moveToTrash, restore } = await trashServicePromise

    const skillName = 'collision-skill'
    const sourcePath = await makeSourceSkill(skillName)
    const result = await moveReviewedSource(moveToTrash, skillName)
    assertTombstoned(result)

    // Recreate something at the original source path to simulate a reinstall
    // before the user pressed undo.
    await mkdir(sourcePath, { recursive: true })
    await writeFile(join(sourcePath, 'DUPLICATE.md'), '# dup\n', 'utf-8')

    // Act
    const restoreResult = await restore(result.tombstoneId)

    // Assert
    expect(restoreResult.outcome).toBe('error')
    if (restoreResult.outcome === 'error') {
      expect(restoreResult.error.code).toBe('EEXIST')
    }
  })

  test('reports the skill as already changed when it exists in neither the source nor any agent', async () => {
    // Arrange
    const { moveToTrash } = await trashServicePromise
    // No source-skill, no agent copy: pure ghost — moveToTrash should reject
    // with "already deleted". The previous version of this test passed a fake
    // sourcePath; the new signature derives sourcePath from skillName itself,
    // so we just verify the missing-everywhere case still surfaces ENOENT.
    const skillName = 'ghost-skill'

    // Act + Assert
    await expect(
      moveToTrash(
        toSkillName(skillName),
        toAbsolutePath(join(sharedSourceDir, skillName)),
        missingDirectoryIdentity,
      ),
    ).rejects.toThrow(/already changed/i)
  })

  test('gives two skills deleted in the same millisecond distinct tombstone ids', async () => {
    // Arrange
    const { moveToTrash } = await trashServicePromise

    // Act
    const [a, b] = await Promise.all([
      (async () => {
        await makeSourceSkill('race-a')
        return moveReviewedSource(moveToTrash, 'race-a')
      })(),
      (async () => {
        await makeSourceSkill('race-b')
        return moveReviewedSource(moveToTrash, 'race-b')
      })(),
    ])

    // Assert
    assertTombstoned(a)
    assertTombstoned(b)
    expect(a.tombstoneId).not.toBe(b.tombstoneId)
  })

  test('sweeps every trash entry on startup regardless of age, so no lock record is held open by an unrestorable tombstone', async () => {
    // Arrange
    // The undo toast that paired with a tombstone is gone after a restart, so
    // a "recent" entry is no more restorable than an ancient one — and while
    // it sits here its lock record still counts as wanted.
    const { moveToTrash, startupCleanup } = await trashServicePromise

    const skillName = 'sweep-recent'
    await makeSourceSkill(skillName)
    const recent = await moveReviewedSource(moveToTrash, skillName)
    assertTombstoned(recent)

    // Planted ancient entry.
    // Its basename must still match the trash naming regex (digits-skill-hex8).
    const oldEntryName = '1-old-sweep-aaaaaaaa'
    const oldEntryDir = join(sharedTrashDir, oldEntryName)
    await mkdir(oldEntryDir, { recursive: true })
    await writeFile(join(oldEntryDir, 'manifest.json'), '{}', 'utf-8')

    // Act
    await startupCleanup()

    // Assert
    await expect(stat(oldEntryDir)).rejects.toThrow()
    await expect(
      stat(join(sharedTrashDir, recent.tombstoneId)),
    ).rejects.toThrow()
  })

  test('fails undo with a not-found error once the tombstone has been permanently evicted', async () => {
    // Arrange
    const { moveToTrash, evict, restore } = await trashServicePromise

    const skillName = 'evict-then-restore'
    await makeSourceSkill(skillName)
    const result = await moveReviewedSource(moveToTrash, skillName)
    assertTombstoned(result)
    await evict(result.tombstoneId)

    // Act
    const restoreResult = await restore(result.tombstoneId)

    // Assert
    expect(restoreResult.outcome).toBe('error')
    if (restoreResult.outcome === 'error') {
      // Stable syscall code rather than the message string.
      expect(restoreResult.error.code).toBe('ENOENT')
    }
  })

  test('records a well-formed source-backed manifest capturing the deleted skill identity', async () => {
    // Arrange
    // Limited check: we don't mock AGENTS, so the moveToTrash walk will iterate
    // the real AGENT_DEFINITIONS and compute linkPaths against ~/.agent/skills.
    // We don't assert exact content here; we only assert the manifest is a valid
    // object and the tombstoneId shape holds.
    const { moveToTrash } = await trashServicePromise

    const skillName = 'manifest-check'
    const sourcePath = await makeSourceSkill(skillName)

    // Act
    const result = await moveReviewedSource(moveToTrash, skillName)

    // Assert
    assertTombstoned(result)
    const manifestPath = join(
      sharedTrashDir,
      result.tombstoneId,
      'manifest.json',
    )
    const raw = await readFile(manifestPath, 'utf-8')
    const manifest = JSON.parse(raw) as {
      schemaVersion: number
      kind: string
      symlinks: unknown[]
      deletedAt: number
      skillName: string
      sourcePath: string
    }
    expect(manifest.schemaVersion).toBe(2)
    expect(manifest.kind).toBe('source-backed')
    expect(manifest.skillName).toBe(skillName)
    expect(manifest.sourcePath).toBe(sourcePath)
    expect(Array.isArray(manifest.symlinks)).toBe(true)
    expect(manifest.deletedAt).toBeGreaterThan(0)
  })

  test('stages the deleted source under a /source child of the trash entry, not at its root', async () => {
    // Arrange
    const { moveToTrash } = await trashServicePromise

    const skillName = 'nested-source'
    await makeSourceSkill(skillName)

    // Act
    const result = await moveReviewedSource(moveToTrash, skillName)

    // Assert
    assertTombstoned(result)
    // The moved source must live under entry/source.
    const trashSourceChild = join(
      sharedTrashDir,
      result.tombstoneId,
      'source',
      'SKILL.md',
    )
    const moved = await readFile(trashSourceChild, 'utf-8')
    expect(moved).toContain(skillName)
  })

  // ---------------------------------------------------------------------
  // Local-only skill tests (regression coverage for the bug where clicking
  // X on a skill that lived only inside an agent dir — no source — produced
  // "Bulk delete failed - Deleted 0 of 1 skill". The fix teaches moveToTrash
  // to detect that case via `scanLocalCopies`, stage each agent folder under
  // `<entryDir>/local-copies/<agentId>/`, and write a v2 local-only manifest
  // that `restore()` can put back agent-by-agent.)
  // ---------------------------------------------------------------------

  test('deletes a source-less skill that lives only inside one agent dir and stages a local-only manifest', async () => {
    // Arrange
    const { moveToTrash } = await trashServicePromise

    const skillName = 'architecture-decision-records'
    const localPath = await makeLocalSkill(skillName, sharedAgentClaude)
    // Sanity precondition: real folder, no source dir.
    await stat(localPath)
    await expect(stat(join(sharedSourceDir, skillName))).rejects.toThrow()

    // Act
    const deleteResult = await moveReviewedLocal(
      moveToTrash,
      skillName,
      sharedAgentClaude,
    )

    // Assert
    assertTombstoned(deleteResult)
    // A real folder, not a symlink: it held the skill's content.
    expect(deleteResult.removed).toEqual([{ path: localPath, kind: 'folder' }])

    // The agent folder is gone.
    await expect(stat(localPath)).rejects.toThrow()

    // The staged copy lives under <entryDir>/local-copies/<agentId>/SKILL.md.
    const stagedSkill = join(
      sharedTrashDir,
      deleteResult.tombstoneId,
      'local-copies',
      'claude-code',
      'SKILL.md',
    )
    const stagedContents = await readFile(stagedSkill, 'utf-8')
    expect(stagedContents).toContain(skillName)

    // Manifest is v2 local-only.
    const manifestPath = join(
      sharedTrashDir,
      deleteResult.tombstoneId,
      'manifest.json',
    )
    const manifest = JSON.parse(await readFile(manifestPath, 'utf-8')) as {
      schemaVersion: number
      kind: string
      skillName: string
      localCopies: Array<{ agentId: string; linkPath: string }>
    }
    expect(manifest.schemaVersion).toBe(2)
    expect(manifest.kind).toBe('local-only')
    expect(manifest.skillName).toBe(skillName)
    expect(manifest.localCopies).toHaveLength(1)
    expect(manifest.localCopies[0]?.agentId).toBe('claude-code')
    expect(manifest.localCopies[0]?.linkPath).toBe(localPath)
  })

  test('deletes a local-only skill and puts the folder back in its agent dir on undo', async () => {
    // Arrange
    const { moveToTrash, restore } = await trashServicePromise

    const skillName = 'local-round-trip'
    const localPath = await makeLocalSkill(skillName, sharedAgentClaude)

    // Act
    const deleteResult = await moveReviewedLocal(
      moveToTrash,
      skillName,
      sharedAgentClaude,
    )

    // Assert
    assertTombstoned(deleteResult)
    await expect(stat(localPath)).rejects.toThrow()

    const restoreResult = await restore(deleteResult.tombstoneId)
    expect(restoreResult).toEqual({ outcome: 'restored', notRestored: [] })

    // Folder is back at its original agent path with original contents.
    const restoredSkill = await readFile(join(localPath, 'SKILL.md'), 'utf-8')
    expect(restoredSkill).toContain(skillName)
    // No leftover source dir (local-only restore must not plant SOURCE_DIR/<name>).
    await expect(stat(join(sharedSourceDir, skillName))).rejects.toThrow()
    // Trash entry is gone.
    await expect(
      stat(join(sharedTrashDir, deleteResult.tombstoneId)),
    ).rejects.toThrow()
  })

  test('takes the source-backed path and leaves a stray same-named agent folder untouched', async () => {
    // Arrange
    // Disambiguates the dispatch in moveToTrash: if SOURCE_DIR/<name> exists,
    // we must NOT fall through to local-only even when an agent dir also has
    // a real folder by the same name (rare but possible, e.g. user manually
    // copied the source into an agent dir bypassing the symlink workflow).
    const { moveToTrash } = await trashServicePromise

    const skillName = 'mixed-state-skill'
    const sourcePath = await makeSourceSkill(skillName)
    // Plant a real folder under .claude/skills with the same name. The
    // source-backed cascade walks AGENTS but only touches *symlinks*, so this
    // local copy must be left alone untouched.
    const orphanLocal = await makeLocalSkill(skillName, sharedAgentClaude)

    // Act
    const deleteResult = await moveReviewedSource(moveToTrash, skillName)

    // Assert
    assertTombstoned(deleteResult)
    // Source went into trash entry under /source.
    await expect(stat(sourcePath)).rejects.toThrow()
    const stagedSource = join(
      sharedTrashDir,
      deleteResult.tombstoneId,
      'source',
      'SKILL.md',
    )
    expect((await readFile(stagedSource, 'utf-8')).length).toBeGreaterThan(0)

    // Manifest is source-backed (NOT local-only).
    const manifest = JSON.parse(
      await readFile(
        join(sharedTrashDir, deleteResult.tombstoneId, 'manifest.json'),
        'utf-8',
      ),
    ) as { kind: string }
    expect(manifest.kind).toBe('source-backed')

    // Orphan local folder under .claude is untouched — this matches the
    // documented "leave non-symlink dirs in agent dirs alone" invariant in
    // moveSourceBackedToTrash. The user can clean it up themselves later.
    await stat(orphanLocal)
  })

  test('source-backed delete skips same-name symlinks that point to another source', async () => {
    const { moveToTrash } = await trashServicePromise

    // Arrange
    const skillName = 'source-cascade-target-identity'
    const sourcePath = await makeSourceSkill(skillName)
    const otherSourcePath = await makeSourceSkill('other-cascade-owner')
    const cursorLinkPath = join(sharedAgentCursor, skillName)
    await symlink(otherSourcePath, cursorLinkPath)

    // Act
    const deleteResult = await moveReviewedSource(moveToTrash, skillName)
    assertTombstoned(deleteResult)

    // Assert
    expect(deleteResult.removed).toEqual([{ path: sourcePath, kind: 'folder' }])
    await expect(stat(sourcePath)).rejects.toThrow()
    await expect(stat(otherSourcePath)).resolves.toBeDefined()
    await expect(lstat(cursorLinkPath)).resolves.toBeDefined()
    expect(await readlink(cursorLinkPath)).toBe(otherSourcePath)
  })

  test('classifies a reviewed path through a symlinked agent parent as the canonical source skill', async () => {
    // Arrange — a symlinked agent directory aliases canonical storage: deleting
    // through the alias must take the source-backed path, not the divergent
    // local-only deletion path that skips journal reconciliation.
    const { moveToTrash } = await trashServicePromise
    const skillName = 'aliased-source-skill'
    await makeSourceSkill(skillName)
    await rm(sharedAgentClaude, { recursive: true, force: true })
    await symlink(sharedSourceDir, sharedAgentClaude)
    const aliasedReviewedPath = join(sharedAgentClaude, skillName)

    // Act
    const result = await moveToTrash(
      toSkillName(skillName),
      toAbsolutePath(aliasedReviewedPath),
      filesystemIdentityFromStats(await lstat(aliasedReviewedPath)),
    )

    // Assert — the manifest proves the canonical source flow was taken.
    assertTombstoned(result)
    const manifestRaw = await readFile(
      join(sharedTrashDir, result.tombstoneId, 'manifest.json'),
      'utf-8',
    )
    const manifest = JSON.parse(manifestRaw) as { kind: string }
    expect(manifest.kind).toBe('source-backed')
    // The list names the folder that is gone, not the alias on the card.
    expect(result.removed).toContainEqual({
      path: join(sharedSourceDir, skillName),
      kind: 'folder',
    })
    await expect(stat(join(sharedSourceDir, skillName))).rejects.toThrow()
  })

  test('regression: deletes an agent-only local folder instead of failing with "already deleted"', async () => {
    // Arrange
    // Direct repro of the user-reported bug. Pre-fix, the IPC handler called
    // moveToTrash with sourcePath = SOURCE_DIR/<name>, which didn't exist for
    // local-only skills, so the fs.stat probe failed with ENOENT and surfaced
    // "Skill not found (already deleted?)" even though the skill was clearly
    // present in .claude/skills. Post-fix, scanLocalCopies finds the agent
    // folder and dispatches to moveLocalOnlyToTrash.
    const { moveToTrash } = await trashServicePromise

    const skillName = 'regression-local-only'
    await makeLocalSkill(skillName, sharedAgentClaude)

    // Act + Assert
    await expect(
      moveReviewedLocal(moveToTrash, skillName, sharedAgentClaude),
    ).resolves.toMatchObject({
      removed: [{ path: join(sharedAgentClaude, skillName), kind: 'folder' }],
    })
  })
})

// Suppress the noisy void-readlink reference at module scope.
void readlink
