import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import { TooltipProvider } from '@/renderer/src/components/ui/tooltip'
import '@/renderer/src/styles/globals.css'
import { DEFAULT_SETTINGS } from '@/shared/settings'
import type { Agent, AgentId } from '@/shared/types'
import { toAbsolutePath, toSkillCount } from '@/shared/types'

const mockSettingsSet = vi.fn()
const mockRevealInFinder = vi.fn()
const mockOpenInTerminal = vi.fn()

const FIXTURE_AGENT: Agent = {
  id: 'claude-code',
  name: 'Claude Code',
  path: toAbsolutePath('/Users/test/.claude/skills'),
  exists: true,
  skillCount: toSkillCount(3),
  localSkillCount: toSkillCount(0),
}

beforeEach(() => {
  mockSettingsSet.mockReset()
  mockSettingsSet.mockResolvedValue(undefined)
  mockRevealInFinder.mockReset()
  mockRevealInFinder.mockResolvedValue({ ok: true })
  mockOpenInTerminal.mockReset()
  mockOpenInTerminal.mockResolvedValue({ ok: true })
  // Browser mode replaces the preload context bridge — install fakes for
  // every window.electron.* surface AgentItem can reach.
  vi.stubGlobal('electron', {
    settings: { set: mockSettingsSet },
    folder: {
      revealInFinder: mockRevealInFinder,
      openInTerminal: mockOpenInTerminal,
    },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/**
 * Build a store with the slices AgentItem subscribes to. `ui` is needed
 * because `selectedAgentId` drives the selected-styling branch, and
 * `agents` is needed for `setAgentToDelete`/cleanup target dispatchers.
 */
async function createStore(hiddenAgentIds: AgentId[] = []) {
  const { default: settingsReducer } =
    await import('@/renderer/src/redux/slices/settingsSlice')
  const { default: uiReducer } =
    await import('@/renderer/src/redux/slices/uiSlice')
  const { default: agentsReducer } =
    await import('@/renderer/src/redux/slices/agentsSlice')
  return configureStore({
    reducer: {
      settings: settingsReducer,
      ui: uiReducer,
      agents: agentsReducer,
    },
    preloadedState: {
      settings: { ...DEFAULT_SETTINGS, hiddenAgentIds },
    },
  })
}

async function renderItem(
  hiddenAgentIds: AgentId[] = [],
  agent: Agent = FIXTURE_AGENT,
) {
  const store = await createStore(hiddenAgentIds)
  const { AgentItem } = await import('./AgentItem')
  const screen = await render(
    <Provider store={store}>
      <TooltipProvider>
        <AgentItem agent={agent} />
      </TooltipProvider>
    </Provider>,
  )
  return { screen, store }
}

/**
 * Browser-mode regression: AgentItem gained a "Hide from sidebar" /
 * "Show in sidebar" menu item on this branch. These tests pin:
 *  - the right-click menu item opens with the correct label depending
 *    on whether the agent is currently hidden
 *  - selecting that item dispatches `settings:set` with the toggled
 *    hiddenAgentIds array
 *
 * Radix's DropdownMenu portals the content outside the trigger's DOM
 * subtree, so we drive interaction via `contextmenu` on the trigger
 * button (mirrors the production right-click flow).
 */
describe('Sidebar → AgentItem context menu', () => {
  test('offers "Hide from sidebar" in the right-click menu of a visible agent', async () => {
    // Arrange
    const { screen } = await renderItem([])
    const trigger = screen.getByRole('button', {
      name: /Filter skills by Claude Code/i,
    })

    // Act
    await trigger.click({ button: 'right' })

    // Assert
    await expect
      .element(screen.getByRole('menuitem', { name: 'Hide from sidebar' }))
      .toBeVisible()
  })

  test('offers "Show in sidebar" in the right-click menu of an already-hidden agent', async () => {
    // Hidden state flips the menu copy — without this branch users would
    // see "Hide from sidebar" on an already-hidden item with no obvious
    // way to restore it from the sidebar context menu.
    // Arrange
    const { screen } = await renderItem(['claude-code'])
    const trigger = screen.getByRole('button', {
      name: /Filter skills by Claude Code/i,
    })
    const triggerElement = trigger.element()

    // Act
    triggerElement.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    )

    // Assert
    await expect
      .element(screen.getByText(/^Show in sidebar$/))
      .toBeInTheDocument()
  })

  test('hides the agent from the sidebar when "Hide from sidebar" is clicked', async () => {
    // The whole point of the menu item — clicking it must reach the IPC
    // boundary with the toggled array. Without this assertion the menu
    // could silently no-op and only Settings → Agents would work.
    // Arrange
    const { screen } = await renderItem([])
    const trigger = screen.getByRole('button', {
      name: /Filter skills by Claude Code/i,
    })
    const triggerElement = trigger.element()
    triggerElement.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    )
    const hideItem = screen.getByText(/^Hide from sidebar$/)

    // Act
    await hideItem.click()

    // Assert
    expect(mockSettingsSet).toHaveBeenCalledWith({
      hiddenAgentIds: ['claude-code'],
    })
  })

  test('restores the agent to the sidebar when "Show in sidebar" is clicked', async () => {
    // Inverse path — toggling an already-hidden agent must remove it.
    // Arrange
    const { screen } = await renderItem(['claude-code'])
    const trigger = screen.getByRole('button', {
      name: /Filter skills by Claude Code/i,
    })
    const triggerElement = trigger.element()
    triggerElement.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    )
    const showItem = screen.getByText(/^Show in sidebar$/)

    // Act
    await showItem.click()

    // Assert
    expect(mockSettingsSet).toHaveBeenCalledWith({
      hiddenAgentIds: [],
    })
  })

  test('opens the agent skills folder in Finder when "Reveal in Finder" is clicked', async () => {
    // The folder action must reach the IPC boundary with the agent's own
    // path — a regression here would silently open the wrong (or no) folder.
    // Arrange
    const { screen } = await renderItem([])
    const trigger = screen.getByRole('button', {
      name: /Filter skills by Claude Code/i,
    })
    const triggerElement = trigger.element()
    triggerElement.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    )
    const revealItem = screen.getByText(/^Reveal in Finder$/)

    // Act
    await revealItem.click()

    // Assert
    expect(mockRevealInFinder).toHaveBeenCalledWith(
      '/Users/test/.claude/skills',
    )
  })

  test('opens the agent skills folder in a terminal when "Open in Terminal" is clicked', async () => {
    // Mirror of the Finder action — the terminal launch must target the
    // agent's path so the shell opens at the right working directory.
    // Arrange
    const { screen } = await renderItem([])
    const trigger = screen.getByRole('button', {
      name: /Filter skills by Claude Code/i,
    })
    const triggerElement = trigger.element()
    triggerElement.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    )
    const terminalItem = screen.getByText(/^Open in Terminal$/)

    // Act
    await terminalItem.click()

    // Assert
    expect(mockOpenInTerminal).toHaveBeenCalledWith(
      '/Users/test/.claude/skills',
    )
  })

  test('queues the agent for skills-folder deletion when "Delete skills folder" is clicked', async () => {
    // Clicking the destructive item must stage the agent in Redux so the
    // confirmation modal can mount — without it the menu would silently no-op.
    // Arrange
    const { screen, store } = await renderItem([])
    const trigger = screen.getByRole('button', {
      name: /Filter skills by Claude Code/i,
    })
    const triggerElement = trigger.element()
    triggerElement.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    )
    const deleteItem = screen.getByText('Delete skills folder…')

    // Act
    await deleteItem.click()

    // Assert
    expect(store.getState().agents.agentToDelete).toEqual(FIXTURE_AGENT)
  })

  test('opens the per-agent cleanup dialog when "Cleanup missing skills…" is clicked', async () => {
    // The cleanup item must target the agent by id so CleanupAgentDialog
    // mounts scoped to this agent — a wrong/empty target would clean nothing.
    // Arrange
    const { screen, store } = await renderItem([])
    const trigger = screen.getByRole('button', {
      name: /Filter skills by Claude Code/i,
    })
    const triggerElement = trigger.element()
    triggerElement.dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    )
    const cleanupItem = screen.getByText(/^Cleanup missing skills/)

    // Act
    await cleanupItem.click()

    // Assert
    expect(store.getState().ui.cleanupAgentTarget).toBe('claude-code')
  })
})

