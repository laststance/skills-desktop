import {
  BookmarkCheck,
  BookmarkPlus,
  ExternalLink,
  FileWarning,
  FolderDot,
  FolderX,
  Link2,
  Link2Off,
  Shield,
  ShieldAlert,
  ShieldCheck,
  X,
  type LucideIcon,
} from 'lucide-react'
import type React from 'react'
import { useMemo, useState } from 'react'
import { match, P } from 'ts-pattern'

import { StatusBadge } from '@/renderer/src/components/status/StatusBadge'
import { badgeVariants } from '@/renderer/src/components/ui/badge'
import { Card, CardContent } from '@/renderer/src/components/ui/card'
import { Checkbox } from '@/renderer/src/components/ui/checkbox'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/renderer/src/components/ui/tooltip'
import { useCycleEffect } from '@/renderer/src/hooks/useCycleEffect'
import { cn } from '@/renderer/src/lib/utils'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  selectBulkSelectableVisibleSkillNames,
  selectAnyInFlightRemovalSet,
  selectSelectedCount,
  selectSelectedSkillNamesSet,
  selectVisibleSkillNames,
} from '@/renderer/src/redux/selectors'
import {
  addBookmark,
  removeBookmark,
  selectBookmarkName,
  selectIsBookmarked,
  selectCategoryForSkill,
} from '@/renderer/src/redux/slices/bookmarkSlice'
import {
  openProtectDialog,
  selectIsProtected,
  selectProtectionByName,
  type SkillProtection,
} from '@/renderer/src/redux/slices/protectionSlice'
import {
  selectIsBulkOpBusy,
  selectRange,
  selectSelectionAnchor,
  selectSkill,
  setSkillToUnlink,
  toggleSelection,
} from '@/renderer/src/redux/slices/skillsSlice'
import { setBulkConfirm } from '@/renderer/src/redux/slices/uiSlice'
import {
  BULK_ITEM_FAILED_EVENT,
  getFlashEndsAt,
} from '@/renderer/src/utils/bulkOpVisuals'
import { releaseKeyboardToList } from '@/renderer/src/utils/releaseKeyboardToList'
import { GSTACK_REPOSITORY_URL, SOURCE_FOLDER_LABEL } from '@/shared/constants'
import type { AgentId, AgentName, LinkOwnerName } from '@/shared/constants'
import type { Skill, SkillName, SymlinkCount } from '@/shared/types'
import { isLinkedSourceSkill, toSymlinkCount } from '@/shared/types'

import { BookmarkCategoryPicker } from '../bookmarks/BookmarkCategoryPicker'
import { categoryAppearance } from '../bookmarks/categoryAppearance'

import { canBookmarkSkill, skillToBookmarkData } from './bookmarkHelpers'
import { computeRangeSelection } from './bulkDeleteHelpers'
import { getProtectionLabel } from './protectionCopy'
import { partitionGlobalDeleteTargets } from './reviewedDestructiveTargets'
import {
  type CardMenuPlace,
  getCardMenuPlace,
  SkillCardMenu,
} from './SkillCardMenu'
import {
  getBulkIneligibilityReason,
  getCardClickIntent,
  getCardCornerSpaceClass,
  getSkillItemVisibility,
} from './skillItemHelpers'
import { SourceLink } from './SourceLink'

// Strongly-type the `skills:bulkItemFailed` CustomEvent so the cast inside
// handleFailEvent is compile-checked instead of a freeform `as CustomEvent<…>`.
// The dispatch site lives in utils/bulkOpVisuals.ts.
declare global {
  interface WindowEventMap {
    'skills:bulkItemFailed': CustomEvent<{ skillName: SkillName }>
  }
}

/** Box of every corner button: 28px around an 18px icon. */
const CORNER_BUTTON_CLASS =
  'flex size-7 items-center justify-center rounded-md transition focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'

/** Shield and bookmark while they are off: quiet, and clear once the card is hovered. */
const CORNER_TOGGLE_OFF_CLASS =
  'text-muted-foreground opacity-80 hover:bg-foreground/10 hover:text-foreground group-hover:opacity-100 group-data-menu-open:opacity-100 focus-visible:opacity-100'

interface ProtectButtonProps {
  skillName: SkillName
  state: SkillProtection['state']
}

/** Glyph, color and hint of the shield for each state. */
const PROTECT_BUTTON_LOOKS: Record<
  SkillProtection['state'],
  { icon: LucideIcon; className: string; label: string; hint: string }
> = {
  unprotected: {
    icon: Shield,
    className: CORNER_TOGGLE_OFF_CLASS,
    label: 'Protect',
    hint: 'Protect from deletion…',
  },
  protected: {
    icon: ShieldCheck,
    className: 'text-foreground hover:bg-foreground/10',
    label: 'Protected:',
    hint: 'Protected — open for backups and Unprotect',
  },
  'partly-protected': {
    icon: ShieldCheck,
    className: 'text-foreground hover:bg-foreground/10',
    label: 'Protected in part:',
    hint: 'Protected in part — open to see its folders',
  },
  'needs-repair': {
    icon: ShieldAlert,
    className: 'text-needs-review hover:bg-foreground/10',
    label: 'Needs repair:',
    hint: 'Needs repair — open to protect it again',
  },
}

/**
 * Shield on every card that Protect can cover. It changes nothing by itself: it
 * opens {@link ProtectDialog}, so the explanation is always one click away.
 * @param props - Skill name and its protection state.
 * @returns Tooltip-wrapped shield button.
 * @example
 * <ProtectButton skillName="task" state="protected" />
 */
const ProtectButton = function ProtectButton({
  skillName,
  state,
}: ProtectButtonProps): React.ReactElement {
  const dispatch = useAppDispatch()
  const { icon: Icon, className, label, hint } = PROTECT_BUTTON_LOOKS[state]

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation()
            dispatch(openProtectDialog({ kind: 'skill', name: skillName }))
          }}
          onFocus={(event) => {
            // The dialog gives the focus back when it closes. A tooltip opened by
            // that would cover the name of the skill that was just protected.
            if (!event.currentTarget.matches(':focus-visible'))
              event.preventDefault()
          }}
          aria-haspopup="dialog"
          aria-label={`${label} ${skillName}`}
          data-testid={`skill-protect-${skillName}`}
          className={cn(CORNER_BUTTON_CLASS, className)}
        >
          <Icon className="size-4.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="left">{hint}</TooltipContent>
    </Tooltip>
  )
}

/** The card control whose edit can take its own card out of the filtered list. */
export type FilteredEditControl = 'category' | 'source'

