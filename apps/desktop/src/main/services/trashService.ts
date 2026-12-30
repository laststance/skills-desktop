import { randomBytes } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

import { match, P } from 'ts-pattern'
import type { z } from 'zod'

import {
  AGENTS,
  MANUAL_RECOVERY_MARKER,
  SOURCE_DIR,
  STAGED_ENTRY_PREFIX,
  TRASH_DIR,
} from '@/main/constants'
import { manifestSchema } from '@/main/ipc/ipc-schemas'
import { errorCode, isMissingPathError } from '@/main/utils/errorCode'
import { extractErrorMessage } from '@/main/utils/errors'
import { fsyncPath } from '@/main/utils/fsyncPath'
import { UNDO_WINDOW_MS } from '@/shared/constants'
import {
  toAbsolutePath,
  toIsoTimestamp,
  toSkillName,
  toUnixTimestampMs,
  tombstoneId,
} from '@/shared/types'
import type {
  AbsolutePath,
  AgentId,
  FailedEntry,
  FilesystemEntryIdentity,
  IsoTimestamp,
  RemovedEntry,
  RestoreDeletedSkillResult,
  RestoreDeletedSkillsResult,
  SkillName,
  TombstoneId,
  UnixTimestampMs,
} from '@/shared/types'

import {
  isReviewedEntryUnchanged,
  isSameFilesystemIdentity,
} from './filesystemIdentity'
import { getAllowedBases, validatePath } from './pathValidation'
import { type RawSymlinkTarget, toRawSymlinkTarget } from './rawSymlinkTarget'
import {
  queuePrune,
  resolveLockKeyForDirectory,
  runLockWrite,
} from './skillLockService'
import { toSkillFolderName } from './skillManager/skillLayout'
import { isValidSkillDir } from './skillValidation'
import { resolveRawSymlinkTarget } from './symlinkChecker'

/**
 * Stable error code for a manifest that cannot be parsed (bad JSON or fails
 * Zod). Lets tests assert on `error.code` instead of free-form message text.
 */
const ERR_MANIFEST_CORRUPT = 'EMANIFEST_CORRUPT'

/** Stable code for a quarantined cleanup candidate that could not be restored. */
const ERR_CLEANUP_RESTORE_FAILED = 'ECLEANUP_RESTORE_FAILED'

/** Stable code for an undo that arrives after the tombstone's eviction began. */
const ERR_UNDO_EXPIRED = 'EEXPIRED'

/**
 * Extra life of a tombstone after the deadline the renderer counts down to (ms),
 * so an Undo pressed in the last moment still finds its files. Must stay below
 * `LOCK_RESCAN_GRACE_MS`, which waits for the eviction before it rescans.
 */
const EVICT_GRACE_MS = 500

/** Concurrency bound for the startup cleanup sweep. */
const STARTUP_CLEANUP_CONCURRENCY = 4

/** Number of random bytes in the `rand8hex` suffix (4 bytes = 8 hex chars). */
const RAND_SUFFIX_BYTES = 4

/**
 * In-process map of scheduled evict timers. Keys are tombstone ids; values are
 * the NodeJS timer handle so explicit restore/evict can cancel the TTL timer.
 *
 * An entry in this map is also the claim on a tombstone: {@link evict} and
 * {@link restoreDeletedSkills} both take the timer out before their first
 * `await`, so only one of them ever works on the same files.
 * @example
 * evictTimers.set(id, setTimeout(() => evict(id), UNDO_WINDOW_MS + EVICT_GRACE_MS))
 */
const evictTimers = new Map<TombstoneId, NodeJS.Timeout>()

/**
 * Copy a recovery directory without overwriting anything already at destination.
 * @param source - Staged source directory to copy from.
 * @param destination - Destination that must be absent before the copy starts.
 * @returns Promise that resolves only when no destination entry was overwritten.
 * @example await copyDirectoryNoOverwrite('/trash/source', '/Users/me/.agents/skills/task')
 */
async function copyDirectoryNoOverwrite(
  source: AbsolutePath,
  destination: AbsolutePath,
): Promise<void> {
  await fs.cp(source, destination, {
    recursive: true,
    force: false,
    errorOnExist: true,
    verbatimSymlinks: true,
  })
}

/**
 * Restore a moved cleanup candidate without overwriting a recreated destination.
 * @param movedPath - Temporary same-directory path currently holding the entry.
 * @param destination - Original reviewed slot that must still be absent.
 * @returns Promise that resolves after the moved entry is restored and removed.
 * @example await restorePathNoOverwrite('/agent/task.cleanup-id', '/agent/task')
 */
async function restorePathNoOverwrite(
  movedPath: AbsolutePath,
  destination: AbsolutePath,
): Promise<void> {
  const stats = await fs.lstat(movedPath)

  if (stats.isSymbolicLink()) {
    const target = await fs.readlink(movedPath)
    await fs.symlink(target, destination)
    await fs.unlink(movedPath)
    return
  }

  if (stats.isDirectory()) {
    await copyDirectoryNoOverwrite(movedPath, destination)
    await fs.rm(movedPath, { recursive: true, force: true })
    return
  }

  if (stats.isFile()) {
    await fs.copyFile(movedPath, destination, constants.COPYFILE_EXCL)
    await fs.unlink(movedPath)
    return
  }

  throw new TrashError(
    `Cleanup stopped, but the moved entry type cannot be restored safely from ${movedPath}.`,
    'EINVAL',
  )
}

/**
 * Record of a symlink that existed before delete, used to rebuild the agent's
 * skills directory on undo.
 */
interface RecordedSymlink {
  agentId: AgentId
  linkPath: AbsolutePath
  target: RawSymlinkTarget
  /** Resolved target captured for orphan cleanup revalidation; not required in persisted manifests. */
  targetPath?: AbsolutePath
}

/**
 * Record of a real (non-symlink) skill folder under an agent dir that was
 * moved into the trash. Used for local-only skills (no `~/.agents/skills/<name>`
 * source exists; the skill lives directly in one or more agent directories).
 */
interface RecordedLocalCopy {
  agentId: AgentId
  linkPath: AbsolutePath
  /** Scan-time directory identity, used to reject same-path replacements. */
  filesystemIdentity?: FilesystemEntryIdentity
}

/**
 * Reviewed delete identity after path validation; keeps source-backed and
 * agent-local destructive flows separate so one cannot masquerade as the other.
 */
type DeleteIdentity =
  | {
      kind: 'source'
      filesystemSkillName: SkillName
      sourcePath: AbsolutePath
    }
  | {
      kind: 'agent-local'
      filesystemSkillName: SkillName
      reviewedLocalCopy: RecordedLocalCopy
    }

/**
 * Build a unique trash entry name from skillName + current clock + random suffix.
 * `rand8hex` prevents same-ms collisions on fast machines.
 * @param skillName - Validated skill name (no path separators)
 * @returns Entry basename safe to use under TRASH_DIR
 * @example buildEntryName('theme-generator') // '1729180800000-theme-generator-a1b2c3d4'
 */
function buildEntryName(skillName: SkillName): string {
  const deletedAtMs = Date.now()
  const randSuffix = randomBytes(RAND_SUFFIX_BYTES).toString('hex')
  return `${deletedAtMs}-${skillName}-${randSuffix}`
}

/**
 * Narrow a path basename back to a SkillName after IPC path validation supplied the parent.
 * @param absolutePath - Reviewed source or agent slot path.
 * @returns Basename safe for name-derived filesystem scans.
 * @example skillNameFromPathBasename('/Users/me/.agents/skills/folder-name')
 */
function skillNameFromPathBasename(absolutePath: AbsolutePath): SkillName {
  const name = basename(absolutePath)
  if (
    name.length === 0 ||
    name.includes('/') ||
    name.includes('\\') ||
    name.includes('\0')
  ) {
    throw new TrashError('Reviewed skill path has an invalid basename')
  }
  return toSkillName(name)
}

/**
 * Resolve a reviewed renderer path into the filesystem identity used for deletion.
 * @param reviewedSkillPath - Source or local folder path from the reviewed row.
 * @returns Reviewed filesystem identity for the exact destructive flow.
 * @example resolveDeleteIdentity('/Users/me/.agents/skills/folder-basename')
 */
async function resolveDeleteIdentity(
  reviewedSkillPath: AbsolutePath,
): Promise<DeleteIdentity> {
  const normalizedPath = toAbsolutePath(resolve(reviewedSkillPath))
  const classifySource = (): DeleteIdentity => {
    // A symlinked agent directory can alias canonical storage. Classify by the
    // physical parent and use the canonical spelling so recovery serialization
    // and path validation protect the same directory the journal names.
    const sourcePath = toAbsolutePath(
      join(SOURCE_DIR, basename(normalizedPath)),
    )
    validatePath(sourcePath, [SOURCE_DIR])
    return {
      kind: 'source',
      filesystemSkillName: skillNameFromPathBasename(sourcePath),
      sourcePath,
    }
  }
  // A lexically canonical path needs no physical proof: the canonical spelling
  // is the reviewed path itself, and the source flow is always the serialized
  // one. Aliasing only endangers paths spelled OUTSIDE canonical storage.
  if (dirname(normalizedPath) === resolve(SOURCE_DIR)) {
    return classifySource()
  }
  // Physical identity must be established, not guessed, for any non-canonical
  // spelling: an I/O error resolving a parent is fail-closed because a lexical
  // fallback can authorize the agent-local flow for what is really canonical
  // storage. Only confirmed-absent roots are skipped as candidates.
  const physicalPath = async (
    path: AbsolutePath,
  ): Promise<AbsolutePath | undefined> => {
    try {
      return toAbsolutePath(resolve(await fs.realpath(path)))
    } catch (error) {
      // isMissingPathError(error) is boolean.
      return match(isMissingPathError(error))
        .with(true, () => undefined)
        .with(false, () => {
          /* v8 ignore next -- a non-ENOENT realpath failure is a kernel-level I/O fault (EACCES on a system root, EIO); the isolated agent-root catch below is separately tested, while the reviewed-path and SOURCE_DIR comparisons are deliberately fail-closed */
          throw error
        })
        .exhaustive()
    }
  }
  const reviewedParent = await physicalPath(
    toAbsolutePath(dirname(normalizedPath)),
  )
  // reviewedParent is AbsolutePath | undefined.
  return match(reviewedParent)
    .with(undefined, async () => {
      throw new TrashError('Reviewed skill path parent does not exist')
    })
    .with(P.nonNullable, async (reviewedParent) => {
      const sourceParent = await physicalPath(SOURCE_DIR)
      if (sourceParent !== undefined && reviewedParent === sourceParent) {
        return classifySource()
      }

      const agent = (
        await Promise.all(
          AGENTS.map(async (agent) => ({
            agent,
            // A match requires positive physical proof, so an unrelated agent root
            // that cannot be resolved at all (EACCES, ENOENT) simply cannot match:
            // treating it as a non-candidate never widens authorization, while a
            // hard failure here would block deleting a reviewed path whose own
            // agent root resolved correctly.
            physicalParent: await physicalPath(agent.path).catch(
              (error: unknown) => {
                console.warn(
                  `trashService: could not resolve agent root ${agent.path}: ${extractErrorMessage(error)}`,
                )
                return undefined
              },
            ),
          })),
        )
      ).find(
        ({ physicalParent }) =>
          physicalParent !== undefined && reviewedParent === physicalParent,
      )?.agent
      // agent can be undefined.
      return match(agent)
        .returnType<DeleteIdentity>()
        .with(P.nonNullable, (agent) => {
          validatePath(normalizedPath, [agent.path])
          const filesystemSkillName = skillNameFromPathBasename(normalizedPath)
          return {
            kind: 'agent-local',
            filesystemSkillName,
            reviewedLocalCopy: {
              agentId: agent.id,
              linkPath: normalizedPath,
            },
          }
        })
        .with(undefined, () => {
          throw new TrashError(
            'Reviewed skill path is outside known skill directories',
          )
        })
        .exhaustive()
    })
    .exhaustive()
}

/**
 * Revalidate a reviewed source/local skill folder before moving it to trash.
 * @param reviewedPath - Exact path displayed in the confirmation dialog.
 * @param reviewedIdentity - lstat identity captured when the row was scanned.
 * @returns Current stats when the same valid skill directory is still present.
 * @throws TrashError when the path changed, became invalid, or is not a directory.
 * @example await assertReviewedSkillDirectory('/Users/me/.agents/skills/task', identity)
 */
async function assertReviewedSkillDirectory(
  reviewedPath: AbsolutePath,
  reviewedIdentity: FilesystemEntryIdentity,
): Promise<Stats> {
  let stats: Stats
  try {
    stats = await fs.lstat(reviewedPath)
  } catch (error) {
    const code = errorCode(error)
    throw new TrashError(
      code === 'ENOENT'
        ? 'Reviewed skill folder not found (already changed?)'
        : `Failed to inspect reviewed skill folder: ${extractErrorMessage(error)}`,
      code,
    )
  }

  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    throw new TrashError(
      'Reviewed skill path is no longer a real skill directory',
      'ESTALE',
    )
  }
  // Pre-staging gate: reject a same-path rm+mkdir replacement even when the
  // OS recycled the inode number (ext4/CI), which dev+ino alone would miss.
  // isReviewedEntryUnchanged() is boolean.
  return match(isReviewedEntryUnchanged(stats, reviewedIdentity))
    .with(false, async () => {
      throw new TrashError(
        'Reviewed skill folder changed since review',
        'ESTALE',
      )
    })
    .with(true, async () => {
      // await isValidSkillDir(reviewedPath) is boolean.
      return match(await isValidSkillDir(reviewedPath))
        .with(false, () => {
          throw new TrashError(
            'Reviewed skill directory is no longer a valid skill',
            'ESTALE',
          )
        })
        .with(true, () => stats)
        .exhaustive()
    })
    .exhaustive()
}

