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
  setInspectorOpen,
  setInspectorWidthPx,
} from '@/renderer/src/redux/slices/rendererPreferencesSlice'
import { selectIsSkillDetailDialogOpen } from '@/renderer/src/redux/slices/skillsSlice'
import type { AppDispatch } from '@/renderer/src/redux/store'
import { isInspectorFocused } from '@/renderer/src/utils/isInspectorFocused'
import { PANEL_MIN_WIDTH_PX } from '@/shared/constants'

import { INSPECTOR_TOGGLE_ID } from './InspectorToggle'
import { OPEN_OVERLAY_SELECTOR } from './openOverlay'

/** Names the Inspector in the layouts that `react-resizable-panels` reports. */
export const INSPECTOR_PANEL_ID = 'inspector'

/** Tells its separator from the one of the sidebar, which stays when the Inspector goes. */
export const INSPECTOR_SEPARATOR_ID = 'inspector-separator'

/** Props that {@link App} spreads on the panel group, the separator and the Inspector panel. */
interface InspectorPanel {
  isOpen: boolean
  attachGroup: (element: HTMLElement | null) => void
  panelRef: React.Ref<PanelImperativeHandle | null>
  /** Smallest size of both panes: 264px, or half where two of those do not fit. */
  minSize: number | '50%'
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
    activeElement?.id === INSPECTOR_SEPARATOR_ID ||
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
  // isFocusLost is boolean.
  match(isFocusLost)
    .with(true, () => {
      document.getElementById(INSPECTOR_TOGGLE_ID)?.focus()
    })
    .with(false, () => undefined)
    .exhaustive()
}

/**
 * Connects the Inspector panel to its saved state: open or closed, and its
 * width. {@link App} calls it once. Only the user changes the saved values,
 * with the button, the View menu, or a finished drag or key press on the
 * separator. This hook then moves the panel to match.
 * @returns Props for the group, the separator and the Inspector panel.
 * @example
 * const inspector = useInspectorPanel()
 * <Panel panelRef={inspector.panelRef} minSize={inspector.minSize} collapsible />
 */
// eslint-disable-next-line @laststance/react-next/no-single-use-hook-file -- App.browser.test.tsx replaces the panel library; the panel rules are tested with the real one through this module.
export function useInspectorPanel(): InspectorPanel {
  const dispatch = useAppDispatch()
  const isOpen = useAppSelector(selectIsInspectorOpen)
  const savedWidth = useAppSelector(
    (state) => state.rendererPreferences.inspectorWidthPx,
  )
  const isDetailDialogOpen = useAppSelector(selectIsSkillDetailDialogOpen)
  const panelRef = usePanelRef()
  const { attach: attachGroup, width: groupWidth } = useElementSize()
  // Before the first measurement they count as fitting.
  const doBothPanesFit =
    groupWidth === 0 || groupWidth >= 2 * PANEL_MIN_WIDTH_PX
  // With too little space for both floors the library would close the panel on
  // its own. Half each keeps both open and still lets the user hide it.
  // doBothPanesFit is boolean.
  const minSize = match(doBothPanesFit)
    .with(true, () => PANEL_MIN_WIDTH_PX)
    .with(false, () => '50%' as const)
    .exhaustive()
  /** The smallest size the library works with; it takes a new one a render later. */
  const [appliedMinSize, setAppliedMinSize] = useState(minSize)

  // Before paint, so neither a launch nor a toggle shows the old layout first.
  // The group width is a reason to run too: main opens a 1200px window and
  // maximizes it later, and only then does a wide Inspector fit.
  useLayoutEffect(() => {
    const panel = panelRef.current
    if (panel === null || groupWidth === 0) return
    // Moving the panel now would still be cut to the old smallest size.
    if (appliedMinSize !== minSize) {
      setAppliedMinSize(minSize)
      return
    }
    // isOpen is boolean.
    return match(isOpen)
      .with(false, () => {
        panel.collapse()
        return
      })
      .with(true, () => {
        // savedWidth is number | null, doBothPanesFit is boolean.
        return match([savedWidth, doBothPanesFit])
          .with([P.nonNullable, true], ([savedWidth]) => {
            panel.resize(Math.min(savedWidth, groupWidth - PANEL_MIN_WIDTH_PX))
            return
          })
          .with([null, P._], [P.nonNullable, false], () => {
            // `expand()` has no size to go back to after a launch with it closed.
            if (panel.isCollapsed()) panel.resize('50%')
          })
          .exhaustive()
      })
      .exhaustive()
  }, [
    isOpen,
    savedWidth,
    groupWidth,
    doBothPanesFit,
    minSize,
    appliedMinSize,
    panelRef,
  ])

  // View menu, ⌃⌘I.
  useCycleEffect(
    () =>
      window.electron.view.onToggleInspector(() => {
        // A dialog or menu of the Dashboard would vanish with the Inspector and
        // come back with it. Only the details modal expects this command.
        // isDetailDialogOpen is boolean.
        const expectedOverlays = match(isDetailDialogOpen)
          .with(true, () => 1)
          .with(false, () => 0)
          .exhaustive()
        if (
          document.querySelectorAll(OPEN_OVERLAY_SELECTOR).length >
          expectedOverlays
        )
          return
        // isOpen is boolean.
        match(isOpen)
          .with(true, () => {
            closeInspector(dispatch)
          })
          .with(false, () => {
            dispatch(setInspectorOpen(true))
          })
          .exhaustive()
      }),
    [isOpen, isDetailDialogOpen, dispatch],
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
    minSize,
    // savedWidth is number | null.
    groupResizeBehavior: match(savedWidth)
      .returnType<'preserve-relative-size' | 'preserve-pixel-size'>()
      .with(null, () => 'preserve-relative-size')
      .with(P.nonNullable, () => 'preserve-pixel-size')
      .exhaustive(),
    onLayoutChanged: handleLayoutChanged,
  }
}
