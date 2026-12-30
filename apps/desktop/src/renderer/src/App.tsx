import type React from 'react'
import { Activity } from 'react'
import { Panel, Group } from 'react-resizable-panels'
import { match } from 'ts-pattern'

import {
  SIDEBAR_DEFAULT_WIDTH_PX,
  SIDEBAR_MIN_WIDTH_PX,
} from '@/shared/constants'

import { AppToaster } from './components/AppToaster'
import { BackgroundCanvas } from './components/background/BackgroundCanvas'
import { DeletedItemsDialog } from './components/deletedItems/DeletedItemsDialog'
import { DetailPanel } from './components/layout/DetailPanel'
import { MainContent } from './components/layout/MainContent'
import { ResizeSeparator } from './components/layout/ResizeSeparator'
import { Sidebar } from './components/layout/Sidebar'
import { SkillDetailDialog } from './components/layout/SkillDetailDialog'
import {
  INSPECTOR_PANEL_ID,
  INSPECTOR_SEPARATOR_ID,
  useInspectorPanel,
} from './components/layout/useInspectorPanel'
import {
  SIDEBAR_PANEL_ID,
  useSidebarPanel,
} from './components/layout/useSidebarPanel'
import { TooltipProvider } from './components/ui/tooltip'
import { UpdateToast } from './components/UpdateToast'
import { SkillFilesProvider } from './hooks/SkillFilesProvider'
import { useActivitySync } from './hooks/useActivitySync'
import { useCycleEffect } from './hooks/useCycleEffect'
import { useReleaseNotesToast } from './hooks/useReleaseNotesToast'
import { useSettingsSync } from './hooks/useSettingsSync'
import { useUpdateNotification } from './hooks/useUpdateNotification'
import { useAppDispatch, useAppSelector } from './redux/hooks'
import { selectIsSkillDetailDialogOpen } from './redux/slices/skillsSlice'
import { selectDeletedItems } from './redux/slices/uiSlice'
import { checkProtectionAfterFocus, startProtection } from './redux/thunks'
import { getWindowSurfaceStyle } from './utils/getWindowSurfaceStyle'

/**
 * How far around an edge a press still drags it. `fine` is the width of
 * {@link ResizeSeparator}: the library's 10px would reach over the scrollbar beside it.
 */
const EDGE_HIT_AREA_PX = { fine: 8, coarse: 20 }

/**
 * Keep the protection state in line with the disk: check at launch and whenever
 * the user comes back to the window. An edit or a delete from another program is
 * seen then, and a new version is saved. Only the main window mounts it.
 * @returns Nothing; unmount removes the focus listener.
 * @example
 * function App() {
 *   useProtectionSync()
 *   return <Layout />
 * }
 */
function useProtectionSync(): void {
  const dispatch = useAppDispatch()

  useCycleEffect(() => {
    void dispatch(startProtection())
    const handleFocus = (): void => {
      void dispatch(checkProtectionAfterFocus())
    }
    window.addEventListener('focus', handleFocus)
    return (): void => window.removeEventListener('focus', handleFocus)
  }, [dispatch])
}

/**
 * Skills Desktop main application component
 * Layout: Sidebar | Main | Inspector, with independently controlled section opacity.
 * Both edges between them can be dragged. Main and Inspector share an inner group, so
 * {@link useInspectorPanel} works with the space that the sidebar leaves.
 * The Inspector can be hidden; a selected skill then opens in {@link SkillDetailDialog}.
 * Theme application is handled by Redux listener middleware
 */
