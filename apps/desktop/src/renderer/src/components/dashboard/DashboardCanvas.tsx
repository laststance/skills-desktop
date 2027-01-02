import type React from 'react'
import { useState } from 'react'
import ReactGridLayout, {
  useContainerWidth,
  type EventCallback,
  type GridLayoutProps,
} from 'react-grid-layout'
import { match, P } from 'ts-pattern'

import { useCycleEffect } from '@/renderer/src/hooks/useCycleEffect'
import { useInitialEffect } from '@/renderer/src/hooks/useInitialEffect'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  seedDefaultsIfEmpty,
  selectCurrentPage,
  selectIsEditMode,
  selectIsInitialized,
  updateLayout,
} from '@/renderer/src/redux/slices/dashboardSlice'
import { fetchStaleLockEntries } from '@/renderer/src/redux/slices/skillLockSlice'

import { DashboardEditToolbar } from './DashboardEditToolbar'
import { DashboardPageTabs } from './DashboardPageTabs'
import { LockPruneBanner } from './LockPruneBanner'
import {
  toGridColumnStart,
  toGridRowStart,
  type DashboardPageId,
  type WidgetInstance,
} from './types'
import { useDashboardKeyboardShortcuts } from './useDashboardKeyboardShortcuts'
import {
  GRID_CELL_PX,
  GRID_COLS,
  GRID_GAP_PX,
  GRID_PADDING_PX,
  WIDGET_DRAG_HANDLE_CLASS,
} from './utils/gridConstants'
import {
  closeGaps,
  getShownLayout,
  moveWidget,
  resizeWidget,
} from './utils/widgetLayout'
import { WidgetResizeHandle } from './WidgetResizeHandle'
import { getWidgetDefinition } from './widgets/registry'
import { WidgetShell } from './WidgetShell'

// Styles — required for react-grid-layout to position items correctly.
import 'react-grid-layout/css/styles.css'

/**
 * Dashboard root — the right-pane content shown when no skill is selected.
 *
 * Layout: [PageTabs] [EditToolbar] / [ReactGridLayout with WidgetShells].
 *
 * Seeds default pages on first mount (idempotent), then reads everything
 * from Redux so react-grid-layout stays pure-view.
 */
export const DashboardCanvas = function DashboardCanvas(): React.ReactElement {
  const dispatch = useAppDispatch()
  const currentPage = useAppSelector(selectCurrentPage)
  const isInitialized = useAppSelector(selectIsInitialized)
  const isEditMode = useAppSelector(selectIsEditMode)

  // Seed the default pages on first render. The reducer guards against
  // re-seeding (`initialized` flag), so calling this repeatedly is free.
  useCycleEffect(() => {
    if (!isInitialized) dispatch(seedDefaultsIfEmpty())
  }, [dispatch, isInitialized])

  // ⌘E toggle + ⌘1-9 page switch. Registered as long as the canvas is
  // mounted so the shortcuts work even when the user's focus is elsewhere
  // on the right pane.
  useDashboardKeyboardShortcuts()

  // First stale-lock scan. Subsequent refreshes ride along with every mutation
  // via `refreshAllData`, so the count never drifts from what is on disk.
  useInitialEffect(() => {
    dispatch(fetchStaleLockEntries())
  })

  // No widget before the first measurement: it would glide from a place it never had.
  const { width: measuredWidth, containerRef } = useContainerWidth({
    initialWidth: 0,
  })
  // A hidden Inspector measures 0px, also for a moment while it comes back.
  // Unmounting the grid then would lose the Dashboard's scroll position.
  const [width, setWidth] = useState(measuredWidth)
  if (measuredWidth > 0 && measuredWidth !== width) setWidth(measuredWidth)

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <DashboardPageTabs />
      <DashboardEditToolbar />
      {/* The width comes from around the scroll area. Inside, the scrollbar takes 8px:
          widgets that no longer fit would go below each other, which can hide or show
          the scrollbar again. It fits into the 12px beside the widgets. */}
      <div ref={containerRef} className="flex-1 min-h-0">
        {/* Never sideways: while the Inspector gets narrower, a wide widget takes 200ms
            to follow, and a scrollbar would flash below it. */}
        <div
          data-dashboard-scroll
          className="h-full overflow-x-hidden overflow-y-auto"
        >
          <div className="px-4 pt-1 empty:hidden">
            <LockPruneBanner />
          </div>
          {
            // currentPage is DashboardPage | null.
            match(currentPage)
              .with(
                P.nonNullable,
                (currentPage) =>
                  width > 0 && (
                    <DashboardGrid
                      pageId={currentPage.id}
                      widgets={currentPage.widgets}
                      isEditMode={isEditMode}
                      width={width}
                    />
                  ),
              )
              .with(null, () => null)
              .exhaustive()
          }
        </div>
      </div>
    </div>
  )
}

