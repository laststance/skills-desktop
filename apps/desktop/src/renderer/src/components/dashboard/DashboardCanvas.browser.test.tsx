import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { describe, expect, test } from 'vitest'
import { render } from 'vitest-browser-react'

import '@/renderer/src/styles/globals.css'

import {
  toDashboardPageName,
  toGridColumnSpan,
  toGridColumnStart,
  toGridRowSpan,
  toGridRowStart,
} from '@/renderer/src/components/dashboard/types'

import type { DashboardPage, WidgetInstance, WidgetType } from './types'
import { newDashboardPageId, newWidgetInstanceId } from './utils/ids'

/**
 * Build one page holding the given widgets. Ids come from the real factories so
 * the fixtures match production-shaped state.
 * @param name - Tab name for the page.
 * @param widgets - Placed widget instances on the page.
 * @returns A DashboardPage usable as preloaded dashboard state.
 * @example
 * makePage('Overview', [makeWidget('stats', { y: 0 })]).widgets.length // => 1
 */
function makePage(name: string, widgets: WidgetInstance[]): DashboardPage {
  return {
    id: newDashboardPageId(),
    name: toDashboardPageName(name),
    widgets,
  }
}

/**
 * Build a placed widget instance. The `type` accepts any string so tests can
 * simulate persisted state that references a removed/unknown widget type — the
 * exact case DashboardGrid's defensive `getWidgetDefinition` guard handles.
 * @param type - Widget type (a known WidgetType, or an unknown string).
 * @param placement - x/y/w/h overrides; defaults to a full-width origin slot.
 * @returns A WidgetInstance for preloaded dashboard state.
 * @example
 * makeWidget('stats', { y: 5 }).y // => 5
 */
function makeWidget(
  type: WidgetType,
  placement: Partial<Pick<WidgetInstance, 'x' | 'y' | 'w' | 'h'>> = {},
): WidgetInstance {
  return {
    id: newWidgetInstanceId(),
    type,
    x: toGridColumnStart(placement.x ?? 0),
    y: toGridRowStart(placement.y ?? 0),
    w: toGridColumnSpan(placement.w ?? 6),
    h: toGridRowSpan(placement.h ?? 3),
  }
}

/**
 * Render DashboardCanvas inside a sized container with real dashboard + ui
 * reducers. `ui` is needed because Symlink Health reads its cleanup dialog state.
 * Preloaded state lets tests pin a specific page/widget set and edit mode
 * without driving the seeding effect.
 * @param options.pages - Preloaded pages; when omitted the seeding effect runs.
 * @param options.currentPageId - Active page id (defaults to first page's id).
 * @param options.isEditMode - Start the canvas in edit mode.
 * @param options.initialized - Mark dashboard already seeded (skip seeding).
 * @returns Browser screen + the Redux store for state assertions.
 */
