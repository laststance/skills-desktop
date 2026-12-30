import type { PayloadAction } from '@reduxjs/toolkit'
import { createSlice, createAsyncThunk, isAnyOf } from '@reduxjs/toolkit'
import { match, P } from 'ts-pattern'

import type { RootState } from '@/renderer/src/redux/store'
import type {
  BackgroundCatalogItem,
  BackgroundImageDescriptor,
} from '@/shared/backgrounds'
import { LOCAL_SOURCE_LABEL } from '@/shared/constants'
import type {
  BookmarkCategoryId,
  AbsolutePath,
  Agent,
  AgentId,
  AgentName,
  BookmarkedSkill,
  BulkDeleteItemResult,
  ClearOrphanSymlinksOptions,
  IsoTimestamp,
  RemovedEntry,
  RepositoryId,
  RestoreDeletedSkillsResult,
  SearchQuery,
  Skill,
  SkillCount,
  SkillName,
  SourceStats,
  SyncExecuteOptions,
  SyncExecuteResult,
  SyncPreviewOptions,
  SyncPreviewResult,
  ToastId,
  TombstoneId,
} from '@/shared/types'
import { toSearchQuery } from '@/shared/types'

import { ALL_CATEGORIES } from '../bookmarkCategories'

import { deleteBookmarkCategory, removeBookmark } from './bookmarkSlice'
import type {
  DeleteSelectedSkillTarget,
  UnlinkSelectedSkillTarget,
} from './skillsSlice'
import {
  clearSelectedBrokenSymlinkSlots,
  clearSelectedOrphanSymlinks,
  deleteSelectedSkills,
  fetchSkills,
  unlinkSelectedFromAgent,
} from './skillsSlice'

/**
 * How a bookmark relates to the local skill with the same name.
 * - `installed`: the local skill came from the bookmarked repository.
 * - `different-source`: the local skill was recorded under another repository.
 * - `unknown-source`: the local skill or the bookmark has no recorded repository.
 * - `not-installed`: no local skill has this name.
 * @example 'installed'
 */
export type BookmarkInstallStatus =
  'installed' | 'different-source' | 'unknown-source' | 'not-installed'

/** Bookmark with install status, used for the sidebar row and detail modal */
export type BookmarkForDetail = BookmarkedSkill & {
  installStatus: BookmarkInstallStatus
}

/** The picker ID distinguishes simultaneous Installed and detail controls for the same bookmark. */
interface BookmarkCategoryEditorTarget {
  pickerId: string
  categoryId: BookmarkCategoryId | null
}

/** Sidebar group whose folders are being reviewed for bulk deletion. */
export type AgentFolderGroup = 'hidden' | 'unused'

/** Sort direction for the skill-name sort (A→Z vs Z→A). */
export type SortOrder = 'asc' | 'desc'
/**
 * Positive skill-type include mode for the list filter.
 * Applies in agent view for every value; in source view only `'orphan'` is
 * meaningful — it activates the Orphan toggle's population swap (see
 * {@link isSourceOrphanMode}). `'unique'` = available to exactly one agent
 * (exactly one `status: 'valid'` slot across all agents); orthogonal to
 * `'local'`, which only asks whether the slot is a real folder vs a symlink.
 * See `matchesSkillTypeFilter`.
 */
export type SkillTypeFilter =
  'all' | 'symlinked' | 'local' | 'gstack' | 'orphan' | 'unique'
/** SkillTypeFilter minus `'all'` — the type modes that can be subtracted as excludes. */
export type ExcludableSkillTypeFilter = Exclude<SkillTypeFilter, 'all'>
/**
 * One row of the repository filter: a repository, or `Local` for the skills
 * with no recorded repository. This `Local` is not the skill type menu's
 * `Local`, which means a real folder inside the agent directory.
 * @example LOCAL_SOURCE_LABEL // => 'Local'
 */
export type SourceKey = RepositoryId | typeof LOCAL_SOURCE_LABEL
/** Whether the ticked repository filter rows are the only ones shown, or the ones hidden. */
export type SourceFilterMode = 'include' | 'exclude'
/**
 * Shape used by the sonner-rendered UndoToast for bulk delete/unlink.
 * - `id`: sonner toast id (string | number); stored so we can imperatively dismiss
 *   from the slice when another competing surface claims the notification real estate.
 * - `kind`: drives the button label ("Undo delete" vs "Undo unlink") and whether
 *   `undoLastBulkDelete` is even wired up (unlink is not tombstoned).
 * - `skillNames` / `tombstoneIds`: the batch identity — tombstoneIds is empty for
 *   unlinks, populated for deletes. Parallel arrays are intentional (index-aligned).
 * - `expiresAt`: absolute ISO timestamp; the UndoToast renders a countdown from this.
 * - `summary`: pre-formatted display string ("Deleted 3 skills. 7 symlinks removed.").
 */
interface UndoToastState {
  id: ToastId
  kind: 'delete' | 'unlink'
  skillNames: SkillName[]
  tombstoneIds: TombstoneId[]
  expiresAt: IsoTimestamp
  summary: string
}

/**
 * One block of rows in `DeletedItemsDialog`: an agent folder, a deleted skill
 * with its links, or everything when the operation has a single block.
 */
