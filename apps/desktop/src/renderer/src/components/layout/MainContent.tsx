import {
  List as ListIcon,
  ListTree,
  AlertTriangle,
  ChevronDown,
  GitBranch,
} from 'lucide-react'
import type React from 'react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { match, P } from 'ts-pattern'

import { BackgroundAttribution } from '@/renderer/src/components/background/BackgroundAttribution'
import { LockPruneDialog } from '@/renderer/src/components/dashboard/LockPruneDialog'
import { SymlinkCleanupDialog } from '@/renderer/src/components/dashboard/SymlinkCleanupDialog'
import {
  buildDeletedSkills,
  buildUnlinkedSkills,
} from '@/renderer/src/components/deletedItems/buildDeletedItems'
import {
  useUndoDelete,
  viewDeletedItems,
} from '@/renderer/src/components/deletedItems/useUndoDelete'
import { FilterPill } from '@/renderer/src/components/shared/FilterPill'
import {
  FILTER_TRIGGER_ACTIVE_CLASS,
  FILTER_TRIGGER_CLASS,
  FILTER_TRIGGER_ICON_CLASS,
  FilterTriggerLabel,
} from '@/renderer/src/components/shared/FilterTriggerLabel'
import { SegmentedControl } from '@/renderer/src/components/shared/segmented-control'
import { SkillNameList } from '@/renderer/src/components/shared/SkillNameList'
import { CleanupAgentDialog } from '@/renderer/src/components/sidebar/CleanupAgentDialog'
import { SyncResultDialog } from '@/renderer/src/components/sidebar/SyncResultDialog'
import { AddSymlinkModal } from '@/renderer/src/components/skills/AddSymlinkModal'
import { BulkCopyToAgentsModal } from '@/renderer/src/components/skills/BulkCopyToAgentsModal'
import { renderBulkDeleteDescription } from '@/renderer/src/components/skills/bulkDeleteCopy'
import {
  formatCascadeSummary,
  formatUnlinkSummary,
} from '@/renderer/src/components/skills/bulkDeleteHelpers'
import { CopyToAgentsModal } from '@/renderer/src/components/skills/CopyToAgentsModal'
import { InstalledListHeader } from '@/renderer/src/components/skills/InstalledListHeader'
import { ProtectDialog } from '@/renderer/src/components/skills/ProtectDialog'
import { ProtectionNotices } from '@/renderer/src/components/skills/ProtectionNotices'
import {
  buildAgentUnlinkTargets,
  type PartitionedGlobalDeleteTargets,
  partitionGlobalDeleteTargets,
} from '@/renderer/src/components/skills/reviewedDestructiveTargets'
import { SearchBox } from '@/renderer/src/components/skills/SearchBox'
import { SkillsList } from '@/renderer/src/components/skills/SkillsList'
import { shouldShowOrphanToggle } from '@/renderer/src/components/skills/skillsListHelpers'
import { SkillsTree } from '@/renderer/src/components/skills/SkillsTree'
import { SkillTreeBoundary } from '@/renderer/src/components/skills/SkillTreeBoundary'
import { UndoToast } from '@/renderer/src/components/skills/UndoToast'
import { UnlinkDialog } from '@/renderer/src/components/skills/UnlinkDialog'
import { Button } from '@/renderer/src/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/renderer/src/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/renderer/src/components/ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/renderer/src/components/ui/tooltip'
import { useCycleEffect } from '@/renderer/src/hooks/useCycleEffect'
import { useInitialEffect } from '@/renderer/src/hooks/useInitialEffect'
import { useLastValue } from '@/renderer/src/hooks/useLastValue'
import { useRenderEffect } from '@/renderer/src/hooks/useRenderEffect'
import { cn } from '@/renderer/src/lib/utils'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  type RepoFacetOption,
  selectBulkSelectableVisibleSkillNames,
  selectOrphanCount,
  selectRepoFacetOptions,
  selectSelectedVisibleNames,
  selectSourceFilterViewModel,
  type SourceFilterViewModel,
} from '@/renderer/src/redux/selectors'
import { selectProtectedNamesSet } from '@/renderer/src/redux/slices/protectionSlice'
import {
  selectIsInspectorOpen,
  setSkillsViewMode,
} from '@/renderer/src/redux/slices/rendererPreferencesSlice'
import {
  clearSelection,
  clearSelectedOrphanSymlinks,
  deleteSelectedSkills,
  narrowSelection,
  selectAll,
  selectIsBulkOpBusy,
  selectSelectedSkillNames,
  selectSkillsItems,
  setBulkCopyModalOpen,
  setBulkProgress,
  unlinkSelectedFromAgent,
} from '@/renderer/src/redux/slices/skillsSlice'
import {
  clearBulkConfirm,
  clearExcludedSkillTypeFilters,
  clearSelectedSources,
  clearUndoToastIfCurrent,
  getAvailableExcludeTypes,
  isSourceOrphanMode,
  selectAgent,
  selectBulkConfirm,
  selectExcludedSkillTypeFilters,
  setBulkConfirm,
  setSelectedSources,
  setSkillTypeFilter,
  setSourceFilterMode,
  setUndoToast,
  showDeletedItems,
  toggleExcludedSkillTypeFilter,
  toggleSource,
} from '@/renderer/src/redux/slices/uiSlice'
import type {
  BulkConfirmState,
  ExcludableSkillTypeFilter,
  SkillTypeFilter,
  SourceFilterMode,
  SourceKey,
} from '@/renderer/src/redux/slices/uiSlice'
import { refreshAllData } from '@/renderer/src/redux/thunks'
import { flashFailedRows } from '@/renderer/src/utils/bulkOpVisuals'
import { errorToastDescription } from '@/renderer/src/utils/errorToastDescription'
import {
  formatAllSourceNames,
  formatSourceNames,
} from '@/renderer/src/utils/formatSourceNames'
import { isEditableTarget } from '@/renderer/src/utils/isEditableTarget'
import { isInspectorFocused } from '@/renderer/src/utils/isInspectorFocused'
import { pluralize } from '@/renderer/src/utils/pluralize'
import {
  LOCAL_SOURCE_LABEL,
  SOURCE_FILTER_MAX_VISIBLE_REPOS,
} from '@/shared/constants'
import type {
  SkillCount,
  AbsolutePath,
  Agent,
  BulkDeleteItemResult,
  IsoTimestamp,
  Skill,
  SkillName,
  ToastId,
} from '@/shared/types'

import { BookmarkCategoryFilter } from '../bookmarks/BookmarkCategoryFilter'

import { CollapseAllButton } from './CollapseAllButton'
import { InspectorToggle } from './InspectorToggle'
import { OPEN_OVERLAY_SELECTOR } from './openOverlay'

/** One row of the skill-type include menu: the filter it selects plus its presentation. */
interface SkillTypeFilterOption {
  value: SkillTypeFilter
  label: string
  /** Colored dot class to match skill type visual indicators */
  dotClass?: string
  /**
   * Optional hover hint surfaced as a native tooltip. Used for modes whose
   * label is not self-explanatory (Unique reads as opaque without it) so the
   * filter is discoverable without docs. @see issue #203
   */
  hint?: string
}

const SKILL_TYPE_FILTER_OPTIONS: SkillTypeFilterOption[] = [
  { value: 'all', label: 'All types' },
  { value: 'symlinked', label: 'Symlinked', dotClass: 'bg-success' },
  { value: 'local', label: 'Local', dotClass: 'bg-local' },
  { value: 'gstack', label: 'G-Stack', dotClass: 'bg-gstack' },
  { value: 'orphan', label: 'Orphan', dotClass: 'bg-destructive' },
  {
    value: 'unique',
    label: 'Unique',
    dotClass: 'bg-violet-400',
    hint: 'Available to only one agent',
  },
]

const EXCLUDABLE_SKILL_TYPE_FILTER_OPTIONS = SKILL_TYPE_FILTER_OPTIONS.filter(
  (
    option,
  ): option is SkillTypeFilterOption & { value: ExcludableSkillTypeFilter } =>
    option.value !== 'all',
)

/**
 * Explain why an exclude checkbox is unavailable for the current include mode.
 * @param includeFilter - Positive skill type selected in the Include group.
 * @param excludeFilter - Negative skill type shown in the Exclude group.
 * @returns Short helper copy, or null when the option is available.
 * @example
 * getUnavailableExcludeReason('symlinked', 'local') // => "Not in view"
 */
function getUnavailableExcludeReason(
  includeFilter: SkillTypeFilter,
  excludeFilter: ExcludableSkillTypeFilter,
): string | null {
  if (getAvailableExcludeTypes(includeFilter).includes(excludeFilter)) {
    return null
  }
  return includeFilter === excludeFilter ? 'Already included' : 'Not in view'
}

type ExcludedSkillTypeToggleHandlers = Record<
  ExcludableSkillTypeFilter,
  () => void
>

interface InstalledBulkKeyboardShortcutsOptions {
  selectedCount: number
  eligibleNames: Skill['name'][]
  isBulkOpBusy: boolean
}

/**
 * Registers the Installed list's selection shortcuts while MainContent is mounted.
 * Selection is modeless, so they are always on: ⌘/Ctrl+A selects every
 * visible eligible row and Esc clears a non-empty selection. Both stand down
 * inside editable targets (the search box keeps native text select-all), under
 * open dialogs and menus, for a key an overlay already handled (the Esc that
 * dismisses it, unless that overlay was only a tooltip), and while a bulk op
 * settles. ⌘A also leaves the Inspector's text to native select-all.
 * @param options - Selected count, visible eligible names, and the bulk-op busy flag.
 * @returns Nothing; attaches Cmd/Ctrl+A and Escape handlers.
 * @example
 * useInstalledBulkKeyboardShortcuts({ selectedCount: 2, eligibleNames: ['task'], isBulkOpBusy: false })
 */
