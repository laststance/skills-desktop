import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import { InspectorToggle } from '@/renderer/src/components/layout/InspectorToggle'
import protectionReducer from '@/renderer/src/redux/slices/protectionSlice'
import protectReducer from '@/renderer/src/redux/slices/protectSlice'
import rendererPreferencesReducer, {
  type RendererPreferencesState,
} from '@/renderer/src/redux/slices/rendererPreferencesSlice'
import settingsReducer from '@/renderer/src/redux/slices/settingsSlice'
import skillsReducer from '@/renderer/src/redux/slices/skillsSlice'
import themeReducer from '@/renderer/src/redux/slices/themeSlice'
import uiReducer from '@/renderer/src/redux/slices/uiSlice'
import { DEFAULT_SETTINGS } from '@/shared/settings'

import '@/renderer/src/styles/globals.css'

// The panel library is the real one: these specs are about the widths it
// produces. The panes hold only what the width rules touch.
vi.mock('./components/layout/MainContent', () => ({
  MainContent: () => (
    <main id="main-content" tabIndex={-1} className="h-full">
      <InspectorToggle />
    </main>
  ),
}))
vi.mock('./components/layout/DetailPanel', () => ({
  DetailPanel: () => <aside data-inspector-pane="" className="h-full" />,
}))
vi.mock('./components/layout/SkillDetailDialog', () => ({
  SkillDetailDialog: () => null,
}))
vi.mock('./components/layout/Sidebar', () => ({
  Sidebar: () => <aside aria-label="Agent sidebar" className="w-full" />,
}))
vi.mock('./components/background/BackgroundCanvas', () => ({
  BackgroundCanvas: () => null,
}))
vi.mock('./components/UpdateToast', () => ({ UpdateToast: () => null }))
vi.mock('./hooks/SkillFilesProvider', () => ({
  SkillFilesProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}))
vi.mock('./hooks/useReleaseNotesToast', () => ({
  useReleaseNotesToast: vi.fn(),
}))
vi.mock('./hooks/useSettingsSync', () => ({ useSettingsSync: vi.fn() }))
vi.mock('./hooks/useActivitySync', () => ({ useActivitySync: vi.fn() }))
vi.mock('./hooks/useUpdateNotification', () => ({
  useUpdateNotification: vi.fn(),
}))

/** Run what the View menu items send from the main process. */
let chooseResetSidebarWidth: () => void = () => undefined
let chooseToggleInspector: () => void = () => undefined

beforeEach(async () => {
  await page.viewport(1300, 900)
  // The line takes its colors from a theme, which the app sets at launch.
  document.documentElement.classList.add('dark')
  vi.stubGlobal('electron', {
    view: {
      onToggleInspector: (callback: () => void) => {
        chooseToggleInspector = callback
        return () => undefined
      },
      onResetSidebarWidth: (callback: () => void) => {
        chooseResetSidebarWidth = callback
        return () => undefined
      },
    },
  })
})

afterEach(() => {
  document.documentElement.classList.remove('dark')
})

/** The real App in a window of the given width, with the given saved choices. */
async function renderApp(
  windowWidthPx: number,
  saved: Partial<RendererPreferencesState> = {},
) {
  const { default: App } = await import('./App')
  const store = configureStore({
    reducer: {
      settings: settingsReducer,
      protect: protectReducer,
      protection: protectionReducer,
      rendererPreferences: rendererPreferencesReducer,
      skills: skillsReducer,
      theme: themeReducer,
      ui: uiReducer,
    },
    preloadedState: {
      settings: DEFAULT_SETTINGS,
      rendererPreferences: {
        skillsViewMode: 'list' as const,
        markdownPreviewMode: 'code' as const,
        lastSeenVersion: null,
        inspectorOpen: true,
        inspectorWidthPx: null,
        sidebarWidthPx: null,
        hydrated: true,
        ...saved,
      },
    },
  })
  const screen = await render(
    <Provider store={store}>
      <div data-testid="window" style={{ width: windowWidthPx }}>
        <App />
      </div>
    </Provider>,
  )
  const windowElement = screen.getByTestId('window').element()
  const resizeWindow = (widthPx: number): void => {
    if (windowElement instanceof HTMLElement)
      windowElement.style.width = `${widthPx}px`
  }
  const readSavedWidth = (): number | null =>
    store.getState().rendererPreferences.sidebarWidthPx
  return { screen, resizeWindow, readSavedWidth }
}

