import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import { TooltipProvider } from '@/renderer/src/components/ui/tooltip'
import type { AgentFolderGroup } from '@/renderer/src/redux/slices/uiSlice'
import { DEFAULT_SETTINGS } from '@/shared/settings'
import type { Agent, FilesystemEntryIdentity, Skill } from '@/shared/types'
import {
  toAbsolutePath,
  toFileSizeBytes,
  toSkillCount,
  toSkillName,
  toSymlinkCount,
} from '@/shared/types'

const mockRemoveAllFromAgent = vi.fn()
const mockRemoveEmptyFolder = vi.fn()
const mockSkillsGetAll = vi.fn()
const mockAgentsGetAll = vi.fn()
const mockSourceGetStats = vi.fn()
const mockToastSuccess = vi.fn()
const mockToastError = vi.fn()

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: (...args: unknown[]) => mockToastError(...args),
  },
}))

const directoryIdentity: FilesystemEntryIdentity = {
  kind: 'directory',
  dev: 1,
  ino: 2,
  size: toFileSizeBytes(96),
  ctimeMs: 3,
  mtimeMs: 4,
}

const cline: Agent = {
  id: 'cline',
  name: 'Cline',
  path: toAbsolutePath('/Users/test/.cline/skills'),
  exists: true,
  skillCount: toSkillCount(2),
  localSkillCount: toSkillCount(0),
  filesystemIdentity: directoryIdentity,
}

const warp: Agent = {
  ...cline,
  id: 'warp',
  name: 'Warp',
  path: toAbsolutePath('/Users/test/.warp/skills'),
}

const unusedCline: Agent = {
  ...cline,
  exists: false,
  skillCount: toSkillCount(0),
  filesystemIdentity: undefined,
  emptyParentFolder: {
    path: toAbsolutePath('/Users/test/.cline'),
    filesystemIdentity: directoryIdentity,
  },
}

const unusedWarp: Agent = {
  ...warp,
  exists: false,
  skillCount: toSkillCount(0),
  filesystemIdentity: undefined,
  emptyParentFolder: {
    path: toAbsolutePath('/Users/test/.warp'),
    filesystemIdentity: directoryIdentity,
  },
}