function useInstalledBulkKeyboardShortcuts({
  selectedCount,
  eligibleNames,
  isBulkOpBusy,
}: InstalledBulkKeyboardShortcutsOptions): void {
  const dispatch = useAppDispatch()
  const eligibleNamesRef = useRef(eligibleNames)
  const selectedCountRef = useRef(selectedCount)
  const isBulkOpBusyRef = useRef(isBulkOpBusy)

  useRenderEffect(() => {
    eligibleNamesRef.current = eligibleNames
  }, [eligibleNames])
  useRenderEffect(() => {
    selectedCountRef.current = selectedCount
  }, [selectedCount])
  useRenderEffect(() => {
    isBulkOpBusyRef.current = isBulkOpBusy
  }, [isBulkOpBusy])

  useCycleEffect(() => {
    // Radix tooltips prevent the Esc that closes them as well. The master
    // checkbox and Clear tooltips advertise Esc themselves, so when a tooltip
    // was the only overlay up, that Esc still clears. Recorded in the window
    // capture phase, before Radix's document listener closes the tooltip.
    let isTooltipOnlyEscape = false
    const recordTooltipOnlyEscape = (event: KeyboardEvent): void => {
      isTooltipOnlyEscape =
        event.key === 'Escape' &&
        document.querySelector('[role="tooltip"]') !== null &&
        document.querySelector(OPEN_OVERLAY_SELECTOR) === null
    }
    const handleKey = (event: KeyboardEvent): void => {
      // Radix prevents the Esc that dismisses a dialog or menu. By the time a
      // real keypress bubbles here React has already closed the overlay, so the
      // open-overlay query below would miss it and wipe the selection too.
      // event.defaultPrevented is boolean, isTooltipOnlyEscape is boolean.
      return match([event.defaultPrevented, isTooltipOnlyEscape])
        .with([true, false], () => undefined)
        .with([false, P._], [true, true], () => {
          // ⌘⇧A is Deselect All in other Mac apps, so Shift opts out.
          const isSelectAllChord =
            (event.metaKey || event.ctrlKey) &&
            !event.shiftKey &&
            event.key.toLowerCase() === 'a'
          // With nothing selected, Esc is left alone.
          const isClearKey =
            event.key === 'Escape' && selectedCountRef.current > 0
          // Cheap key checks first: every other keystroke skips the DOM queries.
          // isSelectAllChord is boolean, isClearKey is boolean.
          return match([isSelectAllChord, isClearKey])
            .with([false, false], () => undefined)
            .with([true, P._], [false, true], () => {
              // Open dialogs, menus and listboxes own Escape/Cmd+A, so bulk selection stands down.
              if (document.querySelector(OPEN_OVERLAY_SELECTOR)) return

              // Editable surfaces, the search box included, keep native keyboard behavior.
              // isEditableTarget(document.activeElement) is boolean.
              return match(isEditableTarget(document.activeElement))
                .with(true, () => undefined)
                .with(false, () => {
                  // isSelectAllChord is boolean.
                  return match(isSelectAllChord)
                    .with(true, () => {
                      // The Inspector's file text keeps native select-all.
                      // isInspectorFocused() is boolean.
                      return match(
                        isInspectorFocused(
                          document.activeElement,
                          document.getSelection()?.anchorNode ?? null,
                        ),
                      )
                        .with(true, () => undefined)
                        .with(false, () => {
                          event.preventDefault()
                          // Like the disabled header checkbox: nothing to select, or an op is settling.
                          // isBulkOpBusyRef.current is boolean, eligibleNamesRef.current is SkillName[].
                          return match([
                            isBulkOpBusyRef.current,
                            eligibleNamesRef.current,
                          ])
                            .with([true, P._], [false, []], () => undefined)
                            .with([false, [P._, ...P.array()]], () => {
                              dispatch(selectAll(eligibleNamesRef.current))
                              return
                            })
                            .exhaustive()
                        })
                        .exhaustive()
                    })
                    .with(false, () => {
                      event.preventDefault()
                      // isBulkOpBusyRef.current is boolean.
                      return match(isBulkOpBusyRef.current)
                        .with(true, () => undefined)
                        .with(false, () => {
                          dispatch(clearSelection())
                        })
                        .exhaustive()
                    })
                    .exhaustive()
                })
                .exhaustive()
            })
            .exhaustive()
        })
        .exhaustive()
    }
    window.addEventListener('keydown', recordTooltipOnlyEscape, true)
    document.addEventListener('keydown', handleKey)
    return (): void => {
      window.removeEventListener('keydown', recordTooltipOnlyEscape, true)
      document.removeEventListener('keydown', handleKey)
    }
  }, [dispatch])
}

interface CreatePrimaryBulkActionOptions {
  selectedVisibleNames: Skill['name'][]
  selectedAgentId: Agent['id'] | null
  selectedAgentName: Agent['name'] | null
  sourceFilter: SourceFilterViewModel
  /** Source-view Orphan toggle active — repo narrowing is paused, so the
   *  confirm dialog must not claim a repo scope that isn't running. */
  orphanMode: boolean
  skills: Skill[]
  protectedNamesSet: ReadonlySet<Skill['name']>
}

type PrimaryBulkActionResult =
  | { kind: 'empty' }
  | { kind: 'stale-unlink'; staleNames: Skill['name'][] }
  | { kind: 'confirm'; confirm: BulkConfirmState }

/**
 * Builds the pending bulk confirm payload when MainContent primary action fires.
 * @param options - Current selection, active agent, source filter, skills, and protected names.
 * @returns Empty, stale-unlink failure, or a delete/unlink confirmation payload.
 * @example
 * createPrimaryBulkAction({ selectedVisibleNames: ['task'], selectedAgentId: null, selectedAgentName: null, sourceFilter, skills, protectedNamesSet })
 */
function createPrimaryBulkAction({
  selectedVisibleNames,
  selectedAgentId,
  selectedAgentName,
  sourceFilter,
  orphanMode,
  skills,
  protectedNamesSet,
}: CreatePrimaryBulkActionOptions): PrimaryBulkActionResult {
  // selectedVisibleNames is SkillName[].
  return match(selectedVisibleNames)
    .returnType<PrimaryBulkActionResult>()
    .with([], () => ({ kind: 'empty' }))
    .with([P._, ...P.array()], (selectedVisibleNames) => {
      const sourceSummary = orphanMode ? null : sourceFilter.summary

      if (selectedAgentId) {
        const { targets, staleNames } = buildAgentUnlinkTargets(
          skills,
          selectedVisibleNames,
          selectedAgentId,
        )
        if (staleNames.length > 0) {
          return { kind: 'stale-unlink', staleNames }
        }
        return {
          kind: 'confirm',
          confirm: {
            kind: 'unlink',
            origin: 'selection',
            skillNames: targets.map((target) => target.skillName),
            agentId: selectedAgentId,
            agentName: selectedAgentName,
            sourceSummary,
            unlinkTargets: targets,
          },
        }
      }

      const {
        deleteTargets,
        orphanRecords,
        staleDeleteErrors,
        orphanErrors,
        protectedErrors,
        protectedPaths,
      } = partitionGlobalDeleteTargets(
        skills,
        selectedVisibleNames,
        protectedNamesSet,
      )
      return {
        kind: 'confirm',
        confirm: {
          kind: 'delete',
          origin: 'selection',
          skillNames: selectedVisibleNames,
          agentId: null,
          agentName: null,
          sourceSummary,
          deleteTargets,
          orphanRecords,
          staleDeleteErrors,
          orphanErrors,
          protectedErrors,
          protectedPaths,
        },
      }
    })
    .exhaustive()
}

/**
 * Creates the InstalledListHeader primary action callback when MainContent renders.
 * @param options - Current selection, agent, source filter, skills, and protected names.
 * @returns Callback that opens a bulk confirmation or reports stale unlink rows.
 * @example
 * const handlePrimaryAction = usePrimaryBulkAction({ selectedVisibleNames, selectedAgentId, selectedAgentName: null, sourceFilter, skills, protectedNamesSet })
 */
function usePrimaryBulkAction({
  selectedVisibleNames,
  selectedAgentId,
  selectedAgentName,
  sourceFilter,
  orphanMode,
  skills,
  protectedNamesSet,
}: CreatePrimaryBulkActionOptions): () => void {
  const dispatch = useAppDispatch()

  return (): void => {
    const result = createPrimaryBulkAction({
      selectedVisibleNames,
      selectedAgentId,
      selectedAgentName,
      sourceFilter,
      orphanMode,
      skills,
      protectedNamesSet,
    })
    // result.kind is 'empty' | 'stale-unlink' | 'confirm'.
    return match(result)
      .with({ kind: 'empty' }, () => undefined)
      .with({ kind: 'stale-unlink' }, (result) => {
        flashFailedRows(result.staleNames)
        toast.error('Bulk unlink failed', {
          description: 'Selection changed. Rescan before unlinking.',
        })
        refreshAllData(dispatch)
        return
      })
      .with({ kind: 'confirm' }, (result) => {
        dispatch(setBulkConfirm(result.confirm))
      })
      .exhaustive()
  }
}

type BulkUnlinkConfirm = Extract<BulkConfirmState, { kind: 'unlink' }>
type BulkDeleteConfirm = Extract<BulkConfirmState, { kind: 'delete' }>
type HandOffRejectedDeleteSelection = (
  deleteNames: readonly Skill['name'][],
  cleanupReadyOrphanNames: readonly Skill['name'][],
  shouldHandOffSelection: boolean,
) => void
type ReconcileDeleteSelection = (
  deleteItems: readonly BulkDeleteItemResult[],
  orphanCleanupNames: ReadonlySet<Skill['name']>,
  shouldHandOffSelection: boolean,
) => { rescanRequiredNames: Skill['name'][] }

interface DeleteSelectionHandoff {
  handOffRejectedDeleteSelection: HandOffRejectedDeleteSelection
  reconcileDeleteSelection: ReconcileDeleteSelection
}

/**
 * Hands the selection off after a delete settles: failed rows flash, and for a
 * header-started delete the selection narrows to the rows the user can retry.
 * Narrowing only removes names, so an agent switch or a sync that cleared the
 * selection while the delete ran is never undone.
 * @param none - Reads dispatch from Redux hooks when MainContent mounts.
 * @returns Hand-off (rejected thunk) and reconcile (settled run) callbacks used by the delete confirmation hook.
 * @example
 * const { reconcileDeleteSelection } = useDeleteSelectionHandoff()
 */
function useDeleteSelectionHandoff(): DeleteSelectionHandoff {
  const dispatch = useAppDispatch()

  const handOffRejectedDeleteSelection = (
    deleteNames: readonly Skill['name'][],
    cleanupReadyOrphanNames: readonly Skill['name'][],
    shouldHandOffSelection: boolean,
  ): void => {
    const unresolvedNames = Array.from(
      new Set([...deleteNames, ...cleanupReadyOrphanNames]),
    )
    flashFailedRows(unresolvedNames)
    // A rejected thunk keeps its attempted targets ticked for a retry.
    // shouldHandOffSelection is boolean.
    match(shouldHandOffSelection)
      .with(true, () => {
        dispatch(narrowSelection(unresolvedNames))
      })
      .with(false, () => undefined)
      .exhaustive()
  }

  const reconcileDeleteSelection = (
    deleteItems: readonly BulkDeleteItemResult[],
    orphanCleanupNames: ReadonlySet<Skill['name']>,
    shouldHandOffSelection: boolean,
  ): { rescanRequiredNames: Skill['name'][] } => {
    const failedNames = deleteItems
      .filter((item) => item.outcome === 'error')
      .map((item) => item.skillName)
    const uniqueFailedNames = Array.from(new Set(failedNames))
    const rescanRequiredNames = Array.from(
      new Set(
        deleteItems
          .filter((item) =>
            isRescanRequiredDeleteError(item, orphanCleanupNames),
          )
          .map((item) => item.skillName),
      ),
    )
    const retryableFailedNames = uniqueFailedNames.filter(
      (name) => !rescanRequiredNames.includes(name),
    )

    flashFailedRows(uniqueFailedNames)
    // Only the retryable failures stay ticked; an all-success run clears.
    // shouldHandOffSelection is boolean.
    match(shouldHandOffSelection)
      .with(true, () => {
        dispatch(narrowSelection(retryableFailedNames))
      })
      .with(false, () => undefined)
      .exhaustive()
    return { rescanRequiredNames }
  }

  return {
    handOffRejectedDeleteSelection,
    reconcileDeleteSelection,
  }
}