/**
 * Build a hidden sibling stage path so reviewed entries can be atomically renamed before copy/delete work.
 * @param reviewedPath - Original reviewed directory path.
 * @param label - Short operation label for diagnostics.
 * @returns Hidden path in the same parent directory as the reviewed entry.
 * @example buildSiblingStagePath('/Users/me/.agents/skills/task', 'trash')
 */
function buildSiblingStagePath(
  reviewedPath: AbsolutePath,
  label: string,
): AbsolutePath {
  const suffix = randomBytes(RAND_SUFFIX_BYTES).toString('hex')
  return toAbsolutePath(
    join(
      dirname(reviewedPath),
      `.${basename(reviewedPath)}.${label}-${suffix}`,
    ),
  )
}

/**
 * Verify a staged directory is still the entry the user reviewed before committing a destructive move.
 * @param stagedPath - Directory path after an atomic rename/quarantine step.
 * @param reviewedIdentity - Filesystem identity captured at review time.
 * @param staleMessage - Error shown when the staged entry is not the reviewed one.
 * @returns void after identity and directory-kind checks pass.
 * @example
 * await assertStagedReviewedDirectory('/tmp/.task.stage', reviewedIdentity, 'Reviewed skill folder changed since review')
 */
async function assertStagedReviewedDirectory(
  stagedPath: AbsolutePath,
  reviewedIdentity: FilesystemEntryIdentity,
  staleMessage: string,
): Promise<void> {
  const stagedStats = await fs.lstat(stagedPath)
  if (
    !stagedStats.isDirectory() ||
    stagedStats.isSymbolicLink() ||
    !isSameFilesystemIdentity(stagedStats, reviewedIdentity)
  ) {
    throw new TrashError(staleMessage, 'ESTALE')
  }
}

/**
 * Mark a trash entry as non-evictable because it contains manual recovery data.
 * @param entryDir - Trash entry directory that must survive TTL/startup cleanup.
 * @param reason - Human-readable recovery reason for operators and tests.
 * @returns true once the marker is on disk; false when it could not be written,
 * which is logged and leaves the entry open to the next startup sweep.
 * @example await markManualRecoveryEntry(entryDir, 'source rollback failed')
 */
async function markManualRecoveryEntry(
  entryDir: AbsolutePath,
  reason: string,
): Promise<boolean> {
  const markerPath = toAbsolutePath(join(entryDir, MANUAL_RECOVERY_MARKER))
  const body = `manual recovery required\nreason: ${reason}\nmarkedAt: ${new Date().toISOString()}\n`
  try {
    await fs.writeFile(markerPath, body, 'utf-8')
    // Flushed before the caller's publish rename, and the marker matters more
    // than the manifest does: losing these bytes while the rename lands leaves
    // a tombstone-named dir whose manifest still parses, so
    // {@link classifyEntryForSweep} answers 'sweep' and startup cleanup evicts
    // the only copy the marker existed to protect. A torn manifest only
    // downgrades the entry to 'unreadable-manifest', which is kept.
    await fsyncPath(markerPath)
    await fsyncPath(entryDir)
    return true
  } catch (error) {
    console.warn('trashService: failed to mark manual recovery entry', {
      entryDir,
      code: errorCode(error),
      message: extractErrorMessage(error),
    })
    return false
  }
}

/**
 * Publish a staged entry that holds the user's only remaining copy: mark it
 * terminal, then rename it under its real tombstone name. Runs on the two
 * source-backed failure arms, because {@link hasManualRecoveryMarker} and
 * {@link isManualRecoveryEntry} only ever look at published entry names.
 * @param stagingDir - Half-built entry under {@link STAGED_ENTRY_PREFIX}.
 * @param entryDir - Tombstone-named path to publish it as.
 * @param reason - Human-readable recovery reason for operators and tests.
 * @returns
 * - `entryDir` once the entry is published
 * - `stagingDir` when the rename failed — the data is still there, just not
 *   under a name the marker readers scan, and nothing sweeps staged names
 * @example await publishManualRecoveryEntry(stagingDir, entryDir, 'source rollback failed')
 */
async function publishManualRecoveryEntry(
  stagingDir: AbsolutePath,
  entryDir: AbsolutePath,
  reason: string,
): Promise<AbsolutePath> {
  await markManualRecoveryEntry(stagingDir, reason)
  try {
    await fs.rename(stagingDir, entryDir)
    // The rename is a metadata change in TRASH_DIR, so TRASH_DIR is what has
    // to be flushed for the published name to survive a power cut.
    await fsyncPath(TRASH_DIR)
    return entryDir
  } catch (publishError) {
    // Recoverable either way: the caller reports whichever path we return.
    console.error('trashService: failed to publish manual recovery entry', {
      stagingDir,
      entryDir,
      code: errorCode(publishError),
      message: extractErrorMessage(publishError),
    })
    return stagingDir
  }
}

/**
 * Persist a trash manifest durably, then publish the staged entry with one
 * atomic rename. Both trash paths call it as their last forward step; a
 * rejection means the entry never became a tombstone, so the caller's catch
 * owns the rollback and the staged dir is still whole when it runs. The
 * flushes make the tombstone survive a power cut, not just a process kill:
 * a kill leaves the page cache intact, a power cut does not.
 * @param manifest - v2 manifest for either trash kind.
 * @param stagingDir - Half-built entry under {@link STAGED_ENTRY_PREFIX}.
 * @param entryDir - Tombstone-named path to publish it as.
 * @returns Nothing. Throws the underlying fs error from either step.
 * @example await writeManifestThenPublish(manifest, stagingDir, entryDir)
 */
async function writeManifestThenPublish(
  manifest: z.infer<typeof manifestSchema>,
  stagingDir: AbsolutePath,
  entryDir: AbsolutePath,
): Promise<void> {
  // Derived, never passed in: the manifest has to land inside the very dir the
  // next line renames away, and a caller free to pass its own path is a caller
  // free to write it where the publish leaves it behind.
  const manifestPath = toAbsolutePath(join(stagingDir, 'manifest.json'))
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), 'utf-8')
  // Three flushes, none of them redundant: the file's bytes, the directory
  // entry that names it, and the parent that names the published entry. Skip
  // the middle one and a power cut can land the tombstone with the manifest
  // dirent missing from inside it -- the entry the rename promises, holding
  // nothing that says what it holds.
  await fsyncPath(manifestPath)
  await fsyncPath(stagingDir)
  // Rename is atomic, so a failure here leaves the staged entry intact rather
  // than a half-published tombstone.
  await fs.rename(stagingDir, entryDir)
  // Last step, and it must stay unable to reject: past the rename the tombstone
  // exists, so a throw here would run a rollback that assumes `stagingDir` is
  // still whole and would report a recovery path that no longer exists.
  // {@link fsyncPath} swallows its own failures for exactly this reason -- a
  // flush error only weakens the power-cut guarantee, it does not undo a delete
  // that worked. Do not make it propagate without moving this call out of the
  // caller's try.
  await fsyncPath(TRASH_DIR)
}

/**
 * Check whether startup cleanup must leave a trash entry for manual recovery.
 * @param entryDir - Trash entry directory under TRASH_DIR.
 * @returns true when the marker exists or cannot be checked safely.
 * @example await hasManualRecoveryMarker('/Users/me/.agents/.trash/...')
 */
async function hasManualRecoveryMarker(
  entryDir: AbsolutePath,
): Promise<boolean> {
  try {
    await fs.access(join(entryDir, MANUAL_RECOVERY_MARKER))
    return true
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ENOENT') return false
    console.warn('trashService: manual recovery marker check failed', {
      entryDir,
      code,
      message: extractErrorMessage(error),
    })
    return true
  }
}

/**
 * Throw when something is at a path, also a dangling symlink.
 * @param path - Destination of a restore.
 * @throws TrashError `EEXIST` when the path is taken.
 * @example await assertPathIsFree('/Users/me/.agents/skills/task')
 */
async function assertPathIsFree(path: AbsolutePath): Promise<void> {
  try {
    await fs.lstat(path)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return
    throw error
  }
  throw new TrashError(`${path} already exists`, 'EEXIST')
}

/**
 * Restore a staged directory without letting same-device rename replace a recreated empty destination.
 * @param source - Staged directory that should be returned to the user-visible slot.
 * @param destination - Destination path that must still be absent when copied.
 * @returns Promise that resolves after source is removed only when the no-overwrite copy succeeds.
 * @example await moveDirectoryNoOverwrite('/tmp/staged', '/Users/me/.claude/skills/task')
 */
async function moveDirectoryNoOverwrite(
  source: AbsolutePath,
  destination: AbsolutePath,
): Promise<void> {
  await copyDirectoryNoOverwrite(source, destination)
  await fs.rm(source, { recursive: true, force: true })
}

/**
 * Put a deleted directory back for Undo, whole or not at all.
 * A rename does that in one step. Copying first and deleting the staged files
 * afterwards does not: a copy that stops leaves half a skill in the live folder,
 * and a delete that fails makes a finished restore look failed. An empty folder
 * that appears between the check and the rename gets replaced; it holds nothing.
 * @param source - Staged directory that should be returned to the user-visible slot.
 * @param destination - Path that must be free.
 * @returns Promise that resolves once the directory is at `destination`.
 * @throws When the path is taken or the move fails. `source` is then complete.
 * @example await undoDirectoryMove('/Users/me/.agents/.trash/1729-task/source', '/Users/me/.agents/skills/task')
 */
async function undoDirectoryMove(
  source: AbsolutePath,
  destination: AbsolutePath,
): Promise<void> {
  await assertPathIsFree(destination)
  // The skills folder itself can be gone when this was its last skill.
  await fs.mkdir(dirname(destination), { recursive: true })
  try {
    await fs.rename(source, destination)
    return
  } catch (error) {
    if (errorCode(error) !== 'EXDEV') throw error
  }

  // Another volume: copy under a hidden name first, so an unfinished copy never
  // looks like a skill, then rename it into place.
  const partialPath = buildSiblingStagePath(destination, 'undo')
  try {
    await copyDirectoryNoOverwrite(source, partialPath)
    await assertPathIsFree(destination)
    await fs.rename(partialPath, destination)
  } catch (error) {
    await removeLeftover(partialPath)
    throw error
  }
  await removeLeftover(source)
}

/**
 * Delete files that a finished or stopped move no longer needs. The outcome of
 * the move is known by then, so a failure is logged and does not change it.
 * @param path - Copy that is not in use.
 * @example await removeLeftover('/Volumes/data/skills/.task.undo-1a2b3c4d')
 */
async function removeLeftover(path: AbsolutePath): Promise<void> {
  try {
    await fs.rm(path, { recursive: true, force: true })
  } catch (error) {
    console.warn('trashService: could not remove leftover files', {
      path,
      message: extractErrorMessage(error),
    })
  }
}

/**
 * Normalize a caught identity-validation error into a TrashError, reused by the staged-source and staged-local-copy revert paths so message/code shaping stays consistent.
 * @param error - The caught error (already a TrashError, or an unknown fs/identity error).
 * @param messagePrefix - Human prefix prepended when wrapping a non-TrashError.
 * @returns The error unchanged when it is already a TrashError; otherwise a new TrashError(`${messagePrefix}: <message>`, <code>).
 * @example
 * coerceTrashError(new Error('boom'), 'Failed to validate staged source')
 * // => TrashError('Failed to validate staged source: boom')
 */
function coerceTrashError(error: unknown, messagePrefix: string): TrashError {
  return error instanceof TrashError
    ? error
    : new TrashError(
        `${messagePrefix}: ${extractErrorMessage(error)}`,
        errorCode(error),
      )
}

/**
 * Where a failed source move left the user's only copy, and why it is stuck there.
 * Carries the location rather than a flag: the caller turns this into a
 * "preserved in <path>" hint, and a hint naming the wrong directory sends the
 * user hunting an empty path during a data-loss incident.
 */
type ManualRecoveryLocation =
  /** Inside `<stagingDir>/source`; `reason` becomes the published marker's text. */
  | { inEntry: true; reason: string }
  /** Beside the original path — nothing is published, so no marker to write. */
  | { strandedAt: AbsolutePath }

interface SourceMoveFailure {
  error: TrashError
  /** Absent when the original is back where it started — nothing to preserve. */
  manualRecovery?: ManualRecoveryLocation
}

/**
 * Move a source folder into a trash entry while preserving staged EXDEV recovery copies.
 * @param sourcePath - Reviewed skill source directory to move.
 * @param entrySourceDir - Destination `<stagingDir>/source` directory.
 * @returns
 * - `null` once the source sits inside the entry
 * - a failure object otherwise; its {@link ManualRecoveryLocation} names where
 *   the user's only copy ended up. The caller, not this function, appends the
 *   "preserved in <path>" hint — only it knows where the publish rename landed.
 * @example await moveSourceIntoTrashEntry('/Users/me/.agents/skills/x', '/Users/me/.agents/.trash/.staging-id/source')
 */
