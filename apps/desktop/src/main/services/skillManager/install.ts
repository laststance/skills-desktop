import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { SOURCE_DIR } from '@/main/constants'
import { errorCode, isMissingPathError } from '@/main/utils/errorCode'
import { extractErrorMessage } from '@/main/utils/errors'
import { fsyncPathOrThrow } from '@/main/utils/fsyncPath'
import { AGENT_DEFINITIONS } from '@/shared/constants'
import type { AgentId } from '@/shared/constants'
import type {
  InstallProgress,
  SkillInstallItemResult,
  SkillInstallOutcome,
} from '@/shared/types'

import { agentInstallTargets, isSourceDirAlias } from './agentSkillsDirs'
import {
  assertPathsDoNotOverlap,
  copySkillTree,
  copySkillTreeIntoEmptySlot,
  classifyUpdateSymlink,
  createRelativeSymlink,
  placeUpdateSymlink,
  sanitizeName,
} from './copyLayout'
import { discoverSkills, filterSkills, type DiscoveredSkill } from './discover'
import {
  addSkillToLock,
  computeCanonicalCopyHash,
  computeSkillFolderHash,
  getRestoredLockBytes,
  isInconclusiveLockPublication,
  readSkillLockForMutation,
  type SkillLockEntry,
} from './lockFile'
import { parseSource, type GitHubSource, type LocalSource } from './sourceParse'
import {
  fetchRepoTarball,
  resolveDefaultBranch,
  TarballError,
  type TarEntry,
} from './tarball'

/**
 * Install orchestration for the skill manager — fetch/resolve, discover,
 * filter, copy canonical, link agents, write the lock, then VERIFY the writes
 * before reporting success. Called by the IPC layer inside the app's
 * `runLockWrite` mutex, which this file deliberately does not re-acquire:
 * the read-modify-write lock updates must share one serialization domain with
 * the prune flow.
 *
 * Internal to `skillManager/` — the public seam is `index.ts`.
 */

/** Inputs for one install run. */
export interface SkillManagerInstallOptions {
  /** Source string exactly as typed/selected: shorthand, URL, or local path. */
  source: string
  /** `--skill` style filters; empty/absent installs every discovered skill. */
  skillNames?: readonly string[]
  /** App agent ids selected as symlink targets in the install modal. */
  agents: readonly AgentId[]
  onProgress?: (progress: InstallProgress) => void
  signal?: AbortSignal
  /** Internal checkpoint invoked after each committed row while the outer lock mutex is held. */
  onLockCommit?: (committedLockBytes: string) => Promise<void>
}

/**
 * Build an operation-level failure outcome, logging the raw error in the
 * main process — raw errors deliberately never cross IPC.
 */
function failureOutcome(
  error: string,
  userMessage: string,
): SkillInstallOutcome {
  console.error('skillManager: install failed', { error })
  return { success: false, results: [], userMessage }
}

export class InstallAbortError extends Error {
  constructor() {
    super('Installation cancelled')
    this.name = 'InstallAbortError'
  }
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new InstallAbortError()
}

/**
 * Write extracted tar entries into a fresh temp directory, preserving mode
 * bits so executables survive the trip into the canonical copy. Paths were
 * already traversal-hardened at parse time; the containment check here is
 * belt-and-braces for hand-built archives.
 * @param entries - Parsed archive entries with the top-level dir stripped.
 * @returns Absolute path of the temp extraction root the caller must clean up.
 */
export async function writeEntriesToTempDir(
  entries: TarEntry[],
): Promise<string> {
  const rootDir = await fs.mkdtemp(join(tmpdir(), 'skill-manager-'))
  for (const entry of entries) {
    const targetPath = join(rootDir, entry.path)
    if (entry.type === 'directory') {
      await fs.mkdir(targetPath, { recursive: true, mode: entry.mode || 0o755 })
      continue
    }
    await fs.mkdir(dirname(targetPath), { recursive: true })
    await fs.writeFile(targetPath, entry.content)
    // chmod follows the write because writeFile applies the process umask.
    if (entry.mode) await fs.chmod(targetPath, entry.mode)
  }
  return rootDir
}