/**
 * Executes reviewed agent-view unlink confirmations after the dialog closes.
 * A header-started unlink then narrows the selection to its failed rows (or to
 * its attempted targets when the thunk rejects), so a retry needs no re-tick.
 * @param none - Reads dispatch from Redux hooks when MainContent mounts.
 * @returns Async callback for a narrowed unlink confirmation payload.
 * @example
 * const confirmBulkUnlink = useConfirmBulkUnlink()
 */
function useConfirmBulkUnlink(): (confirm: BulkUnlinkConfirm) => Promise<void> {
  const dispatch = useAppDispatch()

  return async (confirm: BulkUnlinkConfirm): Promise<void> => {
    const { agentId, agentName } = confirm
    const shouldHandOffSelection = confirm.origin === 'selection'
    const action = await dispatch(
      unlinkSelectedFromAgent({
        agentId,
        selectedNames: confirm.unlinkTargets,
      }),
    )
    if (unlinkSelectedFromAgent.fulfilled.match(action)) {
      const failedNames = action.payload.items
        .filter((item) => item.outcome === 'error')
        .map((item) => item.skillName)
      const summary = formatUnlinkSummary(action.payload, agentName ?? 'agent')
      // Null unless a link was removed; a link that was already gone is not ours.
      const deletedItems = buildUnlinkedSkills(
        agentName ?? 'agent',
        confirm.unlinkTargets.map((target) => target.linkPath),
        action.payload,
      )
      flashFailedRows(failedNames)
      // shouldHandOffSelection is boolean.
      match(shouldHandOffSelection)
        .with(true, () => {
          dispatch(narrowSelection(failedNames))
        })
        .with(false, () => undefined)
        .exhaustive()
      // deletedItems is DeletedItems | null.
      match(deletedItems)
        .with(P.nonNullable, (deletedItems) => {
          toast.success(summary, viewDeletedItems(dispatch, deletedItems))
        })
        .with(null, () => {
          // failedNames is SkillName[].
          match(failedNames)
            .with([P._, ...P.array()], () => {
              toast.error('Bulk unlink failed', { description: summary })
            })
            .with([], () => {
              toast.info(summary)
            })
            .exhaustive()
        })
        .exhaustive()
    } else {
      const attemptedNames = confirm.unlinkTargets.map(
        (target) => target.skillName,
      )
      // Every attempted row failed, so each one flashes like a per-item failure.
      flashFailedRows(attemptedNames)
      // A rejected thunk keeps its attempted targets ticked for a retry.
      // shouldHandOffSelection is boolean.
      match(shouldHandOffSelection)
        .with(true, () => {
          dispatch(narrowSelection(attemptedNames))
        })
        .with(false, () => undefined)
        .exhaustive()
      toast.error('Bulk unlink failed', {
        description: errorToastDescription(action),
      })
    }
    refreshAllData(dispatch)
  }
}

interface ConfirmBulkDeleteOptions {
  reconcileDeleteSelection: ReconcileDeleteSelection
  handOffRejectedDeleteSelection: HandOffRejectedDeleteSelection
}

/**
 * Executes reviewed global delete confirmations: orphan links first, then the
 * skills, so the toast offers the full undo time.
 * @param options - Rejected-delete hand-off and selection-reconciliation callbacks.
 * @returns Async callback for a narrowed delete confirmation payload.
 * @example
 * const confirmBulkDelete = useConfirmBulkDelete({ reconcileDeleteSelection, handOffRejectedDeleteSelection })
 */
function useConfirmBulkDelete({
  reconcileDeleteSelection,
  handOffRejectedDeleteSelection,
}: ConfirmBulkDeleteOptions): (confirm: BulkDeleteConfirm) => Promise<void> {
  const dispatch = useAppDispatch()
  const { undoDeleteFromToast } = useUndoDelete()

  return async (confirm: BulkDeleteConfirm): Promise<void> => {
    const { deleteTargets, orphanRecords, staleDeleteErrors, orphanErrors } =
      confirm
    // Only the header's Delete hands off the selection; a card's own Delete
    // leaves the other ticked rows to the reducers.
    const shouldHandOffSelection = confirm.origin === 'selection'
    // Protected entries are skips, so deleteItems only tracks attempted work.
    const deleteItems: BulkDeleteItemResult[] = [
      ...staleDeleteErrors,
      ...orphanErrors,
    ]

    const cleanupReadyOrphanNames = orphanRecords.map(
      (record) => record.skillName,
    )
    const orphanCleanupNames = new Set([
      ...cleanupReadyOrphanNames,
      ...orphanErrors.map((item) => item.skillName),
    ])

    const reviewedPaths = new Map<SkillName, readonly AbsolutePath[]>([
      ...deleteTargets.map(
        (target) => [target.skillName, [target.skillPath]] as const,
      ),
      ...orphanRecords.map(
        (record) =>
          [
            record.skillName,
            record.agents.map((agent) => agent.linkPath),
          ] as const,
      ),
    ])

    // Links go first: the undo time starts when the skill delete ends, so no
    // slower step may follow it.
    if (orphanRecords.length > 0) {
      const action = await dispatch(clearSelectedOrphanSymlinks(orphanRecords))
      if (clearSelectedOrphanSymlinks.fulfilled.match(action)) {
        deleteItems.push(...action.payload.items)
      } else {
        const message = errorToastDescription(action)
        // Nothing else was reviewed, so the whole delete failed.
        if (deleteTargets.length === 0 && deleteItems.length === 0) {
          handOffRejectedDeleteSelection(
            [],
            cleanupReadyOrphanNames,
            shouldHandOffSelection,
          )
          toast.error('Bulk delete failed', { description: message })
          refreshAllData(dispatch)
          return
        }
        deleteItems.push(...toRejectedDeleteItems(orphanRecords, message))
      }
    }

    let undoExpiresAt: IsoTimestamp | undefined
    if (deleteTargets.length > 0) {
      const action = await dispatch(deleteSelectedSkills(deleteTargets))
      if (deleteSelectedSkills.fulfilled.match(action)) {
        deleteItems.push(...action.payload.items)
        undoExpiresAt = action.payload.undoExpiresAt
      } else {
        const message = errorToastDescription(action)
        // Only links that are still there can be retried.
        const retryableOrphanNames = deleteItems
          .filter(
            (item) =>
              item.outcome === 'error' &&
              cleanupReadyOrphanNames.includes(item.skillName) &&
              !isRescanRequiredDeleteError(item, orphanCleanupNames),
          )
          .map((item) => item.skillName)
        handOffRejectedDeleteSelection(
          deleteTargets.map((target) => target.skillName),
          retryableOrphanNames,
          shouldHandOffSelection,
        )
        deleteItems.push(...toRejectedDeleteItems(deleteTargets, message))
        // Null unless a link was removed; Undo cannot bring those back.
        const removedLinks = buildDeletedSkills({
          items: deleteItems,
          reviewedPaths,
          kept: confirm.protectedPaths,
          undo: null,
        })
        toast.error('Bulk delete failed', {
          // With removed links, View names the reason of each failure.
          // removedLinks is DeletedItems | null.
          description: match(removedLinks)
            .with(P.nonNullable, () =>
              formatCascadeSummary({ items: deleteItems }),
            )
            .with(null, () => message)
            .exhaustive(),
          ...viewDeletedItems(dispatch, removedLinks),
        })
        refreshAllData(dispatch)
        return
      }
    }

    // deleteItems is BulkDeleteItemResult[].
    return match(deleteItems)
      .with([], () => undefined)
      .with([P._, ...P.array()], () => {
        const tombstoneIds = deleteItems
          .filter(
            (
              item,
            ): item is Extract<BulkDeleteItemResult, { outcome: 'deleted' }> =>
              item.outcome === 'deleted',
          )
          .map((item) => item.tombstoneId)
        // Reviewed links that a cleared record did not remove were already gone.
        const missingOrphanCount = orphanRecords.reduce((count, record) => {
          const outcome = deleteItems.find(
            (item) =>
              item.skillName === record.skillName &&
              item.outcome === 'orphan-cleared',
          )
          // outcome?.outcome is 'error' | 'deleted' | 'orphan-cleared' | undefined.
          return match(outcome)
            .with(
              { outcome: 'orphan-cleared' },
              (outcome) =>
                count + record.agents.length - outcome.removed.length,
            )
            .with(
              undefined,
              { outcome: 'error' },
              { outcome: 'deleted' },
              () => count,
            )
            .exhaustive()
        }, 0)
        const { rescanRequiredNames } = reconcileDeleteSelection(
          deleteItems,
          orphanCleanupNames,
          shouldHandOffSelection,
        )
        refreshAllData(dispatch)
        const summary = appendDeleteRescanSummary(
          formatCascadeSummary({ items: deleteItems }, missingOrphanCount),
          staleDeleteErrors.length,
          rescanRequiredNames.length,
        )

        const toastId: ToastId = `bulk-delete-${Date.now()}`
        const deletedItems = buildDeletedSkills({
          items: deleteItems,
          reviewedPaths,
          kept: confirm.protectedPaths,
          undo: undoExpiresAt ? { toastId, expiresAt: undoExpiresAt } : null,
        })

        if (!deletedItems?.undo) {
          // Nothing to undo: orphan links are gone for good, or nothing was removed.
          const view = viewDeletedItems(dispatch, deletedItems)
          const hasFailure = deleteItems.some(
            (item) => item.outcome === 'error',
          )
          const hasSuccess = deleteItems.some(
            (item) => item.outcome !== 'error',
          )
          // deletedItems is DeletedItems | null, hasSuccess is boolean.
          match([deletedItems, hasSuccess])
            .with([P.nonNullable, true], () => {
              toast.success(summary, view)
            })
            .with([null, P._], [P.nonNullable, false], () => {
              // hasFailure is boolean.
              match(hasFailure)
                .with(true, () => {
                  // Also when a link went before the failure, so the list still opens.
                  toast.error('Bulk delete failed', {
                    description: summary,
                    ...view,
                  })
                })
                .with(false, () => {
                  toast.info('The orphan symlinks were already gone')
                })
                .exhaustive()
            })
            .exhaustive()
          return
        }

        const deletedNames = deleteItems
          .filter((item) => item.outcome === 'deleted')
          .map((item) => item.skillName)
        const { expiresAt } = deletedItems.undo
        const handleToastDismissed = (): void => {
          dispatch(clearUndoToastIfCurrent(toastId))
        }
        toast(
          <UndoToast
            skillNames={deletedNames}
            tombstoneIds={tombstoneIds}
            expiresAt={expiresAt}
            summary={summary}
            onUndo={async () => undoDeleteFromToast(deletedItems)}
            onView={() => dispatch(showDeletedItems(deletedItems))}
            toastId={toastId}
          />,

          {
            id: toastId,
            // The main process set the deadline before its answer travelled here.
            duration: Math.max(1, new Date(expiresAt).getTime() - Date.now()),
            // Only the summary line is beside the close button, and it makes its own
            // room. The countdown row below needs the full width.
            style: { paddingRight: '16px' },
            onDismiss: handleToastDismissed,
            onAutoClose: handleToastDismissed,
          },
        )
        dispatch(
          setUndoToast({
            id: toastId,
            kind: 'delete',
            skillNames: deletedNames,
            tombstoneIds,
            expiresAt,
            summary,
          }),
        )
      })
      .exhaustive()
  }
}