/** Widths of the sidebar, the list pane and the Inspector, in whole pixels. */
function readPanes(): number[] {
  return ['left', 'center', 'right'].map((section) => {
    const panel = document
      .querySelector(`[data-window-section="${section}"]`)
      ?.closest('[data-panel]')
    return Math.round(panel?.getBoundingClientRect().width ?? NaN)
  })
}

function getEdge(): HTMLElement {
  const edge = document.querySelector('[aria-label="Resize sidebar"]')
  if (!(edge instanceof HTMLElement)) throw new Error('edge is not rendered')
  return edge
}

/** Drags the edge with the pointer to each offset in turn; it lets go at the last. */
function dragEdge(...offsetsPx: number[]): void {
  const start = getEdge().getBoundingClientRect().left + 4
  const fire = (type: string, offsetPx: number, buttons: number): void => {
    getEdge().dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        buttons,
        clientX: start + offsetPx,
        clientY: 100,
      }),
    )
  }
  fire('pointerdown', 0, 1)
  for (const offset of offsetsPx) fire('pointermove', offset, 1)
  fire('pointerup', offsetsPx.at(-1) ?? 0, 0)
}

/** Color of the 2px line; transparent while the edge shows nothing. */
function readLineColor(): string {
  const line = getEdge().querySelector('[data-edge-line]')
  if (line === null) throw new Error('line is not rendered')
  return getComputedStyle(line).backgroundColor
}

describe('dragging the sidebar edge', () => {
  test.each([
    { windowWidthPx: 1200, inspectorOpen: true, largest: [480, 360, 360] },
    // 800px is the smallest window: the two other panes need all of the rest.
    { windowWidthPx: 800, inspectorOpen: true, largest: [272, 264, 264] },
    { windowWidthPx: 800, inspectorOpen: false, largest: [480, 320, 0] },
  ])(
    'stops at 240px and at the largest width that fits, in a $windowWidthPx px window with the Inspector open: $inspectorOpen',
    async ({ windowWidthPx, inspectorOpen, largest }) => {
      // Arrange
      const { readSavedWidth } = await renderApp(windowWidthPx, {
        inspectorOpen,
      })
      await expect.poll(() => readPanes()[0]).toBe(272)

      // Act — far past the smallest width
      dragEdge(-100, -200)

      // Assert
      await expect.poll(() => readPanes()[0]).toBe(240)
      expect(readSavedWidth()).toBe(240)

      // Act — far past the largest width
      dragEdge(200, 500)

      // Assert — no other pane falls below 264px
      await expect.poll(readPanes).toEqual(largest)
      expect(readSavedWidth()).toBe(largest[0])
    },
  )

  test('a click on the edge without a drag keeps a saved width that does not fit now', async () => {
    // Arrange — 900px leave 372px for the sidebar
    const { readSavedWidth } = await renderApp(900, { sidebarWidthPx: 480 })
    await expect.poll(() => readPanes()[0]).toBe(372)

    // Act
    dragEdge(0)

    // Assert
    expect(readPanes()[0]).toBe(372)
    expect(readSavedWidth()).toBe(480)
  })
})