// ----------------------------------------------------------------------------
// Grid
// ----------------------------------------------------------------------------

const NO_LIBRARY_RESIZE = { enabled: false }

/** A dragged widget stays inside the six saved columns and inside the Inspector. */
const DRAG_LIMITS: GridLayoutProps['constraints'] = [
  {
    name: 'savedColumns',
    constrainPosition: ({ w }, x, y, { cols }) => ({
      x: Math.max(0, Math.min(x, Math.floor(Math.min(cols, GRID_COLS) - w))),
      y: Math.max(0, y),
    }),
  },
]

interface DashboardGridProps {
  pageId: DashboardPageId
  widgets: readonly WidgetInstance[]
  isEditMode: boolean
  /** Width of the Dashboard in pixels, with the scrollbar. */
  width: number
}

const DashboardGrid = function DashboardGrid({
  pageId,
  widgets,
  isEditMode,
  width,
}: DashboardGridProps): React.ReactElement {
  const dispatch = useAppDispatch()

  // Saved state can hold a widget type that the app no longer has. It gets no place.
  const knownWidgets = widgets.flatMap((widget) => {
    const definition = getWidgetDefinition(widget.type)
    return definition ? [{ widget, definition }] : []
  })
  const savedWidgets = knownWidgets.map(({ widget }) => widget)
  const innerWidthPx = width - 2 * GRID_PADDING_PX
  const shown = getShownLayout(savedWidgets, innerWidthPx)

  const save = (next: readonly WidgetInstance[]): void => {
    dispatch(
      updateLayout({
        pageId,
        layout: next.map(({ id, x, y, w, h }) => ({ i: id, x, y, w, h })),
      }),
    )
  }

  // Adding looks for a free spot in the saved layout, so a gap must not stay in it:
  // after a widget left, or when an update of the app took one away.
  const closedWidgets = closeGaps(savedWidgets)
  const hasGap = closedWidgets.some((closed) =>
    savedWidgets.some(
      ({ id, x, y, w }) =>
        id === closed.id &&
        (x !== closed.x || y !== closed.y || w !== closed.w),
    ),
  )
  useCycleEffect(() => {
    if (hasGap) save(closedWidgets)
  }, [hasGap, pageId])

  const handleDragStop: EventCallback = (layout, _before, moved) => {
    if (!moved) return
    const dropped = layout.map(({ i, x, y }) => ({
      i,
      x: toGridColumnStart(x),
      y: toGridRowStart(y),
    }))
    save(moveWidget(savedWidgets, dropped, moved.i, innerWidthPx))
  }

  const gridConfig = {
    cols: shown.columns,
    rowHeight: GRID_CELL_PX,
    margin: [GRID_GAP_PX, GRID_GAP_PX],
    containerPadding: [GRID_PADDING_PX, GRID_PADDING_PX],
  } as const

  const dragConfig = {
    enabled: isEditMode,
    handle: `.${WIDGET_DRAG_HANDLE_CLASS}`,
  }

  return (
    <ReactGridLayout
      layout={shown.widgets.map(({ id, x, y, w, h }) => ({
        i: id,
        x,
        y,
        w,
        h,
      }))}
      width={width}
      gridConfig={gridConfig}
      dragConfig={dragConfig}
      // {@link WidgetResizeHandle} resizes: the handle of the library works in whole
      // columns, and the one at the edge of the Inspector is only a part of one.
      resizeConfig={NO_LIBRARY_RESIZE}
      constraints={DRAG_LIMITS}
      onDragStop={handleDragStop}
    >
      {knownWidgets.map(({ widget, definition }) => (
        <div key={widget.id}>
          <WidgetShell instance={widget} definition={definition} />
          {isEditMode && (
            <WidgetResizeHandle
              widget={widget}
              definition={definition}
              innerWidthPx={innerWidthPx}
              onResize={(size) => {
                save(resizeWidget(savedWidgets, widget.id, size))
              }}
            />
          )}
        </div>
      ))}
    </ReactGridLayout>
  )
}
