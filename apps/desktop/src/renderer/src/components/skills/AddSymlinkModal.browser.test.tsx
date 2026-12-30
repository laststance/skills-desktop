import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import { focusedOpener } from '@/renderer/src/test-utils/focusedOpener'
import type { Agent, Skill } from '@/shared/types'
import {
  toAbsolutePath,
  toSkillCount,
  toSkillName,
  toSymlinkCount,
} from '@/shared/types'

const mockCreateSymlinks = vi.fn()
const mockCopyToAgents = vi.fn()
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
 * Build a minimal global-skill fixture for Add modal tests.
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
  mockCopyToAgents.mockReset()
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
      copyToAgents: mockCopyToAgents,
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
 * Render the Add modal and seed agent rows through the real fetch thunk.
 * @param options.skill - Skill to open the modal with.
 * @param options.agents - Agent rows returned by the mocked IPC bridge.
 * @returns Render handle and Redux store.
 */
async function renderModal(options: { skill: Skill; agents: Agent[] }) {
  const { skill, agents } = options
  const store = await createStore()
  const { AddSymlinkModal } = await import('./AddSymlinkModal')
  const { fetchAgents } =
    await import('@/renderer/src/redux/slices/agentsSlice')
  const { setSkillToAddSymlinks } =
    await import('@/renderer/src/redux/slices/skillsSlice')

  mockAgentsGetAll.mockResolvedValue(agents)

  const screen = await render(
    <Provider store={store}>
      <AddSymlinkModal />
    </Provider>,
  )

  await store.dispatch(fetchAgents())
  store.dispatch(setSkillToAddSymlinks(skill))

  await expect
    .element(screen.getByRole('dialog', { name: /Add skill to agents/i }))
    .toBeInTheDocument()

  return { screen, store }
}