beforeEach(() => {
  vi.resetAllMocks()
  mockRemoveAllFromAgent.mockResolvedValue({
    removed: [
      { path: '/Users/test/.cline/skills/one', kind: 'symlink' },
      { path: '/Users/test/.cline/skills/two', kind: 'folder' },
    ],
    kept: [],
    failed: [],
  })
  mockRemoveEmptyFolder.mockResolvedValue({ success: true, deleted: true })
  mockSkillsGetAll.mockResolvedValue([])
  mockAgentsGetAll.mockResolvedValue([])
  mockSourceGetStats.mockResolvedValue({})
  // Keep the real Redux mutation and refresh behavior while replacing Electron IPC.
  vi.stubGlobal('electron', {
    skills: {
      removeAllFromAgent: mockRemoveAllFromAgent,
      getAll: mockSkillsGetAll,
    },
    agents: {
      getAll: mockAgentsGetAll,
      removeEmptyFolder: mockRemoveEmptyFolder,
    },
    source: { getStats: mockSourceGetStats },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/**
 * Mount both sidebar menu instances against real reducers for browser interaction tests.
 * @param agents - Agents offered by the selected sidebar group.
 * @param group - Menu under test; the sibling stays mounted to catch duplicate dialogs.
 * @param openReview - Whether to select the deletion item after opening the menu.
 * @returns Rendered menu and store for protection or visibility changes.
 * @example await renderAgentFolderMenu([cline, warp])
 */
async function renderAgentFolderMenu(
  agents: Agent[] = [cline, warp],
  group: AgentFolderGroup = 'hidden',
  openReview = true,
) {
  const { default: agentsReducer, fetchAgents } =
    await import('@/renderer/src/redux/slices/agentsSlice')
  const { default: skillsReducer } =
    await import('@/renderer/src/redux/slices/skillsSlice')
  const { default: protectReducer } =
    await import('@/renderer/src/redux/slices/protectSlice')
  const { default: uiReducer } =
    await import('@/renderer/src/redux/slices/uiSlice')
  const { default: settingsReducer } =
    await import('@/renderer/src/redux/slices/settingsSlice')
  const { AgentFoldersMenu } = await import('./AgentFoldersMenu')
  const store = configureStore({
    reducer: {
      agents: agentsReducer,
      skills: skillsReducer,
      protect: protectReducer,
      ui: uiReducer,
      settings: settingsReducer,
    },
    preloadedState: {
      settings: {
        ...DEFAULT_SETTINGS,
        hiddenAgentIds:
          group === 'hidden' ? agents.map((agent) => agent.id) : [],
      },
    },
  })
  store.dispatch(fetchAgents.fulfilled(agents, 'initial-scan'))
  const screen = await render(
    <Provider store={store}>
      <TooltipProvider>
        <AgentFoldersMenu agents={agents} group={group} />
        <AgentFoldersMenu
          agents={[]}
          group={group === 'hidden' ? 'unused' : 'hidden'}
        />
      </TooltipProvider>
    </Provider>,
  )
  await screen
    .getByRole('button', {
      name:
        group === 'hidden'
          ? 'Hidden agent actions'
          : 'Not installed agent actions',
    })
    .click()
  if (openReview) {
    await screen
      .getByRole('menuitem', {
        name:
          group === 'hidden'
            ? 'Delete skills folders...'
            : 'Delete empty agent folders...',
      })
      .click()
  }
  return { screen, store }
}

describe('Hidden agent folder deletion', () => {
  test('reviews the hidden folder paths and cancels without deleting anything', async () => {
    // Arrange
    const { screen } = await renderAgentFolderMenu()
    const dialog = screen.getByRole('dialog', {
      name: 'Delete hidden agents’ skills folders?',
    })
    await expect.element(dialog).toBeVisible()
    await expect
      .element(dialog.getByText('Cline', { exact: true }))
      .toBeVisible()
    await expect
      .element(dialog.getByText('Warp', { exact: true }))
      .toBeVisible()
    await expect
      .element(dialog.getByText(cline.path, { exact: true }))
      .toBeVisible()
    await expect
      .element(dialog.getByText(warp.path, { exact: true }))
      .toBeVisible()

    // Act
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()

    // Assert
    await expect.element(dialog).not.toBeInTheDocument()
    expect(mockRemoveAllFromAgent).not.toHaveBeenCalled()
    expect(mockSkillsGetAll).not.toHaveBeenCalled()
    await expect
      .element(screen.getByRole('button', { name: 'Hidden agent actions' }))
      .toHaveFocus()

    // Keyboard activation and Escape must preserve the same cancellation path.
    await userEvent.keyboard('{Enter}')
    await expect
      .element(
        screen.getByRole('menuitem', { name: 'Delete skills folders...' }),
      )
      .toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await expect.element(dialog).toBeVisible()
    await userEvent.keyboard('{Escape}')
    await expect.element(dialog).not.toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: 'Hidden agent actions' }))
      .toHaveFocus()
    expect(mockRemoveAllFromAgent).not.toHaveBeenCalled()
  })

  test('deletes eligible hidden folders while excluding shared and unreviewed paths', async () => {
    // Arrange
    const sharedAgent: Agent = {
      ...cline,
      id: 'antigravity',
      name: 'Antigravity',
      path: toAbsolutePath('/Users/test/.gemini/config/skills'),
    }
    const aliasedAgent: Agent = {
      ...warp,
      filesystemIdentity: { ...directoryIdentity, kind: 'symlink' },
    }
    const { screen } = await renderAgentFolderMenu([
      cline,
      sharedAgent,
      aliasedAgent,
    ])

    // Act
    await screen
      .getByRole('button', { name: 'Delete folders', exact: true })
      .click()

    // Assert
    await expect.poll(() => mockToastSuccess.mock.calls.length).toBe(1)
    expect(mockRemoveAllFromAgent).toHaveBeenCalledExactlyOnceWith({
      agentId: 'cline',
      agentPath: '/Users/test/.cline/skills',
      filesystemIdentity: directoryIdentity,
      protectedSkillPaths: [],
    })
    expect(mockToastSuccess).toHaveBeenCalledWith(
      'Deleted skills from 1 hidden agent',
      {
        description: 'Removed 2 items; kept 0 protected',
        duration: 15_000,
        action: expect.objectContaining({ label: 'View' }),
      },
    )
    expect(mockSkillsGetAll).toHaveBeenCalledTimes(1)
    expect(mockAgentsGetAll).toHaveBeenCalledTimes(1)
    expect(mockSourceGetStats).toHaveBeenCalledTimes(1)
  })

  test('keeps protected skill slots when deleting the remaining hidden-agent skills', async () => {
    // Arrange
    const { screen, store } = await renderAgentFolderMenu([cline])
    const { fetchSkills } =
      await import('@/renderer/src/redux/slices/skillsSlice')
    const { addProtection } =
      await import('@/renderer/src/redux/slices/protectSlice')
    const protectedSkill: Skill = {
      name: toSkillName('protected-task'),
      description: 'Protected source skill',
      path: toAbsolutePath('/Users/test/.agents/skills/protected-task'),
      symlinkCount: toSymlinkCount(1),
      symlinks: [
        {
          agentId: 'cline',
          agentName: 'Cline',
          status: 'valid',
          targetPath: toAbsolutePath(
            '/Users/test/.agents/skills/protected-task',
          ),
          linkPath: toAbsolutePath('/Users/test/.cline/skills/protected-slot'),
          isLocal: false,
        },
      ],
      isSource: true,
      isOrphan: false,
    }
    store.dispatch(fetchSkills.fulfilled([protectedSkill], 'protected-skills'))
    store.dispatch(addProtection({ name: toSkillName('protected-task') }))
    mockRemoveAllFromAgent.mockResolvedValue({
      removed: [{ path: '/Users/test/.cline/skills/one', kind: 'symlink' }],
      kept: ['/Users/test/.cline/skills/protected-slot'],
      failed: [],
    })

    // Act
    await screen
      .getByRole('button', { name: 'Delete folders', exact: true })
      .click()

    // Assert
    await expect.poll(() => mockToastSuccess.mock.calls.length).toBe(1)
    expect(mockRemoveAllFromAgent).toHaveBeenCalledExactlyOnceWith({
      agentId: 'cline',
      agentPath: '/Users/test/.cline/skills',
      filesystemIdentity: directoryIdentity,
      protectedSkillPaths: ['/Users/test/.cline/skills/protected-slot'],
    })
    expect(mockToastSuccess).toHaveBeenCalledWith(
      'Deleted skills from 1 hidden agent',
      {
        description: 'Removed 1 item; kept 1 protected',
        duration: 15_000,
        action: expect.objectContaining({ label: 'View' }),
      },
    )
  })

  test('confirms completion without a View button when only protected skills remain', async () => {
    // Arrange
    mockRemoveAllFromAgent.mockResolvedValue({
      removed: [],
      kept: ['/Users/test/.cline/skills/protected-slot'],
      failed: [],
    })
    const { screen } = await renderAgentFolderMenu([cline])

    // Act
    await screen
      .getByRole('button', { name: 'Delete folders', exact: true })
      .click()

    // Assert
    await expect.poll(() => mockToastSuccess.mock.calls.length).toBe(1)
    expect(mockToastSuccess).toHaveBeenCalledWith(
      'Hidden agent cleanup complete',
      { description: 'Removed 0 items; kept 1 protected' },
    )
  })

  test('does not claim that skills were deleted when the folder was empty, but can show it', async () => {
    // Arrange
    mockRemoveAllFromAgent.mockResolvedValue({
      removed: [{ path: '/Users/test/.cline/skills', kind: 'folder' }],
      kept: [],
      failed: [],
      trashName: 'skills.trash-3f2a91c4',
    })
    const { screen } = await renderAgentFolderMenu([cline])

    // Act
    await screen
      .getByRole('button', { name: 'Delete folders', exact: true })
      .click()

    // Assert
    await expect.poll(() => mockToastSuccess.mock.calls.length).toBe(1)
    expect(mockToastSuccess).toHaveBeenCalledWith(
      'Hidden agent cleanup complete',
      {
        description: 'Removed 1 item; kept 0 protected',
        duration: 15_000,
        action: expect.objectContaining({ label: 'View' }),
      },
    )
  })

  test('continues after one hidden folder fails and reports the failed agent', async () => {
    // Arrange
    mockRemoveAllFromAgent
      .mockResolvedValueOnce({
        removed: [],
        kept: [],
        failed: [
          { path: '/Users/test/.cline/skills', message: 'Permission denied' },
        ],
      })
      .mockResolvedValueOnce({
        removed: [{ path: '/Users/test/.warp/skills/one', kind: 'symlink' }],
        kept: [],
        failed: [],
      })
    const { screen } = await renderAgentFolderMenu()

    // Act
    await screen
      .getByRole('button', { name: 'Delete folders', exact: true })
      .click()

    // Assert
    await expect.poll(() => mockToastError.mock.calls.length).toBe(1)
    expect(mockRemoveAllFromAgent).toHaveBeenNthCalledWith(2, {
      agentId: 'warp',
      agentPath: '/Users/test/.warp/skills',
      filesystemIdentity: directoryIdentity,
      protectedSkillPaths: [],
    })
    expect(mockToastError).toHaveBeenCalledWith(
      'Some skills folders could not be deleted',
      { description: 'Cline: Permission denied' },
    )
    expect(mockAgentsGetAll).toHaveBeenCalledTimes(1)
  })

  test('lists what was deleted together with the folder whose request failed', async () => {
    // Arrange: the call itself rejects for Cline, and Warp works.
    mockRemoveAllFromAgent
      .mockRejectedValueOnce(new Error('Lost connection'))
      .mockResolvedValueOnce({
        removed: [{ path: '/Users/test/.warp/skills/one', kind: 'symlink' }],
        kept: [],
        failed: [],
      })
    const { screen, store } = await renderAgentFolderMenu()

    // Act
    await screen
      .getByRole('button', { name: 'Delete folders', exact: true })
      .click()
    await expect.poll(() => mockToastSuccess.mock.calls.length).toBe(1)
    mockToastSuccess.mock.lastCall?.[1].action.onClick({
      preventDefault: vi.fn(),
    })

    // Assert
    expect(store.getState().ui.deletedItems).toMatchObject({
      title: 'Deleted 1 item',
      groups: [{ label: 'Warp' }],
      notDeleted: [
        { label: '/Users/test/.cline/skills', message: 'Lost connection' },
      ],
    })
    expect(mockToastError).toHaveBeenCalledWith(
      'Some skills folders could not be deleted',
      { description: 'Cline: Lost connection' },
    )
  })

  test('preserves an agent made visible after the deletion review was opened', async () => {
    // Arrange
    const { screen, store } = await renderAgentFolderMenu()
    const { setSettings } =
      await import('@/renderer/src/redux/slices/settingsSlice')
    store.dispatch(
      setSettings({ ...store.getState().settings, hiddenAgentIds: ['warp'] }),
    )

    // Act
    await screen
      .getByRole('button', { name: 'Delete folders', exact: true })
      .click()

    // Assert
    await expect.poll(() => mockAgentsGetAll.mock.calls.length).toBe(1)
    expect(mockRemoveAllFromAgent).toHaveBeenCalledExactlyOnceWith({
      agentId: 'warp',
      agentPath: '/Users/test/.warp/skills',
      filesystemIdentity: directoryIdentity,
      protectedSkillPaths: [],
    })
  })

  test('skips an agent made visible while an earlier hidden folder is being deleted', async () => {
    // Arrange
    let finishFirstDeletion: (() => void) | undefined
    mockRemoveAllFromAgent.mockImplementationOnce(
      async () =>
        new Promise((resolve) => {
          finishFirstDeletion = (): void =>
            resolve({ removed: [], kept: [], failed: [] })
        }),
    )
    const { screen, store } = await renderAgentFolderMenu()
    const { setSettings } =
      await import('@/renderer/src/redux/slices/settingsSlice')

    // Act
    await screen
      .getByRole('button', { name: 'Delete folders', exact: true })
      .click()
    await expect.poll(() => mockRemoveAllFromAgent.mock.calls.length).toBe(1)
    store.dispatch(
      setSettings({ ...store.getState().settings, hiddenAgentIds: ['cline'] }),
    )
    if (!finishFirstDeletion)
      throw new Error('First folder deletion did not start')
    finishFirstDeletion()

    // Assert
    await expect.poll(() => mockToastError.mock.calls.length).toBe(1)
    expect(mockRemoveAllFromAgent).toHaveBeenCalledExactlyOnceWith({
      agentId: 'cline',
      agentPath: '/Users/test/.cline/skills',
      filesystemIdentity: directoryIdentity,
      protectedSkillPaths: [],
    })
    expect(mockToastError).toHaveBeenCalledWith(
      'Some skills folders could not be deleted',
      { description: 'Warp: no longer hidden; skipped' },
    )
    expect(mockAgentsGetAll).toHaveBeenCalledTimes(1)
  })
})

describe('Not-installed agent empty folder deletion', () => {
  test.each([
    {
      group: 'unused' as const,
      agent: unusedCline,
      description:
        'Move 1 empty agent folder to Trash. Folders containing files, settings, history, or skills will be kept.',
    },
    {
      group: 'hidden' as const,
      agent: cline,
      description:
        'Move 1 skills folder to Trash, including all contents. Folders containing protected skills will remain.',
    },
  ])(
    'uses singular folder wording for one $group agent',
    async ({ group, agent, description }) => {
      // Arrange
      const { screen } = await renderAgentFolderMenu([agent], group)

      // Assert
      await expect
        .element(screen.getByText(description, { exact: true }))
        .toBeVisible()
    },
  )

  test('reviews empty parent paths in one dialog and restores focus after cancellation', async () => {
    // Arrange
    const { screen } = await renderAgentFolderMenu(
      [unusedCline, unusedWarp],
      'unused',
    )
    const dialog = screen.getByRole('dialog', {
      name: 'Delete empty agent folders?',
    })

    // Act
    await expect.element(dialog).toBeVisible()
    await expect
      .element(dialog.getByText('/Users/test/.cline', { exact: true }))
      .toBeVisible()
    await expect
      .element(dialog.getByText('/Users/test/.warp', { exact: true }))
      .toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()

    // Assert
    await expect.element(dialog).not.toBeInTheDocument()
    expect(mockRemoveEmptyFolder).not.toHaveBeenCalled()
    expect(mockRemoveAllFromAgent).not.toHaveBeenCalled()
    await expect
      .element(
        screen.getByRole('button', { name: 'Not installed agent actions' }),
      )
      .toHaveFocus()
  })

  test('deletes only reviewed empty parents and explains skipped nonempty folders', async () => {
    // Arrange
    const { screen } = await renderAgentFolderMenu(
      [unusedCline, { ...unusedWarp, emptyParentFolder: undefined }],
      'unused',
    )
    await expect
      .element(
        screen.getByText(
          '1 agent without an empty, separate folder will be skipped.',
        ),
      )
      .toBeVisible()

    // Act
    await screen
      .getByRole('button', { name: 'Delete folders', exact: true })
      .click()

    // Assert
    await expect.poll(() => mockToastSuccess.mock.calls.length).toBe(1)
    expect(mockRemoveEmptyFolder).toHaveBeenCalledExactlyOnceWith({
      agentId: 'cline',
      path: '/Users/test/.cline',
      filesystemIdentity: directoryIdentity,
    })
    expect(mockRemoveAllFromAgent).not.toHaveBeenCalled()
    expect(mockToastSuccess).toHaveBeenCalledWith(
      'Deleted 1 empty agent folder',
      {
        description:
          'Folders containing files, settings, history, or skills were kept.',
        duration: 15_000,
        action: expect.objectContaining({ label: 'View' }),
      },
    )
    expect(mockAgentsGetAll).toHaveBeenCalledTimes(1)
  })

  test('disables empty-folder cleanup when no not-installed agent has an empty parent', async () => {
    // Arrange
    const { screen } = await renderAgentFolderMenu(
      [{ ...unusedCline, emptyParentFolder: undefined }],
      'unused',
      false,
    )

    // Assert
    await expect
      .element(
        screen.getByRole('menuitem', { name: 'Delete empty agent folders...' }),
      )
      .toHaveAttribute('aria-disabled', 'true')
    expect(mockRemoveEmptyFolder).not.toHaveBeenCalled()
  })

  test('skips an agent whose skills are installed after the empty-folder review', async () => {
    // Arrange
    const { screen, store } = await renderAgentFolderMenu(
      [unusedCline, unusedWarp],
      'unused',
    )
    const { fetchAgents } =
      await import('@/renderer/src/redux/slices/agentsSlice')
    store.dispatch(fetchAgents.fulfilled([cline, unusedWarp], 'new-scan'))

    // Act
    await screen
      .getByRole('button', { name: 'Delete folders', exact: true })
      .click()

    // Assert
    await expect.poll(() => mockToastError.mock.calls.length).toBe(1)
    expect(mockRemoveEmptyFolder).toHaveBeenCalledExactlyOnceWith({
      agentId: 'warp',
      path: '/Users/test/.warp',
      filesystemIdentity: directoryIdentity,
    })
    expect(mockToastError).toHaveBeenCalledWith(
      'Some empty agent folders could not be deleted',
      {
        description: 'Cline: no longer eligible; skipped',
      },
    )
  })

  test('continues after an IPC rejection and reports only the folders actually deleted', async () => {
    // Arrange
    mockRemoveEmptyFolder.mockRejectedValueOnce(new Error('Permission denied'))
    const { screen } = await renderAgentFolderMenu(
      [unusedCline, unusedWarp],
      'unused',
    )

    // Act
    await screen
      .getByRole('button', { name: 'Delete folders', exact: true })
      .click()

    // Assert
    await expect.poll(() => mockToastError.mock.calls.length).toBe(1)
    expect(mockRemoveEmptyFolder).toHaveBeenCalledTimes(2)
    expect(mockToastSuccess).toHaveBeenCalledWith(
      'Deleted 1 empty agent folder',
      {
        description:
          'Folders containing files, settings, history, or skills were kept.',
        duration: 15_000,
        action: expect.objectContaining({ label: 'View' }),
      },
    )
    expect(mockToastError).toHaveBeenCalledWith(
      'Some empty agent folders could not be deleted',
      {
        description: 'Cline: Permission denied',
      },
    )
  })

  test('names the reason when a reviewed empty folder is not empty any more', async () => {
    // Arrange
    mockRemoveEmptyFolder.mockResolvedValueOnce({
      success: false,
      error: 'The folder is no longer empty',
    })
    const { screen } = await renderAgentFolderMenu([unusedCline], 'unused')

    // Act
    await screen
      .getByRole('button', { name: 'Delete folders', exact: true })
      .click()

    // Assert: nothing was removed, so there is no list to open.
    await expect.poll(() => mockToastError.mock.calls.length).toBe(1)
    expect(mockToastError).toHaveBeenCalledWith(
      'Some empty agent folders could not be deleted',
      { description: 'Cline: The folder is no longer empty' },
    )
    expect(mockToastSuccess).not.toHaveBeenCalled()
  })

  test('does not claim deletion when the reviewed empty folder has already disappeared', async () => {
    // Arrange
    mockRemoveEmptyFolder.mockResolvedValueOnce({
      success: true,
      deleted: false,
    })
    const { screen } = await renderAgentFolderMenu([unusedCline], 'unused')

    // Act
    await screen
      .getByRole('button', { name: 'Delete folders', exact: true })
      .click()

    // Assert
    await expect.poll(() => mockToastSuccess.mock.calls.length).toBe(1)
    expect(mockToastSuccess).toHaveBeenCalledWith(
      'Empty agent folders were already gone',
      {
        description:
          'Folders containing files, settings, history, or skills were kept.',
      },
    )
  })
})