export interface DeletedItemsGroup {
  /** Header text. Empty when the dialog title already says it. */
  label: string
  /** Original path of the deleted folder, shown in the header. */
  folderPath?: AbsolutePath
  /** Where the entries are now, or that they cannot come back. */
  note?: string
  entries: RemovedEntry[]
  /** Set when Undo can bring this group back. */
  tombstoneId?: TombstoneId
}

/**
 * Everything `DeletedItemsDialog` shows about one finished delete. Built once
 * per operation by `buildDeletedItems.ts` and carried by that operation's own
 * toast, so an old toast never opens the list of a newer delete.
 */
export interface DeletedItems {
  title: string
  /** What was removed and where it went. A skill delete adds its undo state. */
  summary: string
  groups: DeletedItemsGroup[]
  /** Protected entries the delete left in place. */
  kept: AbsolutePath[]
  /** `label` is the path, or the skill name when no path is known. */
  notDeleted: Array<{ label: string; message: string }>
  /** Null for operations without Undo. */
  undo: { toastId: ToastId; expiresAt: IsoTimestamp } | null
  /** Answer of the restore, once Undo ran. */
  restored: RestoreDeletedSkillsResult['items'] | null
}

/**
 * Snapshot of the active repository filter, captured the instant a bulk
 * delete/unlink is confirmed. Carried inside `BulkConfirmState` so the dialog
 * copy can state the scope the user is acting within even if the live `ui`
 * filter changes before they click confirm.
 * - `sources`: the ticked sources that back at least one row of the current
 *   view. The batch is drawn from them (include) or leaves them alone (exclude).
 * - `localHiddenCount`: skills with no recorded repository that an include
 *   filter hides, surfaced as the "N local skills hidden" caveat.
 * - `hasUnreadableSource`: set when a skill in the list has a lock record that
 *   cannot be read. It counts as `Local`, whatever repository it came from.
 */
export type SourceFilterSummary = (
  | { mode: 'include'; sources: SourceKey[]; localHiddenCount: SkillCount }
  | { mode: 'exclude'; sources: SourceKey[] }
) & { hasUnreadableSource?: true }

/**
 * Pending bulk confirmation payload. Populated by the InstalledListHeader's
 * primary-action handler when the user clicks Delete/Unlink, or by a card's
 * own Delete button; the `BulkConfirmDialog` in MainContent reads this to
 * render the Radix AlertDialog equivalent of the old `window.confirm` call
 * (which is discouraged in Electron renderers and blocks the event loop).
 * - `kind`: drives copy and which thunk to dispatch on confirm.
 * - `origin`: where the op started. Only `'selection'` (the header's primary
 *   action) hands the selection off after the op settles; a card's own
 *   Delete (`'row'`) leaves the other ticks alone.
 * - `skillNames`: the exact argument to pass to the thunk on confirm.
 * - `agentId` / `agentName`: carried through so the unlink thunk knows which
 *   agent to target, and the dialog copy can mention the agent by name.
 * - `sourceSummary`: repository-filter scope snapshot, or null when no repo
 *   filter is active and no local skills are hidden.
 */
interface BulkConfirmBase {
  origin: 'selection' | 'row'
  skillNames: SkillName[]
  sourceSummary: SourceFilterSummary | null
}

/**
 * Discriminated bulk-confirm payload: the delete variant carries reviewed
 * source/orphan targets, the unlink variant carries the target agent + links.
 */
export type BulkConfirmState =
  | (BulkConfirmBase & {
      kind: 'delete'
      agentId: null
      agentName: null
      /** Reviewed source/local delete targets captured when the dialog opened. */
      deleteTargets: DeleteSelectedSkillTarget[]
      /** Reviewed orphan cleanup records captured when the dialog opened. */
      orphanRecords: ClearOrphanSymlinksOptions['items']
      /** Stale source/local preflight errors captured when the dialog opened. */
      staleDeleteErrors: BulkDeleteItemResult[]
      /** Stale orphan preflight errors captured when the dialog opened. */
      orphanErrors: BulkDeleteItemResult[]
      /** Protected skills that will not be deleted. */
      protectedErrors: BulkDeleteItemResult[]
      /** Where those protected skills are, for the kept section of the result. */
      protectedPaths: AbsolutePath[]
    })
  | (BulkConfirmBase & {
      kind: 'unlink'
      agentId: AgentId
      agentName: AgentName | null
      /** Reviewed symlink unlink targets captured when the dialog opened. */
      unlinkTargets: UnlinkSelectedSkillTarget[]
    })

