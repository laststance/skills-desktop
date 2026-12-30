import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import { InspectorToggle } from '@/renderer/src/components/layout/InspectorToggle'
import protectionReducer from '@/renderer/src/redux/slices/protectionSlice'
import protectReducer from '@/renderer/src/redux/slices/protectSlice'
import rendererPreferencesReducer, {
  type RendererPreferencesState,
} from '@/renderer/src/redux/slices/rendererPreferencesSlice'
import settingsReducer from '@/renderer/src/redux/slices/settingsSlice'
import skillsReducer, {
  selectSkill,
} from '@/renderer/src/redux/slices/skillsSlice'
import themeReducer from '@/renderer/src/redux/slices/themeSlice'
import uiReducer from '@/renderer/src/redux/slices/uiSlice'
import { DEFAULT_SETTINGS } from '@/shared/settings'
import {
  toAbsolutePath,
  toSkillName,
  toSymlinkCount,
  type Skill,
} from '@/shared/types'

import '@/renderer/src/styles/globals.css'

// The panel library is the real one here: these specs are about the widths it
// produces. The panes hold only what the Inspector rules touch.
vi.mock('./components/layout/MainContent', () => ({
  MainContent: () => (
    <main id="main-content" tabIndex={-1} className="h-full">
      <InspectorToggle />
    </main>
  ),
}))
vi.mock('./components/layout/DetailPanel', () => ({
  DetailPanel: () => (
    <aside data-inspector-pane="" className="h-full">
      <button type="button">Inside the Inspector</button>
    </aside>
  ),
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

/** Runs what the View menu item sends from the main process. */
let pressMenuShortcut: () => void = () => undefined

beforeEach(async () => {
  // The pointer has to reach the separator of a 1728px window.
  await page.viewport(1800, 900)
  vi.stubGlobal('electron', {
    view: {
      onToggleInspector: (callback: () => void) => {
        pressMenuShortcut = callback
        return () => undefined
      },
      onResetSidebarWidth: () => () => undefined,
    },
  })
})

const skill: Skill = {
  name: toSkillName('task'),
  path: toAbsolutePath('/skills/task'),
  description: '',
  symlinks: [],
  symlinkCount: toSymlinkCount(0),
  isSource: true,
  isOrphan: false,
}

/**
 * The real App in a window of the given width. The sidebar takes 272px of it,
 * so a 1728px window leaves 1456px for the two panes.
 */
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
  return { store, screen, resizeWindow }
}

/** Widths of the list pane and the Inspector, in whole pixels: the panels of the inner group. */
function readPanes(): number[] {
  return Array.from(
    document.querySelectorAll('[data-group] [data-group] [data-panel]'),
    (pane) => Math.round(pane.getBoundingClientRect().width),
  )
}

function getSeparator(): HTMLElement {
  const separator = document.querySelector(
    '[role="separator"][aria-label="Resize Inspector"]',
  )
  if (!(separator instanceof HTMLElement))
    throw new Error('separator is not rendered')
  return separator
}

/** Drags the separator with the pointer; the last step is where it is let go. */
function dragSeparator(...stepsPx: number[]): void {
  const start = getSeparator().getBoundingClientRect()
  const fire = (type: string, offsetPx: number, buttons: number): void => {
    const x = start.left + offsetPx
    document.elementFromPoint(Math.min(x, start.left - 1), 100)?.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: 'mouse',
        button: 0,
        buttons,
        clientX: x,
        clientY: 100,
      }),
    )
  }
  fire('pointerdown', 0, 1)
  for (const step of stepsPx) fire('pointermove', step, 1)
  fire('pointerup', stepsPx.at(-1) ?? 0, 0)
}

