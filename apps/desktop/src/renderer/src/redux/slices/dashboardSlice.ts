import type { PayloadAction } from '@reduxjs/toolkit'
import { createSlice } from '@reduxjs/toolkit'
import { match, P } from 'ts-pattern'

import type {
  DashboardPage,
  DashboardPageId,
  DashboardPageName,
  GridColumnSpan,
  GridColumnStart,
  GridRowSpan,
  GridRowStart,
  WidgetInstance,
  WidgetInstanceId,
  WidgetType,
} from '@/renderer/src/components/dashboard/types'
import {
  toGridColumnStart,
  toGridRowStart,
} from '@/renderer/src/components/dashboard/types'
import { findEmptySpot } from '@/renderer/src/components/dashboard/utils/findEmptySpot'
import {
  newDashboardPageId,
  newWidgetInstanceId,
} from '@/renderer/src/components/dashboard/utils/ids'
import { nextPageName } from '@/renderer/src/components/dashboard/utils/nextPageName'
import { buildDefaultDashboardPages } from '@/renderer/src/components/dashboard/utils/widgetPresets'
import { WIDGET_SIZES } from '@/renderer/src/components/dashboard/widgets/sizes'
import type { RootState } from '@/renderer/src/redux/store'

// ============================================================================
// State shape
// ----------------------------------------------------------------------------
// `pages` is the canonical user arrangement. `currentPageId` selects which
// page the canvas shows. `isEditMode` switches the UI from "view" (widgets
// display content only) to "edit" (headers get remove handles, grid becomes
// draggable/resizable, WidgetPicker can open).
// ============================================================================

/** Redux state for the dashboard canvas: the persisted page arrangement, the active page, edit-mode toggle, and the one-time banner dismissal. */
interface DashboardState {
  pages: DashboardPage[]
  currentPageId: DashboardPageId | null
  isEditMode: boolean
  /**
   * True once the user has dismissed the stale-lock announcement. Persisted,
   * because the banner only has to introduce the feature once, and the
   * HealthWidget row is the recurring surface after that.
   */
  lockPruneBannerDismissed: boolean
  /** True once defaults have been populated. Prevents re-seeding on every load. */
  initialized: boolean
}

/**
 * Layout payload emitted by React Grid Layout when the user drags or resizes widgets.
 * @example { i: 'w_abc', x: 0, y: 0, w: 6, h: 2 }
 */
interface DashboardLayoutItem {
  i: string
  x: GridColumnStart
  y: GridRowStart
  w: GridColumnSpan
  h: GridRowSpan
}

const initialState: DashboardState = {
  pages: [],
  currentPageId: null,
  isEditMode: false,
  lockPruneBannerDismissed: false,
  initialized: false,
}

/**
 * Lookup helper — finds the page a widget lives on by instance id.
 * @returns The page index, or -1 if not found.
 */
function findPageIndexByWidgetId(
  pages: readonly DashboardPage[],
  widgetId: WidgetInstanceId,
): number {
  return pages.findIndex((page) =>
    page.widgets.some((widget) => widget.id === widgetId),
  )
}