async function moveSourceIntoTrashEntry(
  sourcePath: AbsolutePath,
  entrySourceDir: AbsolutePath,
  reviewedIdentity: FilesystemEntryIdentity,
): Promise<SourceMoveFailure | null> {
  try {
    await fs.rename(sourcePath, entrySourceDir)
    try {
      await assertStagedReviewedDirectory(
        entrySourceDir,
        reviewedIdentity,
        'Reviewed skill folder changed since review',
      )
    } catch (identityError) {
      try {
        await moveDirectoryNoOverwrite(entrySourceDir, sourcePath)
      } catch {
        return {
          manualRecovery: {
            reason:
              'staged source validation failed and restoring the original path failed',
            inEntry: true,
          },
          error: coerceTrashError(
            identityError,
            'Failed to validate staged source',
          ),
        }
      }
      return {
        error: coerceTrashError(
          identityError,
          'Failed to validate staged source',
        ),
      }
    }
    return null
  } catch (error) {
    const code = errorCode(error)

    if (code === 'EXDEV') {
      let manualRecovery: ManualRecoveryLocation | undefined
      const siblingStagePath = buildSiblingStagePath(sourcePath, 'trash-source')
      try {
        // Cross-device fallback still starts with a same-directory rename, so
        // the original reviewed entry is isolated before any copy/remove work.
        await fs.rename(sourcePath, siblingStagePath)
        try {
          await assertStagedReviewedDirectory(
            siblingStagePath,
            reviewedIdentity,
            'Reviewed skill folder changed since review',
          )
        } catch (identityError) {
          await moveDirectoryNoOverwrite(siblingStagePath, sourcePath)
          return {
            error: coerceTrashError(
              identityError,
              'Failed to validate staged source',
            ),
          }
        }
        await copyDirectoryNoOverwrite(siblingStagePath, entrySourceDir)
        manualRecovery = {
          reason:
            'source EXDEV fallback copied to trash but removing original failed',
          inEntry: true,
        }
        await fs.rm(siblingStagePath, { recursive: true, force: true })
        return null
      } catch (fallbackError) {
        try {
          await fs.lstat(siblingStagePath)
          await moveDirectoryNoOverwrite(siblingStagePath, sourcePath)
        } catch (restoreError) {
          if (errorCode(restoreError) !== 'ENOENT') {
            // The sibling stage is the sole copy only when the copy into the
            // entry never ran, so `??=` leaves a completed entry copy in
            // place — that one is published, and the better thing to name.
            manualRecovery ??= { strandedAt: siblingStagePath }
          }
        }
        return {
          manualRecovery,
          error: new TrashError(
            `Failed to move source to trash (cross-device): ${extractErrorMessage(fallbackError)}`,
            errorCode(fallbackError),
          ),
        }
      }
    }

    if (code === 'ENOENT') {
      return {
        error: new TrashError('Skill not found (already deleted?)', code),
      }
    }

    return {
      error: new TrashError(
        `Failed to move source to trash: ${extractErrorMessage(error)}`,
        code,
      ),
    }
  }
}

/**
 * Best-effort re-create symlinks that were unlinked during `moveToTrash` when
 * the subsequent rename/copy failed. Keeps going on per-link errors and only
 * logs them — the caller is about to throw the original move error and we
 * must not mask it.
 * @param links - Symlinks recorded (and already removed) before the rename
 * @returns A sentence naming the links that are lost, for the error message, or
 * an empty string when every link is back.
 * @example
 * // Called when fs.rename(source, trashEntry) throws EACCES:
 * const lostLinks = await rollbackRemovedSymlinks(recordedSymlinks)
 */
async function rollbackRemovedSymlinks(
  links: RecordedSymlink[],
): Promise<string> {
  const lostPaths: AbsolutePath[] = []
  for (const link of links) {
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- intra-iteration dependent (mkdir parent before symlink); best-effort rollback over a growing set where parallelizing risks EMFILE.
      await fs.mkdir(dirname(link.linkPath), { recursive: true })
      await fs.symlink(link.target, link.linkPath)
    } catch (error) {
      console.warn('trashService: rollback symlink failed', {
        agentId: link.agentId,
        linkPath: link.linkPath,
        code: errorCode(error),
        message: extractErrorMessage(error),
      })
      lostPaths.push(link.linkPath)
    }
  }
  // lostPaths is AbsolutePath[].
  return match(lostPaths)
    .with([], () => '')
    .with(
      [P._, ...P.array()],
      () =>
        `; ${lostPaths.length} symlink${lostPaths.length === 1 ? '' : 's'} could not be put back: ${lostPaths.join(', ')}`,
    )
    .exhaustive()
}

/**
 * Best-effort rename each previously-moved local copy back to its original
 * agent linkPath. Mirrors `rollbackRemovedSymlinks` for the local-only flow.
 * Errors are logged per copy and the function never throws — the caller is
 * about to surface the original failure and that must not be masked.
 *
 * Returns the subset of copies that could NOT be restored. The caller MUST
 * use this list to decide whether the staged trash entry is still the only
 * surviving copy of the data: if any restore failed, the staged folder under
 * `<entryRoot>/local-copies/<agentId>/` is the user's only remaining copy and
 * `entryRoot` MUST NOT be deleted — publish it for manual recovery instead.
 * @param entryRoot - Entry root holding `local-copies/<agentId>/`. Always the
 * pre-publish staging dir today; the callers all run before the publish rename.
 * @param copies - Local copies that were moved during the failing forward pass
 * @returns The copies whose restore failed (empty array means full success)
 */
async function rollbackMovedLocalCopies(
  entryRoot: AbsolutePath,
  copies: RecordedLocalCopy[],
): Promise<RecordedLocalCopy[]> {
  const unrestoredCopies: RecordedLocalCopy[] = []
  for (const copy of copies) {
    const stagedPath = toAbsolutePath(
      join(entryRoot, 'local-copies', copy.agentId),
    )
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- intra-iteration dependent (mkdir parent then move into it); best-effort rollback accumulating unrestoredCopies, order- and fd-sensitive.
      await fs.mkdir(dirname(copy.linkPath), { recursive: true })
      await moveDirectoryNoOverwrite(stagedPath, copy.linkPath)
    } catch (error) {
      console.warn('trashService: rollback local copy failed', {
        agentId: copy.agentId,
        linkPath: copy.linkPath,
        code: errorCode(error),
        message: extractErrorMessage(error),
      })
      unrestoredCopies.push(copy)
    }
  }
  return unrestoredCopies
}

/**
 * Tombstoned result from source-backed or local-only delete.
 * The caller owns the undo window: nothing is erased until it passes the id to
 * {@link startUndoWindow}.
 * @example { kind: 'tombstoned', tombstoneId, removed: [{ path: '/Users/me/.agents/skills/task', kind: 'folder' }] }
 */
export type MoveToTrashResult = {
  kind: 'tombstoned'
  tombstoneId: TombstoneId
  /** Every path the delete took from its place, as recorded on disk. */
  removed: RemovedEntry[]
}

/**
 * Restore a moved cleanup candidate when post-rename validation finds stale state.
 * @param linkPath - Original agent slot reviewed before cleanup.
 * @param movedPath - Same-directory temporary path created during guarded commit.
 * @returns void after the moved entry is restored or a TrashError explains why it could not be.
 * @example
 * await restoreMovedCleanupCandidate('/agent/skill', '/agent/skill.cleanup-deadbeef')
 */
async function restoreMovedCleanupCandidate(
  linkPath: AbsolutePath,
  movedPath: AbsolutePath,
): Promise<void> {
  try {
    await fs.lstat(linkPath)
    throw new TrashError(
      `Cleanup stopped after the reviewed slot changed. Moved entry left at ${movedPath} because ${linkPath} is occupied.`,
      'ESTALE',
    )
  } catch (error) {
    if (error instanceof TrashError) throw error
    if (!isMissingPathError(error)) {
      throw new TrashError(
        `Cleanup stopped, but ${linkPath} could not be checked before restoring the moved entry: ${extractErrorMessage(error)}`,
        errorCode(error),
      )
    }
  }

  try {
    await restorePathNoOverwrite(movedPath, linkPath)
  } catch (error) {
    throw new TrashError(
      `Cleanup stopped, but the moved entry could not be restored at ${linkPath}: ${extractErrorMessage(error)}`,
      errorCode(error),
    )
  }
}

/**
 * Read and verify the exact reviewed symlink target at the destructive slot.
 * @param options - Reviewed link path, target path, and stale-target message.
 * @returns Raw and resolved target for the still-reviewed symlink.
 * @example
 * await readReviewedDanglingSymlink({ linkPath, targetPath, targetChangedMessage })
 */
export async function readReviewedDanglingSymlink(options: {
  linkPath: AbsolutePath
  targetPath: AbsolutePath
  targetChangedMessage: string
}): Promise<{ rawTarget: RawSymlinkTarget; resolvedTarget: AbsolutePath }> {
  let stats: Stats
  try {
    stats = await fs.lstat(options.linkPath)
  } catch (error) {
    if (isMissingPathError(error)) {
      throw new TrashError('Reviewed cleanup slot is already missing', 'ENOENT')
    }
    throw new TrashError(extractErrorMessage(error), errorCode(error))
  }

  if (!stats.isSymbolicLink()) {
    throw new TrashError(
      'Reviewed cleanup slot is no longer a symlink',
      'ESTALE',
    )
  }

  let rawTarget: RawSymlinkTarget
  try {
    rawTarget = toRawSymlinkTarget(await fs.readlink(options.linkPath))
  } catch (error) {
    // isMissingPathError(error) is boolean.
    return match(isMissingPathError(error))
      .with(true, () => {
        throw new TrashError(
          'Reviewed cleanup slot is already missing',
          'ENOENT',
        )
      })
      .with(false, () => {
        throw new TrashError(
          'Reviewed cleanup slot is no longer a symlink',
          'ESTALE',
        )
      })
      .exhaustive()
  }

  const resolvedTarget = await resolveRawSymlinkTarget(
    options.linkPath,
    rawTarget,
  )
  if (resolve(resolvedTarget) !== resolve(options.targetPath)) {
    throw new TrashError(options.targetChangedMessage, 'ESTALE')
  }

  return { rawTarget, resolvedTarget }
}

/**
 * Compare paths by filesystem identity when possible, falling back to resolve().
 * @param leftPath - First path to compare.
 * @param rightPath - Second path to compare.
 * @returns true when both paths identify the same filesystem target.
 * @example await pathsReferenceSameTarget('/tmp/a-link-target', '/tmp/a')
 */
async function pathsReferenceSameTarget(
  leftPath: AbsolutePath,
  rightPath: AbsolutePath,
): Promise<boolean> {
  const normalizeForIdentity = async (
    path: AbsolutePath,
  ): Promise<AbsolutePath> => {
    try {
      return toAbsolutePath(await fs.realpath(path))
    } catch {
      return toAbsolutePath(resolve(path))
    }
  }

  return (
    (await normalizeForIdentity(leftPath)) ===
    (await normalizeForIdentity(rightPath))
  )
}

/**
 * Read and verify a source-backed agent symlink still points to the source.
 * @param linkPath - Candidate agent symlink path.
 * @param sourcePath - Source skill directory being moved to trash.
 * @returns Raw and resolved target for manifest recording.
 * @example await readReviewedSourceSymlink(linkPath, sourcePath)
 */
async function readReviewedSourceSymlink(
  linkPath: AbsolutePath,
  sourcePath: AbsolutePath,
): Promise<{ rawTarget: RawSymlinkTarget; resolvedTarget: AbsolutePath }> {
  let stats: Stats
  try {
    stats = await fs.lstat(linkPath)
  } catch (error) {
    // isMissingPathError(error) is boolean.
    return match(isMissingPathError(error))
      .with(true, () => {
        throw new TrashError(
          'Source-backed agent symlink is already missing',
          'ENOENT',
        )
      })
      .with(false, () => {
        throw new TrashError(extractErrorMessage(error), errorCode(error))
      })
      .exhaustive()
  }

  if (!stats.isSymbolicLink()) {
    throw new TrashError(
      'Source-backed agent slot is no longer a symlink',
      'ESTALE',
    )
  }

  let rawTarget: RawSymlinkTarget
  try {
    rawTarget = toRawSymlinkTarget(await fs.readlink(linkPath))
  } catch (error) {
    // isMissingPathError(error) is boolean.
    return match(isMissingPathError(error))
      .with(true, () => {
        throw new TrashError(
          'Source-backed agent symlink is already missing',
          'ENOENT',
        )
      })
      .with(false, () => {
        throw new TrashError(
          'Source-backed agent slot is no longer a symlink',
          'ESTALE',
        )
      })
      .exhaustive()
  }

  const resolvedTarget = await resolveRawSymlinkTarget(linkPath, rawTarget)
  // pathsReferenceSameTarget() is boolean.
  return match(await pathsReferenceSameTarget(resolvedTarget, sourcePath))
    .with(false, () => {
      throw new TrashError(
        'Source-backed agent symlink no longer points to the source being deleted',
        'ESTALE',
      )
    })
    .with(true, () => ({ rawTarget, resolvedTarget }))
    .exhaustive()
}

