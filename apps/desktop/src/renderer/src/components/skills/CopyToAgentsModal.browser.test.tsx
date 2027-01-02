import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import { focusedOpener } from '@/renderer/src/test-utils/focusedOpener'
import type { Agent, Skill, SymlinkInfo } from '@/shared/types'
import {
  toAbsolutePath,
  toSkillCount,
  toSkillName,
  toSymlinkCount,
} from '@/shared/types'

const mockCopyToAgents = vi.fn()
const mockGetAll = vi.fn()
const mockAgentsGetAll = vi.fn()
const mockOnDeleteProgress = vi.fn(() => (): void => {})

const toastSuccess = vi.fn()
const toastWarning = vi.fn()

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    warning: (...args: unknown[]) => toastWarning(...args),
  },
}))

/**
 * Build a minimal agent fixture for Copy modal tests.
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
 * Build a minimal skill fixture for Copy modal tests.
 * @param symlinks - Source/target entries attached to the skill.
 * @returns Complete Skill object.
 * @example
 * makeSkill([])
 */
function makeSkill(symlinks: SymlinkInfo[]): Skill {
  return {
    name: toSkillName('task'),
    description: 'Task management skill',
    path: toAbsolutePath('/home/user/.agents/skills/task'),
    symlinkCount: toSymlinkCount(symlinks.length),
    symlinks,
    isSource: true,
    isOrphan: false,
  }
}