describe('hiding and showing the Inspector', () => {
  test('gives its whole width to the list and brings the same width back', async () => {
    // Arrange
    const { screen } = await renderApp(1728, { inspectorWidthPx: 400 })
    await expect.poll(readPanes).toEqual([1056, 400])

    // Act + Assert — hide
    await screen.getByRole('button', { name: 'Hide Inspector' }).click()
    await expect.poll(readPanes).toEqual([1456, 0])
    await expect
      .element(screen.getByText('Inside the Inspector'))
      .not.toBeVisible()

    // Act + Assert — show
    await screen.getByRole('button', { name: 'Show Inspector' }).click()
    await expect.poll(readPanes).toEqual([1056, 400])
    await expect.element(screen.getByText('Inside the Inspector')).toBeVisible()
  })

  test('opens at half of the space when it was hidden at launch and has no saved width', async () => {
    // Arrange
    const { screen } = await renderApp(1728, { inspectorOpen: false })
    await expect.poll(readPanes).toEqual([1456, 0])

    // Act
    await screen.getByRole('button', { name: 'Show Inspector' }).click()

    // Assert
    await expect.poll(readPanes).toEqual([728, 728])
  })

  test('the View menu shortcut hides it, ends the inspection and shows it again', async () => {
    // Arrange
    const { store } = await renderApp(1728)
    await expect.poll(readPanes).toEqual([728, 728])
    store.dispatch(selectSkill(skill))

    // Act + Assert
    pressMenuShortcut()
    await expect.poll(readPanes).toEqual([1456, 0])
    expect(store.getState().skills.selectedSkill).toBeNull()
    pressMenuShortcut()
    await expect.poll(readPanes).toEqual([728, 728])
  })

  test.each([
    // Too little for two panes of 264px, so the sidebar shrinks from 272px to its
    // smallest 240px. Alone, the list has room beside the whole sidebar.
    { windowWidthPx: 694, halfPx: 227, wholePx: 422 },
    { windowWidthPx: 666, halfPx: 213, wholePx: 394 },
  ])(
    'gives the whole space to the list in a $windowWidthPx px window, where both panes are below 264px',
    async ({ windowWidthPx, halfPx, wholePx }) => {
      // Arrange
      const { screen } = await renderApp(windowWidthPx)
      await expect.poll(readPanes).toEqual([halfPx, halfPx])

      // Act + Assert — hide
      await screen.getByRole('button', { name: 'Hide Inspector' }).click()
      await expect.poll(readPanes).toEqual([wholePx, 0])

      // Act + Assert — show
      await screen.getByRole('button', { name: 'Show Inspector' }).click()
      await expect.poll(readPanes).toEqual([halfPx, halfPx])
    },
  )

  test('leaves no gap after a launch with it hidden in a window too small for both panes', async () => {
    // Arrange + Act
    await renderApp(666, { inspectorOpen: false })

    // Assert
    await expect.poll(readPanes).toEqual([394, 0])
  })

  test('the View menu shortcut waits while a dialog is open', async () => {
    // Arrange — the widget picker of the Dashboard would vanish with it
    await renderApp(1728)
    await expect.poll(readPanes).toEqual([728, 728])
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    dialog.dataset['state'] = 'open'
    document.body.append(dialog)

    // Act + Assert
    pressMenuShortcut()
    await expect
      .element(page.getByRole('button', { name: 'Hide Inspector' }))
      .toBeVisible()
    expect(readPanes()).toEqual([728, 728])

    // Act + Assert — closed again
    dialog.remove()
    pressMenuShortcut()
    await expect.poll(readPanes).toEqual([1456, 0])
  })

  test('moves the focus from inside the Inspector to the button that brings it back', async () => {
    // Arrange
    const { screen } = await renderApp(1728)
    const inside = screen.getByText('Inside the Inspector').element()
    if (inside instanceof HTMLElement) inside.focus()

    // Act
    pressMenuShortcut()

    // Assert
    await expect
      .element(screen.getByRole('button', { name: 'Show Inspector' }))
      .toHaveFocus()
  })

  test('End on the separator hides it and hands the focus to the button', async () => {
    // Arrange
    const { screen, store } = await renderApp(1728, { inspectorWidthPx: 400 })
    await expect.poll(readPanes).toEqual([1056, 400])
    getSeparator().focus()

    // Act
    await userEvent.keyboard('{End}')

    // Assert — hidden, and the old width is still the one to come back to
    await expect.poll(readPanes).toEqual([1456, 0])
    await expect
      .element(screen.getByRole('button', { name: 'Show Inspector' }))
      .toHaveFocus()
    expect(store.getState().rendererPreferences.inspectorWidthPx).toBe(400)
  })
})

