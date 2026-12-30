import { configureStore } from '@reduxjs/toolkit'
import type { UnknownAction } from '@reduxjs/toolkit'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type {
  SourceFilterMode,
  SourceKey,
} from '@/renderer/src/redux/slices/uiSlice'
import type { RootState } from '@/renderer/src/redux/store'
import type {
  BulkDeleteResult,
  BulkUnlinkResult,
  ClearBrokenSymlinkSlotsResult,
  ClearOrphanSymlinksResult,
  FilesystemEntryIdentity,
  Skill,
  SourceStats,
  SyncExecuteResult,
  SyncPreviewResult,
  TombstoneId,
} from '@/shared/types'
import {
  toUnixTimestampMs,
  toBookmarkCategoryId,
  repositoryId,
  toAbsolutePath,
  toAgentCount,
  toFileSizeBytes,
  toHttpUrl,
  toHumanFileSize,
  toIsoTimestamp,
  toSearchQuery,
  toSkillCount,
  toSkillName,
  toSymlinkCount,
  tombstoneId,
} from '@/shared/types'

import {
  clearSelectedSources,
  excludeSource,
  setSelectedSources,
  setSourceFilterMode,
  showOnlySource,
  toggleSource,
} from './uiSlice'

const directoryIdentity: FilesystemEntryIdentity = {
  kind: 'directory',
  dev: 1,
  ino: 2,
  size: toFileSizeBytes(96),
  ctimeMs: toUnixTimestampMs(3),
  mtimeMs: toUnixTimestampMs(4),
}

// Stub window.electron before importing the slice (thunks reference it at call time)
const mockSyncPreview = vi.fn()
const mockSyncExecute = vi.fn()
const mockGetStats = vi.fn()
const mockGetAll = vi.fn()
const mockDeleteSkills = vi.fn()
const mockClearOrphanSymlinks = vi.fn()
const mockClearBrokenSymlinkSlots = vi.fn()
const mockUnlinkManyFromAgent = vi.fn()

vi.stubGlobal('window', {
  electron: {
    sync: {
      preview: mockSyncPreview,
      execute: mockSyncExecute,
    },
    source: {
      getStats: mockGetStats,
    },
    skills: {
      getAll: mockGetAll,
      deleteSkills: mockDeleteSkills,
      clearOrphanSymlinks: mockClearOrphanSymlinks,
      clearBrokenSymlinkSlots: mockClearBrokenSymlinkSlots,
      unlinkManyFromAgent: mockUnlinkManyFromAgent,
    },
  },
})

/**
 * Build a reviewed delete target so combined-store tests satisfy destructive IPC shape.
 * @param skillName - Display name selected by the user.
 * @returns Delete thunk target with exact reviewed source path.
 * @example deleteTarget('task')
 */
function deleteTarget(skillName: Skill['name']) {
  return {
    skillName,
    skillPath: toAbsolutePath(`/home/user/.agents/skills/${skillName}`),
    filesystemIdentity: directoryIdentity,
  }
}

/**
 * Build a reviewed unlink target so combined-store tests satisfy destructive IPC shape.
 * @param skillName - Display name selected by the user.
 * @returns Unlink thunk target with exact reviewed agent slot path.
 * @example unlinkTarget('task')
 */
function unlinkTarget(skillName: Skill['name']) {
  return {
    skillName,
    linkPath: toAbsolutePath(`/home/user/.cursor/skills/${skillName}`),
    targetPath: toAbsolutePath(`/home/user/.agents/skills/${skillName}`),
  }
}

/**
 * Create a minimal Redux store with only the ui reducer.
 * Avoids storage middleware and listener middleware used in production.
 * @returns Test store instance
 */
async function createTestStore() {
  const { default: uiReducer } = await import('./uiSlice')
  return configureStore({
    reducer: { ui: uiReducer },
  })
}

/**
 * Create a combined store with both ui and skills slices. Used for tests that
 * verify cross-slice clearing (e.g. a skills thunk clearing an ui.undoToast).
 */
async function createCombinedStore() {
  const { default: uiReducer } = await import('./uiSlice')
  const { default: skillsReducer } = await import('./skillsSlice')
  return configureStore({
    reducer: { ui: uiReducer, skills: skillsReducer },
  })
}

/** Sample preview result with conflicts for testing */
const previewWithConflicts: SyncPreviewResult = {
  forAgent: 'claude-code',
  totalSkills: toSkillCount(5),
  totalAgents: toAgentCount(1),
  toCreate: toSymlinkCount(3),
  alreadySynced: toSymlinkCount(1),
  conflicts: [
    {
      skillName: toSkillName('agent-browser'),
      agentId: 'claude-code',
      agentName: 'Claude Code',
      agentSkillPath: toAbsolutePath('/home/user/.claude/skills/agent-browser'),
    },
  ],
}

/** Sample preview result without conflicts */
const previewWithoutConflicts: SyncPreviewResult = {
  totalSkills: toSkillCount(3),
  totalAgents: toAgentCount(1),
  toCreate: toSymlinkCount(3),
  alreadySynced: toSymlinkCount(0),
  conflicts: [],
  forAgent: 'claude-code',
}

describe('uiSlice hidden agents deletion review', () => {
  test('keeps the reviewed folder identities available until the confirmation closes', async () => {
    // Arrange
    const store = await createTestStore()
    const { setAgentFoldersDeleteReview, selectAgentFoldersDeleteReview } =
      await import('./uiSlice')

    // Act
    store.dispatch(
      setAgentFoldersDeleteReview({
        group: 'hidden',
        agents: [
          {
            id: 'cline',
            name: 'Cline',
            path: toAbsolutePath('/home/user/.cline/skills'),
            exists: true,
            skillCount: toSkillCount(1),
            localSkillCount: toSkillCount(0),
            filesystemIdentity: directoryIdentity,
          },
        ],
        skippedCount: 2,
      }),
    )

    // Assert
    expect(selectAgentFoldersDeleteReview(store.getState())).toMatchObject({
      agents: [{ id: 'cline', filesystemIdentity: { ino: 2 } }],
      skippedCount: 2,
    })
  })

  test('clears the reviewed targets when deletion is canceled or completed', async () => {
    // Arrange
    const store = await createTestStore()
    const {
      setAgentFoldersDeleteReview,
      clearAgentFoldersDeleteReview,
      selectAgentFoldersDeleteReview,
    } = await import('./uiSlice')
    store.dispatch(
      setAgentFoldersDeleteReview({
        group: 'hidden',
        agents: [],
        skippedCount: 2,
      }),
    )

    // Act
    store.dispatch(clearAgentFoldersDeleteReview())

    // Assert
    expect(selectAgentFoldersDeleteReview(store.getState())).toBeNull()
  })
})

describe('uiSlice symlink cleanup dialog', () => {
  test('starts with the Symlink Health cleanup dialog closed', async () => {
    // Arrange
    const store = await createTestStore()

    // Act
    const isOpen = store.getState().ui.symlinkCleanupDialogOpen

    // Assert
    expect(isOpen).toBe(false)
  })

  test('opens and closes the Symlink Health cleanup dialog', async () => {
    // Arrange
    const store = await createTestStore()
    const { closeSymlinkCleanupDialog, openSymlinkCleanupDialog } =
      await import('./uiSlice')

    // Act
    store.dispatch(openSymlinkCleanupDialog())
    const openState = store.getState().ui.symlinkCleanupDialogOpen
    store.dispatch(closeSymlinkCleanupDialog())
    const closedState = store.getState().ui.symlinkCleanupDialogOpen

    // Assert
    expect(openState).toBe(true)
    expect(closedState).toBe(false)
  })

  test('selectAgent closes the Symlink Health cleanup dialog', async () => {
    // Arrange
    const store = await createTestStore()
    const { openSymlinkCleanupDialog, selectAgent } = await import('./uiSlice')
    store.dispatch(openSymlinkCleanupDialog())

    // Act
    store.dispatch(selectAgent('cursor'))

    // Assert
    expect(store.getState().ui.symlinkCleanupDialogOpen).toBe(false)
  })

  test('setCleanupAgentTarget closes the Symlink Health cleanup dialog', async () => {
    // Arrange
    const store = await createTestStore()
    const { openSymlinkCleanupDialog, setCleanupAgentTarget } =
      await import('./uiSlice')
    store.dispatch(openSymlinkCleanupDialog())

    // Act
    store.dispatch(setCleanupAgentTarget('cursor'))

    // Assert
    expect(store.getState().ui.symlinkCleanupDialogOpen).toBe(false)
  })
})