/**
 * Runs an edit made on a card, so {@link SkillsList} can move focus to the same
 * control of a card that stays when the edit removes this one.
 */
export type FilteredEditHandler = (
  name: SkillName,
  control: FilteredEditControl,
  change: () => void,
) => void

interface SkillItemProps {
  onFilteredEdit?: FilteredEditHandler
  skill: Skill
}

interface SymlinkStatusBuckets {
  validCount: SymlinkCount
  brokenCount: SymlinkCount
  inaccessibleCount: SymlinkCount
  validAgentNames: AgentName[]
  /** Can start with the source folder, which holds a broken link of its own. */
  brokenOwnerNames: LinkOwnerName[]
  inaccessibleAgentNames: AgentName[]
}

/**
 * Groups symlink status counts outside the large card render path to keep the component under fallow complexity limits.
 * @param skill - Skill being rendered, with its agent links and the broken one in the source folder.
 * @returns Counts plus tooltip names for the global-view badges.
 * @example
 * getSymlinkStatusBuckets({ symlinks: [{ status: 'valid', agentName: 'Codex', ... }] }).validCount // => 1
 */
function getSymlinkStatusBuckets(
  skill: Pick<Skill, 'symlinks' | 'brokenSourceLink'>,
): SymlinkStatusBuckets {
  const buckets: SymlinkStatusBuckets = {
    validCount: toSymlinkCount(0),
    brokenCount: toSymlinkCount(0),
    inaccessibleCount: toSymlinkCount(0),
    validAgentNames: [],
    brokenOwnerNames: [],
    inaccessibleAgentNames: [],
  }
  if (skill.brokenSourceLink) {
    buckets.brokenCount = toSymlinkCount(1)
    buckets.brokenOwnerNames.push(SOURCE_FOLDER_LABEL)
  }

  for (const symlink of skill.symlinks) {
    // symlink.status is 'valid' | 'broken' | 'inaccessible'.
    match(symlink.status)
      .with('valid', () => {
        buckets.validCount = toSymlinkCount(buckets.validCount + 1)
        buckets.validAgentNames.push(symlink.agentName)
      })
      .with('broken', () => {
        buckets.brokenCount = toSymlinkCount(buckets.brokenCount + 1)
        buckets.brokenOwnerNames.push(symlink.agentName)
      })
      .with('inaccessible', () => {
        buckets.inaccessibleCount = toSymlinkCount(
          buckets.inaccessibleCount + 1,
        )
        buckets.inaccessibleAgentNames.push(symlink.agentName)
      })
      .exhaustive()
  }

  return buckets
}

/**
 * Decide whether this rendered row can be ticked for a bulk action.
 * @param selectedAgentId - Current agent filter, or null in global view.
 * @param eligibleNames - Visible names the bulk selectors allow in the agent
 *   view, as a Set so per-row membership stays O(1).
 * @param skillName - Skill row currently rendered by SkillItem.
 * @returns
 * - true in the global view, where every row can be ticked
 * - true in an agent view when the row is among the eligible names
 * - false otherwise; the row's checkbox stays disabled unless already ticked
 * @example
 * canBulkSelectRenderedSkill(null, new Set(), 'task') // => true
 * canBulkSelectRenderedSkill('cursor', new Set(['task']), 'tdd') // => false
 */
function canBulkSelectRenderedSkill(
  selectedAgentId: AgentId | null,
  eligibleNames: ReadonlySet<SkillName>,
  skillName: SkillName,
): boolean {
  // selectedAgentId is AgentId | null.
  return match(selectedAgentId)
    .with(null, () => true)
    .with(P.nonNullable, () => eligibleNames.has(skillName))
    .exhaustive()
}

interface GlobalStatusBadgesProps {
  buckets: SymlinkStatusBuckets
}

/**
 * Renders global-view symlink badges while keeping the already-large card component simple.
 * @param props - Precomputed symlink status buckets for one skill.
 * @returns Badge row showing valid, broken, inaccessible, or unlinked state.
 * @example
 * <GlobalStatusBadges buckets={buckets} />
 */
const GlobalStatusBadges = function GlobalStatusBadges({
  buckets,
}: GlobalStatusBadgesProps): React.ReactElement {
  const hasNoLinks =
    buckets.validCount === 0 &&
    buckets.brokenCount === 0 &&
    buckets.inaccessibleCount === 0

  return (
    <div className="flex min-w-0 items-center gap-2">
      {buckets.validCount > 0 && (
        <StatusBadge
          status="valid"
          count={buckets.validCount}
          ownerNames={buckets.validAgentNames}
        />
      )}
      {buckets.brokenCount > 0 && (
        <StatusBadge
          status="broken"
          count={buckets.brokenCount}
          ownerNames={buckets.brokenOwnerNames}
        />
      )}
      {buckets.inaccessibleCount > 0 && (
        <StatusBadge
          status="inaccessible"
          count={buckets.inaccessibleCount}
          ownerNames={buckets.inaccessibleAgentNames}
        />
      )}
      {
        // hasNoLinks is boolean.
        match(hasNoLinks)
          .with(true, () => (
            // Short, because a category can share this line in a narrow card.
            <span
              className="truncate text-xs text-muted-foreground"
              title="Not linked to any agent"
            >
              Not linked
            </span>
          ))
          .with(false, () => null)
          .exhaustive()
      }
    </div>
  )
}

/**
 * Shared amber pill styling for the three "this row needs a look" markers
 * (inaccessible link, orphan, unreadable). One string so the badges cannot
 * drift apart visually when one of them is restyled.
 */
// gap-0.5 spaces the glyph from the word at the wide tier; the sr-only word
// leaves the flow in the compact tier so the gap collapses with it.
const AMBER_STATUS_BADGE_CLASS =
  'inline-flex items-center gap-0.5 rounded-md border border-needs-review/50 bg-warning/15 px-1.5 py-0.5 text-micro font-semibold text-amber-300 shrink-0'

/**
 * Hides a title-row word in the compact tier of a card while
 * keeping it in the a11y tree (`@max-` compiles to `width < 24rem`, measured
 * on the card's content box). Single-sourced so the collapsing labels
 * can't drift onto different breakpoints ({@link SkillTitleRow}).
 */
const COMPACT_WORD_CLASS = '@max-compact:sr-only'

