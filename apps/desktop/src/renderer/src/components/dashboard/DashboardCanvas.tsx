import type React from 'react'
import { useState } from 'react'
import ReactGridLayout, {
  useContainerWidth,
  type Layout,
} from 'react-grid-layout'
import { match, P } from 'ts-pattern'

import {
  toGridColumnSpan,
  toGridColumnStart,
  toGridRowSpan,
  toGridRowStart,
} from '@/renderer/src/components/dashboard/types'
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
import type { DashboardPageId, WidgetInstance } from './types'
import { useDashboardKeyboardShortcuts } from './useDashboardKeyboardShortcuts'
import {
  GRID_COLS,
  GRID_CONTAINER_PADDING_PX,
  GRID_MARGIN_PX,
  GRID_ROW_HEIGHT_PX,
  WIDGET_DRAG_HANDLE_CLASS,
} from './utils/gridConstants'
import { getWidgetDefinition } from './widgets/registry'
import { WidgetShell } from './WidgetShell'

// Styles — required for react-grid-layout to position items correctly.
// RGL v2 bundles react-resizable CSS, so a single import covers both the
// grid positioning and the resize handle glyph.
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
    // isInitialized is boolean.
    match(isInitialized)
      .with(false, () => {
        dispatch(seedDefaultsIfEmpty())
      })
      .with(true, () => undefined)
      .exhaustive()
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

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <DashboardPageTabs />
      <DashboardEditToolbar />
      <div className="flex-1 min-h-0 overflow-auto">
        <div className="px-4 pt-1 empty:hidden">
          <LockPruneBanner />
        </div>
        {
          // currentPage is DashboardPage | null.
          match(currentPage)
            .with(P.nonNullable, (currentPage) => (
              <DashboardGrid
                pageId={currentPage.id}
                widgets={currentPage.widgets}
                isEditMode={isEditMode}
              />
            ))
            .with(null, () => null)
            .exhaustive()
        }
      </div>
    </div>
  )
}

// ----------------------------------------------------------------------------
// Grid — inner component so the useContainerWidth hook can observe the scroll
// area ref directly and re-render on resize without shaking the parent.
// ----------------------------------------------------------------------------

interface DashboardGridProps {
  pageId: DashboardPageId
  widgets: readonly WidgetInstance[]
  isEditMode: boolean
}

const DashboardGrid = function DashboardGrid({
  pageId,
  widgets,
  isEditMode,
}: DashboardGridProps): React.ReactElement {
  const dispatch = useAppDispatch()
  const { width: measuredWidth, containerRef, mounted } = useContainerWidth()
  // A hidden Inspector measures 0px, also for a moment while it comes back.
  // Unmounting the grid then would lose the Dashboard's scroll position.
  const [width, setWidth] = useState(measuredWidth)
  if (measuredWidth > 0 && measuredWidth !== width) setWidth(measuredWidth)

  // Shape widgets → RGL layout. `i` must equal the child's `key`, and we
  // carry over min sizes from the registry so RGL enforces them on resize.
  const layout = widgets.map((widget) => {
    const def = getWidgetDefinition(widget.type)
    return {
      i: widget.id,
      x: toGridColumnStart(widget.x),
      y: toGridRowStart(widget.y),
      w: widget.w,
      h: widget.h,
      minW: def?.minSize.w ?? 1,
      minH: def?.minSize.h ?? 1,
    }
  })

  const handleLayoutChange = (next: Layout): void => {
    dispatch(
      updateLayout({
        pageId,
        layout: next.map((item) => ({
          i: item.i,
          x: toGridColumnStart(item.x),
          y: toGridRowStart(item.y),
          w: toGridColumnSpan(item.w),
          h: toGridRowSpan(item.h),
        })),
      }),
    )
  }

  const gridConfig = {
    cols: GRID_COLS,
    rowHeight: GRID_ROW_HEIGHT_PX,
    margin: GRID_MARGIN_PX,
    containerPadding: GRID_CONTAINER_PADDING_PX,
  }

  const dragConfig = {
    enabled: isEditMode,
    handle: `.${WIDGET_DRAG_HANDLE_CLASS}`,
  }

  const resizeConfig = {
    enabled: isEditMode,
    handles: ['se'] as const,
  }

  return (
    <div ref={containerRef} className="h-full w-full">
      {mounted && (
        <ReactGridLayout
          layout={layout}
          width={width}
          gridConfig={gridConfig}
          dragConfig={dragConfig}
          resizeConfig={resizeConfig}
          onLayoutChange={handleLayoutChange}
        >
          {widgets.map((widget) => {
            const def = getWidgetDefinition(widget.type)
            // def is WidgetDefinition | undefined.
            return match(def)
              .with(undefined, () => null)
              .with(P.nonNullable, (def) => {
                // defensive: persisted state may reference removed types
                return (
                  <div key={widget.id}>
                    <WidgetShell instance={widget} definition={def} />
                  </div>
                )
              })
              .exhaustive()
          })}
        </ReactGridLayout>
      )}
    </div>
  )
}
