import { match } from 'ts-pattern'

import { isGStackManagedForAgent } from '@/renderer/src/utils/gstackSkill'
import type { AgentId, Skill, SymlinkInfo } from '@/shared/types'
import { isLinkedSourceSkill } from '@/shared/types'

/**
 * Why a rendered agent-view row cannot join the bulk selection, phrased for a
 * tooltip. Computed for rows that fail {@link isBulkSelectableSkill} so a
 * disabled checkbox can explain itself instead of reading as a glitch —
 * keep the guard order in sync with that predicate.
 * @param input - The visibility flags {@link getSkillItemVisibility} already
 *   derived, plus the row's protected flag (checked first to mirror the
 *   selector's own guard order).
 * @returns The reason sentence, or `null` when the row is actually eligible.
 * @example
 * getBulkIneligibilityReason({ isProtected: true, isLocalSkill: false, selectedAgentSymlinkStatus: null })
 * // => 'Protected — unprotect to include in bulk actions'
 */
export function getBulkIneligibilityReason(input: {
  isProtected: boolean
  isLinkedSource?: boolean
  isLocalSkill: boolean
  selectedAgentSymlinkStatus: SymlinkInfo['status'] | null
}): string | null {
  // input.isProtected is boolean.
  return match(input.isProtected)
    .with(true, () => 'Protected — unprotect to include in bulk actions')
    .with(false, () => {
      // input.isLinkedSource is boolean | undefined.
      return match(input.isLinkedSource)
        .with(true, () => 'Linked source folder — manage this link on disk')
        .with(undefined, false, () => {
          // A valid non-local link for the agent IS the eligibility condition, so the
          // row is selectable and has no reason to report.
          // input.selectedAgentSymlinkStatus is SymlinkStatus | null.
          return match(input.selectedAgentSymlinkStatus)
            .with('valid', () => null)
            .with(null, 'broken', 'inaccessible', 'missing', () => {
              // input.isLocalSkill is boolean.
              return match(input.isLocalSkill)
                .with(
                  true,
                  () => 'Local folder — bulk unlink only removes symlinks',
                )
                .with(false, () => {
                  if (input.selectedAgentSymlinkStatus === 'inaccessible') {
                    return 'Inaccessible link — review it before removing'
                  }
                  if (input.selectedAgentSymlinkStatus === 'broken') {
                    return 'Broken link — use Symlink cleanup to remove it'
                  }
                  // No live slot for the selected agent (status null or 'missing') —
                  // defensive; the row filter normally keeps such skills out of agent view.
                  // Phrased as a real reason so it doesn't stutter inside the aria-label.
                  return 'No link for the selected agent'
                })
                .exhaustive()
            })
            .exhaustive()
        })
        .exhaustive()
    })
    .exhaustive()
}

/**
 * Visibility state for SkillItem action buttons.
 * Determines which buttons (delete, add, unlink) to render.
 */
export interface SkillItemVisibility {
  /** Show X button (delete skill entirely) — only in global view */
  showDeleteButton: boolean
  /**
   * Show Add button.
   * - global view: opens AddSymlinkModal
   * - agent view (skill exists in selected agent): opens CopyToAgentsModal
   */
  showAddButton: boolean
  /** Show Trash icon (unlink symlink or delete local skill from selected agent) */
  showUnlinkButton: boolean
  /** Skill is symlinked (non-local) to selected agent with valid status */
  isLinked: boolean
  /** Skill is a local (real folder) in selected agent's skills directory */
  isLocalSkill: boolean
  /** Selected agent has a symlink whose target needs manual filesystem review */
  isInaccessibleSkill: boolean
  /** The symlink for the selected agent, if any (needed for unlink handler) */
  selectedAgentSymlink: SymlinkInfo | null
  /** The local skill SymlinkInfo for the selected agent, if any (needed for delete handler) */
  selectedLocalSkillInfo: SymlinkInfo | null
  /** Show "Copy to…" context menu — only in agent view (not global, not universal) */
  showCopyButton: boolean
  /** Show G-Stack source badge/link in selected agent view */
  showGStackBadge: boolean
}

/**
 * Subset of `Skill` that `getSkillItemVisibility` actually reads. Reused by
 * the test factory so a future field addition is a one-line change instead
 * of three (function signature, factory return, factory overrides).
 */
export type SkillVisibilityInput = Pick<
  Skill,
  'symlinks' | 'isOrphan' | 'filesystemIdentity'
