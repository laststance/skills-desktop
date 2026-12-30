import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import { TooltipProvider } from '@/renderer/src/components/ui/tooltip'
import rendererPreferencesReducer from '@/renderer/src/redux/slices/rendererPreferencesSlice'
// The toggle alignment test measures real utilities, so load the app stylesheet.
import '@/renderer/src/styles/globals.css'
import { DEFAULT_SETTINGS } from '@/shared/settings'
import type {
  Agent,
  BulkDeleteResult,
  BulkUnlinkResult,
  FilesystemEntryIdentity,
  Skill,
  SkillName,
  SymlinkInfo,
} from '@/shared/types'
import {
  toUnixTimestampMs,
  toAbsolutePath,
  toFileSizeBytes,
  toSkillCount,
  toSkillName,
  toSymlinkCount,
  tombstoneId,
} from '@/shared/types'

const mockUnlinkManyFromAgent = vi.fn()
const mockDeleteSkills = vi.fn()
const mockOnDeleteProgress = vi.fn(() => (): void => {})
const mockRefreshAllData = vi.hoisted(() => vi.fn())

vi.mock('../background/BackgroundAttribution', () => ({
  BackgroundAttribution: () => <p>Photographer credit</p>,
}))
vi.mock('../skills/SkillsList', () => ({
  SkillsList: () => null,
}))
vi.mock('../skills/SearchBox', () => ({
  SearchBox: () => null,
}))
vi.mock('../skills/UnlinkDialog', () => ({
  UnlinkDialog: () => null,
}))
vi.mock('../skills/AddSymlinkModal', () => ({
  AddSymlinkModal: () => null,
}))
vi.mock('../skills/CopyToAgentsModal', () => ({
  CopyToAgentsModal: () => null,
}))
vi.mock('../sidebar/SyncResultDialog', () => ({
  SyncResultDialog: () => null,
}))
vi.mock('../skills/UndoToast', () => ({
  UndoToast: () => null,
}))
vi.mock('../../redux/thunks', () => ({
  refreshAllData: mockRefreshAllData,
}))
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    custom: vi.fn(() => 'toast-id'),
    dismiss: vi.fn(),
  }),
}))

const CURSOR_AGENT: Agent = {
  id: 'cursor',
  name: 'Cursor',
  path: toAbsolutePath('/Users/test/.cursor/skills'),
  exists: true,
  skillCount: toSkillCount(3),
  localSkillCount: toSkillCount(0),
}

/**
 * Build a source skill with one Cursor slot for list header integration tests.
 * @param name - Skill name shown in Redux and bulk payloads.
 * @param status - Cursor symlink status for this row.
 * @returns Skill fixture loaded through the real skills reducer.
 * @example makeCursorSkill('task', 'valid').symlinks[0]?.status // => 'valid'
 */
function makeCursorSkill(
  name: SkillName,
  status: SymlinkInfo['status'],
  slotName: SkillName = name,
): Skill {
  return {
    name,
    description: '',
    path: toAbsolutePath(`/Users/test/.agents/skills/${slotName}`),
    symlinkCount: toSymlinkCount(status === 'missing' ? 0 : 1),
    symlinks: [
      {
        agentId: 'cursor',
        agentName: 'Cursor',
        status,
        linkPath: toAbsolutePath(`/Users/test/.cursor/skills/${slotName}`),
        targetPath: toAbsolutePath(`/Users/test/.agents/skills/${slotName}`),
        isLocal: false,
      },
    ],
    isSource: true,
    isOrphan: false,
  }
}

/**
 * Render MainContent with the real InstalledListHeader and lightweight child
 * mocks. The store runs the app's listener middleware, so an agent switch
 * or a failed refresh clears the selection the way it does in the app.
 * @returns Browser screen and Redux store used by the mounted MainContent.
 * @example const { screen, store } = await renderMainContentWithListHeader()
 */
