import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path'

import { errorCode, isMissingPathError } from '@/main/utils/errorCode'
import { restoreQuarantinedPath } from '@/main/utils/restoreQuarantinedPath'
import { toAbsolutePath } from '@/shared/types'

/**
 * Filesystem layout primitives for the skill manager: the wipe-and-recopy
 * canonical install and the relative symlinks that tie agent directories back
 * to it. Ported from the skills CLI's `copyDirectory`, `createSymlink`, and
 * `cleanAndCreateDirectory` (v1.7.4) with the eve/promptscript special cases
 * dropped per the port spec.
 *
 * Internal to `skillManager/` — not part of the module's public interface.
 */

/** Files the canonical copy never carries (CLI `EXCLUDE_FILES`). */
const EXCLUDE_FILES = new Set(['metadata.json'])
/** Directories the canonical copy never descends into (CLI `EXCLUDE_DIRS`). */
const EXCLUDE_DIRS = new Set(['.git', '__pycache__', '__pypackages__'])

/**
 * True when the canonical copy pipeline always omits this entry. Verification
 * uses the same predicate because any such byte on disk is necessarily
 * user-owned, even when it happens to match upstream exactly.
 * @param name - Basename of the file or directory.
 * @param isDirectory - Whether the entry is a directory.
 * @returns true when replacement cannot recreate the entry.
 * @example isExcludedFromCanonicalCopy('metadata.json', false) // => true
 */
export function isExcludedFromCanonicalCopy(
  name: string,
  isDirectory: boolean,
): boolean {
  if (EXCLUDE_FILES.has(name)) return true
  return isDirectory && EXCLUDE_DIRS.has(name)
}

function isExcluded(name: string, isDirectory: boolean): boolean {
  return isExcludedFromCanonicalCopy(name, isDirectory)
}

/**
 * Reject source/destination pairs whose real paths overlap. This check must
 * happen against the final destination as well as any staging directory.
 * @param srcDir - Directory bytes are read from.
 * @param destDir - Directory that replacement would delete or create.
 * @throws Error when either path contains the other.
 * @example await assertPathsDoNotOverlap('/tmp/src', '/tmp/dest')
 */
export async function assertPathsDoNotOverlap(
  srcDir: string,
  destDir: string,
): Promise<void> {
  const [realSrc, realDest] = await Promise.all([
    realpathLenient(srcDir),
    realpathLenient(destDir),
  ])
  if (pathsOverlap(realSrc, realDest)) {
    throw new Error(
      `Install source and destination overlap: ${srcDir} -> ${destDir}`,
    )
  }
}

/**
 * Byte-exact port of the CLI's `sanitizeName` (`installer.ts`): lowercase,
 * runs of non `[a-z0-9._]` collapse to one dash, leading/trailing dots and
 * dashes trimmed, capped at 255 chars, empty falls back to `unnamed-skill`.
 * The lock is keyed by the raw frontmatter name while the directory on disk
 * is this sanitized form, so install, remove, and prune must all agree on it.
 * @param name - Raw skill name from frontmatter or user input.
 * @returns The directory name the skill occupies on disk.
 * @example sanitizeName('CE:Review') // => 'ce-review'
 */
export function sanitizeName(name: string): string {
  const sanitized = name
    .toLowerCase()
    .replace(/[^a-z0-9._]+/g, '-')
    .replace(/^[.\-]+|[.\-]+$/g, '')
  return sanitized.substring(0, 255) || 'unnamed-skill'
}

/**
 * Recursively copy a skill tree, dereferencing symlinks and preserving mode
 * bits. Broken symlinks are skipped with a warning rather than failing the
 * install, matching the CLI. Never called outside this module's install flow.
 * @param src - Source directory inside the extracted tree or local checkout.
 * @param dest - Destination directory, created when missing.
 */
