import { randomUUID } from 'node:crypto'
import type { Dirent, Stats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

import type { IpcMainInvokeEvent } from 'electron'
import { shell } from 'electron'
import { match, P } from 'ts-pattern'

import {
  AGENTS,
  SOURCE_DIR,
  findAgentById,
  isSharedAgentPath,
} from '@/main/constants'
import {
  filesystemIdentityFromStats,
  isReviewedEntryUnchanged,
  isSameFilesystemIdentity,
} from '@/main/services/filesystemIdentity'
import { getAllowedBases, validatePath } from '@/main/services/pathValidation'
import {
  assertNotProtected,
  findProtectedPaths,
  openCopiedFolder,
  runInProtectionQueue,
} from '@/main/services/protection/protectionService'
import { toRawSymlinkTarget } from '@/main/services/rawSymlinkTarget'
import { runLockWrite } from '@/main/services/skillLockService'
import { scanSkills } from '@/main/services/skillScanner'
import { isValidSkillDir, probeSkillDir } from '@/main/services/skillValidation'
import { resolveRawSymlinkTarget } from '@/main/services/symlinkChecker'
import {
  moveToTrash,
  restoreDeletedSkills,
  startUndoWindow,
  TrashError,
  unlinkReviewedDanglingSymlink,
} from '@/main/services/trashService'
import { errorCode, isMissingPathError } from '@/main/utils/errorCode'
import { extractErrorMessage } from '@/main/utils/errors'
import { restoreQuarantinedPath } from '@/main/utils/restoreQuarantinedPath'
import {
  BULK_PROGRESS_THRESHOLD,
  SOURCE_FOLDER_LABEL,
} from '@/shared/constants'
import type { LinkOwnerName } from '@/shared/constants'
import { IPC_CHANNELS } from '@/shared/ipc-channels'
import type {
  AbsolutePath,
  AgentId,
  BulkDeleteItemResult,
  BulkDeleteResult,
  ClearBrokenSymlinkSlotItemResult,
  ClearOrphanSymlinkItemResult,
  ClearOrphanSymlinksOptions,
  BulkUnlinkItemResult,
  BulkUnlinkResult,
  FilesystemEntryIdentity,
  IsoTimestamp,
  RemoveAllFromAgentOptions,
  RemoveAllFromAgentResult,
  RemovedEntry,
  Skill,
  SkillName,
  TombstoneId,
} from '@/shared/types'
import {
  toAbsolutePath,
  toAgentCount,
  toBatchItemCount,
  toBatchItemIndex,
  toSymlinkCount,
} from '@/shared/types'

import { recordActivityEvents } from './activity'
import { typedHandle } from './typedHandle'
import { typedSend } from './typedSend'

type AgentPathRemovalResult =
  /** `wasMissing` marks a link that something else removed first. */
  | { success: true; wasMissing?: true }
  | { success: false; error: string; code?: string }

/** Scan that {@link startFirstSkillScan} began; null once a window took it. */
let firstSkillScan: Promise<Skill[]> | null = null

/**
 * Begins the scan that the first `skills:getAll` returns. Called once at launch,
 * right after the window is created: the disk work then runs while the page
 * loads, and the list does not wait for it afterwards.
 * @param interruptedWorkFinished - The scan waits for it, because it can move
 *   folders that an interrupted Protect left behind.
 * @example startFirstSkillScan(finishInterruptedWork())
 */
export function startFirstSkillScan(
  interruptedWorkFinished: Promise<void>,
): void {
  firstSkillScan = interruptedWorkFinished.then(scanSkills)
  // The request reports a failure; until it comes nobody else listens.
  firstSkillScan.catch(() => undefined)
}

/**
 * Name what sits at a path for the deleted items list.
 * @param entry - `lstat` result or directory entry, so a link is never followed.
 * @returns `symlink`, `folder`, or `file` for everything else.
 * @example getRemovedEntryKind(await fs.lstat('/Users/me/.cursor/skills/task')) // 'symlink'
 */
function getRemovedEntryKind(entry: Stats | Dirent): RemovedEntry['kind'] {
  if (entry.isSymbolicLink()) return 'symlink'
  return entry.isDirectory() ? 'folder' : 'file'
}

/**
 * Normalize a caught error into the IPC error shape, preferring TrashError's own message/code over generic extraction, so TrashError-aware normalization lives in one place across the skills delete/clear catch blocks.
 * @param error - The caught error (unknown type).
 * @returns `{ message, code }` where code is undefined when none is available.
 * @example describeError(new TrashError('busy', 'EBUSY')) // => { message: 'busy', code: 'EBUSY' }
 */
function describeError(error: unknown): { message: string; code?: string } {
  return {
    message:
      error instanceof TrashError ? error.message : extractErrorMessage(error),
    code: error instanceof TrashError ? error.code : errorCode(error),
  }
}

/**
 * Require a renderer path to name the same derived main-process path.
 * @param rendererPath - Path supplied over IPC for backward-compatible callers
 * @param derivedPath - Path calculated from validated main-process state
 * @param subject - Human-readable path kind for error messages
 * @returns Derived path after exact normalized equality passes
 * @example assertDerivedPathMatch('/a/b', '/a/b/', 'agent path')
 */
function assertDerivedPathMatch(
  rendererPath: AbsolutePath,
  derivedPath: AbsolutePath,
  subject: string,
): AbsolutePath {
  if (resolve(rendererPath) !== resolve(derivedPath)) {
    throw new Error(
      `Renderer ${subject} does not match the selected agent slot.`,
    )
  }
  return derivedPath
}

/**
 * Require a reviewed linkPath to be one direct child of the selected agent skills dir.
 *
 * This is the whole path check of an unlink. `validatePath` would follow the link, and
 * refuse one that leaves the skills folders, although only the link itself goes away.
 * @param rendererPath - Agent-side slot path reviewed in the renderer.
 * @param agentPath - Selected agent skills directory from main-process constants.
 * @returns Normalized rendererPath once its parent matches the selected agent dir.
 * @example assertAgentSlotPath('/Users/me/.cursor/skills/slot', '/Users/me/.cursor/skills')
 */
function assertAgentSlotPath(
  rendererPath: AbsolutePath,
  agentPath: AbsolutePath,
): AbsolutePath {
  const normalizedPath = toAbsolutePath(resolve(rendererPath))
  if (dirname(normalizedPath) !== resolve(agentPath)) {
    throw new Error(
      'Renderer link path does not match the selected agent slot.',
    )
  }
  return normalizedPath
}

/**
 * Build a hidden sibling path for identity-bound destructive OS Trash commits.
 * @param reviewedPath - Original reviewed path that will be quarantined.
 * @param label - Operation label used in the hidden basename.
 * @returns Hidden same-directory path for atomic rename before commit.
 * @example buildQuarantinePath('/Users/me/.cursor/skills/task', 'unlink')
 */
function buildQuarantinePath(
  reviewedPath: AbsolutePath,
  label: string,
): AbsolutePath {
  return toAbsolutePath(
    join(
      dirname(reviewedPath),
      `${basename(reviewedPath)}.${label}-${randomUUID()}`,
    ),
  )
}

/**
 * Move a reviewed filesystem entry to OS Trash only after quarantined identity revalidation; used when a parent folder must keep protected siblings.
 * @param entryPath - Reviewed file, symlink, or directory path to trash.
 * @param reviewedIdentity - Filesystem identity captured before the quarantine rename.
 * @param options - Human-readable stale error, directory requirement, optional skill-directory validation, and an optional last look at the renamed entry. A throw from `inspectBeforeTrash` puts the entry back.
 * @returns Name the entry has in the OS Trash.
 * @example
 * await trashReviewedFilesystemEntry('/Users/me/.cursor/skills/task', identity, { staleMessage: 'Reviewed entry changed', requireDirectory: false, validateSkillDirectory: false })
 */
async function trashReviewedFilesystemEntry(
  entryPath: AbsolutePath,
  reviewedIdentity: FilesystemEntryIdentity,
  options: {
    staleMessage: string
    requireDirectory: boolean
    validateSkillDirectory: boolean
    inspectBeforeTrash?: (quarantinePath: AbsolutePath) => Promise<void>
  },
): Promise<string> {
  const quarantinePath = buildQuarantinePath(entryPath, 'trash')
  await fs.rename(entryPath, quarantinePath)

  // Every failure below lands in the one catch, so the entry goes back exactly
  // once. A second attempt would see the restored original and report it lost.
  try {
    const quarantinedStats = await fs.lstat(quarantinePath)
    if (
      (options.requireDirectory &&
        (!quarantinedStats.isDirectory() ||
          quarantinedStats.isSymbolicLink())) ||
      !isSameFilesystemIdentity(quarantinedStats, reviewedIdentity)
    ) {
      throw new Error(options.staleMessage)
    }
    if (
      options.validateSkillDirectory &&
      !(await isValidSkillDir(quarantinePath))
    ) {
      throw new Error('Reviewed local skill folder is no longer a valid skill.')
    }
    await options.inspectBeforeTrash?.(quarantinePath)

    await shell.trashItem(quarantinePath)
    return basename(quarantinePath)
  } catch (error) {
    const restored = await restoreQuarantinedPath(quarantinePath, entryPath)
    // restored is boolean.
    return match(restored)
      .with(false, () => {
        throw new Error(
          `${extractErrorMessage(error)}; quarantined folder could not be restored from ${quarantinePath}`,
        )
      })
      .with(true, () => {
        throw error
      })
      .exhaustive()
  }
}

/**
 * Move a reviewed directory to OS Trash only after quarantined identity revalidation.
 * @param directoryPath - Reviewed directory path to trash.
 * @param reviewedIdentity - Filesystem identity captured at review time.
 * @param options - Human-readable stale error, optional skill-directory validation, and an optional last look at the renamed folder.
 * @returns Name the folder has in the OS Trash.
 * @example await trashReviewedDirectory('/Users/me/.cursor/skills/task', identity, { staleMessage: 'Reviewed local skill folder changed since review', validateSkillDirectory: true })
 */
async function trashReviewedDirectory(
  directoryPath: AbsolutePath,
  reviewedIdentity: FilesystemEntryIdentity,
  options: {
    staleMessage: string
    validateSkillDirectory: boolean
    inspectBeforeTrash?: (quarantinePath: AbsolutePath) => Promise<void>
  },
): Promise<string> {
  return trashReviewedFilesystemEntry(directoryPath, reviewedIdentity, {
    ...options,
    requireDirectory: true,
  })
}

/**
 * Trash one unprotected direct child of an agent skills folder after capturing its current identity; this leaves protected siblings untouched.
 * @param entryPath - Direct child inside the reviewed agent skills folder.
 * @returns The removed entry, or null when it was already gone.
 * @example await trashUnprotectedAgentEntry('/Users/me/.cursor/skills/unlocked') // { path: '/Users/me/.cursor/skills/unlocked', kind: 'folder' }
 */
async function trashUnprotectedAgentEntry(
  entryPath: AbsolutePath,
): Promise<RemovedEntry | null> {
  let entryStats: Stats
  try {
    entryStats = await fs.lstat(entryPath)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null
    throw error
  }

  await trashReviewedFilesystemEntry(
    entryPath,
    filesystemIdentityFromStats(entryStats),
    {
      staleMessage: 'Reviewed agent skills folder entry changed since review.',
      requireDirectory: false,
      validateSkillDirectory: false,
    },
  )
  return { path: entryPath, kind: getRemovedEntryKind(entryStats) }
}

/**
 * Re-check the reviewed agent skills directory before each child deletion so same-path replacement cannot redirect the loop while child mutations update directory timestamps.
 * @param agentPath - Reviewed agent skills directory.
 * @param reviewedIdentity - Filesystem identity captured when the dialog opened.
 * @returns void when the parent still matches the reviewed real directory.
 * @example await assertReviewedAgentFolderStillCurrent('/Users/me/.cursor/skills', identity)
 */
async function assertReviewedAgentFolderStillCurrent(
  agentPath: AbsolutePath,
  reviewedIdentity: FilesystemEntryIdentity,
): Promise<void> {
  let parentStats: Stats
  try {
    parentStats = await fs.lstat(agentPath)
  } catch {
    throw new Error('Reviewed agent skills folder changed since review.')
  }

  if (
    !parentStats.isDirectory() ||
    parentStats.isSymbolicLink() ||
    !isSameFilesystemIdentity(parentStats, reviewedIdentity)
  ) {
    throw new Error('Reviewed agent skills folder changed since review.')
  }
}

/**
 * Remove an agent symlink path after the caller has already validated and
 * lstat'd it. Directories are refused here so destructive local-folder removal
 * remains isolated to the single-unlink confirmation path.
 * @param linkPath - Validated path inside an agent skills directory
 * @param stats - `lstat` result for linkPath
 * @param reviewedTargetPath - Target path captured when the symlink row was reviewed.
 * @returns Structured IPC result for renderer toast handling
 * @example
 * removeLinkPathByKind('/Users/me/.cursor/skills/task', stats, '/Users/me/.agents/skills/task')
 */
async function removeLinkPathByKind(
  linkPath: AbsolutePath,
  stats: Stats,
  reviewedTargetPath?: AbsolutePath,
): Promise<AgentPathRemovalResult> {
  return match({
    isSymlink: stats.isSymbolicLink(),
    isDirectory: stats.isDirectory(),
  })
    .with({ isSymlink: true }, async () => {
      if (!reviewedTargetPath) {
        return {
          success: false as const,
          error: 'Refusing to unlink a symlink without reviewed target path.',
          code: 'ESTALE',
        }
      }
      const quarantinePath = buildQuarantinePath(linkPath, 'unlink')
      try {
        await fs.rename(linkPath, quarantinePath)
      } catch (error) {
        if (errorCode(error) === 'ENOENT') {
          return { success: true, wasMissing: true } as const
        }
        throw error
      }
      try {
        const rawTarget = toRawSymlinkTarget(await fs.readlink(quarantinePath))
        const resolvedTarget = await resolveRawSymlinkTarget(
          quarantinePath,
          rawTarget,
        )
        // As they are: `resolve` would take a `..` off that nobody could follow.
        if (resolvedTarget !== reviewedTargetPath) {
          const restored = await restoreQuarantinedPath(
            quarantinePath,
            linkPath,
          )
          return {
            success: false as const,
            // restored is boolean.
            error: match(restored)
              .with(true, () => 'Reviewed symlink target changed since review.')
              .with(
                false,
                () =>
                  `Reviewed symlink target changed since review; quarantined symlink could not be restored from ${quarantinePath}`,
              )
              .exhaustive(),
            code: 'ESTALE',
          }
        }
        await fs.unlink(quarantinePath)
      } catch (error) {
        const restored = await restoreQuarantinedPath(quarantinePath, linkPath)
        // restored is boolean.
        return match(restored)
          .with(false, () => {
            throw new Error(
              `${extractErrorMessage(error)}; quarantined symlink could not be restored from ${quarantinePath}`,
            )
          })
          .with(true, () => {
            throw error
          })
          .exhaustive()
      }
      return { success: true } as const
    })
    .with(
      { isSymlink: false, isDirectory: true },
      async () =>
        ({
          success: false as const,
          error:
            'Cannot unlink a local skill. Use Delete to move it to trash instead.',
        }) satisfies AgentPathRemovalResult,
    )
    .with({ isSymlink: false, isDirectory: false }, async () => ({
      success: false as const,
      error: 'Cannot remove: path is neither a symlink nor a directory',
    }))
    .exhaustive()
}

/**
 * Remove the exact reviewed agent slot after validating it belongs to selected agent.
 * @param agentPath - Selected agent skills directory from main constants.
 * @param linkPath - Renderer-reviewed slot path to remove.
 * @param reviewedTargetPath - Renderer-reviewed symlink target path, required when current slot is a symlink.
 * @returns Structured IPC result for bulk unlink reporting.
 * @example removeReviewedPathFromAgent('/Users/me/.cursor/skills', '/Users/me/.cursor/skills/folder-name', '/Users/me/.agents/skills/folder-name')
 */
async function removeReviewedPathFromAgent(
  agentPath: AbsolutePath,
  linkPath: AbsolutePath,
  reviewedTargetPath?: AbsolutePath,
): Promise<AgentPathRemovalResult> {
  let reviewedLinkPath: AbsolutePath
  try {
    reviewedLinkPath = assertAgentSlotPath(linkPath, agentPath)
    await assertNotProtected(reviewedLinkPath)
  } catch (error) {
    return {
      success: false,
      error: extractErrorMessage(error, 'Invalid link path'),
      code: errorCode(error),
    }
  }
  let stats: Stats
  try {
    stats = await fs.lstat(reviewedLinkPath)
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ENOENT') {
      // Already gone — not a failure (idempotent), but not our removal either.
      return { success: true, wasMissing: true }
    }
    return {
      success: false,
      error: extractErrorMessage(error),
      code,
    }
  }

  try {
    return await removeLinkPathByKind(
      reviewedLinkPath,
      stats,
      reviewedTargetPath,
    )
  } catch (error) {
    return {
      success: false,
      error: extractErrorMessage(error),
      code: errorCode(error),
    }
  }
}