/**
 * Drop the agent folders that are only another name for the shared source.
 * Called by a normal install before it links into the picked folders.
 * @param targets - Folders of the picked agents.
 * @returns The folders that need a link of their own.
 * @example await withoutSourceDirAliases(agentInstallTargets())
 * // => [{ installDir: '.claude', skillsDir: '/Users/me/.claude/skills' }]
 */
async function withoutSourceDirAliases<Target extends { skillsDir: string }>(
  targets: readonly Target[],
): Promise<Target[]> {
  const aliases = await Promise.all(
    targets.map(async (target) => isSourceDirAlias(target.skillsDir)),
  )
  // Through an alias the agent already sees the shared copy, and linking there
  // would replace that copy with a link to itself.
  return targets.filter((_, index) => !aliases[index])
}

interface VerifiedInstall {
  ok: boolean
  missing: string[]
}

/**
 * Post-write verification: the install only reports success when the
 * canonical directory, the lock entry, and every selected agent link provably
 * exist. Exists because the CLI's exit-0-on-partial-failure semantics are
 * exactly the bug this module replaces (docs/adr/0003). Update replacements
 * additionally require every agent entry to be a physically resolvable link
 * to the canonical directory, because `lstat` alone also accepts dangling links.
 * @param canonicalDir - Canonical skill directory that must exist.
 * @param agentTargets - Agent skill directories selected for this install.
 * @param sanitized - On-disk skill directory/link name.
 * @param requireCorrectSymlinks - True only for update replacement mode.
 * @returns Whether verification passed, plus every path that failed it.
 * @example await verifyInstall('/canon/a', targets, 'a', true)
 */
async function verifyInstall(
  canonicalDir: string,
  agentTargets: readonly { skillsDir: string }[],
  sanitized: string,
  requireCorrectSymlinks = false,
): Promise<VerifiedInstall> {
  const missing: string[] = []
  try {
    if (!(await fs.stat(canonicalDir)).isDirectory()) missing.push(canonicalDir)
  } catch {
    missing.push(canonicalDir)
  }
  for (const target of agentTargets) {
    const linkPath = join(target.skillsDir, sanitized)
    if (requireCorrectSymlinks) {
      if ((await classifyUpdateSymlink(canonicalDir, linkPath)) !== 'correct') {
        missing.push(linkPath)
      }
      continue
    }
    try {
      await fs.lstat(linkPath)
    } catch {
      missing.push(linkPath)
    }
  }
  return { ok: missing.length === 0, missing }
}

/** Safety constraints used when installOneSkill performs an update replacement. */
interface InstallOneSkillSafety {
  /** Digest the live canonical tree must still have immediately before replacement. */
  expectedCanonicalCopyHash?: string
  /** Lock row update resolved at check time; commit must not overwrite a changed row. */
  expectedLockEntry?: SkillLockEntry
  /** Update mode: keep every agent-side entry, including links that point elsewhere. */
  preserveRealAgentEntries?: boolean
  /** Commit checkpoint receiving the exact lock bytes accepted by the atomic writer. */
  onLockCommit?: (committedLockBytes: string) => Promise<void>
}

/** Mutable publication state shared with rollback when a helper throws midway. */
interface CanonicalReplacementState {
  backupDir: string
  backedUp: boolean
  published: boolean
  /** dev/ino of the staged tree the moment its rename landed, for rollback ownership proof. */
  publishedIdentity?: { dev: number; ino: number }
}

/** Error class for conservative update refusals, distinct from write failures. */
class AutomaticUpdateRefusalError extends Error {}

/**
 * Build the error for a real file or folder sitting where an agent link goes.
 * Shared by the check before any write and the placement after it, for both
 * install and update, so each says the same thing.
 * @param linkPath - Occupied agent-side path.
 * @param skillName - Raw skill name used in the update message.
 * @param isUpdate - True for an automatic update, which reports a skip instead.
 * @returns Error whose message is safe to show.
 * @example throw occupiedSlotError('/Users/me/.claude/skills/a', 'a', false)
 */
function occupiedSlotError(
  linkPath: string,
  skillName: string,
  isUpdate: boolean,
): Error {
  return isUpdate
    ? new AutomaticUpdateRefusalError(
        `"${skillName}" has a real file or directory in an agent slot (${linkPath}), so automatic update refused to replace it. Move that copy aside or remove it before updating.`,
      )
    : new Error(
        `${linkPath} is a real file or folder, and installing would delete it. Move or delete it, then install again.`,
      )
}