/**
 * Quarantine, revalidate, then unlink one source-owned agent symlink.
 * @param linkPath - Candidate symlink path under an agent skills directory.
 * @param sourcePath - Source directory whose matching symlinks may be removed.
 * @returns Missing status or the raw target removed for manifest restore.
 * @example await unlinkReviewedSourceSymlink(linkPath, sourcePath)
 */
async function unlinkReviewedSourceSymlink(
  linkPath: AbsolutePath,
  sourcePath: AbsolutePath,
): Promise<'missing' | { outcome: 'unlinked'; target: RawSymlinkTarget }> {
  try {
    await readReviewedSourceSymlink(linkPath, sourcePath)
  } catch (error) {
    if (isMissingPathError(error)) return 'missing'
    throw error
  }

  const movedPath = toAbsolutePath(
    `${linkPath}.cleanup-${randomBytes(4).toString('hex')}`,
  )

  try {
    await fs.rename(linkPath, movedPath)
  } catch (error) {
    if (isMissingPathError(error)) return 'missing'
    throw new TrashError(extractErrorMessage(error), errorCode(error))
  }

  try {
    const movedReviewed = await readReviewedSourceSymlink(movedPath, sourcePath)
    await fs.unlink(movedPath)
    return { outcome: 'unlinked', target: movedReviewed.rawTarget }
  } catch (error) {
    try {
      await restoreMovedCleanupCandidate(linkPath, movedPath)
    } catch (restoreError) {
      throw new TrashError(
        extractErrorMessage(restoreError),
        ERR_CLEANUP_RESTORE_FAILED,
      )
    }
    throw error
  }
}

/**
 * Assert the reviewed symlink target is still absent and cleanup-safe.
 * @param resolvedTarget - Absolute target path resolved from the reviewed symlink.
 * @param targetExistsMessage - Stale message when the source target reappears.
 * @param targetProbePrefix - Prefix for non-missing probe failures.
 * @returns void when the target remains missing.
 * @example
 * await assertReviewedTargetMissing('/Users/me/.agents/skills/task', 'Target exists', 'Cannot verify target')
 */
export async function assertReviewedTargetMissing(
  resolvedTarget: AbsolutePath,
  targetExistsMessage: string,
  targetProbePrefix: string,
): Promise<void> {
  try {
    await fs.access(resolvedTarget)
    throw new TrashError(targetExistsMessage, 'ESTALE')
  } catch (error) {
    if (error instanceof TrashError) throw error
    if (!isMissingPathError(error)) {
      throw new TrashError(
        `${targetProbePrefix}: ${extractErrorMessage(error)}`,
        errorCode(error),
      )
    }
  }
}

/**
 * Commit cleanup by moving the candidate, validating the moved entry, then unlinking it.
 * @param options - Reviewed path and target messages for final validation.
 * @returns `unlinked` after the moved, verified symlink is removed, or `missing`
 * when something else removed it first.
 * @example
 * await commitReviewedDanglingSymlink({ linkPath, targetPath, targetChangedMessage, targetExistsMessage, targetProbePrefix })
 */
export async function commitReviewedDanglingSymlink(options: {
  linkPath: AbsolutePath
  targetPath: AbsolutePath
  targetChangedMessage: string
  targetExistsMessage: string
  targetProbePrefix: string
}): Promise<'missing' | 'unlinked'> {
  const movedPath = toAbsolutePath(
    `${options.linkPath}.cleanup-${randomBytes(4).toString('hex')}`,
  )

  try {
    await fs.rename(options.linkPath, movedPath)
  } catch (error) {
    // Gone between the last check and the rename: nothing was removed by us.
    if (isMissingPathError(error)) return 'missing'
    throw new TrashError(extractErrorMessage(error), errorCode(error))
  }

  try {
    const movedReviewed = await readReviewedDanglingSymlink({
      linkPath: movedPath,
      targetPath: options.targetPath,
      targetChangedMessage: options.targetChangedMessage,
    })
    await assertReviewedTargetMissing(
      movedReviewed.resolvedTarget,
      options.targetExistsMessage,
      options.targetProbePrefix,
    )
    await fs.unlink(movedPath)
    return 'unlinked'
  } catch (error) {
    await restoreMovedCleanupCandidate(options.linkPath, movedPath)
    throw error
  }
}

/**
 * Revalidate and unlink one reviewed dangling symlink while protecting same-path replacements.
 * @param options - Exact reviewed path/target plus messages for stale-target cases.
 * @returns `missing` when the slot was already gone; otherwise `unlinked`.
 * @example
 * await unlinkReviewedDanglingSymlink({ linkPath, targetPath, targetChangedMessage, targetExistsMessage, targetProbePrefix })
 */
export async function unlinkReviewedDanglingSymlink(options: {
  linkPath: AbsolutePath
  targetPath: AbsolutePath
  targetChangedMessage: string
  targetExistsMessage: string
  targetProbePrefix: string
  beforeTargetProbe?: () => Promise<void>
}): Promise<'missing' | 'unlinked'> {
  try {
    // react-doctor-disable-next-line react-doctor/async-parallel -- deliberate ordered race-detection sequence (read, probe, assert-missing, re-read, re-assert, commit); the second read/assert catch concurrent slot/target changes, so they are order- and data-dependent.
    const reviewed = await readReviewedDanglingSymlink(options)

    await options.beforeTargetProbe?.()

    await assertReviewedTargetMissing(
      reviewed.resolvedTarget,
      options.targetExistsMessage,
      options.targetProbePrefix,
    )

    const finalReviewed = await readReviewedDanglingSymlink(options)
    await assertReviewedTargetMissing(
      finalReviewed.resolvedTarget,
      options.targetExistsMessage,
      options.targetProbePrefix,
    )

    return await commitReviewedDanglingSymlink(options)
  } catch (error) {
    // isMissingPathError(error) is boolean.
    return match(isMissingPathError(error))
      .returnType<'missing' | 'unlinked'>()
      .with(true, () => 'missing')
      .with(false, () => {
        if (error instanceof TrashError) throw error
        const code = errorCode(error)
        // A concurrent folder replacement should never be moved or removed.
        if (code === 'EISDIR' || code === 'EPERM' || code === 'EINVAL') {
          throw new TrashError(
            'Reviewed cleanup slot is no longer a symlink',
            'ESTALE',
          )
        }
        throw new TrashError(extractErrorMessage(error), code)
      })
      .exhaustive()
  }
}

/**
 * Move a skill into the on-disk trash. The skill may be in one of two states:
 *
 * - **source-backed** (`kind: 'tombstoned'`): `~/.agents/skills/<name>` exists;
 *   agent entries are symlinks pointing at it. Move source + unlink every
 *   symlink. Writes a v2 manifest, supports undo.
 * - **local-only** (`kind: 'tombstoned'`): no source dir; one or more agents
 *   hold the skill as a real folder. Move every real folder into
 *   `<entryDir>/local-copies/<agentId>/`. Writes a v2 manifest, supports undo.
 *
 * It starts no timer. The caller passes every tombstone of its batch to
 * {@link startUndoWindow}; without that the entry stays until the next launch.
 *
 * Orphan symlink cleanup is intentionally outside this function and uses exact
 * reviewed link+target records, not a source/local delete path.
 *
 * @param skillName - Display skill name selected in the UI.
 * @param reviewedSkillPath - Mandatory reviewed source/local folder path.
 * @param reviewedIdentity - Directory identity captured when the row was reviewed.
 * @returns Tombstoned source-backed or local-only result.
 * @throws TrashError when the skill cannot be located in any form, or any
 *   filesystem op fails non-recoverably mid-move
 * @example
 * // source-backed
 * const result = await moveToTrash('theme-generator', reviewedPath, reviewedIdentity)
 * // { kind: 'tombstoned', tombstoneId: '1729...-theme-generator-a1b2c3d4', removed: [{ path: '/Users/me/.agents/skills/theme-generator', kind: 'folder' }, …] }
 * @example
 * // local-only (skill lives in ~/.claude/skills/architecture-decision-records)
 * const result = await moveToTrash('architecture-decision-records', localPath, reviewedIdentity)
 * // { kind: 'tombstoned', tombstoneId: '1729...-architecture-decision-records-...', removed: [{ path: '/Users/me/.claude/skills/architecture-decision-records', kind: 'folder' }] }
 */
export async function moveToTrash(
  skillName: SkillName,
  reviewedSkillPath: AbsolutePath,
  reviewedIdentity: FilesystemEntryIdentity,
): Promise<MoveToTrashResult> {
  // Destructive actions use the reviewed filesystem path when the renderer has
  // one; display metadata can differ from the source/slot folder basename.
  const deleteIdentity = await resolveDeleteIdentity(reviewedSkillPath)

  // deleteIdentity.kind is 'source' | 'agent-local'.
  return match(deleteIdentity)
    .with({ kind: 'agent-local' }, async (deleteIdentity) => {
      await assertReviewedSkillDirectory(
        deleteIdentity.reviewedLocalCopy.linkPath,
        reviewedIdentity,
      )
      // Local rows are reviewed one folder at a time; never sweep sibling agent
      // folders that merely share the same basename.
      return moveLocalOnlyToTrash(skillName, [
        {
          ...deleteIdentity.reviewedLocalCopy,
          filesystemIdentity: reviewedIdentity,
        },
      ])
    })
    .with({ kind: 'source' }, async (deleteIdentity) => {
      const { sourcePath } = deleteIdentity

      // Source-backed deletion can remove the canonical tree a pending publication
      // journal still needs for verification. Serialize with lock mutations so the
      // journal reconciles first, then revalidate the exact reviewed identity inside
      // that serialized operation before touching links or source bytes.
      return runLockWrite(async () => {
        await assertReviewedSkillDirectory(sourcePath, reviewedIdentity)
        return moveSourceBackedToTrash(skillName, sourcePath, reviewedIdentity)
      })
    })
    .exhaustive()
}

/**
 * Remove agent symlinks that still point at the reviewed source folder.
 * A failure puts every link removed so far back before it throws, so a delete
 * that stops here never leaves an agent without its link.
 * @param skillName - Display/metadata name reviewed by the user.
 * @param sourcePath - Reviewed source folder moved to the trash entry.
 * @returns Removed symlinks, for the manifest and the deleted items list.
 * @example await removeSourceBackedAgentSymlinks('metadata-title', '/Users/me/.agents/skills/folder-basename')
 */
async function removeSourceBackedAgentSymlinks(
  skillName: SkillName,
  sourcePath: AbsolutePath,
): Promise<RecordedSymlink[]> {
  const sourceFolderName = skillNameFromPathBasename(sourcePath)
  const candidateSlotNames = Array.from(new Set([sourceFolderName, skillName]))
  const recordedSymlinks: RecordedSymlink[] = []
  const processedLinkPaths = new Set<string>()

  for (const agent of AGENTS) {
    for (const slotName of candidateSlotNames) {
      const linkPath = toAbsolutePath(join(agent.path, slotName))
      if (processedLinkPaths.has(linkPath)) continue
      processedLinkPaths.add(linkPath)
      // Use getAllowedBases() — validatePath realpath-follows linkPath. A valid
      // source-backed symlink resolves into SOURCE_DIR, which isn't under the
      // individual agent.path. Restricting to [agent.path] alone would false-
      // positive every legitimate symlink and silently skip cascade cleanup.
      try {
        validatePath(linkPath, getAllowedBases())
      } catch {
        continue
      }

      let stats: Stats
      try {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- lstat drives a sequential cascade mutating shared recordedSymlinks and rolling back already-removed symlinks on failure; order is load-bearing.
        stats = await fs.lstat(linkPath)
      } catch (error) {
        // Link doesn't exist — roll forward.
        const code = errorCode(error)
        if (code === 'ENOENT') continue
        const lostLinks = await rollbackRemovedSymlinks(recordedSymlinks)
        throw new TrashError(
          `Failed to inspect symlink: ${extractErrorMessage(error)}${lostLinks}`,
          code,
        )
      }

      if (!stats.isSymbolicLink()) {
        // Local skills in agent dirs are unrelated to the source-backed delete.
        continue
      }

      let removal: 'missing' | { outcome: 'unlinked'; target: RawSymlinkTarget }
      try {
        removal = await unlinkReviewedSourceSymlink(linkPath, sourcePath)
      } catch (error) {
        const code = errorCode(error)
        if (code === 'ENOENT' || code === 'ESTALE') {
          // Stale/mismatched same-name links belong to another source or changed
          // after scan. Leave them for manual review instead of cascading.
          continue
        }
        const lostLinks = await rollbackRemovedSymlinks(recordedSymlinks)
        throw new TrashError(
          `Failed to remove symlinks: ${extractErrorMessage(error)}${lostLinks}`,
          code,
        )
      }
      if (removal === 'missing') continue
      recordedSymlinks.push({
        agentId: agent.id,
        linkPath: linkPath,
        target: removal.target,
      })
    }
  }

  return recordedSymlinks
}

/**
 * Source-backed path of `moveToTrash`. Walks agent dirs, removes symlinks,
 * renames the source dir into the entry, writes a v2 source-backed manifest.
 */