/**
 * Find the skills folder that holds a reviewed broken link. Both cleanup channels
 * call it, so the window can name a folder only by its owner, never by a path.
 * @param agentId - Agent that has the link, or null for the source folder itself.
 * @returns The folder, or undefined for an unknown agent.
 * @example findCleanupFolder(null) // => '/Users/me/.agents/skills'
 */
function findCleanupFolder(agentId: AgentId | null): AbsolutePath | undefined {
  // agentId is AgentId | null.
  return match(agentId)
    .with(null, () => SOURCE_DIR)
    .with(P.string, (agentId) => findAgentById(agentId)?.path)
    .exhaustive()
}

/**
 * Removes one reviewed broken symlink slot after rechecking exact slot path and target identity.
 * @param item - Reviewed broken-slot target from Symlink Health cleanup.
 * @returns Per-slot unlink result.
 * @example
 * await clearReviewedBrokenSymlinkSlot({ agentId: 'codex', linkName: 'task', linkPath: '/Users/me/.codex/skills/task', targetPath: '/Users/me/.agents/skills/task' })
 */
async function clearReviewedBrokenSymlinkSlot(item: {
  agentId: AgentId | null
  linkName: SkillName
  linkPath: AbsolutePath
  targetPath: AbsolutePath
}): Promise<ClearBrokenSymlinkSlotItemResult> {
  try {
    const skillsFolder = findCleanupFolder(item.agentId)
    // skillsFolder is AbsolutePath | undefined.
    return await match(skillsFolder)
      .returnType<Promise<ClearBrokenSymlinkSlotItemResult>>()
      .with(undefined, async () => {
        throw new TrashError('Agent not found', 'ENOENT')
      })
      .with(P.nonNullable, async (skillsFolder) => {
        const expectedLinkPath = resolve(skillsFolder, item.linkName)
        if (resolve(item.linkPath) !== expectedLinkPath) {
          throw new TrashError(
            'Reviewed broken link path no longer matches agent slot',
            'ESTALE',
          )
        }

        // Only this path from here on. macOS follows a link before `..`, so the path
        // from the window can lead out of the folder that was just checked.
        const slotPath = assertAgentSlotPath(item.linkPath, skillsFolder)
        await assertNotProtected(slotPath)

        let stats: Stats
        try {
          stats = await fs.lstat(slotPath)
        } catch (error) {
          if (isMissingPathError(error)) {
            return {
              agentId: item.agentId,
              skillName: item.linkName,
              linkPath: item.linkPath,
              outcome: 'unlinked',
            }
          }
          throw new TrashError(extractErrorMessage(error), errorCode(error))
        }

        if (!stats.isSymbolicLink()) {
          throw new TrashError(
            'Reviewed broken slot is no longer a symlink',
            'ESTALE',
          )
        }

        await unlinkReviewedDanglingSymlink({
          linkPath: slotPath,
          targetPath: item.targetPath,
          targetChangedMessage:
            'Reviewed broken link target changed. Rescan before cleanup.',
          targetExistsMessage:
            'Reviewed broken link target now exists. Rescan before cleanup.',
          targetProbePrefix: 'Cannot verify broken link target',
        })
        return {
          agentId: item.agentId,
          skillName: item.linkName,
          linkPath: item.linkPath,
          outcome: 'unlinked',
        }
      })
      .exhaustive()
  } catch (error) {
    const { message, code } = describeError(error)
    return {
      agentId: item.agentId,
      skillName: item.linkName,
      linkPath: item.linkPath,
      outcome: 'error',
      error: code ? { message, code } : { message },
    }
  }
}