describe('uiSlice skill type excludes', () => {
  test('starts with no skill types excluded', async () => {
    // Arrange
    const store = await createTestStore()

    // Act
    const excluded = store.getState().ui.excludedSkillTypeFilters

    // Assert
    expect(excluded).toEqual([])
  })

  test('excludes a skill type when ticked and re-includes it when unticked', async () => {
    // Arrange
    const store = await createTestStore()
    const { toggleExcludedSkillTypeFilter } = await import('./uiSlice')

    // Act + Assert — ticking adds the exclude
    store.dispatch(toggleExcludedSkillTypeFilter('local'))
    expect(store.getState().ui.excludedSkillTypeFilters).toEqual(['local'])

    // Act + Assert — unticking removes it
    store.dispatch(toggleExcludedSkillTypeFilter('local'))
    expect(store.getState().ui.excludedSkillTypeFilters).toEqual([])
  })

  test('refuses to exclude a skill type that the active include filter does not offer', async () => {
    // Arrange
    const store = await createTestStore()
    const { setSkillTypeFilter, toggleExcludedSkillTypeFilter } =
      await import('./uiSlice')

    // Act — include only local, then try to exclude the unavailable symlinked type
    store.dispatch(setSkillTypeFilter('local'))
    store.dispatch(toggleExcludedSkillTypeFilter('symlinked'))

    // Assert
    expect(store.getState().ui.excludedSkillTypeFilters).toEqual([])
  })

  test('drops excludes that no longer apply when the include filter narrows', async () => {
    // Arrange
    const store = await createTestStore()
    const { setSkillTypeFilter, toggleExcludedSkillTypeFilter } =
      await import('./uiSlice')

    // Act — exclude two types, then narrow the include filter to local
    store.dispatch(toggleExcludedSkillTypeFilter('local'))
    store.dispatch(toggleExcludedSkillTypeFilter('gstack'))
    store.dispatch(setSkillTypeFilter('local'))

    // Assert — only the still-applicable exclude survives
    expect(store.getState().ui.excludedSkillTypeFilters).toEqual(['gstack'])
  })

  test('keeps both the include and exclude skill-type filters when the user swaps agents', async () => {
    // Arrange — persistence is deliberate: cross-agent audits (orphans,
    // "which agents have local skills") would re-select the filter each switch.
    const store = await createTestStore()
    const { selectAgent, setSkillTypeFilter, toggleExcludedSkillTypeFilter } =
      await import('./uiSlice')
    store.dispatch(setSkillTypeFilter('gstack'))
    store.dispatch(toggleExcludedSkillTypeFilter('local'))

    // Act
    store.dispatch(selectAgent('cursor'))

    // Assert
    expect(store.getState().ui.skillTypeFilter).toBe('gstack')
    expect(store.getState().ui.excludedSkillTypeFilters).toEqual(['local'])
  })

  test('prunes excludes that the orphan filter does not offer when entering orphan mode', async () => {
    // Arrange — documented tradeoff of routing the source-view Orphan toggle
    // through setSkillTypeFilter: excludes are an agent-view-only axis, so a
    // persisted 'local' exclude does not survive the mode switch.
    const store = await createTestStore()
    const { setSkillTypeFilter, toggleExcludedSkillTypeFilter } =
      await import('./uiSlice')
    store.dispatch(toggleExcludedSkillTypeFilter('local'))
    expect(store.getState().ui.excludedSkillTypeFilters).toEqual(['local'])

    // Act
    store.dispatch(setSkillTypeFilter('orphan'))

    // Assert — 'local' is pruned; only 'gstack' remains excludable under 'orphan'
    expect(store.getState().ui.excludedSkillTypeFilters).toEqual([])
  })
})

describe('uiSlice sync thunks', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  test('keeps the sync buttons enabled when a preview comes back with conflicts (regression for disabled buttons bug)', async () => {
    // Arrange
    mockSyncPreview.mockResolvedValue(previewWithConflicts)
    const store = await createTestStore()
    const { fetchSyncPreview } = await import('./uiSlice')

    // Act
    await store.dispatch(fetchSyncPreview({ agentId: 'claude-code' }))

    // Assert
    const state = store.getState().ui
    expect(state.isSyncing).toBe(false)
    expect(state.syncPreview).not.toBeNull()
    expect(state.syncPreview!.conflicts).toHaveLength(1)
  })

  test('shows the syncing spinner while the preview request is in flight', async () => {
    // Arrange — keep the preview request pending so the spinner state is observable
    let resolve!: (value: SyncPreviewResult) => void
    mockSyncPreview.mockReturnValue(
      new Promise<SyncPreviewResult>((r) => {
        resolve = r
      }),
    )
    const store = await createTestStore()
    const { fetchSyncPreview } = await import('./uiSlice')

    // Act
    const promise = store.dispatch(fetchSyncPreview({ agentId: 'claude-code' }))

    // Assert
    expect(store.getState().ui.isSyncing).toBe(true)

    // Resolve to clean up
    resolve(previewWithoutConflicts)
    await promise
  })

  test('stops the syncing spinner and shows no preview when the preview request fails', async () => {
    // Arrange
    mockSyncPreview.mockRejectedValue(new Error('Network error'))
    const store = await createTestStore()
    const { fetchSyncPreview } = await import('./uiSlice')

    // Act
    await store.dispatch(fetchSyncPreview({ agentId: 'claude-code' }))

    // Assert
    expect(store.getState().ui.isSyncing).toBe(false)
    expect(store.getState().ui.syncPreview).toBeNull()
  })

  test('shows the sync preview once the preview request resolves', async () => {
    // Arrange
    mockSyncPreview.mockResolvedValue(previewWithoutConflicts)
    const store = await createTestStore()
    const { fetchSyncPreview } = await import('./uiSlice')

    // Act
    await store.dispatch(fetchSyncPreview({ agentId: 'claude-code' }))

    // Assert
    const state = store.getState().ui
    expect(state.syncPreview).toEqual(previewWithoutConflicts)
    expect(state.isSyncing).toBe(false)
  })

  test('replaces the preview with a results dialog once the sync runs to completion', async () => {
    // Arrange
    mockSyncPreview.mockResolvedValue(previewWithConflicts)
    mockSyncExecute.mockResolvedValue({
      success: true,
      created: toSymlinkCount(3),
      skipped: toSymlinkCount(4),
      errors: [],
      details: [
        {
          skillName: toSkillName('skill-a'),
          agentName: 'Claude Code',
          action: 'created',
        },
      ],
    } satisfies SyncExecuteResult)
    const store = await createTestStore()
    const { fetchSyncPreview, executeSyncAction } = await import('./uiSlice')
    await store.dispatch(fetchSyncPreview({ agentId: 'claude-code' }))
    expect(store.getState().ui.syncPreview).not.toBeNull()

    // Act — execute the sync
    await store.dispatch(executeSyncAction({ agentId: 'claude-code' }))

    // Assert — preview is dismissed and a populated result drives the dialog
    const state = store.getState().ui
    expect(state.syncPreview).toBeNull()
    expect(state.isSyncing).toBe(false)
    // syncResult populated for SyncResultDialog
    expect(state.syncResult).not.toBeNull()
    expect(state.syncResult!.created).toBe(3)
    expect(state.syncResult!.details).toHaveLength(1)
  })

  test('shows no results dialog when the sync execution fails', async () => {
    // Arrange
    mockSyncExecute.mockRejectedValue(new Error('Permission denied'))
    const store = await createTestStore()
    const { executeSyncAction } = await import('./uiSlice')

    // Act
    await store.dispatch(executeSyncAction({ agentId: 'claude-code' }))

    // Assert
    expect(store.getState().ui.isSyncing).toBe(false)
    expect(store.getState().ui.syncResult).toBeNull()
  })

  test('dismisses the sync results dialog when the user closes it', async () => {
    // Arrange
    mockSyncExecute.mockResolvedValue({
      success: true,
      created: toSymlinkCount(1),
      skipped: toSymlinkCount(0),
      errors: [],
      details: [
        {
          skillName: toSkillName('s'),
          agentName: 'Claude Code',
          action: 'created',
        },
      ],
    } satisfies SyncExecuteResult)
    const store = await createTestStore()
    const { executeSyncAction, clearSyncResult } = await import('./uiSlice')
    await store.dispatch(executeSyncAction({ agentId: 'claude-code' }))
    expect(store.getState().ui.syncResult).not.toBeNull()

    // Act
    store.dispatch(clearSyncResult())

    // Assert
    expect(store.getState().ui.syncResult).toBeNull()
  })

  test('dismisses a stale results dialog when a new preview starts (prevents overlapping dialogs)', async () => {
    // Arrange — populate syncResult via a completed sync
    mockSyncExecute.mockResolvedValue({
      success: true,
      created: toSymlinkCount(1),
      skipped: toSymlinkCount(0),
      errors: [],
      details: [
        {
          skillName: toSkillName('s'),
          agentName: 'Claude Code',
          action: 'created',
        },
      ],
    } satisfies SyncExecuteResult)
    const store = await createTestStore()
    const { executeSyncAction, fetchSyncPreview } = await import('./uiSlice')
    await store.dispatch(executeSyncAction({ agentId: 'claude-code' }))
    expect(store.getState().ui.syncResult).not.toBeNull()

    // Act — start a new preview; the pending phase should clear the old result
    let resolve!: (value: SyncPreviewResult) => void
    mockSyncPreview.mockReturnValue(
      new Promise<SyncPreviewResult>((r) => {
        resolve = r
      }),
    )
    const promise = store.dispatch(fetchSyncPreview({ agentId: 'claude-code' }))

    // Assert
    expect(store.getState().ui.syncResult).toBeNull()

    resolve(previewWithoutConflicts)
    await promise
  })

  test('dismisses the scoped preview when agent Cleanup is closed', async () => {
    // Arrange
    mockSyncPreview.mockResolvedValue(previewWithConflicts)
    const store = await createTestStore()
    const { fetchSyncPreview, clearCleanupAgentTarget } =
      await import('./uiSlice')
    await store.dispatch(fetchSyncPreview({ agentId: 'claude-code' }))
    expect(store.getState().ui.syncPreview).not.toBeNull()

    // Act
    store.dispatch(clearCleanupAgentTarget())

    // Assert
    expect(store.getState().ui.syncPreview).toBeNull()
  })
})