describe('AddSymlinkModal actions', () => {
  test('offers both Add Symlink and Copy skill files as ways to attach a skill', async () => {
    // Arrange / Act
    const { screen } = await renderModal({
      skill: makeSkill(),
      agents: [makeAgent({ id: 'codex', name: 'Codex' })],
    })

    // Assert
    await expect
      .element(screen.getByRole('button', { name: /^Add Symlink$/i }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('button', { name: /Copy skill files/i }))
      .toBeInTheDocument()
  })

  test('links the skill into the chosen agent from its existing source path when Add Symlink is clicked', async () => {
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
    await screen.getByRole('button', { name: /^Add Symlink$/i }).click()

    // Assert
    await expect.poll(() => mockCreateSymlinks.mock.calls.length).toBe(1)
    expect(mockCreateSymlinks.mock.calls[0][0]).toEqual({
      skillName: 'task',
      skillPath: '/home/user/.agents/skills/task',
      agentIds: ['codex'],
    })
  })

  test('copies the skill files into the chosen agent from the source dir when Copy skill files is clicked', async () => {
    // Arrange
    mockCopyToAgents.mockResolvedValue({
      success: true,
      copied: 1,
      failures: [],
    })
    const { screen } = await renderModal({
      skill: makeSkill(),
      agents: [makeAgent({ id: 'codex', name: 'Codex' })],
    })

    // Act
    await screen.getByRole('checkbox', { name: /Codex/i }).click()
    await screen.getByRole('button', { name: /Copy skill files/i }).click()

    // Assert
    await expect.poll(() => mockCopyToAgents.mock.calls.length).toBe(1)
    expect(mockCopyToAgents.mock.calls[0][0]).toEqual({
      skillName: 'task',
      sourcePath: '/home/user/.agents/skills/task',
      targetAgentIds: ['codex'],
    })
  })

  test('shows a warning toast when copying succeeds only for some agents', async () => {
    // Arrange
    mockCopyToAgents.mockResolvedValue({
      success: false,
      copied: 1,
      failures: [{ agentId: 'cursor', error: 'Already exists' }],
    })
    const { screen } = await renderModal({
      skill: makeSkill(),
      agents: [makeAgent({ id: 'codex', name: 'Codex' })],
    })

    // Act
    await screen.getByRole('checkbox', { name: /Codex/i }).click()
    await screen.getByRole('button', { name: /Copy skill files/i }).click()

    // Assert
    await expect.poll(() => toastWarning.mock.calls.length).toBe(1)
    expect(toastSuccess).not.toHaveBeenCalled()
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
    await expect
      .poll(() => store.getState().skills.skillToAddSymlinks)
      .toBe(null)
    await expect
      .element(screen.getByRole('dialog', { name: /Add skill to agents/i }))
      .not.toBeInTheDocument()
  })

  test('shows an error toast when linking the skill fails for every agent', async () => {
    // Arrange
    mockCreateSymlinks.mockResolvedValue({
      success: false,
      created: 0,
      failures: [{ agentId: 'codex', error: 'Permission denied' }],
    })
    const { screen } = await renderModal({
      skill: makeSkill(),
      agents: [makeAgent({ id: 'codex', name: 'Codex' })],
    })

    // Act
    await screen.getByRole('checkbox', { name: /Codex/i }).click()
    await screen.getByRole('button', { name: /^Add Symlink$/i }).click()

    // Assert
    await expect.poll(() => toastError.mock.calls.length).toBe(1)
    expect(toastError.mock.calls[0]).toEqual([
      'Failed to create symlinks',
      { description: 'Codex: Permission denied' },
    ])
    expect(toastSuccess).not.toHaveBeenCalled()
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
    const { setSkillToAddSymlinks } =
      await import('@/renderer/src/redux/slices/skillsSlice')
    await screen.getByRole('checkbox', { name: /Codex/i }).click()
    await expect
      .element(screen.getByRole('checkbox', { name: /Codex/i }))
      .toBeChecked()

    // Act: close the modal externally, then reopen it for a different skill.
    store.dispatch(setSkillToAddSymlinks(null))
    store.dispatch(setSkillToAddSymlinks(secondSkill))

    // Assert
    await expect
      .element(screen.getByRole('dialog', { name: /Add skill to agents/i }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByRole('checkbox', { name: /Codex/i }))
      .not.toBeChecked()
  })
})

describe('AddSymlinkModal occupied-agent states', () => {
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

describe('AddSymlinkModal busy state', () => {
  test('keeps the modal open and disables both actions while adding symlinks', async () => {
    // Arrange
    const skill = makeSkill()
    const { screen, store } = await renderModal({
      skill,
      agents: [makeAgent({ id: 'codex', name: 'Codex' })],
    })
    const { createSymlinks } =
      await import('@/renderer/src/redux/slices/skillsSlice')

    // Act: enter the in-flight add-symlinks state.
    store.dispatch(
      createSymlinks.pending('adding-request', {
        skill,
        agentIds: ['codex'],
      }),
    )

    // Assert: both actions are disabled while the add is in flight.
    await expect
      .element(screen.getByRole('button', { name: /Adding/i }))
      .toBeDisabled()
    await expect
      .element(screen.getByRole('button', { name: /Copy skill files/i }))
      .toBeDisabled()

    // Act: attempt to close the busy modal.
    await screen.getByRole('button', { name: /^Close$/i }).click()

    // Assert: the modal stays open with the skill still selected.
    await expect
      .element(screen.getByRole('dialog', { name: /Add skill to agents/i }))
      .toBeInTheDocument()
    expect(store.getState().skills.skillToAddSymlinks?.name).toBe('task')
  })

  test('keeps the modal open and disables both actions while copying files', async () => {
    // Arrange
    const skill = makeSkill()
    const { screen, store } = await renderModal({
      skill,
      agents: [makeAgent({ id: 'codex', name: 'Codex' })],
    })
    const { copyToAgents } =
      await import('@/renderer/src/redux/slices/skillsSlice')

    // Act: enter the in-flight copy-files state.
    store.dispatch(
      copyToAgents.pending('copying-request', {
        skill,
        sourcePath: skill.path,
        agentIds: ['codex'],
      }),
    )

    // Assert: both actions are disabled while the copy is in flight.
    await expect
      .element(screen.getByRole('button', { name: /^Add Symlink$/i }))
      .toBeDisabled()
    await expect
      .element(screen.getByRole('button', { name: /Copying/i }))
      .toBeDisabled()

    // Act: attempt to close the busy modal.
    await screen.getByRole('button', { name: /^Close$/i }).click()

    // Assert: the modal stays open with the skill still selected.
    await expect
      .element(screen.getByRole('dialog', { name: /Add skill to agents/i }))
      .toBeInTheDocument()
    expect(store.getState().skills.skillToAddSymlinks?.name).toBe('task')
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
