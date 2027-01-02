import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { describe, expect, test } from 'vitest'
import { page, userEvent } from 'vitest/browser'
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
import { WIDGET_DRAG_HANDLE_CLASS } from './utils/gridConstants'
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
 * @param options.paneWidthPx - Width of the Inspector, 900px by default.
 * @returns Browser screen + the Redux store for state assertions.
 */
async function renderCanvas(
  options: {
    pages?: DashboardPage[]
    currentPageId?: DashboardPage['id'] | null
    isEditMode?: boolean
    initialized?: boolean
    paneWidthPx?: number
  } = {},
) {
  const [
    { default: dashboardReducer },
    { default: uiReducer },
    { default: widgetPickerReducer },
    { default: skillsReducer },
    { default: skillLockReducer },
    { default: agentsReducer },
    { default: bookmarksReducer },
    { DashboardCanvas },
  ] = await Promise.all([
    import('@/renderer/src/redux/slices/dashboardSlice'),
    import('@/renderer/src/redux/slices/uiSlice'),
    import('@/renderer/src/redux/slices/widgetPickerSlice'),
    import('@/renderer/src/redux/slices/skillsSlice'),
    import('@/renderer/src/redux/slices/skillLockSlice'),
    import('@/renderer/src/redux/slices/agentsSlice'),
    import('@/renderer/src/redux/slices/bookmarkSlice'),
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
      bookmarks: bookmarksReducer,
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
          width: `${options.paneWidthPx ?? 900}px`,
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

/** The card of a widget, found by the name in its header. */
function getCard(label: string): HTMLElement {
  const names = [...document.querySelectorAll('.react-grid-item span')]
  const card = names
    .find((name) => name.textContent === label)
    ?.closest<HTMLElement>('.react-grid-item')
  if (!card) throw new Error(`no widget is called ${label}`)
  return card
}

/** Where a widget is inside the grid, in pixels. */
function getBox(label: string) {
  const card = getCard(label)
  const grid = card.closest('.react-grid-layout')?.getBoundingClientRect()
  const box = card.getBoundingClientRect()
  if (!grid) throw new Error('the widget is in no grid')
  return {
    left: Math.round(box.left - grid.left),
    top: Math.round(box.top - grid.top),
    width: Math.round(box.width),
  }
}

/** Give the Inspector another width, as its edge does. */
function setPaneWidth(widthPx: number): void {
  const pane = document.querySelector<HTMLElement>('[data-testid="pane"]')
  if (!pane) throw new Error('the Dashboard has no pane')
  pane.style.width = `${widthPx}px`
}

/** The first page of a new dashboard: Skill Stats beside Symlink Health, Agent Coverage below. */
function makeOverview(): DashboardPage {
  const at = (x: number, y: number, w: number) => ({
    x: toGridColumnStart(x),
    y: toGridRowStart(y),
    w: toGridColumnSpan(w),
    h: toGridRowSpan(3),
  })
  return makePage('Overview', [
    makeWidget('stats', at(0, 0, 3)),
    makeWidget('health', at(3, 0, 3)),
    makeWidget('coverage', at(0, 3, 6)),
  ])
}

/** Saved places of the widgets on the first page: `[type, x, y, w, h]`. */
function getSaved(store: {
  getState: () => { dashboard: { pages: DashboardPage[] } }
}) {
  return store
    .getState()
    .dashboard.pages[0]?.widgets.map(({ type, x, y, w, h }) => [
      type,
      x,
      y,
      w,
      h,
    ])
}

/**
 * Drag with the real mouse, from the middle of an element to a place in the Dashboard.
 * @param from - The header of a widget, or its corner.
 * @param to - Pixels from the top left corner of the grid.
 */
async function dragTo(
  from: Element | null,
  to: { x: number; y: number },
): Promise<void> {
  const grid = document.querySelector('.react-grid-layout')
  const pane = document.querySelector('[data-testid="pane"]')
  if (!from || !grid || !pane) throw new Error('nothing to drag')
  const gridBox = grid.getBoundingClientRect()
  const paneBox = pane.getBoundingClientRect()
  await userEvent.dragAndDrop(from, pane, {
    targetPosition: {
      x: to.x + gridBox.left - paneBox.left,
      y: to.y + gridBox.top - paneBox.top,
    },
    steps: 8,
  })
}

const getHeader = (label: string): Element | null =>
  getCard(label).querySelector(`.${WIDGET_DRAG_HANDLE_CLASS}`)

const getCorner = (label: string): Element | null =>
  getCard(label).querySelector('[role="slider"]')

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
      ?.closest('[data-dashboard-scroll]')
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
    // Arrange: a single widget placed at y=5 with no widget above it.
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

  test.each([
    { paneWidthPx: 264, coverageWidthPx: 240 },
    { paneWidthPx: 308, coverageWidthPx: 284 },
    { paneWidthPx: 448, coverageWidthPx: 424 },
    { paneWidthPx: 464, coverageWidthPx: 440 },
    { paneWidthPx: 900, coverageWidthPx: 876 },
  ])(
    'Symlink Health stays 208px wide with its whole name in a $paneWidthPx px Inspector',
    async ({ paneWidthPx, coverageWidthPx }) => {
      // Arrange + Act
      await page.viewport(1000, 900)
      await renderCanvas({
        pages: [makeOverview()],
        paneWidthPx,
        isEditMode: true,
      })

      // Assert
      await expect.poll(() => getBox('Symlink Health').width).toBe(208)
      expect(getBox('Skill Stats').width).toBe(208)
      await expect
        .poll(() => getBox('Agent Coverage').width)
        .toBe(coverageWidthPx)
      const name = [...getCard('Symlink Health').querySelectorAll('span')].find(
        ({ textContent }) => textContent === 'Symlink Health',
      )
      expect(name?.scrollWidth).toBe(name?.clientWidth)
    },
  )

  test('widgets do not glide into place when the Dashboard opens', async () => {
    // Arrange + Act
    await renderCanvas({ pages: [makeOverview()], paneWidthPx: 308 })
    await expect
      .poll(() => document.querySelectorAll('.react-grid-item').length)
      .toBe(3)

    // Assert: at once, a glide would take 200ms
    expect(getBox('Agent Coverage')).toEqual({ left: 12, top: 444, width: 284 })
  })

  test('a widget shrinks only in an Inspector that is narrower than the widget', async () => {
    // Arrange + Act: 180px is the smallest Inspector in a zoomed-in window
    await renderCanvas({ pages: [makeOverview()], paneWidthPx: 180 })

    // Assert
    await expect.poll(() => getBox('Symlink Health').width).toBe(156)
    expect(getBox('Agent Coverage').width).toBe(156)
  })

  test('no width of the Inspector makes the Dashboard scroll sideways', async () => {
    // Arrange
    await page.viewport(1000, 900)
    await renderCanvas({ pages: [makeOverview()], isEditMode: true })
    const scroller = document
      .querySelector('.react-grid-layout')
      ?.closest('[data-dashboard-scroll]')
    if (!scroller) throw new Error('the Dashboard has no scroll area')

    for (const widthPx of [180, 207, 232, 264, 308, 375, 447, 448, 600, 900]) {
      // Act
      setPaneWidth(widthPx)
      await expect
        .poll(() => Math.round(scroller.getBoundingClientRect().width))
        .toBe(widthPx)
      await expect.poll(() => getBox('Agent Coverage').width).toBe(widthPx - 24)

      // Assert
      expect(scroller.scrollWidth).toBe(scroller.clientWidth)
    }
  })

  test('Symlink Health goes below Skill Stats as soon as both do not fit side by side', async () => {
    // Arrange
    await renderCanvas({ pages: [makeOverview()], paneWidthPx: 448 })
    await expect
      .poll(() => getBox('Symlink Health'))
      .toEqual({ left: 228, top: 12, width: 208 })

    // Act
    setPaneWidth(447)

    // Assert
    await expect
      .poll(() => getBox('Symlink Health'))
      .toEqual({ left: 12, top: 228, width: 208 })
  })

  test('making the Inspector narrow and wide again leaves the saved layout as it was', async () => {
    // Arrange
    const overview = makeOverview()
    const { store } = await renderCanvas({ pages: [overview] })
    await expect.poll(() => getBox('Symlink Health').left).toBe(228)

    // Act
    setPaneWidth(264)
    await expect.poll(() => getBox('Symlink Health').left).toBe(12)
    setPaneWidth(900)
    await expect.poll(() => getBox('Symlink Health').left).toBe(228)

    // Assert
    expect(store.getState().dashboard.pages).toEqual([overview])
  })

  test('a move in a narrow Inspector keeps the other widgets side by side for a wide one', async () => {
    // Arrange
    await page.viewport(1000, 900)
    const { store } = await renderCanvas({
      pages: [makeOverview()],
      paneWidthPx: 308,
      isEditMode: true,
    })
    await expect.poll(() => getBox('Agent Coverage').top).toBe(444)

    // Act
    await dragTo(getHeader('Agent Coverage'), { x: 150, y: 10 })

    // Assert
    await expect
      .poll(() => getSaved(store))
      .toEqual([
        ['stats', 0, 3, 3, 3],
        ['health', 3, 3, 3, 3],
        ['coverage', 0, 0, 6, 3],
      ])
    await expect.poll(() => getBox('Symlink Health').top).toBe(444)
    setPaneWidth(448)
    await expect
      .poll(() => getBox('Symlink Health'))
      .toEqual({ left: 228, top: 228, width: 208 })
    expect(getBox('Skill Stats').top).toBe(228)
  })

  test('a widget that goes back to its place in a narrow Inspector stays beside the other for a wide one', async () => {
    // Arrange
    await page.viewport(1000, 900)
    const overview = makeOverview()
    const { store } = await renderCanvas({
      pages: [overview],
      paneWidthPx: 308,
      isEditMode: true,
    })
    await expect.poll(() => getBox('Symlink Health').top).toBe(228)

    // Act: 9px down from the middle of the 36px header
    await dragTo(getHeader('Symlink Health'), { x: 116, y: 255 })

    // Assert
    expect(store.getState().dashboard.pages).toEqual([overview])
  })

  test('Skill Stats stays below Symlink Health after a move in a narrow Inspector, and beside it in a wide one', async () => {
    // Arrange
    await page.viewport(1000, 900)
    await renderCanvas({
      pages: [makeOverview()],
      paneWidthPx: 308,
      isEditMode: true,
    })
    await expect.poll(() => getBox('Symlink Health').top).toBe(228)

    // Act
    await dragTo(getHeader('Skill Stats'), { x: 110, y: 300 })

    // Assert
    await expect.poll(() => getBox('Symlink Health').top).toBe(12)
    await expect.poll(() => getBox('Skill Stats').top).toBe(228)
    setPaneWidth(448)
    await expect
      .poll(() => getBox('Skill Stats'))
      .toEqual({ left: 228, top: 12, width: 208 })
    expect(getBox('Symlink Health').left).toBe(12)
  })

  test('a widget cannot be dropped into the free space beside the six columns', async () => {
    // Arrange
    await page.viewport(1000, 900)
    const { store } = await renderCanvas({
      pages: [makeOverview()],
      isEditMode: true,
    })
    await expect.poll(() => getBox('Symlink Health').left).toBe(228)

    // Act
    await dragTo(getHeader('Symlink Health'), { x: 850, y: 28 })

    // Assert
    await expect.poll(() => getBox('Symlink Health').left).toBe(228)
    expect(getSaved(store)?.[1]).toEqual(['health', 3, 0, 3, 3])
  })

  test.each([{ paneWidthPx: 308 }, { paneWidthPx: 900 }])(
    'the corner of Bookmarks makes it narrow and as wide as a $paneWidthPx px Inspector again',
    async ({ paneWidthPx }) => {
      // Arrange
      await page.viewport(1000, 900)
      const { store } = await renderCanvas({
        pages: [makePage('Personal', [makeWidget('bookmarks')])],
        paneWidthPx,
        isEditMode: true,
      })
      await expect.poll(() => getBox('Bookmarks').width).toBe(paneWidthPx - 24)

      // Act
      await dragTo(getCorner('Bookmarks'), { x: 12 + 208, y: 210 })

      // Assert
      await expect.poll(() => getBox('Bookmarks').width).toBe(208)
      expect(getSaved(store)).toEqual([['bookmarks', 0, 0, 3, 3]])

      // Act
      await dragTo(getCorner('Bookmarks'), { x: paneWidthPx - 14, y: 210 })

      // Assert
      await expect.poll(() => getBox('Bookmarks').width).toBe(paneWidthPx - 24)
      expect(getSaved(store)).toEqual([['bookmarks', 0, 0, 6, 3]])
    },
  )

  test.each([{ paneWidthPx: 448 }, { paneWidthPx: 500 }])(
    'Symlink Health on the right gets as wide as a $paneWidthPx px Inspector although the screen ends there',
    async ({ paneWidthPx }) => {
      // Arrange
      await page.viewport(1000, 900)
      const { store } = await renderCanvas({
        pages: [makeOverview()],
        paneWidthPx,
        isEditMode: true,
      })
      await expect.poll(() => getBox('Symlink Health').left).toBe(228)

      // Act: to the last pixel of the Inspector
      await dragTo(getCorner('Symlink Health'), { x: paneWidthPx - 1, y: 208 })

      // Assert
      expect(getSaved(store)).toEqual([
        ['stats', 0, 0, 3, 3],
        ['health', 0, 3, 6, 3],
        ['coverage', 0, 6, 6, 3],
      ])
    },
  )

  test('the edge makes Symlink Health full width also when the user holds the last pixels of its corner', async () => {
    // Arrange
    await page.viewport(1000, 900)
    const { store } = await renderCanvas({
      pages: [makeOverview()],
      paneWidthPx: 448,
      isEditMode: true,
    })
    await expect.poll(() => getBox('Symlink Health').left).toBe(228)
    const corner = getCorner('Symlink Health')
    const pane = document.querySelector('[data-testid="pane"]')
    if (!corner || !pane) throw new Error('nothing to pull')
    const box = corner.getBoundingClientRect()
    const at = (clientX: number): PointerEventInit => ({
      bubbles: true,
      button: 0,
      clientX,
      clientY: box.top,
    })
    // A pointer that no device made cannot be captured.
    corner.setPointerCapture = () => undefined

    // Act: only 13px are left until the screen ends
    corner.dispatchEvent(new PointerEvent('pointerdown', at(box.right - 2)))
    corner.dispatchEvent(
      new PointerEvent(
        'pointermove',
        at(pane.getBoundingClientRect().right - 1),
      ),
    )

    // Assert
    expect(getSaved(store)?.[1]).toEqual(['health', 0, 3, 6, 3])
  })

  test('Agent Coverage can go from full width to four columns and back in a narrow Inspector', async () => {
    // Arrange: 6 columns are 284px here, 4 are 280px
    await page.viewport(1000, 900)
    const { store } = await renderCanvas({
      pages: [makePage('Overview', [makeWidget('coverage')])],
      paneWidthPx: 308,
      isEditMode: true,
    })
    await expect.poll(() => getBox('Agent Coverage').width).toBe(284)

    // Act
    await dragTo(getCorner('Agent Coverage'), { x: 264, y: 208 })

    // Assert
    expect(getSaved(store)).toEqual([['coverage', 0, 0, 4, 3]])
    await expect.poll(() => getBox('Agent Coverage').width).toBe(280)

    // Act: a pull down that drifts to the right
    await dragTo(getCorner('Agent Coverage'), { x: 290, y: 280 })

    // Assert
    expect(getSaved(store)).toEqual([['coverage', 0, 0, 4, 4]])

    // Act: to the last pixel of the Inspector
    await dragTo(getCorner('Agent Coverage'), { x: 307, y: 280 })

    // Assert
    expect(getSaved(store)).toEqual([['coverage', 0, 0, 6, 4]])
  })

  test('a corner that stops before the edge of the Inspector fills only the columns up to there', async () => {
    // Arrange
    await page.viewport(1000, 900)
    const { store } = await renderCanvas({
      pages: [
        makePage('Overview', [
          makeWidget('stats', {
            x: toGridColumnStart(2),
            w: toGridColumnSpan(2),
          }),
        ]),
      ],
      paneWidthPx: 448,
      isEditMode: true,
    })
    await expect.poll(() => getBox('Skill Stats').left).toBe(156)

    // Act: the middle of the corner is 12px left of the edge at 436px
    await dragTo(getCorner('Skill Stats'), { x: 424, y: 208 })

    // Assert
    expect(getSaved(store)).toEqual([['stats', 2, 0, 4, 3]])
  })

  test('a new height of Agent Coverage in a narrow Inspector keeps it as wide as the Inspector', async () => {
    // Arrange
    await page.viewport(1000, 900)
    const { store } = await renderCanvas({
      pages: [makePage('Overview', [makeWidget('coverage')])],
      paneWidthPx: 308,
      isEditMode: true,
    })
    await expect.poll(() => getBox('Agent Coverage').width).toBe(284)

    // Act: a hand also drifts a little to the left
    await dragTo(getCorner('Agent Coverage'), { x: 274, y: 290 })

    // Assert
    await expect.poll(() => getSaved(store)).toEqual([['coverage', 0, 0, 6, 4]])
  })

  test('pulling the corner back gives the other widgets their place back', async () => {
    // Arrange: health beside stats has to make room while stats is wide
    await page.viewport(1000, 900)
    const overview = makeOverview()
    const { store } = await renderCanvas({
      pages: [overview],
      isEditMode: true,
    })
    await expect.poll(() => getBox('Symlink Health').left).toBe(228)
    const corner = getCorner('Skill Stats')
    if (!corner) throw new Error('Skill Stats has no corner')
    const box = corner.getBoundingClientRect()
    const at = (x: number): PointerEventInit => ({
      bubbles: true,
      button: 0,
      clientX: box.left + x,
      clientY: box.top,
    })
    // A pointer that no device made cannot be captured.
    corner.setPointerCapture = () => undefined

    // Act
    corner.dispatchEvent(new PointerEvent('pointerdown', at(0)))
    corner.dispatchEvent(new PointerEvent('pointermove', at(144)))
    await expect.poll(() => getBox('Symlink Health').top).toBe(228)
    corner.dispatchEvent(new PointerEvent('pointermove', at(0)))

    // Assert
    await expect.poll(() => getBox('Symlink Health').top).toBe(12)
    expect(store.getState().dashboard.pages).toEqual([overview])
  })

  test('a pull that macOS cancels gives the widget its size back', async () => {
    // Arrange
    const overview = makeOverview()
    const { store } = await renderCanvas({
      pages: [overview],
      isEditMode: true,
    })
    await expect.poll(() => getCorner('Skill Stats')).not.toBeNull()
    const corner = getCorner('Skill Stats')
    if (!corner) throw new Error('Skill Stats has no corner')
    const at = (clientY: number): PointerEventInit => ({
      bubbles: true,
      button: 0,
      clientY,
    })
    // A pointer that no device made cannot be captured.
    corner.setPointerCapture = () => undefined

    // Act
    corner.dispatchEvent(new PointerEvent('pointerdown', at(0)))
    corner.dispatchEvent(new PointerEvent('pointermove', at(72)))
    await expect.poll(() => getSaved(store)?.[0]?.[4]).toBe(4)
    corner.dispatchEvent(new PointerEvent('pointercancel', at(72)))

    // Assert
    expect(store.getState().dashboard.pages).toEqual([overview])
  })

  test('the last widget shrinks by one row although the Dashboard scrolls up with it', async () => {
    // Arrange: higher than the 600px pane, and scrolled to its end
    const { store } = await renderCanvas({
      pages: [
        makePage('Personal', [
          makeWidget('bookmarks', { h: toGridRowSpan(10) }),
        ]),
      ],
      isEditMode: true,
    })
    await expect.poll(() => getSaved(store)).toHaveLength(1)
    await expect.poll(() => getCorner('Bookmarks')).not.toBeNull()
    const corner = getCorner('Bookmarks')
    const scroller = document.querySelector('[data-dashboard-scroll]')
    if (!corner || !scroller) throw new Error('nothing to pull or to scroll')
    scroller.scrollTop = scroller.scrollHeight
    const endPx = scroller.scrollTop
    expect(endPx).toBeGreaterThan(72)
    const box = corner.getBoundingClientRect()
    const at = (y: number): PointerEventInit => ({
      bubbles: true,
      button: 0,
      clientX: box.left,
      clientY: box.top + y,
    })
    // A pointer that no device made cannot be captured.
    corner.setPointerCapture = () => undefined

    // Act
    corner.dispatchEvent(new PointerEvent('pointerdown', at(0)))
    corner.dispatchEvent(new PointerEvent('pointermove', at(-45)))
    await expect.poll(() => scroller.scrollTop).toBe(endPx - 72)
    corner.dispatchEvent(new PointerEvent('pointermove', at(-46)))

    // Assert
    expect(getSaved(store)).toEqual([['bookmarks', 0, 0, 6, 9]])
  })

  test('arrow keys on the corner change the size by one cell and stop at the smallest one', async () => {
    // Arrange
    const { screen, store } = await renderCanvas({
      pages: [makePage('Overview', [makeWidget('coverage')])],
      isEditMode: true,
    })
    const corner = screen.getByRole('slider', {
      name: 'Resize Agent Coverage widget',
    })
    corner.element().focus()

    // Act
    await userEvent.keyboard('{ArrowLeft}{ArrowDown}')

    // Assert
    expect(getSaved(store)).toEqual([['coverage', 0, 0, 5, 4]])
    await expect
      .element(corner)
      .toHaveAttribute('aria-valuetext', '5 columns by 4 rows')
    await expect.element(corner).toHaveFocus()

    // Act: 4 columns and 2 rows are the smallest size
    await userEvent.keyboard(
      '{ArrowLeft}{ArrowLeft}{ArrowUp}{ArrowUp}{ArrowUp}',
    )

    // Assert
    expect(getSaved(store)).toEqual([['coverage', 0, 0, 4, 2]])
  })

  test('a gap in a saved layout is closed and saved in a narrow Inspector too', async () => {
    // Arrange: the widget that filled the first rows is gone
    const overview = makeOverview()
    overview.widgets.splice(0, 1, {
      ...overview.widgets[0],
      y: toGridRowStart(6),
    })
    overview.widgets.splice(1, 1, {
      ...overview.widgets[1],
      y: toGridRowStart(4),
    })

    // Act
    const { store } = await renderCanvas({
      pages: [overview],
      paneWidthPx: 264,
    })

    // Assert
    await expect
      .poll(() => getSaved(store))
      .toEqual([
        ['stats', 0, 3, 3, 3],
        ['health', 3, 3, 3, 3],
        ['coverage', 0, 0, 6, 3],
      ])
  })
})
