import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'

import { match } from 'ts-pattern'

import { errorCode, isMissingPathError } from '@/main/utils/errorCode'
import { restoreQuarantinedPath } from '@/main/utils/restoreQuarantinedPath'
import type { AbsolutePath, Brand } from '@/shared/types'
import { toAbsolutePath } from '@/shared/types'

import { type RawSymlinkTarget, toRawSymlinkTarget } from '../rawSymlinkTarget'

/**
 * How a skill sits on disk: the folder name derived from its lock key, and the
 * agent-side symlinks that name that folder. Shared by removal and by the lock
 * services, which compare lock keys with folder names.
 *
 * Internal to `skillManager/` — the public seam is `index.ts`.
 */

/**
 * Name of a skill's folder on disk. It can differ from the {@link SkillName} in the
 * lock and in `SKILL.md`: `CE:Review` lives in `ce-review`. Joining the skill's name
 * to a root would open the wrong folder.
 * @example 'ce-review'
 */
export type SkillFolderName = Brand<string, 'SkillFolderName'>

/**
 * Names a folder that is on disk, or was before a delete, by its own path. To get
 * the folder of a skill from its name, call {@link sanitizeName}.
 * @example toSkillFolderName(basename(manifest.sourcePath))
 */
export const toSkillFolderName = (value: string): SkillFolderName =>
  value as SkillFolderName

/**
 * Byte-exact port of the CLI's `sanitizeName` (`installer.ts`): lowercase,
 * runs of non `[a-z0-9._]` collapse to one dash, leading/trailing dots and
 * dashes trimmed, capped at 255 chars, empty falls back to `unnamed-skill`.
 * The lock is keyed by the raw frontmatter name while the directory on disk
 * is this sanitized form, so removal and prune must agree on it.
 * @param name - Raw skill name from frontmatter or user input.
 * @returns The directory name the skill occupies on disk.
 * @example sanitizeName('CE:Review') // => 'ce-review'
 */
export function sanitizeName(name: string): SkillFolderName {
  const sanitized = name
    .toLowerCase()
    .replace(/[^a-z0-9._]+/g, '-')
    .replace(/^[.\-]+|[.\-]+$/g, '')
  return toSkillFolderName(sanitized.substring(0, 255) || 'unnamed-skill')
}

/**
 * An entry was renamed aside and could not be moved back. Its own class because
 * removal must stop here: carrying on would leave the user's entry under a name
 * nobody told them about.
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
  linkPath: AbsolutePath,
  isReviewedLink: (path: AbsolutePath) => Promise<boolean>,
): Promise<boolean> {
  // Leaves the skill name out: a long one plus a suffix can pass the name limit.
  const asidePath = toAbsolutePath(
    join(dirname(linkPath), `.cleanup-${randomUUID()}`),
  )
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
  // isRestored is boolean.
  return match(isRestored)
    .with(false, () => {
      throw new DisplacedEntryError(
        `${linkPath} could not be moved back. It is kept at ${asidePath}.`,
      )
    })
    .with(true, () => {
      if (cleanupError) throw cleanupError
      return false
    })
    .exhaustive()
}

/**
 * Read a link's text, treating "nothing there" and "not a link" as normal.
 * @param path - Path that may hold a symlink.
 * @returns The link text, or null for a missing path or a real file or folder.
 * @throws Error when the path cannot be inspected, e.g. for lack of permission.
 * @example await readLinkText('/home/.cursor/skills/a') // => '../../.agents/skills/a'
 */
async function readLinkText(
  path: AbsolutePath,
): Promise<RawSymlinkTarget | null> {
  try {
    return toRawSymlinkTarget(await fs.readlink(path))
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
async function linkNames(
  linkPath: AbsolutePath,
  target: AbsolutePath,
): Promise<boolean> {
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
    // isMissingPathError(error) is boolean.
    return match(isMissingPathError(error))
      .with(true, () => false)
      .with(false, () => {
        throw error
      })
      .exhaustive()
  }
}

/**
 * Remove `linkPath` only when it is a symlink that names `target`. Called by
 * removal for folders the skills CLI no longer installs into, where a link to the
 * removed skill would dangle. Compares what the link names, not where it ends: `target`
 * may be gone already, and a link that reaches the same files another way still
 * works afterwards.
 * @param target - Absolute canonical skill directory being removed.
 * @param linkPath - Agent-side path that may hold a leftover link.
 * @returns true when a link was removed; false when nothing there names `target`.
 * @throws Error when the slot cannot be inspected or a matching link removed.
 * @example await unlinkLinkTo('/canon/a', '/home/.cursor/skills/a') // => true
 */
export async function unlinkLinkTo(
  target: AbsolutePath,
  linkPath: AbsolutePath,
): Promise<boolean> {
  // await linkNames(linkPath, target) is boolean.
  return match(await linkNames(linkPath, target))
    .with(false, () => false)
    .with(true, async () =>
      unlinkReviewedLink(linkPath, async (path) => linkNames(path, target)),
    )
    .exhaustive()
}
