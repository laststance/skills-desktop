import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import '@/renderer/src/styles/globals.css'
import { focusedOpener } from '@/renderer/src/test-utils/focusedOpener'
import type { Agent, Skill } from '@/shared/types'
import {
  toAbsolutePath,
  toSkillCount,
  toSkillName,
  toSymlinkCount,
} from '@/shared/types'

const mockCreateSymlinks = vi.fn()
const mockGetAll = vi.fn()
const mockAgentsGetAll = vi.fn()
const mockSourceGetStats = vi.fn()
const mockOnDeleteProgress = vi.fn(() => (): void => {})

const toastSuccess = vi.fn()
const toastError = vi.fn()
const toastWarning = vi.fn()

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
    warning: (...args: unknown[]) => toastWarning(...args),
  },
}))

/**
 * Build a minimal agent fixture for modal-selection tests.
 * @param overrides - Partial agent overrides.
 * @returns Complete Agent object.
 * @example
 * makeAgent({ id: 'cursor', name: 'Cursor' })
 */
function makeAgent(
  overrides: Partial<Agent> & Pick<Agent, 'id' | 'name'>,
): Agent {
  const { id, name, ...rest } = overrides
  return {
    id,
    name,
    path: toAbsolutePath(`/home/user/.${id}/skills`),
    exists: true,
    skillCount: toSkillCount(0),
    localSkillCount: toSkillCount(0),
    ...rest,
  }
}

/**
 * Build a minimal skill fixture.
 * @param overrides - Partial skill overrides.
 * @returns Complete Skill object.
 * @example
 * makeSkill({ name: toSkillName('task') })
 */
function makeSkill(overrides: Partial<Skill> = {}): Skill {
  return {
    name: toSkillName('task'),
    description: 'Task management skill',
    path: toAbsolutePath('/home/user/.agents/skills/task'),
    symlinkCount: toSymlinkCount(0),
    symlinks: [],
    isSource: true,
    isOrphan: false,
    ...overrides,
  }
}

