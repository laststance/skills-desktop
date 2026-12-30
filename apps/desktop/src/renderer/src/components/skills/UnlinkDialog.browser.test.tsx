import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { render } from 'vitest-browser-react'

import type {
  FilesystemEntryIdentity,
  Skill,
  SymlinkInfo,
} from '@/shared/types'
import {
  toUnixTimestampMs,
  toAbsolutePath,
  toFileSizeBytes,
  toSkillName,
  toSymlinkCount,
} from '@/shared/types'

const mockUnlinkFromAgent = vi.fn()
const mockSkillsGetAll = vi.fn()
const mockAgentsGetAll = vi.fn()
const mockSourceGetStats = vi.fn()
const mockToastSuccess = vi.fn()
const mockToastError = vi.fn()
const mockToastWarning = vi.fn()

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: (...args: unknown[]) => mockToastError(...args),
    warning: (...args: unknown[]) => mockToastWarning(...args),
  },
}))

const directoryIdentity: FilesystemEntryIdentity = {
  kind: 'directory',
  dev: 1,
  ino: 2,
  size: toFileSizeBytes(96),
  ctimeMs: toUnixTimestampMs(3),
  mtimeMs: toUnixTimestampMs(4),
}

/**
 * Build a minimal Skill fixture for unlink-dialog tests.
 * @param overrides - Partial Skill overrides.
 * @returns Complete Skill object.
 * @example makeSkill({ name: toSkillName('task') })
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

/**
 * Build a minimal SymlinkInfo fixture for unlink-dialog tests.
 * @param overrides - Partial symlink overrides.
 * @returns Complete SymlinkInfo object.
 * @example makeSymlink({ status: 'valid' })
 */
function makeSymlink(overrides: Partial<SymlinkInfo> = {}): SymlinkInfo {
  return {
    agentId: 'cursor',
    agentName: 'Cursor',
    status: 'valid',
    targetPath: toAbsolutePath('/home/user/.agents/skills/task'),
    linkPath: toAbsolutePath('/home/user/.cursor/skills/task'),
    isLocal: false,
    ...overrides,
  }
}