describe('uiSlice bookmark detail modal', () => {
  test('a category that is not created yet has no delete step', async () => {
    // Arrange
    const store = await createTestStore()
    const {
      openBookmarkCategoryEditor,
      setBookmarkCategoryDeleteConfirmation,
    } = await import('./uiSlice')
    store.dispatch(
      openBookmarkCategoryEditor({ pickerId: 'installed', categoryId: null }),
    )

    // Act
    store.dispatch(setBookmarkCategoryDeleteConfirmation(true))

    // Assert
    expect(store.getState().ui.bookmarkCategoryEditor).toEqual({
      pickerId: 'installed',
      categoryId: null,
      confirmingDelete: false,
    })
  })

  test('closing an old picker preserves the current editor until its category is deleted', async () => {
    // Arrange
    const store = await createTestStore()
    const {
      openBookmarkCategoryEditor,
      closeBookmarkCategoryEditor,
      setBookmarkCategoryDeleteConfirmation,
    } = await import('./uiSlice')
    const { deleteBookmarkCategory } = await import('./bookmarkSlice')
    store.dispatch(
      openBookmarkCategoryEditor({
        pickerId: 'installed',
        categoryId: toBookmarkCategoryId('planning'),
      }),
    )
    store.dispatch(
      openBookmarkCategoryEditor({
        pickerId: 'detail',
        categoryId: toBookmarkCategoryId('security'),
      }),
    )
    store.dispatch(setBookmarkCategoryDeleteConfirmation(true))

    // Act
    store.dispatch(closeBookmarkCategoryEditor('installed'))
    store.dispatch(deleteBookmarkCategory('planning'))

    // Assert
    expect(store.getState().ui.bookmarkCategoryEditor).toEqual({
      pickerId: 'detail',
      categoryId: 'security',
      confirmingDelete: true,
    })
    store.dispatch(deleteBookmarkCategory('security'))
    expect(store.getState().ui.bookmarkCategoryEditor).toBeNull()
  })

  test('resets installed and sidebar category filters when their category is deleted', async () => {
    // Arrange — both surfaces filter by the same category; deleting it must
    // not leave either filter pointing at a category that no longer exists.
    const store = await createTestStore()
    const { setBookmarkCategoryFilter } = await import('./uiSlice')
    const { deleteBookmarkCategory } = await import('./bookmarkSlice')
    const { ALL_CATEGORIES } = await import('../bookmarkCategories')
    store.dispatch(
      setBookmarkCategoryFilter({ surface: 'installed', id: 'planning' }),
    )
    store.dispatch(
      setBookmarkCategoryFilter({ surface: 'sidebar', id: 'planning' }),
    )

    // Act
    store.dispatch(deleteBookmarkCategory('planning'))

    // Assert
    expect(store.getState().ui.installedCategoryFilter).toBe(ALL_CATEGORIES)
    expect(store.getState().ui.sidebarCategoryFilter).toBe(ALL_CATEGORIES)
  })

  const sampleBookmark = {
    name: toSkillName('task'),
    repo: repositoryId('vercel-labs/skills'),
    url: toHttpUrl('https://github.com/vercel-labs/skills'),
    bookmarkedAt: toIsoTimestamp('2026-04-01T08:00:00.000Z'),
    isInstalled: false,
  }

  test('opens the bookmark detail modal for the chosen bookmark', async () => {
    // Arrange
    const store = await createTestStore()
    const { setSelectedBookmarkForDetail } = await import('./uiSlice')

    // Act
    store.dispatch(setSelectedBookmarkForDetail(sampleBookmark.name))

    // Assert
    expect(store.getState().ui.selectedBookmarkForDetail).toEqual(
      sampleBookmark.name,
    )
  })

  test('closes the bookmark detail modal when dismissed', async () => {
    // Arrange
    const store = await createTestStore()
    const { setSelectedBookmarkForDetail, clearSelectedBookmarkForDetail } =
      await import('./uiSlice')
    store.dispatch(setSelectedBookmarkForDetail(sampleBookmark.name))
    expect(store.getState().ui.selectedBookmarkForDetail).not.toBeNull()

    // Act
    store.dispatch(clearSelectedBookmarkForDetail())

    // Assert
    expect(store.getState().ui.selectedBookmarkForDetail).toBeNull()
  })

  test('starts with the bookmark detail modal closed', async () => {
    // Arrange
    const store = await createTestStore()

    // Act
    const selectedBookmark = store.getState().ui.selectedBookmarkForDetail

    // Assert
    expect(selectedBookmark).toBeNull()
  })
})