/** Redux state for global UI surface coordination: filters, search, sync, and bulk/cleanup dialogs. */
interface UiState {
  searchQuery: SearchQuery
  /**
   * Ticked rows of the repository filter. Empty = show every skill, in both
   * modes. Built up by ticking rows in the toolbar dropdown or clicking a
   * SourceLink. Orthogonal to the agent filter — both can be active at once.
   */
  selectedSources: SourceKey[]
  /** `include` shows only the ticked sources; `exclude` hides them. */
  sourceFilterMode: SourceFilterMode
  sourceStats: SourceStats | null
  isRefreshing: boolean
  /** Currently selected agent filter (null = global/all-agents view). */
  selectedAgentId: AgentId | null
  /** Sort direction for skill name (A→Z / Z→A) */
  sortOrder: SortOrder
  /** Filter by skill type (all / symlinked / local / G-Stack / orphan / unique);
   *  'orphan' also drives the source-view Orphan mode via {@link isSourceOrphanMode} */
  skillTypeFilter: SkillTypeFilter
  /**
   * Skill types subtracted from the selected agent list. Kept transient like
   * the rest of `ui`; reducer guards below prevent impossible include/exclude
   * combinations from becoming user-visible labels.
   */
  excludedSkillTypeFilters: ExcludableSkillTypeFilter[]
  /** Whether sync operation is in progress */
  isSyncing: boolean
  /** Sync preview result (null when not previewing) */
  syncPreview: SyncPreviewResult | null
  /** Request that owns the visible cleanup preview; late responses are ignored. */
  syncPreviewRequestId: string | null
  /** Sync execution result for showing per-item diff (null when not displaying) */
  syncResult: SyncExecuteResult | null
  error: string | null
  /** Bookmark selected for detail modal (null when modal closed) */
  selectedBookmarkForDetail: SkillName | null
  bookmarkCategoryEditor:
    (BookmarkCategoryEditorTarget & { confirmingDelete: boolean }) | null
  installedCategoryFilter: string
  sidebarCategoryFilter: string
  /**
   * Active undo toast after a bulk delete/unlink. Null when no toast is live.
   * Cleared atomically when any competing surface starts: a new bulk op, a sync
   * preview, or an agent change (see extraReducers + reducers).
   */
  undoToast: UndoToastState | null
  /**
   * List shown by `DeletedItemsDialog`. Null when it is closed. Unlike
   * `undoToast` it survives an agent switch: the user is still reading it.
   */
  deletedItems: DeletedItems | null
  /**
   * Pending bulk confirm dialog payload. Null when no dialog is open.
   * Cleared on agent change (same rationale as `undoToast`).
   */
  bulkConfirm: BulkConfirmState | null
  /**
   * Agent currently targeted by the per-agent Cleanup dialog (right-click
   * menu in `AgentItem` → "Cleanup missing skills..."). Null when no
   * cleanup dialog is open. Distinct from `selectedAgentId` because the
   * user might cleanup an agent that is NOT the currently filtered list
   * (e.g. they're viewing all skills globally, then cleanup just `cursor`).
   * The dialog reads `syncPreview` (which now echoes `forAgent`) to render
   * agent-scoped counts and conflicts.
   */
  cleanupAgentTarget: AgentId | null
  /**
   * Whether the Dashboard Symlink Health cleanup dialog is open. The dialog
   * keeps scan plan and row selection locally; Redux owns only foreground
   * surface coordination with sync and bulk operations.
   */
  symlinkCleanupDialogOpen: boolean
  lockPruneDialogOpen: boolean
  /** Reviewed folder identities and owning group; null closes the bulk deletion dialog. */
  agentFoldersDeleteReview: {
    group: AgentFolderGroup
    agents: Agent[]
    skippedCount: number
  } | null
  /** Transient gallery surfaces; image drafts and accepted work keep their existing owners. */
  backgroundGallery: {
    open: boolean
    view: 'gallery' | 'crop'
    removing: { item: BackgroundCatalogItem; busy: boolean } | null
  }
  /** Main-window image URL whose native load failed; the inspector credit yields its corner to Retry. */
  failedBackgroundUrl: BackgroundImageDescriptor['url'] | null
}

const initialState: UiState = {
  searchQuery: toSearchQuery(''),
  selectedSources: [],
  sourceFilterMode: 'include',
  sourceStats: null,
  isRefreshing: false,
  selectedAgentId: null,
  sortOrder: 'asc',
  skillTypeFilter: 'all',
  excludedSkillTypeFilters: [],
  isSyncing: false,
  syncPreview: null,
  syncPreviewRequestId: null,
  syncResult: null,
  error: null,
  selectedBookmarkForDetail: null,
  bookmarkCategoryEditor: null,
  installedCategoryFilter: ALL_CATEGORIES,
  sidebarCategoryFilter: ALL_CATEGORIES,
  undoToast: null,
  deletedItems: null,
  bulkConfirm: null,
  cleanupAgentTarget: null,
  symlinkCleanupDialogOpen: false,
  lockPruneDialogOpen: false,
  agentFoldersDeleteReview: null,
  backgroundGallery: { open: false, view: 'gallery', removing: null },
  failedBackgroundUrl: null,
}

/**
 * Fetch source directory statistics
 */
export const fetchSourceStats = createAsyncThunk(
  'ui/fetchSourceStats',
  async () => {
    return window.electron.source.getStats()
  },
)

/**
 * Load the target agent's missing-link plan when {@link CleanupAgentDialog} opens.
 * @example dispatch(fetchSyncPreview({ agentId: 'cursor' }))
 */
export const fetchSyncPreview = createAsyncThunk(
  'ui/fetchSyncPreview',
  async (options: SyncPreviewOptions) => {
    return window.electron.sync.preview(options)
  },
)

/**
 * Execute the agent-scoped recovery confirmed by {@link CleanupAgentDialog}.
 * @example
 * await dispatch(executeSyncAction({ agentId: 'cursor' }))
 */
export const executeSyncAction = createAsyncThunk(
  'ui/executeSyncAction',
  async (options: SyncExecuteOptions) => {
    return window.electron.sync.execute(options)
  },
)

/**
 * Return exclude types that can actually change the current include population.
 * The UI uses this to disable impossible rows; reducers use it as the source of
 * truth so accidental dispatches cannot create contradictory labels.
 * @param skillTypeFilter - The active positive include mode.
 * @returns Exclude filters that can subtract at least one possible row.
 * @example
 * getAvailableExcludeTypes('local') // => ['gstack', 'unique']
 */