async function renderCanvas(
  options: {
    pages?: DashboardPage[]
    currentPageId?: DashboardPage['id'] | null
    isEditMode?: boolean
    initialized?: boolean
  } = {},
) {
  const [
    { default: dashboardReducer },
    { default: uiReducer },
    { default: widgetPickerReducer },
    { default: skillsReducer },
    { default: skillLockReducer },
    { default: agentsReducer },
    { DashboardCanvas },
  ] = await Promise.all([
    import('@/renderer/src/redux/slices/dashboardSlice'),
    import('@/renderer/src/redux/slices/uiSlice'),
    import('@/renderer/src/redux/slices/widgetPickerSlice'),
    import('@/renderer/src/redux/slices/skillsSlice'),
    import('@/renderer/src/redux/slices/skillLockSlice'),
    import('@/renderer/src/redux/slices/agentsSlice'),
    import('./DashboardCanvas'),
  ])

  const store = configureStore({
    reducer: {
      dashboard: dashboardReducer,
      ui: uiReducer,
      widgetPicker: widgetPickerReducer,
      skills: skillsReducer,
      skillLock: skillLockReducer,
      agents: agentsReducer,
    },
    preloadedState: options.pages
      ? {
          dashboard: {
            pages: options.pages,
            currentPageId:
              options.currentPageId === undefined
                ? (options.pages[0]?.id ?? null)
                : options.currentPageId,
            isEditMode: options.isEditMode ?? false,
            lockPruneBannerDismissed: false,
            initialized: options.initialized ?? true,
          },
        }
      : undefined,
  })

  const screen = await render(
    <Provider store={store}>
      {/* Sized wrapper so react-grid-layout's container measures a real width. */}
      <div
        data-testid="pane"
        style={{
          width: '900px',
          height: '600px',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <DashboardCanvas />
      </div>
    </Provider>,
  )
  return { screen, store }
}

describe('DashboardCanvas', () => {
  test('saved settings with damaged flags still open the default pages in view mode', async () => {
    // Arrange: nothing checks the types of saved dashboard state.
    const damaged = 0 as unknown as boolean

    // Act
    const { screen } = await renderCanvas({
      pages: [],
      currentPageId: null,
      isEditMode: damaged,
      initialized: damaged,
    })

    // Assert
    await expect
      .element(screen.getByRole('tab', { name: 'Overview' }))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: 'Edit', exact: true }))
      .toBeVisible()
  })

  test('seeds the two default dashboard pages on first mount', async () => {
    // Arrange + Act: mount with no preloaded pages so the seeding effect runs.
    const { store } = await renderCanvas()

    // Assert: the default preset populated and marked the store initialized.
    await expect.poll(() => store.getState().dashboard.initialized).toBe(true)
    expect(store.getState().dashboard.pages.map((page) => page.name)).toEqual([
      'Overview',
      'Personal',
    ])
  })

  test('switches the active page when its ⌘-number shortcut is pressed', async () => {
    // Arrange: two pages, starting on the first.
    const overview = makePage('Overview', [makeWidget('stats')])
    const discovery = makePage('Discovery', [makeWidget('stats')])
    const { store } = await renderCanvas({
      pages: [overview, discovery],
      currentPageId: overview.id,
    })

    // Act: ⌘2 (Cmd+2) selects the second page via the canvas keyboard hook.
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: '2', metaKey: true, bubbles: true }),
    )

    // Assert: the second page is now current — the shortcut listener is live
    // for as long as the canvas is mounted.
    await expect
      .poll(() => store.getState().dashboard.currentPageId)
      .toBe(discovery.id)
  })

  test('renders the current page widget inside the grid', async () => {
    // Arrange: a page whose only widget is Skill Stats.
    const page = makePage('Overview', [makeWidget('stats')])

    // Act
    const { screen } = await renderCanvas({ pages: [page] })

    // Assert: the Skill Stats widget body renders inside the grid shell.
    await expect.element(screen.getByText('linked to agents')).toBeVisible()
  })

  test('keeps its widgets and scroll position while the Inspector is hidden', async () => {
    // Arrange — a page longer than its 600px pane, scrolled down
    const page = makePage('Overview', [
      makeWidget('stats', {
        x: toGridColumnStart(0),
        y: toGridRowStart(0),
        w: toGridColumnSpan(6),
        h: toGridRowSpan(20),
      }),
    ])
    const { screen } = await renderCanvas({ pages: [page] })
    const widget = screen.getByText('linked to agents')
    await expect.element(widget).toBeVisible()
    const widgetElement = widget.element()
    const scroller = widgetElement
      .closest('.react-grid-layout')
      ?.closest('.overflow-auto')
    const pane = document.querySelector<HTMLElement>('[data-testid="pane"]')
    if (!scroller || !pane) throw new Error('the Dashboard has no pane')
    scroller.scrollTop = 40

    // Act — the panel is 0px wide while hidden, and for a moment when it returns
    pane.style.width = '0px'
    await expect.poll(() => scroller.clientWidth).toBe(0)
    await new Promise((resolve) => setTimeout(resolve, 100))
    pane.style.width = '900px'
    await expect.poll(() => scroller.clientWidth).toBeGreaterThan(800)

    // Assert
    await expect.element(widget).toBeInTheDocument()
    expect(widget.element()).toBe(widgetElement)
    expect(scroller.scrollTop).toBe(40)
  })

  test('persists the compacted layout to the store when the grid mounts', async () => {
    // Arrange: a single widget placed at y=5 with no widget above it. React
    // Grid Layout's vertical compactor pulls it up to y=0 on mount, which fires
    // onLayoutChange and must be written back to the store.
    const page = makePage('Overview', [
      makeWidget('stats', {
        x: toGridColumnStart(0),
        y: toGridRowStart(5),
        w: toGridColumnSpan(6),
        h: toGridRowSpan(3),
      }),
    ])

    // Act
    const { store } = await renderCanvas({ pages: [page] })

    // Assert: the persisted widget settled at the compacted top row.
    await expect
      .poll(() => store.getState().dashboard.pages[0]?.widgets[0]?.y)
      .toBe(0)
  })

  test('skips rendering widgets whose type is no longer in the registry', async () => {
    // Arrange: persisted state references a removed widget type alongside a
    // valid one. The unknown type has no registry definition.
    const removedType = 'legacy-removed-widget' as WidgetType
    const page = makePage('Overview', [
      makeWidget(removedType),
      makeWidget('stats', { y: toGridRowStart(3) }),
    ])

    // Act
    const { screen } = await renderCanvas({ pages: [page] })

    // Assert: the known widget still renders; the unknown one is silently
    // dropped (no crash, no stray frame).
    await expect.element(screen.getByText('linked to agents')).toBeVisible()
    expect(screen.getByText('legacy-removed-widget').query()).toBeNull()
  })

  test('shows the drag handle for widgets while the canvas is in edit mode', async () => {
    // Arrange: edit mode on so DashboardGrid receives isEditMode=true, which
    // flows into the drag/resize config and the widget shell's edit chrome.
    const page = makePage('Overview', [makeWidget('stats')])

    // Act
    const { screen } = await renderCanvas({
      pages: [page],
      isEditMode: true,
    })

    // Assert: the per-widget remove affordance only exists in edit mode.
    await expect
      .element(
        screen.getByRole('button', { name: 'Remove Skill Stats widget' }),
      )
      .toBeVisible()
  })

  test('renders nothing in the grid area when there is no current page', async () => {
    // Arrange: an empty dashboard (no pages) so selectCurrentPage returns null.
    // Act
    const { screen, store } = await renderCanvas({
      pages: [],
      currentPageId: null,
    })

    // Assert: no widget bodies render, and the empty state holds.
    expect(store.getState().dashboard.pages).toEqual([])
    expect(screen.getByText('linked to agents').query()).toBeNull()
  })
})