describe('dragging the separator', () => {
  test('saves the new width, and a wider window then gives the space to the list', async () => {
    // Arrange
    const { store, resizeWindow } = await renderApp(1200)
    await expect.poll(readPanes).toEqual([464, 464])

    // Act
    dragSeparator(64)

    // Assert
    await expect.poll(readPanes).toEqual([528, 400])
    expect(store.getState().rendererPreferences.inspectorWidthPx).toBe(400)
    resizeWindow(1728)
    await expect.poll(readPanes).toEqual([1056, 400])
  })

  test.each([
    { windowWidthPx: 1200, listWidthPx: 664 },
    { windowWidthPx: 1400, listWidthPx: 864 },
  ])(
    'stops at 264px in a $windowWidthPx px window and saves exactly that',
    async ({ windowWidthPx, listWidthPx }) => {
      // Arrange
      const { store } = await renderApp(windowWidthPx)
      await expect.poll(() => readPanes()[1]).toBeGreaterThan(264)

      // Act — past the floor, but less than half of it
      dragSeparator(readPanes()[1] - 264 + 60)

      // Assert
      await expect.poll(readPanes).toEqual([listWidthPx, 264])
      expect(store.getState().rendererPreferences.inspectorWidthPx).toBe(264)
    },
  )

  test('hides the Inspector when let go past half of its smallest width', async () => {
    // Arrange
    const { store } = await renderApp(1728, { inspectorWidthPx: 400 })
    await expect.poll(readPanes).toEqual([1056, 400])

    // Act
    dragSeparator(200, 390)

    // Assert
    await expect.poll(readPanes).toEqual([1456, 0])
    expect(store.getState().rendererPreferences.inspectorOpen).toBe(false)
    expect(store.getState().rendererPreferences.inspectorWidthPx).toBe(400)
  })

  test('changes nothing when dragged past that point and back before letting go', async () => {
    // Arrange
    const { store } = await renderApp(1728, { inspectorWidthPx: 400 })
    await expect.poll(readPanes).toEqual([1056, 400])
    store.dispatch(selectSkill(skill))

    // Act
    dragSeparator(390, 0)

    // Assert — the skill the user was reading is still there
    await expect.poll(readPanes).toEqual([1056, 400])
    expect(store.getState().rendererPreferences.inspectorOpen).toBe(true)
    expect(store.getState().skills.selectedSkill?.name).toBe('task')
  })

  test('a double-click goes back to half and saves it', async () => {
    // Arrange
    const { store } = await renderApp(1728, { inspectorWidthPx: 400 })
    await expect.poll(readPanes).toEqual([1056, 400])
    const { left } = getSeparator().getBoundingClientRect()

    // Act — on the 8px of the edge; the pixels left of it belong to the scrollbar
    document.elementFromPoint(left + 4, 100)?.dispatchEvent(
      new MouseEvent('dblclick', {
        bubbles: true,
        cancelable: true,
        clientX: left + 4,
        clientY: 100,
      }),
    )

    // Assert
    await expect.poll(readPanes).toEqual([728, 728])
    expect(store.getState().rendererPreferences.inspectorWidthPx).toBe(728)
  })
})

describe('the 264px floor', () => {
  test('stops the list pane at 264px however long ArrowLeft is held', async () => {
    // Arrange
    await renderApp(1200)
    await expect.poll(readPanes).toEqual([464, 464])
    getSeparator().focus()

    // Act
    for (let press = 0; press < 60; press++)
      await userEvent.keyboard('{ArrowLeft}')

    // Assert
    await expect.poll(readPanes).toEqual([264, 664])
  })

  test('holding ArrowRight stops at 264px once, and the next press hides the Inspector', async () => {
    // Arrange — one press moves the separator by 5% of 928px
    const { store } = await renderApp(1200, { inspectorWidthPx: 290 })
    await expect.poll(readPanes).toEqual([638, 290])
    getSeparator().focus()

    // Act + Assert
    await userEvent.keyboard('{ArrowRight}')
    await expect.poll(readPanes).toEqual([664, 264])
    await userEvent.keyboard('{ArrowRight}')
    await expect.poll(readPanes).toEqual([928, 0])
    expect(store.getState().rendererPreferences.inspectorOpen).toBe(false)
  })

  test('gives both panes exactly 264px in the smallest window', async () => {
    // Arrange + Act
    await renderApp(800)

    // Assert
    await expect.poll(readPanes).toEqual([264, 264])
  })
})