/**
 * Look for a usable skill in one skills folder, by the rules of the scan. With other
 * rules {@link findOrphanCleanupBlocker} would refuse an orphan that every new scan
 * shows again.
 * @param folder - An agent, or the source folder with its label as the name.
 * @param skillName - Exact name: on most Macs a look for `Foo` finds `foo` too.
 * @returns
 * - A reason when the folder has the skill, as a folder or as a working link, or has
 *   one that cannot be read.
 * - null when it has none, or cannot be listed. The scan sees nothing there either,
 *   and one closed folder must not stop the cleanup of every other name.
 * @example await findUsableSkillBlocker({ name: 'Codex', path: '/Users/me/.codex/skills' }, 'task') // => null
 */
async function findUsableSkillBlocker(
  folder: { name: LinkOwnerName; path: AbsolutePath },
  skillName: SkillName,
): Promise<string | null> {
  const names = await fs.readdir(folder.path).catch((): string[] => [])
  if (!names.some((name) => name === skillName)) return null
  const skillPath = toAbsolutePath(join(folder.path, skillName))
  // probeSkillDir() is SkillDirProbe. It follows links, and a dead one is no skill.
  return match(await probeSkillDir(skillPath))
    .with(
      'valid',
      () => `${folder.name} has a usable skill. Rescan before cleanup.`,
    )
    .with(
      'unreadable',
      () => `Cannot verify ${folder.name}: ${skillName} cannot be read.`,
    )
    .with('not-a-skill', () => null)
    .exhaustive()
}