interface BulkConfirmActions {
  handleConfirmBulk: () => Promise<void>
  handleCancelBulkConfirm: () => void
}

/**
 * Wires the active bulk confirmation snapshot to delete/unlink executors.
 * @param bulkConfirm - Pending dialog payload from Redux, or null when closed.
 * @returns Confirm and cancel callbacks consumed by BulkConfirmDialog.
 * @example
 * const { handleConfirmBulk } = useBulkConfirmActions(bulkConfirm)
 */
function useBulkConfirmActions(
  bulkConfirm: BulkConfirmState | null,
): BulkConfirmActions {
  const dispatch = useAppDispatch()
  const { handOffRejectedDeleteSelection, reconcileDeleteSelection } =
    useDeleteSelectionHandoff()
  const confirmBulkUnlink = useConfirmBulkUnlink()
  const confirmBulkDelete = useConfirmBulkDelete({
    reconcileDeleteSelection,
    handOffRejectedDeleteSelection,
  })

  const handleConfirmBulk = async (): Promise<void> => {
    /* v8 ignore next -- the Confirm button only mounts while bulkConfirm is set. */
    if (!bulkConfirm) return
    const confirm = bulkConfirm
    dispatch(clearBulkConfirm())
    // confirm.kind is 'delete' | 'unlink'.
    return match(confirm)
      .with({ kind: 'unlink' }, async (confirm) => {
        await confirmBulkUnlink(confirm)
        return
      })
      .with({ kind: 'delete' }, async (confirm) => {
        await confirmBulkDelete(confirm)
      })
      .exhaustive()
  }

  const handleCancelBulkConfirm = (): void => {
    dispatch(clearBulkConfirm())
  }

  return { handleConfirmBulk, handleCancelBulkConfirm }
}

interface MainContentEventHandlerOptions {
  repoFacetOptions: RepoFacetOption[]
}

interface MainContentEventHandlers {
  handleClearFilter: () => void
  handleSkillTypeFilterChange: (value: SkillTypeFilter) => void
  handleToggleSource: (source: SourceKey) => void
  handleSourceFilterModeChange: (mode: SourceFilterMode) => void
  handleSelectShowAllRepos: (event: Event) => void
  handleSelectAllRepos: (event: Event) => void
  excludedSkillTypeToggleHandlers: ExcludedSkillTypeToggleHandlers
  handleKeepDropdownOpen: (event: Event) => void
  handleSelectClearExcludedSkillTypeFilters: (event: Event) => void
  handleCopyAction: () => void
}

/**
 * Builds stable event callbacks for MainContent toolbar and copy controls.
 * @param options - Source facet rows for the repo menu's select-all behavior.
 * @returns Event handlers that dispatch UI slice actions for MainContent children.
 * @example
 * const handlers = useMainContentEventHandlers({ repoFacetOptions: [] })
 */
function useMainContentEventHandlers({
  repoFacetOptions,
}: MainContentEventHandlerOptions): MainContentEventHandlers {
  const dispatch = useAppDispatch()

  const handleClearFilter = (): void => {
    dispatch(selectAgent(null))
  }

  const handleSkillTypeFilterChange = (value: SkillTypeFilter): void => {
    dispatch(setSkillTypeFilter(value))
  }

  const handleToggleSource = (source: SourceKey): void => {
    dispatch(toggleSource(source))
  }

  const handleSourceFilterModeChange = (mode: SourceFilterMode): void => {
    dispatch(setSourceFilterMode(mode))
  }

  const handleSelectShowAllRepos = (event: Event): void => {
    event.preventDefault()
    dispatch(clearSelectedSources())
  }

  const handleSelectAllRepos = (event: Event): void => {
    event.preventDefault()
    dispatch(
      setSelectedSources(repoFacetOptions.map((option) => option.source)),
    )
  }

  const handleToggleExcludedSkillTypeFilter = (
    value: ExcludableSkillTypeFilter,
  ): void => {
    dispatch(toggleExcludedSkillTypeFilter(value))
  }

  const excludedSkillTypeToggleHandlers = {
    symlinked: (): void => {
      handleToggleExcludedSkillTypeFilter('symlinked')
    },
    local: (): void => {
      handleToggleExcludedSkillTypeFilter('local')
    },
    gstack: (): void => {
      handleToggleExcludedSkillTypeFilter('gstack')
    },
    orphan: (): void => {
      handleToggleExcludedSkillTypeFilter('orphan')
    },
    unique: (): void => {
      handleToggleExcludedSkillTypeFilter('unique')
    },
  }

  const handleClearExcludedSkillTypeFilters = (): void => {
    dispatch(clearExcludedSkillTypeFilters())
  }

  const handleKeepDropdownOpen = (event: Event): void => {
    event.preventDefault()
  }

  const handleSelectClearExcludedSkillTypeFilters = (event: Event): void => {
    event.preventDefault()
    handleClearExcludedSkillTypeFilters()
  }

  const handleCopyAction = (): void => {
    dispatch(setBulkCopyModalOpen(true))
  }

  return {
    handleClearFilter,
    handleSkillTypeFilterChange,
    handleToggleSource,
    handleSourceFilterModeChange,
    handleSelectShowAllRepos,
    handleSelectAllRepos,
    excludedSkillTypeToggleHandlers,
    handleKeepDropdownOpen,
    handleSelectClearExcludedSkillTypeFilters,
    handleCopyAction,
  }
}

/**
 * Build bulk-delete targets only for delete confirms so MainContent stays branch-light.
 * @param bulkConfirm - Pending bulk confirm dialog state.
 * @returns Partitioned delete targets, or null for unlink/no dialog.
 * @example
 * getBulkDeleteTargetSummary(confirmState)
 */
function getBulkDeleteTargetSummary(
  bulkConfirm: BulkConfirmState | null,
): PartitionedGlobalDeleteTargets | null {
  if (!bulkConfirm || bulkConfirm.kind !== 'delete') return null
  return {
    deleteTargets: bulkConfirm.deleteTargets,
    orphanRecords: bulkConfirm.orphanRecords,
    staleDeleteErrors: bulkConfirm.staleDeleteErrors,
    orphanErrors: bulkConfirm.orphanErrors,
    protectedErrors: bulkConfirm.protectedErrors,
    protectedPaths: bulkConfirm.protectedPaths,
  }
}

/**
 * Extract the protected-skill count from a nullable bulk-delete summary.
 * Module-scope keeps the `??` branch out of MainContent's complexity budget.
 * @param summary - Partitioned delete targets, or null when no delete is pending.
 * @returns Count of protected skills that will be skipped in this batch.
 * @example
 * getProtectedSkippedCount(null) // => 0
 */
function getProtectedSkippedCount(
  summary: PartitionedGlobalDeleteTargets | null,
): number {
  return summary?.protectedErrors.length ?? 0
}

/**
 * Pick the bulk-confirm dialog's warning-icon tint: red for the irreversible
 * delete, amber for the lighter unlink. Module-scope (taking the whole state,
 * so the call site needs no optional chain) keeps this branch out of
 * MainContent's complexity budget.
 * @param bulkConfirm - Pending bulk confirm dialog state, or null when closed.
 * @returns Tailwind text-color class for the AlertTriangle glyph.
 * @example
 * bulkConfirmIconColorClass({ kind: 'delete', ... }) // => 'text-destructive'
 * bulkConfirmIconColorClass({ kind: 'unlink', ... }) // => 'text-warning'
 */
function bulkConfirmIconColorClass(
  bulkConfirm: BulkConfirmState | null,
): string {
  // bulkConfirm?.kind is 'delete' | 'unlink' | undefined.
  return match(bulkConfirm?.kind)
    .with('delete', () => 'text-destructive')
    .with(undefined, 'unlink', () => 'text-warning')
    .exhaustive()
}

/**
 * Disable destructive confirm when every reviewed row is stale and no cleanup can run.
 * @param bulkConfirm - Pending bulk confirm dialog state.
 * @param summary - Partitioned delete targets for the dialog.
 * @returns True when the primary button would be a no-op.
 * @example
 * isBulkDeleteConfirmPrimaryDisabled(confirmState, summary)
 */
function isBulkDeleteConfirmPrimaryDisabled(
  bulkConfirm: BulkConfirmState | null,
  summary: PartitionedGlobalDeleteTargets | null,
): boolean {
  // bulkConfirm?.kind is 'delete' | 'unlink' | undefined, summary is PartitionedGlobalDeleteTargets | null.
  return match([bulkConfirm?.kind, summary])
    .with([P.union(undefined, 'unlink'), P._], ['delete', null], () => false)
    .with(['delete', P.nonNullable], ([, summary]) => {
      // Disable when nothing can actually be deleted (all protected, all stale, or empty).
      return (
        summary.deleteTargets.length === 0 && summary.orphanRecords.length === 0
      )
    })
    .exhaustive()
}

/**
 * Detects orphan cleanup errors that need a fresh scan, not a direct retry.
 * @param item - Bulk delete item result from source delete or orphan cleanup.
 * @param orphanCleanupNames - Names known to come from orphan cleanup/preflight.
 * @returns True when selecting the row again would repeat the same stale failure.
 * @example
 * isRescanRequiredDeleteError(item, new Set(['abandoned']))
 */