beforeEach(() => {
  mockCopyToAgents.mockReset()
  mockGetAll.mockReset()
  mockAgentsGetAll.mockReset()
  toastSuccess.mockReset()
  toastWarning.mockReset()

  mockGetAll.mockResolvedValue([])
  mockAgentsGetAll.mockResolvedValue([])

  vi.stubGlobal('electron', {
    skills: {
      copyToAgents: mockCopyToAgents,
      getAll: mockGetAll,
      onDeleteProgress: mockOnDeleteProgress,
    },
    agents: {
      getAll: mockAgentsGetAll,
    },
    source: {
      getStats: vi.fn().mockResolvedValue(null),
    },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/**
 * Render the Copy modal with a real reducer store.
 * @param options.skill - Skill opened in the modal.
 * @param options.agents - Agent rows returned by the mocked IPC bridge.
 * @param options.selectedAgentId - Current Agent View source agent.
 * @returns Render handle and Redux store.
 */
async function renderModal(options: {
  skill: Skill
  agents: Agent[]
  selectedAgentId: Agent['id'] | null
}) {
  const { skill, agents, selectedAgentId } = options
  const { default: skillsReducer } =
    await import('@/renderer/src/redux/slices/skillsSlice')
  const { default: agentsReducer } =
    await import('@/renderer/src/redux/slices/agentsSlice')
  const { default: uiReducer } =
    await import('@/renderer/src/redux/slices/uiSlice')
  const { CopyToAgentsModal } = await import('./CopyToAgentsModal')
  const { fetchAgents } =
    await import('@/renderer/src/redux/slices/agentsSlice')
  const { setSkillToCopy } =
    await import('@/renderer/src/redux/slices/skillsSlice')
  const { selectAgent } = await import('@/renderer/src/redux/slices/uiSlice')

  const store = configureStore({
    reducer: {
      skills: skillsReducer,
      agents: agentsReducer,
      ui: uiReducer,
    },
  })

  mockAgentsGetAll.mockResolvedValue(agents)

  const screen = await render(
    <Provider store={store}>
      <CopyToAgentsModal />
    </Provider>,
  )

  await store.dispatch(fetchAgents())
  if (selectedAgentId) store.dispatch(selectAgent(selectedAgentId))
  store.dispatch(setSkillToCopy(skill))

  await expect
    .element(screen.getByRole('dialog', { name: /Copy to agents/i }))
    .toBeInTheDocument()

  return { screen, store }
}

describe('CopyToAgentsModal source', () => {
  test('disables copy actions when the selected source is a broken symlink', async () => {
    // Arrange
    const skill = makeSkill([
      {
        agentId: 'claude-code',
        agentName: 'Claude Code',
        status: 'broken',
        targetPath: toAbsolutePath('/home/user/.agents/skills/task'),
        linkPath: toAbsolutePath('/home/user/.claude/skills/task'),
        isLocal: false,
      },
    ])

    // Act
    const { screen } = await renderModal({
      skill,
      agents: [
        makeAgent({ id: 'claude-code', name: 'Claude Code' }),
        makeAgent({ id: 'cursor', name: 'Cursor' }),
      ],
      selectedAgentId: 'claude-code',
    })

    // Assert
    await expect
      .element(screen.getByText('The selected agent no longer has this skill.'))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('checkbox', { name: /Cursor/i }))
      .toBeDisabled()
    await expect
      .element(screen.getByRole('button', { name: 'Copy to 0 agents' }))
      .toBeDisabled()

    expect(mockCopyToAgents).not.toHaveBeenCalled()
  })

  test('keeps copy actions enabled when the agent has the folder', async () => {
    // Arrange
    const skill = makeSkill([
      {
        agentId: 'claude-code',
        agentName: 'Claude Code',
        status: 'valid',
        linkPath: toAbsolutePath('/home/user/.claude/skills/task'),
        isLocal: true,
      },
    ])

    // Act
    const { screen } = await renderModal({
      skill,
      agents: [
        makeAgent({ id: 'claude-code', name: 'Claude Code' }),
        makeAgent({ id: 'cursor', name: 'Cursor' }),
      ],
      selectedAgentId: 'claude-code',
    })

    // Assert — a valid source resolves a usable source path, so the unavailable
    // warning never appears and the destination checkbox stays selectable
    await expect
      .element(screen.getByRole('checkbox', { name: /Cursor/i }))
      .not.toBeDisabled()
    expect(screen.container.textContent).not.toContain(
      'no longer has this skill',
    )
  })
})

describe('CopyToAgentsModal destination selection', () => {
  test('marks a destination agent as chosen when its row is clicked', async () => {
    // Arrange
    const skill = makeSkill([
      {
        agentId: 'claude-code',
        agentName: 'Claude Code',
        status: 'valid',
        linkPath: toAbsolutePath('/home/user/.claude/skills/task'),
        isLocal: true,
      },
    ])
    const { screen } = await renderModal({
      skill,
      agents: [
        makeAgent({ id: 'claude-code', name: 'Claude Code' }),
        makeAgent({ id: 'cursor', name: 'Cursor' }),
      ],
      selectedAgentId: 'claude-code',
    })
    const cursorCheckbox = screen.getByRole('checkbox', { name: /Cursor/i })

    // Act
    await cursorCheckbox.click()

    // Assert
    await expect.element(cursorCheckbox).toBeChecked()
    await expect
      .element(screen.getByRole('button', { name: 'Copy to 1 agent' }))
      .toBeEnabled()
  })
})

describe('CopyToAgentsModal copy outcome', () => {
  test('copies the source skill to every ticked agent when Copy is pressed', async () => {
    // Arrange
    mockCopyToAgents.mockResolvedValue({
      success: true,
      copied: 1,
      failures: [],
    })
    const skill = makeSkill([
      {
        agentId: 'claude-code',
        agentName: 'Claude Code',
        status: 'valid',
        linkPath: toAbsolutePath('/home/user/.claude/skills/task'),
        isLocal: true,
      },
    ])
    const { screen } = await renderModal({
      skill,
      agents: [
        makeAgent({ id: 'claude-code', name: 'Claude Code' }),
        makeAgent({ id: 'cursor', name: 'Cursor' }),
      ],
      selectedAgentId: 'claude-code',
    })
    await screen.getByRole('checkbox', { name: /Cursor/i }).click()

    // Act
    await screen.getByRole('button', { name: 'Copy to 1 agent' }).click()

    // Assert — the copy IPC receives the resolved source path and ticked target
    await vi.waitFor(() => {
      expect(mockCopyToAgents).toHaveBeenCalledWith({
        skillName: 'task',
        sourcePath: '/home/user/.claude/skills/task',
        targetAgentIds: ['cursor'],
      })
    })
  })

  test('copies the shared folder from the global view, where no agent is selected', async () => {
    // Arrange
    mockCopyToAgents.mockResolvedValue({
      success: true,
      copied: 2,
      failures: [],
    })
    const { screen } = await renderModal({
      skill: makeSkill([]),
      agents: [
        makeAgent({ id: 'claude-code', name: 'Claude Code' }),
        makeAgent({ id: 'cursor', name: 'Cursor' }),
      ],
      selectedAgentId: null,
    })

    // Act
    await screen.getByRole('checkbox', { name: 'Claude Code' }).click()
    await screen.getByRole('checkbox', { name: 'Cursor' }).click()
    await screen.getByRole('button', { name: 'Copy to 2 agents' }).click()

    // Assert
    await vi.waitFor(() => {
      expect(mockCopyToAgents).toHaveBeenCalledWith({
        skillName: 'task',
        sourcePath: '/home/user/.agents/skills/task',
        targetAgentIds: ['claude-code', 'cursor'],
      })
    })
    await vi.waitFor(() => {
      expect(toastSuccess).toHaveBeenCalledWith('Copied to 2 agents', {
        description: 'task',
      })
    })
  })

  test('names the agents that got no copy when only some did', async () => {
    // Arrange
    mockCopyToAgents.mockResolvedValue({
      success: false,
      copied: 1,
      failures: [{ agentId: 'claude-code', error: 'Already exists' }],
    })
    const { screen } = await renderModal({
      skill: makeSkill([]),
      agents: [
        makeAgent({ id: 'claude-code', name: 'Claude Code' }),
        makeAgent({ id: 'cursor', name: 'Cursor' }),
      ],
      selectedAgentId: null,
    })

    // Act
    await screen.getByRole('checkbox', { name: 'Claude Code' }).click()
    await screen.getByRole('checkbox', { name: 'Cursor' }).click()
    await screen.getByRole('button', { name: 'Copy to 2 agents' }).click()

    // Assert
    await vi.waitFor(() => {
      expect(toastWarning).toHaveBeenCalledWith('Copied to 1 agent, 1 failed', {
        description: 'Claude Code: Already exists',
      })
    })
  })

  test('stays open with the ticks and the reason when no agent got a copy', async () => {
    // Arrange
    mockCopyToAgents.mockResolvedValue({
      success: false,
      copied: 0,
      failures: [{ agentId: 'cursor', error: 'Permission denied' }],
    })
    const { screen, store } = await renderModal({
      skill: makeSkill([]),
      agents: [makeAgent({ id: 'cursor', name: 'Cursor' })],
      selectedAgentId: null,
    })

    // Act
    await screen.getByRole('checkbox', { name: 'Cursor' }).click()
    await screen.getByRole('button', { name: 'Copy to 1 agent' }).click()

    // Assert
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent('Nothing copied. Cursor: Permission denied')
    await expect
      .element(screen.getByRole('checkbox', { name: 'Cursor' }))
      .toBeChecked()
    expect(store.getState().skills.error).toBeNull()
  })
})

describe('CopyToAgentsModal dismissal', () => {
  test('closes the modal when Cancel is pressed', async () => {
    // Arrange
    const skill = makeSkill([
      {
        agentId: 'claude-code',
        agentName: 'Claude Code',
        status: 'valid',
        linkPath: toAbsolutePath('/home/user/.claude/skills/task'),
        isLocal: true,
      },
    ])
    const { screen, store } = await renderModal({
      skill,
      agents: [
        makeAgent({ id: 'claude-code', name: 'Claude Code' }),
        makeAgent({ id: 'cursor', name: 'Cursor' }),
      ],
      selectedAgentId: 'claude-code',
    })

    // Act
    await screen.getByRole('button', { name: /Cancel/i }).click()

    // Assert — clearing skillToCopy is what collapses the dialog
    await vi.waitFor(() => {
      expect(store.getState().skills.skillToCopy).toBeNull()
    })
  })

  test('closes the modal when Escape requests the dialog to close', async () => {
    // Arrange
    const skill = makeSkill([
      {
        agentId: 'claude-code',
        agentName: 'Claude Code',
        status: 'valid',
        linkPath: toAbsolutePath('/home/user/.claude/skills/task'),
        isLocal: true,
      },
    ])
    const { store } = await renderModal({
      skill,
      agents: [
        makeAgent({ id: 'claude-code', name: 'Claude Code' }),
        makeAgent({ id: 'cursor', name: 'Cursor' }),
      ],
      selectedAgentId: 'claude-code',
    })

    // Act — Escape drives Radix onOpenChange(false) -> handleOpenChange
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    )

    // Assert
    await vi.waitFor(() => {
      expect(store.getState().skills.skillToCopy).toBeNull()
    })
  })

  test('gives the focus back to the button that opened it after Escape', async () => {
    // Arrange
    const opener = focusedOpener()
    await renderModal({
      skill: makeSkill([]),
      agents: [makeAgent({ id: 'cursor', name: 'Cursor' })],
      selectedAgentId: 'claude-code',
    })

    // Act
    await userEvent.keyboard('{Escape}')

    // Assert
    await expect.element(opener).toHaveFocus()
  })
})