>

/**
 * Compute which action buttons to show on a SkillItem card.
 *
 * Reads `isOrphan` directly off the skill — set by `scanOrphanSymlinks` in
 * main, where the source-skill existence check actually lives — instead of
 * re-deriving it from `symlinks`. The renderer no longer needs to know the
 * orphan rule; it only needs to know how to react to it.
 *
 * @param selectedAgentId - Currently selected agent filter (null = global view)
 * @param skill - The skill being rendered (only `symlinks` and `isOrphan` are read)
 * @returns Visibility flags for each action button
 *
 * @example
 * // Global view (no agent filter) — show delete & add, hide unlink
 * getSkillItemVisibility(null, { symlinks: [], isOrphan: false })
 * // => { showDeleteButton: true, showAddButton: true, showUnlinkButton: false, ... }
 *
 * @example
 * // Agent filtered view with valid symlink — show unlink and add, hide delete
 * getSkillItemVisibility('cursor', {
 *   symlinks: [{ agentId: 'cursor', status: 'valid', isLocal: false, ... }],
 *   isOrphan: false,
 * })
 * // => { showDeleteButton: false, showAddButton: true, showUnlinkButton: true, isLinked: true, ... }
 *
 * @example
 * // Orphan in global view — Delete is shown so the user can sweep the
 * // dangling skill row; Add is hidden (no live source to point a new
 * // symlink at).
 * getSkillItemVisibility(null, {
 *   symlinks: [{ agentId: 'cursor', status: 'broken', isLocal: false, ... }],
 *   isOrphan: true,
 * })
 * // => { showDeleteButton: true, showAddButton: false, showUnlinkButton: false, ... }
 *
 * @example
 * // Orphan in agent view — normal Unlink stays hidden so reviewed cleanup
 * // paths handle stale broken links. Add stays hidden.
 * getSkillItemVisibility('cursor', {
 *   symlinks: [{ agentId: 'cursor', status: 'broken', isLocal: false, ... }],
 *   isOrphan: true,
 * })
 * // => { showDeleteButton: false, showAddButton: false, showUnlinkButton: false, ... }
 */
export function getSkillItemVisibility(
  selectedAgentId: AgentId | null,
  skill: SkillVisibilityInput,
): SkillItemVisibility {
  const { symlinks, isOrphan } = skill
  const selectedAgentSymlink = selectedAgentId
    ? (symlinks.find(
        (s) =>
          s.agentId === selectedAgentId &&
          (s.status === 'valid' ||
            s.status === 'broken' ||
            s.status === 'inaccessible') &&
          !s.isLocal,
      ) ?? null)
    : null

  const selectedLocalSkillInfo = selectedAgentId
    ? (symlinks.find((s) => s.agentId === selectedAgentId && s.isLocal) ?? null)
    : null

  const isLocalSkill = Boolean(selectedLocalSkillInfo)
  const linkedSource = isLinkedSourceSkill(skill)
  const hasUsableSkillInSelectedAgent =
    isLocalSkill || selectedAgentSymlink?.status === 'valid'
  const isInaccessibleSkill =
    selectedAgentSymlink !== null &&
    selectedAgentSymlink.status === 'inaccessible'
  // Orphan handling — see Skill.isOrphan for why the Add button is gated.
  // Source: scanOrphanSymlinks() in src/main/services/skillScanner.ts.
  const showGStackBadge = isGStackManagedForAgent(skill, selectedAgentId)

  return {
    // Delete is the primary cleanup action for orphans in global view —
    // sweeping the dangling row removes every agent-side symlink at once.
    // Protected skills keep this slot visible but disabled; unprotect before deleting.
    showDeleteButton: !selectedAgentId && !linkedSource,
    // Orphan skills have no live source to symlink _to_, so the Add button
    // (which opens AddSymlinkModal / CopyToAgentsModal) would surface a flow
    // that can only fail.
    showAddButton:
      (!selectedAgentId || hasUsableSkillInSelectedAgent) &&
      !isOrphan &&
      !isInaccessibleSkill &&
      !linkedSource,
    // Broken and inaccessible non-local symlinks need reviewed cleanup paths
    // that recheck the target; generic unlink only stays for valid symlinks.
    showUnlinkButton:
      isLocalSkill ||
      (!linkedSource &&
        selectedAgentSymlink !== null &&
        selectedAgentSymlink.status === 'valid'),
    isLinked:
      selectedAgentSymlink !== null && selectedAgentSymlink.status === 'valid',
    isLocalSkill,
    isInaccessibleSkill,
    selectedAgentSymlink,
    selectedLocalSkillInfo,
    // "Copy to…" opens CopyToAgentsModal which fans out from the live
    // source skill — for an orphan, that source is gone. Hide the action
    // for the same reason `showAddButton` is gated on `!isOrphan`.
    showCopyButton:
      selectedAgentId !== null &&
      hasUsableSkillInSelectedAgent &&
      !isOrphan &&
      !isInaccessibleSkill &&
      !linkedSource,
    showGStackBadge,
  }
}

