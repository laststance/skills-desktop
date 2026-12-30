import { match, P } from 'ts-pattern'

import { pluralize } from '@/renderer/src/utils/pluralize'
import type {
  AgentId,
  BulkDeleteItemResult,
  BulkDeleteResult,
  BulkUnlinkItemResult,
  BulkUnlinkResult,
  SkillCount,
  SkillName,
  SymlinkCount,
} from '@/shared/types'
import { toSymlinkCount } from '@/shared/types'

/**
 * Which list header variant is rendering:
 *  - 'global' = no agent filter active (Installed list, viewing all skills);
 *    the primary action is DELETE (tombstones the skill + cascades symlinks).
 *  - 'agent'  = agent filter active (user clicked a sidebar agent);
 *    the primary action is UNLINK (benign, does not touch the source dir).
 *
 * The extra `count: 1 | N` split is NOT just a pluralization concern — with
 * count=1 the button is allowed to show a single-item affordance, whereas
 * count>=2 surfaces the batch treatment (a progress counter from
 * {@link BULK_PROGRESS_THRESHOLD} items, etc.).
 */
export type ListHeaderView = 'global' | 'agent'
type PrimaryActionCountKind = 'zero' | 'single' | 'multi'

export interface PrimaryActionStateInput {
  view: ListHeaderView
  agentId: AgentId | null
  /** Number of items currently ticked (not intersected with visible). */
  count: SkillCount
  /** Number of items currently ticked AND visible. */
  visibleCount: SkillCount
  /**
   * Human-readable agent name (e.g. "Cursor"). When provided in agent view,
   * it is embedded directly into the primary label and aria label ("Unlink
   * from Cursor"). When omitted, a generic "agent" placeholder is used.
   */
  agentDisplayName?: string
}

export interface PrimaryActionState {
  /** Primary button text ("Delete 3 skills", "Unlink from Cursor", etc.). */
  primaryLabel: string
  /** Short primary text for the list header's compact tier ("Delete 3", "Unlink 1"). */
  compactPrimaryLabel: string
  /** aria-label with the full intent spelled out for screen readers. */
  primaryAriaLabel: string
  /** True when the primary button should be disabled (no visible-and-selected items). */
  isPrimaryDisabled: boolean
  /** Destructive styling flag — renders red accent; always true for global, always false for agent. */
  isDestructive: boolean
  /** Key used to identify the six visual states during testing/debug. */
  variantKey:
    | 'global-zero'
    | 'global-single'
    | 'global-multi'
    | 'agent-zero'
    | 'agent-single'
    | 'agent-multi'
}

/**
 * Derive the {@link InstalledListHeader} primary action's presentation from four
 * inputs using a single exhaustive match. Adding a future `view` or `count`
 * bucket forces this function to be updated (compile error) — the header will
 * never silently fall through to a default.
 *
 * @param input - view, agentId, count, visibleCount, agentDisplayName
 * @returns PrimaryActionState with labels, disabled, destructive, variant key
 * @example
 * getPrimaryActionState({ view: 'global', agentId: null, count: 3, visibleCount: 3 })
 * // => { primaryLabel: 'Delete 3 skills', compactPrimaryLabel: 'Delete 3', isDestructive: true, variantKey: 'global-multi', ... }
 * @example
 * getPrimaryActionState({ view: 'agent', agentId: 'cursor', count: 1, visibleCount: 1, agentDisplayName: 'Cursor' })
 * // => { primaryLabel: 'Unlink from Cursor', compactPrimaryLabel: 'Unlink 1', isDestructive: false, variantKey: 'agent-single', ... }
 */
