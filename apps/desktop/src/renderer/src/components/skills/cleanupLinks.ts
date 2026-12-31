import { match, P } from 'ts-pattern'

import { SOURCE_FOLDER_LABEL } from '@/shared/constants'
import type { LinkOwnerName } from '@/shared/constants'
import type { AbsolutePath, AgentId, Skill } from '@/shared/types'

/** One broken link of a row that a cleanup can offer. The main process checks it again. */
export interface CleanupLink {
  /** `null` = the link is in `~/.agents/skills/` itself, like `selectedAgentId`. */
  agentId: AgentId | null
  /** The agent or the source folder, for texts. */
  ownerName: LinkOwnerName
  linkPath: AbsolutePath
  targetPath: AbsolutePath
}

/**
 * List the broken links of one row, for Delete on an orphan and for Symlink Health.
 * One list for both, so they always offer the same links.
 * @param skill - Scanned row.
 * @returns
 * - The link in the source folder first, as in the texts.
 * - Then the agent links whose target is known. Without a target the main process
 *   could not tell whether the link is still the reviewed one.
 * - Never a link that waits for Restore. The main process refuses to remove it.
 * @example
 * listCleanupLinks(skill)
 * // => [{ agentId: null, ownerName: '~/.agents/skills', linkPath, targetPath }, { agentId: 'cursor', ownerName: 'Cursor', linkPath, targetPath }]
 */
export function listCleanupLinks(
  skill: Pick<Skill, 'symlinks' | 'brokenSourceLink'>,
): CleanupLink[] {
  // skill.brokenSourceLink is BrokenSourceLink | undefined.
  const sourceLinks = match(skill.brokenSourceLink)
    .returnType<CleanupLink[]>()
    .with(P.nonNullable, ({ linkPath, targetPath }) => [
      { agentId: null, ownerName: SOURCE_FOLDER_LABEL, linkPath, targetPath },
    ])
    .with(undefined, () => [])
    .exhaustive()
  const agentLinks = skill.symlinks.flatMap(
    ({
      agentId,
      agentName,
      status,
      isLocal,
      waitsForRestore,
      linkPath,
      targetPath,
    }) =>
      status === 'broken' &&
      !isLocal &&
      !waitsForRestore &&
      targetPath !== undefined
        ? [{ agentId, ownerName: agentName, linkPath, targetPath }]
        : [],
  )
  return [...sourceLinks, ...agentLinks]
}