async function renderMainContentWithListHeader() {
  const [
    { default: uiReducer },
    { default: skillsReducer },
    { default: skillLockReducer },
    { default: agentsReducer },
    { default: bookmarksReducer },
    { default: settingsReducer },
    { default: protectionReducer },
    { listenerMiddleware },
    { MainContent },
  ] = await Promise.all([
    import('@/renderer/src/redux/slices/uiSlice'),
    import('@/renderer/src/redux/slices/skillsSlice'),
    import('@/renderer/src/redux/slices/skillLockSlice'),
    import('@/renderer/src/redux/slices/agentsSlice'),
    import('@/renderer/src/redux/slices/bookmarkSlice'),
    import('@/renderer/src/redux/slices/settingsSlice'),
    import('@/renderer/src/redux/slices/protectionSlice'),
    import('@/renderer/src/redux/listener'),
    import('./MainContent'),
  ])
  const store = configureStore({
    reducer: {
      rendererPreferences: rendererPreferencesReducer,
      ui: uiReducer,
      skills: skillsReducer,
      skillLock: skillLockReducer,
      agents: agentsReducer,
      bookmarks: bookmarksReducer,
      settings: settingsReducer,
      protection: protectionReducer,
    },
    preloadedState: {
      settings: { ...DEFAULT_SETTINGS },
    },
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware().prepend(listenerMiddleware.middleware),
  })
  const screen = await render(
    <Provider store={store}>
      <TooltipProvider>
        <MainContent />
      </TooltipProvider>
    </Provider>,
  )
  return { screen, store }
}