export const getPrimaryActionState = ({
  view,
  agentId: _agentId,
  count,
  visibleCount,
  agentDisplayName,
}: PrimaryActionStateInput): PrimaryActionState => {
  // The primary button acts only on selected rows that survived the current
  // filter, while the adjacent selection summary owns the total hidden count.
  const actionCount = visibleCount
  // PrimaryActionCountKind exhaustively buckets every visible count into zero, single, or multi copy.
  // Matched as `number`, not SkillCount: ts-pattern narrows a branded operand to
  // `never` after the first `.with`, which kills the 0 / 1 literal arms.
  const countKind: PrimaryActionCountKind = match<number>(actionCount)
    .with(0, () => 'zero' as const)
    .with(1, () => 'single' as const)
    .with(P.number, () => 'multi' as const)
    .exhaustive()
  const isPrimaryDisabled = visibleCount === 0
  const ariaSelectionScope =
    count === visibleCount ? 'selected' : 'visible selected'
  // Fall back to "agent" when the caller doesn't know the display name yet
  // (e.g. render-before-data). Agent view is guaranteed by the match arm.
  const agentLabel = agentDisplayName ?? 'agent'
  // The compact tier keeps only the verb and count; aria-label keeps the rest.
  const compactDeleteLabel = `Delete ${actionCount}`
  const compactUnlinkLabel = `Unlink ${actionCount}`

  return match({ view, countKind })
    .with({ view: 'global', countKind: 'zero' }, () => ({
      primaryLabel: 'Delete',
      compactPrimaryLabel: compactDeleteLabel,
      primaryAriaLabel: 'No visible selected skills to delete',
      isPrimaryDisabled,
      isDestructive: true,
      variantKey: 'global-zero' as const,
    }))
    .with({ view: 'global', countKind: 'single' }, () => ({
      primaryLabel: 'Delete skill',
      compactPrimaryLabel: compactDeleteLabel,
      primaryAriaLabel: `Move ${ariaSelectionScope} skill to app trash`,
      isPrimaryDisabled,
      isDestructive: true,
      variantKey: 'global-single' as const,
    }))
    .with({ view: 'global', countKind: 'multi' }, () => ({
      primaryLabel: `Delete ${actionCount} skills`,
      compactPrimaryLabel: compactDeleteLabel,
      primaryAriaLabel: `Move ${actionCount} ${ariaSelectionScope} skills to app trash`,
      isPrimaryDisabled,
      isDestructive: true,
      variantKey: 'global-multi' as const,
    }))
    .with({ view: 'agent', countKind: 'zero' }, () => ({
      primaryLabel: 'Unlink',
      compactPrimaryLabel: compactUnlinkLabel,
      primaryAriaLabel: `No visible selected skills to unlink from ${agentLabel}`,
      isPrimaryDisabled,
      isDestructive: false,
      variantKey: 'agent-zero' as const,
    }))
    .with({ view: 'agent', countKind: 'single' }, () => ({
      primaryLabel: `Unlink from ${agentLabel}`,
      compactPrimaryLabel: compactUnlinkLabel,
      primaryAriaLabel: `Unlink ${ariaSelectionScope} skill from ${agentLabel}`,
      isPrimaryDisabled,
      isDestructive: false,
      variantKey: 'agent-single' as const,
    }))
    .with({ view: 'agent', countKind: 'multi' }, () => ({
      primaryLabel: `Unlink ${actionCount} from ${agentLabel}`,
      compactPrimaryLabel: compactUnlinkLabel,
      primaryAriaLabel: `Unlink ${actionCount} ${ariaSelectionScope} skills from ${agentLabel}`,
      isPrimaryDisabled,
      isDestructive: false,
      variantKey: 'agent-multi' as const,
    }))
    .exhaustive()
}

/**
 * Sum every orphan symlink unlink that actually reached disk: fully
 * orphan-cleared rows PLUS partial cleanups that threw mid-loop after
 * committing unlinks (error rows that still carry `removed`). Exists so
 * the result toast (`formatCascadeSummary`) and the cleanup dialog
 * (`buildCleanupSummary`) report one identical count instead of drifting when
 * only one site is edited; called by both.
 * @param result - Bulk delete outcome set from the main-process thunk.
 * @returns Total orphan symlinks removed across cleared + partial-error rows.
 * @example
 * countOrphanSymlinksRemoved({ items: [
 *   { skillName: 'a', outcome: 'orphan-cleared', removed: [{ path: '/Users/me/.cursor/skills/a', kind: 'symlink' }] },
 *   { skillName: 'b', outcome: 'error', removed: [{ path: '/Users/me/.claude/skills/b', kind: 'symlink' }], error: { message: 'EACCES', code: 'EACCES' } },
 * ] }) // => 2
 */
export const countOrphanSymlinksRemoved = (
  result: BulkDeleteResult,
): SymlinkCount =>
  toSymlinkCount(
    result.items.reduce(
      (total, item) =>
        // item.outcome is 'deleted' | 'orphan-cleared' | 'error'.
        match(item)
          .with({ outcome: 'deleted' }, () => total)
          .with(
            { outcome: 'orphan-cleared' },
            { outcome: 'error' },
            (item) => total + (item.removed?.length ?? 0),
          )
          .exhaustive(),
      0,
    ),
  )