function isRescanRequiredDeleteError(
  item: BulkDeleteItemResult,
  orphanCleanupNames: ReadonlySet<Skill['name']>,
): boolean {
  return (
    item.outcome === 'error' &&
    orphanCleanupNames.has(item.skillName) &&
    (item.error.code === 'ESTALE' ||
      item.error.message.includes('Rescan before cleanup'))
  )
}

/**
 * Gives every row of a rejected delete step its own failure, so the summary and
 * the `View` list count it. Called by {@link useConfirmBulkDelete}.
 * @param targets - Reviewed skills or orphan records the step was called with.
 * @param message - Reason from the rejected thunk.
 * @returns One `error` outcome per target, in the same order.
 * @example
 * toRejectedDeleteItems([{ skillName: 'task' }], 'Disk offline')
 * // => [{ skillName: 'task', outcome: 'error', error: { message: 'Disk offline' } }]
 */
function toRejectedDeleteItems(
  targets: readonly { skillName: SkillName }[],
  message: string,
): BulkDeleteItemResult[] {
  return targets.map(({ skillName }) => ({
    skillName,
    outcome: 'error',
    error: { message },
  }))
}

/**
 * Appends stale-row guidance to bulk delete summaries when cleanup cannot run yet.
 * @param summary - Existing formatted delete/orphan summary.
 * @param staleDeleteCount - Number of source/local rows needing a fresh scan.
 * @param orphanRescanCount - Number of stale orphan rows excluded from retry.
 * @returns Summary with explicit rescan guidance when needed.
 * @example
 * appendDeleteRescanSummary('Deleted 1 of 3 skills.', 1, 1)
 */
function appendDeleteRescanSummary(
  summary: string,
  staleDeleteCount: number,
  orphanRescanCount: number,
): string {
  const guidance: string[] = []
  if (staleDeleteCount > 0) {
    guidance.push(
      `${staleDeleteCount} selected ${pluralize(staleDeleteCount, 'skill')} ${pluralize(staleDeleteCount, 'needs', 'need')} a rescan before delete.`,
    )
  }
  if (orphanRescanCount > 0) {
    guidance.push(
      `${orphanRescanCount} orphan ${pluralize(orphanRescanCount, 'skill')} ${pluralize(orphanRescanCount, 'needs', 'need')} a rescan before cleanup.`,
    )
  }
  // guidance is string[].
  return match(guidance)
    .with([], () => summary)
    .with([P._, ...P.array()], () => {
      const suffix = guidance.join(' ')
      return summary.length > 0 ? `${summary} ${suffix}` : suffix
    })
    .exhaustive()
}

/**
 * Main content area (flexible width).
 * Owns the Installed toolbar, the Installed list header, and the global
 * keyboard shortcuts that back the bulk-delete flow (Cmd/Ctrl+A, Esc).
 */
export const MainContent = function MainContent(): React.ReactElement {
  const mode = useAppSelector(
    (state) => state.rendererPreferences.skillsViewMode,
  )
  const isInspectorOpen = useAppSelector(selectIsInspectorOpen)
  const [collapseToken, setCollapseToken] = useState(0)
  const [treeExpanded, setTreeExpanded] = useState(false)
  const dispatch = useAppDispatch()
  const selectedAgentId = useAppSelector((state) => state.ui.selectedAgentId)
  const skillTypeFilter = useAppSelector((state) => state.ui.skillTypeFilter)
  const { items: agents } = useAppSelector((state) => state.agents)
  const eligibleNames = useAppSelector(selectBulkSelectableVisibleSkillNames)
  const selectedVisibleNames = useAppSelector(selectSelectedVisibleNames)
  const selectedAllNames = useAppSelector(selectSelectedSkillNames)
  const skills = useAppSelector(selectSkillsItems)
  const bulkConfirm = useAppSelector(selectBulkConfirm)
  const isBulkOpBusy = useAppSelector(selectIsBulkOpBusy)
  const sourceFilter = useAppSelector(selectSourceFilterViewModel)
  const orphanCount = useAppSelector(selectOrphanCount)
  // Source-view orphan mode: the Orphan toolbar toggle flipped the list from
  // source rows to orphan rows. Repo narrowing/pills are suppressed while on.
  const orphanMode = isSourceOrphanMode(selectedAgentId, skillTypeFilter)
  const repoFacetOptions = useAppSelector(selectRepoFacetOptions)
  const excludedSkillTypeFilters = useAppSelector(
    selectExcludedSkillTypeFilters,
  )
  const protectedNamesSet = useAppSelector(selectProtectedNamesSet)

  const selectedAgent = agents.find((a) => a.id === selectedAgentId)
  const bulkDeleteTargetSummary = getBulkDeleteTargetSummary(bulkConfirm)

  const isBulkConfirmPrimaryDisabled = isBulkDeleteConfirmPrimaryDisabled(
    bulkConfirm,
    bulkDeleteTargetSummary,
  )
  const selectedSkillTypeLabel =
    SKILL_TYPE_FILTER_OPTIONS.find((option) => option.value === skillTypeFilter)
      ?.label ?? 'All types'
  const availableExcludeTypes = getAvailableExcludeTypes(skillTypeFilter)
  // excludedSkillTypeFilters is ExcludableSkillTypeFilter[].
  const skillTypeTriggerLabel = match(excludedSkillTypeFilters)
    .with([], () => selectedSkillTypeLabel)
    .with(
      [P._, ...P.array()],
      () =>
        `${selectedSkillTypeLabel} · ${excludedSkillTypeFilters.length} excluded`,
    )
    .exhaustive()
  useInstalledBulkKeyboardShortcuts({
    selectedCount: selectedAllNames.length,
    eligibleNames,
    isBulkOpBusy,
  })
  const {
    handleClearFilter,
    handleSkillTypeFilterChange,
    handleToggleSource,
    handleSourceFilterModeChange,
    handleSelectShowAllRepos,
    handleSelectAllRepos,
    excludedSkillTypeToggleHandlers,
    handleKeepDropdownOpen,
    handleSelectClearExcludedSkillTypeFilters,
    handleCopyAction,
  } = useMainContentEventHandlers({ repoFacetOptions })

  // Wire the main-process `skills:deleteProgress` event into Redux. Fires
  // only for batches large enough to warrant a counter (see main handler).
  useInitialEffect(() => {
    const unsubscribe = window.electron.skills.onDeleteProgress((payload) => {
      dispatch(setBulkProgress(payload))
    })
    return unsubscribe
  })

  const handlePrimaryAction = usePrimaryBulkAction({
    selectedVisibleNames,
    selectedAgentId,
    selectedAgentName: selectedAgent?.name ?? null,
    sourceFilter,
    orphanMode,
    skills,
    protectedNamesSet,
  })
  const { handleConfirmBulk, handleCancelBulkConfirm } =
    useBulkConfirmActions(bulkConfirm)

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="relative h-full flex flex-col overflow-hidden outline-none"
    >
      {/* Moves the window, like the strip above the Inspector, which may be hidden.
          It covers only the toolbar's own top padding. */}
      <div className="drag-region absolute inset-x-0 top-0 h-4" />
      <InstalledToolbar
        sourceFilter={sourceFilter}
        selectedAgentId={selectedAgentId}
        orphanCount={orphanCount}
        orphanMode={orphanMode}
        selectedSkillTypeLabel={selectedSkillTypeLabel}
        skillTypeFilter={skillTypeFilter}
        excludedSkillTypeFilters={excludedSkillTypeFilters}
        availableExcludeTypes={availableExcludeTypes}
        skillTypeTriggerLabel={skillTypeTriggerLabel}
        excludedSkillTypeToggleHandlers={excludedSkillTypeToggleHandlers}
        onSelectShowAllRepos={handleSelectShowAllRepos}
        onSelectAllRepos={handleSelectAllRepos}
        onToggleSource={handleToggleSource}
        onSourceFilterModeChange={handleSourceFilterModeChange}
        onKeepDropdownOpen={handleKeepDropdownOpen}
        onSkillTypeFilterChange={handleSkillTypeFilterChange}
        onSelectClearExcludedSkillTypeFilters={
          handleSelectClearExcludedSkillTypeFilters
        }
      />

      <InstalledFilterPills
        selectedAgent={selectedAgent}
        sourceFilter={sourceFilter}
        orphanMode={orphanMode}
        onClearAgent={handleClearFilter}
        onClearOrphanMode={() => handleSkillTypeFilterChange('all')}
      />
      <ProtectionNotices />

      {/* The header sits outside the list's scroller, so it never scrolls away. */}
      <div className="flex-1 min-h-0 overflow-hidden flex flex-col pt-3 pb-4 pl-4 pr-[5px]">
        {/* 11px = the list's 6px scrollbar gutter + each row's pr-[5px], so the
                toggle's right edge lines up with the cards below. Padding, not
                a clipped gutter: clipping would cut the buttons' focus rings. */}
        <div className="flex h-9 shrink-0 items-center pr-[11px]">
          {
            // mode is 'list' | 'tree'.
            match(mode)
              .with('tree', () => (
                <CollapseAllButton
                  hasOpenSkill={treeExpanded}
                  onCollapse={() => setCollapseToken((value) => value + 1)}
                />
              ))
              .with('list', () => null)
              .exhaustive()
          }
          {/* ml-auto: in List this group is alone in the strip. */}
          <div className="ml-auto flex items-center gap-1">
            <SegmentedControl
              aria-label="Skills view"
              size="sm"
              value={mode}
              onValueChange={(value) => dispatch(setSkillsViewMode(value))}
              options={[
                { value: 'list', label: 'List', icon: ListIcon },
                { value: 'tree', label: 'Tree', icon: ListTree },
              ]}
            />
            <InspectorToggle />
          </div>
        </div>
        {/* Reserves the list's scrollbar gutter and each row's pr-[5px], so
                the header's right edge lines up with the cards below. */}
        <div className="skills-list-scrollbar shrink-0 overflow-hidden [scrollbar-gutter:stable] pr-[5px]">
          <InstalledListHeader
            onPrimaryAction={handlePrimaryAction}
            onCopyAction={handleCopyAction}
            // Orphan rows have no real directory — `path` is a dead agent
            // symlink — so copying one would replicate the broken link.
            // orphanMode is boolean.
            copyDisabledReason={match(orphanMode)
              .with(
                true,
                () => 'Orphaned skills have no source directory to copy',
              )
              .with(false, () => undefined)
              .exhaustive()}
            agentDisplayName={selectedAgent?.name}
          />
        </div>
        <div className="flex-1 min-h-0 pt-3">
          <SkillsList>
            {
              // mode is 'list' | 'tree'.
              match(mode)
                .with('tree', () => (
                  <SkillTreeBoundary
                    useList={() => dispatch(setSkillsViewMode('list'))}
                  >
                    <SkillsTree
                      collapseToken={collapseToken}
                      onExpandedChange={(expanded) => setTreeExpanded(expanded)}
                    />
                  </SkillTreeBoundary>
                ))
                .with('list', () => undefined)
                .exhaustive()
            }
          </SkillsList>
        </div>
      </div>

      {/* The credit belongs in the window's bottom-right corner, whichever pane is there. */}
      {
        // isInspectorOpen is boolean.
        match(isInspectorOpen)
          .with(true, () => null)
          .with(false, () => <BackgroundAttribution />)
          .exhaustive()
      }

      <UnlinkDialog />
      <AddSymlinkModal />
      <CopyToAgentsModal />
      <BulkCopyToAgentsModal />
      <SyncResultDialog />
      <CleanupAgentDialog />
      <SymlinkCleanupDialog />
      <LockPruneDialog />
      <ProtectDialog />

      {/*
         Bulk delete / unlink confirmation. Copy is driven by
         the kind flag so the dispatch site stays a single handler.
        */}
      <BulkConfirmDialog
        bulkConfirm={bulkConfirm}
        bulkDeleteTargetSummary={bulkDeleteTargetSummary}
        isPrimaryDisabled={isBulkConfirmPrimaryDisabled}
        onCancel={handleCancelBulkConfirm}
        onConfirm={handleConfirmBulk}
      />
    </main>
  )
}