describe('MainContent list header integration', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockOnDeleteProgress.mockImplementation(() => (): void => {})
    mockUnlinkManyFromAgent.mockResolvedValue({
      items: [
        {
          skillName: 'valid-header-task',
          outcome: 'unlinked',
        },
      ],
    })
    vi.stubGlobal('electron', {
      skills: {
        onDeleteProgress: mockOnDeleteProgress,
        unlinkManyFromAgent: mockUnlinkManyFromAgent,
        deleteSkills: mockDeleteSkills,
      },
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('reverses the alphabetical sort order when the user clicks the list header sort toggle', async () => {
    // Arrange
    const { screen, store } = await renderMainContentWithListHeader()
    expect(store.getState().ui.sortOrder).toBe('asc')

    // Act
    await screen
      .getByRole('button', { name: 'Name, sorted A to Z, click to reverse' })
      .click()

    // Assert
    expect(store.getState().ui.sortOrder).toBe('desc')
    await expect
      .element(
        screen.getByRole('button', {
          name: 'Name, sorted Z to A, click to reverse',
        }),
      )
      .toBeVisible()
  })

  test('master checkbox selects only the linked Cursor row, keeping broken and inaccessible rows out of the unlink payload', async () => {
    // Arrange — Cursor view; the broken row is ticked but not eligible.
    const { screen, store } = await renderMainContentWithListHeader()
    const { fetchAgents } =
      await import('@/renderer/src/redux/slices/agentsSlice')
    const { selectAgent } = await import('@/renderer/src/redux/slices/uiSlice')
    const { fetchSkills, toggleSelection } =
      await import('@/renderer/src/redux/slices/skillsSlice')
    const metadataName = toSkillName('valid-header-task')
    const slotName = toSkillName('valid-header-folder')
    store.dispatch(fetchAgents.fulfilled([CURSOR_AGENT], 'agents-req'))
    store.dispatch(selectAgent('cursor'))
    store.dispatch(
      fetchSkills.fulfilled(
        [
          makeCursorSkill(metadataName, 'valid', slotName),
          makeCursorSkill(toSkillName('broken-header-task'), 'broken'),
          makeCursorSkill(
            toSkillName('inaccessible-header-task'),
            'inaccessible',
          ),
        ],
        'skills-req',
      ),
    )
    store.dispatch(toggleSelection(toSkillName('broken-header-task')))
    await expect.element(screen.getByText('+1 not eligible')).toBeVisible()
    expect(screen.getByText(/hidden by filter/).query()).toBeNull()

    // Act
    await screen
      .getByRole('checkbox', { name: 'Select all 1 visible skill' })
      .click()
    await screen
      .getByRole('button', { name: 'Unlink selected skill from Cursor' })
      .click()
    await screen.getByRole('button', { name: 'Unlink' }).click()

    // Assert
    await expect.poll(() => mockUnlinkManyFromAgent.mock.calls.length).toBe(1)
    expect(mockUnlinkManyFromAgent).toHaveBeenCalledWith({
      agentId: 'cursor',
      items: [
        {
          skillName: 'valid-header-task',
          linkPath: '/Users/test/.cursor/skills/valid-header-folder',
          targetPath: '/Users/test/.agents/skills/valid-header-folder',
        },
      ],
    })
  })

  test('leaves nothing selected when the user switches views while an Unlink runs and it then fails', async () => {
    // Arrange — two linked Cursor rows are ticked and their Unlink is held
    // open, so the view switch lands mid-op.
    const { screen, store } = await renderMainContentWithListHeader()
    const { fetchAgents } =
      await import('@/renderer/src/redux/slices/agentsSlice')
    const { selectAgent } = await import('@/renderer/src/redux/slices/uiSlice')
    const { fetchSkills, toggleSelection } =
      await import('@/renderer/src/redux/slices/skillsSlice')
    store.dispatch(fetchAgents.fulfilled([CURSOR_AGENT], 'agents-req'))
    store.dispatch(selectAgent('cursor'))
    store.dispatch(
      fetchSkills.fulfilled(
        [
          makeCursorSkill(toSkillName('task-one'), 'valid'),
          makeCursorSkill(toSkillName('task-two'), 'valid'),
        ],
        'skills-req',
      ),
    )
    store.dispatch(toggleSelection(toSkillName('task-one')))
    store.dispatch(toggleSelection(toSkillName('task-two')))
    let rejectUnlink: (reason: Error) => void = () => {}
    mockUnlinkManyFromAgent.mockReturnValue(
      new Promise<never>((_resolve, reject) => {
        rejectUnlink = reject
      }),
    )
    await screen
      .getByRole('button', { name: 'Unlink 2 selected skills from Cursor' })
      .click()
    await screen.getByRole('button', { name: 'Unlink' }).click()
    await expect.poll(() => mockUnlinkManyFromAgent.mock.calls.length).toBe(1)

    // Act — back to the global view, then the held Unlink fails.
    store.dispatch(selectAgent(null))
    rejectUnlink(new Error('Socket closed'))

    // Assert — the failure hand-off never re-ticks the cleared rows.
    await expect.poll(() => mockRefreshAllData.mock.calls.length).toBe(1)
    expect(store.getState().skills.selectedSkillNames).toEqual([])
    await expect
      .element(
        screen.getByRole('button', {
          name: 'Name, sorted A to Z, click to reverse',
        }),
      )
      .toBeEnabled()
    expect(screen.getByText(/\d+ selected/).query()).toBeNull()
  })

  test('leaves nothing selected when the user switches views while an Unlink runs and it then partly fails', async () => {
    // Arrange — two linked Cursor rows are ticked and their Unlink is held
    // open, so the view switch lands mid-op.
    const { screen, store } = await renderMainContentWithListHeader()
    const { fetchAgents } =
      await import('@/renderer/src/redux/slices/agentsSlice')
    const { selectAgent } = await import('@/renderer/src/redux/slices/uiSlice')
    const { fetchSkills, toggleSelection } =
      await import('@/renderer/src/redux/slices/skillsSlice')
    store.dispatch(fetchAgents.fulfilled([CURSOR_AGENT], 'agents-req'))
    store.dispatch(selectAgent('cursor'))
    store.dispatch(
      fetchSkills.fulfilled(
        [
          makeCursorSkill(toSkillName('task-one'), 'valid'),
          makeCursorSkill(toSkillName('task-two'), 'valid'),
        ],
        'skills-req',
      ),
    )
    store.dispatch(toggleSelection(toSkillName('task-one')))
    store.dispatch(toggleSelection(toSkillName('task-two')))
    let resolveUnlink: (result: BulkUnlinkResult) => void = () => {}
    mockUnlinkManyFromAgent.mockReturnValue(
      new Promise<BulkUnlinkResult>((resolve) => {
        resolveUnlink = resolve
      }),
    )
    await screen
      .getByRole('button', { name: 'Unlink 2 selected skills from Cursor' })
      .click()
    await screen.getByRole('button', { name: 'Unlink' }).click()
    await expect.poll(() => mockUnlinkManyFromAgent.mock.calls.length).toBe(1)

    // Act — back to the global view, then the held Unlink returns one failure.
    store.dispatch(selectAgent(null))
    resolveUnlink({
      items: [
        { skillName: toSkillName('task-one'), outcome: 'unlinked' },
        {
          skillName: toSkillName('task-two'),
          outcome: 'error',
          error: { message: 'EPERM' },
        },
      ],
    })

    // Assert — the hand-off only narrows, so the failed row is not re-ticked.
    await expect.poll(() => mockRefreshAllData.mock.calls.length).toBe(1)
    expect(store.getState().skills.selectedSkillNames).toEqual([])
    await expect
      .element(
        screen.getByRole('button', {
          name: 'Name, sorted A to Z, click to reverse',
        }),
      )
      .toBeEnabled()
    expect(screen.getByText(/\d+ selected/).query()).toBeNull()
  })

  test('leaves nothing selected when the user switches views while a Delete runs and it then fails', async () => {
    // Arrange — two global rows are ticked and their Delete is held open, so
    // the switch to Cursor's view lands mid-op.
    const { screen, store } = await renderMainContentWithListHeader()
    const { fetchAgents } =
      await import('@/renderer/src/redux/slices/agentsSlice')
    const { selectAgent } = await import('@/renderer/src/redux/slices/uiSlice')
    const { fetchSkills, toggleSelection } =
      await import('@/renderer/src/redux/slices/skillsSlice')
    const reviewedIdentity: FilesystemEntryIdentity = {
      kind: 'directory',
      dev: 1,
      ino: 2,
      size: toFileSizeBytes(96),
      ctimeMs: toUnixTimestampMs(3),
      mtimeMs: toUnixTimestampMs(4),
    }
    store.dispatch(fetchAgents.fulfilled([CURSOR_AGENT], 'agents-req'))
    store.dispatch(
      fetchSkills.fulfilled(
        [
          {
            ...makeCursorSkill(toSkillName('task-one'), 'valid'),
            filesystemIdentity: reviewedIdentity,
          },
          {
            ...makeCursorSkill(toSkillName('task-two'), 'valid'),
            filesystemIdentity: reviewedIdentity,
          },
        ],
        'skills-req',
      ),
    )
    store.dispatch(toggleSelection(toSkillName('task-one')))
    store.dispatch(toggleSelection(toSkillName('task-two')))
    let rejectDelete: (reason: Error) => void = () => {}
    mockDeleteSkills.mockReturnValueOnce(
      new Promise<never>((_resolve, reject) => {
        rejectDelete = reject
      }),
    )
    await screen
      .getByRole('button', { name: 'Move 2 selected skills to app trash' })
      .click()
    await screen.getByRole('button', { name: /^Delete$/ }).click()
    await expect.poll(() => mockDeleteSkills.mock.calls.length).toBe(1)

    // Act — over to Cursor's view, then the held Delete fails.
    store.dispatch(selectAgent('cursor'))
    rejectDelete(new Error('Disk offline'))

    // Assert — the failure hand-off never re-ticks the cleared rows, which
    // Cursor's Unlink would otherwise act on.
    await expect.poll(() => mockRefreshAllData.mock.calls.length).toBe(1)
    expect(store.getState().skills.selectedSkillNames).toEqual([])
    await expect
      .element(
        screen.getByRole('button', {
          name: 'Name, sorted A to Z, click to reverse',
        }),
      )
      .toBeEnabled()
    expect(screen.getByText(/\d+ selected/).query()).toBeNull()
  })

  test('leaves nothing selected when the user switches views while a Delete runs and it then partly fails', async () => {
    // Arrange — two global rows are ticked and their Delete is held open, so
    // the switch to Cursor's view lands mid-op.
    const { screen, store } = await renderMainContentWithListHeader()
    const { fetchAgents } =
      await import('@/renderer/src/redux/slices/agentsSlice')
    const { selectAgent } = await import('@/renderer/src/redux/slices/uiSlice')
    const { fetchSkills, toggleSelection } =
      await import('@/renderer/src/redux/slices/skillsSlice')
    const reviewedIdentity: FilesystemEntryIdentity = {
      kind: 'directory',
      dev: 1,
      ino: 2,
      size: toFileSizeBytes(96),
      ctimeMs: toUnixTimestampMs(3),
      mtimeMs: toUnixTimestampMs(4),
    }
    store.dispatch(fetchAgents.fulfilled([CURSOR_AGENT], 'agents-req'))
    store.dispatch(
      fetchSkills.fulfilled(
        [
          {
            ...makeCursorSkill(toSkillName('task-one'), 'valid'),
            filesystemIdentity: reviewedIdentity,
          },
          {
            ...makeCursorSkill(toSkillName('task-two'), 'valid'),
            filesystemIdentity: reviewedIdentity,
          },
        ],
        'skills-req',
      ),
    )
    store.dispatch(toggleSelection(toSkillName('task-one')))
    store.dispatch(toggleSelection(toSkillName('task-two')))
    let resolveDelete: (result: BulkDeleteResult) => void = () => {}
    mockDeleteSkills.mockReturnValueOnce(
      new Promise<BulkDeleteResult>((resolve) => {
        resolveDelete = resolve
      }),
    )
    await screen
      .getByRole('button', { name: 'Move 2 selected skills to app trash' })
      .click()
    await screen.getByRole('button', { name: /^Delete$/ }).click()
    await expect.poll(() => mockDeleteSkills.mock.calls.length).toBe(1)

    // Act — over to Cursor's view, then the held Delete returns one failure.
    store.dispatch(selectAgent('cursor'))
    resolveDelete({
      items: [
        {
          skillName: toSkillName('task-one'),
          outcome: 'deleted',
          tombstoneId: tombstoneId('1729180800000-task-one-a1b2c3d4'),
          removed: [
            {
              path: toAbsolutePath('/Users/me/.agents/skills/task-one'),
              kind: 'folder',
            },
            {
              path: toAbsolutePath('/Users/me/.cursor/skills/task-one'),
              kind: 'symlink',
            },
          ],
        },
        {
          skillName: toSkillName('task-two'),
          outcome: 'error',
          error: { message: 'EBUSY' },
        },
      ],
    })

    // Assert — the hand-off only narrows, so Cursor's Unlink never inherits
    // the failed row.
    await expect.poll(() => mockRefreshAllData.mock.calls.length).toBe(1)
    expect(store.getState().skills.selectedSkillNames).toEqual([])
    await expect
      .element(
        screen.getByRole('button', {
          name: 'Name, sorted A to Z, click to reverse',
        }),
      )
      .toBeEnabled()
    expect(screen.getByText(/\d+ selected/).query()).toBeNull()
  })

  test('ends the view strip with the Inspector button at the right edge of the list header in both views', async () => {
    // Arrange
    const { screen } = await renderMainContentWithListHeader()
    const toggle = screen.getByRole('radiogroup', { name: 'Skills view' })
    const inspectorButton = screen.getByRole('button', {
      name: 'Hide Inspector',
    })
    const listHeader = screen.getByRole('group', { name: 'List header' })
    /** Distance the button sticks out past the header; 0 means aligned. */
    const measureOverhang = (): number =>
      inspectorButton.element().getBoundingClientRect().right -
      listHeader.element().getBoundingClientRect().right

    // Assert — List view. Poll: globals.css lands a tick late.
    await expect.poll(measureOverhang).toBeCloseTo(0, 0)
    expect(toggle.element().getBoundingClientRect().right).toBeLessThan(
      inspectorButton.element().getBoundingClientRect().left,
    )

    // Act
    await screen.getByRole('radio', { name: 'Tree' }).click()

    // Assert — Tree view keeps the same edge.
    await expect
      .element(screen.getByRole('radio', { name: 'Tree' }))
      .toBeChecked()
    await expect.poll(measureOverhang).toBeCloseTo(0, 0)
  })

  test('shows Collapse all in Tree view only', async () => {
    // Arrange
    const { screen } = await renderMainContentWithListHeader()
    const collapseAll = screen.getByRole('button', {
      name: 'Collapse all skills',
    })
    await expect
      .element(screen.getByRole('radio', { name: 'List' }))
      .toBeChecked()
    expect(collapseAll.query()).toBeNull()

    // Act
    await screen.getByRole('radio', { name: 'Tree' }).click()

    // Assert: 24px at the leading edge of the 36px strip.
    await expect.element(collapseAll).toBeVisible()
    const button = collapseAll.element().getBoundingClientRect()
    const strip = collapseAll.element().parentElement!.getBoundingClientRect()
    expect([button.width, button.height]).toEqual([24, 24])
    expect(button.left).toBe(strip.left)
    expect(strip.height).toBe(36)

    // Act
    await screen.getByRole('radio', { name: 'List' }).click()

    // Assert
    await expect.poll(() => collapseAll.query()).toBeNull()
  })

  test('names Collapse all in a tooltip while no skill is open', async () => {
    // Arrange
    const { screen } = await renderMainContentWithListHeader()
    await screen.getByRole('radio', { name: 'Tree' }).click()
    const collapseAll = screen.getByRole('button', {
      name: 'Collapse all skills',
    })
    await expect.element(collapseAll).toHaveAttribute('aria-disabled', 'true')

    // Act: with the pointer
    await collapseAll.hover()

    // Assert
    const tooltip = screen.getByRole('tooltip', { name: 'Collapse all' })
    await expect.element(tooltip).toBeInTheDocument()

    // Act: with the keyboard, from the control after it
    await userEvent.keyboard('{Escape}')
    await screen.getByRole('radio', { name: 'Tree' }).hover()
    await expect.poll(() => tooltip.query()).toBeNull()
    await screen.getByRole('radio', { name: 'Tree' }).click()
    await userEvent.keyboard('{Shift>}{Tab}{/Shift}')

    // Assert
    await expect.element(collapseAll).toHaveFocus()
    await expect.element(tooltip).toBeInTheDocument()
    // Only the icon is faint; a faint button would hide its own focus ring.
    expect(getComputedStyle(collapseAll.element()).opacity).toBe('1')
  })

  test('keeps the photographer credit in the window corner while the Inspector is hidden, and only then', async () => {
    // Arrange
    const { screen, store } = await renderMainContentWithListHeader()
    const { setInspectorOpen } =
      await import('@/renderer/src/redux/slices/rendererPreferencesSlice')
    await expect
      .element(screen.getByRole('group', { name: 'List header' }))
      .toBeVisible()
    expect(screen.getByText('Photographer credit').query()).toBeNull()

    // Act
    store.dispatch(setInspectorOpen(false))

    // Assert — the last thing in the pane, at its bottom edge
    const credit = screen.getByText('Photographer credit')
    await expect.element(credit).toBeVisible()
    expect(credit.element().getBoundingClientRect().bottom).toBeCloseTo(
      screen.getByRole('main').element().getBoundingClientRect().bottom,
      0,
    )
  })

  test('keeps the strip that moves the window clear of every control below it', async () => {
    // Arrange + Act
    const { screen } = await renderMainContentWithListHeader()
    const strip = document.querySelector('main > .drag-region')
    if (strip === null) throw new Error('the pane has no drag strip')

    // Assert — a control under it would not get its clicks. Only Electron knows
    // `app-region`; skill-columns.e2e.ts checks the value there.
    await expect.poll(() => strip.getBoundingClientRect().height).toBe(16)
    const stripBottom = strip.getBoundingClientRect().bottom
    for (const button of screen.getByRole('button').elements())
      expect(button.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        stripBottom,
      )
  })

  test('shows the visible count in the list header while no skill is selected', async () => {
    // Arrange
    const { screen, store } = await renderMainContentWithListHeader()
    const { fetchSkills } =
      await import('@/renderer/src/redux/slices/skillsSlice')

    // Act
    store.dispatch(
      fetchSkills.fulfilled(
        [
          makeCursorSkill(toSkillName('alpha'), 'valid'),
          makeCursorSkill(toSkillName('beta'), 'valid'),
          makeCursorSkill(toSkillName('gamma'), 'valid'),
        ],
        'skills-req',
      ),
    )

    // Assert
    const listHeader = screen.getByRole('group', { name: 'List header' })
    await expect.element(listHeader.getByText(/^3 skills$/)).toBeVisible()
  })

  test('returns the header to rest after a failed refresh, with the master checkbox disabled and Cmd+A selecting nothing', async () => {
    // Arrange — two rows are ticked when the skills refresh fails.
    const { screen, store } = await renderMainContentWithListHeader()
    const { fetchSkills, toggleSelection } =
      await import('@/renderer/src/redux/slices/skillsSlice')
    store.dispatch(
      fetchSkills.fulfilled(
        [
          makeCursorSkill(toSkillName('task-one'), 'valid'),
          makeCursorSkill(toSkillName('task-two'), 'valid'),
        ],
        'skills-req',
      ),
    )
    store.dispatch(toggleSelection(toSkillName('task-one')))
    store.dispatch(toggleSelection(toSkillName('task-two')))
    await expect
      .element(screen.getByText('2 selected', { exact: true }))
      .toBeVisible()

    // Act
    store.dispatch(fetchSkills.pending('refresh-failed'))
    store.dispatch(
      fetchSkills.rejected(new Error('disk read failed'), 'refresh-failed'),
    )
    await expect
      .element(screen.getByRole('checkbox', { name: 'No skills to select' }))
      .toBeDisabled()
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'a',
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )

    // Assert
    expect(store.getState().skills.selectedSkillNames).toEqual([])
    await expect
      .element(
        screen.getByRole('button', {
          name: 'Name, sorted A to Z, click to reverse',
        }),
      )
      .toBeVisible()
    expect(screen.getByText(/\d+ selected/).query()).toBeNull()
  })

  test('returns focus to the master checkbox when the bulk-confirm dialog closes on Cancel', async () => {
    // Arrange — the Redux-driven dialog has no trigger element, so Radix
    // would otherwise dump focus on <body> when it closes.
    const { screen, store } = await renderMainContentWithListHeader()
    const { fetchSkills, toggleSelection } =
      await import('@/renderer/src/redux/slices/skillsSlice')
    const { setBulkConfirm } =
      await import('@/renderer/src/redux/slices/uiSlice')
    const skill = makeCursorSkill(toSkillName('task-one'), 'valid')
    store.dispatch(fetchSkills.fulfilled([skill], 'skills-req'))
    store.dispatch(toggleSelection(toSkillName('task-one')))
    // The single ticked row makes the master box read "Deselect all".
    const masterCheckbox = screen.getByRole('checkbox', {
      name: 'Deselect all',
    })
    await expect.element(masterCheckbox).toBeVisible()
    masterCheckbox.element().focus()
    store.dispatch(
      setBulkConfirm({
        kind: 'unlink',
        origin: 'selection',
        skillNames: [toSkillName('task-one')],
        agentId: 'cursor',
        agentName: 'Cursor',
        unlinkTargets: [
          {
            skillName: toSkillName('task-one'),
            linkPath: toAbsolutePath('/Users/test/.cursor/skills/task-one'),
            targetPath: toAbsolutePath('/Users/test/.agents/skills/task-one'),
          },
        ],
        sourceSummary: null,
      }),
    )
    await expect.element(screen.getByRole('dialog')).toBeVisible()

    // Act
    await screen.getByRole('button', { name: 'Cancel' }).click()

    // Assert — focus lands back on the checkbox that launched the op, not body.
    await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(masterCheckbox.element())
  })

  test('falls back to the main landmark for focus when the master checkbox is disabled while the bulk-confirm dialog closes', async () => {
    // Arrange — mid-delete the master checkbox is disabled, so the close
    // handler must hand focus to #main-content instead of a dead control.
    const { screen, store } = await renderMainContentWithListHeader()
    const { fetchSkills, toggleSelection, deleteSelectedSkills } =
      await import('@/renderer/src/redux/slices/skillsSlice')
    const { setBulkConfirm } =
      await import('@/renderer/src/redux/slices/uiSlice')
    const skill = makeCursorSkill(toSkillName('task-one'), 'valid')
    store.dispatch(fetchSkills.fulfilled([skill], 'skills-req'))
    store.dispatch(toggleSelection(toSkillName('task-one')))
    store.dispatch(
      deleteSelectedSkills.pending('delete-req', [
        {
          skillName: toSkillName('task-one'),
          skillPath: skill.path,
          filesystemIdentity: {
            kind: 'directory',
            dev: 1,
            ino: 1,
            size: toFileSizeBytes(1),
            ctimeMs: toUnixTimestampMs(1),
            mtimeMs: toUnixTimestampMs(1),
          },
        },
      ]),
    )
    store.dispatch(
      setBulkConfirm({
        kind: 'unlink',
        origin: 'selection',
        skillNames: [toSkillName('task-one')],
        agentId: 'cursor',
        agentName: 'Cursor',
        unlinkTargets: [
          {
            skillName: toSkillName('task-one'),
            linkPath: toAbsolutePath('/Users/test/.cursor/skills/task-one'),
            targetPath: toAbsolutePath('/Users/test/.agents/skills/task-one'),
          },
        ],
        sourceSummary: null,
      }),
    )
    // Grab the master box before the dialog opens — Radix aria-hides the
    // background while a modal is up, so role queries stop seeing it.
    const masterCheckbox = document.querySelector<HTMLButtonElement>(
      '[data-master-selection-checkbox="true"]',
    )
    if (!masterCheckbox) throw new Error('expected the master checkbox')
    await expect.element(screen.getByRole('dialog')).toBeVisible()
    expect(masterCheckbox.disabled).toBe(true)

    // Act
    await screen.getByRole('button', { name: 'Cancel' }).click()

    // Assert — disabled master can't receive focus, so it lands on the
    // main landmark instead of body.
    await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument()
    const mainLandmark = document.getElementById('main-content')
    if (!mainLandmark) throw new Error('expected #main-content to exist')
    expect(document.activeElement).toBe(mainLandmark)
  })

  test('hands focus to the main landmark when an external clear removes the focused Clear button while the master box is disabled', async () => {
    // Arrange — focus sits on Clear inside the selected header. A failed
    // refresh clears the selection (the error screen keeps no rows), which
    // swaps the header back to rest state and unmounts Clear — while the
    // error also empties the eligible list, leaving the master box disabled.
    const { screen, store } = await renderMainContentWithListHeader()
    const { fetchSkills, toggleSelection } =
      await import('@/renderer/src/redux/slices/skillsSlice')
    store.dispatch(
      fetchSkills.fulfilled(
        [makeCursorSkill(toSkillName('task-one'), 'valid')],
        'skills-req',
      ),
    )
    store.dispatch(toggleSelection(toSkillName('task-one')))
    const clearButton = screen.getByRole('button', { name: 'Clear selection' })
    await expect.element(clearButton).toBeVisible()
    clearButton.element().focus()

    // Act — the rejected refresh clears the selection and draws the error
    // screen; the swap removes the focused Clear while the master stays
    // disabled (no eligible rows behind the error).
    store.dispatch(fetchSkills.pending('refresh-failed'))
    store.dispatch(
      fetchSkills.rejected(new Error('disk read failed'), 'refresh-failed'),
    )

    // Assert — the disabled master cannot take focus, so the labelled main
    // landmark gets it instead of <body>.
    await expect
      .element(screen.getByRole('checkbox', { name: 'No skills to select' }))
      .toBeDisabled()
    const mainLandmark = document.getElementById('main-content')
    if (!mainLandmark) throw new Error('expected #main-content to exist')
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(mainLandmark)
    })
  })

  test('clears the selection on the first Esc while the Clear button tooltip that advertises Esc is open', async () => {
    // Arrange — keyboard focus on the header's Clear button opens its
    // "Clear selection Esc" tooltip, and a Radix tooltip claims Escape too
    const { screen, store } = await renderMainContentWithListHeader()
    const { fetchSkills, toggleSelection } =
      await import('@/renderer/src/redux/slices/skillsSlice')
    store.dispatch(
      fetchSkills.fulfilled(
        [makeCursorSkill(toSkillName('task-one'), 'valid')],
        'skills-req',
      ),
    )
    store.dispatch(toggleSelection(toSkillName('task-one')))
    const clearButton = screen.getByRole('button', { name: 'Clear selection' })
    await expect.element(clearButton).toBeVisible()
    clearButton.element().focus()
    await expect.element(screen.getByRole('tooltip')).toBeVisible()

    // Act — a real keypress, so Radix closes the tooltip before our listener runs
    await userEvent.keyboard('{Escape}')

    // Assert — the one Esc closes the tooltip and clears the selection
    expect(store.getState().skills.selectedSkillNames).toEqual([])
    await expect
      .element(
        screen.getByRole('button', {
          name: 'Name, sorted A to Z, click to reverse',
        }),
      )
      .toBeVisible()
  })

  test('disables Copy to… with a reason while the source-view Orphan toggle owns the list', async () => {
    // Arrange — orphan mode active with the orphan row ticked. Every visible
    // row is a dead symlink, so the Copy action would open a "0 selected"
    // dead-end modal; the header disables it with the reason as its name.
    const orphanSkill: Skill = {
      name: toSkillName('abandoned'),
      description: 'Orphan symlink — source skill no longer exists',
      path: toAbsolutePath('/Users/test/.cursor/skills/abandoned'),
      symlinkCount: toSymlinkCount(0),
      symlinks: [
        {
          agentId: 'cursor',
          agentName: 'Cursor',
          status: 'broken',
          linkPath: toAbsolutePath('/Users/test/.cursor/skills/abandoned'),
          targetPath: toAbsolutePath('/Users/test/.agents/skills/abandoned'),
          isLocal: false,
        },
      ],
      isSource: false,
      isOrphan: true,
    }
    const { screen, store } = await renderMainContentWithListHeader()
    const { fetchSkills, toggleSelection } =
      await import('@/renderer/src/redux/slices/skillsSlice')
    store.dispatch(fetchSkills.fulfilled([orphanSkill], 'skills-req'))
    store.dispatch(toggleSelection(toSkillName('abandoned')))
    await screen
      .getByRole('button', { name: 'Orphan view, show 1 orphaned skill' })
      .click()

    // Assert — the Copy button is disabled and names why
    const copyButton = screen.getByRole('button', {
      name: 'Orphaned skills have no source directory to copy',
    })
    await expect.element(copyButton).toBeVisible()
    await expect.element(copyButton).toBeDisabled()
  })
})