describe('uiSlice undoToast (v2.4 bulk delete)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  /** Build a minimal undoToast payload */
  const makeToast = (kind: 'delete' | 'unlink' = 'delete') => ({
    id: 'toast-1',
    kind,
    skillNames: [toSkillName('task'), toSkillName('browser')],
    tombstoneIds:
      kind === 'delete'
        ? [tombstoneId('1-task-aaaaaaaa'), tombstoneId('1-browser-bbbbbbbb')]
        : ([] as TombstoneId[]),
    expiresAt: toIsoTimestamp('2026-04-17T12:00:15.000Z'),
    summary:
      kind === 'delete'
        ? 'Deleted 2 skills. 4 symlinks removed.'
        : 'Unlinked 2 skills from Cursor.',
  })

  test('starts with no undo toast on screen', async () => {
    // Arrange
    const store = await createTestStore()

    // Act
    const undoToast = store.getState().ui.undoToast

    // Assert
    expect(undoToast).toBeNull()
  })

  test('shows an undo toast after a bulk delete completes', async () => {
    // Arrange
    const store = await createTestStore()
    const { setUndoToast } = await import('./uiSlice')
    const toast = makeToast('delete')

    // Act
    store.dispatch(setUndoToast(toast))

    // Assert
    expect(store.getState().ui.undoToast).toEqual(toast)
  })

  test('forgets the undo toast when its own notification closes', async () => {
    // Arrange
    const store = await createTestStore()
    const { setUndoToast, clearUndoToastIfCurrent } = await import('./uiSlice')
    const undoToast = makeToast()
    store.dispatch(setUndoToast(undoToast))
    expect(store.getState().ui.undoToast).not.toBeNull()

    // Act
    store.dispatch(clearUndoToastIfCurrent(undoToast.id))

    // Assert
    expect(store.getState().ui.undoToast).toBeNull()
  })

  test('keeps the newer undo toast when an older toast dismissal arrives late', async () => {
    // Arrange
    const store = await createTestStore()
    const { setUndoToast, clearUndoToastIfCurrent } = await import('./uiSlice')
    const olderToast = makeToast()
    const newerToast = {
      ...makeToast(),
      id: 'toast-2',
      skillNames: [toSkillName('newer-task')],
      summary: 'Deleted 1 skill. 0 symlinks removed.',
    }
    store.dispatch(setUndoToast(olderToast))
    store.dispatch(setUndoToast(newerToast))

    // Act
    store.dispatch(clearUndoToastIfCurrent(olderToast.id))

    // Assert
    expect(store.getState().ui.undoToast).toEqual(newerToast)
  })

  test('dismisses an active undo toast when the user switches agents (context switch invalidates it)', async () => {
    // Arrange
    const store = await createTestStore()
    const { setUndoToast, selectAgent } = await import('./uiSlice')
    store.dispatch(setUndoToast(makeToast()))
    expect(store.getState().ui.undoToast).not.toBeNull()

    // Act
    store.dispatch(selectAgent('cursor'))

    // Assert
    expect(store.getState().ui.undoToast).toBeNull()
  })

  test('dismisses the undo toast when a sync preview starts', async () => {
    // Arrange
    const store = await createTestStore()
    const { setUndoToast, fetchSyncPreview } = await import('./uiSlice')
    store.dispatch(setUndoToast(makeToast()))
    // Keep preview pending so .pending is the only case that runs.
    let resolve!: (value: SyncPreviewResult) => void
    mockSyncPreview.mockReturnValue(
      new Promise<SyncPreviewResult>((r) => {
        resolve = r
      }),
    )

    // Act
    const promise = store.dispatch(fetchSyncPreview({ agentId: 'claude-code' }))

    // Assert
    expect(store.getState().ui.undoToast).toBeNull()

    resolve(previewWithoutConflicts)
    await promise
  })

  test('dismisses the undo toast when a new bulk delete begins (combined store)', async () => {
    // Arrange
    const store = await createCombinedStore()
    const { setUndoToast } = await import('./uiSlice')
    const { deleteSelectedSkills } = await import('./skillsSlice')
    store.dispatch(setUndoToast(makeToast()))
    expect(store.getState().ui.undoToast).not.toBeNull()
    // Hold pending so we observe the state during the .pending phase
    let resolve!: (value: BulkDeleteResult) => void
    mockDeleteSkills.mockReturnValue(
      new Promise<BulkDeleteResult>((r) => {
        resolve = r
      }),
    )

    // Act
    const promise = store.dispatch(
      deleteSelectedSkills([deleteTarget(toSkillName('task'))]),
    )

    // Assert
    expect(store.getState().ui.undoToast).toBeNull()

    resolve({ items: [] })
    await promise
  })

  test('dismisses the undo toast when an orphan-symlink cleanup begins (combined store)', async () => {
    // Arrange
    const store = await createCombinedStore()
    const { setUndoToast } = await import('./uiSlice')
    const { clearSelectedOrphanSymlinks } = await import('./skillsSlice')
    store.dispatch(setUndoToast(makeToast()))
    expect(store.getState().ui.undoToast).not.toBeNull()
    let resolve!: (value: ClearOrphanSymlinksResult) => void
    mockClearOrphanSymlinks.mockReturnValue(
      new Promise<ClearOrphanSymlinksResult>((r) => {
        resolve = r
      }),
    )

    // Act
    const promise = store.dispatch(
      clearSelectedOrphanSymlinks([
        {
          skillName: toSkillName('task'),
          agents: [
            {
              agentId: 'codex',
              linkPath: toAbsolutePath('/home/user/.codex/skills/task'),
              targetPath: toAbsolutePath('/home/user/.agents/skills/task'),
            },
          ],
        },
      ]),
    )

    // Assert
    expect(store.getState().ui.undoToast).toBeNull()

    resolve({ items: [] })
    await promise
  })

  test('dismisses the undo toast when a broken-slot cleanup begins (combined store)', async () => {
    // Arrange
    const store = await createCombinedStore()
    const { setUndoToast } = await import('./uiSlice')
    const { clearSelectedBrokenSymlinkSlots } = await import('./skillsSlice')
    store.dispatch(setUndoToast(makeToast()))
    expect(store.getState().ui.undoToast).not.toBeNull()
    let resolve!: (value: ClearBrokenSymlinkSlotsResult) => void
    mockClearBrokenSymlinkSlots.mockReturnValue(
      new Promise<ClearBrokenSymlinkSlotsResult>((r) => {
        resolve = r
      }),
    )

    // Act
    const promise = store.dispatch(
      clearSelectedBrokenSymlinkSlots({
        items: [
          {
            agentId: 'codex',
            linkName: toSkillName('task'),
            displaySkillName: toSkillName('task'),
            linkPath: toAbsolutePath('/home/user/.codex/skills/task'),
            targetPath: toAbsolutePath('/home/user/.agents/skills/task'),
          },
        ],
      }),
    )

    // Assert
    expect(store.getState().ui.undoToast).toBeNull()

    resolve({ items: [] })
    await promise
  })

  test('dismisses the undo toast when a bulk unlink begins (combined store)', async () => {
    // Arrange
    const store = await createCombinedStore()
    const { setUndoToast } = await import('./uiSlice')
    const { unlinkSelectedFromAgent } = await import('./skillsSlice')
    store.dispatch(setUndoToast(makeToast('unlink')))
    expect(store.getState().ui.undoToast).not.toBeNull()
    let resolve!: (value: BulkUnlinkResult) => void
    mockUnlinkManyFromAgent.mockReturnValue(
      new Promise<BulkUnlinkResult>((r) => {
        resolve = r
      }),
    )

    // Act
    const promise = store.dispatch(
      unlinkSelectedFromAgent({
        agentId: 'cursor',
        selectedNames: [unlinkTarget(toSkillName('task'))],
      }),
    )

    // Assert
    expect(store.getState().ui.undoToast).toBeNull()

    resolve({ items: [] })
    await promise
  })
})

describe('uiSlice modeless selection', () => {
  test('lets a fresh store tick a skill without entering any mode first', async () => {
    // Arrange
    const store = await createCombinedStore()
    const { toggleSelection } = await import('./skillsSlice')

    // Act
    store.dispatch(toggleSelection(toSkillName('task')))

    // Assert — the ticked names alone are the selection; no mode gates them
    expect(store.getState().skills.selectedSkillNames).toEqual(['task'])
  })
})

/**
 * Atomic-clear contract: every context-switch action MUST clear `undoToast`
 * and `bulkConfirm` in the same reducer tick. These tests assert the *full*
 * invariant (not individual flags) so a future refactor that drops one
 * co-clear fails CI instead of leaving a stale toast or dialog behind.
 */
