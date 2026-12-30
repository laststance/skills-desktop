import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import { TooltipProvider } from '@/renderer/src/components/ui/tooltip'
import '@/renderer/src/styles/globals.css'
import { toSearchQuery } from '@/shared/types'

const mockSourceGetStats = vi.fn()
const mockSkillsGetAll = vi.fn()
const mockScanStaleLockEntries = vi.fn()
const mockReadSkillLock = vi.fn()
const mockWriteText = vi.fn()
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

const SKILL_LOCK_PATH = '/Users/test/.agents/.skill-lock.json'
const SKILL_LOCK_TEXT = '{\n  "version": 3,\n  "skills": {}\n}\n'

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
  mockReadSkillLock.mockReset()
  mockReadSkillLock.mockResolvedValue({
    status: 'ready',
    kind: 'text',
    data: {
      name: '.skill-lock.json',
      content: SKILL_LOCK_TEXT,
      extension: '.json',
      lineCount: 4,
    },
  })
  mockWriteText.mockReset()
  mockWriteText.mockResolvedValue(undefined)
  vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(mockWriteText)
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
      readSkillLock: mockReadSkillLock,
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
  vi.restoreAllMocks()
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
  const { default: settingsReducer } =
    await import('@/renderer/src/redux/slices/settingsSlice')
  const { default: rendererPreferencesReducer } =
    await import('@/renderer/src/redux/slices/rendererPreferencesSlice')

  return configureStore({
    reducer: {
      ui: uiReducer,
      skills: skillsReducer,
      agents: agentsReducer,
      skillLock: skillLockReducer,
      protection: protectionReducer,
      settings: settingsReducer,
      rendererPreferences: rendererPreferencesReducer,
    },
  })
}

