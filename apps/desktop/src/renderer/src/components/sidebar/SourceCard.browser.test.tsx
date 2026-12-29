import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { render } from 'vitest-browser-react'

import { toSearchQuery } from '@/shared/types'

const mockSourceGetStats = vi.fn()
const mockSkillsGetAll = vi.fn()
const mockScanStaleLockEntries = vi.fn()
const mockAgentsGetAll = vi.fn()
const mockProtectionCheck = vi.fn()
const mockRevealInFinder = vi.fn()
const mockOpenInTerminal = vi.fn()

// Spy on sonner so toast feedback (refresh failure) can be
// asserted directly instead of racing the portal-rendered toast DOM.
const toastError = vi.fn()
const toastInfo = vi.fn()
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    error: (...args: unknown[]) => toastError(...args),
    info: (...args: unknown[]) => toastInfo(...args),
    success: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
  }),
}))

beforeEach(() => {
  mockSourceGetStats.mockReset()
  mockSourceGetStats.mockResolvedValue({
    path: '/Users/test/.agents/skills',
    skillCount: 2,
    totalSize: '4 KB',
  })
  mockSkillsGetAll.mockReset()
  mockSkillsGetAll.mockResolvedValue([])
  mockScanStaleLockEntries.mockReset()
  mockScanStaleLockEntries.mockResolvedValue({
    status: 'ok',
    names: [],
    unprunable: [],
  })
  mockProtectionCheck.mockReset()
  mockProtectionCheck.mockResolvedValue({ records: [], unreadableRecords: [] })
  mockAgentsGetAll.mockReset()
  mockAgentsGetAll.mockResolvedValue([])
  mockRevealInFinder.mockReset()
  mockRevealInFinder.mockResolvedValue({ ok: true })
  mockOpenInTerminal.mockReset()
  mockOpenInTerminal.mockResolvedValue({ ok: true })
  toastError.mockReset()
  toastInfo.mockReset()
  // SourceCard's mount effect reads source stats through the preload bridge;
  // browser-mode tests replace that bridge, so each IPC surface is stubbed.
  vi.stubGlobal('electron', {
    source: {
      getStats: mockSourceGetStats,
    },
    skills: {
      getAll: mockSkillsGetAll,
      scanStaleLockEntries: mockScanStaleLockEntries,
    },
    agents: {
      getAll: mockAgentsGetAll,
    },
    protection: {
      check: mockProtectionCheck,
    },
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
 * Build the narrow store SourceCard reads and dispatches through.
 * @returns Redux store with real ui, skills, agents, skillLock and protection reducers.
 */
async function createStore() {
  const { default: uiReducer } =
    await import('@/renderer/src/redux/slices/uiSlice')
  const { default: skillsReducer } =
    await import('@/renderer/src/redux/slices/skillsSlice')
  const { default: agentsReducer } =
    await import('@/renderer/src/redux/slices/agentsSlice')
  const { default: skillLockReducer } =
    await import('@/renderer/src/redux/slices/skillLockSlice')
  const { default: protectionReducer } =
    await import('@/renderer/src/redux/slices/protectionSlice')

  return configureStore({
    reducer: {
      ui: uiReducer,
      skills: skillsReducer,
      agents: agentsReducer,
      skillLock: skillLockReducer,
      protection: protectionReducer,
    },
  })
}

async function renderSourceCard() {
  const store = await createStore()
  const { SourceCard } = await import('./SourceCard')
  const screen = await render(
    <Provider store={store}>
      <SourceCard />
    </Provider>,
  )
  return { screen, store }
}

describe('Sidebar → SourceCard navigation', () => {
  test('shows every installed skill by clearing filters when clicked', async () => {
    // Arrange
    const { screen, store } = await renderSourceCard()
    const { selectAgent, setSearchQuery } =
      await import('@/renderer/src/redux/slices/uiSlice')
    store.dispatch(selectAgent('claude-code'))
    store.dispatch(setSearchQuery(toSearchQuery('task')))

    // Act
    await screen.getByText('~/.agents/skills').click()

    // Assert
    expect(store.getState().ui.selectedAgentId).toBeNull()
    expect(store.getState().ui.searchQuery).toBe('')
  })

  test('resets a persisted skill-type filter and excludes when the card is clicked', async () => {
    // Arrange — 'orphan' plus an exclude carried over from an agent view.
    // selectAgent no longer resets the type axes, so the card's clear-all
    // contract has to reset them explicitly or the click strands the list on
    // an invisible orphan/type filter.
    const { screen, store } = await renderSourceCard()
    const { selectAgent, setSkillTypeFilter, toggleExcludedSkillTypeFilter } =
      await import('@/renderer/src/redux/slices/uiSlice')
    store.dispatch(selectAgent('claude-code'))
    store.dispatch(setSkillTypeFilter('orphan'))
    // 'gstack' is the only exclude getAvailableExcludeTypes('orphan') allows —
    // a 'local' toggle here would no-op and leave the assert below vacuous.
    store.dispatch(toggleExcludedSkillTypeFilter('gstack'))
    expect(store.getState().ui.excludedSkillTypeFilters).toEqual(['gstack'])

    // Act
    await screen.getByText('~/.agents/skills').click()

    // Assert — source view restored with every filter axis cleared
    expect(store.getState().ui.selectedAgentId).toBeNull()
    expect(store.getState().ui.skillTypeFilter).toBe('all')
    expect(store.getState().ui.excludedSkillTypeFilters).toEqual([])
  })
})

describe('Sidebar → SourceCard refresh', () => {
  test('reloads stats, skills, and agents when Refresh is clicked', async () => {
    // Arrange
    const { screen } = await renderSourceCard()
    // Mount already fetched stats once; clear so we count only the refresh.
    mockSourceGetStats.mockClear()

    // Act
    await screen.getByRole('button', { name: /^Refresh skills/i }).click()

    // Assert
    await vi.waitFor(() => {
      expect(mockSourceGetStats).toHaveBeenCalled()
      expect(mockSkillsGetAll).toHaveBeenCalled()
      expect(mockAgentsGetAll).toHaveBeenCalled()
    })
  })

  test('updates the stale lock entries when Refresh is clicked', async () => {
    // Arrange — a record went stale since the last scan.
    mockScanStaleLockEntries.mockResolvedValue({
      status: 'ok',
      names: ['deleted-skill'],
      unprunable: [],
    })
    const { screen, store } = await renderSourceCard()

    // Act
    await screen.getByRole('button', { name: /^Refresh skills/i }).click()

    // Assert
    await expect
      .poll(() => store.getState().skillLock.staleNames)
      .toEqual(['deleted-skill'])
  })

  test('saves the last edits of protected skills when Refresh is clicked', async () => {
    // Arrange: the check in the main process saves a new backup version.
    const { screen } = await renderSourceCard()

    // Act
    await screen.getByRole('button', { name: /^Refresh skills/i }).click()

    // Assert
    await expect.poll(() => mockProtectionCheck.mock.calls.length).toBe(1)
  })

  test('shows no failure toast when only the lock scan rejects', async () => {
    // Arrange
    mockScanStaleLockEntries.mockRejectedValue(new Error('IPC failed'))
    const { screen, store } = await renderSourceCard()

    // Act
    await screen.getByRole('button', { name: /^Refresh skills/i }).click()

    // Assert — wait until the scan and the whole refresh have settled.
    await expect
      .poll(() => store.getState().skillLock.status)
      .toBe('unavailable')
    await expect
      .element(
        screen.getByRole('button', { name: 'Refresh skills and agent status' }),
      )
      .toBeEnabled()
    expect(toastError).not.toHaveBeenCalled()
  })

  test('shows a failure toast when a refresh request rejects', async () => {
    // Arrange — agents refetch fails, so the Promise.all unwrap rejects.
    mockAgentsGetAll.mockRejectedValue(new Error('network down'))
    const { screen } = await renderSourceCard()

    // Act
    await screen.getByRole('button', { name: /^Refresh skills/i }).click()

    // Assert
    await vi.waitFor(() => {
      expect(toastError).toHaveBeenCalledWith('Failed to refresh data')
    })
  })
})

describe('Sidebar → SourceCard folder actions', () => {
  test('opens the folder-actions menu when the kebab button is clicked', async () => {
    // Arrange
    const { screen } = await renderSourceCard()
    // Wait for stats so the kebab trigger is enabled.
    await expect.element(screen.getByText('2 skills')).toBeInTheDocument()

    // Act
    await screen.getByRole('button', { name: /Source folder actions/i }).click()

    // Assert
    await expect
      .element(screen.getByText('Reveal in Finder'))
      .toBeInTheDocument()
  })

  test('reveals the source directory in Finder from the menu', async () => {
    // Arrange
    const { screen } = await renderSourceCard()
    await expect.element(screen.getByText('2 skills')).toBeInTheDocument()
    await screen.getByRole('button', { name: /Source folder actions/i }).click()

    // Act
    await screen.getByText('Reveal in Finder').click()

    // Assert
    expect(mockRevealInFinder).toHaveBeenCalledWith(
      '/Users/test/.agents/skills',
    )
  })

  test('opens the source directory in Terminal from the menu', async () => {
    // Arrange
    const { screen } = await renderSourceCard()
    await expect.element(screen.getByText('2 skills')).toBeInTheDocument()
    await screen.getByRole('button', { name: /Source folder actions/i }).click()

    // Act
    await screen.getByText('Open in Terminal').click()

    // Assert
    expect(mockOpenInTerminal).toHaveBeenCalledWith(
      '/Users/test/.agents/skills',
    )
  })

  test('opens the folder-actions menu when the card is right-clicked', async () => {
    // Arrange
    const { screen } = await renderSourceCard()
    await expect.element(screen.getByText('2 skills')).toBeInTheDocument()
    const path = screen.getByText('~/.agents/skills')

    // Act — right-click the card body to open the same menu the kebab opens.
    path
      .element()
      .dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
      )

    // Assert
    await expect
      .element(screen.getByText('Reveal in Finder'))
      .toBeInTheDocument()
  })

  test('keeps the folder-actions menu closed when right-clicked before stats load', async () => {
    // Arrange — stats fetch never resolves, so sourceStats stays null and the
    // right-click guard must no-op rather than opening an actionless menu.
    mockSourceGetStats.mockReset()
    mockSourceGetStats.mockReturnValue(new Promise(() => {}))
    const { screen } = await renderSourceCard()
    const path = screen.getByText('~/.agents/skills')

    // Act
    path
      .element()
      .dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
      )

    // Assert
    expect(document.body.textContent).not.toContain('Reveal in Finder')
  })

  test('closes the folder-actions menu when dismissed with Escape', async () => {
    // Arrange
    const { screen } = await renderSourceCard()
    await expect.element(screen.getByText('2 skills')).toBeInTheDocument()
    await screen.getByRole('button', { name: /Source folder actions/i }).click()
    await expect
      .element(screen.getByText('Reveal in Finder'))
      .toBeInTheDocument()

    // Act
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    )

    // Assert
    await vi.waitFor(() => {
      expect(document.body.textContent).not.toContain('Reveal in Finder')
    })
  })
})

describe('Sidebar → SourceCard unreadable source folder', () => {
  test('explains a source folder it could not open instead of reporting zero skills', async () => {
    // Arrange: the main process could not readdir ~/.agents/skills.
    mockSourceGetStats.mockResolvedValue({
      path: '/Users/test/.agents/skills',
      skillCount: 0,
      totalSize: '0 B',
      isUnreadable: true,
    })

    // Act
    const { screen } = await renderSourceCard()

    // Assert: "0 skills" would send the user reinstalling skills they still have.
    await expect
      .element(
        screen.getByText('Folder could not be read — check its permissions'),
      )
      .toBeInTheDocument()
    expect(screen.getByText('0 skills').query()).toBeNull()
  })

  test('says "1 skill" when the source folder holds one skill', async () => {
    // Arrange
    mockSourceGetStats.mockResolvedValue({
      path: '/Users/test/.agents/skills',
      skillCount: 1,
      totalSize: '4 KB',
      isUnreadable: false,
    })

    // Act
    const { screen } = await renderSourceCard()

    // Assert
    await expect
      .element(screen.getByText('1 skill', { exact: true }))
      .toBeVisible()
  })

  test('shows the skill count for a source folder it could read', async () => {
    // Arrange: the default stats stub reports a readable folder.

    // Act
    const { screen } = await renderSourceCard()

    // Assert: the warning must not replace the count on a healthy folder.
    await expect.element(screen.getByText('2 skills')).toBeInTheDocument()
    expect(
      screen
        .getByText('Folder could not be read — check its permissions')
        .query(),
    ).toBeNull()
  })
})

test('removes global Sync while retaining source refresh and folder actions', async () => {
  // Arrange + Act
  const { screen } = await renderSourceCard()
  // Assert
  await expect
    .element(screen.getByRole('button', { name: 'Sync', exact: true }))
    .not.toBeInTheDocument()
  await expect
    .element(
      screen.getByRole('button', { name: 'Refresh skills and agent status' }),
    )
    .toBeVisible()
  await expect
    .element(screen.getByRole('button', { name: 'Source folder actions' }))
    .toBeVisible()
})