async function moveSourceBackedToTrash(
  skillName: SkillName,
  sourcePath: AbsolutePath,
  reviewedIdentity: FilesystemEntryIdentity,
): Promise<Extract<MoveToTrashResult, { kind: 'tombstoned' }>> {
  // fallow-ignore-next-line code-duplication
  const startTime = Date.now()
  await fs.mkdir(TRASH_DIR, { recursive: true, mode: 0o755 })

  const entryName = buildEntryName(skillName)
  const entryDir = toAbsolutePath(join(TRASH_DIR, entryName))
  // Everything below is assembled under a staged name and published with one
  // rename at the end. A kill before that rename leaves a directory no reader
  // parses as a tombstone, so the source waits there instead of being swept.
  const stagingDir = toAbsolutePath(
    join(TRASH_DIR, `${STAGED_ENTRY_PREFIX}${entryName}`),
  )
  const entrySourceDir = toAbsolutePath(join(stagingDir, 'source'))

  // Before the first link goes: a trash folder that cannot be created must stop
  // the delete while every agent still has its link.
  await fs.mkdir(stagingDir, { recursive: true })

  // Walk agents, collect + remove symlinks. Abort on non-ENOENT unlink failure.
  let recordedSymlinks: RecordedSymlink[]
  try {
    recordedSymlinks = await removeSourceBackedAgentSymlinks(
      skillName,
      sourcePath,
    )
  } catch (error) {
    // Nothing was staged yet, so the empty folder holds no user data.
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {
      // Staged cleanup is best-effort — caller already has the real error.
    })
    throw error
  }

  // Atomically move source → staged entry. On EXDEV, copy + remove.
  // If the move fails, the symlinks we already unlinked would otherwise be
  // lost. Best-effort re-create them before re-throwing so the user is not
  // left with a half-deleted skill (source still on disk but agents unlinked).
  const sourceMoveFailure = await moveSourceIntoTrashEntry(
    sourcePath,
    entrySourceDir,
    reviewedIdentity,
  )
  // sourceMoveFailure is SourceMoveFailure | null.
  return match(sourceMoveFailure)
    .returnType<Promise<Extract<MoveToTrashResult, { kind: 'tombstoned' }>>>()
    .with(P.nonNullable, async (sourceMoveFailure) => {
      // Rollback symlinks, but never delete an entry that now holds the only
      // surviving copy. Which path the hint names is decided here, not inside the
      // move: only this side knows where the publish rename landed, and a
      // data-loss message pointing at an empty path is worse than no path at all.
      const lostLinks = await rollbackRemovedSymlinks(recordedSymlinks)
      const { manualRecovery } = sourceMoveFailure
      if (manualRecovery !== undefined && 'inEntry' in manualRecovery) {
        // The copy sits in the staged entry, so publish it — marker readers only
        // ever scan published entry names.
        const recoveryDir = await publishManualRecoveryEntry(
          stagingDir,
          entryDir,
          manualRecovery.reason,
        )
        throw new TrashError(
          `${sourceMoveFailure.error.message}; source copy preserved in ${join(recoveryDir, 'source')}${lostLinks}`,
          sourceMoveFailure.error.code,
        )
      }
      /* v8 ignore next 3 -- best-effort cleanup: any fs.rm rejection (EPERM/EBUSY/EACCES — force only suppresses ENOENT) is intentionally swallowed by .catch, and no suite stages a writable-but-unremovable dir, so this recovery arm is unreachable under test */
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {
        // Staged cleanup is best-effort — caller already has the real error.
      })
      // manualRecovery is { strandedAt: AbsolutePath; } | undefined.
      return match(manualRecovery)
        .with(P.nonNullable, (manualRecovery) => {
          // Nothing publishable was ever built: the reviewed source is parked
          // beside its original path, so that is the path the user needs.
          throw new TrashError(
            `${sourceMoveFailure.error.message}; source preserved in ${manualRecovery.strandedAt}${lostLinks}`,
            sourceMoveFailure.error.code,
          )
        })
        .with(undefined, () => {
          if (lostLinks !== '') {
            throw new TrashError(
              `${sourceMoveFailure.error.message}${lostLinks}`,
              sourceMoveFailure.error.code,
            )
          }
          throw sourceMoveFailure.error
        })
        .exhaustive()
    })
    .with(null, async () => {
      // Write the manifest, then publish. Both run against the staged entry, so a
      // kill at any point up to the rename leaves the source parked under a name
      // startupCleanup skips and `restore` never sees — recoverable, never swept.
      // A *failure* still rolls back (source → original path, re-create symlinks,
      // drop the staged entry) rather than leaving the user half-deleted.
      const manifest = {
        schemaVersion: 2 as const,
        kind: 'source-backed' as const,
        deletedAt: Date.now(),
        skillName,
        sourcePath,
        symlinks: recordedSymlinks,
      }
      try {
        await writeManifestThenPublish(manifest, stagingDir, entryDir)
      } catch (entryPublishError) {
        const entryPublishCode = errorCode(entryPublishError)
        const entryPublishMessage = extractErrorMessage(entryPublishError)

        // Step 1: restore the source back without clobbering a recreated slot.
        let restoreSourceFailed = false
        try {
          await moveDirectoryNoOverwrite(entrySourceDir, sourcePath)
        } catch (restoreError) {
          restoreSourceFailed = true
          console.error(
            'trashService: entry publish rollback — failed to restore source',
            {
              skillName,
              entryName,
              code: errorCode(restoreError),
              message: extractErrorMessage(restoreError),
            },
          )
        }

        // Step 2: re-create the symlinks we removed. Best-effort; already logs per link.
        const lostLinks = await rollbackRemovedSymlinks(recordedSymlinks)

        // Step 3: drop only fully rolled-back entries. If source restore failed,
        // entrySourceDir is the manual recovery path and must survive this error —
        // publish it so the marker readers can find it under a tombstone name.
        let strandedSourceDir = entrySourceDir
        // restoreSourceFailed is boolean.
        await match(restoreSourceFailed)
          .with(false, async () => {
            /* v8 ignore next 3 -- best-effort cleanup: any fs.rm rejection (EPERM/EBUSY/EACCES — force only suppresses ENOENT) is intentionally swallowed by .catch, and no suite stages a writable-but-unremovable dir, so this recovery arm is unreachable under test */
            await fs
              .rm(stagingDir, { recursive: true, force: true })
              .catch(() => {
                // Staged cleanup is best-effort — caller already has the real error.
              })
          })
          .with(true, async () => {
            const recoveryDir = await publishManualRecoveryEntry(
              stagingDir,
              entryDir,
              'source entry publish rollback failed to restore original path',
            )
            strandedSourceDir = toAbsolutePath(join(recoveryDir, 'source'))
          })
          .exhaustive()

        // If we couldn't put the source back the user is in a broken state. Flag
        // it in the thrown error so the caller surfaces "manual recovery" to the UI.
        // restoreSourceFailed is boolean.
        const prefix = match(restoreSourceFailed)
          .with(
            true,
            () =>
              `Failed to finalize trash entry; source is stranded in ${strandedSourceDir}`,
          )
          .with(false, () => 'Failed to finalize trash entry')
          .exhaustive()
        throw new TrashError(
          `${prefix}: ${entryPublishMessage}${lostLinks}`,
          entryPublishCode,
        )
      }

      console.info('trashService: moveToTrash (source-backed)', {
        skillName,
        entryName,
        symlinkCount: recordedSymlinks.length,
        durationMs: Date.now() - startTime,
      })

      return {
        kind: 'tombstoned',
        tombstoneId: tombstoneId(entryName),
        removed: [
          { path: sourcePath, kind: 'folder' },
          ...recordedSymlinks.map(({ linkPath }): RemovedEntry => ({
            path: linkPath,
            kind: 'symlink',
          })),
        ],
      }
    })
    .exhaustive()
}

/**
 * Local-only path of `moveToTrash`. The skill exists only as real folders
 * inside one or more agent dirs (no `~/.agents/skills/<name>` source).
 *
 * Lifecycle (staged then published, mirroring {@link moveSourceBackedToTrash}):
 * 1. `mkdir(<stagingDir>/local-copies)` to host the staged folders.
 * 2. For each `RecordedLocalCopy`, `fs.rename(linkPath → <stagingDir>/local-copies/<agentId>)`.
 *    On EXDEV: cp + rm fallback. On per-copy failure: rollback (rename already-moved
 *    copies back to their linkPaths) before throwing.
 * 3. Write v2 local-only manifest, then `fs.rename(stagingDir → entryDir)` in the
 *    SAME try. Either the entry publishes whole or nothing parses as a tombstone.
 *    On failure: rollback all moved copies and drop the staged dir; if rollback
 *    could not restore them all, publish the staged dir for manual recovery.
 *
 * `removed` reports each copy as a `folder`: these held the skill's content,
 * unlike the links of a source-backed delete.
 */