async function renderSourceCard() {
  const store = await createStore()
  const { SourceCard } = await import('./SourceCard')
  const screen = await render(
    <Provider store={store}>
      <TooltipProvider>
        <SourceCard />
      </TooltipProvider>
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

describe('Sidebar → SourceCard skill lock', () => {
  /** Source stats as the main process sends them while there is a skill lock. */
  const statsWithSkillLock = {
    path: '/Users/test/.agents/skills',
    skillCount: 2,
    totalSize: '4 KB',
    skillLockPath: SKILL_LOCK_PATH,
  }

  test('offers the skill lock before Refresh and the folder actions', async () => {
    // Arrange
    mockSourceGetStats.mockResolvedValue(statsWithSkillLock)

    // Act
    const { screen } = await renderSourceCard()

    // Assert
    await expect
      .element(screen.getByRole('button', { name: 'View .skill-lock.json' }))
      .toBeVisible()
    expect(
      screen
        .getByRole('button')
        .elements()
        .map((button) => button.getAttribute('aria-label')),
    ).toEqual([
      'View .skill-lock.json',
      'Refresh skills and agent status',
      'Source folder actions',
    ])
  })

  test('has no skill lock button before the stats load or without the file, and gets one after Refresh', async () => {
    // Arrange
    let sendStats: (stats: unknown) => void = () => undefined
    mockSourceGetStats.mockReturnValue(
      new Promise((resolve) => {
        sendStats = resolve
      }),
    )
    const { screen } = await renderSourceCard()
    const button = screen.getByRole('button', { name: 'View .skill-lock.json' })
    await expect.element(screen.getByText('~/.agents/skills')).toBeVisible()
    expect(button.query()).toBeNull()

    // Act: the stats arrive, and no file is there.
    sendStats({ ...statsWithSkillLock, skillLockPath: null })

    // Assert
    await expect.element(screen.getByText('2 skills')).toBeVisible()
    expect(button.query()).toBeNull()

    // Act: the user installs a skill in Terminal, then refreshes.
    mockSourceGetStats.mockResolvedValue(statsWithSkillLock)
    await screen.getByRole('button', { name: /^Refresh skills/i }).click()

    // Assert
    await expect.element(button).toBeVisible()
  })

  test('keeps every filter while the skill lock is opened, clicked and closed', async () => {
    // Arrange
    mockSourceGetStats.mockResolvedValue(statsWithSkillLock)
    const { screen, store } = await renderSourceCard()
    const { selectAgent, setSearchQuery, setSkillTypeFilter } =
      await import('@/renderer/src/redux/slices/uiSlice')
    store.dispatch(selectAgent('claude-code'))
    store.dispatch(setSearchQuery(toSearchQuery('task')))
    store.dispatch(setSkillTypeFilter('local'))

    // Act
    await screen.getByRole('button', { name: 'View .skill-lock.json' }).click()
    const dialog = screen.getByRole('dialog', { name: '.skill-lock.json' })
    await dialog.getByText(SKILL_LOCK_PATH).click()
    await dialog.getByText('"version"').first().click()
    await dialog.getByRole('button', { name: 'Close' }).click()

    // Assert
    await expect.poll(() => dialog.query()).toBeNull()
    // The focus is back on the button, but a tooltip would cover the path below it.
    await expect
      .element(screen.getByRole('button', { name: 'View .skill-lock.json' }))
      .toHaveFocus()
    expect(screen.getByRole('tooltip').query()).toBeNull()
    expect(store.getState().ui).toMatchObject({
      selectedAgentId: 'claude-code',
      searchQuery: 'task',
      skillTypeFilter: 'local',
    })
  })

  test('shows what is in the file now each time the skill lock is opened', async () => {
    // Arrange
    mockSourceGetStats.mockResolvedValue(statsWithSkillLock)
    const { screen } = await renderSourceCard()
    const button = screen.getByRole('button', { name: 'View .skill-lock.json' })
    await button.click()
    const dialog = screen.getByRole('dialog', { name: '.skill-lock.json' })
    await expect.element(dialog.getByText('"version"').first()).toBeVisible()
    await userEvent.keyboard('{Escape}')
    await expect.poll(() => dialog.query()).toBeNull()
    mockReadSkillLock.mockResolvedValue({
      status: 'ready',
      kind: 'text',
      data: {
        name: '.skill-lock.json',
        content: '{ "changed": true }',
        extension: '.json',
        lineCount: 1,
      },
    })

    // Act
    await button.click()

    // Assert
    await expect.element(dialog.getByText('"changed"').first()).toBeVisible()
    expect(dialog.getByText('"version"').query()).toBeNull()
  })

  test('returns the focus to its button when the skill lock is closed, or to Refresh when the button is gone', async () => {
    // Arrange
    mockSourceGetStats.mockResolvedValue(statsWithSkillLock)
    const { screen, store } = await renderSourceCard()
    const button = screen.getByRole('button', { name: 'View .skill-lock.json' })
    const dialog = screen.getByRole('dialog', { name: '.skill-lock.json' })
    await button.click()
    await expect.element(dialog).toBeVisible()

    // Act
    await userEvent.keyboard('{Escape}')

    // Assert
    await expect.element(button).toHaveFocus()

    // Act: a refresh behind the dialog finds that the file was deleted.
    await button.click()
    await expect.element(dialog).toBeVisible()
    mockSourceGetStats.mockResolvedValue({
      ...statsWithSkillLock,
      skillLockPath: null,
    })
    const { fetchSourceStats } =
      await import('@/renderer/src/redux/slices/uiSlice')
    await store.dispatch(fetchSourceStats())
    await expect.element(dialog.getByText(SKILL_LOCK_PATH)).toBeVisible()
    await userEvent.keyboard('{Escape}')

    // Assert
    await expect
      .element(screen.getByRole('button', { name: /^Refresh skills/i }))
      .toHaveFocus()
  })

  test.each([
    {
      code: 'missing',
      text: 'This file is no longer available. Refresh to update the list.',
    },
    { code: 'limit', text: 'This file exceeds the preview size limit.' },
    { code: 'denied', text: 'This file could not be read.' },
  ])(
    'says why the skill lock is not shown, and offers no copy: $code',
    async ({ code, text }) => {
      // Arrange
      mockSourceGetStats.mockResolvedValue(statsWithSkillLock)
      mockReadSkillLock.mockResolvedValue({ status: 'error', code })
      const { screen } = await renderSourceCard()

      // Act
      await screen
        .getByRole('button', { name: 'View .skill-lock.json' })
        .click()

      // Assert
      await expect.element(screen.getByText(text)).toBeVisible()
      await expect
        .element(screen.getByRole('button', { name: 'Copy' }))
        .toBeDisabled()
    },
  )

  test('says that the file is loading until the text arrives', async () => {
    // Arrange
    mockSourceGetStats.mockResolvedValue(statsWithSkillLock)
    mockReadSkillLock.mockReturnValue(new Promise(() => undefined))
    const { screen } = await renderSourceCard()

    // Act
    await screen.getByRole('button', { name: 'View .skill-lock.json' }).click()

    // Assert
    await expect.element(screen.getByText('Loading preview…')).toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: 'Copy' }))
      .toBeDisabled()
  })

  test('copies the exact text of the skill lock and says so', async () => {
    // Arrange
    mockSourceGetStats.mockResolvedValue(statsWithSkillLock)
    const { screen } = await renderSourceCard()
    await screen.getByRole('button', { name: 'View .skill-lock.json' }).click()

    // Act
    await screen.getByRole('button', { name: 'Copy' }).click()

    // Assert
    await expect
      .element(screen.getByRole('button', { name: 'Copied' }))
      .toBeVisible()
    expect(mockWriteText).toHaveBeenCalledExactlyOnceWith(
      '{\n  "version": 3,\n  "skills": {}\n}\n',
    )
    await expect
      .element(screen.getByRole('button', { name: 'Copy' }))
      .toBeVisible()
  })

  test('says in the dialog that a copy failed, because a toast would be behind it', async () => {
    // Arrange
    mockSourceGetStats.mockResolvedValue(statsWithSkillLock)
    mockWriteText.mockRejectedValue(new Error('denied'))
    const { screen } = await renderSourceCard()
    await screen.getByRole('button', { name: 'View .skill-lock.json' }).click()

    // Act
    await screen.getByRole('button', { name: 'Copy' }).click()

    // Assert
    await expect
      .element(screen.getByText('Could not copy the file'))
      .toBeVisible()
    expect(toastError).not.toHaveBeenCalled()
  })
})

describe('Sidebar → SourceCard border', () => {
  test('keeps an edge on all four sides while an agent is selected', async () => {
    // Arrange
    const { screen, store } = await renderSourceCard()
    const { selectAgent } = await import('@/renderer/src/redux/slices/uiSlice')
    const path = screen.getByText('~/.agents/skills')
    const card = screen
      .getByTitle('Click to clear filters and show all skills')
      .element()
    const leftWhenSelected = path.element().getBoundingClientRect().left

    // Act
    store.dispatch(selectAgent('claude-code'))

    // Assert — the left edge was transparent, so the box looked open
    await expect.poll(() => getComputedStyle(card).borderLeftWidth).toBe('1px')
    const style = getComputedStyle(card)
    await expect
      .poll(() => getComputedStyle(card).borderLeftColor)
      .toBe(style.borderRightColor)
    // The path stays where it was; the thicker edge takes its room from the padding
    expect(path.element().getBoundingClientRect().left).toBe(leftWhenSelected)
  })
})