/**
 * Finds live filesystem entries that make orphan-only cleanup unsafe for one skill name.
 * @param skillName - Agent-side skill directory name selected in the cleanup dialog.
 * @returns Null when no skills folder has a usable skill of that name; otherwise a user-facing stale-plan reason.
 * @example
 * await findOrphanCleanupBlocker('abandoned') // => null
 */
async function findOrphanCleanupBlocker(
  skillName: SkillName,
): Promise<string | null> {
  const sourceFolder = { name: SOURCE_FOLDER_LABEL, path: SOURCE_DIR } as const
  for (const folder of [sourceFolder, ...AGENTS]) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- short-circuiting probe over the folders: returns the first blocker and continues otherwise, so parallelizing would lose first-blocker-wins ordering and early-exit.
    const blocker = await findUsableSkillBlocker(folder, skillName)
    if (blocker !== null) return blocker
  }

  return null
}

/**
 * Removes one reviewed orphan symlink after rechecking the exact slot and dangling target.
 * @param skillName - Skill name whose source is expected to be absent.
 * @param reviewedLink - Link reviewed by the renderer, with its agent or null for the source folder.
 * @returns The removed link, or null when it was already gone.
 * @example
 * await clearReviewedOrphanLink('abandoned', { agentId: 'codex', linkPath: '/Users/me/.codex/skills/abandoned' })
 */
async function clearReviewedOrphanLink(
  skillName: SkillName,
  reviewedLink: ClearOrphanSymlinksOptions['items'][number]['links'][number],
): Promise<RemovedEntry | null> {
  const skillsFolder = findCleanupFolder(reviewedLink.agentId)
  // skillsFolder is AbsolutePath | undefined.
  return match(skillsFolder)
    .with(undefined, async () => {
      throw new TrashError('Agent not found', 'ENOENT')
    })
    .with(P.nonNullable, async (skillsFolder) => {
      const expectedLinkPath = resolve(skillsFolder, skillName)
      if (resolve(reviewedLink.linkPath) !== expectedLinkPath) {
        throw new TrashError(
          'Reviewed link path no longer matches agent slot',
          'ESTALE',
        )
      }

      // Only this path from here on. macOS follows a link before `..`, so the path
      // from the window can lead out of the folder that was just checked.
      const slotPath = assertAgentSlotPath(reviewedLink.linkPath, skillsFolder)
      await assertNotProtected(slotPath)

      let stats: Stats
      try {
        stats = await fs.lstat(slotPath)
      } catch (error) {
        // isMissingPathError(error) is boolean.
        return match(isMissingPathError(error))
          .with(true, () => null)
          .with(false, () => {
            throw new TrashError(extractErrorMessage(error), errorCode(error))
          })
          .exhaustive()
      }
      if (!stats.isSymbolicLink()) {
        throw new TrashError(
          'Reviewed orphan slot is no longer a symlink',
          'ESTALE',
        )
      }

      const outcome = await unlinkReviewedDanglingSymlink({
        linkPath: slotPath,
        targetPath: reviewedLink.targetPath,
        targetChangedMessage:
          'Reviewed orphan link target changed. Rescan before cleanup.',
        targetExistsMessage:
          'Reviewed orphan link target now exists. Rescan before cleanup.',
        targetProbePrefix: 'Cannot verify orphan target',
        beforeTargetProbe: async () => {
          const blocker = await findOrphanCleanupBlocker(skillName)
          // blocker is string | null.
          return match(blocker)
            .with(null, '', () => undefined)
            .with(P.string, (blocker) => {
              throw new TrashError(blocker, 'ESTALE')
            })
            .exhaustive()
        },
      })

      // outcome is 'unlinked' | 'missing'.
      return match(outcome)
        .returnType<RemovedEntry | null>()
        .with('missing', () => null)
        .with('unlinked', () => ({
          path: slotPath,
          kind: 'symlink',
        }))
        .exhaustive()
    })
    .exhaustive()
}

/**
 * Clears one reviewed orphan record without ever calling source-delete paths.
 * @param item - Skill name plus the exact orphan links selected in the dialog.
 * @returns Per-item cleanup outcome for the dialog summary.
 * @example
 * await clearReviewedOrphanRecord({ skillName: 'abandoned', links: [{ agentId: 'codex', linkPath: '/Users/me/.codex/skills/abandoned', targetPath: '/Users/me/.agents/skills/abandoned' }] })
 */
async function clearReviewedOrphanRecord(
  item: ClearOrphanSymlinksOptions['items'][number],
): Promise<ClearOrphanSymlinkItemResult> {
  const { skillName, links } = item
  const blocker = await findOrphanCleanupBlocker(skillName)
  if (blocker !== null) {
    return {
      skillName,
      outcome: 'error',
      error: { message: blocker, code: 'ESTALE' },
    }
  }

  const removed: RemovedEntry[] = []
  const failedLinks: NonNullable<
    Extract<ClearOrphanSymlinkItemResult, { outcome: 'error' }>['failedLinks']
  > = []
  for (const reviewedLink of links) {
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one at a time, so the removed list has the order of the links and few files are open.
      const entry = await clearReviewedOrphanLink(skillName, reviewedLink)
      if (entry) removed.push(entry)
    } catch (error) {
      // Each link is checked by itself, so one that has to stay does not keep the
      // others. Otherwise the same row would fail on every try.
      failedLinks.push({
        linkPath: reviewedLink.linkPath,
        error: describeError(error),
      })
    }
  }

  // failedLinks is an array, empty or not.
  return match(failedLinks)
    .returnType<ClearOrphanSymlinkItemResult>()
    .with([], () => ({ skillName, outcome: 'orphan-cleared', removed }))
    .with([P._, ...P.array()], ([firstFailure]) => ({
      skillName,
      outcome: 'error',
      error: firstFailure.error,
      failedLinks,
      // What is gone is reported too, so the summary matches the disk.
      ...(removed.length > 0 ? { removed } : {}),
    }))
    .exhaustive()
}

/**
 * Register a handler that deletes or unlinks something. It waits until no
 * protection action runs, so its guard and its delete see the same disk.
 * @param channel - Destructive channel. `skills.protectionGuard.integration.test.ts` lists all of them.
 * @param handler - Handler that asks {@link assertNotProtected} or {@link findProtectedPaths} before it changes the disk.
 * @example guardedHandle(IPC_CHANNELS.SKILLS_DELETE_BATCH, async (event, options) => deleteSkills(event, options))
 */
const guardedHandle: typeof typedHandle = (channel, handler) => {
  typedHandle(channel, async (...args) =>
    runInProtectionQueue(async () => handler(...args)),
  )
}

/**
 * Move one agent's skills folder to the OS Trash, or only its unprotected
 * entries, for `skills:removeAllFromAgent`.
 * @param options - Reviewed agent folder. What Protect guards in it stays.
 * @returns Removed, kept and failed paths. A refusal is one failed path, the
 * folder itself.
 * @example await removeAllFromAgent({ agentId: 'cursor', agentPath: '/Users/me/.cursor/skills', filesystemIdentity })
 */
