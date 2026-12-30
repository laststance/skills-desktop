import type React from 'react'
import { useLayoutEffect, useState } from 'react'
import {
  type Layout,
  type LayoutChangedMeta,
  type PanelImperativeHandle,
  usePanelRef,
} from 'react-resizable-panels'
import { match, P } from 'ts-pattern'

import { useCycleEffect } from '@/renderer/src/hooks/useCycleEffect'
import { useElementSize } from '@/renderer/src/hooks/useElementSize'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  selectIsInspectorOpen,
  setSidebarWidthPx,
} from '@/renderer/src/redux/slices/rendererPreferencesSlice'
import {
  PANEL_MIN_WIDTH_PX,
  SIDEBAR_DEFAULT_WIDTH_PX,
  SIDEBAR_MAX_WIDTH_PX,
  SIDEBAR_MIN_WIDTH_PX,
} from '@/shared/constants'

/** Names the sidebar in the layouts that `react-resizable-panels` reports. */
export const SIDEBAR_PANEL_ID = 'sidebar'

/** Props that {@link App} spreads on the outer group, the sidebar and the panel beside it. */
interface SidebarPanel {
  attachGroup: (element: HTMLElement | null) => void
  panelRef: React.Ref<PanelImperativeHandle | null>
  /** Largest sidebar that leaves the other panes their floors, at most 480px. */
  maxSize: number
  /** Smallest width of the list pane and the Inspector together. */
  contentMinSize: number
  onLayoutChanged: (layout: Layout, meta: LayoutChangedMeta) => void
  /** Goes back to the default width. */
  reset: () => void
}

/**
 * Connects the sidebar panel to its saved width. {@link App} calls it once. Only
 * the user changes the saved width: with a finished drag or key press on the
 * edge, a double-click on it, or the View menu. A narrow window or an opened
 * Inspector only shows less of it, and the width comes back with the space.
 * @returns Props for the outer group, the sidebar panel, its edge and the panel beside it.
 * @example
 * const sidebar = useSidebarPanel()
 * <Panel id={SIDEBAR_PANEL_ID} panelRef={sidebar.panelRef} maxSize={sidebar.maxSize} />
 */
// eslint-disable-next-line @laststance/react-next/no-single-use-hook-file -- Like useInspectorPanel: the width rules are tested with the real panel library through this module.
export function useSidebarPanel(): SidebarPanel {
  const dispatch = useAppDispatch()
  const isInspectorOpen = useAppSelector(selectIsInspectorOpen)
  const savedWidth = useAppSelector(
    (state) => state.rendererPreferences.sidebarWidthPx,
  )
  const panelRef = usePanelRef()
  const { attach: attachGroup, width: groupWidth } = useElementSize()
  // isInspectorOpen is boolean.
  const contentFloor =
    match(isInspectorOpen)
      .with(true, () => 2)
      .with(false, () => 1)
      .exhaustive() * PANEL_MIN_WIDTH_PX
  // Before the first measurement everything counts as fitting. A zoomed-in window
  // can be too small for all floors; the sidebar then keeps its own.
  const isMeasured = groupWidth > 0
  const maxSize = isMeasured
    ? Math.max(
        SIDEBAR_MIN_WIDTH_PX,
        Math.min(SIDEBAR_MAX_WIDTH_PX, groupWidth - contentFloor),
      )
    : SIDEBAR_MAX_WIDTH_PX
  // isMeasured is boolean.
  const contentMinSize = match(isMeasured)
    .with(true, () => Math.min(contentFloor, groupWidth - SIDEBAR_MIN_WIDTH_PX))
    .with(false, () => contentFloor)
    .exhaustive()
  /** The largest size the library works with; it takes a new one a render later. */
  const [appliedMaxSize, setAppliedMaxSize] = useState(maxSize)

  // Before paint, so a launch or a toggle never shows the old width first.
  useLayoutEffect(() => {
    const panel = panelRef.current
    // panel is PanelImperativeHandle | null, isMeasured is boolean.
    return match([panel, isMeasured])
      .with([null, P._], [P.nonNullable, false], () => undefined)
      .with([P.nonNullable, true], ([panel]) => {
        // Moving the panel now would still be cut to the old largest size.
        if (appliedMaxSize !== maxSize) {
          setAppliedMaxSize(maxSize)
          return
        }
        panel.resize(Math.min(savedWidth ?? SIDEBAR_DEFAULT_WIDTH_PX, maxSize))
      })
      .exhaustive()
  }, [savedWidth, isMeasured, groupWidth, maxSize, appliedMaxSize, panelRef])

  const reset = (): void => {
    dispatch(setSidebarWidthPx(null))
  }

  useCycleEffect(
    () =>
      window.electron.view.onResetSidebarWidth(() => {
        dispatch(setSidebarWidthPx(null))
      }),
    [dispatch],
  )

  const handleLayoutChanged = (
    layout: Layout,
    { isUserInteraction }: LayoutChangedMeta,
  ): void => {
    // Our own calls above and a resized window are not a choice to save.
    if (!isUserInteraction) return
    // The library rounds percentages, so a panel at a limit reads as 239.998px.
    const width = Math.round((layout[SIDEBAR_PANEL_ID] / 100) * groupWidth)
    dispatch(
      setSidebarWidthPx(
        Math.min(maxSize, Math.max(SIDEBAR_MIN_WIDTH_PX, width)),
      ),
    )
  }

  return {
    attachGroup,
    panelRef,
    maxSize,
    contentMinSize,
    onLayoutChanged: handleLayoutChanged,
    reset,
  }
}