describe('uiSlice atomic-clear contract on context switch', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  /**
   * Pre-populate both ephemeral surfaces so each test can assert co-clear.
   * Narrowed to `{ dispatch }` so both the ui-only and combined stores satisfy
   * the signature — the helper never reads state, just seeds it.
   */
  async function seedAllEphemeralState(store: {
    dispatch: (action: UnknownAction) => unknown
  }): Promise<void> {
    const { setUndoToast, setBulkConfirm } = await import('./uiSlice')
    store.dispatch(
      setUndoToast({
        id: 'toast-seed',
        kind: 'delete',
        skillNames: [toSkillName('a')],
        tombstoneIds: [tombstoneId('1-a-aaaaaaaa')],
        expiresAt: toIsoTimestamp('2026-04-17T12:00:15.000Z'),
        summary: 'Deleted 1 skill.',
      }),
    )
    store.dispatch(
      setBulkConfirm({
        kind: 'delete',
        origin: 'selection',
        skillNames: [toSkillName('a')],
        agentId: null,
        agentName: null,
        sourceSummary: null,
        deleteTargets: [deleteTarget(toSkillName('a'))],
        orphanRecords: [],
        staleDeleteErrors: [],
        orphanErrors: [],
        protectedErrors: [],
        protectedPaths: [],
      }),
    )
  }

  test('clears the undo toast and the bulk-confirm dialog together when swapping agents', async () => {
    // Arrange
    const store = await createTestStore()
    await seedAllEphemeralState(store)
    const { selectAgent } = await import('./uiSlice')

    // Act
    store.dispatch(selectAgent('cursor'))

    // Assert
    expect(store.getState().ui).toMatchObject({
      undoToast: null,
      bulkConfirm: null,
    })
  })

  test('clears all ephemeral UI state together when a sync preview starts', async () => {
    // Arrange
    const store = await createTestStore()
    await seedAllEphemeralState(store)
    const { fetchSyncPreview } = await import('./uiSlice')
    let resolve!: (value: SyncPreviewResult) => void
    mockSyncPreview.mockReturnValue(
      new Promise<SyncPreviewResult>((r) => {
        resolve = r
      }),
    )

    // Act
    const promise = store.dispatch(fetchSyncPreview({ agentId: 'claude-code' }))

    // Assert
    expect(store.getState().ui).toMatchObject({
      undoToast: null,
      bulkConfirm: null,
    })

    resolve(previewWithoutConflicts)
    await promise
  })

  test('clears all ephemeral UI state together when a bulk delete begins', async () => {
    // Arrange
    const store = await createCombinedStore()
    await seedAllEphemeralState(store)
    const { deleteSelectedSkills } = await import('./skillsSlice')
    let resolve!: (value: BulkDeleteResult) => void
    mockDeleteSkills.mockReturnValue(
      new Promise<BulkDeleteResult>((r) => {
        resolve = r
      }),
    )

    // Act
    const promise = store.dispatch(
      deleteSelectedSkills([deleteTarget(toSkillName('a'))]),
    )

    // Assert
    expect(store.getState().ui).toMatchObject({
      undoToast: null,
      bulkConfirm: null,
    })

    resolve({ items: [] })
    await promise
  })

  test('keeps the Symlink Health cleanup dialog open while a bulk delete runs inside it', async () => {
    // Arrange
    const store = await createCombinedStore()
    const { openSymlinkCleanupDialog } = await import('./uiSlice')
    const { deleteSelectedSkills } = await import('./skillsSlice')
    store.dispatch(openSymlinkCleanupDialog())
    let resolve!: (value: BulkDeleteResult) => void
    mockDeleteSkills.mockReturnValue(
      new Promise<BulkDeleteResult>((r) => {
        resolve = r
      }),
    )

    // Act
    const promise = store.dispatch(
      deleteSelectedSkills([deleteTarget(toSkillName('a'))]),
    )

    // Assert
    expect(store.getState().ui.symlinkCleanupDialogOpen).toBe(true)

    resolve({ items: [] })
    await promise
  })

  test('clears all ephemeral UI state together when a bulk unlink begins', async () => {
    // Arrange
    const store = await createCombinedStore()
    await seedAllEphemeralState(store)
    const { unlinkSelectedFromAgent } = await import('./skillsSlice')
    let resolve!: (value: BulkUnlinkResult) => void
    mockUnlinkManyFromAgent.mockReturnValue(
      new Promise<BulkUnlinkResult>((r) => {
        resolve = r
      }),
    )

    // Act
    const promise = store.dispatch(
      unlinkSelectedFromAgent({
        agentId: 'cursor',
        selectedNames: [unlinkTarget(toSkillName('a'))],
      }),
    )

    // Assert
    expect(store.getState().ui).toMatchObject({
      undoToast: null,
      bulkConfirm: null,
    })

    resolve({ items: [] })
    await promise
  })

  test('keeps the Symlink Health cleanup dialog open while a bulk unlink runs inside it', async () => {
    // Arrange
    const store = await createCombinedStore()
    const { openSymlinkCleanupDialog } = await import('./uiSlice')
    const { unlinkSelectedFromAgent } = await import('./skillsSlice')
    store.dispatch(openSymlinkCleanupDialog())
    let resolve!: (value: BulkUnlinkResult) => void
    mockUnlinkManyFromAgent.mockReturnValue(
      new Promise<BulkUnlinkResult>((r) => {
        resolve = r
      }),
    )

    // Act
    const promise = store.dispatch(
      unlinkSelectedFromAgent({
        agentId: 'cursor',
        selectedNames: [unlinkTarget(toSkillName('a'))],
      }),
    )

    // Assert
    expect(store.getState().ui.symlinkCleanupDialogOpen).toBe(true)

    resolve({ items: [] })
    await promise
  })
})