/**
 * Build the summary string shown in the toast body after a bulk DELETE.
 *
 * The phrases are deliberately independent so the Undo-facing text only
 * counts truly restorable rows (`outcome === 'deleted'`):
 *
 *  1. **"Deleted N skills"**, or the name of the only one — tombstoned only. Drives the Undo wording in
 *     `MainContent`'s undo toast; orphan-cleared rows MUST NOT be folded in
 *     here, otherwise Undo lies about how many things will come back.
 *  2. **"Cleaned up M orphan symlinks"** — orphan-cleared rows. Communicated
 *     as a distinct phrase because there is no undo path; the user should see
 *     it as a separate, irreversible cleanup.
 *  3. **"X symlinks removed"** — cascade tally from tombstoned rows ONLY.
 *     Orphan symlinks are already counted by phrase 2; combining them would
 *     double-count.
 *  4. **"Z orphan symlinks were already gone"** — links that something else
 *     removed between the review and the cleanup.
 *  5. **"Y deletion(s) failed"** — emitted only when there are errors AND no
 *     tombstoned rows to embed the K-of-N form into.
 *
 * @param result - BulkDeleteResult from the main-process thunk.
 * @param missingOrphanSymlinkCount - Reviewed orphan links that were not there any more.
 * @returns Human-readable summary built from the phrases above.
 * @example
 * formatCascadeSummary({ items: [
 *   { skillName: 'task', outcome: 'deleted', tombstoneId: '...', removed: […] },
 *   { skillName: 'theme', outcome: 'deleted', tombstoneId: '...', removed: […] },
 * ] })
 * // => 'Deleted 2 skills. 3 symlinks removed.'
 * @example
 * // Mixed deleted + orphan-cleared — orphan stays separate from the Undo count:
 * formatCascadeSummary({ items: [
 *   { skillName: 'task', outcome: 'deleted', tombstoneId: '...', removed: […] },
 *   { skillName: 'abandoned', outcome: 'orphan-cleared', removed: […] },
 * ] })
 * // => 'Deleted task. Cleaned up 2 orphan symlinks. 1 symlink removed.'
 * @example
 * // With errors:
 * formatCascadeSummary({ items: [
 *   { skillName: 'task', outcome: 'deleted', tombstoneId: '...', removed: […] },
 *   { skillName: 'locked', outcome: 'error', error: { message: 'EACCES', code: 'EACCES' } },
 * ] })
 * // => 'Deleted 1 of 2 skills. 1 symlink removed.'
 */
export const formatCascadeSummary = (
  result: BulkDeleteResult,
  missingOrphanSymlinkCount = 0,
): string => {
  const deletedItems = result.items.filter(
    (item): item is Extract<BulkDeleteItemResult, { outcome: 'deleted' }> =>
      item.outcome === 'deleted',
  )
  const errorCount = result.items.filter(
    (item) => item.outcome === 'error',
  ).length

  const deletedCount = deletedItems.length
  const tombstonedAttempted = deletedCount + errorCount
  // A skill that lives only in an agent folder removed a folder, not a link.
  const tombstonedCascade = deletedItems.reduce(
    (sum, item) =>
      sum + item.removed.filter((entry) => entry.kind === 'symlink').length,
    0,
  )
  // Orphan tally (cleared rows + mid-loop partial-error commits) is computed by
  // the shared helper so this toast and the cleanup dialog never drift.
  const orphanSymlinks = countOrphanSymlinksRemoved(result)

  const phrases: string[] = []

  // Phrase 1 — tombstoned only. The Undo button restores exactly these rows.
  if (deletedCount > 0) {
    phrases.push(
      errorCount > 0
        ? `Deleted ${deletedCount} of ${tombstonedAttempted} ${pluralize(tombstonedAttempted, 'skill')}.`
        : `Deleted ${deletedCount === 1 ? deletedItems[0].skillName : `${deletedCount} skills`}.`,
    )
  }

  // Phrase 2 — orphan cleanup, irreversible, kept distinct from deletions.
  if (orphanSymlinks > 0) {
    phrases.push(
      `Cleaned up ${orphanSymlinks} orphan ${pluralize(orphanSymlinks, 'symlink')}.`,
    )
  }

  // Phrase 3 — cascade tally from tombstoned only (orphans counted in phrase 2).
  if (tombstonedCascade > 0) {
    phrases.push(
      `${tombstonedCascade} ${pluralize(tombstonedCascade, 'symlink')} removed.`,
    )
  }

  // Phrase 4 — links that something else removed first: not our removal, not a failure.
  if (missingOrphanSymlinkCount > 0) {
    phrases.push(
      `${missingOrphanSymlinkCount} orphan ${missingOrphanSymlinkCount === 1 ? 'symlink was' : 'symlinks were'} already gone.`,
    )
  }

  // Phrase 5 — standalone error report when no tombstoned row absorbs it.
  if (deletedCount === 0 && errorCount > 0) {
    phrases.push(`${errorCount} ${pluralize(errorCount, 'deletion')} failed.`)
  }

  return phrases.join(' ')
}