describe('Sidebar → AgentItem navigation', () => {
  test('shows an agent as a 32px sidebar row that still contains its 24px actions button', async () => {
    // Arrange / Act
    const { screen } = await renderItem()

    // Assert
    const row = screen.getByRole('button', {
      name: /Filter skills by Claude Code/i,
    })
    const actions = screen.getByRole('button', {
      name: 'Actions for Claude Code',
    })
    await expect.element(row).toBeVisible()
    expect(row.element().getBoundingClientRect().height).toBe(32)
    expect(actions.element().getBoundingClientRect().height).toBe(24)
  })

  test.each([
    ['Enter', '{Enter}'],
    ['Space', '[Space]'],
  ])('%s toggles the focused agent filter', async (_key, keystroke) => {
    // Arrange
    const { screen, store } = await renderItem()
    const agent = screen.getByRole('button', {
      name: /Filter skills by Claude Code/i,
    })
    agent.element().focus()
    expect(agent.element()).not.toHaveAttribute('aria-haspopup')
    await expect.element(agent).toHaveAttribute('aria-pressed', 'false')

    // Act
    await userEvent.keyboard(keystroke)

    // Assert
    expect(store.getState().ui.selectedAgentId).toBe('claude-code')
    await expect.element(agent).toHaveAttribute('aria-pressed', 'true')
    await userEvent.keyboard(keystroke)
    expect(store.getState().ui.selectedAgentId).toBeNull()
  })

  test.each([
    ['Shift+F10', '{Shift>}{F10}{/Shift}'],
    ['ContextMenu', '{ContextMenu}'],
  ])(
    '%s opens agent actions without changing the filter and Escape restores focus',
    async (_key, keystroke) => {
      // Arrange
      const { screen, store } = await renderItem()
      const agent = screen.getByRole('button', {
        name: /Filter skills by Claude Code/i,
      })
      agent.element().focus()

      // Act
      await userEvent.keyboard(keystroke)

      // Assert
      await expect
        .element(screen.getByRole('menuitem', { name: 'Reveal in Finder' }))
        .toHaveFocus()
      expect(store.getState().ui.selectedAgentId).toBeNull()
      await userEvent.keyboard('{Escape}')
      await expect.element(agent).toHaveFocus()
    },
  )

  test('clicking the actions button opens its menu without selecting the agent', async () => {
    // Arrange
    const { screen, store } = await renderItem()
    const actions = screen.getByRole('button', {
      name: 'Actions for Claude Code',
    })

    // Act
    await actions.click()

    // Assert
    await expect.element(screen.getByRole('menu')).toHaveFocus()
    expect(store.getState().ui.selectedAgentId).toBeNull()
    await userEvent.keyboard('{Escape}')
    await expect.element(actions).toHaveFocus()
  })

  test('after pointer input a click-only activation focuses the first action and Escape restores the trigger', async () => {
    // Arrange
    const { screen, store } = await renderItem()
    const actions = screen.getByRole('button', {
      name: 'Actions for Claude Code',
    })

    await screen
      .getByRole('button', { name: /Filter skills by Claude Code/ })
      .click()

    // Act
    actions
      .element()
      .dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      )

    // Assert
    await expect
      .element(screen.getByRole('menuitem', { name: 'Reveal in Finder' }))
      .toHaveFocus()
    expect(store.getState().ui.selectedAgentId).toBe('claude-code')
    await userEvent.keyboard('{Escape}')
    await expect.element(actions).toHaveFocus()
  })

  test.each([
    ['Enter', '{Enter}'],
    ['Space', '[Space]'],
  ])(
    '%s opens the agent actions button menu after tabbing from the filter',
    async (_key, keystroke) => {
      // Arrange
      const { screen, store } = await renderItem()
      const agent = screen.getByRole('button', {
        name: /Filter skills by Claude Code/i,
      })
      const actions = screen.getByRole('button', {
        name: 'Actions for Claude Code',
      })
      agent.element().focus()

      // Act
      await userEvent.keyboard('{Tab}')
      await expect.element(actions).toHaveFocus()
      await userEvent.keyboard(keystroke)

      // Assert
      await expect
        .element(screen.getByRole('menuitem', { name: 'Reveal in Finder' }))
        .toHaveFocus()
      expect(store.getState().ui.selectedAgentId).toBeNull()
      await userEvent.keyboard('{Escape}')
      await expect.element(actions).toHaveFocus()
    },
  )

  test('filters the skills list by the agent when clicked', async () => {
    // Arrange
    const { screen, store } = await renderItem([])

    // Act
    await screen
      .getByRole('button', { name: /Filter skills by Claude Code/i })
      .click()

    // Assert
    expect(store.getState().ui.selectedAgentId).toBe('claude-code')
  })

  test('names an older folder that still holds skills when the agent row gets focus', async () => {
    // Arrange
    const { screen } = await renderItem([], {
      ...FIXTURE_AGENT,
      id: 'antigravity',
      name: 'Antigravity',
      path: toAbsolutePath('/Users/test/.gemini/config/skills'),
      formerFolders: [
        {
          path: toAbsolutePath('/Users/test/.gemini/antigravity/skills'),
          skillCount: toSkillCount(1),
        },
      ],
    })

    // Act
    await userEvent.keyboard('{Tab}')

    // Assert
    await expect
      .element(screen.getByRole('tooltip'))
      .toHaveTextContent(
        '/Users/test/.gemini/config/skills/3 linked1 skill left in older folder /Users/test/.gemini/antigravity/skills/',
      )
  })
})