beforeEach(() => {
  mockCreateSymlinks.mockReset()
  mockGetAll.mockReset()
  mockAgentsGetAll.mockReset()
  mockSourceGetStats.mockReset()
  toastSuccess.mockReset()
  toastError.mockReset()
  toastWarning.mockReset()

  mockGetAll.mockResolvedValue([])
  mockAgentsGetAll.mockResolvedValue([])
  mockSourceGetStats.mockResolvedValue(null)

  vi.stubGlobal('electron', {
    skills: {
      createSymlinks: mockCreateSymlinks,
      getAll: mockGetAll,
      onDeleteProgress: mockOnDeleteProgress,
    },
    agents: {
      getAll: mockAgentsGetAll,
    },
    source: {
      getStats: mockSourceGetStats,
    },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/**
 * Build a real reducer store so modal tests exercise actual thunk/reducer wiring.
 * @returns Redux store with only the slices the modal and refresh thunks need.
 */
async function createStore() {
  const { default: skillsReducer } =
    await import('@/renderer/src/redux/slices/skillsSlice')
  const { default: agentsReducer } =
    await import('@/renderer/src/redux/slices/agentsSlice')
  const { default: uiReducer } =
    await import('@/renderer/src/redux/slices/uiSlice')

  return configureStore({
    reducer: {
      skills: skillsReducer,
      agents: agentsReducer,
      ui: uiReducer,
    },
  })
}

/**
 * Render the dialog and seed agent rows through the real fetch thunk.
 * @param options.skill - Skill to open the modal with.
 * @param options.agents - Agent rows returned by the mocked IPC bridge.
 * @param options.selectedAgentId - Agent of the current view; none is the global view.
 * @returns Render handle and Redux store.
 */
async function renderModal(options: {
  skill: Skill
  agents: Agent[]
  selectedAgentId?: Agent['id']
}) {
  const { skill, agents, selectedAgentId } = options
  const store = await createStore()
  const { CreateSymlinkModal } = await import('./CreateSymlinkModal')
  const { fetchAgents } =
    await import('@/renderer/src/redux/slices/agentsSlice')
  const { setSkillToSymlink } =
    await import('@/renderer/src/redux/slices/skillsSlice')

  mockAgentsGetAll.mockResolvedValue(agents)

  const screen = await render(
    <Provider store={store}>
      <CreateSymlinkModal />
    </Provider>,
  )

  const { selectAgent } = await import('@/renderer/src/redux/slices/uiSlice')

  await store.dispatch(fetchAgents())
  if (selectedAgentId) store.dispatch(selectAgent(selectedAgentId))
  store.dispatch(setSkillToSymlink(skill))

  await expect
    .element(screen.getByRole('dialog', { name: 'Create symlink' }))
    .toBeInTheDocument()

  return { screen, store }
}

describe('CreateSymlinkModal actions', () => {
  test('links the skill into the chosen agent from its existing source path when Create symlink is clicked', async () => {
    // Arrange
    mockCreateSymlinks.mockResolvedValue({
      success: true,
      created: 1,
      failures: [],
    })
    const { screen } = await renderModal({
      skill: makeSkill(),
      agents: [makeAgent({ id: 'codex', name: 'Codex' })],
    })

    // Act
    await screen.getByRole('checkbox', { name: /Codex/i }).click()
    await screen.getByRole('button', { name: 'Create symlink' }).click()

    // Assert
    await expect.poll(() => mockCreateSymlinks.mock.calls.length).toBe(1)
    expect(mockCreateSymlinks.mock.calls[0][0]).toEqual({
      skillName: 'task',
      skillPath: '/home/user/.agents/skills/task',
      agentIds: ['codex'],
    })
  })

  test('dismisses the modal when Cancel is clicked and no action is in flight', async () => {
    // Arrange
    const { screen, store } = await renderModal({
      skill: makeSkill(),
      agents: [makeAgent({ id: 'codex', name: 'Codex' })],
    })

    // Act
    await screen.getByRole('button', { name: /^Cancel$/i }).click()

    // Assert
    await expect.poll(() => store.getState().skills.skillToSymlink).toBe(null)
    await expect
      .element(screen.getByRole('dialog', { name: 'Create symlink' }))
      .not.toBeInTheDocument()
  })

  test('links the other agents to the folder of the shown agent, not to the first one of that name', async () => {
    // Arrange — Claude Code and Cursor hold different skills under one name
    mockCreateSymlinks.mockResolvedValue({
      success: true,
      created: 1,
      failures: [],
    })
    const { screen } = await renderModal({
      skill: makeSkill({
        path: toAbsolutePath('/home/user/.claude/skills/task'),
        symlinks: [
          {
            agentId: 'claude-code',
            agentName: 'Claude Code',
            status: 'valid',
            linkPath: toAbsolutePath('/home/user/.claude/skills/task'),
            isLocal: true,
          },
          {
            agentId: 'cursor',
            agentName: 'Cursor',
            status: 'valid',
            linkPath: toAbsolutePath('/home/user/.cursor/skills/task'),
            isLocal: true,
          },
        ],
      }),
      agents: [
        makeAgent({ id: 'cursor', name: 'Cursor' }),
        makeAgent({ id: 'codex', name: 'Codex' }),
      ],
      selectedAgentId: 'cursor',
    })

    // Act
    await screen.getByRole('checkbox', { name: 'Codex' }).click()
    await screen.getByRole('button', { name: 'Create symlink' }).click()

    // Assert
    await expect.poll(() => mockCreateSymlinks.mock.calls.length).toBe(1)
    expect(mockCreateSymlinks.mock.calls[0][0]).toEqual({
      skillName: 'task',
      skillPath: '/home/user/.cursor/skills/task',
      agentIds: ['codex'],
    })
    await expect
      .element(screen.getByRole('checkbox', { name: 'Cursor' }))
      .not.toBeInTheDocument()
  })

  test('counts the symlinks on the button and in the message afterwards', async () => {
    // Arrange
    mockCreateSymlinks.mockResolvedValue({
      success: true,
      created: 2,
      failures: [],
    })
    const { screen, store } = await renderModal({
      skill: makeSkill(),
      agents: [
        makeAgent({ id: 'codex', name: 'Codex' }),
        makeAgent({ id: 'cursor', name: 'Cursor' }),
      ],
    })

    // Act
    await screen.getByRole('checkbox', { name: 'Codex' }).click()
    await screen.getByRole('checkbox', { name: 'Cursor' }).click()
    await screen.getByRole('button', { name: 'Create 2 symlinks' }).click()

    // Assert
    await expect.poll(() => toastSuccess.mock.calls.length).toBe(1)
    expect(toastSuccess).toHaveBeenCalledWith('Created 2 symlinks', {
      description: 'task',
    })
    expect(store.getState().skills.skillToSymlink).toBeNull()
  })

  test('names the agents that got no symlink when only some did', async () => {
    // Arrange
    mockCreateSymlinks.mockResolvedValue({
      success: false,
      created: 1,
      failures: [{ agentId: 'cursor', error: 'Already exists' }],
    })
    const { screen } = await renderModal({
      skill: makeSkill(),
      agents: [
        makeAgent({ id: 'codex', name: 'Codex' }),
        makeAgent({ id: 'cursor', name: 'Cursor' }),
      ],
    })

    // Act
    await screen.getByRole('checkbox', { name: 'Codex' }).click()
    await screen.getByRole('checkbox', { name: 'Cursor' }).click()
    await screen.getByRole('button', { name: 'Create 2 symlinks' }).click()

    // Assert
    await expect.poll(() => toastWarning.mock.calls.length).toBe(1)
    expect(toastWarning).toHaveBeenCalledWith('Created 1 symlink, 1 failed', {
      description: 'Cursor: Already exists',
    })
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  test('stays open with the ticks and the reason when no agent got a symlink', async () => {
    // Arrange
    mockCreateSymlinks.mockResolvedValue({
      success: false,
      created: 0,
      failures: [{ agentId: 'codex', error: 'Permission denied' }],
    })
    const { screen, store } = await renderModal({
      skill: makeSkill(),
      agents: [makeAgent({ id: 'codex', name: 'Codex' })],
    })

    // Act
    await screen.getByRole('checkbox', { name: 'Codex' }).click()
    await screen.getByRole('button', { name: 'Create symlink' }).click()

    // Assert
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent('No symlink created. Codex: Permission denied')
    await expect
      .element(screen.getByRole('checkbox', { name: 'Codex' }))
      .toBeChecked()
    await expect
      .element(screen.getByRole('button', { name: 'Create symlink' }))
      .toBeEnabled()
    // An `error` would replace the list behind the dialog.
    expect(store.getState().skills.error).toBeNull()
    expect(toastError).not.toHaveBeenCalled()
  })

  test('locks an agent that was taken meanwhile once the failure is known, and does not ask for it again', async () => {
    // Arrange — another program puts a folder into Codex while the dialog is open
    mockCreateSymlinks.mockResolvedValue({
      success: false,
      created: 0,
      failures: [{ agentId: 'codex', error: 'Already exists' }],
    })
    const { screen } = await renderModal({
      skill: makeSkill(),
      agents: [
        makeAgent({ id: 'codex', name: 'Codex' }),
        makeAgent({ id: 'cursor', name: 'Cursor' }),
      ],
    })
    mockGetAll.mockResolvedValue([
      makeSkill({
        symlinks: [
          {
            agentId: 'codex',
            agentName: 'Codex',
            status: 'valid',
            linkPath: toAbsolutePath('/home/user/.codex/skills/task'),
            isLocal: true,
          },
        ],
      }),
    ])

    // Act
    await screen.getByRole('checkbox', { name: 'Codex' }).click()
    await screen.getByRole('button', { name: 'Create symlink' }).click()

    // Assert
    const codex = screen.getByRole('checkbox', { name: 'Codex' })
    await expect.element(codex).toBeDisabled()
    await expect.element(codex).toHaveAccessibleDescription('local')
    await expect.element(screen.getByRole('alert')).toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: 'Create symlink' }))
      .toBeDisabled()

    // Act
    await screen.getByRole('checkbox', { name: 'Cursor' }).click()
    await screen.getByRole('button', { name: 'Create symlink' }).click()

    // Assert
    await expect.poll(() => mockCreateSymlinks.mock.calls.length).toBe(2)
    expect(mockCreateSymlinks.mock.calls[1][0]).toMatchObject({
      agentIds: ['cursor'],
    })
  })

  test('says in plain words why an agent failed, without the paths of the system message', async () => {
    // Arrange
    const systemMessage =
      "EACCES: permission denied, symlink '/Users/me/dev/task' -> '/Users/me/.codex/skills/task'"
    mockCreateSymlinks.mockResolvedValue({
      success: false,
      created: 0,
      failures: [{ agentId: 'codex', error: systemMessage }],
    })
    const { screen } = await renderModal({
      skill: makeSkill(),
      agents: [makeAgent({ id: 'codex', name: 'Codex' })],
    })

    // Act
    await screen.getByRole('checkbox', { name: 'Codex' }).click()
    await screen.getByRole('button', { name: 'Create symlink' }).click()

    // Assert
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent('No symlink created. Codex: permission denied')
  })

  test('keeps its list and buttons inside the dialog when a reason has no place to wrap', async () => {
    // Arrange
    mockCreateSymlinks.mockResolvedValue({
      success: false,
      created: 0,
      failures: [{ agentId: 'codex', error: 'x'.repeat(400) }],
    })
    const { screen } = await renderModal({
      skill: makeSkill(),
      agents: [makeAgent({ id: 'codex', name: 'Codex' })],
    })

    // Act
    await screen.getByRole('checkbox', { name: 'Codex' }).click()
    await screen.getByRole('button', { name: 'Create symlink' }).click()
    await expect.element(screen.getByRole('alert')).toBeVisible()

    // Assert
    const dialogRight = screen
      .getByRole('dialog')
      .element()
      .getBoundingClientRect().right
    await expect
      .poll(
        () =>
          dialogRight -
          screen
            .getByRole('button', { name: 'Create symlink' })
            .element()
            .getBoundingClientRect().right,
      )
      .toBeGreaterThan(0)
  })

  test('takes a tick back, and the button with it', async () => {
    // Arrange
    const { screen } = await renderModal({
      skill: makeSkill(),
      agents: [makeAgent({ id: 'codex', name: 'Codex' })],
    })
    const codex = screen.getByRole('checkbox', { name: 'Codex' })

    // Act
    await codex.click()
    await codex.click()

    // Assert
    await expect.element(codex).not.toBeChecked()
    await expect
      .element(screen.getByText('Select at least one available agent.'))
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: 'Create symlink' }))
      .toBeDisabled()
  })

  test('clears selected agents when the modal closes externally and reopens', async () => {
    // Arrange
    const firstSkill = makeSkill({ name: toSkillName('task') })
    const secondSkill = makeSkill({
      name: toSkillName('review'),
      path: toAbsolutePath('/home/user/.agents/skills/review'),
    })
    const { screen, store } = await renderModal({
      skill: firstSkill,
      agents: [makeAgent({ id: 'codex', name: 'Codex' })],
    })
    const { setSkillToSymlink } =
      await import('@/renderer/src/redux/slices/skillsSlice')
    await screen.getByRole('checkbox', { name: /Codex/i }).click()
    await expect
      .element(screen.getByRole('checkbox', { name: /Codex/i }))
      .toBeChecked()

    // Act: close the modal externally, then reopen it for a different skill.
    store.dispatch(setSkillToSymlink(null))
    store.dispatch(setSkillToSymlink(secondSkill))

    // Assert
    await expect
      .element(screen.getByRole('dialog', { name: 'Create symlink' }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('checkbox', { name: /Codex/i }))
      .not.toBeChecked()
  })
})

describe('CreateSymlinkModal occupied-agent states', () => {
  test('disables linked, local, and broken destinations with their reason labels', async () => {
    // Arrange
    const skill = makeSkill({
      symlinks: [
        {
          agentId: 'claude-code',
          agentName: 'Claude Code',
          status: 'valid',
          targetPath: toAbsolutePath('/home/user/.agents/skills/task'),
          linkPath: toAbsolutePath('/home/user/.claude/skills/task'),
          isLocal: false,
        },
        {
          agentId: 'cursor',
          agentName: 'Cursor',
          status: 'valid',
          linkPath: toAbsolutePath('/home/user/.cursor/skills/task'),
          isLocal: true,
        },
        {
          agentId: 'warp',
          agentName: 'Warp',
          status: 'broken',
          targetPath: toAbsolutePath('/home/user/.agents/skills/task'),
          linkPath: toAbsolutePath('/home/user/.warp/skills/task'),
          isLocal: false,
        },
      ],
    })

    // Act
    const { screen } = await renderModal({
      skill,
      agents: [
        makeAgent({ id: 'claude-code', name: 'Claude Code' }),
        makeAgent({ id: 'cursor', name: 'Cursor' }),
        makeAgent({ id: 'warp', name: 'Warp' }),
        makeAgent({ id: 'codex', name: 'Codex' }),
      ],
    })

    // Assert
    await expect
      .element(screen.getByRole('checkbox', { name: /Claude Code/i }))
      .toBeDisabled()
    await expect
      .element(screen.getByRole('checkbox', { name: /Cursor/i }))
      .toBeDisabled()
    await expect
      .element(screen.getByRole('checkbox', { name: /Warp/i }))
      .toBeDisabled()
    await expect
      .element(screen.getByRole('checkbox', { name: /Claude Code/i }))
      .toHaveAccessibleDescription('linked')
    await expect
      .element(screen.getByText('linked', { exact: true }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByText('local', { exact: true }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByText('broken link', { exact: true }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('checkbox', { name: /Codex/i }))
      .toBeEnabled()
  })
})

describe('CreateSymlinkModal busy state', () => {
  test('cannot be closed or changed while the symlinks are created', async () => {
    // Arrange
    const skill = makeSkill()
    const { screen, store } = await renderModal({
      skill,
      agents: [makeAgent({ id: 'codex', name: 'Codex' })],
    })
    const { createSymlinks } =
      await import('@/renderer/src/redux/slices/skillsSlice')

    // Act
    store.dispatch(
      createSymlinks.pending('create-request', {
        skill,
        skillPath: skill.path,
        agentIds: ['codex'],
      }),
    )

    // Assert
    await expect
      .element(screen.getByRole('button', { name: 'Creating…' }))
      .toBeDisabled()
    await expect
      .element(screen.getByRole('button', { name: 'Cancel' }))
      .toBeDisabled()
    await expect
      .element(screen.getByRole('checkbox', { name: 'Codex' }))
      .toBeDisabled()
    await expect
      .element(screen.getByRole('button', { name: 'Close' }))
      .not.toBeInTheDocument()

    // Act
    await userEvent.keyboard('{Escape}')

    // Assert
    await expect
      .element(screen.getByRole('dialog', { name: 'Create symlink' }))
      .toBeVisible()
    expect(store.getState().skills.skillToSymlink?.name).toBe('task')
  })

  test('gives the focus back to the button that opened it after Escape', async () => {
    // Arrange
    const opener = focusedOpener()
    await renderModal({
      skill: makeSkill(),
      agents: [makeAgent({ id: 'cursor', name: 'Cursor' })],
    })

    // Act
    await userEvent.keyboard('{Escape}')

    // Assert
    await expect.element(opener).toHaveFocus()
  })
})