beforeEach(() => {
  mockUnlinkFromAgent.mockReset()
  mockSkillsGetAll.mockReset()
  mockAgentsGetAll.mockReset()
  mockSourceGetStats.mockReset()
  mockToastSuccess.mockReset()
  mockToastError.mockReset()
  mockToastWarning.mockReset()

  // refreshAllData fan-out fetches — keep them resolved so the post-unlink
  // refresh never rejects under the dialog.
  mockSkillsGetAll.mockResolvedValue([])
  mockAgentsGetAll.mockResolvedValue([])
  mockSourceGetStats.mockResolvedValue({})

  vi.stubGlobal('electron', {
    skills: {
      unlinkFromAgent: mockUnlinkFromAgent,
      getAll: mockSkillsGetAll,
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
 * Render UnlinkDialog with a real reducer store, then open it on a skill+symlink.
 * @param options.skill - Skill targeted by the dialog (omit to leave it closed).
 * @param options.symlink - Symlink record whose shape drives the variant copy.
 * @returns Render handle and Redux store.
 */
async function renderUnlinkDialog(
  options: {
    skill?: Skill
    symlink?: SymlinkInfo
  } = {},
) {
  const { default: skillsReducer } =
    await import('@/renderer/src/redux/slices/skillsSlice')
  const { default: agentsReducer } =
    await import('@/renderer/src/redux/slices/agentsSlice')
  const { default: uiReducer } =
    await import('@/renderer/src/redux/slices/uiSlice')
  const { setSkillToUnlink } =
    await import('@/renderer/src/redux/slices/skillsSlice')
  const { UnlinkDialog } = await import('./UnlinkDialog')

  const store = configureStore({
    reducer: {
      skills: skillsReducer,
      agents: agentsReducer,
      ui: uiReducer,
    },
  })

  const screen = await render(
    <Provider store={store}>
      <UnlinkDialog />
    </Provider>,
  )

  if (options.skill && options.symlink) {
    store.dispatch(
      setSkillToUnlink({ skill: options.skill, symlink: options.symlink }),
    )
  }

  return { screen, store }
}

describe('UnlinkDialog variant copy', () => {
  test('asks by skill and agent name before it removes a live link', async () => {
    // Arrange
    const skill = makeSkill({ name: toSkillName('task') })
    const symlink = makeSymlink({ status: 'valid', agentName: 'Cursor' })

    // Act
    const { screen } = await renderUnlinkDialog({ skill, symlink })

    // Assert
    await expect
      .element(screen.getByRole('dialog', { name: /^Remove task from .+\?$/ }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByText(/stays available for other agents/))
      .toBeInTheDocument()
  })

  test('asks by skill and agent name before it moves a local folder to Trash', async () => {
    // Arrange
    const skill = makeSkill({ name: toSkillName('task') })
    const symlink = makeSymlink({
      isLocal: true,
      status: 'valid',
      filesystemIdentity: directoryIdentity,
    })

    // Act
    const { screen } = await renderUnlinkDialog({ skill, symlink })

    // Assert
    await expect
      .element(screen.getByRole('dialog', { name: /^Delete task from .+\?$/ }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByText('This moves the local skill folder to Trash.'))
      .toBeInTheDocument()
  })

  test('names the broken link before it removes one', async () => {
    // Arrange
    const skill = makeSkill({ name: toSkillName('task') })
    const symlink = makeSymlink({ status: 'broken', isLocal: false })

    // Act
    const { screen } = await renderUnlinkDialog({ skill, symlink })

    // Assert
    await expect
      .element(
        screen.getByRole('dialog', {
          name: /^Remove the broken link to task from .+\?$/,
        }),
      )
      .toBeInTheDocument()
    await expect
      .element(screen.getByText(/original skill source no longer exists/i))
      .toBeInTheDocument()
  })

  test('treats a missing symlink as broken-link cleanup copy', async () => {
    // Arrange
    // 'missing' is defensively mapped to the broken variant so it can never
    // fall through to the live-link "remove" copy.
    const skill = makeSkill({ name: toSkillName('task') })
    const symlink = makeSymlink({
      status: 'missing',
      isLocal: false,
      targetPath: undefined,
    })

    // Act
    const { screen } = await renderUnlinkDialog({ skill, symlink })

    // Assert
    await expect
      .element(
        screen.getByRole('dialog', {
          name: /^Remove the broken link to task from .+\?$/,
        }),
      )
      .toBeInTheDocument()
  })

  test('asks for a manual review when the target cannot be verified', async () => {
    // Arrange
    const skill = makeSkill({ name: toSkillName('task') })
    const symlink = makeSymlink({ status: 'inaccessible', isLocal: false })

    // Act
    const { screen } = await renderUnlinkDialog({ skill, symlink })

    // Assert
    await expect
      .element(screen.getByRole('dialog', { name: 'Manual review required' }))
      .toBeInTheDocument()
    await expect
      .element(screen.getByText(/target of task in .+ could not be verified/))
      .toBeInTheDocument()
  })

  test('names shared-folder peer agents when unlinking a valid link in a shared skills directory', async () => {
    // Arrange
    const skill = makeSkill({ name: toSkillName('task') })
    const symlink = makeSymlink({
      agentId: 'antigravity',
      agentName: 'Antigravity',
      linkPath: toAbsolutePath('/home/user/.gemini/config/skills/task'),
      status: 'valid',
    })

    // Act
    const { screen } = await renderUnlinkDialog({ skill, symlink })

    // Assert
    await expect
      .element(
        screen.getByText(/link that Antigravity shares with Antigravity CLI/),
      )
      .toBeVisible()
  })

  test('names shared-folder peer agents when deleting a local folder in a shared skills directory', async () => {
    // Arrange
    const skill = makeSkill({ name: toSkillName('task') })
    const symlink = makeSymlink({
      agentId: 'antigravity',
      agentName: 'Antigravity',
      linkPath: toAbsolutePath('/home/user/.gemini/config/skills/task'),
      isLocal: true,
      status: 'valid',
      filesystemIdentity: directoryIdentity,
    })

    // Act
    const { screen } = await renderUnlinkDialog({ skill, symlink })

    // Assert
    await expect
      .element(
        screen.getByText(
          /local skill folder that Antigravity shares with Antigravity CLI/,
        ),
      )
      .toBeVisible()
  })

  test('names shared-folder peer agents when removing a broken link in a shared skills directory', async () => {
    // Arrange
    const skill = makeSkill({ name: toSkillName('task') })
    const symlink = makeSymlink({
      agentId: 'antigravity',
      agentName: 'Antigravity',
      linkPath: toAbsolutePath('/home/user/.gemini/config/skills/task'),
      status: 'broken',
      isLocal: false,
    })

    // Act
    const { screen } = await renderUnlinkDialog({ skill, symlink })

    // Assert
    await expect
      .element(screen.getByText(/clears the shared link for Antigravity CLI/i))
      .toBeVisible()
  })
})

describe('UnlinkDialog confirm action', () => {
  test('shows a success toast and clears the target after removing a valid link', async () => {
    // Arrange
    mockUnlinkFromAgent.mockResolvedValue({ success: true })
    const skill = makeSkill({ name: toSkillName('task') })
    const symlink = makeSymlink({ status: 'valid', agentName: 'Cursor' })
    const { screen, store } = await renderUnlinkDialog({ skill, symlink })
    await expect
      .element(screen.getByRole('dialog', { name: /^Remove task from .+\?$/ }))
      .toBeInTheDocument()

    // Act
    await screen.getByRole('button', { name: /^Remove$/i }).click()

    // Assert
    await expect
      .poll(() => mockToastSuccess.mock.calls.length)
      .toBeGreaterThan(0)
    expect(mockToastSuccess).toHaveBeenCalledWith('Removed from Cursor', {
      description: 'task is no longer linked to Cursor',
    })
    await expect.poll(() => store.getState().skills.skillToUnlink).toBeNull()
  })

  test('shows an error toast with the failure reason when removal fails', async () => {
    // Arrange
    mockUnlinkFromAgent.mockResolvedValue({
      success: false,
      error: 'EPERM: operation not permitted',
    })
    const skill = makeSkill({ name: toSkillName('task') })
    const symlink = makeSymlink({ status: 'valid', agentName: 'Cursor' })
    const { screen } = await renderUnlinkDialog({ skill, symlink })
    await expect
      .element(screen.getByRole('dialog', { name: /^Remove task from .+\?$/ }))
      .toBeInTheDocument()

    // Act
    await screen.getByRole('button', { name: /^Remove$/i }).click()

    // Assert
    await expect.poll(() => mockToastError.mock.calls.length).toBeGreaterThan(0)
    expect(mockToastError).toHaveBeenCalledWith('Failed to remove skill', {
      description: 'EPERM: operation not permitted',
    })
  })

  test('falls back to a generic error message when the failure carries no reason', async () => {
    // Arrange
    // A rejected thunk with no error message must still surface a toast so the
    // user is never left without feedback after a failed unlink.
    mockUnlinkFromAgent.mockRejectedValue(new Error())
    const skill = makeSkill({ name: toSkillName('task') })
    const symlink = makeSymlink({ status: 'valid', agentName: 'Cursor' })
    const { screen } = await renderUnlinkDialog({ skill, symlink })
    await expect
      .element(screen.getByRole('dialog', { name: /^Remove task from .+\?$/ }))
      .toBeInTheDocument()

    // Act
    await screen.getByRole('button', { name: /^Remove$/i }).click()

    // Assert
    await expect.poll(() => mockToastError.mock.calls.length).toBeGreaterThan(0)
    expect(mockToastError).toHaveBeenCalledWith('Failed to remove skill', {
      description: 'An unexpected error occurred',
    })
  })

  test('warns and never calls the IPC bridge for an inaccessible target on confirm', async () => {
    // Arrange
    const skill = makeSkill({ name: toSkillName('task') })
    const symlink = makeSymlink({ status: 'inaccessible', isLocal: false })
    const { screen, store } = await renderUnlinkDialog({ skill, symlink })
    await expect
      .element(screen.getByRole('dialog', { name: 'Manual review required' }))
      .toBeInTheDocument()

    // Act
    // Two elements share the accessible name "Close": the destructive confirm
    // button (footer, first in DOM) and the Radix dialog X. `.first()` targets
    // the confirm button that drives handleUnlink.
    await screen
      .getByRole('button', { name: /^Close$/i })
      .first()
      .click()

    // Assert
    await expect
      .poll(() => mockToastWarning.mock.calls.length)
      .toBeGreaterThan(0)
    expect(mockToastWarning).toHaveBeenCalledWith('Manual review required', {
      description:
        'task was not removed because its target could not be verified.',
    })
    expect(mockUnlinkFromAgent).not.toHaveBeenCalled()
    await expect.poll(() => store.getState().skills.skillToUnlink).toBeNull()
  })
})

describe('UnlinkDialog cancel behavior', () => {
  test('keeps the names in its question while it fades out', async () => {
    // Arrange — the target is null as soon as the dialog closes, and the title
    // read "Remove from ?" until the animation ended
    const skill = makeSkill({ name: toSkillName('task') })
    const symlink = makeSymlink({ status: 'valid', agentName: 'Cursor' })
    const { screen, store } = await renderUnlinkDialog({ skill, symlink })
    const title = screen.getByRole('heading', {
      name: 'Remove task from Cursor?',
    })
    await expect.element(title).toBeVisible()
    const titleElement = title.element()

    // Act
    await screen.getByRole('button', { name: /^Cancel$/i }).click()

    // Assert — the element outlives the dialog, so it holds the last text shown
    await expect.poll(() => store.getState().skills.skillToUnlink).toBeNull()
    await expect.poll(() => titleElement.isConnected).toBe(false)
    expect(titleElement.textContent).toBe('Remove task from Cursor?')
  })

  test('clears the unlink target when cancelled while idle', async () => {
    // Arrange
    const skill = makeSkill({ name: toSkillName('task') })
    const symlink = makeSymlink({ status: 'valid' })
    const { screen, store } = await renderUnlinkDialog({ skill, symlink })
    await expect
      .element(screen.getByRole('dialog', { name: /^Remove task from .+\?$/ }))
      .toBeInTheDocument()

    // Act
    await screen.getByRole('button', { name: /^Cancel$/i }).click()

    // Assert
    await expect.poll(() => store.getState().skills.skillToUnlink).toBeNull()
  })

  test('refuses to dismiss via Escape while a removal is already in flight', async () => {
    // Arrange
    // While unlinking is true the dialog must refuse to close so the user
    // cannot abandon an in-progress destructive operation.
    const skill = makeSkill({ name: toSkillName('task') })
    const symlink = makeSymlink({ status: 'valid' })
    const { screen, store } = await renderUnlinkDialog({ skill, symlink })
    const { unlinkSkillFromAgent } =
      await import('@/renderer/src/redux/slices/skillsSlice')
    // Drive the slice into the pending state without resolving the thunk so the
    // dialog renders in its loading guard.
    store.dispatch(unlinkSkillFromAgent.pending('req-id', { skill, symlink }))
    expect(store.getState().skills.unlinking).toBe(true)
    const dialog = screen.getByRole('dialog', {
      name: /^Remove task from .+\?$/,
    })
    await expect.element(dialog).toBeInTheDocument()

    // Act
    // Escape still routes through onOpenChange even though Cancel is disabled;
    // handleClose's `if (!unlinking)` guard must swallow it.
    dialog
      .element()
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      )

    // Assert — the guard means a close attempt during unlinking is a no-op;
    // the target stays set and the dialog stays mounted.
    expect(store.getState().skills.skillToUnlink).not.toBeNull()
    await expect.element(dialog).toBeInTheDocument()
  })
})