export function getAvailableExcludeTypes(
  skillTypeFilter: SkillTypeFilter,
): ExcludableSkillTypeFilter[] {
  // SkillTypeFilter has six include modes; new modes must declare valid exclusions here.
  // 'unique' (available to exactly one agent) is orthogonal to symlink-shape and
  // management-status, so it co-occurs with — and can subtract from — every mode
  // EXCEPT 'orphan': orphan skills carry zero 'valid' slots (skillScanner builds
  // them broken/missing), so orphan ∩ unique = ∅. The relation is symmetric, so
  // 'unique' likewise omits 'orphan' from its own exclude list.
  return match(skillTypeFilter)
    .returnType<ExcludableSkillTypeFilter[]>()
    .with('all', () => ['symlinked', 'local', 'gstack', 'orphan', 'unique'])
    .with('symlinked', () => ['gstack', 'orphan', 'unique'])
    .with('local', () => ['gstack', 'unique'])
    .with('gstack', () => ['symlinked', 'local', 'orphan', 'unique'])
    .with('orphan', () => ['gstack'])
    .with('unique', () => ['symlinked', 'local', 'gstack'])
    .exhaustive()
}

/**
 * Whether the source-view Orphan mode is active: no agent selected and the
 * persisted skill-type filter set to `'orphan'`.
 * The population swap ({@link selectFilteredSkills}), the repo-narrowing
 * suppression, the empty-state arm ({@link getEmptyListMessage}), and every
 * piece of source-view orphan chrome ({@link MainContent}) must agree on one
 * definition — call this predicate instead of re-spelling the condition so
 * the four behaviors cannot drift apart.
 * @param selectedAgentId - The selected agent, or `null` for source view.
 * @param skillTypeFilter - The persisted skill-type include filter.
 * @returns True while source view shows orphan rows instead of source rows.
 * @example
 * isSourceOrphanMode(null, 'orphan') // => true
 * isSourceOrphanMode('cursor', 'orphan') // => false (agent view)
 */
export function isSourceOrphanMode(
  selectedAgentId: AgentId | null,
  skillTypeFilter: SkillTypeFilter,
): boolean {
  return selectedAgentId === null && skillTypeFilter === 'orphan'
}

/**
 * Name the repository filter row a skill belongs to. The refresh prune below
 * and every filter selector call it, so ticks and rows cannot disagree.
 * @param skill - Installed skill from the scanner.
 * @returns The recorded repository, or `Local` when none is recorded.
 * @example
 * getSourceKey({ source: repositoryId('vercel-labs/skills') }) // => 'vercel-labs/skills'
 * getSourceKey({}) // => 'Local'
 */
export function getSourceKey(skill: Pick<Skill, 'source'>): SourceKey {
  return skill.source ?? LOCAL_SOURCE_LABEL
}

