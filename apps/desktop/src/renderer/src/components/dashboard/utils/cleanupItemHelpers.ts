import { match } from 'ts-pattern'

import type { CleanupLink } from '@/renderer/src/components/skills/cleanupLinks'
import { pluralize } from '@/renderer/src/utils/pluralize'
import { SOURCE_FOLDER_LABEL } from '@/shared/constants'
import type { BulkDeleteItemResult } from '@/shared/types'

import type { SymlinkCleanupPlanItem } from './buildSymlinkCleanupPlan'

/** Text that is the same only for the same link of the same owner to the same target. */
function getLinkKey({ agentId, linkPath, targetPath }: CleanupLink): string {
  return `${agentId}:${linkPath}:${targetPath}`
}

/**
 * Checks whether a selected row still describes the exact cleanup target the user reviewed.
 * @param reviewedItem - Row from the visible review plan.
 * @param freshItem - Row rebuilt from a just-fetched scanner snapshot.
 * @returns True when destructive identity fields still match.
 * @example
 * doesFreshItemMatchReviewedItem(reviewedBroken, freshBroken) // => true
 */
export function doesFreshItemMatchReviewedItem(
  reviewedItem: SymlinkCleanupPlanItem,
  freshItem: SymlinkCleanupPlanItem | undefined,
): boolean {
  if (!freshItem || reviewedItem.kind !== freshItem.kind) return false

  // reviewedItem.kind is 'orphan-record' | 'broken-slot'.
  return match(reviewedItem)
    .with(
      { kind: 'broken-slot' },
      (reviewedItem) =>
        freshItem.kind === 'broken-slot' &&
        reviewedItem.agentId === freshItem.agentId &&
        reviewedItem.linkName === freshItem.linkName &&
        reviewedItem.linkPath === freshItem.linkPath &&
        reviewedItem.targetPath === freshItem.targetPath &&
        reviewedItem.preservedSkillPath === freshItem.preservedSkillPath,
    )
    .with({ kind: 'orphan-record' }, (reviewedItem) => {
      if (freshItem.kind !== 'orphan-record') return false
      const reviewedLinks = reviewedItem.links.map(getLinkKey)
      const freshLinks = freshItem.links.map(getLinkKey)
      return (
        reviewedItem.skillName === freshItem.skillName &&
        reviewedItem.symlinkCount === freshItem.symlinkCount &&
        reviewedLinks.length === freshLinks.length &&
        reviewedLinks.every((linkKey, index) => linkKey === freshLinks[index])
      )
    })
    .exhaustive()
}

/**
 * Checks whether a failed row after the cleanup is what is left of the reviewed one.
 * An orphan can lose some links before another one fails, and then its row still has
 * to show the reason. {@link doesFreshItemMatchReviewedItem} would call it changed.
 * @param reviewedItem - Row the user cleaned.
 * @param remainingItem - Row with the same id in the plan after the cleanup.
 * @returns True when nothing in the row is new to the user.
 * @example
 * isRestOfReviewedItem(orphanWithTwoLinks, orphanWithOneOfThem) // => true
 */
export function isRestOfReviewedItem(
  reviewedItem: SymlinkCleanupPlanItem,
  remainingItem: SymlinkCleanupPlanItem | undefined,
): boolean {
  if (
    reviewedItem.kind !== 'orphan-record' ||
    remainingItem?.kind !== 'orphan-record'
  ) {
    return doesFreshItemMatchReviewedItem(reviewedItem, remainingItem)
  }
  const reviewedLinks = new Set(reviewedItem.links.map(getLinkKey))
  return remainingItem.links.every((link) =>
    reviewedLinks.has(getLinkKey(link)),
  )
}

/**
 * Say why a row failed, one line per reason. The links of an orphan can stay for
 * different reasons, and the row shows all of them in one place.
 * @param item - Failed result of one orphan or skill.
 * @returns Every reason once, in the order of the links.
 * @example describeRowFailure({ skillName, outcome: 'error', error }) // => 'Permission denied'
 */
export function describeRowFailure({
  error,
  failedLinks = [],
}: Extract<BulkDeleteItemResult, { outcome: 'error' }>): string {
  const reasons = failedLinks.map((link) => link.error.message)
  return [...new Set([error.message, ...reasons])].join('\n')
}

/**
 * Say where the links of an orphan are, for the badge of its row.
 * @param links - Links of one orphan, at least one.
 * @returns The number of agents, the source folder, or both.
 * @example describeLinkOwners([sourceLink, cursorLink, codexLink]) // => '2 agents and ~/.agents/skills'
 * @example describeLinkOwners([sourceLink]) // => '~/.agents/skills'
 */
export function describeLinkOwners(links: readonly CleanupLink[]): string {
  const agentCount = links.filter(({ agentId }) => agentId !== null).length
  const agents = `${agentCount} ${pluralize(agentCount, 'agent')}`
  if (agentCount === links.length) return agents
  return agentCount === 0
    ? SOURCE_FOLDER_LABEL
    : `${agents} and ${SOURCE_FOLDER_LABEL}`
}