const App = function App(): React.ReactElement {
  // Subscribe to auto-update IPC events
  useUpdateNotification()

  // Hydrate the settings slice from the main-process JSON store and
  // subscribe to cross-window changes broadcast by `settings:set`.
  useSettingsSync()

  // Hydrate + live-update the Activity Timeline from the main-process event
  // log. No-op while the experimental dashboard flag is off (fully dark).
  useActivitySync()

  // Check protected skills at launch and when the window gets focus, and hand
  // over the names that older versions saved.
  useProtectionSync()

  // After auto-update + restart, fire a one-shot "What's new" toast on the
  // first launch of the new version with a link to the GitHub release notes.
  useReleaseNotesToast()

  const sidebar = useSidebarPanel()
  const inspector = useInspectorPanel()
  const isSkillDetailDialogOpen = useAppSelector(selectIsSkillDetailDialogOpen)
  const isDeletedItemsOpen = useAppSelector(
    (state) => selectDeletedItems(state) !== null,
  )
  const entireOpacity = useAppSelector(
    (state) => state.settings.windowBackgroundOpacityPercent,
  )
  const opacityMode = useAppSelector(
    (state) => state.settings.windowOpacityMode,
  )
  const leftOpacity = useAppSelector(
    (state) => state.settings.leftSectionOpacityPercent,
  )
  const centerOpacity = useAppSelector(
    (state) => state.settings.centerSectionOpacityPercent,
  )
  const rightOpacity = useAppSelector(
    (state) => state.settings.rightSectionOpacityPercent,
  )

  return (
    <SkillFilesProvider>
      <TooltipProvider delayDuration={200}>
        <div
          data-testid="window-background-surface"
          data-opacity-mode={opacityMode}
          className="window-background-surface relative isolate flex h-screen bg-transparent text-foreground window-glow"
        >
          <BackgroundCanvas />
          {/* Each pane inherits background alpha; foreground opacity and floating UI stay independent. */}
          <Group
            orientation="horizontal"
            className="flex-1 h-full"
            elementRef={sidebar.attachGroup}
            onLayoutChanged={sidebar.onLayoutChanged}
            resizeTargetMinimumSize={EDGE_HIT_AREA_PX}
          >
            <Panel
              id={SIDEBAR_PANEL_ID}
              panelRef={sidebar.panelRef}
              defaultSize={SIDEBAR_DEFAULT_WIDTH_PX}
              minSize={SIDEBAR_MIN_WIDTH_PX}
              maxSize={sidebar.maxSize}
              groupResizeBehavior="preserve-pixel-size"
            >
              <div
                data-window-section="left"
                className="window-surface flex h-full"
                style={getWindowSurfaceStyle(
                  opacityMode,
                  leftOpacity,
                  entireOpacity,
                )}
              >
                <Sidebar />
              </div>
            </Panel>
            {/* Its own double-click would save the pixels; a reset saves "default". */}
            <ResizeSeparator
              aria-label="Resize sidebar"
              disableDoubleClick
              onDoubleClick={sidebar.reset}
            />
            <Panel minSize={sidebar.contentMinSize}>
              <Group
                orientation="horizontal"
                className="h-full"
                elementRef={inspector.attachGroup}
                onLayoutChanged={inspector.onLayoutChanged}
                resizeTargetMinimumSize={EDGE_HIT_AREA_PX}
              >
                <Panel defaultSize="50%" minSize={inspector.minSize}>
                  <div
                    data-window-section="center"
                    className="window-surface h-full bg-background"
                    style={getWindowSurfaceStyle(
                      opacityMode,
                      centerOpacity,
                      entireOpacity,
                    )}
                  >
                    <MainContent />
                  </div>
                </Panel>
                <ResizeSeparator
                  id={INSPECTOR_SEPARATOR_ID}
                  aria-label="Resize Inspector"
                  disabled={!inspector.isOpen}
                />
                {/* Both panels keep the 50% default: a double-click on the separator
                    goes back to it. The saved width is applied by the hook. */}
                <Panel
                  id={INSPECTOR_PANEL_ID}
                  panelRef={inspector.panelRef}
                  defaultSize="50%"
                  minSize={inspector.minSize}
                  collapsible
                  groupResizeBehavior={inspector.groupResizeBehavior}
                >
                  {/* Hidden, not unmounted: the Dashboard keeps its scroll position. */}
                  <Activity
                    // inspector.isOpen is boolean.
                    mode={match(inspector.isOpen)
                      .returnType<'hidden' | 'visible' | undefined>()
                      .with(true, () => 'visible')
                      .with(false, () => 'hidden')
                      .exhaustive()}
                  >
                    <div
                      data-window-section="right"
                      className="window-surface h-full"
                      style={getWindowSurfaceStyle(
                        opacityMode,
                        rightOpacity,
                        entireOpacity,
                      )}
                    >
                      <DetailPanel />
                    </div>
                  </Activity>
                </Panel>
              </Group>
            </Panel>
          </Group>
        </div>
        {/* Auto-update toast notification */}
        <UpdateToast />
        {/* Sonner toast notifications */}
        {/* When both dialogs are open, the list is in front, so toasts stay behind it */}
        <AppToaster
          isAboveDialog={isSkillDetailDialogOpen && !isDeletedItemsOpen}
          isBelowDialog={isDeletedItemsOpen}
        />
        <SkillDetailDialog />
        {/* List of deleted paths, opened by View in a deletion toast */}
        <DeletedItemsDialog />
      </TooltipProvider>
    </SkillFilesProvider>
  )
}

export default App