async function copyDirectory(
  src: string,
  dest: string,
  signal?: AbortSignal,
): Promise<void> {
  await fs.mkdir(dest, { recursive: true })
  const entries = await fs.readdir(src, { withFileTypes: true })
  // Sequential on purpose: chmod ordering stays deterministic and the trees
  // are small — a skill is a handful of markdown files.
  for (const entry of entries) {
    signal?.throwIfAborted()
    if (isExcluded(entry.name, entry.isDirectory())) continue
    const srcPath = join(src, entry.name)
    const destPath = join(dest, entry.name)
    if (entry.isDirectory()) {
      await copyDirectory(srcPath, destPath, signal)
      continue
    }
    try {
      // cp with dereference flattens symlinks into their target's content,
      // which is exactly what the CLI's install layout promises.
      await fs.cp(srcPath, destPath, { dereference: true, recursive: true })
      await fs.chmod(destPath, (await fs.stat(srcPath)).mode & 0o777)
    } catch (error) {
      if (errorCode(error) === 'ENOENT' && entry.isSymbolicLink()) {
        console.warn(`skillManager: skipping broken symlink: ${srcPath}`)
        continue
      }
      throw error
    }
  }
}

/** True when `inner` is the same path as `outer` or anywhere beneath it. */
function isSameOrInside(outer: string, inner: string): boolean {
  const rel = relative(outer, inner)
  return (
    rel === '' ||
    (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
  )
}

/**
 * True when `a` and `b` are the same path or one contains the other, compared
 * on realpath-resolved absolute paths so symlinks cannot hide the overlap.
 */
function pathsOverlap(a: string, b: string): boolean {
  return isSameOrInside(a, b) || isSameOrInside(b, a)
}

/**
 * Resolve a path for overlap comparison even when it does not exist yet:
 * realpath the nearest existing ancestor form (the parent directory) and
 * re-attach the final segment, falling back to lexical resolution.
 */
async function realpathLenient(path: string): Promise<string> {
  try {
    return await fs.realpath(path)
  } catch {
    // Resolve the nearest existing ancestor and re-attach the not-yet-created
    // tail segments — a symlink higher than the direct parent must not hide
    // an overlap either. Terminates at the filesystem root, which always
    // resolves.
    const tail: string[] = [basename(path)]
    let ancestor = dirname(path)
    for (;;) {
      try {
        return join(await fs.realpath(ancestor), ...tail)
      } catch {
        const parent = dirname(ancestor)
        if (parent === ancestor) {
          // Even the filesystem root refused to resolve — realpath is broken
          // wholesale, so no symlink can hide anything anywhere. Degrade to
          // the lexical form rather than hanging the install.
          return resolve(path)
        }
        tail.unshift(basename(ancestor))
        ancestor = parent
      }
    }
  }
}

/**
 * Wipe `destDir` and recopy the skill tree into it — the CLI's canonical
 * install semantics. Reinstalls therefore never accumulate stale files.
 * Refuses when source and destination overlap: a local install pointed at
 * the canonical tree itself (or at an agent dir the copy falls back to)
 * would otherwise delete the very tree it copies from.
 * @param srcDir - Source tree (extracted repo subdir or local skill dir).
 * @param destDir - Canonical target, e.g. `~/.agents/skills/<name>`.
 * @throws Error when `srcDir` and `destDir` are the same or nested paths.
 */
export async function copySkillTree(
  srcDir: string,
  destDir: string,
  signal?: AbortSignal,
): Promise<void> {
  await assertPathsDoNotOverlap(srcDir, destDir)
  // realpath resolution is asynchronous; re-check after it so cancellation
  // cannot slip through the gap immediately before the destructive delete.
  signal?.throwIfAborted()
  await fs.rm(destDir, { recursive: true, force: true })
  await fs.mkdir(destDir, { recursive: true })
  await copyDirectory(srcDir, destDir, signal)
}

/**
 * Copy a skill tree into an agent slot that must be empty. Called when a link
 * cannot be written there. Unlike {@link copySkillTree} it never deletes what is
 * in the slot: the plain mkdir claims it and fails when anything, even a link,
 * is there. The copy is built beside the slot and renamed in when complete, so
 * one that stops halfway leaves nothing that would block the next install.
 * @param srcDir - Source tree (extracted repo subdir or local skill dir).
 * @param destDir - Agent slot, e.g. `~/.claude/skills/<name>`.
 * @throws Error when the slot is taken or cannot be written.
 * @example await copySkillTreeIntoEmptySlot('/tmp/src/a', '/home/.claude/skills/a')
 */
export async function copySkillTreeIntoEmptySlot(
  srcDir: string,
  destDir: string,
): Promise<void> {
  await assertPathsDoNotOverlap(srcDir, destDir)
  await fs.mkdir(dirname(destDir), { recursive: true })
  await fs.mkdir(destDir)
  // Hidden, so no scan lists it, and in the same folder, so rename can move it.
  const stagingDir = join(dirname(destDir), `.incoming-${randomUUID()}`)
  try {
    await copySkillTree(srcDir, stagingDir)
    // Replaces the claimed folder only while it is still empty.
    await fs.rename(stagingDir, destDir)
  } catch (error) {
    // Only this call uses the random name, so nothing of the user's is in it.
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {})
    // rmdir refuses a folder that another process has filled meanwhile.
    await fs.rmdir(destDir).catch(() => {})
    throw error
  }
}