/**
 * Build the summary string for a bulk UNLINK result (no cascade tracking since
 * unlink is a single-agent op with no tombstone).
 *
 * @param result - BulkUnlinkResult
 * @param agentDisplayName - Name of the agent (e.g. "Cursor")
 * @returns Summary text
 * @example
 * formatUnlinkSummary({ items: [{ skillName: 'task', outcome: 'unlinked' }] }, 'Cursor')
 * // => 'Unlinked task from Cursor.'
 */
export const formatUnlinkSummary = (
  result: BulkUnlinkResult,
  agentDisplayName: string,
): string => {
  const countOutcome = (outcome: BulkUnlinkItemResult['outcome']): number =>
    result.items.filter((item) => item.outcome === outcome).length
  const unlinkedItems = result.items.filter(
    (item) => item.outcome === 'unlinked',
  )
  const unlinkedCount = unlinkedItems.length
  const missingCount = countOutcome('already-missing')
  const failedCount = countOutcome('error')

  // Nothing left to do and nothing went wrong: no counts to report.
  if (unlinkedCount === 0 && failedCount === 0) {
    return `Already unlinked from ${agentDisplayName}`
  }

  const phrases = [
    `Unlinked ${unlinkedCount === 1 ? unlinkedItems[0].skillName : `${unlinkedCount} skills`} from ${agentDisplayName}.`,
  ]
  if (missingCount > 0) {
    phrases.push(
      `${missingCount} ${missingCount === 1 ? 'was' : 'were'} already gone.`,
    )
  }
  if (failedCount > 0) phrases.push(`${failedCount} failed.`)
  return phrases.join(' ')
}

/**
 * The one ⇧-click range rule, shared by a card's ⇧-click and a row checkbox's
 * ⇧-click in {@link SkillItem}: the bulk-eligible names between the anchor and
 * the clicked row (inclusive), in visible order.
 *
 *  - The span is measured in `visibleOrdered` (every drawn row, eligible or
 *    not), then filtered to `eligibleNames`. ⇧-clicking an ineligible row
 *    therefore selects the eligible rows up to it and leaves it unticked.
 *  - If the anchor is null or no longer visible (e.g. filtered out), falls back
 *    to just the clicked row when it is eligible, and to `[]` when it is not.
 *    This mirrors macOS Finder: a shift-click on a fresh list selects only the
 *    clicked row.
 *  - Returns names in visible order regardless of which was clicked first
 *    (so a shift-click above the anchor yields the same array as below).
 *
 * @param anchorName - Previous single-click target (may be null on first shift-click).
 * @param targetName - Just-clicked target.
 * @param visibleOrdered - Every drawn name in display order ({@link selectVisibleSkillNames}).
 * @param eligibleNames - Names the current bulk action accepts ({@link selectBulkSelectableVisibleSkillNames}).
 * @returns
 * - The eligible names in the span, in visible order
 * - `[targetName]` for an eligible target without a visible anchor
 * - `[]` when nothing in reach is eligible (the caller treats it as a no-op)
 * @example
 * computeRangeSelection('task', 'zebra', ['alpha','task','local','zebra'], new Set(['alpha','task','zebra']))
 * // => ['task','zebra']
 * @example
 * // Anchor filtered out:
 * computeRangeSelection('removed', 'zebra', ['alpha','zebra'], new Set(['alpha','zebra']))
 * // => ['zebra']
 */
export const computeRangeSelection = (
  anchorName: SkillName | null,
  targetName: SkillName,
  visibleOrdered: SkillName[],
  eligibleNames: ReadonlySet<SkillName>,
): SkillName[] => {
  const targetOnlyRange = eligibleNames.has(targetName) ? [targetName] : []
  const targetIndex = visibleOrdered.indexOf(targetName)
  // Target not in visible list — should not happen in practice (the target was
  // just clicked) but guard the return type: no range is possible.
  if (targetIndex === -1) return targetOnlyRange

  // anchorName is SkillName | null.
  const anchorIndex = match(anchorName)
    .with(null, () => -1)
    .with(P.nonNullable, (anchorName) => visibleOrdered.indexOf(anchorName))
    .exhaustive()
  if (anchorIndex === -1) return targetOnlyRange

  const start = Math.min(anchorIndex, targetIndex)
  const end = Math.max(anchorIndex, targetIndex)
  return visibleOrdered
    .slice(start, end + 1)
    .filter((skillName) => eligibleNames.has(skillName))
}