/**
 * Stop when a real file or folder sits in an agent slot: it may be the user's
 * only copy. Runs before the first write and again ahead of the canonical absent
 * window. Symlinks are rechecked later by non-destructive placement.
 * @param agentTargets - Agent slots selected for this skill.
 * @param sanitized - Canonical directory basename.
 * @param skillName - Raw skill name used in the user-facing error.
 * @param isUpdate - True for an automatic update.
 * @throws Error naming the occupied path.
 * @example await assertAgentSlotsAreReplaceable(targets, 'a', 'a', false)
 */
async function assertAgentSlotsAreReplaceable(
  agentTargets: readonly { skillsDir: string }[],
  sanitized: string,
  skillName: string,
  isUpdate: boolean,
): Promise<void> {
  for (const target of agentTargets) {
    const linkPath = join(target.skillsDir, sanitized)
    const stats = await fs.lstat(linkPath).catch(() => null)
    if (stats && !stats.isSymbolicLink()) {
      throw occupiedSlotError(linkPath, skillName, isUpdate)
    }
  }
}

type RestoreStatus = 'restored' | 'collision' | 'failed'

/**
 * Restore one directory entry without ever unlinking or overwriting an
 * existing destination object. Node's recursive fs.cp has a symlink branch
 * that unlinks even under COPYFILE_EXCL, so rollback must not delegate this.
 */
async function restoreEntryWithoutOverwrite(
  sourcePath: string,
  destinationPath: string,
): Promise<RestoreStatus> {
  let stats
  try {
    stats = await fs.lstat(sourcePath)
  } catch {
    return 'failed'
  }
  try {
    if (stats.isSymbolicLink()) {
      await fs.symlink(await fs.readlink(sourcePath), destinationPath)
      return 'restored'
    }
    if (stats.isDirectory()) {
      // The directory is created writable first: applying a read-only source
      // mode here would make every child restore fail underneath it. The
      // recorded mode is applied only after all children exist.
      await fs.mkdir(destinationPath)
      const entries = await fs.readdir(sourcePath)
      for (const entry of entries) {
        const child = await restoreEntryWithoutOverwrite(
          join(sourcePath, entry),
          join(destinationPath, entry),
        )
        if (child !== 'restored') return child
      }
      await fs.chmod(destinationPath, stats.mode & 0o777)
      return 'restored'
    }
    if (stats.isFile()) {
      await fs.copyFile(sourcePath, destinationPath, fs.constants.COPYFILE_EXCL)
      await fs.chmod(destinationPath, stats.mode & 0o777)
      return 'restored'
    }
    // FIFOs, sockets, and devices cannot be recreated safely as ordinary users.
    return 'failed'
  } catch (error) {
    return errorCode(error) === 'EEXIST' ? 'collision' : 'failed'
  }
}

/**
 * Restore a displaced directory without overwriting any occupant that appeared
 * at the canonical pathname. The mkdir is the atomic claim: once it succeeds,
 * another process cannot create the destination beneath us.
 * @param backupDir - Displaced pre-update tree.
 * @param canonicalDir - Canonical pathname to repopulate.
 * @returns Whether restoration completed exactly, hit a child collision, or failed.
 */
async function restoreBackupWithoutOverwrite(
  backupDir: string,
  canonicalDir: string,
): Promise<RestoreStatus> {
  try {
    const backupStats = await fs.lstat(backupDir)
    if (!backupStats.isDirectory()) return 'failed'
    await fs.mkdir(canonicalDir)
    const entries = await fs.readdir(backupDir)
    for (const entry of entries) {
      const child = await restoreEntryWithoutOverwrite(
        join(backupDir, entry),
        join(canonicalDir, entry),
      )
      if (child !== 'restored') return child
    }
    // The backup's own mode is restored only after every child exists: a
    // read-only mode applied earlier would strand the restore halfway with no
    // writable destination left to finish into.
    await fs.chmod(canonicalDir, backupStats.mode & 0o777)
    // The digest comparison is a final proof against metadata the custom
    // copier cannot represent; a mismatch is conservative, never destructive.
    const [backupHash, restoredHash] = await Promise.all([
      computeCanonicalCopyHash(backupDir),
      computeCanonicalCopyHash(canonicalDir),
    ])
    return backupHash === restoredHash ? 'restored' : 'collision'
  } catch {
    return 'failed'
  }
}