describe('Sidebar → AgentItem in a narrow sidebar', () => {
  const busyAgent: Agent = {
    ...FIXTURE_AGENT,
    skillCount: toSkillCount(102),
    localSkillCount: toSkillCount(24),
  }

  /** Renders the row at the width it gets in a sidebar. */
  async function renderAtWidth(widthPx: number, agent = busyAgent) {
    const { screen } = await renderItem([], agent)
    const row = screen
      .getByRole('button', { name: /Filter skills by Claude Code/ })
      .element().parentElement
    if (!row) throw new Error('row did not render')
    row.style.width = `${widthPx}px`
    return screen
  }

  test('shows the whole name and the whole counts at the 272px default', async () => {
    // Arrange / Act — 272px minus the 32px padding and the 1px edge. Short
    // counts, because the font of the Linux CI is wider than SF Pro.
    const screen = await renderAtWidth(239, {
      ...FIXTURE_AGENT,
      skillCount: toSkillCount(9),
      localSkillCount: toSkillCount(2),
    })

    // Assert
    for (const text of ['Claude Code', '9 linked, 2 local']) {
      const element = screen.getByText(text, { exact: true }).element()
      await expect.poll(() => element.scrollWidth - element.clientWidth).toBe(0)
    }
  })

  test('cuts the counts and never the name when the sidebar is 240px', async () => {
    // Arrange / Act
    const screen = await renderAtWidth(207)

    // Assert
    const name = screen.getByText('Claude Code', { exact: true }).element()
    const counts = screen
      .getByText('102 linked, 24 local', { exact: true })
      .element()
    await expect.poll(() => counts.scrollWidth > counts.clientWidth).toBe(true)
    expect(name.scrollWidth).toBe(name.clientWidth)
  })
})