async function moveLocalOnlyToTrash(
  skillName: SkillName,
  localCopies: RecordedLocalCopy[],
): Promise<Extract<MoveToTrashResult, { kind: 'tombstoned' }>> {
  // fallow-ignore-next-line code-duplication
  const startTime = Date.now()
  await fs.mkdir(TRASH_DIR, { recursive: true, mode: 0o755 })

  const entryName = buildEntryName(skillName)
  const entryDir = toAbsolutePath(join(TRASH_DIR, entryName))
  // Same staged-then-published shape as the source-backed twin: everything is
  // assembled under a name no reader parses as a tombstone, then one rename
  // publishes it. A kill before that rename leaves the copies waiting there
  // instead of half an entry the sweep would act on.
  const stagingDir = toAbsolutePath(
    join(TRASH_DIR, `${STAGED_ENTRY_PREFIX}${entryName}`),
  )
  const localCopiesRoot = toAbsolutePath(join(stagingDir, 'local-copies'))

  await fs.mkdir(localCopiesRoot, { recursive: true })

  // Move each agent's real folder into <stagingDir>/local-copies/<agentId>/.
  // Track successfully-moved copies so a mid-loop failure can be rolled back.
  const moved: RecordedLocalCopy[] = []
  for (const copy of localCopies) {
    const stagedPath = toAbsolutePath(join(localCopiesRoot, copy.agentId))
    /* v8 ignore start -- defense-in-depth: the sole caller moveToTrash always supplies a non-null filesystemIdentity, so this optional-field guard is unreachable via any public entry point */
    if (!copy.filesystemIdentity) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- sequential move loop accumulates the moved array and must rename already-moved copies back in order on failure (also an unreachable v8-ignored guard).
      const unrestoredCopies = await rollbackMovedLocalCopies(stagingDir, moved)
      // unrestoredCopies is RecordedLocalCopy[].
      await match(unrestoredCopies)
        .with([], async () => {
          await fs
            .rm(stagingDir, { recursive: true, force: true })
            .catch(() => {
              // best-effort cleanup
            })
        })
        .with([P._, ...P.array()], async () => {
          // Return discarded on purpose: this arm's throw names no path, so the
          // published location has no reader to hand it to.
          await publishManualRecoveryEntry(
            stagingDir,
            entryDir,
            'local-only rollback left staged copies in trash',
          )
        })
        .exhaustive()
      throw new TrashError(
        'Reviewed local skill folder is missing filesystem identity',
        'ESTALE',
      )
    }
    /* v8 ignore stop */
    const reviewedFilesystemIdentity = copy.filesystemIdentity
    try {
      await fs.rename(copy.linkPath, stagedPath)
      moved.push(copy)
      await assertStagedReviewedDirectory(
        stagedPath,
        reviewedFilesystemIdentity,
        'Reviewed local skill folder changed since review',
      )
    } catch (error) {
      const code = errorCode(error)
      // EXDEV across volumes — fall back to cp + rm. ENOENT means the copy
      // disappeared mid-flight (race); skip and continue rather than abort.
      const recoveryOutcome = await match(code)
        .with('EXDEV', async () => {
          const siblingStagePath = buildSiblingStagePath(
            copy.linkPath,
            `trash-local-${copy.agentId}`,
          )
          let stagedCopyCreated = false
          // Whether the folder ever left its agent slot. The catch below needs
          // this to tell "still exactly where the user left it" apart from
          // "parked under a bookkeeping name", and only the forward path knows.
          let siblingStageCreated = false
          try {
            // Rename inside the original agent dir first; this binds the copy
            // to the reviewed identity before non-atomic cross-device copy.
            await fs.rename(copy.linkPath, siblingStagePath)
            siblingStageCreated = true
            try {
              await assertStagedReviewedDirectory(
                siblingStagePath,
                reviewedFilesystemIdentity,
                'Reviewed local skill folder changed since review',
              )
            } catch (identityError) {
              await moveDirectoryNoOverwrite(siblingStagePath, copy.linkPath)
              return {
                kind: 'fatal' as const,
                preserveStagedEntry: false,
                strandedAgentId: copy.agentId,
                error: coerceTrashError(
                  identityError,
                  `Failed to validate staged local copy (agent=${copy.agentId})`,
                ),
              }
            }
            await copyDirectoryNoOverwrite(siblingStagePath, stagedPath)
            stagedCopyCreated = true
            await fs.rm(siblingStagePath, { recursive: true, force: true })
            return { kind: 'moved' as const }
          } catch (fallbackError) {
            // Set only when the folder actually left its slot AND could not be
            // put back -- that is the one case where it sits beside its old
            // home under a bookkeeping name nothing else in this flow reports.
            // Reading it off the forward flag rather than off lstat's errno
            // matters: when the sibling rename is what failed, the folder never
            // moved, and lstat on a nonexistent child of an unsearchable agent
            // dir answers EACCES, not ENOENT -- which would name a path that
            // was never created while the folder sat untouched at linkPath.
            let strandedOriginalPath: AbsolutePath | null = null
            // siblingStageCreated is boolean.
            await match(siblingStageCreated)
              .with(true, async () => {
                try {
                  await moveDirectoryNoOverwrite(
                    siblingStagePath,
                    copy.linkPath,
                  )
                } catch (restoreError) {
                  // ENOENT means the staged folder is gone too, so there is
                  // nothing parked to send anyone to. Any other failure means it
                  // is still sitting there under the bookkeeping name. Reading
                  // this off the restore itself rather than a separate lstat
                  // probe closes the window where the answer changes in between.
                  if (errorCode(restoreError) !== 'ENOENT') {
                    strandedOriginalPath = siblingStagePath
                  }
                }
              })
              .with(false, async () => undefined)
              .exhaustive()
            // Two survivors, tracked apart on purpose: folding the failed
            // restore back into `stagedCopyCreated` would claim a copy reached
            // the staged entry when the copy step is exactly what failed, and
            // send the user to an empty trash entry while their folder sat at
            // siblingStagePath unnamed.
            //
            // The staged hint carries no path -- only the caller knows where
            // the publish rename landed, and it appends that. The stranded
            // original is publish-independent, so its path is named here, the
            // same split {@link ManualRecoveryLocation} draws for the
            // source-backed twin.
            // stagedCopyCreated is boolean.
            const stagedCopyHint = match(stagedCopyCreated)
              .with(
                true,
                () => '; staged copy preserved in trash for manual recovery',
              )
              .with(false, () => '')
              .exhaustive()
            const strandedOriginalHint = strandedOriginalPath
              ? `; original folder left at ${strandedOriginalPath}`
              : ''
            return {
              kind: 'fatal' as const,
              preserveStagedEntry: stagedCopyCreated,
              strandedAgentId: copy.agentId,
              error: new TrashError(
                `Failed to move local copy (cross-device, agent=${copy.agentId}): ${extractErrorMessage(fallbackError)}${stagedCopyHint}${strandedOriginalHint}`,
                errorCode(fallbackError),
              ),
            }
          }
        })
        .with('ENOENT', async () => ({ kind: 'race-skip' as const }))
        .otherwise(async () => ({
          kind: 'fatal' as const,
          preserveStagedEntry: false,
          strandedAgentId: copy.agentId,
          error: new TrashError(
            `Failed to move local copy (agent=${copy.agentId}): ${extractErrorMessage(error)}`,
            code,
          ),
        }))

      if (recoveryOutcome.kind === 'fatal') {
        const unrestoredCopies = await rollbackMovedLocalCopies(
          stagingDir,
          moved,
        )
        if (
          unrestoredCopies.length === 0 &&
          !recoveryOutcome.preserveStagedEntry
        ) {
          // All copies restored — safe to drop the staged entry dir.
          /* v8 ignore next 3 -- best-effort cleanup: any fs.rm rejection (EPERM/EBUSY/EACCES — force only suppresses ENOENT) is intentionally swallowed by .catch, and no suite stages a writable-but-unremovable dir, so this recovery arm is unreachable under test */
          await fs
            .rm(stagingDir, { recursive: true, force: true })
            .catch(() => {
              // best-effort cleanup
            })
          throw recoveryOutcome.error
        }
        // One or more copies could not be restored. The staged folder under
        // local-copies/<agentId>/ is the ONLY remaining copy of the user's
        // data, so publish it under the tombstone name the marker readers scan
        // and report whichever path it actually landed at.
        const recoveryDir = await publishManualRecoveryEntry(
          stagingDir,
          entryDir,
          'local-only EXDEV fallback or rollback left staged copies in trash',
        )
        const strandedAgents = Array.from(
          new Set([
            ...unrestoredCopies.map((copy) => copy.agentId),
            // recoveryOutcome.preserveStagedEntry is boolean.
            ...match(recoveryOutcome.preserveStagedEntry)
              .with(true, () => [recoveryOutcome.strandedAgentId])
              .with(false, () => [])
              .exhaustive(),
          ]),
        ).join(', ')
        throw new TrashError(
          `${recoveryOutcome.error.message}; local copy/copies stranded in ${join(recoveryDir, 'local-copies')} (agents: ${strandedAgents})`,
          recoveryOutcome.error.code,
        )
      }
      // recoveryOutcome.kind is 'moved' | 'race-skip'.
      match(recoveryOutcome.kind)
        .with('moved', () => {
          moved.push(copy)
        })
        .with('race-skip', () => undefined)
        .exhaustive()
      // race-skip: copy vanished, leave moved unchanged.
    }
  }

  // moved is RecordedLocalCopy[].
  return match(moved)
    .returnType<Promise<Extract<MoveToTrashResult, { kind: 'tombstoned' }>>>()
    .with([], async () => {
      // Every copy raced away — nothing to tombstone.
      /* v8 ignore next 3 -- best-effort cleanup: any fs.rm rejection (EPERM/EBUSY/EACCES — force only suppresses ENOENT) is intentionally swallowed by .catch, and no suite stages a writable-but-unremovable dir, so this recovery arm is unreachable under test */
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {
        // best-effort cleanup
      })
      throw new TrashError('Skill not found (already deleted?)', 'ENOENT')
    })
    .with([P._, ...P.array()], async (moved) => {
      const manifest = {
        schemaVersion: 2 as const,
        kind: 'local-only' as const,
        deletedAt: Date.now(),
        skillName,
        localCopies: moved.map(({ agentId, linkPath }) => ({
          agentId,
          linkPath,
        })),
      }
      try {
        await writeManifestThenPublish(manifest, stagingDir, entryDir)
      } catch (entryPublishError) {
        const entryPublishCode = errorCode(entryPublishError)
        const entryPublishMessage = extractErrorMessage(entryPublishError)

        const unrestoredCopies = await rollbackMovedLocalCopies(
          stagingDir,
          moved,
        )
        // unrestoredCopies is RecordedLocalCopy[].
        return await match(unrestoredCopies)
          .with([], async () => {
            // All copies restored — safe to drop the staged entry dir.
            /* v8 ignore next 3 -- best-effort cleanup: any fs.rm rejection (EPERM/EBUSY/EACCES — force only suppresses ENOENT) is intentionally swallowed by .catch, and no suite stages a writable-but-unremovable dir, so this recovery arm is unreachable under test */
            await fs
              .rm(stagingDir, { recursive: true, force: true })
              .catch(() => {
                // best-effort cleanup
              })
            throw new TrashError(
              `Failed to finalize trash entry: ${entryPublishMessage}`,
              entryPublishCode,
            )
          })
          .with([P._, ...P.array()], async () => {
            // Publish failed AND rollback could not restore every copy. The staged
            // folder is the ONLY remaining copy of the user's data, so publish it under
            // the tombstone name the marker readers scan and report where it landed.
            const recoveryDir = await publishManualRecoveryEntry(
              stagingDir,
              entryDir,
              'local-only manifest rollback left staged copies in trash',
            )
            const strandedAgents = unrestoredCopies
              .map((copy) => copy.agentId)
              .join(', ')
            throw new TrashError(
              `Failed to finalize trash entry: ${entryPublishMessage}; ${unrestoredCopies.length} local copy/copies stranded in ${join(recoveryDir, 'local-copies')} (agents: ${strandedAgents})`,
              entryPublishCode,
            )
          })
          .exhaustive()
      }

      console.info('trashService: moveToTrash (local-only)', {
        skillName,
        entryName,
        localCopyCount: moved.length,
        durationMs: Date.now() - startTime,
      })

      return {
        kind: 'tombstoned',
        tombstoneId: tombstoneId(entryName),
        removed: moved.map(({ linkPath }): RemovedEntry => ({
          path: linkPath,
          kind: 'folder',
        })),
      }
    })
    .exhaustive()
}

/**
 * Start the undo window of a finished bulk delete, for every skill at once.
 *
 * `moveToTrash` starts no timer itself: a batch deletes one skill after the
 * other, so timers per skill would erase the first ones while the toast still
 * counts down. The delete handler calls this once, after the last skill.
 * @param ids - Tombstones of the batch.
 * @returns The deadline the renderer counts down to. The files live slightly
 * longer, see {@link EVICT_GRACE_MS}.
 * @example startUndoWindow([tombstoneId('1729180800000-task-a1b2c3d4')]) // '2026-12-29T12:00:15.000Z'
 */
export function startUndoWindow(ids: readonly TombstoneId[]): IsoTimestamp {
  const expiresAtMs = Date.now() + UNDO_WINDOW_MS
  for (const id of ids) {
    evictTimers.set(
      id,
      setTimeout(() => {
        void evict(id)
      }, UNDO_WINDOW_MS + EVICT_GRACE_MS),
    )
  }
  return toIsoTimestamp(new Date(expiresAtMs).toISOString())
}

/**
 * Permanently remove a trash entry (TTL expiry or explicit evict).
 * Idempotent — calling evict twice is safe.
 * @param id - Tombstone id (already validated via Zod at IPC boundary)
 * @example evict(tombstoneId('1729180800000-task-a1b2c3d4'))
 */
export async function evict(id: TombstoneId): Promise<void> {
  const entryDir = toAbsolutePath(join(TRASH_DIR, id))
  cancelEvictTimer(id)

  // Read the manifest BEFORE the removal: it is the only record of which
  // source directory this tombstone owned, and fs.rm takes it with it.
  const lockKey = await readEvictedLockKey(entryDir)

  try {
    await fs.rm(entryDir, { recursive: true, force: true })
  } catch (error) {
    console.error('trashService: evict failed', {
      tombstoneId: id,
      code: errorCode(error),
      message: extractErrorMessage(error),
    })
    // The entry survives, so restore is still possible. Pruning its lock
    // record now would strand a skill the user can still bring back.
    return
  }

  // Deletion is final here, which is the first moment the lock record is
  // provably wrong. Queued, not awaited — nothing is listening to this timer.
  if (lockKey) queuePrune(lockKey)
}

/**
 * Read the lock key a tombstone owns, for the prune hook in {@link evict}.
 * Local-only tombstones return null: the skill never lived in the universal
 * source dir, so the CLI never tracked it.
 * @param entryDir - Trash entry directory about to be removed.
 * @returns Raw lock key, or null when there is nothing to prune.
 * @example await readEvictedLockKey('/Users/me/.agents/.trash/1729-task-abc12345')
 */
async function readEvictedLockKey(
  entryDir: AbsolutePath,
): Promise<SkillName | null> {
  let manifest: z.infer<typeof manifestSchema>
  try {
    const raw = await fs.readFile(join(entryDir, 'manifest.json'), 'utf-8')
    manifest = manifestSchema.parse(JSON.parse(raw))
  } catch {
    // Missing or corrupt manifest: the entry is still removed, just not pruned.
    return null
  }
  // manifest.kind is 'source-backed' | 'local-only'.
  return match(manifest)
    .with({ kind: 'local-only' }, () => null)
    .with({ kind: 'source-backed' }, async (manifest) => {
      // The manifest's `skillName` is the DISPLAY name from SKILL.md frontmatter,
      // which need not match either the directory or the lock key. The source
      // path's basename is the directory, which maps back to one lock key.
      return resolveLockKeyForDirectory(
        toSkillFolderName(basename(manifest.sourcePath)),
      )
    })
    .exhaustive()
}

/**
 * Undo one bulk delete, for the Undo button in the toast and in
 * `DeletedItemsDialog`.
 *
 * Three things can erase files while a restore runs, so the order matters:
 * 1. The eviction timers: every one is taken before the first `await`. An id
 *    without a timer is already being erased and answers with an error.
 * 2. A prune of the skill lock, which also deletes the skill folder: the whole
 *    batch runs inside `runLockWrite`, so no prune runs in between.
 * 3. The startup sweep after a quit: every entry is marked for manual recovery
 *    first. A restored entry is deleted with its marker, the others stay.
 * @param tombstoneIds - Every tombstone of the delete, in display order.
 * @returns One item per id, in the same order. A failure of one skill is an
 * `error` item and never rejects the call.
 * @throws When the lock queue cannot start. Nothing was touched, and the skills
 * get a new undo window.
 * @example
 * await restoreDeletedSkills([tombstoneId('1729180800000-task-a1b2c3d4')])
 * // { items: [{ tombstoneId: '1729…', result: { outcome: 'restored', notRestored: [] } }] }
 */
export async function restoreDeletedSkills(
  tombstoneIds: readonly TombstoneId[],
): Promise<RestoreDeletedSkillsResult> {
  const claimedIds = new Set(tombstoneIds.filter(cancelEvictTimer))
  const answer: Partial<RestoreDeletedSkillsResult> = {}
  try {
    await runLockWrite(async () => {
      answer.items = await restoreClaimedSkills(tombstoneIds, claimedIds)
    })
  } catch (error) {
    if (!answer.items) {
      startUndoWindow(Array.from(claimedIds))
      throw error
    }
    // The skills are back; only the lock check after them failed.
    console.error('trashService: lock check after undo failed', {
      message: extractErrorMessage(error),
    })
  }
  return { items: answer.items ?? [] }
}

/**
 * The part of {@link restoreDeletedSkills} that runs inside the lock queue.
 * @param tombstoneIds - Every requested tombstone, in answer order.
 * @param claimedIds - Those whose timer was still pending, so their files exist.
 * @returns One result per requested id. Never rejects.
 * @example await restoreClaimedSkills([id], new Set([id]))
 */