const dashboardSlice = createSlice({
  name: 'dashboard',
  initialState,
  reducers: {
    /**
     * Populate the default 2-page dashboard on first launch.
     * No-op if already initialized — subsequent calls are safe.
     */
    seedDefaultsIfEmpty: (state) => {
      // state.initialized is boolean.
      return match(state.initialized)
        .with(true, () => undefined)
        .with(false, () => {
          const pages = buildDefaultDashboardPages()
          state.pages = pages
          /* v8 ignore next -- pages[0] always exists with a valid id from buildDefaultDashboardPages (fixed 2-page preset); the ?? null fallback never fires */
          state.currentPageId = pages[0]?.id ?? null
          state.initialized = true
        })
        .exhaustive()
    },

    /**
     * Switch the active page (tab).
     * Ignored if the id isn't found — avoids landing on a stale page after
     * deletion.
     */
    setCurrentPage: (state, action: PayloadAction<DashboardPageId>) => {
      const exists = state.pages.some((page) => page.id === action.payload)
      // exists is boolean.
      match(exists)
        .with(true, () => {
          state.currentPageId = action.payload
        })
        .with(false, () => undefined)
        .exhaustive()
    },

    /** Toggle between view and edit mode. */
    toggleEditMode: (state) => {
      state.isEditMode = !state.isEditMode
    },

    /**
     * Persist the latest layout from react-grid-layout after a drag or resize.
     * Payload carries only the fields RGL knows about; we preserve the widget
     * type (it's not in the layout) by matching on id.
     */
    updateLayout: (
      state,
      action: PayloadAction<{
        pageId: DashboardPageId
        layout: readonly DashboardLayoutItem[]
      }>,
    ) => {
      const page = state.pages.find((p) => p.id === action.payload.pageId)
      // page is WritableNonArrayDraft | undefined.
      return match(page)
        .with(undefined, () => undefined)
        .with(P.nonNullable, (page) => {
          const byId = new Map(
            action.payload.layout.map((item) => [item.i, item]),
          )
          page.widgets = page.widgets.map((widget) => {
            const layoutItem = byId.get(widget.id)
            // layoutItem is DashboardLayoutItem | undefined.
            return match(layoutItem)
              .with(undefined, () => widget)
              .with(P.nonNullable, (layoutItem) => ({
                ...widget,
                x: layoutItem.x,
                y: layoutItem.y,
                w: layoutItem.w,
                h: layoutItem.h,
              }))
              .exhaustive()
          })
        })
        .exhaustive()
    },

    /**
     * Add a widget to the current page. If it doesn't fit (page full or
     * grid can't accommodate the size), a new page is created and the
     * widget lands at (0, 0) there.
     */
    addWidget: (state, action: PayloadAction<{ type: WidgetType }>) => {
      const sizes = WIDGET_SIZES[action.payload.type]

      const currentPage =
        state.pages.find((page) => page.id === state.currentPageId) ??
        state.pages[0]

      /* v8 ignore next 3 -- addWidget only dispatches from WidgetPicker, which mounts inside the already-seeded canvas, so currentPage (find ?? pages[0]) is always truthy; the `: null` arm is unreachable in normal app flow */
      const spot = currentPage
        ? findEmptySpot(currentPage.widgets, sizes.defaultSize)
        : null

      const newWidget: WidgetInstance = {
        id: newWidgetInstanceId(),
        type: action.payload.type,
        x: toGridColumnStart(spot?.x ?? 0),
        y: toGridRowStart(spot?.y ?? 0),
        w: sizes.defaultSize.w,
        h: sizes.defaultSize.h,
      }

      if (currentPage && spot) {
        currentPage.widgets.push(newWidget)
        return
      }

      // Overflow: create a new page and drop the widget at the origin.
      const overflowPage: DashboardPage = {
        id: newDashboardPageId(),
        name: nextPageName(state.pages),
        widgets: [newWidget],
      }
      state.pages.push(overflowPage)
      state.currentPageId = overflowPage.id
    },

    /**
     * Remove a widget by id. If removing it leaves the page empty and there
     * are other pages, the empty page is also removed and the view jumps to
     * the previous page. If it's the last page, the page stays (empty) so
     * the user can re-add something.
     */
    removeWidget: (state, action: PayloadAction<WidgetInstanceId>) => {
      const pageIndex = findPageIndexByWidgetId(state.pages, action.payload)
      if (pageIndex < 0) return

      const page = state.pages[pageIndex]
      page.widgets = page.widgets.filter(
        (widget) => widget.id !== action.payload,
      )

      if (page.widgets.length === 0 && state.pages.length > 1) {
        state.pages.splice(pageIndex, 1)
        /* v8 ignore start -- this block only runs after the length>1 guard plus one splice leaves >=1 page, so the indexed access always returns a DashboardPage; both the `?? state.pages[0]` and the `?? null` fallbacks are unreachable */
        const nextPage =
          state.pages[Math.max(0, pageIndex - 1)] ?? state.pages[0]
        state.currentPageId = nextPage?.id ?? null
        /* v8 ignore stop */
      }
    },

    /**
     * Create a new empty page and switch to it. User-driven — auto-overflow
     * uses `addWidget`'s fallback path instead.
     */
    addPage: (
      state,
      action: PayloadAction<{ name?: DashboardPageName } | undefined>,
    ) => {
      const newPage: DashboardPage = {
        id: newDashboardPageId(),
        name: action.payload?.name ?? nextPageName(state.pages),
        widgets: [],
      }
      state.pages.push(newPage)
      state.currentPageId = newPage.id
    },

    /**
     * Rename a page. No-op if the id isn't found.
     */
    renamePage: (
      state,
      action: PayloadAction<{
        pageId: DashboardPageId
        name: DashboardPageName
      }>,
    ) => {
      const page = state.pages.find((p) => p.id === action.payload.pageId)
      // page is WritableNonArrayDraft | undefined.
      match(page)
        .with(P.nonNullable, (page) => {
          page.name = action.payload.name
        })
        .with(undefined, () => undefined)
        .exhaustive()
    },

    /**
     * Remove a page entirely (all widgets on it are lost). The last remaining
     * page is protected — dashboards always have at least one.
     */
    removePage: (state, action: PayloadAction<DashboardPageId>) => {
      if (state.pages.length <= 1) return
      const pageIndex = state.pages.findIndex(
        (page) => page.id === action.payload,
      )
      if (pageIndex < 0) return
      state.pages.splice(pageIndex, 1)
      if (state.currentPageId === action.payload) {
        /* v8 ignore start -- this block only runs after the length>1 guard plus one splice leaves >=1 page, so the indexed access always returns a DashboardPage; both the `?? state.pages[0]` and the `?? null` fallbacks are unreachable */
        const nextPage =
          state.pages[Math.max(0, pageIndex - 1)] ?? state.pages[0]
        state.currentPageId = nextPage?.id ?? null
        /* v8 ignore stop */
      }
    },

    /** Hide the stale-lock announcement permanently (user clicked Dismiss). */
    dismissLockPruneBanner: (state) => {
      state.lockPruneBannerDismissed = true
    },

    /** Reset every arrangement back to the default preset. */
    resetToDefaults: (state) => {
      const pages = buildDefaultDashboardPages()
      state.pages = pages
      /* v8 ignore next -- pages[0] always exists with a valid id from buildDefaultDashboardPages (fixed 2-page preset); the ?? null fallback never fires */
      state.currentPageId = pages[0]?.id ?? null
      state.isEditMode = false
      state.initialized = true
      // The banner dismissal is kept on purpose — reset layout, not user settings.
    },
  },
})