/** Flush every nested file before its parent directory so creation order is durable. */
async function fsyncCanonicalTree(root: string): Promise<void> {
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) await fsyncCanonicalTree(path)
    else if (entry.isFile()) await fsyncPathOrThrow(path)
  }
  await fsyncPathOrThrow(root)
}

/**
 * Move any existing canonical tree aside, verify it in the absent-path window,
 * then publish the privately staged tree. The state object is mutated before
 * every risky step so the outer catch can roll back even when this throws.
 */
async function publishStagedCanonical(
  skillName: string,
  stagingDir: string,
  canonicalDir: string,
  state: CanonicalReplacementState,
  safety: InstallOneSkillSafety,
  signal?: AbortSignal,
): Promise<void> {
  // This is the exact boundary of the first mutation to an existing install.
  throwIfAborted(signal)
  const existingStats = await fs.lstat(canonicalDir).catch(() => null)
  if (safety.expectedCanonicalCopyHash && !existingStats) {
    throw new AutomaticUpdateRefusalError(
      `"${skillName}" changed while its update was being prepared, so automatic update refused to replace it.`,
    )
  }
  if (existingStats) {
    await fs.mkdir(dirname(state.backupDir), { recursive: true })
    await fsyncPathOrThrow(dirname(state.backupDir))
    throwIfAborted(signal)
    await fs.rename(canonicalDir, state.backupDir)
    state.backedUp = true
    await fsyncPathOrThrow(dirname(canonicalDir))
    await fsyncPathOrThrow(dirname(state.backupDir))
  }
  if (safety.expectedCanonicalCopyHash) {
    const liveHash = await computeCanonicalCopyHash(state.backupDir).catch(
      () => '',
    )
    if (liveHash !== safety.expectedCanonicalCopyHash) {
      const restore = await restoreBackupWithoutOverwrite(
        state.backupDir,
        canonicalDir,
      )
      state.backedUp = restore !== 'restored'
      if (restore === 'restored') {
        // The refusal returns through no other rollback path: without flushing
        // the restored tree here a power loss can pair the old lock with a
        // vacant canonical pathname.
        await fsyncCanonicalTree(canonicalDir)
        await fsyncPathOrThrow(dirname(canonicalDir))
      }
      throw new AutomaticUpdateRefusalError(
        `"${skillName}" changed while its update was being prepared, so automatic update refused to replace it.${restore === 'restored' ? '' : ` Rollback incomplete; previous version preserved at ${state.backupDir}.`}`,
      )
    }
  }
  // The lock journal must not retire before the tree it names is durable.
  // Flush file contents first, then every parent directory affected by the
  // backup/canonical renames because those directories can be on another volume
  // from the lock file.
  await fsyncCanonicalTree(stagingDir)
  await fsyncPathOrThrow(dirname(stagingDir))
  // Capture the staged inode BEFORE the rename: the rename preserves it, so
  // this pre-rename identity is exactly what rollback may later recognize.
  // Sampling the destination afterward could record a replacement writer's
  // foreign inode as ours.
  // Fail closed on any lookup error: publishing without the staged identity
  // would leave rollback unable to recognize its own tree afterward.
  const stagedStats = await fs.lstat(stagingDir)
  await fs.rename(stagingDir, canonicalDir)
  // The rename is the point at which rollback must recognize our own tree.
  // A later parent-flush failure must not try to restore the backup over it.
  state.published = true
  state.publishedIdentity = { dev: stagedStats.dev, ino: stagedStats.ino }
  await fsyncPathOrThrow(dirname(canonicalDir))
}

/**
 * Place one canonical skill in every selected agent slot. Neither mode deletes a
 * real file or folder. Normal install also replaces symlinks that point
 * elsewhere, like the CLI, and falls back to a copy.
 */