/**
 * One amber "this row needs a look" pill on the title row — a glyph plus a
 * word that collapses to icon-only in the card's compact tier while `role="img"`
 * keeps the accessible name. Exists so the three sibling badges
 * (inaccessible / orphan / unreadable) share one implementation.
 * @param props.icon - Lucide glyph shown at every tier.
 * @param props.word - Status word; sr-only below 24rem card width.
 * @param props.ariaLabel - Accessible name for the icon-only form.
 * @param props.title - Hover explanation of the status.
 * @param props.testId - Optional per-skill test hook.
 * @returns Amber status pill sized by the card's container tier.
 * @example
 * <AmberStatusBadge icon={FolderX} word="orphan" ariaLabel="Orphan skill — source directory is missing" title="Source directory is missing" testId="skill-orphan-badge-task" />
 */
function AmberStatusBadge({
  icon: Icon,
  word,
  ariaLabel,
  title,
  testId,
}: {
  icon: LucideIcon
  word: string
  ariaLabel: string
  title: string
  testId?: string
}) {
  return (
    <span
      // react-doctor-disable-next-line react-doctor/prefer-tag-over-role -- composed text status badge collapsed to one labelled graphic via role="img"+aria-label. <img> needs a src and cannot contain the badge text.
      role="img"
      data-testid={testId}
      className={AMBER_STATUS_BADGE_CLASS}
      aria-label={ariaLabel}
      title={title}
    >
      <Icon className="h-2.5 w-2.5" aria-hidden="true" />
      <span className={COMPACT_WORD_CLASS}>{word}</span>
    </span>
  )
}

/**
 * Says in the title row that a skill is protected, or that its protection needs
 * repair. Shows nothing for a skill that is not protected, and nothing in the icon
 * tier: without its word it would repeat the shield button of the same row and cut
 * the name to a letter or two.
 * @param props - Protection of the skill, and the test hook of its row.
 * @returns Badge for a card that is wide enough for the word, or null.
 * @example <ProtectionBadge protection={protection} testId="skill-protection-badge-rex" />
 */
function ProtectionBadge({
  protection,
  testId,
}: {
  protection: SkillProtection
  testId: string
}): React.ReactElement | null {
  const label = getProtectionLabel(protection)
  // label is string | null.
  return match(label)
    .with(null, () => null)
    .with(P.nonNullable, (label) => {
      // protection.state is one of 4 values.
      return match(protection.state)
        .with('needs-repair', () => (
          <span className="contents @max-compact:hidden">
            <AmberStatusBadge
              icon={ShieldAlert}
              word={label}
              ariaLabel="Needs repair — this skill can be deleted by another program"
              title="The folder permissions changed, or a restore did not finish"
              testId={testId}
            />
          </span>
        ))
        .with('unprotected', 'protected', 'partly-protected', () => {
          const explanation =
            protection.state === 'partly-protected'
              ? `${label} folders — the others can still be deleted outside this app`
              : `${label} — deletion is blocked, also outside this app`
          return (
            <span
              // react-doctor-disable-next-line react-doctor/prefer-tag-over-role -- composed "Protected" status pill collapsed to one labelled graphic via role="img"+aria-label. <img> needs a src and cannot contain the badge text.
              role="img"
              data-testid={testId}
              className={cn(
                badgeVariants({ variant: 'outline' }),
                'h-5 shrink-0 gap-1 border-border bg-muted px-1.5 py-0 text-micro font-semibold leading-none text-foreground @max-compact:hidden',
              )}
              aria-label={explanation}
              title={explanation}
            >
              <ShieldCheck className="h-3 w-3" aria-hidden="true" />
              <span>{label}</span>
            </span>
          )
        })
        .exhaustive()
    })
    .exhaustive()
}

interface SkillTitleRowProps {
  skill: Skill
  isLinked: boolean
  isLocalSkill: boolean
  isInaccessibleSkill: boolean
  protection: SkillProtection | undefined
  showGStackBadge: boolean
}

/**
 * Renders the name of a skill, its badges and the `G-Stack` link.
 *
 * Compact tier: `@max-compact` compiles to `width < 24rem` on the card's content
 * box, so with the 1px border it engages once the outer width drops under ~386px.
 * There the word badges (`inaccessible`, `orphan`, `unreadable`) and the `G-Stack`
 * label collapse to icon-only — the words go `sr-only` and each element keeps its
 * accessible name / `title`, the same words→glyph pattern as
 * {@link SelectionIndicator}. The tier covers the cards
 * of two, three and four columns in the usual windows, where the words would
 * cut the skill name: 336px is the narrowest card that shares a row, and a
 * single column goes down to ~232px at the {@link PANEL_MIN_WIDTH_PX} floor.
 * There `G-Stack` also leaves this line for the last line of the card
 * (`globals.css`), because beside the corner buttons the name needs the room.
 * Above the breakpoint the full words render because the budget fits them.
 * @param props - Skill state flags for one list row.
 * @returns Title line of the card.
 * @example
 * <SkillTitleRow skill={skill} isLinked={false} isLocalSkill={false} isInaccessibleSkill={false} protection={undefined} showGStackBadge={false} />
 */
const SkillTitleRow = function SkillTitleRow({
  skill,
  isLinked,
  isLocalSkill,
  isInaccessibleSkill,
  protection,
  showGStackBadge,
}: SkillTitleRowProps): React.ReactElement {
  return (
    <div className="bookmark-card-title flex items-start gap-2">
      <h3 className="font-medium truncate flex min-w-0 flex-1 items-center gap-1.5">
        {
          // isLinked is boolean.
          match(isLinked)
            .with(true, () => (
              <Link2
                className="h-3.5 w-3.5 shrink-0 text-success/70"
                aria-label="Linked skill"
              />
            ))
            .with(false, () => null)
            .exhaustive()
        }
        {
          // isLocalSkill is boolean.
          match(isLocalSkill)
            .with(true, () => (
              <FolderDot
                className="h-3.5 w-3.5 shrink-0 text-local/70"
                aria-label="Local skill"
              />
            ))
            .with(false, () => null)
            .exhaustive()
        }
        {/* Narrow columns cut long names, so hovering shows the whole one. */}
        <span className="truncate" title={skill.name}>
          {skill.name}
        </span>
        {
          // protection is SkillProtection | undefined.
          match(protection)
            .with(P.nonNullable, (protection) => (
              <ProtectionBadge
                protection={protection}
                testId={`skill-protection-badge-${skill.name}`}
              />
            ))
            .with(undefined, () => null)
            .exhaustive()
        }
        {
          // isInaccessibleSkill is boolean.
          match(isInaccessibleSkill)
            .with(true, () => (
              <AmberStatusBadge
                icon={Link2Off}
                word="inaccessible"
                ariaLabel="Inaccessible link — manual review required"
                title="Target cannot be verified — review this link before removing it"
                testId={`skill-inaccessible-badge-${skill.name}`}
              />
            ))
            .with(false, () => null)
            .exhaustive()
        }
        {skill.isOrphan && (
          <AmberStatusBadge
            icon={FolderX}
            word="orphan"
            ariaLabel="Orphan skill — source directory is missing"
            title="Source directory is missing — use Cleanup to remove the dangling symlinks"
            testId={`skill-orphan-badge-${skill.name}`}
          />
        )}
        {skill.isUnreadable && (
          <AmberStatusBadge
            icon={FileWarning}
            word="unreadable"
            ariaLabel="Unreadable skill — SKILL.md could not be read"
            title="SKILL.md could not be read, so this folder cannot be confirmed as a skill — check its permissions"
            testId={`skill-unreadable-badge-${skill.name}`}
          />
        )}
      </h3>
      {
        // showGStackBadge is boolean.
        match(showGStackBadge)
          .with(true, () => (
            <div className="bookmark-card-actions flex shrink-0 items-center gap-1">
              <a
                href={GSTACK_REPOSITORY_URL}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-sky-400/40 bg-sky-500/15 px-1.5 text-micro font-semibold text-sky-300 transition-colors hover:bg-sky-500/25"
                // aria-label starts with the visible "G-Stack" word (WCAG 2.5.3).
                aria-label="G-Stack — open GitHub repository"
                title="G-Stack — open GitHub repository"
              >
                <span className={COMPACT_WORD_CLASS}>G-Stack</span>
                <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
              </a>
            </div>
          ))
          .with(false, () => null)
          .exhaustive()
      }
    </div>
  )
}