async function removeAllFromAgent(
  options: RemoveAllFromAgentOptions,
): Promise<RemoveAllFromAgentResult> {
  const { agentId, agentPath } = options
  const refuse = (message: string): RemoveAllFromAgentResult => ({
    removed: [],
    kept: [],
    failed: [{ path: agentPath, message }],
  })

  try {
    const agent = findAgentById(agentId)
    // agent can be undefined.
    return await match(agent)
      .with(undefined, async () => refuse('Agent not found'))
      .with(P.nonNullable, async (agent) => {
        const derivedAgentPath = assertDerivedPathMatch(
          agentPath,
          agent.path,
          'agent path',
        )

        const agentBases = AGENTS.map((a) => a.path)
        // validatePath throws on traversal attempts. We discard the return
        // value intentionally: SHARED_AGENT_PATHS is keyed by the resolve()-
        // normalized join() form, NOT by realpath, to avoid macOS firmlink
        // (/var → /private/var) false negatives. isSharedAgentPath handles
        // symlink aliases itself via its realpathSync fallback. Using the
        // derived raw agent path for trashItem is also safer: trashItem on a
        // symlink moves the symlink, not its target.
        validatePath(derivedAgentPath, agentBases)

        // isSharedAgentPath(derivedAgentPath) is boolean.
        return await match(isSharedAgentPath(derivedAgentPath))
          .with(true, async () =>
            refuse(
              'Refusing to delete a shared skills folder. This directory is used by the Universal source and/or multiple agents — deleting it would cascade beyond the selected agent.',
            ),
          )
          .with(false, async () => {
            // Idempotent missing-dir handling: lstat first because shell.trashItem
            // throws ENOENT and follows no reviewed identity by itself.
            let stats: Stats
            try {
              stats = await fs.lstat(derivedAgentPath)
            } catch (error) {
              if (errorCode(error) === 'ENOENT') {
                return { removed: [], kept: [], failed: [] }
              }
              throw error
            }
            if (!stats.isDirectory() || stats.isSymbolicLink()) {
              return refuse(
                'Reviewed agent skills path is no longer a real directory.',
              )
            }
            // Pre-rename gate: catch a same-path replacement before quarantining,
            // including the reused-inode case dev+ino alone misses on ext4/CI.
            // isReviewedEntryUnchanged() is boolean.
            return await match(
              isReviewedEntryUnchanged(stats, options.filesystemIdentity),
            )
              .with(false, async () =>
                refuse('Reviewed agent skills folder changed since review.'),
              )
              .with(true, async () => {
                // A folder that cannot be listed stays: it can hold a protected skill, and the
                // user could not see what went.
                const entryPaths = (await fs.readdir(derivedAgentPath))
                  .sort()
                  .map((entryName) =>
                    toAbsolutePath(join(derivedAgentPath, entryName)),
                  )
                const protectedPaths = await findProtectedPaths(entryPaths)

                return protectedPaths.size > 0
                  ? await trashUnprotectedAgentEntries(
                      derivedAgentPath,
                      options.filesystemIdentity,
                      entryPaths,
                      protectedPaths,
                    )
                  : await trashWholeAgentFolder(
                      derivedAgentPath,
                      options.filesystemIdentity,
                    )
              })
              .exhaustive()
          })
          .exhaustive()
      })
      .exhaustive()
  } catch (error) {
    return refuse(extractErrorMessage(error))
  }
}

/**
 * Trash every unprotected child of an agent folder and leave the folder usable.
 * Stops at the first failure, because a failure can mean that the folder was
 * replaced; what reached the Trash before it is still reported.
 * @param agentPath - Reviewed agent skills folder.
 * @param reviewedIdentity - Folder identity captured at review time.
 * @param entryPaths - Children listed before the first change.
 * @param protectedPaths - Those of them that must stay.
 * @returns Removed, kept, failed and not tried paths.
 * @example await trashUnprotectedAgentEntries('/Users/me/.cursor/skills', identity, ['/Users/me/.cursor/skills/rex', '/Users/me/.cursor/skills/task'], new Set(['/Users/me/.cursor/skills/rex']))
 */
async function trashUnprotectedAgentEntries(
  agentPath: AbsolutePath,
  reviewedIdentity: FilesystemEntryIdentity,
  entryPaths: readonly AbsolutePath[],
  protectedPaths: ReadonlySet<AbsolutePath>,
): Promise<RemoveAllFromAgentResult> {
  const kept = entryPaths.filter((entryPath) => protectedPaths.has(entryPath))
  const deletable = entryPaths.filter(
    (entryPath) => !protectedPaths.has(entryPath),
  )
  const removed: RemovedEntry[] = []

  for (const [index, entryPath] of deletable.entries()) {
    try {
      // The parent folder can be replaced between readdir() and child
      // deletion; re-check it before each mutation so the loop cannot
      // follow a fresh symlink into an unrelated directory.
      await assertReviewedAgentFolderStillCurrent(agentPath, reviewedIdentity)
      // The entry itself can be another one by now, too.
      await assertNotProtected(entryPath)
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- serial filesystem mutations preserve predictable Trash ordering and stop on the first protected-folder delete failure.
      const entry = await trashUnprotectedAgentEntry(entryPath)
      // entry is RemovedEntry | null.
      match(entry)
        .with(P.nonNullable, (entry) => {
          removed.push(entry)
        })
        .with(null, () => undefined)
        .exhaustive()
    } catch (error) {
      return {
        removed,
        kept,
        failed: [
          { path: entryPath, message: extractErrorMessage(error) },
          ...deletable.slice(index + 1).map((path) => ({
            path,
            message: 'Not tried, because an earlier item failed',
          })),
        ],
      }
    }
  }

  return { removed, kept, failed: [] }
}

/**
 * Trash a whole agent skills folder and report what was inside.
 * The list is read after the rename, when nothing can be added under the old
 * path any more, so it is exactly what reaches the Trash.
 * @param agentPath - Reviewed agent skills folder.
 * @param reviewedIdentity - Folder identity captured at review time.
 * @returns The entries, or the folder itself when it was empty.
 * @throws When the folder changed, cannot be listed, cannot reach the Trash, or got a protected skill since the first look. It is back in place then.
 * @example await trashWholeAgentFolder('/Users/me/.cursor/skills', identity)
 */
async function trashWholeAgentFolder(
  agentPath: AbsolutePath,
  reviewedIdentity: FilesystemEntryIdentity,
): Promise<RemoveAllFromAgentResult> {
  const removed: RemovedEntry[] = []
  // Move to OS trash instead of hard-rm, but only after quarantining the
  // exact reviewed skills folder to close same-path replacement races.
  const trashName = await trashReviewedDirectory(agentPath, reviewedIdentity, {
    staleMessage: 'Reviewed agent skills folder changed since review.',
    validateSkillDirectory: false,
    inspectBeforeTrash: async (quarantinePath) => {
      const entries = await fs.readdir(quarantinePath, { withFileTypes: true })
      const [lateProtectedPath] = await findProtectedPaths(
        entries.map((entry) =>
          toAbsolutePath(join(quarantinePath, entry.name)),
        ),
      )
      if (lateProtectedPath) {
        throw new Error(
          `${basename(lateProtectedPath)} is protected and appeared since review. Rescan before deleting.`,
        )
      }
      for (const entry of entries) {
        const path = toAbsolutePath(join(agentPath, entry.name))
        removed.push({ path, kind: getRemovedEntryKind(entry) })
      }
    },
  })
  return {
    // removed is RemovedEntry[].
    removed: match(removed)
      .returnType<RemovedEntry[]>()
      .with([P._, ...P.array()], (removed) => removed)
      .with([], () => [{ path: agentPath, kind: 'folder' }])
      .exhaustive(),
    kept: [],
    failed: [],
    trashName,
  }
}