async function restoreClaimedSkills(
  tombstoneIds: readonly TombstoneId[],
  claimedIds: ReadonlySet<TombstoneId>,
): Promise<RestoreDeletedSkillsResult['items']> {
  const unmarkedIds = new Set<TombstoneId>()
  // Mark all before restoring any: a quit halfway must not cost the later ones.
  for (const id of claimedIds) {
    const isMarked = await markManualRecoveryEntry(
      toAbsolutePath(join(TRASH_DIR, id)),
      'undo started',
    )
    // isMarked is boolean.
    match(isMarked)
      .with(false, () => {
        unmarkedIds.add(id)
      })
      .with(true, () => undefined)
      .exhaustive()
  }

  const items: RestoreDeletedSkillsResult['items'] = []
  for (const id of tombstoneIds) {
    if (!claimedIds.has(id)) {
      items.push({
        tombstoneId: id,
        result: {
          outcome: 'error',
          error: { message: 'The undo time is over', code: ERR_UNDO_EXPIRED },
        },
      })
      continue
    }
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- serial restores keep results attributable to one skill and avoid racing two restores on one agent folder.
    const result = await restoreOrDescribe(id)
    // Without its marker the next launch sweeps the entry, so say so now.
    if (
      result.outcome === 'error' &&
      unmarkedIds.has(id) &&
      (await hasTrashEntry(id))
    ) {
      result.error.message += '. Copy the files before you quit the app'
    }
    items.push({ tombstoneId: id, result })
  }
  return items
}

/**
 * Check that a trash entry is still on disk.
 * @param id - Tombstone id.
 * @returns false when it is gone, so nobody is told to copy files out of it.
 * @example await hasTrashEntry(tombstoneId('1729180800000-task-a1b2c3d4'))
 */
async function hasTrashEntry(id: TombstoneId): Promise<boolean> {
  try {
    await fs.lstat(join(TRASH_DIR, id))
    return true
  } catch (error) {
    return errorCode(error) !== 'ENOENT'
  }
}

/**
 * Turn an unexpected throw of {@link restore} into that skill's own error item.
 * @param id - Claimed tombstone.
 * @returns The restore result, or an error that names where the files are.
 * @example await restoreOrDescribe(tombstoneId('1729180800000-task-a1b2c3d4'))
 */
async function restoreOrDescribe(
  id: TombstoneId,
): Promise<RestoreDeletedSkillResult> {
  try {
    return await restore(id)
  } catch (error) {
    return restoreFailure(
      toAbsolutePath(join(TRASH_DIR, id)),
      extractErrorMessage(error),
      errorCode(error),
    )
  }
}

/**
 * Build the error of a skill that did not come back, with the place of its files.
 * The dialog shows this sentence as it is, so it must never promise files that
 * are no longer there.
 * @param entryDir - Trash entry the restore worked on.
 * @param reason - Why the skill is not back, without a final period.
 * @param code - Stable code for tests and callers.
 * @returns An `error` result whose message ends with where the files are.
 * @example await restoreFailure(entryDir, 'A skill already exists at the original path', 'EEXIST')
 */
async function restoreFailure(
  entryDir: AbsolutePath,
  reason: string,
  code?: string,
): Promise<RestoreDeletedSkillResult> {
  // await hasTrashEntryPayload(entryDir) is boolean.
  const place = match(await hasTrashEntryPayload(entryDir))
    .with(true, () => `The files are in ${entryDir}`)
    .with(false, () => 'The files are gone')
    .exhaustive()
  return { outcome: 'error', error: { message: `${reason}. ${place}`, code } }
}

/**
 * Restore one tombstoned skill from the on-disk trash.
 * Callers outside this file use {@link restoreDeletedSkills}, which claims the
 * entry first.
 *
 * Preconditions checked in order (first failure is fatal for this item):
 * (a) Entry dir exists.
 * (b) Manifest readable + schema-valid (Zod).
 *
 * Then dispatched per `manifest.kind`:
 * - **source-backed**: source path must be inside SOURCE_DIR and free; rename
 *   source back; recreate symlinks per-record.
 * - **local-only**: rename each `local-copies/<agentId>/` back to its original
 *   linkPath.
 *
 * Links that cannot come back are listed in `notRestored` with a reason; the
 * operation is still `restored`, because the skill's files are back.
 *
 * @param id - Tombstone id (already validated)
 * @returns RestoreDeletedSkillResult (discriminated union on `outcome`)
 * @example
 * const result = await restore(tombstoneId('1729...'))
 * // { outcome: 'restored', notRestored: [] }
 */
export async function restore(
  id: TombstoneId,
): Promise<RestoreDeletedSkillResult> {
  const startTime = Date.now()
  const entryDir = toAbsolutePath(join(TRASH_DIR, id))
  const manifestPath = join(entryDir, 'manifest.json')

  // (a) Entry exists.
  try {
    await fs.stat(entryDir)
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ENOENT') {
      return {
        outcome: 'error',
        error: { message: 'Trash entry missing. The files are gone', code },
      }
    }
    return restoreFailure(entryDir, extractErrorMessage(error), code)
  }

  // (b) Manifest readable + parses.
  let manifest: z.infer<typeof manifestSchema>
  try {
    const raw = await fs.readFile(manifestPath, 'utf-8')
    const parsedJson: unknown = JSON.parse(raw)
    manifest = manifestSchema.parse(parsedJson)
  } catch {
    // Use a stable code so tests don't have to regex on the message text
    // (JSON.parse / Zod error codes are not stable across runtimes).
    return restoreFailure(
      entryDir,
      'Trash manifest corrupted',
      ERR_MANIFEST_CORRUPT,
    )
  }

  // Dispatch on manifest.kind. Both branches own their own cleanup + timer
  // cancellation so the wrapper stays a thin router.
  const result = await match(manifest)
    .with({ kind: 'source-backed' }, async (m) =>
      restoreSourceBacked(id, entryDir, m),
    )
    .with({ kind: 'local-only' }, async (m) =>
      restoreLocalOnly(id, entryDir, m),
    )
    .exhaustive()

  console.info('trashService: restore', {
    tombstoneId: id,
    kind: manifest.kind,
    durationMs: Date.now() - startTime,
  })

  return result
}

/**
 * Restore a source-backed tombstone: rename `<entryDir>/source` back to its
 * original `~/.agents/skills/<name>` path, then walk the manifest's recorded
 * symlinks and recreate each in its agent dir. A link that cannot come back is
 * listed with its reason but never aborts the operation.
 */
async function restoreSourceBacked(
  id: TombstoneId,
  entryDir: AbsolutePath,
  manifest: Extract<z.infer<typeof manifestSchema>, { kind: 'source-backed' }>,
): Promise<RestoreDeletedSkillResult> {
  const entrySourceDir = toAbsolutePath(join(entryDir, 'source'))

  // Validate sourcePath is within SOURCE_DIR specifically — skill sources
  // always live there. A tampered manifest could otherwise claim sourcePath
  // is in an agent dir and restore would happily plant the files there.
  // MUST run before the lstat probe below so a forged path like `/etc/...`
  // can't even trigger a filesystem existence check — defense in depth.
  try {
    validatePath(manifest.sourcePath, [SOURCE_DIR])
  } catch {
    return restoreFailure(entryDir, 'Invalid source path in manifest')
  }

  // Source path free? Use lstat so a dangling symlink still blocks restore.
  try {
    await fs.lstat(manifest.sourcePath)
    return await restoreFailure(
      entryDir,
      'A skill already exists at the original path',
      'EEXIST',
    )
  } catch (error) {
    const code = errorCode(error)
    if (code !== 'ENOENT') {
      return restoreFailure(entryDir, extractErrorMessage(error), code)
    }
    // ENOENT = free, proceed.
  }

  try {
    await undoDirectoryMove(entrySourceDir, toAbsolutePath(manifest.sourcePath))
  } catch (error) {
    return restoreFailure(
      entryDir,
      extractErrorMessage(error),
      errorCode(error),
    )
  }

  // Recreate symlinks per-record. Skip collisions or missing targets.
  const notRestored: FailedEntry[] = []
  for (const link of manifest.symlinks) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- serial link creation keeps each reason attributable to one link and never races two links on one agent folder.
    const skipReason = await restoreSymlink(link)
    // skipReason is string | null.
    match(skipReason)
      .with(P.nonNullable, (skipReason) => {
        notRestored.push({
          path: toAbsolutePath(link.linkPath),
          message: skipReason,
        })
      })
      .with(null, () => undefined)
      .exhaustive()
  }

  await finalizeRestore(id, entryDir)

  return { outcome: 'restored', notRestored }
}

/**
 * Check that a recorded entry belongs in an agent folder, against a manifest
 * that was tampered with. Only the folder around it is resolved: following the
 * entry would answer for the target of a link that is there now.
 * @param entryPath - `linkPath` from the manifest.
 * @param agentPath - Skills folder of the recorded agent.
 * @returns true when the entry sits inside the agent folder.
 * @example isInAgentFolder('/Users/me/.cursor/skills/task', '/Users/me/.cursor/skills') // true
 */
function isInAgentFolder(entryPath: string, agentPath: AbsolutePath): boolean {
  try {
    validatePath(dirname(resolve(entryPath)), [agentPath])
    return true
  } catch {
    return false
  }
}

/**
 * Check for a symlink that already leads to the restored skill, for example one
 * that another tool recreated during the countdown.
 * @param linkPath - Recorded path of the link.
 * @param target - Absolute path the recorded link pointed to.
 * @returns true when nothing has to be recreated.
 * @example await isLinkTo('/Users/me/.cursor/skills/task', '/Users/me/.agents/skills/task')
 */
async function isLinkTo(
  linkPath: AbsolutePath,
  target: AbsolutePath,
): Promise<boolean> {
  try {
    const currentTarget = toRawSymlinkTarget(await fs.readlink(linkPath))
    return (await resolveRawSymlinkTarget(linkPath, currentTarget)) === target
  } catch {
    // Not a symlink, or not readable: something else is there.
    return false
  }
}

/**
 * Recreate one recorded agent symlink after its skill folder is back.
 * @param link - Record from the manifest, which can be tampered with.
 * @returns null when the link is back, otherwise the reason for the user.
 * @example await restoreSymlink({ agentId: 'cursor', linkPath: '/Users/me/.cursor/skills/task', target: '/Users/me/.agents/skills/task' }) // null
 */
async function restoreSymlink(
  link: Extract<
    z.infer<typeof manifestSchema>,
    { kind: 'source-backed' }
  >['symlinks'][number],
): Promise<string | null> {
  const agent = AGENTS.find((a) => a.id === link.agentId)
  // agent can be undefined.
  return match(agent)
    .with(undefined, async () => 'This agent is no longer supported')
    .with(P.nonNullable, async (agent) => {
      // Re-validate linkPath against agent base (defense against tampered manifest).
      // isInAgentFolder(link.linkPath, agent.path) is boolean.
      return match(isInAgentFolder(link.linkPath, agent.path))
        .with(
          false,
          async () => 'The recorded path is outside the agent folder',
        )
        .with(true, async () => {
          // Ensure the parent exists before resolving relative targets. Devin-style
          // symlinked config parents need a real directory for realpath(dirname).
          try {
            await fs.mkdir(agent.path, { recursive: true })
          } catch (error) {
            return extractErrorMessage(error)
          }

          // Re-validate target stays inside SOURCE_DIR. Per-link resolver failures
          // skip the link instead of aborting after the source has already restored.
          let resolvedTarget: AbsolutePath
          try {
            resolvedTarget = await resolveRawSymlinkTarget(
              toAbsolutePath(link.linkPath),
              toRawSymlinkTarget(link.target),
            )
            validatePath(resolvedTarget, [SOURCE_DIR])
          } catch {
            return 'The recorded target is outside the shared skills folder'
          }
          // Target exists? Use the already-resolved absolute path so relative
          // symlink targets (e.g. '../skills/foo') are checked against the actual
          // location on disk, not accidentally against CWD.
          try {
            await fs.access(resolvedTarget)
          } catch {
            return `${resolvedTarget} does not exist`
          }
          // linkPath free?
          try {
            await fs.lstat(link.linkPath)
            // isLinkTo() is boolean.
            return match(
              await isLinkTo(toAbsolutePath(link.linkPath), resolvedTarget),
            )
              .with(true, () => null)
              .with(false, () => 'Something else is at this path now')
              .exhaustive()
          } catch (error) {
            if (errorCode(error) !== 'ENOENT') return extractErrorMessage(error)
          }
          try {
            await fs.symlink(link.target, link.linkPath)
            return null
          } catch (error) {
            return extractErrorMessage(error)
          }
        })
        .exhaustive()
    })
    .exhaustive()
}

/**
 * Restore a local-only tombstone: for each `localCopies[i]`, rename
 * `<entryDir>/local-copies/<agentId>/` back to its original `linkPath`.
 * Per-copy collisions or unknown agents skip cleanly. A restore that skipped a
 * copy keeps the tombstone directory so its files stay recoverable by hand.
 * With no copy back at all the skill is not restored, so the answer is `error`.
 */