/**
 * An entry was renamed aside and could not be moved back. Its own class because
 * install and removal must stop here: carrying on would leave the user's entry
 * under a name nobody told them about.
 */
export class DisplacedEntryError extends Error {}

/**
 * Remove one link only if it is still the reviewed one. The link is renamed
 * aside and checked again before the unlink, so an entry another process put
 * there in between is moved back instead of deleted. A link that cannot be
 * deleted is moved back too. `trashService` removes reviewed links the same way.
 * @param linkPath - Link that already passed `isReviewedLink` once.
 * @param isReviewedLink - Repeats that check on the renamed path.
 * @returns true when the link was removed; false when a newer entry was kept.
 * @throws Error when the check or unlink fails, or {@link DisplacedEntryError}
 * naming where the entry is when it could not be moved back.
 * @example await unlinkReviewedLink('/home/.cursor/skills/a', async (path) => linkNames(path, '/canon/a'))
 */
async function unlinkReviewedLink(
  linkPath: string,
  isReviewedLink: (path: string) => Promise<boolean>,
): Promise<boolean> {
  // Leaves the skill name out: a long one plus a suffix can pass the name limit.
  const asidePath = join(dirname(linkPath), `.cleanup-${randomUUID()}`)
  await fs.rename(linkPath, asidePath)
  let cleanupError: unknown
  try {
    if (await isReviewedLink(asidePath)) {
      await fs.unlink(asidePath)
      return true
    }
  } catch (error) {
    cleanupError = error
  }
  const isRestored = await restoreQuarantinedPath(
    toAbsolutePath(asidePath),
    toAbsolutePath(linkPath),
  )
  if (!isRestored) {
    throw new DisplacedEntryError(
      `${linkPath} could not be moved back. It is kept at ${asidePath}.`,
    )
  }
  if (cleanupError) throw cleanupError
  return false
}

/**
 * Read a link's text, treating "nothing there" and "not a link" as normal.
 * @param path - Path that may hold a symlink.
 * @returns The link text, or null for a missing path or a real file or folder.
 * @throws Error when the path cannot be inspected, e.g. for lack of permission.
 * @example await readLinkText('/home/.cursor/skills/a') // => '../../.agents/skills/a'
 */
async function readLinkText(path: string): Promise<string | null> {
  try {
    return await fs.readlink(path)
  } catch (error) {
    // EINVAL is how readlink reports an entry that is not a link.
    if (isMissingPathError(error) || errorCode(error) === 'EINVAL') return null
    throw error
  }
}