describe('going back to the default sidebar width', () => {
  test('a double-click on the edge shows 272px and saves the default', async () => {
    // Arrange
    const { screen, readSavedWidth } = await renderApp(1200, {
      sidebarWidthPx: 400,
    })
    await expect.poll(() => readPanes()[0]).toBe(400)

    // Act
    await screen.getByRole('separator', { name: 'Resize sidebar' }).dblClick()

    // Assert
    await expect.poll(() => readPanes()[0]).toBe(272)
    expect(readSavedWidth()).toBeNull()
  })

  test('the View menu command shows 272px and saves the default', async () => {
    // Arrange
    const { readSavedWidth } = await renderApp(1200, { sidebarWidthPx: 400 })
    await expect.poll(() => readPanes()[0]).toBe(400)

    // Act
    chooseResetSidebarWidth()

    // Assert
    await expect.poll(() => readPanes()[0]).toBe(272)
    expect(readSavedWidth()).toBeNull()
  })
})

describe('a sidebar that is wider than the space', () => {
  test('shrinks for a narrow window or an opened Inspector and comes back when there is room', async () => {
    // Arrange
    const { screen, resizeWindow, readSavedWidth } = await renderApp(1200, {
      sidebarWidthPx: 480,
    })
    await expect.poll(readPanes).toEqual([480, 360, 360])

    // Act + Assert — a narrow window
    resizeWindow(900)
    await expect.poll(readPanes).toEqual([372, 264, 264])

    // Act + Assert — the hidden Inspector makes room, the opened one takes it
    await screen.getByRole('button', { name: 'Hide Inspector' }).click()
    await expect.poll(readPanes).toEqual([480, 420, 0])
    await screen.getByRole('button', { name: 'Show Inspector' }).click()
    await expect.poll(readPanes).toEqual([372, 264, 264])

    // Act + Assert — a wide window
    resizeWindow(1200)
    await expect.poll(readPanes).toEqual([480, 360, 360])
    expect(readSavedWidth()).toBe(480)
  })

  test('starts at its saved width when the window opens', async () => {
    // Arrange + Act
    await renderApp(1200, { sidebarWidthPx: 330, inspectorWidthPx: 400 })

    // Assert
    await expect.poll(readPanes).toEqual([330, 470, 400])
  })
})

describe('the sidebar edge without a pointer', () => {
  test('the arrow keys, Home and End change the width, and the focused edge shows its line', async () => {
    // Arrange
    const { readSavedWidth } = await renderApp(1200)
    await expect.poll(() => readPanes()[0]).toBe(272)
    expect(readLineColor()).toBe('rgba(0, 0, 0, 0)')
    // A key press first, so the browser counts the focus as a keyboard focus.
    await userEvent.keyboard('{Tab}')
    getEdge().focus()

    // Act + Assert — one press is 5% of 1200px
    await userEvent.keyboard('{ArrowRight}')
    await expect.poll(() => readPanes()[0]).toBe(332)
    expect(readSavedWidth()).toBe(332)
    await userEvent.keyboard('{ArrowLeft}')
    await expect.poll(() => readPanes()[0]).toBe(272)
    await userEvent.keyboard('{End}')
    await expect.poll(() => readPanes()[0]).toBe(480)
    await userEvent.keyboard('{Home}')
    await expect.poll(() => readPanes()[0]).toBe(240)
    await expect.poll(readLineColor).not.toBe('rgba(0, 0, 0, 0)')
  })

  test('keeps the focus on the sidebar edge when the View menu hides the Inspector', async () => {
    // Arrange
    await renderApp(1200)
    await expect.poll(() => readPanes()[0]).toBe(272)
    getEdge().focus()

    // Act
    chooseToggleInspector()

    // Assert
    await expect.poll(() => readPanes()[2]).toBe(0)
    expect(document.activeElement).toBe(getEdge())
  })
})

test('hovering the sidebar edge shows its line and names both actions', async () => {
  // Arrange
  const { screen } = await renderApp(1200)
  await expect.poll(() => readPanes()[0]).toBe(272)
  expect(screen.getByRole('tooltip').query()).toBeNull()

  // Act
  await screen.getByRole('separator', { name: 'Resize sidebar' }).hover()

  // Assert
  await expect
    .element(
      screen.getByRole('tooltip', {
        name: 'Drag to resize, double-click to reset',
      }),
    )
    .toBeInTheDocument()
  await expect.poll(readLineColor).not.toBe('rgba(0, 0, 0, 0)')
})