describe('uiSlice source filter (selectedSources)', () => {
  /**
   * Minimal source-bearing skill for the refetch-prune test. The prune reducer
   * reads only `skill.source`; the remaining fields satisfy the `Skill` shape.
   * @param name - Skill directory name.
   * @param source - Repo slug; omit to model a source-less local skill.
   * @returns A `Skill` carrying `source`/`sourceUrl` when a slug is provided.
   */
  function skillWithSource(name: string, source?: string): Skill {
    return {
      name: toSkillName(name),
      description: `${name} skill`,
      path: toAbsolutePath(`/home/user/.agents/skills/${name}`),
      symlinkCount: toSymlinkCount(0),
      symlinks: [],
      isSource: true,
      isOrphan: false,
      ...(source
        ? {
            source: repositoryId(source),
            sourceUrl: toHttpUrl(`https://github.com/${source}.git`),
          }
        : {}),
    }
  }

  test('starts with an empty source include-filter (shows all sources)', async () => {
    // Arrange
    const store = await createTestStore()

    // Act
    const selectedSources = store.getState().ui.selectedSources

    // Assert
    expect(selectedSources).toEqual([])
  })

  test('toggleSource adds a repo to the empty include-filter', async () => {
    // Arrange
    const store = await createTestStore()
    const { toggleSource } = await import('./uiSlice')

    // Act
    store.dispatch(toggleSource(repositoryId('vercel-labs/skills')))

    // Assert
    expect(store.getState().ui.selectedSources).toEqual([
      repositoryId('vercel-labs/skills'),
    ])
  })

  test('toggleSource is additive — a second repo joins rather than replacing the first', async () => {
    // Arrange
    const store = await createTestStore()
    const { toggleSource } = await import('./uiSlice')

    // Act
    store.dispatch(toggleSource(repositoryId('vercel-labs/skills')))
    store.dispatch(toggleSource(repositoryId('pbakaus/impeccable')))

    // Assert — both repos coexist in selection order
    expect(store.getState().ui.selectedSources).toEqual([
      repositoryId('vercel-labs/skills'),
      repositoryId('pbakaus/impeccable'),
    ])
  })

  test('toggleSource removes a repo that is already ticked', async () => {
    // Arrange
    const store = await createTestStore()
    const { toggleSource } = await import('./uiSlice')

    // Act — tick then untick the same repo
    store.dispatch(toggleSource(repositoryId('vercel-labs/skills')))
    store.dispatch(toggleSource(repositoryId('vercel-labs/skills')))

    // Assert
    expect(store.getState().ui.selectedSources).toEqual([])
  })

  test('setSelectedSources replaces the whole include-filter in one shot', async () => {
    // Arrange — start with an unrelated repo ticked
    const store = await createTestStore()
    const { toggleSource, setSelectedSources } = await import('./uiSlice')
    store.dispatch(toggleSource(repositoryId('old/repo')))

    // Act — bulk overwrite
    store.dispatch(
      setSelectedSources([
        repositoryId('vercel-labs/skills'),
        repositoryId('pbakaus/impeccable'),
      ]),
    )

    // Assert — previous selection is gone, replaced wholesale
    expect(store.getState().ui.selectedSources).toEqual([
      repositoryId('vercel-labs/skills'),
      repositoryId('pbakaus/impeccable'),
    ])
  })

  test('clearSelectedSources empties the include-filter back to show-all', async () => {
    // Arrange
    const store = await createTestStore()
    const { setSelectedSources, clearSelectedSources } =
      await import('./uiSlice')
    store.dispatch(setSelectedSources([repositoryId('vercel-labs/skills')]))

    // Act
    store.dispatch(clearSelectedSources())

    // Assert
    expect(store.getState().ui.selectedSources).toEqual([])
  })

  test('drops a ticked repo that no longer backs any skill after a refetch', async () => {
    // The prune guards against a refetch (delete/sync/refresh) leaving a ticked
    // repo that the new inventory no longer contains. Arrange — two ticked.
    const store = await createTestStore()
    const { setSelectedSources } = await import('./uiSlice')
    const { fetchSkills } = await import('./skillsSlice')
    store.dispatch(
      setSelectedSources([
        repositoryId('vercel-labs/skills'),
        repositoryId('stale/removed-repo'),
      ]),
    )

    // Act — the reload only carries vercel-labs/skills
    store.dispatch(
      fetchSkills.fulfilled(
        [skillWithSource('task', 'vercel-labs/skills')],
        'req-prune',
      ),
    )

    // Assert — the orphaned id is pruned, the still-backed id survives
    expect(store.getState().ui.selectedSources).toEqual([
      repositoryId('vercel-labs/skills'),
    ])
  })

  describe('uiSlice repository filter actions', () => {
    const A = repositoryId('a/one')
    const B = repositoryId('b/two')
    interface FilterState {
      mode: SourceFilterMode
      ticks: SourceKey[]
    }

    test.each<{
      name: string
      before: FilterState
      action: UnknownAction
      after: FilterState
    }>([
      {
        name: 'picking Exclude keeps the ticks',
        before: { mode: 'include', ticks: [A, 'Local'] },
        action: setSourceFilterMode('exclude'),
        after: { mode: 'exclude', ticks: [A, 'Local'] },
      },
      {
        name: 'ticking Local keeps the mode',
        before: { mode: 'exclude', ticks: [A] },
        action: toggleSource('Local'),
        after: { mode: 'exclude', ticks: [A, 'Local'] },
      },
      {
        name: 'unticking the last source keeps the mode',
        before: { mode: 'exclude', ticks: ['Local'] },
        action: toggleSource('Local'),
        after: { mode: 'exclude', ticks: [] },
      },
      {
        name: 'clearing an exclusion goes back to Include',
        before: { mode: 'exclude', ticks: [A, 'Local'] },
        action: clearSelectedSources(),
        after: { mode: 'include', ticks: [] },
      },
      {
        name: 'a click on an excluded repository shows only that repository',
        before: { mode: 'exclude', ticks: [A, B] },
        action: showOnlySource(A),
        after: { mode: 'include', ticks: [A] },
      },
      {
        name: 'an Option-click in Exclude adds to the excluded repositories',
        before: { mode: 'exclude', ticks: [A] },
        action: excludeSource(B),
        after: { mode: 'exclude', ticks: [A, B] },
      },
      {
        name: 'an Option-click on an excluded repository changes nothing',
        before: { mode: 'exclude', ticks: [A] },
        action: excludeSource(A),
        after: { mode: 'exclude', ticks: [A] },
      },
      {
        name: 'an Option-click in Include with other ticks unticks that repository',
        before: { mode: 'include', ticks: [A, B] },
        action: excludeSource(A),
        after: { mode: 'include', ticks: [B] },
      },
      {
        name: 'an Option-click on an unticked repository in Include changes nothing',
        before: { mode: 'include', ticks: [B] },
        action: excludeSource(A),
        after: { mode: 'include', ticks: [B] },
      },
      {
        name: 'an Option-click with no ticks starts an exclusion',
        before: { mode: 'include', ticks: [] },
        action: excludeSource(A),
        after: { mode: 'exclude', ticks: [A] },
      },
      {
        name: 'an Option-click on the only included repository excludes it',
        before: { mode: 'include', ticks: [A] },
        action: excludeSource(A),
        after: { mode: 'exclude', ticks: [A] },
      },
    ])('$name', async ({ before, action, after }) => {
      // Arrange
      const store = await createTestStore()
      store.dispatch(setSourceFilterMode(before.mode))
      store.dispatch(setSelectedSources(before.ticks))

      // Act
      store.dispatch(action)

      // Assert
      const { sourceFilterMode, selectedSources } = store.getState().ui
      expect({ mode: sourceFilterMode, ticks: selectedSources }).toEqual(after)
    })

    test('a refresh keeps the Local tick while a skill has no repository', async () => {
      // Arrange
      const store = await createTestStore()
      const { setSelectedSources } = await import('./uiSlice')
      const { fetchSkills } = await import('./skillsSlice')
      store.dispatch(setSelectedSources(['Local', A]))

      // Act
      store.dispatch(
        fetchSkills.fulfilled(
          [{ ...skillWithSource('handmade', 'a/one'), source: undefined }],
          'req-local',
        ),
      )

      // Assert — a/one backs no skill any more
      expect(store.getState().ui.selectedSources).toEqual(['Local'])
    })

    test('a refresh that drops the last excluded source leaves the mode on Exclude', async () => {
      // Arrange
      const store = await createTestStore()
      const { setSelectedSources, setSourceFilterMode } =
        await import('./uiSlice')
      const { fetchSkills } = await import('./skillsSlice')
      store.dispatch(setSourceFilterMode('exclude'))
      store.dispatch(setSelectedSources(['Local']))

      // Act — every skill has a repository now
      store.dispatch(
        fetchSkills.fulfilled([skillWithSource('task', 'a/one')], 'req-mode'),
      )

      // Assert
      expect(store.getState().ui.selectedSources).toEqual([])
      expect(store.getState().ui.sourceFilterMode).toBe('exclude')
    })
  })
})

describe('getAvailableExcludeTypes offered subtractions per include mode', () => {
  test('offers G-Stack, orphan, and unique as valid excludes while including symlinked skills', async () => {
    // Arrange
    const { getAvailableExcludeTypes } = await import('./uiSlice')

    // Act
    const offered = getAvailableExcludeTypes('symlinked')

    // Assert
    expect(offered).toEqual(['gstack', 'orphan', 'unique'])
  })

  test('offers symlinked, local, and G-Stack — but not orphan — as excludes while including unique skills', async () => {
    // Arrange
    const { getAvailableExcludeTypes } = await import('./uiSlice')

    // Act
    const offered = getAvailableExcludeTypes('unique')

    // Assert — orphan omitted: an orphan skill has no valid slots, so it can
    // never also be unique (orphan ∩ unique = ∅).
    expect(offered).toEqual(['symlinked', 'local', 'gstack'])
  })

  test('offers G-Stack and unique as the valid excludes while including local skills', async () => {
    // Arrange
    const { getAvailableExcludeTypes } = await import('./uiSlice')

    // Act
    const offered = getAvailableExcludeTypes('local')

    // Assert
    expect(offered).toEqual(['gstack', 'unique'])
  })

  test('does NOT offer unique as an exclude while including orphan skills (orphans are never unique)', async () => {
    // Arrange
    const { getAvailableExcludeTypes } = await import('./uiSlice')

    // Act
    const offered = getAvailableExcludeTypes('orphan')

    // Assert — unchanged from before unique existed; guards orphan ∩ unique = ∅.
    expect(offered).toEqual(['gstack'])
  })

  test('lets the user exclude orphan skills while the symlinked include mode is active', async () => {
    // Arrange
    const store = await createTestStore()
    const { setSkillTypeFilter, toggleExcludedSkillTypeFilter } =
      await import('./uiSlice')
    store.dispatch(setSkillTypeFilter('symlinked'))

    // Act
    store.dispatch(toggleExcludedSkillTypeFilter('orphan'))

    // Assert
    expect(store.getState().ui.excludedSkillTypeFilters).toEqual(['orphan'])
  })

  test('lets the user exclude unique skills while the local include mode is active', async () => {
    // Arrange
    const store = await createTestStore()
    const { setSkillTypeFilter, toggleExcludedSkillTypeFilter } =
      await import('./uiSlice')
    store.dispatch(setSkillTypeFilter('local'))

    // Act
    store.dispatch(toggleExcludedSkillTypeFilter('unique'))

    // Assert
    expect(store.getState().ui.excludedSkillTypeFilters).toEqual(['unique'])
  })

  test('refuses to exclude unique while the orphan include mode is active', async () => {
    // Arrange
    const store = await createTestStore()
    const { setSkillTypeFilter, toggleExcludedSkillTypeFilter } =
      await import('./uiSlice')
    store.dispatch(setSkillTypeFilter('orphan'))

    // Act — orphan ∩ unique = ∅, so excluding unique here must be a no-op.
    store.dispatch(toggleExcludedSkillTypeFilter('unique'))

    // Assert
    expect(store.getState().ui.excludedSkillTypeFilters).toEqual([])
  })

  test('drops a now-invalid unique exclude when the include filter narrows to orphan', async () => {
    // Arrange — exclude unique under the permissive "all" include, then narrow.
    const store = await createTestStore()
    const { setSkillTypeFilter, toggleExcludedSkillTypeFilter } =
      await import('./uiSlice')
    store.dispatch(toggleExcludedSkillTypeFilter('unique'))

    // Act — narrowing to orphan must prune unique (unavailable for orphan).
    store.dispatch(setSkillTypeFilter('orphan'))

    // Assert
    expect(store.getState().ui.excludedSkillTypeFilters).toEqual([])
  })

  test('accepts unique as the active include filter', async () => {
    // Arrange
    const store = await createTestStore()
    const { setSkillTypeFilter } = await import('./uiSlice')

    // Act
    store.dispatch(setSkillTypeFilter('unique'))

    // Assert
    expect(store.getState().ui.skillTypeFilter).toBe('unique')
  })
})