async function placeSkillInAgents(
  skill: DiscoveredSkill,
  canonicalDir: string,
  agentTargets: readonly { installDir: string; skillsDir: string }[],
  sanitized: string,
  preserveRealAgentEntries: boolean,
): Promise<void> {
  const linkFailures: string[] = []
  for (const target of agentTargets) {
    const linkPath = join(target.skillsDir, sanitized)
    if (preserveRealAgentEntries) {
      const placement = await placeUpdateSymlink(canonicalDir, linkPath)
      if (placement === 'occupied') {
        throw occupiedSlotError(linkPath, skill.name, true)
      }
      if (placement === 'failed') linkFailures.push(target.installDir)
      continue
    }
    const placement = await createRelativeSymlink(canonicalDir, linkPath)
    // Appeared after the check that ran before the first write.
    if (placement === 'occupied') {
      throw occupiedSlotError(linkPath, skill.name, false)
    }
    if (placement === 'failed') {
      // Symlink failed — fall back to a full copy like the CLI, but only into an
      // empty slot: a folder that appeared meanwhile is one reason links fail.
      try {
        await copySkillTreeIntoEmptySlot(skill.path, linkPath)
      } catch {
        linkFailures.push(target.installDir)
      }
    }
  }
  if (linkFailures.length > 0) {
    throw new Error(`Could not place the skill in: ${linkFailures.join(', ')}`)
  }
}

/**
 * Commit the CLI-compatible lock row after filesystem placement has been
 * verified, making this atomic write the final fallible mutation.
 */
async function writeInstallLockEntry(
  skill: DiscoveredSkill,
  source: GitHubSource | LocalSource,
  refUsed: string | undefined,
  canonicalCopyHash: string,
  updateSafety: {
    requireExistingLockEntry?: boolean
    expectedLockEntry?: SkillLockEntry
    canonicalDir?: string
  } = {},
): Promise<string> {
  const skillFolderHash = await computeSkillFolderHash(skill.path)
  return addSkillToLock(
    skill.name,
    {
      canonicalCopyHash,
      source: source.type === 'github' ? source.ownerRepo : source.localPath,
      sourceType: source.type,
      sourceUrl: source.url,
      // Only a user-pinned ref is recorded; a resolved default branch is not,
      // so a later update re-resolves the moving default like the CLI does.
      ...(refUsed ? { ref: refUsed } : {}),
      ...(source.type === 'github' ? { skillPath: skill.skillFilePath } : {}),
      skillFolderHash,
    },
    {
      requireExisting: updateSafety.requireExistingLockEntry === true,
      ...(updateSafety.expectedLockEntry
        ? { expectedEntry: updateSafety.expectedLockEntry }
        : {}),
      ...(updateSafety.canonicalDir
        ? { canonicalDir: updateSafety.canonicalDir }
        : {}),
    },
  )
}

/**
 * Restore the pre-update tree when possible without deleting any occupant or
 * post-publication bytes. Returns a user-facing recovery note when the backup
 * had to remain outside the canonical location.
 */
async function rollbackCanonicalReplacement(
  canonicalDir: string,
  state: CanonicalReplacementState,
): Promise<string> {
  if (!state.backedUp) return ''
  if (state.published) {
    // Preserve the published tree too: a user may have written through an
    // agent link after publication but before the failure. Move it aside only
    // when it is still the exact inode our rename landed — a different inode
    // means another writer owns the pathname and must not be evicted.
    const currentStats = await fs.lstat(canonicalDir).catch(() => undefined)
    const stillOurs =
      currentStats !== undefined &&
      state.publishedIdentity !== undefined &&
      currentStats.dev === state.publishedIdentity.dev &&
      currentStats.ino === state.publishedIdentity.ino
    if (stillOurs) {
      await fs
        .rename(canonicalDir, `${state.backupDir}-published`)
        .catch(() => {})
    }
  }
  const restore = await restoreBackupWithoutOverwrite(
    state.backupDir,
    canonicalDir,
  )
  state.backedUp = restore !== 'restored'
  if (restore === 'restored') {
    // The forward publication already made the replacement durable; without a
    // post-order flush here a power loss could pair the old lock with the new
    // tree. A failed flush means durability is uncertain, so report honestly.
    try {
      await fsyncCanonicalTree(canonicalDir)
      await fsyncPathOrThrow(dirname(canonicalDir))
      await fsyncPathOrThrow(state.backupDir)
      // The `-published` move landed in the backups parent: power loss without
      // this flush can resurrect the published tree at the canonical pathname.
      await fsyncPathOrThrow(dirname(state.backupDir))
    } catch {
      return ` Rollback restored but could not be flushed; previous version also preserved at ${state.backupDir}.`
    }
  }
  // If another process recreated the canonical path, leave both that occupant
  // and the untouched backup in place rather than deleting bytes.
  return restore === 'restored'
    ? ''
    : ` Rollback incomplete; previous version preserved at ${state.backupDir}.`
}