/**
 * Single skill card in the skills list.
 *
 * Renders a bulk-selection checkbox, the skill's name and metadata, and — in
 * agent view or for local skills — a per-row X button. During an in-flight
 * bulk op the row fades to `opacity-50`; rows that errored out of a bulk op
 * flash a red left edge for {@link FAILED_ROW_FLASH_MS} via the
 * `skills:bulkItemFailed` custom event so the survivors are easy to spot.
 */
export const SkillItem = function SkillItem({
  skill,
  onFilteredEdit,
}: SkillItemProps): React.ReactElement {
  const dispatch = useAppDispatch()
  const selectedSkill = useAppSelector((state) => state.skills.selectedSkill)
  const { selectedAgentId } = useAppSelector((state) => state.ui)
  const { items: agents } = useAppSelector((state) => state.agents)
  // Two agent links to one folder are two skills with the same path.
  const isSelected =
    selectedSkill?.path === skill.path && selectedSkill.name === skill.name
  const bookmarkName = useAppSelector((state) =>
    selectBookmarkName(state, skill),
  )
  const isBookmarked = useAppSelector((state) =>
    selectIsBookmarked(state, bookmarkName),
  )
  const protection = useAppSelector((state) =>
    selectProtectionByName(state).get(skill.name),
  )
  const isProtected = useAppSelector((state) =>
    selectIsProtected(state, skill.name),
  )
  const showBookmark = canBookmarkSkill(skill)
  const category = useAppSelector((state) =>
    selectCategoryForSkill(state, bookmarkName),
  )
  const [pickerOpen, setPickerOpen] = useState(false)
  const applyFilteredEdit = (
    control: FilteredEditControl,
    change: () => void,
  ): void => {
    if (onFilteredEdit) onFilteredEdit(skill.name, control, change)
    else change()
  }
  const applyBookmarkEdit = (change: () => void): void =>
    applyFilteredEdit('category', change)

  const selectedNamesSet = useAppSelector(selectSelectedSkillNamesSet)
  // Per-row boolean subscription: unaffected rows keep a stable `false` and
  // skip the re-render each time the union Set's identity changes.
  const isInFlight = useAppSelector((state) =>
    selectAnyInFlightRemovalSet(state).has(skill.name),
  )
  const selectionAnchor = useAppSelector(selectSelectionAnchor)
  const visibleNames = useAppSelector(selectVisibleSkillNames)
  const eligibleNames = useAppSelector(selectBulkSelectableVisibleSkillNames)
  // O(1) membership for canBulkSelectRenderedSkill/range selection — the
  // array identity is stable (memoized selector), so the Set rebuilds only
  // when the eligible list actually changes.
  const eligibleNamesSet = useMemo(
    () => new Set(eligibleNames),
    [eligibleNames],
  )
  // Once anything is ticked, every row shows its checkbox.
  const isAnyRowSelected = useAppSelector(
    (state) => selectSelectedCount(state) > 0,
  )
  const isBulkOpBusy = useAppSelector(selectIsBulkOpBusy)
  const isTicked = selectedNamesSet.has(skill.name)

  const symlinkStatusBuckets = getSymlinkStatusBuckets(skill)

  const {
    canCopy,
    canCreateSymlink,
    showUnlinkButton,
    showDeleteButton,
    isLinked,
    isLocalSkill,
    isInaccessibleSkill,
    selectedAgentSymlink,
    selectedLocalSkillInfo,
    showGStackBadge,
  } = getSkillItemVisibility(selectedAgentId, skill)
  const hasMenu = canCopy || canCreateSymlink
  const isBulkSelectable =
    !isLinkedSourceSkill(skill) &&
    canBulkSelectRenderedSkill(selectedAgentId, eligibleNamesSet, skill.name)
  // A disabled box reads as a glitch without a reason — name it for the
  // tooltip and the accessible label. Busy-disabled rows keep no reason:
  // their spinner already explains the state.
  // isBulkSelectable is boolean.
  const bulkIneligibilityReason = match(isBulkSelectable)
    .with(true, () => null)
    .with(false, () =>
      getBulkIneligibilityReason({
        isLinkedSource: isLinkedSourceSkill(skill),
        isProtected,
        isLocalSkill,
        selectedAgentSymlinkStatus: selectedAgentSymlink?.status ?? null,
      }),
    )
    .exhaustive()

  // Get selected agent name for tooltip
  const selectedAgentName =
    agents.find((a) => a.id === selectedAgentId)?.name || 'agent'

  // NOTE: handleUnlinkClick is exercised by the "SkillItem unlink button" specs
  // (click → setSkillToUnlink asserted in store), but the browser-lane v8/esbuild
  // transform fails to attribute the FNDA function hit to this const-arrow onClick
  // handler. It is a coverage instrumentation artifact, not untested code; a
  // `/* v8 ignore */` here does not cleanly recover the hit (the transform remaps
  // FNDA attribution off this const-arrow onto a different node), so the function
  // threshold is floored just below 100 rather than chased. See vitest.config.ts.
  const handleUnlinkClick = (e: React.MouseEvent): void => {
    e.stopPropagation()
    // A running header op may be removing this same link; a second unlink
    // would race it, and whichever side loses reports a spurious failure.
    // isBulkOpBusy is boolean.
    return match(isBulkOpBusy)
      .with(true, () => undefined)
      .with(false, () => {
        // Protection is enforced here too so future UI refactors cannot stage a
        // protected skill for removal by accidentally showing the button.
        // isProtected is boolean.
        return match(isProtected)
          .with(true, () => undefined)
          .with(false, () => {
            const targetSymlink = selectedAgentSymlink ?? selectedLocalSkillInfo
            // targetSymlink is SymlinkInfo | null.
            match(targetSymlink)
              .with(P.nonNullable, (targetSymlink) => {
                dispatch(setSkillToUnlink({ skill, symlink: targetSymlink }))
              })
              .with(null, () => undefined)
              .exhaustive()
          })
          .exhaustive()
      })
      .exhaustive()
  }

  /**
   * Global-view per-row delete. Routes every skill — including ones tracked in
   * `~/.agents/.skill-lock.json` — through the shared bulk-confirm dialog,
   * which cascades into the trash + undo flow on confirm. Lock-file entries
   * become stale by design: simple file deletion is preferred over the
   * unreliable `npx skills remove` spawn the CLI used to perform.
   */
  const handleDeleteClick = (e: React.MouseEvent): void => {
    e.stopPropagation()
    // Bulk ops share one busy flag, so a second delete would end the running
    // header op's busy state early and its hand-off would drop newer ticks.
    // isBulkOpBusy is boolean.
    return match(isBulkOpBusy)
      .with(true, () => undefined)
      .with(false, () => {
        const {
          deleteTargets,
          orphanRecords,
          staleDeleteErrors,
          orphanErrors,
          protectedErrors,
          protectedPaths,
        } = partitionGlobalDeleteTargets(
          [skill],
          [skill.name],
          // Pass the real protection state so business logic enforces the guard
          // even if the UI gate (showDeleteButton) is weakened in future refactors.
          new Set<SkillName>(isProtected ? [skill.name] : []),
        )
        dispatch(
          setBulkConfirm({
            kind: 'delete',
            // A card's own Delete leaves the other ticked rows alone when it settles.
            origin: 'row',
            skillNames: [skill.name],
            agentId: null,
            agentName: null,
            // A single-row delete carries no repo-filter scope to report.
            sourceSummary: null,
            deleteTargets,
            orphanRecords,
            staleDeleteErrors,
            orphanErrors,
            protectedErrors,
            protectedPaths,
          }),
        )
      })
      .exhaustive()
  }

  const handleToggleBookmark = (e: React.MouseEvent): void => {
    e.stopPropagation()
    // isBookmarked is boolean.
    match(isBookmarked)
      .with(true, () => {
        setPickerOpen(false)
        if (e.detail === 0)
          applyBookmarkEdit(() => dispatch(removeBookmark(bookmarkName)))
        else dispatch(removeBookmark(bookmarkName))
      })
      .with(false, () => {
        const { repo, url } = skillToBookmarkData(skill)
        dispatch(addBookmark({ name: bookmarkName, repo, url }))
        setPickerOpen(true)
      })
      .exhaustive()
  }

  /**
   * ⇧ range from the anchor to this row — the one rule shared by the row
   * checkbox and a ⇧-click on the card. An empty span (nothing eligible in
   * reach) changes nothing.
   * @param anchorName - The selection anchor the range starts from.
   */
  const selectRangeToThisRow = (anchorName: SkillName): void => {
    const namesInRange = computeRangeSelection(
      anchorName,
      skill.name,
      visibleNames,
      eligibleNamesSet,
    )
    // namesInRange is SkillName[].
    return match(namesInRange)
      .with([], () => undefined)
      .with([P._, ...P.array()], () => {
        dispatch(selectRange(namesInRange))
      })
      .exhaustive()
  }

  /**
   * Routes a ⇧-click with an anchor to {@link selectRange} instead of a toggle.
   * Radix runs this handler before its own toggle and skips the toggle once
   * the default is prevented, so the clicked row is not flipped back off.
   * With no anchor (first click into an empty selection), a ⇧-click falls
   * through to the plain toggle, and the reducer promotes this row to the new
   * anchor. Behaves like macOS Finder: a first shift-click is not a range.
   */
  const handleCheckboxClick = (
    event: React.MouseEvent<HTMLButtonElement>,
  ): void => {
    // A ⇧-press on the box reaches the card's text-selection guard, which
    // keeps focus in the search box or the Inspector.
    releaseKeyboardToList()
    // event.shiftKey is boolean, selectionAnchor is SkillName | null.
    return match([event.shiftKey, selectionAnchor])
      .with([false, P._], [true, null], () => undefined)
      .with([true, P.nonNullable], ([, selectionAnchor]) => {
        event.preventDefault()
        selectRangeToThisRow(selectionAnchor)
      })
      .exhaustive()
  }

  const handleCheckedChange = (checked: boolean | 'indeterminate'): void => {
    // Only fire when the user actually toggled — ignore the initial sync from props.
    // checked is boolean | 'indeterminate'.
    return match(checked)
      .with('indeterminate', () => undefined)
      .with(false, true, () => {
        // Toggle only when the slice disagrees with the box's new state, so a box
        // that already matches the selection never flips the row twice.
        const isCurrentlyTicked = selectedNamesSet.has(skill.name)
        if (isCurrentlyTicked !== checked) {
          dispatch(toggleSelection(skill.name))
        }
      })
      .exhaustive()
  }

  const [isMenuOpen, setIsMenuOpen] = useState(false)
  // A rescan can take the last item away while the menu is open. Without this it would
  // open again by itself when the skill is back.
  if (isMenuOpen && !hasMenu) setIsMenuOpen(false)
  // Stays after the menu closed, so it fades out where it was.
  const [menuPlace, setMenuPlace] = useState<CardMenuPlace>({
    left: 0,
    top: 0,
    opener: null,
  })

  const openMenu = (
    event:
      React.MouseEvent<HTMLDivElement> | React.KeyboardEvent<HTMLDivElement>,
  ): void => {
    // The category menu and its dialog belong to the card in React, but lie outside it.
    if (
      !(event.target instanceof Node) ||
      !event.currentTarget.contains(event.target)
    )
      return
    event.preventDefault()
    if (!hasMenu) return
    setMenuPlace(getCardMenuPlace(event.currentTarget, event.nativeEvent))
    setIsMenuOpen(true)
  }

  const handleCardKeyDown = (
    event: React.KeyboardEvent<HTMLDivElement>,
  ): void => {
    // The keys that open a menu in the sidebar and the Tree too.
    if (
      event.key === 'ContextMenu' ||
      (event.shiftKey && event.key === 'F10')
    ) {
      openMenu(event)
    }
  }

  /**
   * A plain click toggles the inspector. ⌘-click toggles this row's bulk
   * selection and ⇧-click extends the range from the anchor; neither touches
   * the inspector. Selection clicks are inert while a bulk op settles.
   */
  const handleCardClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    // On a ⇧-click the text-selection guard below keeps the press from moving
    // focus. Hand the keyboard to the list, as a plain press does.
    releaseKeyboardToList()
    const clickIntent = getCardClickIntent(event)
    // clickIntent is CardClickIntent.
    return match(clickIntent)
      .with('open', () => {
        dispatch(
          selectSkill(
            // isSelected is boolean.
            match(isSelected)
              .with(true, () => null)
              .with(false, () => skill)
              .exhaustive(),
          ),
        )
        return
      })
      .with('toggle', 'range', () => {
        // isBulkOpBusy is boolean.
        return match(isBulkOpBusy)
          .with(true, () => undefined)
          .with(false, () => {
            // ⇧ needs an anchor to measure from; without one it toggles like ⌘.
            if (clickIntent === 'range' && selectionAnchor !== null) {
              selectRangeToThisRow(selectionAnchor)
              return
            }
            // An ineligible row can be let go but never picked up.
            // isBulkSelectable is boolean, isTicked is boolean.
            match([isBulkSelectable, isTicked])
              .with([true, P._], [false, true], () => {
                dispatch(toggleSelection(skill.name))
              })
              .with([false, false], () => undefined)
              .exhaustive()
          })
          .exhaustive()
      })
      .exhaustive()
  }

  const handleCardMouseDown = (
    event: React.MouseEvent<HTMLDivElement>,
  ): void => {
    // ⇧-click would otherwise drag the page's text selection across cards.
    // event.shiftKey is boolean.
    match(event.shiftKey)
      .with(true, () => {
        event.preventDefault()
      })
      .with(false, () => undefined)
      .exhaustive()
  }

  // When this row's failure flash ends; null while it is not flashing. Read on
  // mount too: a row that remounts mid-flash (the rejected-op error view, a
  // scroll back into view) shows the rest of it.
  const [flashEndsAt, setFlashEndsAt] = useState(() =>
    getFlashEndsAt(skill.name),
  )
  const didPartialFail = flashEndsAt !== null
  /**
   * MainContent triggers the flash imperatively through {@link flashFailedRows}
   * without threading per-row state through Redux.
   *
   * Because this is imperative, we use a CustomEvent listener keyed on the
   * skill name for decoupling. This keeps SkillItem agnostic of which bulk op
   * produced the failure.
   */
  useCycleEffect(() => {
    // Typed via the `WindowEventMap` augmentation above, so `event.detail` is
    // known to carry `{ skillName }` without a cast.
    const handleFailEvent = (
      event: WindowEventMap[typeof BULK_ITEM_FAILED_EVENT],
    ): void => {
      if (event.detail.skillName !== skill.name) return
      setFlashEndsAt(getFlashEndsAt(skill.name))
    }
    window.addEventListener(BULK_ITEM_FAILED_EVENT, handleFailEvent)
    return (): void => {
      window.removeEventListener(BULK_ITEM_FAILED_EVENT, handleFailEvent)
    }
  }, [skill.name])
  useCycleEffect(() => {
    // flashEndsAt is number | null.
    return match(flashEndsAt)
      .with(null, () => undefined)
      .with(P.nonNullable, (flashEndsAt) => {
        const flashEndTimer = setTimeout(() => {
          setFlashEndsAt(null)
        }, flashEndsAt - performance.now())
        // A new failure replaces the deadline, and an unmount drops the timer.
        return (): void => {
          clearTimeout(flashEndTimer)
        }
      })
      .exhaustive()
  }, [flashEndsAt])

  return (
    <Card
      data-skill-name={skill.name}
      data-menu-open={isMenuOpen || undefined}
      data-bookmark-category={category?.id}
      style={categoryAppearance(category)}
      className={cn(
        // `@container` so {@link SkillTitleRow}'s compact tier keys off the
        // card's own width (panel-driven), not the window — same pattern
        // as {@link InstalledListHeader} / {@link StatsWidget}.
        // `h-full`: cards that share a row of the grid end on one line.
        // An open menu keeps the hover look: the pointer is on the menu then, and
        // this is the card it is about.
        'group @container h-full cursor-pointer transition-all hover:border-primary/50 data-menu-open:border-primary/50 relative motion-reduce:transition-none',
        // A ticked row tints so the batch reads at a glance; the inspected
        // row's full `border-primary` below still outranks it. The tint is
        // a background image over the card's `bg-card`, which a
        // `bg-primary/5` color would replace.
        isTicked &&
          'border-primary/40 bg-linear-to-r from-primary/5 to-primary/5',
        isSelected &&
          'border-primary bg-linear-to-r from-primary/5 to-primary/5',
        // Skill-type accent (only when NOT flashing red) — making the
        // precedence explicit, rather than relying on tailwind-merge
        // class-order to let the red override cyan/emerald.
        !didPartialFail && isLinked && 'border-l-2 border-l-success/40',
        !didPartialFail && isLocalSkill && 'border-l-2 border-l-local/40',
        !didPartialFail &&
          isInaccessibleSkill &&
          'border-l-2 border-l-needs-review/60',
        // Orphan and unreadable share one amber "needs a look" accent. Orphan
        // is mutually exclusive with linked/local rows by definition, so the
        // order here is purely for the partial-fail override.
        !didPartialFail &&
          (skill.isOrphan || skill.isUnreadable) &&
          'border-l-2 border-l-needs-review/60',
        // In-flight fade while the row is part of an active bulk op.
        isInFlight && 'opacity-50 duration-150',
        // Partial-failure red edge ({@link FAILED_ROW_FLASH_MS}).
        didPartialFail && 'border-l-2 border-l-red-500/70',
      )}
      onClick={handleCardClick}
      onMouseDown={handleCardMouseDown}
      onContextMenu={openMenu}
      onKeyDown={handleCardKeyDown}
    >
      <div className="absolute top-3.5 right-2 z-10 flex">
        {
          // protection is SkillProtection | undefined.
          match(protection)
            .with(P.nonNullable, (protection) => (
              <ProtectButton skillName={skill.name} state={protection.state} />
            ))
            .with(undefined, () => null)
            .exhaustive()
        }
        {showBookmark && (
          <BookmarkButton
            skillName={skill.name}
            isBookmarked={isBookmarked}
            onToggle={handleToggleBookmark}
          />
        )}
        {showDeleteButton && (
          <RemoveButton
            skillName={skill.name}
            verb="Delete"
            agentName={null}
            isProtected={isProtected}
            onRemove={handleDeleteClick}
          />
        )}
        {showUnlinkButton && (
          <RemoveButton
            skillName={skill.name}
            // isLocalSkill is boolean.
            verb={match(isLocalSkill)
              .returnType<RemoveButtonProps['verb']>()
              .with(true, () => 'Delete')
              .with(false, () => 'Unlink')
              .exhaustive()}
            agentName={selectedAgentName}
            isProtected={isProtected}
            onRemove={handleUnlinkClick}
          />
        )}
      </div>
      {hasMenu && (
        <SkillCardMenu
          skill={skill}
          canCopy={canCopy}
          canCreateSymlink={canCreateSymlink}
          isOpen={isMenuOpen}
          place={menuPlace}
          onClose={() => setIsMenuOpen(false)}
        />
      )}

      <CardContent
        className={cn(
          'bookmark-card-content p-4',
          // `globals.css` uses it on the title line only.
          getCardCornerSpaceClass({
            showProtect: protection !== undefined,
            showBookmark,
            showRemove: showUnlinkButton || showDeleteButton,
          }),
        )}
      >
        <div className="flex items-start gap-3">
          <BulkSelectionCheckbox
            isTicked={isTicked}
            isBulkSelectable={isBulkSelectable}
            isAnyRowSelected={isAnyRowSelected}
            isBulkOpBusy={isBulkOpBusy}
            skillName={skill.name}
            ineligibilityReason={bulkIneligibilityReason}
            onCheckedChange={handleCheckedChange}
            onClick={handleCheckboxClick}
          />

          <div className="bookmark-card-layout flex-1 min-w-0">
            <SkillTitleRow
              skill={skill}
              isLinked={isLinked}
              isLocalSkill={isLocalSkill}
              isInaccessibleSkill={isInaccessibleSkill}
              protection={protection}
              showGStackBadge={showGStackBadge}
            />

            {
              // isBookmarked is boolean.
              match(isBookmarked)
                .with(true, () => (
                  <BookmarkCategoryPicker
                    className="bookmark-card-category"
                    skillName={bookmarkName}
                    open={pickerOpen}
                    onOpenChange={(open) => setPickerOpen(open)}
                    onChangeBookmark={applyBookmarkEdit}
                  />
                ))
                .with(false, () => null)
                .exhaustive()
            }
            {skill.description && (
              <p className="bookmark-card-description text-sm text-muted-foreground line-clamp-2 mt-1 min-h-10">
                {skill.description}
              </p>
            )}
            <div className="bookmark-card-source">
              <SourceLink
                source={skill.source}
                sourceUrl={skill.sourceUrl}
                onExclude={(change) => applyFilteredEdit('source', change)}
              />
            </div>

            {/* Status badges — global view only. They sit in the text
                    column so they start under the title, not the checkbox. */}
            {!selectedAgentId && (
              <div className="bookmark-card-status">
                <GlobalStatusBadges buckets={symlinkStatusBuckets} />
              </div>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

interface BookmarkButtonProps {
  skillName: SkillName
  isBookmarked: boolean
  onToggle: (event: React.MouseEvent) => void
}

/**
 * Bookmark in the corner of a card. Setting it opens the category menu.
 * @param props - Skill name, whether it is bookmarked, and the click handler.
 * @returns Tooltip-wrapped toggle.
 * @example
 * <BookmarkButton skillName="task" isBookmarked={false} onToggle={toggle} />
 */
const BookmarkButton = function BookmarkButton({
  skillName,
  isBookmarked,
  onToggle,
}: BookmarkButtonProps): React.ReactElement {
  // isBookmarked is boolean.
  const look = match(isBookmarked)
    .with(true, () => ({
      icon: BookmarkCheck,
      className: 'text-primary hover:bg-foreground/10',
      label: `Remove bookmark from ${skillName}`,
      hint: 'Remove bookmark',
    }))
    .with(false, () => ({
      icon: BookmarkPlus,
      className: CORNER_TOGGLE_OFF_CLASS,
      label: `Bookmark ${skillName}`,
      hint: 'Bookmark',
    }))
    .exhaustive()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onToggle}
          aria-label={look.label}
          className={cn(CORNER_BUTTON_CLASS, look.className)}
        >
          <look.icon className="size-4.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="left">{look.hint}</TooltipContent>
    </Tooltip>
  )
}

interface RemoveButtonProps {
  skillName: SkillName
  /** `Delete` takes a folder away, `Unlink` only the link of the agent. */
  verb: 'Delete' | 'Unlink'
  /** Agent that loses the skill, or null when every agent does. */
  agentName: string | null
  isProtected: boolean
  onRemove: (event: React.MouseEvent) => void
}

/**
 * The X in the corner of a card, for Delete and for Unlink. It shows on hover and
 * focus only. On a protected skill it stays visible and off, and its hint says what
 * to do first.
 * @param props - What it removes from where, and the click handler.
 * @returns Tooltip-wrapped X.
 * @example
 * <RemoveButton skillName="task" verb="Unlink" agentName="Cursor" isProtected={false} onRemove={unlink} />
 */
const RemoveButton = function RemoveButton({
  skillName,
  verb,
  agentName,
  isProtected,
  onRemove,
}: RemoveButtonProps): React.ReactElement {
  // agentName is string | null.
  const label = match(agentName)
    .with(null, () => `${verb} ${skillName}`)
    .with(P.string, (agentName) => `${verb} ${skillName} from ${agentName}`)
    .exhaustive()
  // isProtected is boolean.
  const look = match(isProtected)
    .returnType<
      Pick<React.ComponentProps<typeof TooltipContent>, 'side' | 'align'> & {
        className: string
        label: string
        hint: string
      }
    >()
    .with(true, () => ({
      className: 'cursor-not-allowed opacity-40',
      label: `${label} unavailable while protected`,
      hint: `Unprotect to ${verb.toLowerCase()}`,
      // Keeps the longer hint clear of the shield in the same corner.
      side: 'bottom',
      align: 'end',
    }))
    .with(false, () => ({
      className:
        'opacity-0 hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100 group-data-menu-open:opacity-100 focus-visible:opacity-100',
      label,
      // agentName is string | null.
      hint: match(agentName)
        .with(null, () => verb)
        .with(P.string, (agentName) => `${verb} from ${agentName}`)
        .exhaustive(),
      side: 'left',
      align: 'center',
    }))
    .exhaustive()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={(event) => {
            // isProtected is boolean.
            match(isProtected)
              // aria-disabled keeps the hint within reach of the keyboard, so the
              // click still arrives and must not go on to the card.
              .with(true, () => event.stopPropagation())
              .with(false, () => onRemove(event))
              .exhaustive()
          }}
          aria-disabled={isProtected}
          aria-label={look.label}
          data-testid={`skill-delete-${skillName}`}
          className={cn(
            CORNER_BUTTON_CLASS,
            'text-muted-foreground',
            look.className,
          )}
        >
          <X className="size-4.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side={look.side} align={look.align}>
        {look.hint}
      </TooltipContent>
    </Tooltip>
  )
}