interface InstalledToolbarProps {
  sourceFilter: SourceFilterViewModel
  selectedAgentId: Agent['id'] | null
  /** Orphan row count — gates the source-view Orphan toggle's visibility. */
  orphanCount: SkillCount
  /** True while the source-view Orphan toggle is active. */
  orphanMode: boolean
  selectedSkillTypeLabel: string
  skillTypeFilter: SkillTypeFilter
  excludedSkillTypeFilters: ExcludableSkillTypeFilter[]
  availableExcludeTypes: ExcludableSkillTypeFilter[]
  skillTypeTriggerLabel: string
  excludedSkillTypeToggleHandlers: ExcludedSkillTypeToggleHandlers
  onSelectShowAllRepos: (event: Event) => void
  onSelectAllRepos: (event: Event) => void
  onToggleSource: (source: SourceKey) => void
  onSourceFilterModeChange: (mode: SourceFilterMode) => void
  onKeepDropdownOpen: (event: Event) => void
  onSkillTypeFilterChange: (value: SkillTypeFilter) => void
  onSelectClearExcludedSkillTypeFilters: (event: Event) => void
}

/**
 * Renders the Installed toolbar controls after MainContent wires their Redux handlers.
 * Sort and the visible count live in {@link InstalledListHeader}, above the list.
 * @param props - Filter state and event handlers from MainContent.
 * @returns Search, source, and (agent view) skill type filter controls.
 * @example
 * <InstalledToolbar sourceFilter={sourceFilter} selectedAgentId={null} {...handlers} />
 */
const InstalledToolbar = function InstalledToolbar({
  sourceFilter,
  selectedAgentId,
  orphanCount,
  orphanMode,
  selectedSkillTypeLabel,
  skillTypeFilter,
  excludedSkillTypeFilters,
  availableExcludeTypes,
  skillTypeTriggerLabel,
  excludedSkillTypeToggleHandlers,
  onSelectShowAllRepos,
  onSelectAllRepos,
  onToggleSource,
  onSourceFilterModeChange,
  onKeepDropdownOpen,
  onSkillTypeFilterChange,
  onSelectClearExcludedSkillTypeFilters,
}: InstalledToolbarProps): React.ReactElement {
  return (
    <div className="@container/toolbar p-4 border-b border-border shrink-0">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-[min(16rem,100%)] flex-[1_1_16rem]">
          <SearchBox />
        </div>

        {/* One box, so the filters go to the next line together, never one alone. */}
        <div className="flex min-w-0 max-w-full items-center gap-2 @max-compact/toolbar:gap-1">
          <BookmarkCategoryFilter surface="installed" />
          <SourceRepositoryFilterMenu
            sourceFilter={sourceFilter}
            disabled={orphanMode}
            onSelectShowAllRepos={onSelectShowAllRepos}
            onSelectAllRepos={onSelectAllRepos}
            onToggleSource={onToggleSource}
            onSourceFilterModeChange={onSourceFilterModeChange}
            onKeepDropdownOpen={onKeepDropdownOpen}
          />

          {/* Source-view orphan toggle — rendered only while orphans exist so the
              toolbar carries no permanent chrome for a normally-empty state. While
              active, the "marked as orphaned" FilterPill below keeps a labeled
              exit even if cleanup drops the count to zero. */}
          {
            // shouldShowOrphanToggle() is boolean.
            match(shouldShowOrphanToggle(selectedAgentId, orphanCount))
              .with(true, () => (
                <OrphanModeToggle
                  orphanCount={orphanCount}
                  active={orphanMode}
                  onToggle={onSkillTypeFilterChange}
                />
              ))
              .with(false, () => null)
              .exhaustive()
          }

          {selectedAgentId ? (
            <SkillTypeFilterMenu
              selectedSkillTypeLabel={selectedSkillTypeLabel}
              skillTypeFilter={skillTypeFilter}
              excludedSkillTypeFilters={excludedSkillTypeFilters}
              availableExcludeTypes={availableExcludeTypes}
              skillTypeTriggerLabel={skillTypeTriggerLabel}
              excludedSkillTypeToggleHandlers={excludedSkillTypeToggleHandlers}
              onSkillTypeFilterChange={onSkillTypeFilterChange}
              onKeepDropdownOpen={onKeepDropdownOpen}
              onSelectClearExcludedSkillTypeFilters={
                onSelectClearExcludedSkillTypeFilters
              }
            />
          ) : null}
        </div>
      </div>
    </div>
  )
}

interface OrphanModeToggleProps {
  orphanCount: SkillCount
  /** True while the toggle is on — drives `aria-pressed` and the tint. */
  active: boolean
  onToggle: (value: 'all' | 'orphan') => void
}

/**
 * Source-view-only toggle that swaps the Installed list between source rows
 * and orphan rows. Rendered by {@link InstalledToolbar} only when no agent is
 * selected and at least one orphan exists — a normally-empty state gets no
 * permanent chrome. The active state is also surfaced by the
 * "Showing skills marked as orphaned" {@link FilterPill} banner, which keeps
 * a labeled exit when cleanup drops the count to zero and this toggle
 * unmounts.
 *
 * Accepted tradeoff (plan-acknowledged): toggling routes through
 * {@link setSkillTypeFilter}, which prunes `excludedSkillTypeFilters` to the
 * 'orphan'-compatible set — entering the mode can drop a persisted exclude.
 * Excludes are an agent-view-only, transient power-user axis, so the loss is
 * deliberate rather than preserved like `selectedSources` ticks.
 * @param props - Orphan row count, active state, and the filter-change handler.
 * @returns Ghost button toggle matching the adjacent dropdown triggers.
 * @example
 * <OrphanModeToggle orphanCount={3} active={false} onToggle={setFilter} />
 */
const OrphanModeToggle = function OrphanModeToggle({
  orphanCount,
  active,
  onToggle,
}: OrphanModeToggleProps): React.ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          aria-pressed={active}
          // WCAG 2.5.3 (Label in Name): the accessible name must start with
          // the visible "Orphan" text so voice control can target it.
          // active is boolean.
          aria-label={match(active)
            .with(
              true,
              () =>
                `Orphan view on, showing ${orphanCount} ${pluralize(orphanCount, 'orphan')} — show source skills`,
            )
            .with(
              false,
              () =>
                `Orphan view, show ${orphanCount} ${pluralize(orphanCount, 'orphaned skill')}`,
            )
            .exhaustive()}
          onClick={() =>
            onToggle(
              // active is boolean.
              match(active)
                .returnType<'all' | 'orphan'>()
                .with(true, () => 'all')
                .with(false, () => 'orphan')
                .exhaustive(),
            )
          }
          className={cn(
            FILTER_TRIGGER_CLASS,
            'shrink-0',
            active && FILTER_TRIGGER_ACTIVE_CLASS,
          )}
        >
          {/* Same destructive dot as the Orphan entry in
              SKILL_TYPE_FILTER_OPTIONS (DESIGN.md: Orphan → --destructive). */}
          <span
            className={cn(
              'h-2 w-2 rounded-full bg-destructive',
              FILTER_TRIGGER_ICON_CLASS,
            )}
          />
          <FilterTriggerLabel
            label={`Orphan (${orphanCount})`}
            shortLabel={`Orphan ${orphanCount}`}
          />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        Source folder is gone, but agent links remain
      </TooltipContent>
    </Tooltip>
  )
}

interface SourceRepositoryFilterMenuProps {
  sourceFilter: SourceFilterViewModel
  /** Disable + mute the trigger while the source-view Orphan toggle owns the list. */
  disabled: boolean
  onSelectShowAllRepos: (event: Event) => void
  onSelectAllRepos: (event: Event) => void
  onToggleSource: (source: SourceKey) => void
  onSourceFilterModeChange: (mode: SourceFilterMode) => void
  onKeepDropdownOpen: (event: Event) => void
}

/** The two modes of the repository filter, as radio rows with what each does to the ticked rows. */
const SOURCE_FILTER_MODE_OPTIONS = [
  { value: 'include', label: 'Include', hint: 'show only ticked' },
  { value: 'exclude', label: 'Exclude', hint: 'hide ticked' },
] as const satisfies readonly {
  value: SourceFilterMode
  label: string
  hint: string
}[]

/**
 * Label of the repository filter in a narrow toolbar. It stays `Repo` for one shown
 * repository, because the pill below the toolbar names it; the name here would only
 * cut the category beside it to three letters.
 * @param sourceFilter - Ticked sources and the mode; an exclusion already reads `1 excluded`.
 * @returns The short label, or undefined where the normal one is short enough.
 * @example getNarrowRepoLabel({ mode: 'include', selectedSources: [repositoryId('vercel-labs/skills')] }) // => 'Repo'
 */
function getNarrowRepoLabel({
  mode,
  selectedSources,
}: Pick<SourceFilterViewModel, 'mode' | 'selectedSources'>):
  'Repo' | undefined {
  // selectedSources is SourceKey[].
  return match(selectedSources)
    .returnType<'Repo' | undefined>()
    .with([], () => 'Repo')
    .with([P._, ...P.array()], (selectedSources) => {
      if (mode === 'exclude' || selectedSources.length > 1) return undefined
      return selectedSources[0] === LOCAL_SOURCE_LABEL ? undefined : 'Repo'
    })
    .exhaustive()
}