/**
 * Tailwind class with the room that a card's title line leaves for the corner
 * buttons. The shield, the bookmark and the X are `absolute` overlays outside the
 * content flow, so without it the "Add" control slides under them. Only the
 * title line is as high as the buttons: `globals.css` reads the variable there,
 * and the lines below use the full width of the card.
 *
 * The X counts even though it rests at `opacity-0`: hiding a button that way
 * does not set `pointer-events: none`, so it keeps taking clicks (DESIGN.md,
 * Target sizing).
 *
 * Each value is 28px per button plus 4px of gap, minus the card's own 16px of
 * right padding.
 *
 * @param flags - Which overlay buttons render (from `getSkillItemVisibility` + `canBookmarkSkill`)
 * @returns
 * - 4.5rem: shield, bookmark and an X
 * - 2.75rem: two of the three
 * - 1rem: exactly one
 * - 0rem: no overlay button
 * @example
 * getCardCornerSpaceClass({ showProtect: true, showBookmark: true, showUnlinkButton: false, showDeleteButton: true }) // => '[--card-corner-space:4.5rem]'
 * getCardCornerSpaceClass({ showProtect: true, showBookmark: false, showUnlinkButton: false, showDeleteButton: false }) // => '[--card-corner-space:1rem]'
 */
export function getCardCornerSpaceClass(flags: {
  showProtect: boolean
  showBookmark: boolean
  showUnlinkButton: boolean
  showDeleteButton: boolean
}): `[--card-corner-space:${'4.5' | '2.75' | '1' | '0'}rem]` {
  const { showProtect, showBookmark, showUnlinkButton, showDeleteButton } =
    flags
  const hasXButton = showUnlinkButton || showDeleteButton
  // Count occupied overlay slots to compute the total stack width.
  const overlayCount = [showProtect, showBookmark, hasXButton].filter(
    Boolean,
  ).length
  if (overlayCount >= 3) return '[--card-corner-space:4.5rem]'
  if (overlayCount === 2) return '[--card-corner-space:2.75rem]'
  if (overlayCount === 1) return '[--card-corner-space:1rem]'
  return '[--card-corner-space:0rem]'
}

/**
 * What a click on a skill card means once its modifier keys are read.
 * Follows Finder and the macOS HIG: ⇧ range > ⌘ toggle > plain open.
 */
export type CardClickIntent = 'open' | 'toggle' | 'range'

/**
 * Read a card click's modifiers into an intent, so {@link SkillItem} can route
 * a ⌘-click into the bulk selection instead of opening the inspector.
 * Ctrl-click is not a toggle: on macOS it is the secondary click, which fires
 * `contextmenu` (the card's Copy to… menu) and never reaches `onClick` in Blink.
 * @param event - The click's modifier flags.
 * @returns
 * - `'range'` when ⇧ is held (⇧ wins over ⌘, so ⇧⌘-click is a range)
 * - `'toggle'` when only ⌘ is held
 * - `'open'` for a plain click
 * @example
 * getCardClickIntent({ metaKey: false, shiftKey: false }) // => 'open'
 * getCardClickIntent({ metaKey: true, shiftKey: false }) // => 'toggle'
 * getCardClickIntent({ metaKey: true, shiftKey: true }) // => 'range'
 */
export function getCardClickIntent(
  event: Pick<MouseEvent, 'metaKey' | 'shiftKey'>,
): CardClickIntent {
  // event.shiftKey is boolean.
  return match(event.shiftKey)
    .returnType<CardClickIntent>()
    .with(true, () => 'range')
    .with(false, () => {
      // event.metaKey is boolean.
      return match(event.metaKey)
        .returnType<CardClickIntent>()
        .with(true, () => 'toggle')
        .with(false, () => 'open')
        .exhaustive()
    })
    .exhaustive()
}