/**
 * Install one skill into the canonical dir plus its agent links, then record
 * it in the lock. The hash is computed over the PRE-COPY source tree: the
 * copy drops `metadata.json` and cache dirs while the hash must stay
 * comparable to a future upstream fetch of the same folder.
 */
export async function installOneSkill(
  skill: DiscoveredSkill,
  source: GitHubSource | LocalSource,
  refUsed: string | undefined,
  agentTargets: readonly { installDir: string; skillsDir: string }[],
  onProgress?: (progress: InstallProgress) => void,
  signal?: AbortSignal,
  safety: InstallOneSkillSafety = {},
): Promise<SkillInstallItemResult> {
  const sanitized = sanitizeName(skill.name)
  const canonicalDir = join(SOURCE_DIR, sanitized)
  const replacement: CanonicalReplacementState = {
    backupDir: join(SOURCE_DIR, '.skill-backups', randomUUID()),
    backedUp: false,
    published: false,
  }
  try {
    // The batch-level guard cannot see collisions written by earlier installs.
    // Check the lock before the wipe-and-recopy because two raw keys sharing
    // one sanitized directory would otherwise silently destroy the first skill.
    const lockRead = await readSkillLockForMutation(
      safety.preserveRealAgentEntries === true,
    )
    const lock = lockRead.lock
    const collidingLockKey = Object.keys(lock.skills).find(
      (key) => key !== skill.name && sanitizeName(key) === sanitized,
    )
    if (collidingLockKey !== undefined) {
      // The refusal is based on this exact read. Advance the outer recovery
      // checkpoint before returning so a later tear cannot erase the external
      // collision row merely because this skill never reached its own commit.
      if (lockRead.content !== undefined) {
        await safety.onLockCommit?.(lockRead.content)
      }
      return {
        name: skill.name,
        success: false,
        userMessage: `"${skill.name}" cannot be installed because the existing lock entry "${collidingLockKey}" uses the same on-disk directory.`,
      }
    }
    const isUpdate = safety.preserveRealAgentEntries === true
    // An update brings only folders that already hold a link of their own.
    const linkTargets = isUpdate
      ? agentTargets
      : await withoutSourceDirAliases(agentTargets)
    // The usual case, a folder that was already there, stops before any write.
    await assertAgentSlotsAreReplaceable(
      linkTargets,
      sanitized,
      skill.name,
      isUpdate,
    )
    onProgress?.({ phase: 'copying', message: `Installing ${skill.name}...` })
    // This is the first destructive filesystem operation; a cancellation that
    // arrived during pre-write verification must not cross this boundary.
    throwIfAborted(signal)
    // Staging must not weaken the overlap guard: a self-referential local
    // install still targets the final canonical directory even though the
    // first copy lands in a sibling.
    await assertPathsDoNotOverlap(skill.path, canonicalDir)
    // Build and hash a private sibling first. The baseline therefore describes
    // exactly the bytes this operation copied, before any user process can
    // write through an already-existing agent link. The fixed-size name also
    // fits when the sanitized skill name already uses the full NAME_MAX budget.
    const stagingDir = join(SOURCE_DIR, `.incoming-${randomUUID()}`)
    let canonicalCopyHash = ''
    try {
      await copySkillTree(skill.path, stagingDir, signal)
      canonicalCopyHash = await computeCanonicalCopyHash(stagingDir, signal)
      // Agent occupants are checked again before the canonical path enters its
      // short absent window, and placement below re-checks without deleting.
      throwIfAborted(signal)
      await assertAgentSlotsAreReplaceable(
        linkTargets,
        sanitized,
        skill.name,
        isUpdate,
      )

      // While the canonical path is absent, writes through agent symlinks
      // cannot land inside it; verifying the displaced tree in that window
      // closes the staging race instead of merely narrowing it.
      await publishStagedCanonical(
        skill.name,
        stagingDir,
        canonicalDir,
        replacement,
        safety,
        signal,
      )
    } finally {
      await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {})
    }

    onProgress?.({
      phase: 'linking',
      message: `Linking ${skill.name} to agents...`,
    })
    await placeSkillInAgents(
      skill,
      canonicalDir,
      linkTargets,
      sanitized,
      safety.preserveRealAgentEntries === true,
    )

    // Every picked folder, also one that got no link because it was the shared
    // source: it may have been replaced since.
    const verification = await verifyInstall(
      canonicalDir,
      agentTargets,
      sanitized,
      safety.preserveRealAgentEntries === true,
    )
    if (!verification.ok) {
      throw new Error(
        `Install verification failed; missing: ${verification.missing.join(', ')}`,
      )
    }

    onProgress?.({
      phase: 'writing-lock',
      message: 'Recording installation...',
    })
    // The atomic lock commit is the final fallible mutation. Filesystem state
    // has already been verified, so a committed lock cannot be paired with a
    // rolled-back tree by a later verification failure.
    const committedLockBytes = await writeInstallLockEntry(
      skill,
      source,
      refUsed,
      canonicalCopyHash,
      {
        requireExistingLockEntry: safety.preserveRealAgentEntries === true,
        ...(safety.expectedLockEntry
          ? { expectedLockEntry: safety.expectedLockEntry }
          : {}),
        canonicalDir,
      },
    )
    await safety.onLockCommit?.(committedLockBytes)
    if (replacement.backedUp && !safety.preserveRealAgentEntries) {
      await fs
        .rm(replacement.backupDir, { recursive: true, force: true })
        .catch(() => {})
    }
    replacement.backedUp = false
    return { name: skill.name, success: true }
  } catch (error) {
    // A publication conflict may already have restored an intervening valid
    // lock. Checkpoint those exact bytes even though this row still fails, so
    // later torn-lock recovery cannot rewind them to a pre-batch snapshot.
    const restoredLockBytes = getRestoredLockBytes(error)
    if (restoredLockBytes !== undefined) {
      await safety.onLockCommit?.(restoredLockBytes)
    }
    // An inconclusive post-commit publication must not be rolled back: the lock
    // journal still owns recovery, and restoring the old tree here would create
    // the very v2-lock/v1-tree pair the strict commit is designed to prevent.
    const recoveryNote = isInconclusiveLockPublication(error)
      ? ' Lock publication is pending recovery; installed files were left in place.'
      : await rollbackCanonicalReplacement(canonicalDir, replacement)
    const message = `${extractErrorMessage(error)}${recoveryNote}`
    console.error(`skillManager: install of "${skill.name}" failed`, {
      error: message,
    })
    const failureKind = recoveryNote
      ? 'rollback-incomplete'
      : error instanceof AutomaticUpdateRefusalError
        ? 'update-refusal'
        : undefined
    return {
      name: skill.name,
      success: false,
      userMessage: `"${skill.name}" could not be installed: ${message}`,
      ...(failureKind ? { failureKind } : {}),
    }
  }
}