describe('the saved width in other window sizes', () => {
  test('comes back in full after the launch window grows from 1200px to the screen', async () => {
    // Arrange — 928px of space holds at most 664px beside the list
    const { store, resizeWindow } = await renderApp(1200, {
      inspectorWidthPx: 728,
    })
    await expect.poll(readPanes).toEqual([264, 664])

    // Act
    resizeWindow(1728)

    // Assert
    await expect.poll(readPanes).toEqual([728, 728])
    expect(store.getState().rendererPreferences.inspectorWidthPx).toBe(728)
  })

  test('stays hidden when the launch window grows', async () => {
    // Arrange
    const { resizeWindow } = await renderApp(1200, {
      inspectorOpen: false,
      inspectorWidthPx: 400,
    })
    await expect.poll(readPanes).toEqual([928, 0])

    // Act
    resizeWindow(1728)

    // Assert
    await expect.poll(readPanes).toEqual([1456, 0])
  })

  test('shrinks both panes instead of hiding an open Inspector when neither fits', async () => {
    // Arrange — an 800px window at zoom 1.2 has 667px to lay out
    const { store, resizeWindow } = await renderApp(1200, {
      inspectorWidthPx: 400,
    })
    await expect.poll(readPanes).toEqual([528, 400])

    // Act
    resizeWindow(666)

    // Assert
    await expect.poll(readPanes).toEqual([213, 213])
    expect(store.getState().rendererPreferences.inspectorOpen).toBe(true)
    expect(store.getState().rendererPreferences.inspectorWidthPx).toBe(400)

    // Act + Assert — room again
    resizeWindow(1200)
    await expect.poll(readPanes).toEqual([528, 400])
  })
})

describe('finding the Inspector edge', () => {
  test('hovering it shows a line and names both actions', async () => {
    // Arrange — the line takes its color from a theme, which the app sets at launch
    document.documentElement.classList.add('dark')
    onTestFinished(() => document.documentElement.classList.remove('dark'))
    const { screen } = await renderApp(1200)
    await expect.poll(readPanes).toEqual([464, 464])
    const line = getSeparator().querySelector('[data-edge-line]')
    if (line === null) throw new Error('line is not rendered')
    const readLineColor = (): string => getComputedStyle(line).backgroundColor
    expect(readLineColor()).toBe('rgba(0, 0, 0, 0)')

    // Act
    await screen.getByRole('separator', { name: 'Resize Inspector' }).hover()

    // Assert
    await expect
      .element(
        screen.getByRole('tooltip', {
          name: 'Drag to resize, double-click to reset',
        }),
      )
      .toBeInTheDocument()
    await expect.poll(readLineColor).not.toBe('rgba(0, 0, 0, 0)')
    expect(line.getBoundingClientRect().width).toBe(2)
  })

  test('shows no line, tooltip or resize cursor at the window edge while the Inspector is hidden', async () => {
    // Arrange
    const { screen } = await renderApp(1200, { inspectorOpen: false })
    await expect.poll(readPanes).toEqual([928, 0])
    const windowRight = screen
      .getByTestId('window')
      .element()
      .getBoundingClientRect().right

    // Act — the pointer rests on the last pixels of the window
    await userEvent.hover(screen.getByTestId('window'), {
      position: { x: 1198, y: 400 },
    })

    // Assert — longer than the 200ms that a tooltip waits
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(screen.getByRole('tooltip').query()).toBeNull()
    expect(getSeparator().getBoundingClientRect().width).toBe(0)
    expect(getSeparator().querySelector('[data-edge-line]')).toBeNull()
    const under = document.elementFromPoint(windowRight - 2, 400)
    expect(under?.closest('[role="separator"]')).toBeNull()
  })
})