const uiSlice = createSlice({
  name: 'ui',
  initialState,
  reducers: {
    setSearchQuery: (state, action: PayloadAction<SearchQuery>) => {
      state.searchQuery = action.payload
    },
    /**
     * Tick or untick one row of the repository filter; the mode stays.
     * Dispatched per checkbox in the toolbar dropdown and by the pill of one
     * included source.
     */
    toggleSource: (state, action: PayloadAction<SourceKey>) => {
      const currentIndex = state.selectedSources.indexOf(action.payload)
      // Already ticked → untick.
      if (currentIndex >= 0) {
        state.selectedSources.splice(currentIndex, 1)
        return
      }
      state.selectedSources.push(action.payload)
    },
    /**
     * Replace every tick in one shot; the mode stays. Wired to the dropdown's
     * "Select all repos" action, which passes every listed repository.
     */
    setSelectedSources: (state, action: PayloadAction<SourceKey[]>) => {
      state.selectedSources = action.payload
    },
    /**
     * Turn the repository filter off: no ticks, and back to include so the next
     * tick means "show only this". Wired to "Show all repos", "Clear", the
     * empty list's "Show it" and the sidebar source card. Keeps the search query.
     */
    clearSelectedSources: (state) => {
      state.selectedSources = []
      state.sourceFilterMode = 'include'
    },
    /** Switch between showing and hiding the ticked sources; the ticks stay. */
    setSourceFilterMode: (state, action: PayloadAction<SourceFilterMode>) => {
      state.sourceFilterMode = action.payload
    },
    /** Show one repository and nothing else, whatever the filter was. Dispatched by a click on a repository name. */
    showOnlySource: (state, action: PayloadAction<RepositoryId>) => {
      state.selectedSources = [action.payload]
      state.sourceFilterMode = 'include'
    },
    /**
     * Take one repository out of the results. Dispatched by an Option-click on
     * a repository name.
     * - Exclude: it joins the excluded sources.
     * - Include with other ticks: it is unticked, which already hides it.
     * - Include with no other tick: unticking would show everything, so the
     *   filter becomes "exclude this one".
     */
    excludeSource: (state, action: PayloadAction<RepositoryId>) => {
      const otherSources = state.selectedSources.filter(
        (source) => source !== action.payload,
      )
      // state.sourceFilterMode is SourceFilterMode, otherSources is SourceKey[].
      return match([state.sourceFilterMode, otherSources])
        .with(['include', [P._, ...P.array()]], () => {
          state.selectedSources = otherSources
          return
        })
        .with(['exclude', P._], ['include', []], () => {
          state.sourceFilterMode = 'exclude'
          state.selectedSources = [...otherSources, action.payload]
        })
        .exhaustive()
    },
    selectAgent: (state, action: PayloadAction<AgentId | null>) => {
      state.selectedAgentId = action.payload
      // skillTypeFilter and excludedSkillTypeFilters deliberately persist:
      // cross-agent audits (orphans, "which agents have local skills") would
      // re-select the filter every switch otherwise — the same persistence
      // selectedSources and searchQuery already have.
      // Agent change swaps the entire list out; an undo referencing names the
      // user can no longer see would be misleading. Dismiss the toast.
      state.undoToast = null
      // The pending confirm may target a different agent; abandon it.
      state.bulkConfirm = null
      // Agent switches replace the symlink graph under review; close the dialog.
      state.symlinkCleanupDialogOpen = false
    },
    toggleSortOrder: (state) => {
      // state.sortOrder is SortOrder.
      state.sortOrder = match(state.sortOrder)
        .returnType<SortOrder>()
        .with('asc', () => 'desc')
        .with('desc', () => 'asc')
        .exhaustive()
    },
    setSkillTypeFilter: (state, action: PayloadAction<SkillTypeFilter>) => {
      state.skillTypeFilter = action.payload
      const available = new Set(getAvailableExcludeTypes(action.payload))
      state.excludedSkillTypeFilters = state.excludedSkillTypeFilters.filter(
        (value) => available.has(value),
      )
    },
    toggleExcludedSkillTypeFilter: (
      state,
      action: PayloadAction<ExcludableSkillTypeFilter>,
    ) => {
      const available = getAvailableExcludeTypes(state.skillTypeFilter)
      if (!available.includes(action.payload)) return

      const currentIndex = state.excludedSkillTypeFilters.indexOf(
        action.payload,
      )
      if (currentIndex >= 0) {
        state.excludedSkillTypeFilters.splice(currentIndex, 1)
        return
      }
      state.excludedSkillTypeFilters.push(action.payload)
    },
    clearExcludedSkillTypeFilters: (state) => {
      state.excludedSkillTypeFilters = []
    },
    clearSyncResult: (state) => {
      state.syncResult = null
    },
    setSelectedBookmarkForDetail: (state, action: PayloadAction<SkillName>) => {
      state.selectedBookmarkForDetail = action.payload
    },
    /** Open the category form from its originating picker and discard any prior confirmation. */
    openBookmarkCategoryEditor: (
      state,
      { payload }: PayloadAction<BookmarkCategoryEditorTarget>,
    ) => {
      state.bookmarkCategoryEditor = { ...payload, confirmingDelete: false }
    },
    /** Only an existing category can enter the deletion step. Cancel returns to its draft. */
    setBookmarkCategoryDeleteConfirmation: (
      state,
      { payload }: PayloadAction<boolean>,
    ) => {
      const editor = state.bookmarkCategoryEditor
      // editor is WritableNonArrayDraft | null.
      match(editor)
        .with({ categoryId: P.nonNullable }, (editor) => {
          editor.confirmingDelete = payload
        })
        .with(null, { categoryId: null }, () => undefined)
        .exhaustive()
    },
    /** A disappearing card must not dismiss a newer editor owned by a different picker. */
    closeBookmarkCategoryEditor: (
      state,
      { payload }: PayloadAction<string>,
    ) => {
      if (state.bookmarkCategoryEditor?.pickerId === payload)
        state.bookmarkCategoryEditor = null
    },
    setBookmarkCategoryFilter: (
      state,
      {
        payload,
      }: PayloadAction<{ surface: 'installed' | 'sidebar'; id: string }>,
    ) => {
      // payload.surface is 'installed' | 'sidebar'.
      match(payload.surface)
        .with('installed', () => {
          state.installedCategoryFilter = payload.id
        })
        .with('sidebar', () => {
          state.sidebarCategoryFilter = payload.id
        })
        .exhaustive()
    },
    clearSelectedBookmarkForDetail: (state) => {
      state.selectedBookmarkForDetail = null
    },
    /**
     * Open or replace the deleted items list. Fired by the `View` button of a
     * deletion toast, and again with the answer when Undo ran in the dialog.
     * @example dispatch(showDeletedItems(deletedItems))
     */
    showDeletedItems: (state, action: PayloadAction<DeletedItems>) => {
      state.deletedItems = action.payload
    },
    /**
     * Close the deleted items list from Done, Escape or the backdrop.
     * @example dispatch(closeDeletedItems())
     */
    closeDeletedItems: (state) => {
      state.deletedItems = null
    },
    /**
     * Show the undo toast for the most recently completed bulk operation.
     * Fired by MainContent after deleteSelectedSkills/unlinkSelectedFromAgent
     * resolves, once the sonner `toast.custom(...)` id is known.
     */
    setUndoToast: (state, action: PayloadAction<UndoToastState>) => {
      state.undoToast = action.payload
    },
    /**
     * Clear only the toast that fired its own dismiss callback so stale sonner timers cannot erase a newer undo state.
     * @param state - UI slice draft that stores the currently visible undo toast.
     * @param action - Toast id captured when MainContent created the dismiss handler.
     * @returns void
     * @example dispatch(clearUndoToastIfCurrent('bulk-delete-1'))
     */
    clearUndoToastIfCurrent: (state, action: PayloadAction<ToastId>) => {
      if (state.undoToast?.id !== action.payload) return
      state.undoToast = null
    },
    /**
     * Open the bulk confirm dialog with the pending-action payload. The actual
     * thunk dispatch (deleteSelectedSkills / unlinkSelectedFromAgent) happens
     * in MainContent's onConfirm handler after the user approves the prompt.
     */
    setBulkConfirm: (state, action: PayloadAction<BulkConfirmState>) => {
      state.bulkConfirm = action.payload
    },
    /**
     * Close the bulk confirm dialog (user cancelled or confirmed; MainContent
     * clears the state immediately so the dialog unmounts before the async
     * thunk begins — avoids a visible flicker).
     */
    clearBulkConfirm: (state) => {
      state.bulkConfirm = null
    },
    /**
     * Captures reviewed folders when useDeleteAgentFolders opens its confirmation.
     * @param state - Mutable UI draft.
     * @param action - Reviewed folder identities and skipped count.
     * @returns Nothing; stores the review snapshot.
     * @example dispatch(setAgentFoldersDeleteReview({ group: 'hidden', agents: [], skippedCount: 1 }))
     */
    setAgentFoldersDeleteReview: (
      state,
      action: PayloadAction<NonNullable<UiState['agentFoldersDeleteReview']>>,
    ) => {
      state.agentFoldersDeleteReview = action.payload
    },
    /**
     * Clears reviewed folders when useDeleteAgentFolders cancels or completes deletion.
     * @param state - Mutable UI draft.
     * @returns Nothing; closes the confirmation and releases its targets.
     * @example dispatch(clearAgentFoldersDeleteReview())
     */
    clearAgentFoldersDeleteReview: (state) => {
      state.agentFoldersDeleteReview = null
    },
    /** Opens the gallery when {@link useBackgroundGallery} starts a new editor visit.
     * @returns Nothing; restores the gallery surface without retaining a removal dialog.
     * @example dispatch(openBackgroundGallery())
     */
    openBackgroundGallery: (state) => {
      state.backgroundGallery = { open: true, view: 'gallery', removing: null }
    },
    /** Switches the gallery surface after {@link useBackgroundGallery} prepares or cancels a crop.
     * @returns Nothing; drafts remain owned by the editor hook.
     * @example dispatch(setBackgroundGalleryView('crop'))
     */
    setBackgroundGalleryView: (
      state,
      action: PayloadAction<UiState['backgroundGallery']['view']>,
    ) => {
      state.backgroundGallery.view = action.payload
    },
    /** Clears gallery surfaces when {@link useBackgroundGallery} closes or Settings unmounts.
     * @returns Nothing; prevents abandoned dialogs from reopening on the next visit.
     * @example dispatch(resetBackgroundGallery())
     */
    resetBackgroundGallery: (state) => {
      state.backgroundGallery = { open: false, view: 'gallery', removing: null }
    },
    /** Coordinates upload confirmation and its busy state for {@link BackgroundGalleryBrowser}.
     * @returns Nothing; null closes the confirmation.
     * @example dispatch(setBackgroundUploadRemoval(null))
     */
    setBackgroundUploadRemoval: (
      state,
      action: PayloadAction<UiState['backgroundGallery']['removing']>,
    ) => {
      state.backgroundGallery.removing = action.payload
    },
    /** Records {@link BackgroundCanvas} native load results so {@link BackgroundAttribution} hides credits for unseen images.
     * @returns Nothing; null marks the current image as loaded.
     * @example dispatch(setFailedBackgroundUrl('https://images.unsplash.com/photo-1'))
     */
    setFailedBackgroundUrl: (
      state,
      action: PayloadAction<UiState['failedBackgroundUrl']>,
    ) => {
      state.failedBackgroundUrl = action.payload
    },
    /**
     * Open the per-agent Cleanup dialog targeting `agentId`. Called from
     * AgentItem's right-click "Cleanup missing skills..." menu item. The
     * caller is expected to dispatch `fetchSyncPreview({ agentId })`
     * immediately afterwards so `syncPreview` has scoped counts when the
     * dialog renders.
     */
    setCleanupAgentTarget: (state, action: PayloadAction<AgentId>) => {
      state.cleanupAgentTarget = action.payload
      // One cleanup surface at a time: per-agent missing-skill cleanup wins.
      state.symlinkCleanupDialogOpen = false
    },
    /**
     * Close the per-agent Cleanup dialog. Also clears any stale
     * preview ownership so an in-flight response cannot reopen a closed plan.
     */
    clearCleanupAgentTarget: (state) => {
      state.cleanupAgentTarget = null
      state.syncPreview = null
      state.syncPreviewRequestId = null
      state.isSyncing = false
    },
    /**
     * Open the Dashboard Symlink Health cleanup dialog. The component performs
     * the awaited scan on open so Redux does not store stale filesystem plans.
     */
    openSymlinkCleanupDialog: (state) => {
      state.symlinkCleanupDialogOpen = true
      // One cleanup surface at a time: opening the dashboard dialog clears any
      // per-agent target so the two cleanup surfaces stay mutually exclusive.
      state.cleanupAgentTarget = null
      state.syncPreview = null
      state.syncPreviewRequestId = null
      state.isSyncing = false
    },
    /**
     * Close the Dashboard Symlink Health cleanup dialog. Local plan and row
     * selection reset inside the dialog component on this close edge.
     */
    closeSymlinkCleanupDialog: (state) => {
      state.symlinkCleanupDialogOpen = false
    },
    /**
     * Open the stale skill-lock prune confirmation. Separate from the symlink
     * cleanup dialog on purpose: that one validates filesystem paths, and a
     * stale lock record has no path to validate.
     */
    openLockPruneDialog: (state) => {
      state.lockPruneDialogOpen = true
    },
    /** Close the stale skill-lock prune confirmation. */
    closeLockPruneDialog: (state) => {
      state.lockPruneDialogOpen = false
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(deleteBookmarkCategory, (state, { payload }) => {
        // Close the form when its target disappears, including deletion from another surface.
        if (state.bookmarkCategoryEditor?.categoryId === payload)
          state.bookmarkCategoryEditor = null
        if (state.installedCategoryFilter === payload)
          state.installedCategoryFilter = ALL_CATEGORIES
        if (state.sidebarCategoryFilter === payload)
          state.sidebarCategoryFilter = ALL_CATEGORIES
      })
      .addCase(removeBookmark, (state, { payload }) => {
        if (state.selectedBookmarkForDetail === payload)
          state.selectedBookmarkForDetail = null
      })
      // ── Source stats refresh — drives the spinner on the Refresh button ──
      // SourceCard reads `isRefreshing` to disable the button and spin the icon.
      // Without these three handlers it would stay `false` forever.
      .addCase(fetchSourceStats.pending, (state) => {
        state.isRefreshing = true
      })
      .addCase(fetchSourceStats.fulfilled, (state, action) => {
        state.sourceStats = action.payload
        state.isRefreshing = false
      })
      .addCase(fetchSourceStats.rejected, (state) => {
        state.isRefreshing = false
      })
      .addCase(fetchSyncPreview.pending, (state, action) => {
        state.syncPreviewRequestId = action.meta.requestId
        state.syncPreview = null
        state.isSyncing = true
        // Close result dialog when starting a new sync preview (prevents overlapping dialogs)
        state.syncResult = null
        // A fresh sync attempt takes notification precedence; any pending undo is stale.
        state.undoToast = null
        // The target-agent recovery plan owns confirmation.
        state.bulkConfirm = null
        // Sync is another filesystem plan; do not overlap with symlink cleanup.
        state.symlinkCleanupDialogOpen = false
      })
      .addCase(fetchSyncPreview.fulfilled, (state, action) => {
        // A newer request or a closed dialog invalidates this response.
        if (state.syncPreviewRequestId !== action.meta.requestId) return
        state.syncPreviewRequestId = null
        state.syncPreview = action.payload
        // Preview phase complete — stop syncing so UI buttons are enabled.
        // executeSyncAction handles its own loading state via isExecuting (component-local).
        state.isSyncing = false
      })
      .addCase(fetchSyncPreview.rejected, (state, action) => {
        // Ignore an obsolete failure without clearing the current preview.
        if (state.syncPreviewRequestId !== action.meta.requestId) return
        state.syncPreviewRequestId = null
        state.isSyncing = false
        /* v8 ignore next -- normal app flow rejects via IPC with an Error carrying a message; fallback only reachable through a messageless/non-Error rejection no app path produces (ui.error has no selector — dead read) */
        state.error = action.error.message ?? 'Failed to fetch sync preview'
      })
      .addCase(executeSyncAction.fulfilled, (state, action) => {
        state.isSyncing = false
        state.syncPreview = null
        // Hand off atomically: the preview must not flash its loading state behind results.
        if (state.cleanupAgentTarget === action.meta.arg.agentId) {
          state.cleanupAgentTarget = null
          state.syncPreviewRequestId = null
        }
        state.syncResult = action.payload
      })
      .addCase(executeSyncAction.rejected, (state, action) => {
        state.isSyncing = false
        state.syncResult = null
        /* v8 ignore next -- normal app flow rejects via IPC with an Error carrying a message; fallback only reachable through a messageless/non-Error rejection no app path produces (ui.error has no selector — dead read) */
        state.error = action.error.message ?? 'Sync failed'
      })
      // ── Prune stale repo filter ticks when the skill inventory reloads ───
      // After a refetch (delete, sync, manual refresh) a previously-ticked
      // source may no longer back any skill. Drop it from `selectedSources` so
      // trigger counts, pills, and the bulk-confirm snapshot never reference a
      // source the user can no longer see. Prune against the RAW payload (the
      // full inventory across all agents), not the agent/type-gated rows — a
      // tick valid under a different agent must survive an agent switch. The
      // mode stays, even when the last tick goes.
      .addCase(fetchSkills.fulfilled, (state, action) => {
        // Exact names only. A tick could otherwise move to another repository:
        // older skills CLI versions recorded `owner/repo` for every Git host.
        const survivingSources = new Set(action.payload.map(getSourceKey))
        state.selectedSources = state.selectedSources.filter((source) =>
          survivingSources.has(source),
        )
      })
      // A failed refresh leaves the list drawing only its error text, and the
      // listener clears the selection. An open bulk confirm would then act on
      // rows the user can no longer see, so it closes too.
      .addCase(fetchSkills.rejected, (state) => {
        state.bulkConfirm = null
      })
      // ── Bulk delete/unlink: clear stale undo toast atomically ──────────
      // A new bulk operation supersedes any in-flight undo affordance. The
      // fresh fulfilled outcome will dispatch `setUndoToast` from MainContent.
      .addMatcher(
        isAnyOf(
          deleteSelectedSkills.pending,
          clearSelectedOrphanSymlinks.pending,
          clearSelectedBrokenSymlinkSlots.pending,
          unlinkSelectedFromAgent.pending,
        ),
        (state) => {
          state.undoToast = null
          state.bulkConfirm = null
        },
      )
  },
})

export const {
  setSearchQuery,
  setBookmarkCategoryFilter,
  openBookmarkCategoryEditor,
  setBookmarkCategoryDeleteConfirmation,
  closeBookmarkCategoryEditor,
  toggleSource,
  setSelectedSources,
  clearSelectedSources,
  setSourceFilterMode,
  showOnlySource,
  excludeSource,
  selectAgent,
  toggleSortOrder,
  setSkillTypeFilter,
  toggleExcludedSkillTypeFilter,
  clearExcludedSkillTypeFilters,
  clearSyncResult,
  setSelectedBookmarkForDetail,
  clearSelectedBookmarkForDetail,
  showDeletedItems,
  closeDeletedItems,
  setUndoToast,
  clearUndoToastIfCurrent,
  setBulkConfirm,
  clearBulkConfirm,
  setAgentFoldersDeleteReview,
  clearAgentFoldersDeleteReview,
  openBackgroundGallery,
  setBackgroundGalleryView,
  resetBackgroundGallery,
  setBackgroundUploadRemoval,
  setFailedBackgroundUrl,
  setCleanupAgentTarget,
  clearCleanupAgentTarget,
  openSymlinkCleanupDialog,
  closeSymlinkCleanupDialog,
  openLockPruneDialog,
  closeLockPruneDialog,
} = uiSlice.actions
export default uiSlice.reducer

// --- Named selectors ---
export const selectSearchQuery = (state: RootState): SearchQuery =>
  state.ui.searchQuery
export const selectSelectedSources = (state: RootState): SourceKey[] =>
  state.ui.selectedSources
export const selectSourceFilterMode = (state: RootState): SourceFilterMode =>
  state.ui.sourceFilterMode
export const selectSelectedAgentId = (state: RootState): AgentId | null =>
  state.ui.selectedAgentId
export const selectSyncPreview = (state: RootState): SyncPreviewResult | null =>
  state.ui.syncPreview
export const selectSyncResult = (state: RootState): SyncExecuteResult | null =>
  state.ui.syncResult
export const selectSortOrder = (state: RootState): SortOrder =>
  state.ui.sortOrder
export const selectSkillTypeFilter = (state: RootState): SkillTypeFilter =>
  state.ui.skillTypeFilter
export const selectExcludedSkillTypeFilters = (
  state: RootState,
): ExcludableSkillTypeFilter[] => state.ui.excludedSkillTypeFilters
export const selectSelectedBookmarkName = (
  state: RootState,
): SkillName | null => state.ui.selectedBookmarkForDetail
/**
 * List shown by `DeletedItemsDialog`, or null while it is closed. `App.tsx`
 * reads it too, because toasts must not cover the open dialog.
 * @param state - Root Redux state.
 * @returns The open list, or null.
 * @example const deletedItems = useAppSelector(selectDeletedItems)
 */
export const selectDeletedItems = (state: RootState): DeletedItems | null =>
  state.ui.deletedItems

export const selectBulkConfirm = (state: RootState): BulkConfirmState | null =>
  state.ui.bulkConfirm
/**
 * Supplies the stable deletion snapshot when a sidebar group's hook renders its confirmation.
 * @param state - Redux state containing the UI slice.
 * @returns Reviewed folders and skipped count, or null while closed.
 * @example selectAgentFoldersDeleteReview(store.getState()) // null before review
 */
export const selectAgentFoldersDeleteReview = (
  state: Pick<RootState, 'ui'>,
): UiState['agentFoldersDeleteReview'] => state.ui.agentFoldersDeleteReview
/** Supplies nonpersistent gallery surfaces to {@link useBackgroundGallery} and its upload confirmation.
 * @returns Current open/view/removal state without editor drafts or background operations.
 * @example const gallery = useAppSelector(selectBackgroundGallery)
 */
export const selectBackgroundGallery = (
  state: Pick<RootState, 'ui'>,
): UiState['backgroundGallery'] => state.ui.backgroundGallery
/**
 * Currently-targeted agent for the per-agent Cleanup dialog. Null when
 * the dialog is closed. Components subscribe to this to mount/unmount
 * `CleanupAgentDialog`.
 * @example
 * const cleanupTarget = useAppSelector(selectCleanupAgentTarget)
 * // 'cursor' | null
 */
export const selectCleanupAgentTarget = (state: RootState): AgentId | null =>
  state.ui.cleanupAgentTarget
/**
 * Whether the Dashboard Symlink Health cleanup dialog should be mounted open.
 * @param state - Root Redux state.
 * @returns True while the cleanup dialog owns the foreground surface.
 * @example
 * const open = useAppSelector(selectSymlinkCleanupDialogOpen)
 */
export const selectSymlinkCleanupDialogOpen = (state: RootState): boolean =>
  state.ui.symlinkCleanupDialogOpen

/**
 * Whether the stale skill-lock prune confirmation is showing.
 * @param state - Root Redux state.
 * @returns True while the dialog is open.
 * @example const open = useAppSelector(selectLockPruneDialogOpen)
 */
export const selectLockPruneDialogOpen = (state: RootState): boolean =>
  state.ui.lockPruneDialogOpen