/**
 * True when a symlink's own text names `target`, even when `target` is gone.
 * The folder part goes through realpath, which follows `..` and nested links the
 * way the OS does; plain text math would misread `/shared/jump/../a`.
 * @param linkPath - Path that may hold a symlink.
 * @param target - Absolute path the link has to name.
 * @returns false when it is no link, names something else, or its folder is gone.
 * @throws Error when the link or its folder cannot be inspected.
 * @example await linkNames('/home/.cursor/skills/a', '/home/.agents/skills/a') // => true
 */
async function linkNames(linkPath: string, target: string): Promise<boolean> {
  const linkText = await readLinkText(linkPath)
  if (linkText === null || basename(linkText) !== basename(target)) return false
  // Joined as plain text on purpose: `join` would already fold the `..` away.
  const linkedFolder = isAbsolute(linkText)
    ? dirname(linkText)
    : `${dirname(linkPath)}${sep}${dirname(linkText)}`
  try {
    const [linkedReal, targetReal] = await Promise.all([
      fs.realpath(linkedFolder),
      fs.realpath(dirname(target)),
    ])
    return linkedReal === targetReal
  } catch (error) {
    if (isMissingPathError(error)) return false
    throw error
  }
}

/**
 * Resolve the physical directory that will contain a new symlink. Prefer the
 * final directory's realpath; if that fails, resolve its parent and fall back
 * to the lexical path only when even that is unavailable.
 */
async function resolvePhysicalLinkDir(path: string): Promise<string> {
  const resolved = resolve(path)
  try {
    return await fs.realpath(resolved)
  } catch {
    const dir = dirname(resolved)
    try {
      const realDir = await fs.realpath(dir)
      return join(realDir, basename(resolved))
    } catch {
      return resolved
    }
  }
}

/**
 * Write one relative symlink after the caller has decided the slot is safe to occupy.
 * @param target - Absolute canonical skill directory the link points at.
 * @param linkPath - Absolute agent-side path to create.
 * @example await writeRelativeSymlink('/canon/a', '/home/.claude/skills/a')
 */
async function writeRelativeSymlink(
  target: string,
  linkPath: string,
): Promise<void> {
  const linkDir = dirname(linkPath)
  await fs.mkdir(linkDir, { recursive: true })
  const relativeTarget = relative(await resolvePhysicalLinkDir(linkDir), target)
  await fs.symlink(relativeTarget, linkPath)
}

/**
 * Create `linkPath` as a relative symlink to `target`, replacing any other
 * symlink there. Called once per picked agent by a normal install. A real file or
 * folder is the user's own copy, so unlike the CLI this never deletes one. The
 * relative target is computed against the symlink's real parent so config-dir
 * symlink setups stay valid.
 * @param target - Absolute canonical skill directory the link points at.
 * @param linkPath - Absolute agent-side path to create.
 * @returns
 * - `'linked'`: the link exists and opens `target`
 * - `'occupied'`: a real file or folder is there and was left alone
 * - `'failed'`: the link could not be written
 * @throws DisplacedEntryError when a newer entry could not be put back.
 * @example await createRelativeSymlink('/canon/a', '/home/.claude/skills/a') // => 'linked'
 */
export async function createRelativeSymlink(
  target: string,
  linkPath: string,
): Promise<'linked' | 'occupied' | 'failed'> {
  try {
    // Read before the check, so the link removed below is the one checked here.
    const current = await readLinkText(linkPath)
    const occupant = await classifyUpdateSymlink(target, linkPath)
    // Already-correct links short-circuit before anything is deleted.
    if (occupant === 'correct') return 'linked'
    if (occupant === 'occupied' || occupant === 'failed') return occupant
    if (occupant === 'incorrect') {
      const isRemoved = await unlinkReviewedLink(
        linkPath,
        async (path) => (await readLinkText(path)) === current,
      )
      if (!isRemoved) return 'occupied'
    }
    await writeRelativeSymlink(target, linkPath)
    return 'linked'
  } catch (error) {
    if (error instanceof DisplacedEntryError) throw error
    return 'failed'
  }
}

