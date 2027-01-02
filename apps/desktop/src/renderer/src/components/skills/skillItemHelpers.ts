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
          // input.selectedAgentSymlinkStatus is 'valid' | 'broken' | 'inaccessible' | null.
          return match(input.selectedAgentSymlinkStatus)
            .with('valid', () => null)
            .with(null, 'broken', 'inaccessible', () => {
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
                  // No slot for the selected agent (status null) —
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
 * What a skill card and a Tree row offer for one skill: which corner button and
 * which menu items.
 */
export interface SkillItemVisibility {
  /** Show X button (delete skill entirely) — only in global view */
  showDeleteButton: boolean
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
  /** Menu item `Copy…`: there is a real folder to copy. */
  canCopy: boolean
  /** Menu item `Create symlink…`: there is a folder, or a working link, to point at. */
  canCreateSymlink: boolean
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
  'symlinks' | 'isOrphan' | 'isUnreadable' | 'filesystemIdentity'
>

/**
 * Compute which corner button and menu items a skill card and a Tree row get.
 *
 * Reads `isOrphan` directly off the skill — set by `scanOrphanSymlinks` in
 * main, where the source-skill existence check actually lives — instead of
 * re-deriving it from `symlinks`. The renderer no longer needs to know the
 * orphan rule; it only needs to know how to react to it.
 *
 * @param selectedAgentId - Currently selected agent filter (null = global view)
 * @param skill - The skill being rendered
 * @returns Visibility flags for each action
 *
 * @example
 * // Global view: the folder itself
 * getSkillItemVisibility(null, { symlinks: [], isOrphan: false })
 * // => { showDeleteButton: true, showUnlinkButton: false, canCopy: true, canCreateSymlink: true, ... }
 *
 * @example
 * // Agent view of a working link: there is no folder to copy, but the link can be repeated
 * getSkillItemVisibility('cursor', {
 *   symlinks: [{ agentId: 'cursor', status: 'valid', isLocal: false, ... }],
 *   isOrphan: false,
 * })
 * // => { showDeleteButton: false, showUnlinkButton: true, isLinked: true, canCopy: false, canCreateSymlink: true, ... }
 *
 * @example
 * // Orphan: nothing to copy or to point at. The global view deletes the dangling row.
 * getSkillItemVisibility(null, {
 *   symlinks: [{ agentId: 'cursor', status: 'broken', isLocal: false, ... }],
 *   isOrphan: true,
 * })
 * // => { showDeleteButton: true, showUnlinkButton: false, canCopy: false, canCreateSymlink: false, ... }
 *
 * @example
 * // Orphan in an agent view: the reviewed cleanup handles its broken link, not Unlink
 * getSkillItemVisibility('cursor', {
 *   symlinks: [{ agentId: 'cursor', status: 'broken', isLocal: false, ... }],
 *   isOrphan: true,
 * })
 * // => { showDeleteButton: false, showUnlinkButton: false, canCopy: false, canCreateSymlink: false, ... }
 */
export function getSkillItemVisibility(
  selectedAgentId: AgentId | null,
  skill: SkillVisibilityInput,
): SkillItemVisibility {
  const { symlinks, isOrphan, isUnreadable = false } = skill
  const selectedAgentSymlink = selectedAgentId
    ? (symlinks.find((s) => s.agentId === selectedAgentId && !s.isLocal) ??
      null)
    : null

  const selectedLocalSkillInfo = selectedAgentId
    ? (symlinks.find((s) => s.agentId === selectedAgentId && s.isLocal) ?? null)
    : null

  const isLocalSkill = Boolean(selectedLocalSkillInfo)
  const linkedSource = isLinkedSourceSkill(skill)
  const isLinked = selectedAgentSymlink?.status === 'valid'
  const isInaccessibleSkill = selectedAgentSymlink?.status === 'inaccessible'
  // Is the shared folder behind the card of any use? An orphan has none, an unreadable
  // one cannot be read, and a linked one is managed on the disk. The global view lists
  // the shared folders only. A real folder of the selected agent does not depend on it.
  const isSharedFolderUsable = !isOrphan && !isUnreadable && !linkedSource
  const showGStackBadge = isGStackManagedForAgent(skill, selectedAgentId)

  return {
    // Delete is the primary cleanup action for orphans in global view —
    // sweeping the dangling row removes every agent-side symlink at once.
    // Protected skills keep this slot visible but disabled; unprotect before deleting.
    showDeleteButton: !selectedAgentId && !linkedSource,
    // Broken and inaccessible non-local symlinks need reviewed cleanup paths
    // that recheck the target; generic unlink only stays for valid symlinks.
    showUnlinkButton: isLocalSkill || (!linkedSource && isLinked),
    isLinked,
    isLocalSkill,
    isInaccessibleSkill,
    selectedAgentSymlink,
    selectedLocalSkillInfo,
    canCopy: isLocalSkill || (!selectedAgentId && isSharedFolderUsable),
    // No Unlink is offered beside a linked source folder, so no new link either.
    canCreateSymlink:
      !linkedSource &&
      (isLocalSkill ||
        (isSharedFolderUsable && (!selectedAgentId || isLinked))),
    showGStackBadge,
  }
}

/**
 * Tailwind class with the room that a card's title line leaves for the corner
 * buttons. They are an `absolute` overlay, so without it a long name would slide
 * under them. Only the title line is as high as the buttons: `globals.css` reads the
 * variable there, and the lines below use the full width of the card.
 *
 * The X counts even though it rests at `opacity-0`: hiding a button that way
 * does not set `pointer-events: none`, so it keeps taking clicks (DESIGN.md,
 * Target sizing).
 *
 * Each value is 28px per button, 8px between the last one and the border and 4px
 * before the first, minus the card's own 16px of right padding.
 *
 * @param flags - Which corner buttons render
 * @returns
 * - 5rem: shield, bookmark and an X
 * - 3.25rem: two of the three
 * - 1.5rem: exactly one
 * - 0rem: no corner button
 * @example
 * getCardCornerSpaceClass({ showProtect: true, showBookmark: true, showRemove: true }) // => '[--card-corner-space:5rem]'
 * getCardCornerSpaceClass({ showProtect: true, showBookmark: false, showRemove: false }) // => '[--card-corner-space:1.5rem]'
 */
export function getCardCornerSpaceClass(flags: {
  showProtect: boolean
  showBookmark: boolean
  showRemove: boolean
}): `[--card-corner-space:${'5' | '3.25' | '1.5' | '0'}rem]` {
  const buttonCount = [
    flags.showProtect,
    flags.showBookmark,
    flags.showRemove,
  ].filter(Boolean).length
  if (buttonCount >= 3) return '[--card-corner-space:5rem]'
  if (buttonCount === 2) return '[--card-corner-space:3.25rem]'
  if (buttonCount === 1) return '[--card-corner-space:1.5rem]'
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
 * `contextmenu` (the card's menu) and never reaches `onClick` in Blink.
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