describe('uiSlice search box', () => {
  test('matches skills against the typed search query', async () => {
    // Arrange
    const store = await createTestStore()
    const { setSearchQuery } = await import('./uiSlice')

    // Act
    store.dispatch(setSearchQuery(toSearchQuery('browser')))

    // Assert
    expect(store.getState().ui.searchQuery).toBe('browser')
  })
})

describe('uiSlice sort order', () => {
  test('starts sorted A to Z', async () => {
    // Arrange
    const store = await createTestStore()

    // Act
    const sortOrder = store.getState().ui.sortOrder

    // Assert
    expect(sortOrder).toBe('asc')
  })

  test('flips the skill list to Z to A when the user toggles the sort control', async () => {
    // Arrange
    const store = await createTestStore()
    const { toggleSortOrder } = await import('./uiSlice')

    // Act
    store.dispatch(toggleSortOrder())

    // Assert
    expect(store.getState().ui.sortOrder).toBe('desc')
  })

  test('flips the skill list back to A to Z when the user toggles the sort control again', async () => {
    // Arrange
    const store = await createTestStore()
    const { toggleSortOrder } = await import('./uiSlice')
    store.dispatch(toggleSortOrder())

    // Act
    store.dispatch(toggleSortOrder())

    // Assert
    expect(store.getState().ui.sortOrder).toBe('asc')
  })
})

describe('uiSlice clear-all excluded skill types', () => {
  test('removes every active skill-type exclude in one action', async () => {
    // Arrange — exclude two types under the default "all" include mode
    const store = await createTestStore()
    const { toggleExcludedSkillTypeFilter, clearExcludedSkillTypeFilters } =
      await import('./uiSlice')
    store.dispatch(toggleExcludedSkillTypeFilter('local'))
    store.dispatch(toggleExcludedSkillTypeFilter('gstack'))
    expect(store.getState().ui.excludedSkillTypeFilters).toEqual([
      'local',
      'gstack',
    ])

    // Act
    store.dispatch(clearExcludedSkillTypeFilters())

    // Assert
    expect(store.getState().ui.excludedSkillTypeFilters).toEqual([])
  })
})

describe('uiSlice bulk confirm dialog', () => {
  test('closes the bulk confirm dialog when the user cancels or confirms', async () => {
    // Arrange — open the dialog with a pending delete payload
    const store = await createTestStore()
    const { setBulkConfirm, clearBulkConfirm } = await import('./uiSlice')
    store.dispatch(
      setBulkConfirm({
        kind: 'delete',
        origin: 'selection',
        skillNames: [toSkillName('task')],
        agentId: null,
        agentName: null,
        sourceSummary: null,
        deleteTargets: [deleteTarget(toSkillName('task'))],
        orphanRecords: [],
        staleDeleteErrors: [],
        orphanErrors: [],
        protectedErrors: [],
        protectedPaths: [],
      }),
    )
    expect(store.getState().ui.bulkConfirm).not.toBeNull()

    // Act
    store.dispatch(clearBulkConfirm())

    // Assert
    expect(store.getState().ui.bulkConfirm).toBeNull()
  })

  test('closes an open bulk Delete confirmation when a skills refresh fails', async () => {
    // Arrange — the Delete confirmation is open when the list refreshes
    const store = await createCombinedStore()
    const { setBulkConfirm } = await import('./uiSlice')
    const { fetchSkills } = await import('./skillsSlice')
    store.dispatch(
      setBulkConfirm({
        kind: 'delete',
        origin: 'selection',
        skillNames: [toSkillName('task')],
        agentId: null,
        agentName: null,
        sourceSummary: null,
        deleteTargets: [deleteTarget(toSkillName('task'))],
        orphanRecords: [],
        staleDeleteErrors: [],
        orphanErrors: [],
        protectedErrors: [],
        protectedPaths: [],
      }),
    )
    expect(store.getState().ui.bulkConfirm).not.toBeNull()

    // Act — the refresh rejects, so the list draws only its error text
    store.dispatch(fetchSkills.pending('refresh-failed'))
    store.dispatch(
      fetchSkills.rejected(new Error('disk read failed'), 'refresh-failed'),
    )

    // Assert — no confirmation can act on rows the error screen hides
    expect(store.getState().ui.bulkConfirm).toBeNull()
  })
})

describe('uiSlice per-agent cleanup dialog', () => {
  test('targets an agent for the per-agent cleanup dialog', async () => {
    // Arrange
    const store = await createTestStore()
    const { setCleanupAgentTarget } = await import('./uiSlice')

    // Act
    store.dispatch(setCleanupAgentTarget('cursor'))

    // Assert
    expect(store.getState().ui.cleanupAgentTarget).toBe('cursor')
  })

  test('closes the per-agent cleanup dialog and discards its scoped sync preview', async () => {
    // Arrange — open the dialog with an agent target and a scoped preview present
    const store = await createTestStore()
    const { setCleanupAgentTarget, fetchSyncPreview, clearCleanupAgentTarget } =
      await import('./uiSlice')
    mockSyncPreview.mockResolvedValue({
      ...previewWithConflicts,
      forAgent: 'cursor',
    })
    store.dispatch(setCleanupAgentTarget('cursor'))
    await store.dispatch(fetchSyncPreview({ agentId: 'cursor' }))
    expect(store.getState().ui.cleanupAgentTarget).toBe('cursor')
    expect(store.getState().ui.syncPreview).not.toBeNull()

    // Act
    store.dispatch(clearCleanupAgentTarget())

    // Assert — both the target and the stale scoped preview are cleared
    expect(store.getState().ui.cleanupAgentTarget).toBeNull()
    expect(store.getState().ui.syncPreview).toBeNull()
  })
})

describe('uiSlice source stats refresh', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  /** Sample source-directory stats for the refresh thunk */
  const sampleStats = {
    path: toAbsolutePath('/Users/me/.agents/skills'),
    skillCount: toSkillCount(15),
    totalSize: toHumanFileSize('2.4 MB'),
    lastModified: toIsoTimestamp('2026-04-10T08:00:00.000Z'),
    skillLockPath: null,
  } satisfies SourceStats

  test('spins the Refresh button while the source-stats request is in flight', async () => {
    // Arrange — keep the stats request pending so the spinner state is observable
    let resolve!: (value: SourceStats) => void
    mockGetStats.mockReturnValue(
      new Promise<SourceStats>((r) => {
        resolve = r
      }),
    )
    const store = await createTestStore()
    const { fetchSourceStats } = await import('./uiSlice')

    // Act
    const promise = store.dispatch(fetchSourceStats())

    // Assert
    expect(store.getState().ui.isRefreshing).toBe(true)

    resolve(sampleStats)
    await promise
  })

  test('shows the refreshed source stats and stops spinning once the request resolves', async () => {
    // Arrange
    mockGetStats.mockResolvedValue(sampleStats)
    const store = await createTestStore()
    const { fetchSourceStats } = await import('./uiSlice')

    // Act
    await store.dispatch(fetchSourceStats())

    // Assert
    const state = store.getState().ui
    expect(state.sourceStats).toEqual(sampleStats)
    expect(state.isRefreshing).toBe(false)
  })

  test('stops the Refresh spinner when the source-stats request fails', async () => {
    // Arrange
    mockGetStats.mockRejectedValue(new Error('Disk unreadable'))
    const store = await createTestStore()
    const { fetchSourceStats } = await import('./uiSlice')

    // Act
    await store.dispatch(fetchSourceStats())

    // Assert
    expect(store.getState().ui.isRefreshing).toBe(false)
  })
})