export const {
  seedDefaultsIfEmpty,
  setCurrentPage,
  toggleEditMode,
  updateLayout,
  addWidget,
  removeWidget,
  addPage,
  renamePage,
  removePage,
  dismissLockPruneBanner,
  resetToDefaults,
} = dashboardSlice.actions

export default dashboardSlice.reducer

// ============================================================================
// Selectors
// ----------------------------------------------------------------------------
// `Pick<RootState, 'dashboard'>` allows unit-testing selectors against a
// minimal store (matching the pattern in bookmarkSlice).
// ============================================================================

type DashboardSelectorState = Pick<RootState, 'dashboard'>

export const selectDashboardPages = (
  state: DashboardSelectorState,
): DashboardPage[] => state.dashboard.pages

export const selectCurrentPageId = (
  state: DashboardSelectorState,
): DashboardPageId | null => state.dashboard.currentPageId

export const selectCurrentPage = (
  state: DashboardSelectorState,
): DashboardPage | null => {
  const { pages, currentPageId } = state.dashboard
  if (!currentPageId) return pages[0] ?? null
  return pages.find((page) => page.id === currentPageId) ?? pages[0] ?? null
}

export const selectIsEditMode = (state: DashboardSelectorState): boolean =>
  state.dashboard.isEditMode

export const selectIsInitialized = (state: DashboardSelectorState): boolean =>
  state.dashboard.initialized

export const selectLockPruneBannerDismissed = (
  state: DashboardSelectorState,
): boolean => state.dashboard.lockPruneBannerDismissed