/**
 * Copy a skill folder so that the agent gets all of it or nothing. A copy that breaks
 * off would look like a skill, and its name would block the next try.
 * `skills:copyToAgents` calls it for each agent.
 * @param sourcePath - Folder to copy.
 * @param destPath - Where the copy goes; nothing may be there.
 * @returns Promise that resolves once the whole copy is in its place.
 * @throws When a file cannot be copied, or something took the place meanwhile.
 * @example await copyFolderAtOnce('/Users/me/.agents/skills/task', '/Users/me/.codex/skills/task')
 */
async function copyFolderAtOnce(
  sourcePath: AbsolutePath,
  destPath: AbsolutePath,
): Promise<void> {
  // The dot hides it: no scan takes the unfinished copy for a skill. Without the name of
  // the skill, which can be as long as the disk allows.
  const draftPath = toAbsolutePath(
    join(dirname(destPath), `.${randomUUID()}.copy`),
  )
  try {
    await fs.cp(sourcePath, draftPath, {
      recursive: true,
      verbatimSymlinks: true,
    })
    await openCopiedFolder(sourcePath, draftPath)
    // Fails when something took the place meanwhile. `rename` alone would replace an
    // empty folder of another program.
    await fs.mkdir(destPath)
    await fs.rename(draftPath, destPath).catch(async (error: unknown) => {
      // Deletes an empty folder only, so nothing that came in goes away.
      await fs.rmdir(destPath).catch(() => undefined)
      throw error
    })
    // A relative link keeps its text, and only its final place says where it leads.
    if ((await probeSkillDir(destPath)) === 'not-a-skill') {
      await fs.rename(destPath, draftPath)
      throw new Error('SKILL.md is a link that leads nowhere from there')
    }
  } catch (error) {
    // The copy of a protected skill has folders that nothing can be deleted from.
    await openCopiedFolder(sourcePath, draftPath).catch(() => undefined)
    await fs
      .rm(draftPath, { recursive: true, force: true })
      .catch(() => undefined)
    throw error
  }
}

/**
 * Read where the link of an agent leads. {@link findSymlinkTarget} calls it for each
 * link on the way.
 * @param entryPath - Absolute path without `..`.
 * @returns The target, or null when the path is no link directly in an agent's folder.
 * @example await readAgentLink('/Users/me/.claude/skills/review') // => '/Users/me/gstack/review'
 */
async function readAgentLink(
  entryPath: AbsolutePath,
): Promise<AbsolutePath | null> {
  // Compared by their real places: a link can name the folder of an agent by the path
  // behind a linked `~/.config`.
  const [parentFolder, ...agentFolders] = await Promise.all(
    [dirname(entryPath), ...AGENTS.map(({ path }) => path)].map(async (path) =>
      fs.realpath(path).catch(() => null),
    ),
  )
  if (!parentFolder || !agentFolders.includes(parentFolder)) return null
  return fs.readlink(entryPath).then(
    async (rawTarget) =>
      resolveRawSymlinkTarget(entryPath, toRawSymlinkTarget(rawTarget)),
    // A folder is no link.
    () => null,
  )
}

/**
 * Find the folder a new symlink has to point to. `skills:createSymlinks` calls it.
 *
 * An agent's own link is followed on the disk, wherever it points: the user already
 * has that link, and the window cannot choose the target. Every other path comes
 * from the window, so it has to lie in a skills folder.
 * @param skillPath - A skill folder, or the link that one agent has.
 * @returns The target of the link, or the folder itself.
 * @throws When the path is no agent link and lies outside every skills folder.
 * @example
 * // ~/.claude/skills/review -> ~/gstack/review
 * await findSymlinkTarget('/Users/me/.claude/skills/review') // => '/Users/me/gstack/review'
 * await findSymlinkTarget('/Users/me/.agents/skills/task') // => '/Users/me/.agents/skills/task'
 */
async function findSymlinkTarget(
  skillPath: AbsolutePath,
): Promise<AbsolutePath> {
  const entryPath = toAbsolutePath(resolve(skillPath))
  const visited = new Set<AbsolutePath>()
  let targetPath = entryPath
  let nextPath = await readAgentLink(entryPath)
  // The link of an agent can lead to the link of another one. The new link must not
  // depend on that one, so it goes to the end. Two links can also lead to each other.
  while (nextPath !== null && !visited.has(nextPath)) {
    visited.add(nextPath)
    targetPath = nextPath
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each link names the next one.
    nextPath = await readAgentLink(targetPath)
  }
  if (targetPath === entryPath) validatePath(entryPath, getAllowedBases())
  return targetPath
}

/**
 * Register IPC handlers for skills operations
 */