/**
 * Install skills from a GitHub repo or local directory into the universal
 * source plus the selected agents. Never throws for expected failures —
 * source errors, network errors, zero matches, per-skill copy failures all
 * come back as structured outcome entries. User cancellation throws nothing
 * either; it surfaces as a failed outcome with a cancelled message.
 * @param options - Source, optional skill filter, target agents, progress sink.
 * @returns Operation outcome with per-skill verification results.
 * @example await installSkills({ source: 'vercel-labs/skills', agents: ['claude-code'] })
 */
export async function installSkills(
  options: SkillManagerInstallOptions,
): Promise<SkillInstallOutcome> {
  const { onProgress, signal, onLockCommit } = options
  const parsed = parseSource(options.source)
  if (!parsed.ok) {
    return failureOutcome(parsed.error, parsed.userMessage)
  }
  const source = parsed.source

  let tempDir: string | null = null
  try {
    throwIfAborted(signal)

    // --- Resolve the source tree ---
    let treeRoot: string
    let explicitRef: string | undefined
    if (source.type === 'github') {
      onProgress?.({
        phase: 'fetching',
        message: `Fetching ${source.ownerRepo}...`,
      })
      explicitRef = source.ref
      const ref =
        source.ref ?? (await resolveDefaultBranch(source.ownerRepo, signal))
      throwIfAborted(signal)
      const entries = await fetchRepoTarball(source.ownerRepo, ref, signal)
      throwIfAborted(signal)
      onProgress?.({ phase: 'extracting', message: 'Extracting archive...' })
      tempDir = await writeEntriesToTempDir(entries)
      treeRoot = tempDir
    } else {
      // Local sources are copied straight from where they live.
      try {
        if (!(await fs.stat(source.localPath)).isDirectory()) {
          return failureOutcome(
            `Local source is not a directory: ${source.localPath}`,
            'The local path is not a directory.',
          )
        }
      } catch (error) {
        if (!isMissingPathError(error)) throw error
        return failureOutcome(
          `Local source does not exist: ${source.localPath}`,
          `No directory exists at ${source.localPath}.`,
        )
      }
      treeRoot = source.localPath
    }

    throwIfAborted(signal)

    // --- Discover + select ---
    const discovered = await discoverSkills(
      treeRoot,
      source.type === 'github' ? source.subpath : undefined,
    )
    if (discovered.length === 0) {
      return failureOutcome(
        'No valid skills discovered',
        'No valid skills were found in this source. A skill needs a SKILL.md with a name and description.',
      )
    }
    const filters = [
      ...(options.skillNames ?? []),
      ...(source.type === 'github' && source.skillFilter
        ? [source.skillFilter]
        : []),
    ]
    const selected =
      filters.length > 0 ? filterSkills(discovered, filters) : discovered
    if (selected.length === 0) {
      const available = discovered
        .map((skill) => skill.name)
        .sort()
        .join(', ')
      return failureOutcome(
        `No matching skills found for: ${filters.join(', ')}`,
        `No matching skills found. Available in this source: ${available}`,
      )
    }

    // --- Refuse sanitized-name collisions before anything is copied ---
    // Two distinct raw names (`Review` / `review`) can sanitize to the same
    // directory; installing both would let the second wipe-and-recopy erase
    // the first while both lock records still report success.
    const colliding = new Map<string, string[]>()
    for (const skill of selected) {
      const key = sanitizeName(skill.name)
      colliding.set(key, [...(colliding.get(key) ?? []), skill.name])
    }
    const collisions = [...colliding.values()].filter(
      (names) => names.length > 1,
    )
    if (collisions.length > 0) {
      const detail = collisions
        .map((names) => names.map((name) => `"${name}"`).join(' and '))
        .join('; ')
      return failureOutcome(
        `Sanitized directory name collision: ${detail}`,
        `These skills would install into the same directory: ${detail}. Rename one of them and try again.`,
      )
    }

    // --- Install each skill serially: lock read-modify-write must not race itself ---
    // On a first install the shared folder is still missing, and an agent folder
    // linked to it can only be recognized once it exists.
    await fs.mkdir(SOURCE_DIR, { recursive: true })
    const agentTargets = agentInstallTargets(
      AGENT_DEFINITIONS.filter((definition) =>
        options.agents.includes(definition.id),
      ),
    )
    const results: SkillInstallItemResult[] = []
    for (const skill of selected) {
      throwIfAborted(signal)
      const result = await installOneSkill(
        skill,
        source,
        explicitRef,
        agentTargets,
        onProgress,
        signal,
        { ...(onLockCommit ? { onLockCommit } : {}) },
      )
      results.push(result)
    }

    const firstFailure = results.find((result) => !result.success)
    onProgress?.({
      phase: firstFailure ? 'error' : 'complete',
      message: firstFailure
        ? 'Installation failed'
        : `${results.length} skill${results.length === 1 ? '' : 's'} installed`,
    })
    return {
      success: !firstFailure,
      results,
      ...(firstFailure?.userMessage
        ? { userMessage: firstFailure.userMessage }
        : {}),
    }
  } catch (error) {
    // A user cancel can surface either as the manager's own InstallAbortError
    // or as a raw AbortError escaping the fetch layer — check the signal.
    if (error instanceof InstallAbortError || signal?.aborted) {
      return failureOutcome('Installation cancelled', 'Installation cancelled.')
    }
    if (error instanceof TarballError) {
      return failureOutcome(error.message, error.userMessage)
    }
    const message = extractErrorMessage(error)
    return failureOutcome(message, `Installation failed: ${message}`)
  } finally {
    if (tempDir)
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }
}
