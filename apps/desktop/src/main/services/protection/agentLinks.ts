import * as fs from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'

import { match } from 'ts-pattern'

import { getAllowedBases } from '@/main/services/pathValidation'
import { toRawSymlinkTarget } from '@/main/services/rawSymlinkTarget'
import { errorCode, isMissingPathError } from '@/main/utils/errorCode'
import { toAbsolutePath, type AbsolutePath } from '@/shared/types'

import type { AgentLink } from './protectionRecords'

/** A link found in a skills folder, with the folder it leads to. */
interface ResolvedAgentLink extends AgentLink {
  /** Real path of the target; null when the link leads nowhere. */
  realTarget: AbsolutePath | null
}

/** One look at every skills folder the app scans, shared by all records of a check. */
export interface SkillsFolders {
  /** Scanned folder paths by the real folder they lead to. */
  scannedByReal: ReadonlyMap<AbsolutePath, readonly AbsolutePath[]>
  links: readonly ResolvedAgentLink[]
  /** Folders whose path or content could not be read. */
  unreadable: ReadonlySet<AbsolutePath>
}

/**
 * List the links in the shared folder and in every agent folder. The check calls
 * it once and then picks the links of each protected folder.
 * @returns Links with their targets, and which real folder each scanned path is.
 * @example const folders = await readSkillsFolders()
 */
export async function readSkillsFolders(): Promise<SkillsFolders> {
  const scannedByReal = new Map<AbsolutePath, AbsolutePath[]>()
  const unreadable = new Set<AbsolutePath>()
  for (const scanned of getAllowedBases()) {
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one cheap lookup per agent; in order, so the shared folder comes first.
      const real = toAbsolutePath(await fs.realpath(scanned))
      scannedByReal.set(real, [...(scannedByReal.get(real) ?? []), scanned])
    } catch (error) {
      // isMissingPathError(error) is boolean.
      match(isMissingPathError(error))
        .with(false, () => {
          unreadable.add(scanned)
        })
        .with(true, () => undefined)
        .exhaustive()
    }
  }

  const links = await Promise.all(
    [...scannedByReal.keys()].map(async (folder) => {
      try {
        const entries = await fs.readdir(folder, { withFileTypes: true })
        const found = await Promise.all(
          entries
            .filter((entry) => entry.isSymbolicLink())
            .map(async ({ name }) =>
              readLink(toAbsolutePath(join(folder, name))),
            ),
        )
        return found.filter((link) => link !== null)
      } catch (error) {
        // A folder that vanished has no links. One that refuses to be read can
        // still have them, and the caller must not forget those.
        if (!isMissingPathError(error)) unreadable.add(folder)
        return []
      }
    }),
  )
  return { scannedByReal, links: links.flat(), unreadable }
}

/** Read one link and follow it to its end; null when it vanished meanwhile. */
async function readLink(
  linkPath: AbsolutePath,
): Promise<ResolvedAgentLink | null> {
  const target = await fs
    .readlink(linkPath)
    .then(toRawSymlinkTarget)
    .catch(() => null)
  if (target === null) return null
  const realTarget = await fs
    .realpath(linkPath)
    .then(toAbsolutePath)
    .catch(() => null)
  return { linkPath, target, realTarget }
}

/**
 * Pick the links that lead to one protected folder, for its record. A recorded
 * link that is gone stays in the record: this app refuses to unlink a protected
 * skill, so another program took it, and Restore brings it back. `npx skills
 * remove` does exactly that before it fails on the protected folder.
 * @param folders - Result of {@link readSkillsFolders}.
 * @param realPath - Real path of the protected folder.
 * @param recorded - Links recorded before.
 * @returns Links to write into the record, in a stable order.
 * @example await pickLinksTo(folders, '/Users/me/.agents/skills/rex', record.agentLinks)
 */
export async function pickLinksTo(
  folders: SkillsFolders,
  realPath: AbsolutePath,
  recorded: readonly AgentLink[],
): Promise<AgentLink[]> {
  const picked = new Map(
    folders.links
      .filter(({ realTarget }) => realTarget === realPath)
      .map(({ linkPath, target }) => [linkPath, { linkPath, target }]),
  )
  for (const link of recorded) {
    if (picked.has(link.linkPath)) continue
    // Whatever sits at the place now is the user's choice. Only an empty place,
    // or one in a folder that cannot be read, keeps the record.
    const isTaken =
      !folders.unreadable.has(toAbsolutePath(dirname(link.linkPath))) &&
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- a skill has a few links, and nearly all of them were found above.
      (await fs.lstat(link.linkPath).then(
        () => true,
        (error: unknown) => !isMissingPathError(error),
      ))
    // isTaken is boolean.
    match(isTaken)
      .with(false, () => {
        picked.set(link.linkPath, link)
      })
      .with(true, () => undefined)
      .exhaustive()
  }
  return [...picked.values()].sort((a, b) =>
    a.linkPath.localeCompare(b.linkPath),
  )
}

/**
 * Put recorded agent links back whose places are empty. Restore calls it.
 * Anything that is at the place now stays, and an agent whose own folder is gone
 * was removed by the user, so its folder is not created again. A recorded target can
 * lead to another skill by now, after a rename. Then the link gets the path of this one.
 * @param links - Links of the record.
 * @param skillPath - Real path of the restored folder.
 * @returns Promise that resolves once every link was tried.
 * @throws When a place is empty but the link cannot be created.
 * @example await recreateAgentLinks(record.agentLinks, '/Users/me/.agents/skills/rex')
 */
export async function recreateAgentLinks(
  links: readonly AgentLink[],
  skillPath: AbsolutePath,
): Promise<void> {
  for (const { linkPath, target } of links) {
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- a skill has a few links; in order, so an error names the first one that failed.
      await fs.mkdir(dirname(linkPath))
    } catch (error) {
      if (isMissingPathError(error)) continue
      if (errorCode(error) !== 'EEXIST') throw error
    }
    try {
      // Not `resolve`: it would take `..` off the text, and a folder on the way can
      // be a link.
      const reached = await fs
        .realpath(
          isAbsolute(target) ? target : `${dirname(linkPath)}/${target}`,
        )
        .catch(() => null)
      await fs.symlink(reached === skillPath ? target : skillPath, linkPath)
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error
    }
  }
}

/**
 * Resolve the folder part of a path and keep its last name, so that a link is
 * named the same way no matter which alias of the agent folder was used.
 * @param path - Path of a link that may lead nowhere.
 * @returns Real folder plus the name.
 * @throws When the folder does not exist or cannot be read.
 * @example await resolveParent('/Users/me/.cursor/skills/rex')
 */
export async function resolveParent(path: AbsolutePath): Promise<AbsolutePath> {
  return toAbsolutePath(join(await fs.realpath(dirname(path)), basename(path)))
}