export function registerSkillsHandlers(): void {
  typedHandle(IPC_CHANNELS.SKILLS_GET_ALL, async () => {
    const scan = firstSkillScan ?? scanSkills()
    // Only the first request after launch may get a scan it did not start.
    firstSkillScan = null
    return scan
  })

  /**
   * Remove a skill from a specific agent by removing the symlink or local folder
   * @param options - skillName, agentId, linkPath
   * @returns UnlinkResult with success status and optional error
   */
  guardedHandle(IPC_CHANNELS.SKILLS_UNLINK_FROM_AGENT, async (_, options) => {
    const { agentId, linkPath } = options

    try {
      const agent = findAgentById(agentId)
      // agent can be undefined.
      return await match(agent)
        .with(undefined, async () => ({
          success: false,
          error: 'Agent not found',
        }))
        .with(P.nonNullable, async (agent) => {
          const derivedLinkPath = assertAgentSlotPath(linkPath, agent.path)
          await assertNotProtected(derivedLinkPath)
          let stats: Stats
          try {
            stats = await fs.lstat(derivedLinkPath)
          } catch (error) {
            if (errorCode(error) === 'ENOENT') {
              // Already gone — match bulk unlink's idempotent no-op behavior.
              return { success: true }
            }
            throw error
          }

          if (stats.isDirectory() && !stats.isSymbolicLink()) {
            if (options.confirmedLocalDirectoryDelete !== true) {
              return {
                success: false,
                error:
                  'Refusing to delete a local skill without explicit confirmation.',
              }
            }
            // Pre-rename gate: catch a same-path replacement before quarantining,
            // including the reused-inode case dev+ino alone misses on ext4/CI.
            if (
              !isReviewedEntryUnchanged(
                stats,
                options.reviewedDirectoryIdentity,
              )
            ) {
              return {
                success: false,
                error: 'Reviewed local skill folder changed since review.',
              }
            }
            if (!(await isValidSkillDir(derivedLinkPath))) {
              return {
                success: false,
                error:
                  'Reviewed local skill folder is no longer a valid skill.',
              }
            }

            // Quarantine before OS Trash so the commit acts on the reviewed folder,
            // not a same-path replacement created after the dialog opened.
            await trashReviewedDirectory(
              derivedLinkPath,
              options.reviewedDirectoryIdentity,
              {
                staleMessage:
                  'Reviewed local skill folder changed since review.',
                validateSkillDirectory: true,
              },
            )
            return { success: true }
          }

          return await removeLinkPathByKind(
            derivedLinkPath,
            stats,
            // options.confirmedLocalDirectoryDelete is boolean | undefined.
            match(options.confirmedLocalDirectoryDelete)
              .with(true, () => undefined)
              .with(undefined, false, () => options.targetPath)
              .exhaustive(),
          )
        })
        .exhaustive()
    } catch (error) {
      return { success: false, error: extractErrorMessage(error) }
    }
  })

  /**
   * Delete a specific agent's entire skills folder. Moves the directory to the
   * OS trash (macOS Finder Trash) so accidents are recoverable.
   *
   * Rejects paths that alias SOURCE_DIR or are shared across multiple agent
   * rows (see `SHARED_AGENT_PATHS`). Without this guard a "delete Cline" click
   * would wipe `~/.agents/skills` and cascade into every universal agent —
   * the exact v0.13.0 regression that motivated this handler rewrite.
   *
   * @param options - agentId, agentPath, and reviewed directory identity.
   * @returns RemoveAllFromAgentResult with every path that left the folder
   */
  guardedHandle(IPC_CHANNELS.SKILLS_REMOVE_ALL_FROM_AGENT, async (_, options) =>
    removeAllFromAgent(options),
  )

  /**
   * Batch delete N skills. Runs serially (for...of await) so per-item tombstone
   * creation, agent symlink walks, and manifest writes don't race each other.
   *
   * Progress: emits \`skills:deleteProgress\` after each item when N >=
   * {@link BULK_PROGRESS_THRESHOLD} so the Installed list header can show
   * "3 of 12". Smaller batches skip the event to keep small ops quiet.
   * @param options - items: Array<{ skillName, skillPath }>
   * @returns BulkDeleteResult with per-item discriminated outcome and the undo deadline
   */
  guardedHandle(
    IPC_CHANNELS.SKILLS_DELETE_BATCH,
    async (event: IpcMainInvokeEvent, options) => {
      const { items } = options
      const total = items.length
      const emitProgress = total >= BULK_PROGRESS_THRESHOLD
      const results: BulkDeleteItemResult[] = []
      const tombstoneIds: TombstoneId[] = []

      let undoExpiresAt: IsoTimestamp | undefined

      try {
        for (const [
          itemIndex,
          { skillName, skillPath, filesystemIdentity },
        ] of items.entries()) {
          try {
            await assertNotProtected(skillPath)
            // react-doctor-disable-next-line react-doctor/async-await-in-loop -- runs serially so per-item tombstone/symlink/manifest writes don't race; moveToTrash calls share mutable trash + manifest state.
            const moveResult = await moveToTrash(
              skillName,
              skillPath,
              filesystemIdentity,
            )
            tombstoneIds.push(moveResult.tombstoneId)
            results.push({
              skillName,
              outcome: 'deleted',
              tombstoneId: moveResult.tombstoneId,
              removed: moveResult.removed,
            })
          } catch (error) {
            const { message, code } = describeError(error)
            results.push({
              skillName,
              outcome: 'error',
              error: code ? { message, code } : { message },
            })
          }

          // emitProgress is boolean.
          match(emitProgress)
            .with(true, () => {
              typedSend(event.sender, IPC_CHANNELS.SKILLS_DELETE_PROGRESS, {
                current: toBatchItemIndex(itemIndex + 1),
                total: toBatchItemCount(total),
              })
            })
            .with(false, () => undefined)
            .exhaustive()
        }
      } finally {
        // One window for the whole batch, also when a progress event throws:
        // without a timer the deleted skills would stay until the next launch.
        // tombstoneIds is TombstoneId[].
        match(tombstoneIds)
          .with([P._, ...P.array()], (tombstoneIds) => {
            undoExpiresAt = startUndoWindow(tombstoneIds)
          })
          .with([], () => undefined)
          .exhaustive()
      }

      // One `removed` event per successfully-deleted skill, batched into a
      // single atomic write (dark unless the experimental flag is on).
      await recordActivityEvents(
        results
          .filter((item) => item.outcome === 'deleted')
          .map((item) => ({
            type: 'removed' as const,
            skillName: item.skillName,
          })),
      )

      const result: BulkDeleteResult = {
        items: results,
        ...(undoExpiresAt ? { undoExpiresAt } : {}),
      }
      return result
    },
  )

  /**
   * Clear reviewed orphan symlinks without calling the source-delete path.
   * Revalidates the exact links in main so a stale renderer plan cannot
   * delete live source skills or unrelated local folders.
   * @param options - orphan records and exact link paths reviewed by the user
   * @returns Per-orphan cleanup outcomes with no tombstones
   * @example clearOrphanSymlinks({ items: [{ skillName: 'abandoned', links: [...] }] })
   */
  guardedHandle(
    IPC_CHANNELS.SKILLS_CLEAR_ORPHAN_SYMLINKS,
    async (_, options) => {
      const results: ClearOrphanSymlinkItemResult[] = []
      for (const item of options.items) {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each item revalidates and unlinks cascading symlinks on disk; parallelizing fans out lstat/unlink fds (EMFILE) and loses ordered reporting for no local-fs gain.
        results.push(await clearReviewedOrphanRecord(item))
      }
      return { items: results }
    },
  )

  /**
   * Clear reviewed broken symlink slots with exact main-process revalidation.
   * Unlike generic unlink, this cleanup-only path refuses live, changed, or
   * inaccessible targets so restored user links are never removed.
   * @param options - exact broken slots selected in Symlink Health cleanup
   * @returns Per-slot unlink outcomes
   * @example clearBrokenSymlinkSlots({ items: [{ agentId: 'codex', linkName: 'task', linkPath, targetPath }] })
   */
  guardedHandle(
    IPC_CHANNELS.SKILLS_CLEAR_BROKEN_SYMLINK_SLOTS,
    async (_, options) => {
      const results: ClearBrokenSymlinkSlotItemResult[] = []
      for (const item of options.items) {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each item revalidates and unlinks a broken slot on disk; concurrent runs risk fd fan-out and lose ordered result reporting.
        results.push(await clearReviewedBrokenSymlinkSlot(item))
      }
      return { items: results }
    },
  )

  /**
   * Batch unlink N skills from a single agent. Unlink is benign (it only
   * removes one symlink/folder, doesn't touch the source), so no trash entry
   * is created. Runs serially for predictable error reporting.
   * @param options - agentId and reviewed linkPath+targetPath items.
   * @returns BulkUnlinkResult with per-item discriminated outcome
   */
  guardedHandle(
    IPC_CHANNELS.SKILLS_UNLINK_MANY_FROM_AGENT,
    async (_, options) => {
      const { agentId, items } = options
      const agent = findAgentById(agentId)
      const results: BulkUnlinkItemResult[] = []

      // agent can be undefined.
      return match(agent)
        .with(undefined, async () => {
          // No agent resolved — emit an error row per requested skill so the
          // renderer can mark each one failed individually.
          for (const { skillName } of items) {
            results.push({
              skillName,
              outcome: 'error',
              error: { message: 'Agent not found' },
            })
          }
          const result: BulkUnlinkResult = { items: results }
          return result
        })
        .with(P.nonNullable, async (agent) => {
          for (const { skillName, linkPath, targetPath } of items) {
            // react-doctor-disable-next-line react-doctor/async-await-in-loop -- runs serially for predictable error reporting; removeReviewedPathFromAgent mutates the agent's symlink/folder per item.
            const outcome = await removeReviewedPathFromAgent(
              agent.path,
              linkPath,
              targetPath,
            )
            // outcome.success is boolean.
            match(outcome)
              .with({ success: true }, (outcome) => {
                results.push({
                  skillName,
                  // outcome.wasMissing is true | undefined.
                  outcome: match(outcome.wasMissing)
                    .with(true, () => 'already-missing' as const)
                    .with(undefined, () => 'unlinked' as const)
                    .exhaustive(),
                })
              })
              .with({ success: false }, (outcome) => {
                results.push({
                  skillName,
                  outcome: 'error',
                  // outcome.code is string | undefined.
                  error: match(outcome.code)
                    .with(undefined, '', () => ({ message: outcome.error }))
                    .with(P.string, (code) => ({
                      message: outcome.error,
                      code: code,
                    }))
                    .exhaustive(),
                })
              })
              .exhaustive()
          }

          const result: BulkUnlinkResult = { items: results }
          return result
        })
        .exhaustive()
    },
  )

  /**
   * Undo one bulk delete. Delegates fully to trashService so the claim on each
   * tombstone and the restore order live in one place. Zod validates every id
   * at the IPC boundary (path-traversal block) before trashService joins it
   * under TRASH_DIR.
   * @param options - tombstoneIds (already validated by tombstoneIdSchema)
   * @returns One result per id, in request order
   */
  typedHandle(IPC_CHANNELS.SKILLS_RESTORE_DELETED, async (_, options) =>
    restoreDeletedSkills(options.tombstoneIds),
  )

  /**
   * Create symlinks for a skill to multiple agents
   * @param options - skillName for the activity log, skillPath (a skill folder, or
   *   the link an agent already has), agentIds
   * @returns CreateSymlinksResult with created count and per-agent failures
   */
  typedHandle(IPC_CHANNELS.SKILLS_CREATE_SYMLINKS, async (_, options) => {
    const { skillName, skillPath, agentIds } = options
    let created = 0
    // Names of agents that got the symlink — emitted as `created` activity
    // events after the loop (one atomic write, dark unless the flag is on).
    const createdAgentNames: string[] = []
    const failures: Array<{
      agentId: (typeof agentIds)[number]
      error: string
    }> = []

    await runLockWrite(async () => {
      // Looked up in the turn of this request: a delete before it can take the skill.
      const targetPath = await findSymlinkTarget(skillPath)
      if (!(await isValidSkillDir(targetPath))) {
        failures.push(
          ...agentIds.map((agentId) => ({
            agentId,
            error: 'Skill folder not found',
          })),
        )
        return
      }
      for (const agentId of agentIds) {
        const agent = findAgentById(agentId)
        if (!agent) {
          failures.push({ agentId, error: 'Agent not found' })
          continue
        }

        // The name of the folder, never the title in `SKILL.md`: the scan looks for
        // a skill of an agent under the name that the folder has.
        const linkPath = join(agent.path, basename(skillPath))

        try {
          // react-doctor-disable-next-line react-doctor/async-await-in-loop -- iteration mutates the shared created counter and failures array (mkdir + symlink); the gain for the bounded set of local symlinks is imperceptible.
          await fs.mkdir(agent.path, { recursive: true })

          // Atomic: attempt symlink directly, handle EEXIST
          await fs.symlink(targetPath, linkPath)
          created++
          createdAgentNames.push(agent.name)
        } catch (error) {
          if (errorCode(error) === 'EEXIST') {
            failures.push({ agentId, error: 'Already exists' })
          } else {
            failures.push({ agentId, error: extractErrorMessage(error) })
          }
        }
      }
    })

    // One `created` event per agent the skill was symlinked into.
    await recordActivityEvents(
      createdAgentNames.map((agentName) => ({
        type: 'created' as const,
        skillName,
        agentName,
      })),
    )

    return {
      success: failures.length === 0,
      created: toSymlinkCount(created),
      failures,
    }
  })

  /**
   * Copy a skill folder into other agents, with the links inside it as they are.
   * A symlink is refused: Create symlink is the action that repeats a link.
   * @param options - skillName for the activity log, sourcePath, targetAgentIds
   * @returns CopyToAgentsResult with copied count and per-agent failures
   * @example
   * // ~/.claude/skills/task is a folder: every target agent gets its own folder
   * // ~/.claude/skills/task is a symlink: no agent gets anything, each has the reason
   */
  // In the queue of Protect, because it changes folder modes of the copy at the end.
  guardedHandle(IPC_CHANNELS.SKILLS_COPY_TO_AGENTS, async (_, options) => {
    const { skillName, sourcePath, targetAgentIds } = options
    validatePath(sourcePath, getAllowedBases())
    let copied = 0
    // Names of agents that received a copy — emitted as `created` activity
    // events after the loop (one atomic write, dark unless the flag is on).
    const copiedAgentNames: string[] = []
    const failures: Array<{
      agentId: (typeof targetAgentIds)[number]
      error: string
    }> = []

    const sourceProblem = await fs.lstat(sourcePath).then(
      async (stats) => {
        if (!stats.isDirectory()) return 'Source is not a folder'
        // Another folder can have taken the place of the skill since the scan. One that
        // cannot be read goes on, and the copy then says what is wrong.
        return (await probeSkillDir(sourcePath)) === 'not-a-skill'
          ? 'Skill folder not found'
          : null
      },
      (error) => extractErrorMessage(error, 'Cannot access source skill'),
    )
    if (sourceProblem !== null) {
      return {
        success: false,
        copied: toAgentCount(0),
        failures: targetAgentIds.map((agentId) => ({
          agentId,
          error: sourceProblem,
        })),
      }
    }

    await runLockWrite(async () => {
      for (const agentId of targetAgentIds) {
        const agent = findAgentById(agentId)
        if (!agent) {
          failures.push({ agentId, error: 'Agent not found' })
          continue
        }

        // The name of the folder, as for a symlink.
        const destPath = toAbsolutePath(join(agent.path, basename(sourcePath)))

        try {
          // react-doctor-disable-next-line react-doctor/async-await-in-loop -- iteration mutates shared copied/failures and runs recursive fs.cp per agent; parallel recursive copies risk EMFILE for negligible local-fs benefit.
          await fs.mkdir(agent.path, { recursive: true })

          // Check if something already exists at the destination
          try {
            await fs.lstat(destPath)
            failures.push({ agentId, error: 'Already exists' })
            continue
          } catch (error) {
            if (errorCode(error) !== 'ENOENT') {
              failures.push({
                agentId,
                error: extractErrorMessage(
                  error,
                  'Cannot verify destination path',
                ),
              })
              continue
            }
          }

          await copyFolderAtOnce(sourcePath, destPath)
          copied++
          copiedAgentNames.push(agent.name)
        } catch (error) {
          failures.push({
            agentId,
            // Something took the place while the files were copied.
            error:
              errorCode(error) === 'EEXIST'
                ? 'Already exists'
                : extractErrorMessage(error),
          })
        }
      }
    })

    // One `created` event per agent the skill was copied into.
    await recordActivityEvents(
      copiedAgentNames.map((agentName) => ({
        type: 'created' as const,
        skillName,
        agentName,
      })),
    )

    return {
      success: failures.length === 0,
      copied: toAgentCount(copied),
      failures,
    }
  })
}