/**
 * Remove `linkPath` only when it is a symlink that names `target`. Called by
 * removal for folders installs no longer write to, where a link to the removed
 * skill would dangle. Compares what the link names, not where it ends: `target`
 * may be gone already, and a link that reaches the same files another way still
 * works afterwards.
 * @param target - Absolute canonical skill directory being removed.
 * @param linkPath - Agent-side path that may hold a leftover link.
 * @returns true when a link was removed; false when nothing there names `target`.
 * @throws Error when the slot cannot be inspected or a matching link removed.
 * @example await unlinkLinkTo('/canon/a', '/home/.cursor/skills/a') // => true
 */
export async function unlinkLinkTo(
  target: string,
  linkPath: string,
): Promise<boolean> {
  if (!(await linkNames(linkPath, target))) return false
  return unlinkReviewedLink(linkPath, async (path) => linkNames(path, target))
}

/**
 * Classify an agent-side symlink without mutating it, for updates and normal
 * installs. Targets are compared after realpath resolution so a symlinked agent
 * parent cannot make a correct link look incorrect merely because its text is
 * lexically different.
 * @param target - Canonical skill directory the link should point at.
 * @param linkPath - Agent-side path to inspect.
 * @returns The occupant shape relevant to safe placement.
 * @example await classifyUpdateSymlink('/canon/a', '/home/.claude/skills/a')
 */
export async function classifyUpdateSymlink(
  target: string,
  linkPath: string,
): Promise<'correct' | 'incorrect' | 'occupied' | 'missing' | 'failed'> {
  try {
    const stats = await fs.lstat(linkPath)
    if (!stats.isSymbolicLink()) return 'occupied'
    await fs.readlink(linkPath)
    // A link is reusable only when both endpoints physically resolve. Lexically
    // normalizing a broken target can make `missing/..` look like the canonical
    // directory even though the agent cannot open the skill through it.
    const [resolvedTarget, resolvedLinkTarget] = await Promise.all([
      fs.realpath(target).catch(() => null),
      fs.realpath(linkPath).catch(() => null),
    ])
    if (!resolvedTarget || !resolvedLinkTarget) return 'incorrect'
    return resolvedLinkTarget === resolvedTarget ? 'correct' : 'incorrect'
  } catch (error) {
    if (isMissingPathError(error)) return 'missing'
    return 'failed'
  }
}

/**
 * Place an update symlink without ever deleting a real user file or directory.
 * Correct links are reused; incorrect symlinks and real occupants are
 * reported instead of unlinked because even a symlink removal can race a user write.
 * @param target - Canonical skill directory the link should point at.
 * @param linkPath - Agent-side symlink path.
 * @returns `'linked'`, `'occupied'`, or `'failed'`.
 * @example await placeUpdateSymlink('/canon/a', '/home/.claude/skills/a')
 */
export async function placeUpdateSymlink(
  target: string,
  linkPath: string,
): Promise<'linked' | 'occupied' | 'failed'> {
  try {
    const classification = await classifyUpdateSymlink(target, linkPath)
    if (classification === 'correct') return 'linked'
    // An inspection failure is not proof of occupation: reporting `occupied`
    // would tell the user a real file or directory exists at a slot whose
    // contents could not even be confirmed, and guide them to move or delete
    // something unverified.
    if (classification === 'failed') return 'failed'
    // Even an incorrect symlink is left in place: replacing it is not worth
    // a race in which a real user file appears between inspection and unlink.
    if (classification !== 'missing') return 'occupied'
    await writeRelativeSymlink(target, linkPath)
    return 'linked'
  } catch {
    return 'failed'
  }
}