interface BulkSelectionCheckboxProps {
  isTicked: boolean
  isBulkSelectable: boolean
  /** True once any row is ticked; every row then shows its checkbox. */
  isAnyRowSelected: boolean
  /** True while a bulk op runs; the checkbox is disabled until it settles. */
  isBulkOpBusy: boolean
  skillName: SkillName
  /**
   * Why the row cannot be bulk-selected, or null when it can. Shown as a
   * tooltip on the hit-area label and folded into the checkbox's accessible
   * name — a disabled control takes no pointer events or focus, so both
   * channels are needed.
   */
  ineligibilityReason: string | null
  onCheckedChange: (checked: boolean | 'indeterminate') => void
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
}

/**
 * Prevents checkbox label clicks from opening the row while preserving the checkbox's own toggle.
 * @param event - Label click from the bulk selection hit area.
 * @returns void
 * @example <label onClick={handleBulkSelectionLabelClick}>
 */
function handleBulkSelectionLabelClick(
  event: React.MouseEvent<HTMLLabelElement>,
): void {
  event.stopPropagation()
}

/**
 * The row's bulk-selection checkbox, always rendered in a fixed 28px gutter so
 * ticking the first row never shifts the card content (selection is modeless).
 * With nothing selected the column stays quiet: a row's box appears on hover or
 * keyboard focus. Once any row is ticked, every row shows its box, so the
 * header's Delete/Unlink is only reachable while each ticked row is visible.
 * @param props - Selection state, eligibility flag, the reason sentence when
 *   the row is ineligible, busy flag, and handlers prepared by SkillItem.
 * @returns Checkbox label with a stable 28px hit area, wrapped in a reason
 *   tooltip while the row is ineligible.
 * @example
 * <BulkSelectionCheckbox isTicked={false} isBulkSelectable isAnyRowSelected={false} isBulkOpBusy={false} skillName="task" ineligibilityReason={null} />
 */