async function restoreLocalOnly(
  id: TombstoneId,
  entryDir: AbsolutePath,
  manifest: Extract<z.infer<typeof manifestSchema>, { kind: 'local-only' }>,
): Promise<RestoreDeletedSkillResult> {
  const notRestored: FailedEntry[] = []
  const localCopiesRoot = toAbsolutePath(join(entryDir, 'local-copies'))

  for (const copy of manifest.localCopies) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each copy checks its destination before it moves; serial runs keep the reason attributable to one copy.
    const skipReason = await restoreLocalCopy(localCopiesRoot, copy)
    // skipReason is string | null.
    match(skipReason)
      .with(P.nonNullable, (skipReason) => {
        notRestored.push({
          path: toAbsolutePath(copy.linkPath),
          message: skipReason,
        })
      })
      .with(null, () => undefined)
      .exhaustive()
  }

  // notRestored is FailedEntry[].
  return match(notRestored)
    .returnType<Promise<RestoreDeletedSkillResult>>()
    .with([P._, ...P.array()], async (notRestored) => {
      // Keep local-copies/<agentId> entries that could not be restored.
      cancelEvictTimer(id)
      await markManualRecoveryEntry(
        entryDir,
        'local-only restore skipped one or more staged copies',
      )
      if (notRestored.length === manifest.localCopies.length) {
        return restoreFailure(entryDir, notRestored[0].message)
      }
      return {
        outcome: 'restored',
        notRestored: notRestored.map(({ path, message }) => ({
          path,
          message: `${message}. The files are in ${entryDir}`,
        })),
      }
    })
    .with([], async () => {
      await finalizeRestore(id, entryDir)

      return { outcome: 'restored', notRestored: [] }
    })
    .exhaustive()
}

/**
 * Move one staged agent-local folder back to where it was deleted from.
 * @param localCopiesRoot - `<entryDir>/local-copies` of the tombstone.
 * @param copy - Record from the manifest, which can be tampered with.
 * @returns null when the folder is back, otherwise the reason for the user.
 * @example await restoreLocalCopy('/Users/me/.agents/.trash/1729-task/local-copies', { agentId: 'cursor', linkPath: '/Users/me/.cursor/skills/task' }) // null
 */
async function restoreLocalCopy(
  localCopiesRoot: AbsolutePath,
  copy: Extract<
    z.infer<typeof manifestSchema>,
    { kind: 'local-only' }
  >['localCopies'][number],
): Promise<string | null> {
  const agent = AGENTS.find((a) => a.id === copy.agentId)
  // agent can be undefined.
  return match(agent)
    .with(undefined, async () => 'This agent is no longer supported')
    .with(P.nonNullable, async (agent) => {
      // Re-validate linkPath stays inside this agent's base. Tampered manifest
      // could otherwise plant the folder somewhere outside the agent dir.
      // isInAgentFolder(copy.linkPath, agent.path) is boolean.
      return match(isInAgentFolder(copy.linkPath, agent.path))
        .with(
          false,
          async () => 'The recorded path is outside the agent folder',
        )
        .with(true, async () => {
          // linkPath free?
          try {
            await fs.lstat(copy.linkPath)
            // Something already exists at the destination; skip rather than overwrite.
            return 'Something else is at this path now'
          } catch (error) {
            if (errorCode(error) !== 'ENOENT') return extractErrorMessage(error)
            // ENOENT = free, proceed.
          }
          try {
            await fs.mkdir(agent.path, { recursive: true })
            await undoDirectoryMove(
              toAbsolutePath(join(localCopiesRoot, copy.agentId)),
              toAbsolutePath(copy.linkPath),
            )
            return null
          } catch (error) {
            return extractErrorMessage(error)
          }
        })
        .exhaustive()
    })
    .exhaustive()
}

/**
 * Cancel the pending trash eviction timer without deleting the trash entry.
 * @param id - Tombstone id whose timer should stop.
 * @returns true when a timer was still pending, so the caller now owns the entry.
 * @example cancelEvictTimer(tombstoneId('1729-task-deadbeef'))
 */
function cancelEvictTimer(id: TombstoneId): boolean {
  const pendingTimer = evictTimers.get(id)
  // pendingTimer is Timeout | undefined.
  return match(pendingTimer)
    .with(undefined, () => false)
    .with(P.nonNullable, (pendingTimer) => {
      clearTimeout(pendingTimer)
      return evictTimers.delete(id)
    })
    .exhaustive()
}

/**
 * Shared restore postlude: cancel pending evict timer + remove the trash entry directory.
 * Best-effort; called after complete source-backed or local-only restorations.
 * The skill is back by then, so a failed cleanup is logged and not reported.
 * @param id - Tombstone id whose timer and entry should be removed.
 * @param entryDir - On-disk trash entry directory to delete.
 * @returns Promise that resolves after the entry directory is removed.
 * @example await finalizeRestore(tombstoneId('1729-task-deadbeef'), '/Users/me/.agents/.trash/1729-task-deadbeef')
 */
async function finalizeRestore(
  id: TombstoneId,
  entryDir: AbsolutePath,
): Promise<void> {
  cancelEvictTimer(id)
  try {
    await fs.rm(entryDir, { recursive: true, force: true })
  } catch (error) {
    console.warn('trashService: cleanup after restore failed', {
      tombstoneId: id,
      code: errorCode(error),
      message: extractErrorMessage(error),
    })
  }
}

/**
 * The only names inside a trash entry that are not user data — as files; the
 * same name on a directory is foreign and counts as payload. Listed this way
 * round on purpose: a payload directory added later (`source`, `local-copies`,
 * whatever comes next) is protected without anyone remembering to widen a list.
 */
const TRASH_ENTRY_BOOKKEEPING_NAMES = ['manifest.json', MANUAL_RECOVERY_MARKER]

/**
 * Check whether a trash entry still holds skill data, for {@link classifyEntryForSweep}.
 * @param entryDir - Trash entry directory under TRASH_DIR.
 * @returns true when anything but a bookkeeping file is inside, or it cannot
 * be listed. A bookkeeping NAME on a non-file (e.g. a `manifest.json`
 * directory) counts as payload: this module never wrote it, so the sweep
 * must keep it.
 * @example await hasTrashEntryPayload('/Users/me/.agents/.trash/1729-task-abc12345')
 */
async function hasTrashEntryPayload(entryDir: AbsolutePath): Promise<boolean> {
  try {
    const dirents = await fs.readdir(entryDir, { withFileTypes: true })
    return dirents.some(
      (dirent) =>
        !TRASH_ENTRY_BOOKKEEPING_NAMES.includes(dirent.name) ||
        // A bookkeeping name counts only on a file: a `manifest.json`
        // directory is foreign data the app never wrote, so it is payload.
        !dirent.isFile(),
    )
  } catch {
    // Cannot list it, so cannot prove it is empty — same posture as
    // {@link hasManualRecoveryMarker}: an unreadable check keeps the entry.
    return true
  }
}

/**
 * Decide whether {@link startupCleanup} may sweep one orphan trash entry.
 * Both skips guard the same thing — a directory that may hold the user's only
 * copy — so they share one pass and keep the plan loop to a single await.
 * @param entryDir - Trash entry directory under TRASH_DIR.
 * @returns `'sweep'`, or the reason the entry has to stay.
 * @example await classifyEntryForSweep('/Users/me/.agents/.trash/1729-task-abc12345') // 'sweep'
 */
async function classifyEntryForSweep(
  entryDir: AbsolutePath,
): Promise<'sweep' | 'manual-recovery' | 'unreadable-manifest'> {
  // await hasManualRecoveryMarker(entryDir) is boolean.
  return match(await hasManualRecoveryMarker(entryDir))
    .returnType<Promise<'sweep' | 'manual-recovery' | 'unreadable-manifest'>>()
    .with(true, async () => 'manual-recovery')
    .with(false, async () => {
      try {
        const parsedJson: unknown = JSON.parse(
          await fs.readFile(join(entryDir, 'manifest.json'), 'utf-8'),
        )
        manifestSchema.parse(parsedJson)
        return 'sweep'
      } catch {
        // Without a readable manifest {@link restore} can never bring the entry
        // back, so sweeping it is a permanent delete rather than an expiry. A
        // manifest written just before the publish rename is not guaranteed to
        // have reached stable storage, so treat the payload as the user's only
        // copy and keep it for manual recovery.
        // await hasTrashEntryPayload(entryDir) is boolean.
        return match(await hasTrashEntryPayload(entryDir))
          .returnType<'sweep' | 'manual-recovery' | 'unreadable-manifest'>()
          .with(true, () => 'unreadable-manifest')
          .with(false, () => 'sweep')
          .exhaustive()
      }
    })
    .exhaustive()
}

/**
 * Sweep every orphan trash entry on `app.whenReady`.
 *
 * The undo window is a session concept: the Redux undoToast that paired with a
 * tombstone is gone on restart, so nothing can ever restore these entries and
 * holding them for 24h only delayed the inevitable. Worse, while an entry sits
 * here its lock record is treated as still-wanted, so a skill the user deleted
 * yesterday keeps coming back on `skills -g update`.
 *
 * Entries flagged for manual recovery are skipped, as are entries still
 * holding content behind an unreadable manifest — both may be the only
 * surviving copy of user data. Removal goes through {@link evict} so the
 * lock-prune hook covers both deletion exits, not just the in-session timer.
 * Runs with concurrency bound 4 so a storm of orphans doesn't stall startup.
 * @example
 * // In src/main/index.ts on app.whenReady:
 * void startupCleanup()
 */
export async function startupCleanup(): Promise<void> {
  const startTime = Date.now()
  let entries: string[]
  try {
    entries = await fs.readdir(TRASH_DIR)
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ENOENT') return // fresh install, nothing to sweep
    console.error('trashService: startupCleanup failed to read TRASH_DIR', {
      code,
      message: extractErrorMessage(error),
    })
    return
  }

  const toSweep: TombstoneId[] = []
  let manualRecoverySkippedCount = 0
  let unreadableManifestSkippedCount = 0
  for (const entryName of entries) {
    if (parseDeletedAtFromEntryName(entryName) === null) {
      // Unparseable name = foreign file; do not touch.
      continue
    }
    const entryDir = toAbsolutePath(join(TRASH_DIR, entryName))
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- the classify reads only build the toSweep plan and mutate the skip counters; the actual eviction runs via a concurrency-4 pool below.
    const disposition = await classifyEntryForSweep(entryDir)
    if (disposition === 'manual-recovery') {
      manualRecoverySkippedCount++
      continue
    }
    if (disposition === 'unreadable-manifest') {
      unreadableManifestSkippedCount++
      continue
    }
    toSweep.push(tombstoneId(entryName))
  }

  // Manual semaphore at concurrency 4.
  let index = 0
  const workers = Array.from(
    { length: Math.min(STARTUP_CLEANUP_CONCURRENCY, toSweep.length) },
    async () => {
      while (true) {
        const current = index++
        if (current >= toSweep.length) return
        // evict() removes the entry AND queues its lock record for pruning;
        // it logs and swallows its own failures, so the sweep always continues.
        await evict(toSweep[current])
      }
    },
  )
  await Promise.all(workers)

  console.info('trashService: startupCleanup', {
    sweptCount: toSweep.length,
    manualRecoverySkippedCount,
    unreadableManifestSkippedCount,
    totalEntries: entries.length,
    durationMs: Date.now() - startTime,
  })
}

/**
 * Extract the unix-ms prefix from a trash entry basename.
 * @param entryName - Directory name under TRASH_DIR
 * @returns Millisecond epoch or null if unparseable
 * @example parseDeletedAtFromEntryName('1729180800000-task-abc12345') // 1729180800000
 * @example parseDeletedAtFromEntryName('foo-bar') // null
 */
function parseDeletedAtFromEntryName(
  entryName: string,
): UnixTimestampMs | null {
  const dashIndex = entryName.indexOf('-')
  if (dashIndex <= 0) return null
  const prefix = entryName.slice(0, dashIndex)
  if (!/^\d+$/.test(prefix)) return null
  const parsed = Number.parseInt(prefix, 10)
  /* v8 ignore next -- the `: null` arm needs Number.parseInt(prefix) to be non-finite, which requires a 309+ digit prefix; such a name exceeds the 255-byte filesystem NAME_MAX, so fs.readdir in startupCleanup (the sole caller) can never surface it. parseInt of any \d+ name short enough to exist on disk is always finite. */
  return Number.isFinite(parsed) ? toUnixTimestampMs(parsed) : null
}

/**
 * Error raised by `moveToTrash` when a non-recoverable fs op fails mid-delete.
 * Preserves `err.code` so the caller can build a per-item result with the
 * original syscall error code.
 */
export class TrashError extends Error {
  /** Original NodeJS.ErrnoException.code if available (e.g. 'EACCES'). */
  code?: string

  constructor(message: string, code?: string) {
    super(message)
    this.name = 'TrashError'
    this.code = code
  }
}

/**
 * Test-only helper: clear the evict timer map. Prevents tests from leaking
 * NodeJS timers across suites when using fake timers.
 * Do NOT call from production code.
 */
export function __clearEvictTimersForTests(): void {
  for (const timer of evictTimers.values()) {
    clearTimeout(timer)
  }
  evictTimers.clear()
}

/**
 * Test-only helper: exposes the in-process TRASH_DIR so integration tests can
 * point at a `tmpdir()` path without monkey-patching process.env.
 */
export function __getTrashDirForTests(): string {
  return TRASH_DIR
}