describe('uiSlice selectors read the live ui state', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  test('reads the typed query, sources, agent, and sort order back through their selectors', async () => {
    // Arrange — drive these fields into non-default values
    const store = await createTestStore()
    const {
      setSearchQuery,
      setSelectedSources,
      selectAgent,
      toggleSortOrder,
      setSkillTypeFilter,
      toggleExcludedSkillTypeFilter,
      selectSearchQuery,
      selectSelectedSources,
      selectSelectedAgentId,
      selectSortOrder,
      selectSkillTypeFilter,
      selectExcludedSkillTypeFilters,
    } = await import('./uiSlice')
    // Type filters persist across selectAgent, so dispatch order is free.
    store.dispatch(selectAgent('claude-code'))
    store.dispatch(setSearchQuery(toSearchQuery('browser')))
    store.dispatch(setSelectedSources([repositoryId('vercel-labs/skills')]))
    store.dispatch(toggleSortOrder())
    store.dispatch(setSkillTypeFilter('symlinked'))
    store.dispatch(toggleExcludedSkillTypeFilter('gstack'))

    // Cast the ui-only test store to RootState; selectors only read state.ui.
    const rootState = store.getState() as RootState

    // Act + Assert — each selector returns the stored value
    expect(selectSearchQuery(rootState)).toBe('browser')
    expect(selectSelectedSources(rootState)).toEqual([
      repositoryId('vercel-labs/skills'),
    ])
    expect(selectSelectedAgentId(rootState)).toBe('claude-code')
    expect(selectSortOrder(rootState)).toBe('desc')
    expect(selectSkillTypeFilter(rootState)).toBe('symlinked')
    expect(selectExcludedSkillTypeFilters(rootState)).toEqual(['gstack'])
  })

  test('reads the sync flags and result back through their selectors after a sync runs', async () => {
    // Arrange — execute a sync so isSyncing settles false and syncResult fills
    mockSyncExecute.mockResolvedValue({
      success: true,
      created: toSymlinkCount(2),
      skipped: toSymlinkCount(0),
      errors: [],
      details: [
        {
          skillName: toSkillName('s'),
          agentName: 'Claude Code',
          action: 'created',
        },
      ],
    } satisfies SyncExecuteResult)
    const store = await createTestStore()
    const { executeSyncAction, selectSyncPreview, selectSyncResult } =
      await import('./uiSlice')
    await store.dispatch(executeSyncAction({ agentId: 'claude-code' }))

    // Cast the ui-only test store to RootState; selectors only read state.ui.
    const rootState = store.getState() as RootState

    // Act + Assert
    expect(rootState.ui.isSyncing).toBe(false)
    expect(selectSyncPreview(rootState)).toBeNull()
    expect(selectSyncResult(rootState)).not.toBeNull()
  })

  test('reads the bookmark, bulk confirm, cleanup, and dialog surfaces back through their selectors', async () => {
    // Arrange — seed the foreground surfaces; order avoids the mutual-exclusion clears
    const store = await createTestStore()
    const {
      setSelectedBookmarkForDetail,
      setBulkConfirm,
      openSymlinkCleanupDialog,
      setCleanupAgentTarget,
      selectSelectedBookmarkName,
      selectBulkConfirm,
      selectCleanupAgentTarget,
      selectSymlinkCleanupDialogOpen,
    } = await import('./uiSlice')
    store.dispatch(setSelectedBookmarkForDetail(toSkillName('task')))
    store.dispatch(
      setBulkConfirm({
        kind: 'delete',
        origin: 'selection',
        skillNames: [toSkillName('task')],
        agentId: null,
        agentName: null,
        sourceSummary: null,
        deleteTargets: [deleteTarget(toSkillName('task'))],
        orphanRecords: [],
        staleDeleteErrors: [],
        orphanErrors: [],
        protectedErrors: [],
        protectedPaths: [],
      }),
    )
    // openSymlinkCleanupDialog clears cleanupAgentTarget, so set the target last.
    store.dispatch(openSymlinkCleanupDialog())
    store.dispatch(setCleanupAgentTarget('cursor'))

    // Cast the ui-only test store to RootState; selectors only read state.ui.
    const rootState = store.getState() as RootState

    // Act + Assert
    expect(selectSelectedBookmarkName(rootState)).not.toBeNull()
    expect(selectBulkConfirm(rootState)).not.toBeNull()
    expect(selectCleanupAgentTarget(rootState)).toBe('cursor')
    // setCleanupAgentTarget closes the dashboard dialog (one surface at a time).
    expect(selectSymlinkCleanupDialogOpen(rootState)).toBe(false)
  })
})

describe('Cleanup preview request ownership', () => {
  test('keeps the newest agent preview when an older agent response arrives last', async () => {
    // Arrange
    const store = await createTestStore()
    const { fetchSyncPreview } = await import('./uiSlice')
    let resolveOlder!: (value: SyncPreviewResult) => void
    const older = new Promise<SyncPreviewResult>((resolve) => {
      resolveOlder = resolve
    })
    mockSyncPreview
      .mockReturnValueOnce(older)
      .mockResolvedValueOnce({ ...previewWithoutConflicts, forAgent: 'cursor' })
    // Act
    const olderRequest = store.dispatch(
      fetchSyncPreview({ agentId: 'claude-code' }),
    )
    await store.dispatch(fetchSyncPreview({ agentId: 'cursor' }))
    resolveOlder({ ...previewWithoutConflicts, forAgent: 'claude-code' })
    await olderRequest
    // Assert
    expect(store.getState().ui.syncPreview?.forAgent).toBe('cursor')
    expect(store.getState().ui.isSyncing).toBe(false)
  })
  test('ignores an older failure after a newer agent preview succeeded', async () => {
    // Arrange
    const store = await createTestStore()
    const { fetchSyncPreview } = await import('./uiSlice')
    let rejectOlder!: (error: Error) => void
    const older = new Promise<SyncPreviewResult>((_, reject) => {
      rejectOlder = reject
    })
    mockSyncPreview
      .mockReturnValueOnce(older)
      .mockResolvedValueOnce({ ...previewWithoutConflicts, forAgent: 'cursor' })
    // Act
    const olderRequest = store.dispatch(
      fetchSyncPreview({ agentId: 'claude-code' }),
    )
    await store.dispatch(fetchSyncPreview({ agentId: 'cursor' }))
    rejectOlder(new Error('obsolete preview failed'))
    await olderRequest
    // Assert
    expect(store.getState().ui.syncPreview?.forAgent).toBe('cursor')
    expect(store.getState().ui.error).toBeNull()
    expect(store.getState().ui.isSyncing).toBe(false)
  })
})

test('closes the agent preview in the same update that publishes successful Cleanup results', async () => {
  // Arrange
  const store = await createTestStore()
  const { setCleanupAgentTarget, fetchSyncPreview, executeSyncAction } =
    await import('./uiSlice')
  store.dispatch(setCleanupAgentTarget('claude-code'))
  mockSyncPreview.mockResolvedValue(previewWithoutConflicts)
  mockSyncExecute.mockResolvedValue({
    success: true,
    created: toSymlinkCount(1),
    skipped: toSymlinkCount(0),
    errors: [],
    details: [],
  })
  await store.dispatch(fetchSyncPreview({ agentId: 'claude-code' }))
  const overlappingStates: boolean[] = []
  const unsubscribe = store.subscribe(() => {
    const ui = store.getState().ui
    overlappingStates.push(
      ui.syncResult !== null && ui.cleanupAgentTarget !== null,
    )
  })
  // Act
  await store.dispatch(executeSyncAction({ agentId: 'claude-code' }))
  unsubscribe()
  // Assert
  expect(overlappingStates).not.toContain(true)
  expect(store.getState().ui.cleanupAgentTarget).toBeNull()
  expect(store.getState().ui.syncResult?.created).toBe(1)
})