const BulkSelectionCheckbox = function BulkSelectionCheckbox({
  isTicked,
  isBulkSelectable,
  isAnyRowSelected,
  isBulkOpBusy,
  skillName,
  ineligibilityReason,
  onCheckedChange,
  onClick,
}: BulkSelectionCheckboxProps): React.ReactElement {
  const isDisabled = isBulkOpBusy || (!isBulkSelectable && !isTicked)
  // Screen readers get the reason inline — the tooltip on the wrapper is
  // unreachable without a focusable control. Falls back to the plain label
  // when the row is ineligible for a reason outside the named set (e.g. the
  // error screen emptied the eligible list while a row stayed mounted).
  // A ticked-but-ineligible row keeps the Deselect verb first (voice control)
  // and still names the reason — its tick is inert for the current bulk action.
  // isTicked is boolean.
  // isBulkSelectable is boolean, ineligibilityReason is string | null.
  // isBulkSelectable is boolean.
  // ineligibilityReason is string | null.
  const checkboxAriaLabel = match(isTicked)
    .with(true, () =>
      match([isBulkSelectable, ineligibilityReason])
        .with(
          [false, P.nonNullable],
          () => `Deselect ${skillName} — ${ineligibilityReason}`,
        )
        .with([true, P._], [false, null], () => `Deselect ${skillName}`)
        .exhaustive(),
    )
    .with(false, () =>
      match(isBulkSelectable)
        .with(true, () => `Select ${skillName}`)
        .with(false, () =>
          match(ineligibilityReason)
            .with(
              P.nonNullable,
              (ineligibilityReason) =>
                `${skillName} is not eligible for bulk selection — ${ineligibilityReason}`,
            )
            .with(null, () => `${skillName} is not eligible for bulk selection`)
            .exhaustive(),
        )
        .exhaustive(),
    )
    .exhaustive()

  const checkboxLabel = (
    // react-doctor-disable-next-line react-doctor/label-has-associated-control, react-doctor/no-noninteractive-element-interactions -- the label wraps a Radix <Checkbox> (renders a real <input>) that react-doctor can't see as the control; the onClick is a stopPropagation guard, not an interactive handler.
    <label
      className={cn(
        // -mt-0.5 centers the 16px box on the title's first line.
        'shrink-0 size-7 -mt-0.5 -ml-1.5 flex items-center justify-center',
        // isDisabled is boolean.
        match(isDisabled)
          .with(true, () => 'cursor-not-allowed')
          .with(false, () => 'cursor-pointer')
          .exhaustive(),
        // A disabled box cannot take focus, so it only needs the hover reveal.
        // It lives on the label because the checkbox's own
        // `disabled:opacity-50` would outrank an `opacity-0` on the box.
        !isAnyRowSelected &&
          isDisabled &&
          'opacity-0 group-hover:opacity-100 group-data-menu-open:opacity-100 transition-opacity duration-150 motion-reduce:transition-none',
      )}
      onClick={handleBulkSelectionLabelClick}
    >
      <Checkbox
        checked={isTicked}
        onCheckedChange={onCheckedChange}
        onClick={onClick}
        disabled={isDisabled}
        aria-label={checkboxAriaLabel}
        className={cn(
          // The reveal sits on the focusable box itself, so Tab reveals it.
          !isAnyRowSelected &&
            !isDisabled &&
            'opacity-0 group-hover:opacity-100 group-data-menu-open:opacity-100 focus-visible:opacity-100 transition-opacity duration-150 motion-reduce:transition-none',
        )}
      />
    </label>
  )

  // Eligible rows need no tooltip — the box already does what it looks like.
  if (ineligibilityReason === null) {
    return checkboxLabel
  }

  return (
    <Tooltip>
      {/* The label is the trigger (not a wrapper span): it already owns the
          hit area and keeps pointer events alive past the disabled box. */}
      <TooltipTrigger asChild>{checkboxLabel}</TooltipTrigger>
      <TooltipContent side="top">{ineligibilityReason}</TooltipContent>
    </Tooltip>
  )
}
