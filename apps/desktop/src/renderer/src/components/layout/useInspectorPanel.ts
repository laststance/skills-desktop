import type React from 'react'
import { useLayoutEffect } from 'react'
import {
  type Layout,
  type LayoutChangedMeta,
  type PanelImperativeHandle,
  usePanelRef,
} from 'react-resizable-panels'

import { useCycleEffect } from '@/renderer/src/hooks/useCycleEffect'
import { useElementWidth } from '@/renderer/src/hooks/useElementWidth'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  selectIsInspectorOpen,
  setInspectorOpen,
  setInspectorWidthPx,
} from '@/renderer/src/redux/slices/rendererPreferencesSlice'
import type { AppDispatch } from '@/renderer/src/redux/store'
import { isInspectorFocused } from '@/renderer/src/utils/isInspectorFocused'
import { PANEL_MIN_WIDTH_PX } from '@/shared/constants'

import { INSPECTOR_TOGGLE_ID } from './InspectorToggle'

/** Names the Inspector in the layouts that `react-resizable-panels` reports. */
export const INSPECTOR_PANEL_ID = 'inspector'

/** Props that {@link App} spreads on the panel group, the separator and the Inspector panel. */
interface InspectorPanel {
  isOpen: boolean
  attachGroup: (element: HTMLElement | null) => void
  panelRef: React.Ref<PanelImperativeHandle | null>
  /** Lets the library close the panel; false where it would do so by itself. */
  isCollapsible: boolean
  /** Keeps the pixels once the user has chosen a width. */
  groupResizeBehavior: 'preserve-relative-size' | 'preserve-pixel-size'
  onLayoutChanged: (layout: Layout, meta: LayoutChangedMeta) => void
}

/**
 * Tells whether hiding the Inspector would take the keyboard focus with it:
 * the separator stops being focusable, and the pane itself is hidden.
 */
function isFocusLostWithInspector(): boolean {
  const { activeElement } = document
  return (
    activeElement?.getAttribute('role') === 'separator' ||
    isInspectorFocused(activeElement, null)
  )
}

/**
 * Hides the Inspector for the separator and the View menu. Their focus would
 * end on the page body, so the button that brings the Inspector back takes it.
 */
function closeInspector(dispatch: AppDispatch): void {
  const isFocusLost = isFocusLostWithInspector()
  dispatch(setInspectorOpen(false))
  if (isFocusLost) document.getElementById(INSPECTOR_TOGGLE_ID)?.focus()
}

/**
 * Connects the Inspector panel to its saved state: open or closed, and its
 * width. {@link App} calls it once. Only the user changes the saved values,
 * with the button, the View menu, or a finished drag or key press on the
 * separator. This hook then moves the panel to match.
 * @returns Props for the group, the separator and the Inspector panel.
 * @example
 * const inspector = useInspectorPanel()
 * <Panel panelRef={inspector.panelRef} collapsible={inspector.isCollapsible} />
 */
// eslint-disable-next-line @laststance/react-next/no-single-use-hook-file -- App.browser.test.tsx replaces the panel library; the panel rules are tested with the real one through this module.
export function useInspectorPanel(): InspectorPanel {
  const dispatch = useAppDispatch()
  const isOpen = useAppSelector(selectIsInspectorOpen)
  const savedWidth = useAppSelector(
    (state) => state.rendererPreferences.inspectorWidthPx,
  )
  const panelRef = usePanelRef()
  const { attach: attachGroup, width: groupWidth } = useElementWidth()
  const doBothPanesFit = groupWidth >= 2 * PANEL_MIN_WIDTH_PX

  // Before paint, so neither a launch nor a toggle shows the old layout first.
  // The group width is a reason to run too: main opens a 1200px window and
  // maximizes it later, and only then does a wide Inspector fit.
  useLayoutEffect(() => {
    const panel = panelRef.current
    if (panel === null || groupWidth === 0) return
    if (!isOpen) {
      panel.collapse()
      return
    }
    if (savedWidth !== null && doBothPanesFit) {
      panel.resize(Math.min(savedWidth, groupWidth - PANEL_MIN_WIDTH_PX))
      return
    }
    // `expand()` has no size to go back to after a launch with it closed.
    if (panel.isCollapsed()) panel.resize('50%')
  }, [isOpen, savedWidth, groupWidth, doBothPanesFit, panelRef])

  // View menu, ⌃⌘I.
  useCycleEffect(
    () =>
      window.electron.view.onToggleInspector(() => {
        if (isOpen) closeInspector(dispatch)
        else dispatch(setInspectorOpen(true))
      }),
    [isOpen, dispatch],
  )

  const handleLayoutChanged = (
    layout: Layout,
    { isUserInteraction }: LayoutChangedMeta,
  ): void => {
    // Our own calls above and a resized window are not a choice to save.
    if (!isUserInteraction) return
    const percentage = layout[INSPECTOR_PANEL_ID]
    if (percentage === 0) {
      closeInspector(dispatch)
      return
    }
    // The library rounds percentages, so a panel at the floor reads as 263.997px.
    const width = Math.round((percentage / 100) * groupWidth)
    dispatch(setInspectorWidthPx(Math.max(PANEL_MIN_WIDTH_PX, width)))
  }

  return {
    isOpen,
    attachGroup,
    panelRef,
    // With too little space for both floors the library would close the panel
    // on its own. Without this it shrinks both panes in proportion.
    isCollapsible: !isOpen || doBothPanesFit,
    groupResizeBehavior:
      savedWidth === null ? 'preserve-relative-size' : 'preserve-pixel-size',
    onLayoutChanged: handleLayoutChanged,
  }
}