/**
 * Hosts the repository filter menu used by the Installed toolbar. The menu
 * never grows past the window: only the source rows scroll, so the mode and
 * the two actions stay in reach however many repositories there are.
 * @param props - Source view model plus menu item handlers from MainContent.
 * @returns Dropdown menu for picking the mode, showing all repos, selecting all, or toggling one source.
 * @example
 * <SourceRepositoryFilterMenu sourceFilter={sourceFilter} onToggleSource={toggleSource} />
 */
const SourceRepositoryFilterMenu = function SourceRepositoryFilterMenu({
  sourceFilter,
  disabled,
  onSelectShowAllRepos,
  onSelectAllRepos,
  onToggleSource,
  onSourceFilterModeChange,
  onKeepDropdownOpen,
}: SourceRepositoryFilterMenuProps): React.ReactElement {
  const narrowLabel = getNarrowRepoLabel(sourceFilter)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled}
          // While disabled (orphan mode), the narrowing is paused — announce
          // the pause rather than claiming a filter that isn't running, and
          // drop the active-filter tint for the same reason the pills hide.
          // disabled is boolean.
          aria-label={match(disabled)
            .with(
              true,
              () =>
                `${sourceFilter.triggerLabel}. Filter by source repository (paused while viewing orphans)`,
            )
            .with(false, () => sourceFilter.triggerAriaLabel)
            .exhaustive()}
          className={cn(
            FILTER_TRIGGER_CLASS,
            'max-w-44',
            sourceFilter.selectedSources.length === 0 && 'shrink-0',
            // `Repo` cannot truncate, so the category beside it gives way.
            narrowLabel !== undefined && '@max-compact/toolbar:shrink-0',
            sourceFilter.selectedSources.length > 0 &&
              !disabled &&
              FILTER_TRIGGER_ACTIVE_CLASS,
          )}
        >
          <GitBranch aria-hidden className={FILTER_TRIGGER_ICON_CLASS} />
          <FilterTriggerLabel
            label={sourceFilter.triggerLabel}
            shortLabel={narrowLabel}
          />
          <ChevronDown aria-hidden className="size-3!" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        collisionPadding={8}
        className="flex max-h-(--radix-dropdown-menu-content-available-height) w-72 flex-col"
      >
        <DropdownMenuLabel>Source repository</DropdownMenuLabel>
        {
          // sourceFilter.dropdownRows is SourceFilterRow[].
          match(sourceFilter.dropdownRows)
            .with([], () => (
              <DropdownMenuItem disabled>
                No source repositories
              </DropdownMenuItem>
            ))
            .with([P._, ...P.array()], () => (
              <>
                <DropdownMenuRadioGroup
                  value={sourceFilter.mode}
                  // Radix types this callback as `(value: string) => void`. The
                  // cast is sound because Radix only echoes the value of an item
                  // below, each drawn from {@link SOURCE_FILTER_MODE_OPTIONS}.
                  onValueChange={(value) =>
                    onSourceFilterModeChange(value as SourceFilterMode)
                  }
                >
                  {SOURCE_FILTER_MODE_OPTIONS.map((option) => (
                    <DropdownMenuRadioItem
                      key={option.value}
                      value={option.value}
                      onSelect={onKeepDropdownOpen}
                      className="gap-2"
                    >
                      {option.label}
                      <span className="ml-auto text-xs text-muted-foreground in-data-highlighted:text-accent-foreground">
                        {option.hint}
                      </span>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator className="shrink-0" />
                <DropdownMenuItem
                  disabled={sourceFilter.selectedSources.length === 0}
                  onSelect={onSelectShowAllRepos}
                >
                  Show all repos
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={sourceFilter.isSelectAllDisabled}
                  onSelect={onSelectAllRepos}
                >
                  Select all repos
                </DropdownMenuItem>
                <DropdownMenuSeparator className="shrink-0" />
                <DropdownMenuGroup className="min-h-0 overflow-y-auto">
                  {/* Each source row consumes the menu handlers here, avoiding a relay-only component. */}
                  {sourceFilter.dropdownRows.map((row) => (
                    <DropdownMenuCheckboxItem
                      key={row.source}
                      checked={row.checked}
                      onCheckedChange={() => onToggleSource(row.source)}
                      onSelect={onKeepDropdownOpen}
                      aria-label={`${row.source}, ${row.count} ${pluralize(row.count, 'skill')}`}
                      title={
                        row.source === LOCAL_SOURCE_LABEL
                          ? 'Skills with no recorded repository'
                          : undefined
                      }
                      className="gap-2"
                    >
                      <span className="min-w-0 flex-1 truncate">
                        {row.source}
                      </span>
                      <span className="ml-auto text-xs text-muted-foreground in-data-highlighted:text-accent-foreground">
                        {row.count}
                      </span>
                    </DropdownMenuCheckboxItem>
                  ))}
                </DropdownMenuGroup>
              </>
            ))
            .exhaustive()
        }
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface SkillTypeFilterMenuProps {
  selectedSkillTypeLabel: string
  skillTypeFilter: SkillTypeFilter
  excludedSkillTypeFilters: ExcludableSkillTypeFilter[]
  availableExcludeTypes: ExcludableSkillTypeFilter[]
  skillTypeTriggerLabel: string
  excludedSkillTypeToggleHandlers: ExcludedSkillTypeToggleHandlers
  onSkillTypeFilterChange: (value: SkillTypeFilter) => void
  onKeepDropdownOpen: (event: Event) => void
  onSelectClearExcludedSkillTypeFilters: (event: Event) => void
}

/**
 * Renders the agent-view skill type include/exclude menu for Installed filters.
 * @param props - Active include/exclude filters and callbacks from MainContent.
 * @returns Dropdown menu that controls positive and negative skill type filters.
 * @example
 * <SkillTypeFilterMenu skillTypeFilter="all" excludedSkillTypeFilters={[]} />
 */
const SkillTypeFilterMenu = function SkillTypeFilterMenu({
  selectedSkillTypeLabel,
  skillTypeFilter,
  excludedSkillTypeFilters,
  availableExcludeTypes,
  skillTypeTriggerLabel,
  excludedSkillTypeToggleHandlers,
  onSkillTypeFilterChange,
  onKeepDropdownOpen,
  onSelectClearExcludedSkillTypeFilters,
}: SkillTypeFilterMenuProps): React.ReactElement {
  const isFiltering =
    skillTypeFilter !== 'all' || excludedSkillTypeFilters.length > 0
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          // excludedSkillTypeFilters is ExcludableSkillTypeFilter[].
          aria-label={match(excludedSkillTypeFilters)
            .with([], () => `Skill type filter: ${selectedSkillTypeLabel}`)
            .with(
              [P._, ...P.array()],
              () =>
                `Skill type filter: ${selectedSkillTypeLabel}, excluding ${excludedSkillTypeFilters.length} types`,
            )
            .exhaustive()}
          className={cn(
            FILTER_TRIGGER_CLASS,
            'max-w-48',
            // isFiltering is boolean.
            match(isFiltering)
              .with(true, () => FILTER_TRIGGER_ACTIVE_CLASS)
              .with(false, () => 'shrink-0')
              .exhaustive(),
          )}
        >
          <FilterTriggerLabel
            label={skillTypeTriggerLabel}
            // isFiltering is boolean.
            shortLabel={match(isFiltering)
              .with(true, () => undefined)
              .with(false, () => 'Type')
              .exhaustive()}
          />
          <ChevronDown aria-hidden className="size-3!" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel>Include</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={skillTypeFilter}
          // Radix types this callback as `(value: string) => void`. The cast is
          // sound because every RadioItem below draws its value from
          // {@link SKILL_TYPE_FILTER_OPTIONS}, typed
          // {@link SkillTypeFilterOption}[] -- Radix only echoes an item's own
          // value, so nothing outside the union can arrive here.
          onValueChange={(value) =>
            onSkillTypeFilterChange(value as SkillTypeFilter)
          }
        >
          {SKILL_TYPE_FILTER_OPTIONS.map((option) => (
            <DropdownMenuRadioItem
              key={option.value}
              value={option.value}
              title={option.hint}
              className="gap-2"
            >
              {
                // option.dotClass is string | undefined.
                match(option.dotClass)
                  .with(undefined, '', () => <span className="h-2 w-2" />)
                  .with(P.string, (dotClass) => (
                    <span className={`h-2 w-2 rounded-full ${dotClass}`} />
                  ))
                  .exhaustive()
              }
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Exclude</DropdownMenuLabel>
        {EXCLUDABLE_SKILL_TYPE_FILTER_OPTIONS.map((option) => {
          const isAvailable = availableExcludeTypes.includes(option.value)
          const unavailableReason = getUnavailableExcludeReason(
            skillTypeFilter,
            option.value,
          )
          return (
            <DropdownMenuCheckboxItem
              key={option.value}
              checked={excludedSkillTypeFilters.includes(option.value)}
              disabled={!isAvailable}
              onCheckedChange={excludedSkillTypeToggleHandlers[option.value]}
              onSelect={onKeepDropdownOpen}
              // unavailableReason is string | null.
              aria-label={match(unavailableReason)
                .with(null, '', () => option.label)
                .with(
                  P.string,
                  (unavailableReason) =>
                    `${option.label}, unavailable: ${unavailableReason}`,
                )
                .exhaustive()}
              className="gap-2"
            >
              {
                // option.dotClass is string | undefined.
                match(option.dotClass)
                  .with(undefined, '', () => null)
                  .with(P.string, (dotClass) => (
                    <span className={`h-2 w-2 rounded-full ${dotClass}`} />
                  ))
                  .exhaustive()
              }
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              {
                // unavailableReason is string | null.
                match(unavailableReason)
                  .with(null, '', () => null)
                  .with(P.string, (unavailableReason) => (
                    <span className="ml-auto shrink-0 text-dense text-muted-foreground">
                      {unavailableReason}
                    </span>
                  ))
                  .exhaustive()
              }
            </DropdownMenuCheckboxItem>
          )
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={excludedSkillTypeFilters.length === 0}
          onSelect={onSelectClearExcludedSkillTypeFilters}
        >
          Clear excludes
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface InstalledFilterPillsProps {
  selectedAgent: Agent | undefined
  sourceFilter: SourceFilterViewModel
  /** True while the source-view Orphan toggle is active. */
  orphanMode: boolean
  onClearAgent: () => void
  onClearOrphanMode: () => void
}

/**
 * Shows active Installed filters below the toolbar after selectors compute state.
 * @param props - Active agent/source filters and clear/toggle callbacks.
 * @returns Filter pills plus hidden-local helper text when repo filters hide locals.
 * @example
 * <InstalledFilterPills selectedAgent={agent} sourceFilter={sourceFilter} />
 */
const InstalledFilterPills = function InstalledFilterPills({
  selectedAgent,
  sourceFilter,
  orphanMode,
  onClearAgent,
  onClearOrphanMode,
}: InstalledFilterPillsProps): React.ReactElement {
  return (
    <>
      {
        // selectedAgent is Agent | undefined.
        match(selectedAgent)
          .with(P.nonNullable, (selectedAgent) => (
            <FilterPill
              label={
                <>
                  for{' '}
                  <strong className="text-primary">{selectedAgent.name}</strong>
                </>
              }
              onClear={onClearAgent}
              testId="agent-filter-pill"
            />
          ))
          .with(undefined, () => null)
          .exhaustive()
      }

      {/* Orphan-mode banner — always rendered while the source-view toggle is
          on so a labeled exit survives the orphan count dropping to zero (the
          toolbar toggle unmounts at 0). Repo pills and the hidden-local hint
          are suppressed for the same mode: their narrowing is paused, so
          showing them would claim a filter that isn't running. */}
      {orphanMode ? (
        <FilterPill
          label="marked as orphaned"
          onClear={onClearOrphanMode}
          testId="orphan-filter-pill"
        />
      ) : (
        <>
          <SourceFilterPills sourceFilter={sourceFilter} />

          {sourceFilter.localHiddenCount > 0 ? (
            <p className="px-4 py-2 border-b border-border text-xs text-muted-foreground shrink-0">
              {sourceFilter.localHiddenCount}{' '}
              {pluralize(sourceFilter.localHiddenCount, 'local skill')} hidden
            </p>
          ) : null}
        </>
      )}
    </>
  )
}

/**
 * Names the active repository filter above the list, for
 * {@link InstalledFilterPills}. An exclusion is one strip however many sources
 * it holds, with the number of skills it hides; an inclusion keeps one pill per
 * source until there are too many to list.
 * @param sourceFilter - View model with the ticks, the mode and the hidden count.
 * @returns Pills for the ticked sources, or nothing without ticks.
 * @example
 * <SourceFilterPills sourceFilter={sourceFilter} />
 */
const SourceFilterPills = function SourceFilterPills({
  sourceFilter,
}: {
  sourceFilter: SourceFilterViewModel
}): React.ReactElement | null {
  const dispatch = useAppDispatch()
  const { selectedSources, mode, excludedCount } = sourceFilter
  // selectedSources is SourceKey[].
  return match(selectedSources)
    .with([], () => null)
    .with([P._, ...P.array()], () => {
      // mode is SourceFilterMode.
      return match(mode)
        .with('exclude', () => {
          const count = `${excludedCount} hidden`
          return (
            <FilterPill
              label={
                <>
                  except{' '}
                  <strong className="text-primary">
                    {formatSourceNames(selectedSources)}
                  </strong>
                </>
              }
              count={count}
              title={`Showing skills except ${formatAllSourceNames(selectedSources)} · ${count}`}
              onClear={() => dispatch(clearSelectedSources())}
              testId="source-exclusion-strip"
            />
          )
        })
        .with('include', () => {
          if (selectedSources.length > SOURCE_FILTER_MAX_VISIBLE_REPOS) {
            return (
              <FilterPill
                label={
                  <>
                    from{' '}
                    <strong className="text-primary">
                      {formatSourceNames(selectedSources)}
                    </strong>
                  </>
                }
                onClear={() => dispatch(clearSelectedSources())}
                testId="source-filter-pill"
              />
            )
          }

          return (
            <>
              {selectedSources.map((source) => (
                <FilterPill
                  key={source}
                  label={
                    <>
                      from <strong className="text-primary">{source}</strong>
                    </>
                  }
                  onClear={() => dispatch(toggleSource(source))}
                  testId="source-filter-pill"
                />
              ))}
            </>
          )
        })
        .exhaustive()
    })
    .exhaustive()
}

interface BulkConfirmDialogProps {
  bulkConfirm: BulkConfirmState | null
  bulkDeleteTargetSummary: PartitionedGlobalDeleteTargets | null
  isPrimaryDisabled: boolean
  onCancel: () => void
  onConfirm: () => void
}

const MASTER_SELECTION_CHECKBOX_SELECTOR =
  '[data-master-selection-checkbox="true"]'

/**
 * Returns focus to a sensible place when the Redux-driven bulk confirm dialog
 * closes — it has no `DialogTrigger`, so Radix's default trigger-focus is a
 * no-op and every close (Cancel AND Confirm) would strand focus on `<body>`.
 * Prefers the list-header master checkbox; when the just-confirmed bulk op has
 * already disabled it (a disabled control swallows `focus()` as a no-op) or it
 * isn't rendered, falls back to the `#main-content` landmark. Same pattern as
 * {@link SymlinkCleanupDialog}'s `handleCloseAutoFocus`.
 * @param event - Radix close-auto-focus event; always preventDefault'd to stop
 *   the (missing) trigger focus.
 * @returns void
 */
function handleBulkConfirmCloseAutoFocus(event: Event): void {
  event.preventDefault()
  const master = document.querySelector<HTMLButtonElement>(
    MASTER_SELECTION_CHECKBOX_SELECTOR,
  )
  const target =
    master !== null && !master.disabled
      ? master
      : document.querySelector<HTMLElement>('#main-content')
  target?.focus()
}

/** The words of {@link BulkConfirmDialog} that depend on what will happen. */
interface BulkConfirmCopy {
  title: string
  /** Skills the action really touches; empty when the title names the only one. */
  listedNames: SkillName[]
  listLabel: string
  confirmLabel: 'Delete' | 'Unlink'
}

/**
 * Words the question of {@link BulkConfirmDialog}: by name for one skill, by
 * count and with a list for more. The list leaves out the skills the action
 * skips (protected, or changed since the last scan); the description counts them.
 * @param bulkConfirm - The confirm on screen, or null before the first one.
 * @returns Title, list and button label.
 * @example getBulkConfirmCopy(confirmState).title // => 'Delete release-notes?'
 */
function getBulkConfirmCopy(
  bulkConfirm: BulkConfirmState | null,
): BulkConfirmCopy {
  const skillNames = bulkConfirm?.skillNames ?? []
  const subject =
    skillNames.length === 1 ? skillNames[0] : `${skillNames.length} skills`
  const listNames = (targets: { skillName: SkillName }[]): SkillName[] =>
    skillNames.length === 1 ? [] : targets.map((target) => target.skillName)

  // bulkConfirm?.kind is 'delete' | 'unlink' | undefined.
  return match(bulkConfirm)
    .returnType<BulkConfirmCopy>()
    .with({ kind: 'delete' }, (bulkConfirm) => ({
      title: `Delete ${subject}?`,
      listedNames: listNames([
        ...bulkConfirm.deleteTargets,
        ...bulkConfirm.orphanRecords,
      ]),
      listLabel: 'Skills to delete',
      confirmLabel: 'Delete',
    }))
    .with(null, { kind: 'unlink' }, (bulkConfirm) => ({
      title: `Unlink ${subject} from ${bulkConfirm?.agentName ?? 'agent'}?`,
      listedNames: listNames(bulkConfirm?.unlinkTargets ?? []),
      listLabel: 'Skills to unlink',
      confirmLabel: 'Unlink',
    }))
    .exhaustive()
}

/**
 * Presents reviewed bulk delete/unlink confirmation after MainContent stages it.
 * @param props - Confirm snapshot, derived delete summary, and dialog callbacks.
 * @returns Radix dialog matching the active bulk operation kind.
 * @example
 * <BulkConfirmDialog bulkConfirm={confirm} bulkDeleteTargetSummary={summary} />
 */
const BulkConfirmDialog = function BulkConfirmDialog({
  bulkConfirm,
  bulkDeleteTargetSummary,
  isPrimaryDisabled,
  onCancel,
  onConfirm,
}: BulkConfirmDialogProps): React.ReactElement {
  const shown = useLastValue(bulkConfirm)
  const shownSummary = useLastValue(bulkDeleteTargetSummary)
  const skillCount = shown?.skillNames.length ?? 0
  const copy = getBulkConfirmCopy(shown)

  return (
    <Dialog open={bulkConfirm !== null} onOpenChange={onCancel}>
      {/* No <DialogTrigger> exists — the dialog is Redux-driven — so Radix's
          default close-auto-focus (triggerRef.current?.focus()) is always a
          no-op and focus falls to <body>. Give it an explicit target: the
          master checkbox when it can still take focus, else the labelled
          main landmark. */}
      <DialogContent
        className="max-w-md"
        onCloseAutoFocus={handleBulkConfirmCloseAutoFocus}
      >
        <DialogHeader>
          <div className="flex items-start gap-2">
            <AlertTriangle
              className={`mt-0.5 h-5 w-5 shrink-0 ${bulkConfirmIconColorClass(shown)}`}
            />

            <DialogTitle className="min-w-0 pr-6 leading-6 [overflow-wrap:anywhere]">
              {copy.title}
            </DialogTitle>
          </div>
          <DialogDescription>
            {shown?.kind === 'delete'
              ? renderBulkDeleteDescription({
                  totalCount: skillCount,
                  trashCount: shownSummary?.deleteTargets.length ?? skillCount,
                  orphanCleanupCount: shownSummary?.orphanRecords.length ?? 0,
                  staleDeleteCount: shownSummary?.staleDeleteErrors.length ?? 0,
                  orphanRescanCount: shownSummary?.orphanErrors.length ?? 0,
                  protectedCount: getProtectedSkippedCount(shownSummary),
                  sourceSummary: shown.sourceSummary,
                })
              : `This removes only the ${pluralize(skillCount, 'symlink')} in ${shown?.agentName ?? 'this agent'}. The skill files stay where they are.`}
          </DialogDescription>
        </DialogHeader>
        {
          // copy.listedNames is SkillName[].
          match(copy.listedNames)
            .with([P._, ...P.array()], () => (
              <SkillNameList names={copy.listedNames} label={copy.listLabel} />
            ))
            .with([], () => null)
            .exhaustive()
        }
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            // shown?.kind is 'delete' | 'unlink' | undefined.
            variant={match(shown?.kind)
              .returnType<
                | 'default'
                | 'link'
                | 'destructive'
                | 'outline'
                | 'secondary'
                | 'ghost'
                | null
                | undefined
              >()
              .with('delete', () => 'destructive')
              .with(undefined, 'unlink', () => 'default')
              .exhaustive()}
            disabled={isPrimaryDisabled}
            onClick={onConfirm}
          >
            {copy.confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
