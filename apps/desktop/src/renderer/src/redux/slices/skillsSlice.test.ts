import { configureStore } from '@reduxjs/toolkit'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { RootState } from '@/renderer/src/redux/store'
import type {
  AbsolutePath,
  BulkDeleteResult,
  BulkUnlinkResult,
  ClearBrokenSymlinkSlotsResult,
  ClearOrphanSymlinksResult,
  FilesystemEntryIdentity,
  RestoreDeletedSkillResult,
  Skill,
  SkillName,
  SymlinkInfo,
  TombstoneId,
} from '@/shared/types'
import {
  toAbsolutePath,
  toBatchItemCount,
  toBatchItemIndex,
  toFileSizeBytes,
  toSkillName,
  toSymlinkCount,
  tombstoneId,
} from '@/shared/types'

const mockGetAll = vi.fn()
const mockUnlinkFromAgent = vi.fn()
const mockCreateSymlinks = vi.fn()
const mockCopyToAgents = vi.fn()
const mockDeleteSkills = vi.fn()
const mockClearOrphanSymlinks = vi.fn()
const mockClearBrokenSymlinkSlots = vi.fn()
const mockUnlinkManyFromAgent = vi.fn()
const mockRestoreDeletedSkill = vi.fn()
const mockOnDeleteProgress = vi.fn()

const directoryIdentity: FilesystemEntryIdentity = {
  kind: 'directory',
  dev: 1,
  ino: 2,
  size: toFileSizeBytes(96),
  ctimeMs: 3,
  mtimeMs: 4,
}

vi.stubGlobal('window', {
  electron: {
    skills: {
      getAll: mockGetAll,
      unlinkFromAgent: mockUnlinkFromAgent,
      createSymlinks: mockCreateSymlinks,
      copyToAgents: mockCopyToAgents,
      deleteSkills: mockDeleteSkills,
      clearOrphanSymlinks: mockClearOrphanSymlinks,
      clearBrokenSymlinkSlots: mockClearBrokenSymlinkSlots,
      unlinkManyFromAgent: mockUnlinkManyFromAgent,
      restoreDeletedSkill: mockRestoreDeletedSkill,
      onDeleteProgress: mockOnDeleteProgress,
    },
  },
})

/**
 * Build a minimal test store with just the skills reducer.
 * Avoids storage middleware + listener middleware used in production.
 */
async function createTestStore() {
  const { default: skillsReducer } = await import('./skillsSlice')
  return configureStore({ reducer: { skills: skillsReducer } })
}

/** Sample skill for testing */
const sampleSkill: Skill = {
  name: toSkillName('task'),
  description: 'Task management skill',
  path: toAbsolutePath('/home/user/.agents/skills/task'),
  filesystemIdentity: directoryIdentity,
  symlinkCount: toSymlinkCount(1),
  symlinks: [
    {
      agentId: 'claude-code',
      agentName: 'Claude Code',
      linkPath: toAbsolutePath('/home/user/.claude/skills/task'),
      targetPath: toAbsolutePath('/home/user/.agents/skills/task'),
      status: 'valid',
      isLocal: false,
    },
  ],
  isSource: true,
  isOrphan: false,
}

const secondSkill: Skill = {
  ...sampleSkill,
  name: toSkillName('theme-generator'),
  path: toAbsolutePath('/home/user/.agents/skills/theme-generator'),
}

const thirdSkill: Skill = {
  ...sampleSkill,
  name: toSkillName('browser'),
  path: toAbsolutePath('/home/user/.agents/skills/browser'),
}

/** Sample symlink info */
const sampleSymlink: SymlinkInfo = sampleSkill.symlinks[0]

/**
 * Build a reviewed delete target so tests exercise the mandatory path IPC contract.
 * @param skillName - Display name selected by the user.
 * @param skillPath - Reviewed source/local folder path.
 * @returns Delete thunk target with exact filesystem identity.
 * @example deleteTarget('task')
 */
function deleteTarget(
  skillName: Skill['name'],
  skillPath = `/home/user/.agents/skills/${skillName}`,
) {
  return {
    skillName,
    skillPath: toAbsolutePath(skillPath),
    filesystemIdentity: directoryIdentity,
  }
}

/**
 * Build a reviewed unlink target so tests exercise the mandatory slot IPC contract.
 * @param skillName - Display name selected by the user.
 * @param linkPath - Reviewed agent slot path.
 * @returns Unlink thunk target with exact agent-slot identity.
 * @example unlinkTarget('task')
 */
function unlinkTarget(
  skillName: Skill['name'],
  linkPath = `/home/user/.cursor/skills/${skillName}`,
) {
  return {
    skillName,
    linkPath: toAbsolutePath(linkPath),
    targetPath: toAbsolutePath(`/home/user/.agents/skills/${skillName}`),
  }
}

/** Seed items into the store so mid-op reconciliation has something to intersect. */
async function seedItems(
  store: Awaited<ReturnType<typeof createTestStore>>,
  items: Skill[],
): Promise<void> {
  mockGetAll.mockResolvedValueOnce(items)
  const { fetchSkills } = await import('./skillsSlice')
  await store.dispatch(fetchSkills())
}

describe('skillsSlice', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  test('opens with an empty, idle skills list and no pending bulk operations', async () => {
    // Arrange
    const store = await createTestStore()

    // Act
    const state = store.getState().skills

    // Assert
    expect(state.items).toEqual([])
    expect(state.selectedSkill).toBeNull()
    expect(state.loading).toBe(false)
    expect(state.error).toBeNull()
    expect(state.selectedAddAgentIds).toEqual([])
    expect(state.selectedCopyAgentIds).toEqual([])
    // v2.4 bulk-select state
    expect(state.selectedSkillNames).toEqual([])
    expect(state.selectionAnchor).toBeNull()
    expect(state.inFlightDeleteNames).toEqual([])
    expect(state.inFlightUnlinkNames).toEqual([])
    expect(state.bulkDeleting).toBe(false)
    expect(state.bulkUnlinking).toBe(false)
    expect(state.bulkProgress).toBeNull()
  })

  // --- Sync reducers (kept from pre-v2.4) ---
  test('opens the detail pane for the clicked skill, then closes it when deselected', async () => {
    // Arrange
    const { selectSkill } = await import('./skillsSlice')
    const store = await createTestStore()

    // Act + Assert — clicking a skill opens its detail
    store.dispatch(selectSkill(sampleSkill))
    expect(store.getState().skills.selectedSkill).toEqual(sampleSkill)

    // Act + Assert — deselecting closes it
    store.dispatch(selectSkill(null))
    expect(store.getState().skills.selectedSkill).toBeNull()
  })

  test('opens the unlink confirm for the chosen skill, then closes it when dismissed', async () => {
    // Arrange
    const { setSkillToUnlink } = await import('./skillsSlice')
    const store = await createTestStore()

    // Act + Assert — selecting a skill/symlink arms the unlink confirm
    store.dispatch(
      setSkillToUnlink({ skill: sampleSkill, symlink: sampleSymlink }),
    )
    expect(store.getState().skills.skillToUnlink).not.toBeNull()

    // Act + Assert — passing null dismisses it
    store.dispatch(setSkillToUnlink(null))
    expect(store.getState().skills.skillToUnlink).toBeNull()
  })

  test('opens the Add modal on a clean agent checklist and clears it again on close', async () => {
    // Arrange — a stale agent tick exists before the modal opens
    const { setSkillToAddSymlinks, toggleAddAgentSelection } =
      await import('./skillsSlice')
    const store = await createTestStore()
    store.dispatch(toggleAddAgentSelection('codex'))

    // Act + Assert — opening the Add modal resets the checklist to empty
    store.dispatch(setSkillToAddSymlinks(sampleSkill))
    expect(store.getState().skills.skillToAddSymlinks).toEqual(sampleSkill)
    expect(store.getState().skills.selectedAddAgentIds).toEqual([])

    // Act + Assert — closing the modal clears the checklist again
    store.dispatch(toggleAddAgentSelection('cursor'))
    store.dispatch(setSkillToAddSymlinks(null))
    expect(store.getState().skills.skillToAddSymlinks).toBeNull()
    expect(store.getState().skills.selectedAddAgentIds).toEqual([])
  })

  test('ticks and un-ticks an agent in the Add modal checklist', async () => {
    // Arrange
    const { toggleAddAgentSelection } = await import('./skillsSlice')
    const store = await createTestStore()

    // Act + Assert — first toggle ticks the agent
    store.dispatch(toggleAddAgentSelection('codex'))
    expect(store.getState().skills.selectedAddAgentIds).toEqual(['codex'])

    // Act + Assert — second toggle un-ticks it
    store.dispatch(toggleAddAgentSelection('codex'))
    expect(store.getState().skills.selectedAddAgentIds).toEqual([])
  })

  test('opens the Copy modal for a skill, then clears the copy checklist on close', async () => {
    // Arrange
    const { setSkillToCopy, toggleCopyAgentSelection } =
      await import('./skillsSlice')
    const store = await createTestStore()

    // Act + Assert — opening arms the Copy modal
    store.dispatch(setSkillToCopy(sampleSkill))
    expect(store.getState().skills.skillToCopy).toEqual(sampleSkill)

    // Act + Assert — closing clears both the target and the checklist
    store.dispatch(toggleCopyAgentSelection('cursor'))
    store.dispatch(setSkillToCopy(null))
    expect(store.getState().skills.skillToCopy).toBeNull()
    expect(store.getState().skills.selectedCopyAgentIds).toEqual([])
  })

  test('ticks, un-ticks, and bulk-clears agents in the Copy modal checklist', async () => {
    // Arrange
    const { toggleCopyAgentSelection, clearCopyAgentSelection } =
      await import('./skillsSlice')
    const store = await createTestStore()

    // Act + Assert — first toggle ticks the agent
    store.dispatch(toggleCopyAgentSelection('codex'))
    expect(store.getState().skills.selectedCopyAgentIds).toEqual(['codex'])

    // Act + Assert — second toggle un-ticks it
    store.dispatch(toggleCopyAgentSelection('codex'))
    expect(store.getState().skills.selectedCopyAgentIds).toEqual([])

    // Act + Assert — clearing wipes the whole checklist at once
    store.dispatch(toggleCopyAgentSelection('cursor'))
    store.dispatch(clearCopyAgentSelection())
    expect(store.getState().skills.selectedCopyAgentIds).toEqual([])
  })

  // --- fetchSkills thunk ---
  test('shows a loading state while the skills inventory is being fetched', async () => {
    // Arrange — keep the fetch pending so the loading state is observable
    let resolve!: (value: Skill[]) => void
    mockGetAll.mockReturnValue(
      new Promise<Skill[]>((r) => {
        resolve = r
      }),
    )
    const store = await createTestStore()
    const { fetchSkills } = await import('./skillsSlice')

    // Act
    const promise = store.dispatch(fetchSkills())

    // Assert
    expect(store.getState().skills.loading).toBe(true)
    expect(store.getState().skills.error).toBeNull()

    resolve([sampleSkill])
    await promise
  })

  test('lists the fetched skills once the inventory load resolves', async () => {
    // Arrange
    mockGetAll.mockResolvedValue([sampleSkill])
    const store = await createTestStore()
    const { fetchSkills } = await import('./skillsSlice')

    // Act
    await store.dispatch(fetchSkills())

    // Assert
    const state = store.getState().skills
    expect(state.items).toHaveLength(1)
    expect(state.items[0].name).toBe('task')
    expect(state.loading).toBe(false)
  })

  test('surfaces the failure message when the skills inventory load fails', async () => {
    // Arrange
    mockGetAll.mockRejectedValue(new Error('Network error'))
    const store = await createTestStore()
    const { fetchSkills } = await import('./skillsSlice')

    // Act
    await store.dispatch(fetchSkills())

    // Assert
    const state = store.getState().skills
    expect(state.loading).toBe(false)
    expect(state.error).toBe('Network error')
  })

  // --- unlinkSkillFromAgent thunk ---
  test('closes the detail pane and unlink confirm once a single unlink succeeds', async () => {
    // Arrange
    mockUnlinkFromAgent.mockResolvedValue({ success: true })
    const store = await createTestStore()
    const { selectSkill, unlinkSkillFromAgent } = await import('./skillsSlice')
    store.dispatch(selectSkill(sampleSkill))

    // Act
    await store.dispatch(
      unlinkSkillFromAgent({ skill: sampleSkill, symlink: sampleSymlink }),
    )

    // Assert
    expect(store.getState().skills.selectedSkill).toBeNull()
    expect(store.getState().skills.skillToUnlink).toBeNull()
    expect(store.getState().skills.unlinking).toBe(false)
  })

  test('surfaces the failure message when a single unlink is rejected by the OS', async () => {
    // Arrange
    mockUnlinkFromAgent.mockResolvedValue({
      success: false,
      error: 'Permission denied',
    })
    const store = await createTestStore()
    const { unlinkSkillFromAgent } = await import('./skillsSlice')

    // Act
    await store.dispatch(
      unlinkSkillFromAgent({ skill: sampleSkill, symlink: sampleSymlink }),
    )

    // Assert
    expect(store.getState().skills.unlinking).toBe(false)
    expect(store.getState().skills.error).toBe('Permission denied')
  })

  test('sends the reviewed local directory identity to IPC when unlinking a local slot', async () => {
    // Arrange
    mockUnlinkFromAgent.mockResolvedValue({ success: true })
    const localSymlink: SymlinkInfo = {
      ...sampleSymlink,
      isLocal: true,
      targetPath: undefined,
      filesystemIdentity: directoryIdentity,
    }
    const store = await createTestStore()
    const { unlinkSkillFromAgent } = await import('./skillsSlice')

    // Act
    await store.dispatch(
      unlinkSkillFromAgent({ skill: sampleSkill, symlink: localSymlink }),
    )

    // Assert
    expect(mockUnlinkFromAgent).toHaveBeenCalledWith({
      skillName: 'task',
      agentId: 'claude-code',
      linkPath: '/home/user/.claude/skills/task',
      confirmedLocalDirectoryDelete: true,
      reviewedDirectoryIdentity: directoryIdentity,
    })
  })

  test('unlinkSkillFromAgent asks for rescan when local directory identity is missing', async () => {
    // Arrange
    const localSymlink: SymlinkInfo = {
      ...sampleSymlink,
      isLocal: true,
      targetPath: undefined,
      filesystemIdentity: undefined,
    }

    const store = await createTestStore()
    const { unlinkSkillFromAgent } = await import('./skillsSlice')

    // Act
    await store.dispatch(
      unlinkSkillFromAgent({ skill: sampleSkill, symlink: localSymlink }),
    )

    // Assert
    expect(mockUnlinkFromAgent).not.toHaveBeenCalled()
    expect(store.getState().skills.error).toBe(
      'Rescan before delete. The reviewed local folder identity is missing.',
    )
  })

  test('rejects the unlink action for retry when a local slot has no reviewed folder identity', async () => {
    // Arrange — a stale local slot whose reviewed identity has been lost
    const staleLocalSymlink: SymlinkInfo = {
      ...sampleSymlink,
      isLocal: true,
      targetPath: undefined,
      filesystemIdentity: undefined,
    }
    const store = await createTestStore()
    const { unlinkSkillFromAgent } = await import('./skillsSlice')

    // Act
    const action = await store.dispatch(
      unlinkSkillFromAgent({ skill: sampleSkill, symlink: staleLocalSymlink }),
    )

    // Assert — the guard short-circuits before IPC and the thunk rejects so the
    // confirm dialog can stay open for a rescan-then-retry instead of closing.
    expect(unlinkSkillFromAgent.rejected.match(action)).toBe(true)
    // Narrow the dispatched action to the rejected variant so `.error` is typed.
    if (unlinkSkillFromAgent.rejected.match(action)) {
      expect(action.error.message).toBe(
        'Rescan before delete. The reviewed local folder identity is missing.',
      )
    }
    expect(mockUnlinkFromAgent).not.toHaveBeenCalled()
    expect(store.getState().skills.unlinking).toBe(false)
  })

  test('unlinkSkillFromAgent asks for rescan when symlink target identity is missing', async () => {
    // Arrange
    const staleSymlink: SymlinkInfo = {
      ...sampleSymlink,
      isLocal: false,
      targetPath: undefined,
    }

    const store = await createTestStore()
    const { unlinkSkillFromAgent } = await import('./skillsSlice')

    // Act
    await store.dispatch(
      unlinkSkillFromAgent({ skill: sampleSkill, symlink: staleSymlink }),
    )

    // Assert
    expect(mockUnlinkFromAgent).not.toHaveBeenCalled()
    expect(store.getState().skills.error).toBe(
      'Rescan before unlink. The reviewed symlink target is missing.',
    )
  })

  // --- createSymlinks thunk ---
  test('closes the Add modal and clears its checklist once symlinks are created', async () => {
    // Arrange
    mockCreateSymlinks.mockResolvedValue({
      success: true,
      created: 2,
      failures: [],
    })
    const store = await createTestStore()
    const { setSkillToAddSymlinks, toggleAddAgentSelection, createSymlinks } =
      await import('./skillsSlice')
    store.dispatch(setSkillToAddSymlinks(sampleSkill))
    store.dispatch(toggleAddAgentSelection('cursor'))

    // Act
    await store.dispatch(
      createSymlinks({
        skill: sampleSkill,
        agentIds: ['cursor', 'codex'],
      }),
    )

    // Assert
    expect(store.getState().skills.skillToAddSymlinks).toBeNull()
    expect(store.getState().skills.selectedAddAgentIds).toEqual([])
    expect(store.getState().skills.addingSymlinks).toBe(false)
  })

  test('surfaces an error when every requested symlink fails to create', async () => {
    // Arrange
    mockCreateSymlinks.mockResolvedValue({
      success: false,
      created: 0,
      failures: ['cursor'],
    })
    const store = await createTestStore()
    const { createSymlinks } = await import('./skillsSlice')

    // Act
    await store.dispatch(
      createSymlinks({ skill: sampleSkill, agentIds: ['cursor'] }),
    )

    // Assert
    expect(store.getState().skills.error).toBe('Failed to create any symlinks')
  })

  // --- copyToAgents thunk ---
  test('closes both the Copy and Add modals and clears their checklists once the copy succeeds', async () => {
    // Arrange
    mockCopyToAgents.mockResolvedValue({
      success: true,
      copied: 1,
      failures: [],
    })
    const store = await createTestStore()
    const {
      setSkillToAddSymlinks,
      setSkillToCopy,
      toggleAddAgentSelection,
      toggleCopyAgentSelection,
      copyToAgents,
    } = await import('./skillsSlice')
    store.dispatch(setSkillToCopy(sampleSkill))
    store.dispatch(setSkillToAddSymlinks(sampleSkill))
    store.dispatch(toggleAddAgentSelection('cursor'))
    store.dispatch(toggleCopyAgentSelection('codex'))

    // Act
    await store.dispatch(
      copyToAgents({
        skill: sampleSkill,
        sourcePath: sampleSymlink.linkPath,
        agentIds: ['codex'],
      }),
    )

    // Assert
    expect(store.getState().skills.skillToCopy).toBeNull()
    expect(store.getState().skills.skillToAddSymlinks).toBeNull()
    expect(store.getState().skills.selectedAddAgentIds).toEqual([])
    expect(store.getState().skills.selectedCopyAgentIds).toEqual([])
    expect(store.getState().skills.copying).toBe(false)
  })

  test('surfaces an error when the copy fails for every target agent', async () => {
    // Arrange
    mockCopyToAgents.mockResolvedValue({
      success: false,
      copied: 0,
      failures: ['codex'],
    })
    const store = await createTestStore()
    const { copyToAgents } = await import('./skillsSlice')

    // Act
    await store.dispatch(
      copyToAgents({
        skill: sampleSkill,
        sourcePath: sampleSymlink.linkPath,
        agentIds: ['codex'],
      }),
    )

    // Assert
    expect(store.getState().skills.error).toBe('Failed to copy to any agent')
  })
})

describe('skillsSlice bulkCopyToAgents thunk', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const item = (
    name: string,
  ): { skillName: SkillName; sourcePath: AbsolutePath } => ({
    skillName: toSkillName(name),
    sourcePath: toAbsolutePath(`/Users/me/.agents/skills/${name}`),
  })

  test('copies every selected skill to the chosen agents and returns one outcome per skill', async () => {
    // Arrange
    mockCopyToAgents.mockResolvedValue({
      success: true,
      copied: 2,
      failures: [],
    })
    const store = await createTestStore()
    const { bulkCopyToAgents } = await import('./skillsSlice')

    // Act
    const result = await store.dispatch(
      bulkCopyToAgents({
        items: [item('alpha'), item('beta')],
        agentIds: ['codex', 'cursor'],
      }),
    )

    // Assert
    expect(mockCopyToAgents).toHaveBeenCalledTimes(2)
    expect(bulkCopyToAgents.fulfilled.match(result)).toBe(true)
    if (bulkCopyToAgents.fulfilled.match(result)) {
      expect(result.payload.perSkill).toEqual([
        { skillName: 'alpha', copied: 2, failures: [] },
        { skillName: 'beta', copied: 2, failures: [] },
      ])
    }
    expect(store.getState().skills.bulkCopying).toBe(false)
  })

  test('keeps copying the rest of the batch when one skill fails on an occupied target', async () => {
    // Arrange — alpha is clean; beta already exists on codex
    mockCopyToAgents
      .mockResolvedValueOnce({ success: true, copied: 1, failures: [] })
      .mockResolvedValueOnce({
        success: false,
        copied: 0,
        failures: [{ agentId: 'codex', error: 'Already exists' }],
      })
    const store = await createTestStore()
    const { bulkCopyToAgents } = await import('./skillsSlice')

    // Act
    const result = await store.dispatch(
      bulkCopyToAgents({
        items: [item('alpha'), item('beta')],
        agentIds: ['codex'],
      }),
    )

    // Assert — both attempted (no abort), beta's per-target failure recorded
    expect(mockCopyToAgents).toHaveBeenCalledTimes(2)
    if (bulkCopyToAgents.fulfilled.match(result)) {
      expect(result.payload.perSkill[0]).toEqual({
        skillName: 'alpha',
        copied: 1,
        failures: [],
      })
      expect(result.payload.perSkill[1]).toEqual({
        skillName: 'beta',
        copied: 0,
        failures: [{ agentId: 'codex', error: 'Already exists' }],
      })
    }
  })

  test('records a per-target failure when the copy IPC rejects, without aborting the batch', async () => {
    // Arrange — alpha's IPC throws (e.g. source path validation), beta succeeds
    mockCopyToAgents
      .mockRejectedValueOnce(new Error('Invalid source path'))
      .mockResolvedValueOnce({ success: true, copied: 1, failures: [] })
    const store = await createTestStore()
    const { bulkCopyToAgents } = await import('./skillsSlice')

    // Act
    const result = await store.dispatch(
      bulkCopyToAgents({
        items: [item('alpha'), item('beta')],
        agentIds: ['codex'],
      }),
    )

    // Assert — alpha rejected → recorded as a failure; beta still copied
    expect(mockCopyToAgents).toHaveBeenCalledTimes(2)
    if (bulkCopyToAgents.fulfilled.match(result)) {
      expect(result.payload.perSkill[0]).toEqual({
        skillName: 'alpha',
        copied: 0,
        failures: [{ agentId: 'codex', error: 'Invalid source path' }],
      })
      expect(result.payload.perSkill[1]).toEqual({
        skillName: 'beta',
        copied: 1,
        failures: [],
      })
    }
  })

  test('sets bulkCopying true while in flight and false once settled', async () => {
    // Arrange
    mockCopyToAgents.mockResolvedValue({
      success: true,
      copied: 1,
      failures: [],
    })
    const store = await createTestStore()
    const { bulkCopyToAgents } = await import('./skillsSlice')

    // Act — read the flag before awaiting the dispatch
    const pending = store.dispatch(
      bulkCopyToAgents({
        items: [item('alpha')],
        agentIds: ['codex'],
      }),
    )
    const inFlight = store.getState().skills.bulkCopying
    await pending

    // Assert
    expect(inFlight).toBe(true)
    expect(store.getState().skills.bulkCopying).toBe(false)
  })

  test('leaves the list selection intact after copying so the same rows can be copied elsewhere', async () => {
    // Arrange — two skills ticked; copy is non-destructive
    mockCopyToAgents.mockResolvedValue({
      success: true,
      copied: 1,
      failures: [],
    })
    const store = await createTestStore()
    const { bulkCopyToAgents, selectAll } = await import('./skillsSlice')
    store.dispatch(selectAll([toSkillName('alpha'), toSkillName('beta')]))

    // Act
    await store.dispatch(
      bulkCopyToAgents({
        items: [item('alpha'), item('beta')],
        agentIds: ['codex'],
      }),
    )

    // Assert — selection survives (unlike deleteSelectedSkills, which clears it)
    expect(store.getState().skills.selectedSkillNames).toEqual([
      'alpha',
      'beta',
    ])
  })

  test('cancels a dispatch while another bulk copy is already in flight (single-flight guard)', async () => {
    // Arrange — simulate an in-flight batch by putting the slice in its pending
    // state, exactly as a real first dispatch would (bulkCopying = true).
    const store = await createTestStore()
    const { bulkCopyToAgents } = await import('./skillsSlice')
    store.dispatch(
      bulkCopyToAgents.pending('inflight-request-id', {
        items: [item('alpha')],
        agentIds: ['codex'],
      }),
    )
    expect(store.getState().skills.bulkCopying).toBe(true)

    // Act — a second concurrent dispatch must be cancelled by the thunk's
    // `condition` before its payload creator (the IPC fan-out) ever runs.
    const result = await store.dispatch(
      bulkCopyToAgents({
        items: [item('beta')],
        agentIds: ['codex'],
      }),
    )

    // Assert — rejected via `condition`, and the copy IPC was never invoked
    expect(bulkCopyToAgents.rejected.match(result)).toBe(true)
    if (bulkCopyToAgents.rejected.match(result)) {
      expect(result.meta.condition).toBe(true)
    }
    expect(mockCopyToAgents).not.toHaveBeenCalled()
  })

  test('cancels a delete-family dispatch while another delete op is in flight so it cannot clobber in-flight names', async () => {
    // Arrange — an in-flight orphan clear holds bulkDeleting; a second
    // delete-family dispatch (two independent dialogs racing) would otherwise
    // overwrite inFlightDeleteNames and drop the busy flag on the first settle.
    const store = await createTestStore()
    const { deleteSelectedSkills, clearSelectedOrphanSymlinks } =
      await import('./skillsSlice')
    await seedItems(store, [
      { ...sampleSkill, name: toSkillName('alpha') },
      { ...sampleSkill, name: toSkillName('beta') },
    ])
    store.dispatch(
      clearSelectedOrphanSymlinks.pending('inflight-orphan-req', [
        {
          skillName: toSkillName('alpha'),
          agents: [
            {
              agentId: 'codex',
              linkPath: toAbsolutePath('/home/u/.codex/skills/alpha'),
              targetPath: toAbsolutePath('/home/u/.agents/skills/alpha'),
            },
          ],
        },
      ]),
    )
    expect(store.getState().skills.bulkDeleting).toBe(true)
    expect(store.getState().skills.inFlightDeleteNames).toEqual(['alpha'])

    // Act — the overlapping delete must be cancelled before its pending
    // reducer can overwrite inFlightDeleteNames.
    const result = await store.dispatch(
      deleteSelectedSkills([deleteTarget(toSkillName('beta'))]),
    )

    // Assert — cancelled via `condition`: no pending dispatch ran, the IPC was
    // never invoked, and the first op's in-flight state is untouched.
    expect(deleteSelectedSkills.rejected.match(result)).toBe(true)
    if (deleteSelectedSkills.rejected.match(result)) {
      expect(result.meta.condition).toBe(true)
    }
    expect(mockDeleteSkills).not.toHaveBeenCalled()
    expect(store.getState().skills.bulkDeleting).toBe(true)
    expect(store.getState().skills.inFlightDeleteNames).toEqual(['alpha'])
  })

  test('cancels an unlink-family dispatch while another unlink op is in flight so it cannot clobber in-flight names', async () => {
    // Arrange — an in-flight broken-slot clear holds bulkUnlinking; a racing
    // unlinkSelectedFromAgent would overwrite inFlightUnlinkNames and its
    // settle would drop the busy flag while the first op still runs.
    const store = await createTestStore()
    const { clearSelectedBrokenSymlinkSlots, unlinkSelectedFromAgent } =
      await import('./skillsSlice')
    await seedItems(store, [
      { ...sampleSkill, name: toSkillName('alpha') },
      { ...sampleSkill, name: toSkillName('beta') },
    ])
    store.dispatch(
      clearSelectedBrokenSymlinkSlots.pending('inflight-broken-req', {
        items: [
          {
            agentId: 'codex',
            linkName: toSkillName('alpha'),
            displaySkillName: toSkillName('alpha'),
            linkPath: toAbsolutePath('/home/u/.codex/skills/alpha'),
            targetPath: toAbsolutePath('/home/u/.agents/skills/alpha'),
          },
        ],
      }),
    )
    expect(store.getState().skills.bulkUnlinking).toBe(true)
    expect(store.getState().skills.inFlightUnlinkNames).toEqual(['alpha'])

    // Act
    const result = await store.dispatch(
      unlinkSelectedFromAgent({
        agentId: 'cursor',
        selectedNames: [unlinkTarget(toSkillName('beta'))],
      }),
    )

    // Assert
    expect(unlinkSelectedFromAgent.rejected.match(result)).toBe(true)
    if (unlinkSelectedFromAgent.rejected.match(result)) {
      expect(result.meta.condition).toBe(true)
    }
    expect(mockUnlinkManyFromAgent).not.toHaveBeenCalled()
    expect(store.getState().skills.bulkUnlinking).toBe(true)
    expect(store.getState().skills.inFlightUnlinkNames).toEqual(['alpha'])
  })

  test('re-enables the list header and surfaces the error message when the whole copy batch rejects', async () => {
    // Arrange — drive the slice into its in-flight pending state first, then
    // reject the same request (a thrown payload creator, not a per-skill catch).
    const store = await createTestStore()
    const { bulkCopyToAgents } = await import('./skillsSlice')
    store.dispatch(
      bulkCopyToAgents.pending('req-1', { items: [], agentIds: [] }),
    )
    expect(store.getState().skills.bulkCopying).toBe(true)

    // Act
    store.dispatch(
      bulkCopyToAgents.rejected(new Error('Bulk copy failed'), 'req-1', {
        items: [],
        agentIds: [],
      }),
    )

    // Assert
    expect(store.getState().skills.bulkCopying).toBe(false)
    expect(store.getState().skills.error).toBe('Bulk copy failed')
  })
})

describe('skillsSlice bulk selection reducers (v2.4)', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  test('selects a clicked row and pins it as the range anchor', async () => {
    // Arrange
    const { toggleSelection } = await import('./skillsSlice')
    const store = await createTestStore()

    // Act
    store.dispatch(toggleSelection(toSkillName('task')))

    // Assert
    expect(store.getState().skills.selectedSkillNames).toEqual(['task'])
    expect(store.getState().skills.selectionAnchor).toBe('task')
  })

  test('drops the tick and anchor of a skill a refresh no longer finds, so the list header does not count it as hidden by a filter', async () => {
    // Arrange — 'browser' is ticked last, so it holds the anchor
    const { fetchSkills, toggleSelection } = await import('./skillsSlice')
    const store = await createTestStore()
    await seedItems(store, [sampleSkill, secondSkill, thirdSkill])
    store.dispatch(toggleSelection(toSkillName('task')))
    store.dispatch(toggleSelection(toSkillName('browser')))

    // Act — 'browser' was removed outside the app
    store.dispatch(fetchSkills.fulfilled([sampleSkill, secondSkill], 'req-id'))

    // Assert
    expect(store.getState().skills.selectedSkillNames).toEqual(['task'])
    expect(store.getState().skills.selectionAnchor).toBeNull()
  })

  test('keeps the ticks and anchor that a refresh still finds', async () => {
    // Arrange — 'task' is ticked last, so it holds the anchor
    const { fetchSkills, toggleSelection } = await import('./skillsSlice')
    const store = await createTestStore()
    await seedItems(store, [sampleSkill, secondSkill, thirdSkill])
    store.dispatch(toggleSelection(toSkillName('browser')))
    store.dispatch(toggleSelection(toSkillName('task')))
    const selectionBeforeRefresh = store.getState().skills.selectedSkillNames

    // Act — only the unticked 'theme-generator' was removed
    store.dispatch(fetchSkills.fulfilled([sampleSkill, thirdSkill], 'req-id'))

    // Assert — the same array, so nothing that reads it re-renders
    expect(store.getState().skills.selectedSkillNames).toBe(
      selectionBeforeRefresh,
    )
    expect(store.getState().skills.selectedSkillNames).toEqual([
      'browser',
      'task',
    ])
    expect(store.getState().skills.selectionAnchor).toBe('task')
  })

  test('deselects a row on a second click but keeps it as the anchor', async () => {
    // Arrange
    const { toggleSelection } = await import('./skillsSlice')
    const store = await createTestStore()

    // Act
    store.dispatch(toggleSelection(toSkillName('task')))
    store.dispatch(toggleSelection(toSkillName('task')))

    // Assert
    expect(store.getState().skills.selectedSkillNames).toEqual([])
    // Anchor remains — matches macOS Finder "last clicked row" semantics
    expect(store.getState().skills.selectionAnchor).toBe('task')
  })

  test('shift-clicking a range adds the spanned rows in order and moves the anchor to the end', async () => {
    // Arrange
    const { toggleSelection, selectRange } = await import('./skillsSlice')
    const store = await createTestStore()

    // Act
    store.dispatch(toggleSelection(toSkillName('task')))
    store.dispatch(
      selectRange([
        toSkillName('task'),
        toSkillName('theme'),
        toSkillName('browser'),
      ]),
    )

    // Assert
    expect(store.getState().skills.selectedSkillNames).toEqual([
      'task',
      'theme',
      'browser',
    ])
    // Anchor advances to the last target of the range
    expect(store.getState().skills.selectionAnchor).toBe('browser')
  })

  test('keeps each row once when a shift-click range overlaps the existing selection', async () => {
    // Arrange
    const { toggleSelection, selectRange } = await import('./skillsSlice')
    const store = await createTestStore()

    // Act
    store.dispatch(toggleSelection(toSkillName('task')))
    store.dispatch(toggleSelection(toSkillName('browser')))
    store.dispatch(
      selectRange([
        toSkillName('task'),
        toSkillName('theme'),
        toSkillName('browser'),
      ]),
    )

    // Assert
    expect(store.getState().skills.selectedSkillNames).toEqual([
      'task',
      'browser',
      'theme',
    ])
  })

  test('replaces the whole selection and moves the anchor to the last row when select-all runs', async () => {
    // Arrange
    const { toggleSelection, selectAll } = await import('./skillsSlice')
    const store = await createTestStore()

    // Act
    store.dispatch(toggleSelection(toSkillName('zebra')))
    store.dispatch(
      selectAll([
        toSkillName('task'),
        toSkillName('theme'),
        toSkillName('browser'),
      ]),
    )

    // Assert
    expect(store.getState().skills.selectedSkillNames).toEqual([
      'task',
      'theme',
      'browser',
    ])
    expect(store.getState().skills.selectionAnchor).toBe('browser')
  })

  test('keeps the existing anchor when a shift-click range resolves to no rows', async () => {
    // Arrange — a prior single click pinned 'task' as the range anchor
    const { toggleSelection, selectRange } = await import('./skillsSlice')
    const store = await createTestStore()
    store.dispatch(toggleSelection(toSkillName('task')))

    // Act — an empty range payload (no spanned rows) must not move the anchor
    store.dispatch(selectRange([]))

    // Assert — anchor stays on the last real click so a follow-up shift-click
    // still extends from 'task' instead of losing its origin
    expect(store.getState().skills.selectionAnchor).toBe('task')
    expect(store.getState().skills.selectedSkillNames).toEqual(['task'])
  })

  test('clears the selection and anchor when select-all is given an empty list', async () => {
    // Arrange
    const { toggleSelection, selectAll } = await import('./skillsSlice')
    const store = await createTestStore()

    // Act
    store.dispatch(toggleSelection(toSkillName('task')))
    store.dispatch(selectAll([]))

    // Assert
    expect(store.getState().skills.selectedSkillNames).toEqual([])
    expect(store.getState().skills.selectionAnchor).toBeNull()
  })

  test('clears the selection and anchor when the user clears the selection', async () => {
    // Arrange
    const { toggleSelection, clearSelection } = await import('./skillsSlice')
    const store = await createTestStore()

    // Act
    store.dispatch(toggleSelection(toSkillName('task')))
    store.dispatch(toggleSelection(toSkillName('theme')))
    store.dispatch(clearSelection())

    // Assert
    expect(store.getState().skills.selectedSkillNames).toEqual([])
    expect(store.getState().skills.selectionAnchor).toBeNull()
  })

  test('keeps only the retryable rows ticked when a settled bulk op narrows the selection', async () => {
    // Arrange — three rows ticked; 'browser' (the anchor) is not retryable
    const { toggleSelection, narrowSelection } = await import('./skillsSlice')
    const store = await createTestStore()
    store.dispatch(toggleSelection(toSkillName('task')))
    store.dispatch(toggleSelection(toSkillName('theme')))
    store.dispatch(toggleSelection(toSkillName('browser')))

    // Act — 'zebra' was never ticked, so narrowing must not add it
    store.dispatch(
      narrowSelection([toSkillName('theme'), toSkillName('zebra')]),
    )

    // Assert — the anchor left the selection, so a later shift-click starts fresh
    expect(store.getState().skills.selectedSkillNames).toEqual(['theme'])
    expect(store.getState().skills.selectionAnchor).toBeNull()
  })

  test('keeps the range anchor when its row stays ticked after narrowing', async () => {
    // Arrange — 'theme' is ticked last, so it is the anchor
    const { toggleSelection, narrowSelection } = await import('./skillsSlice')
    const store = await createTestStore()
    store.dispatch(toggleSelection(toSkillName('task')))
    store.dispatch(toggleSelection(toSkillName('theme')))

    // Act
    store.dispatch(narrowSelection([toSkillName('theme')]))

    // Assert
    expect(store.getState().skills.selectedSkillNames).toEqual(['theme'])
    expect(store.getState().skills.selectionAnchor).toBe('theme')
  })

  test('leaves nothing ticked when a settled bulk op has no retryable failure', async () => {
    // Arrange
    const { toggleSelection, narrowSelection } = await import('./skillsSlice')
    const store = await createTestStore()
    store.dispatch(toggleSelection(toSkillName('task')))
    store.dispatch(toggleSelection(toSkillName('theme')))

    // Act
    store.dispatch(narrowSelection([]))

    // Assert
    expect(store.getState().skills.selectedSkillNames).toEqual([])
    expect(store.getState().skills.selectionAnchor).toBeNull()
  })

  test('shows the bulk progress counter during an operation and hides it when cleared', async () => {
    // Arrange
    const { setBulkProgress } = await import('./skillsSlice')
    const store = await createTestStore()

    // Act + Assert — setting a counter shows progress
    store.dispatch(
      setBulkProgress({
        current: toBatchItemIndex(3),
        total: toBatchItemCount(10),
      }),
    )
    expect(store.getState().skills.bulkProgress).toEqual({
      current: 3,
      total: 10,
    })

    // Act + Assert — clearing hides it
    store.dispatch(setBulkProgress(null))
    expect(store.getState().skills.bulkProgress).toBeNull()
  })

  test('opens the bulk Copy-to-agents modal from the list header and closes it on dismiss', async () => {
    // Arrange
    const { setBulkCopyModalOpen } = await import('./skillsSlice')
    const store = await createTestStore()

    // Act — the list header's "Copy to…" opens the BulkCopyToAgentsModal
    store.dispatch(setBulkCopyModalOpen(true))

    // Assert
    expect(store.getState().skills.bulkCopyModalOpen).toBe(true)

    // Act — the modal dispatches false on dismiss/Cancel/completion
    store.dispatch(setBulkCopyModalOpen(false))

    // Assert
    expect(store.getState().skills.bulkCopyModalOpen).toBe(false)
  })
})

describe('skillsSlice deleteSelectedSkills thunk', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  test('marks only the still-present skills as deleting and drops a ghost name while a bulk delete is in flight', async () => {
    // Arrange
    const store = await createTestStore()
    await seedItems(store, [sampleSkill, secondSkill])
    // Hold the thunk pending indefinitely
    let resolve!: (value: BulkDeleteResult) => void
    mockDeleteSkills.mockReturnValue(
      new Promise<BulkDeleteResult>((r) => {
        resolve = r
      }),
    )
    const { deleteSelectedSkills } = await import('./skillsSlice')

    // Act — include a ghost name that is NOT in state.items; reconciliation should drop it
    const promise = store.dispatch(
      deleteSelectedSkills([
        deleteTarget(toSkillName('task')),
        deleteTarget(toSkillName('theme-generator')),
        deleteTarget(toSkillName('already-gone')),
      ]),
    )

    // Assert
    expect(store.getState().skills.bulkDeleting).toBe(true)
    expect(store.getState().skills.inFlightDeleteNames).toEqual([
      'task',
      'theme-generator',
    ])
    expect(store.getState().skills.error).toBeNull()

    resolve({
      items: [
        {
          skillName: toSkillName('task'),
          outcome: 'deleted',
          tombstoneId: tombstoneId('1-task-aaaaaaaa'),
          symlinksRemoved: toSymlinkCount(2),
          cascadeAgents: [],
        },
        {
          skillName: toSkillName('theme-generator'),
          outcome: 'deleted',
          tombstoneId: tombstoneId('1-theme-generator-bbbbbbbb'),
          symlinksRemoved: toSymlinkCount(0),
          cascadeAgents: [],
        },
        {
          skillName: toSkillName('already-gone'),
          outcome: 'error',
          error: { message: 'Not present' },
        },
      ],
    })
    await promise
  })

  test('sends the reviewed source path through the deleteSkills IPC call', async () => {
    // Arrange
    const store = await createTestStore()
    mockDeleteSkills.mockResolvedValue({
      items: [
        {
          skillName: toSkillName('metadata-title'),
          outcome: 'deleted',
          tombstoneId: tombstoneId('1-metadata-title-aaaaaaaa'),
          symlinksRemoved: toSymlinkCount(1),
          cascadeAgents: [],
        },
      ],
    } satisfies BulkDeleteResult)
    const { deleteSelectedSkills } = await import('./skillsSlice')

    // Act
    await store.dispatch(
      deleteSelectedSkills([
        {
          skillName: toSkillName('metadata-title'),
          skillPath: toAbsolutePath(
            '/home/user/.agents/skills/folder-basename',
          ),
          filesystemIdentity: directoryIdentity,
        },
      ]),
    )

    // Assert
    expect(mockDeleteSkills).toHaveBeenCalledWith({
      items: [
        {
          skillName: 'metadata-title',
          skillPath: '/home/user/.agents/skills/folder-basename',
          filesystemIdentity: directoryIdentity,
        },
      ],
    })
  })

  test('resets the selection, anchor, busy flag, and progress counter once a bulk delete completes', async () => {
    // Arrange
    const store = await createTestStore()
    await seedItems(store, [sampleSkill])
    mockDeleteSkills.mockResolvedValue({
      items: [
        {
          skillName: toSkillName('task'),
          outcome: 'deleted',
          tombstoneId: tombstoneId('1-task-aaaaaaaa'),
          symlinksRemoved: toSymlinkCount(1),
          cascadeAgents: [],
        },
      ],
    } satisfies BulkDeleteResult)
    const { deleteSelectedSkills, toggleSelection, setBulkProgress } =
      await import('./skillsSlice')
    store.dispatch(toggleSelection(toSkillName('task')))
    store.dispatch(
      setBulkProgress({
        current: toBatchItemIndex(1),
        total: toBatchItemCount(1),
      }),
    )

    // Act
    await store.dispatch(
      deleteSelectedSkills([deleteTarget(toSkillName('task'))]),
    )

    // Assert
    const state = store.getState().skills
    expect(state.bulkDeleting).toBe(false)
    expect(state.inFlightDeleteNames).toEqual([])
    expect(state.selectedSkillNames).toEqual([])
    expect(state.selectionAnchor).toBeNull()
    expect(state.bulkProgress).toBeNull()
  })

  test('resets the selection and anchor when a delete instead clears an orphan symlink', async () => {
    // Arrange
    const store = await createTestStore()
    await seedItems(store, [sampleSkill])
    mockDeleteSkills.mockResolvedValue({
      items: [
        {
          skillName: toSkillName('task'),
          outcome: 'orphan-cleared',
          symlinksRemoved: toSymlinkCount(1),
          cascadeAgents: ['claude-code'],
        },
      ],
    } satisfies BulkDeleteResult)
    const { deleteSelectedSkills, toggleSelection, setBulkProgress } =
      await import('./skillsSlice')
    store.dispatch(toggleSelection(toSkillName('task')))
    store.dispatch(
      setBulkProgress({
        current: toBatchItemIndex(1),
        total: toBatchItemCount(1),
      }),
    )

    // Act
    await store.dispatch(
      deleteSelectedSkills([deleteTarget(toSkillName('task'))]),
    )

    // Assert
    const state = store.getState().skills
    expect(state.bulkDeleting).toBe(false)
    expect(state.inFlightDeleteNames).toEqual([])
    expect(state.selectedSkillNames).toEqual([])
    expect(state.selectionAnchor).toBeNull()
    expect(state.bulkProgress).toBeNull()
  })

  test('clears the in-flight delete state and surfaces the error when a bulk delete is rejected', async () => {
    // Arrange
    const store = await createTestStore()
    await seedItems(store, [sampleSkill])
    mockDeleteSkills.mockRejectedValue(new Error('EACCES'))
    const { deleteSelectedSkills } = await import('./skillsSlice')

    // Act
    await store.dispatch(
      deleteSelectedSkills([deleteTarget(toSkillName('task'))]),
    )

    // Assert
    const state = store.getState().skills
    expect(state.bulkDeleting).toBe(false)
    expect(state.inFlightDeleteNames).toEqual([])
    expect(state.error).toBe('EACCES')
  })
})

describe('skillsSlice clearSelectedOrphanSymlinks thunk', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  test('marks only the still-present orphan as clearing and drops a ghost name while cleanup is in flight', async () => {
    // Arrange
    const store = await createTestStore()
    await seedItems(store, [sampleSkill, secondSkill])
    let resolve!: (value: ClearOrphanSymlinksResult) => void
    mockClearOrphanSymlinks.mockReturnValue(
      new Promise<ClearOrphanSymlinksResult>((r) => {
        resolve = r
      }),
    )
    const { clearSelectedOrphanSymlinks } = await import('./skillsSlice')

    // Act — 'ghost' is not in state.items so reconciliation should drop it
    const promise = store.dispatch(
      clearSelectedOrphanSymlinks([
        {
          skillName: toSkillName('task'),
          agents: [
            {
              agentId: 'codex',
              linkPath: toAbsolutePath('/home/user/.codex/skills/task'),
              targetPath: toAbsolutePath('/home/user/.agents/skills/task'),
            },
          ],
        },
        {
          skillName: toSkillName('ghost'),
          agents: [
            {
              agentId: 'cursor',
              linkPath: toAbsolutePath('/home/user/.cursor/skills/ghost'),
              targetPath: toAbsolutePath('/home/user/.agents/skills/ghost'),
            },
          ],
        },
      ]),
    )

    // Assert
    expect(store.getState().skills.bulkDeleting).toBe(true)
    expect(store.getState().skills.inFlightDeleteNames).toEqual(['task'])

    resolve({
      items: [
        {
          skillName: toSkillName('task'),
          outcome: 'orphan-cleared',
          symlinksRemoved: toSymlinkCount(1),
          cascadeAgents: ['codex'],
        },
      ],
    })
    await promise
  })

  test('resets the orphan selection, anchor, busy flag, and progress counter once cleanup completes', async () => {
    // Arrange
    const store = await createTestStore()
    await seedItems(store, [sampleSkill])
    mockClearOrphanSymlinks.mockResolvedValue({
      items: [
        {
          skillName: toSkillName('task'),
          outcome: 'orphan-cleared',
          symlinksRemoved: toSymlinkCount(1),
          cascadeAgents: ['codex'],
        },
      ],
    } satisfies ClearOrphanSymlinksResult)
    const { clearSelectedOrphanSymlinks, setBulkProgress, toggleSelection } =
      await import('./skillsSlice')
    store.dispatch(toggleSelection(toSkillName('task')))
    store.dispatch(
      setBulkProgress({
        current: toBatchItemIndex(1),
        total: toBatchItemCount(1),
      }),
    )

    // Act
    await store.dispatch(
      clearSelectedOrphanSymlinks([
        {
          skillName: toSkillName('task'),
          agents: [
            {
              agentId: 'codex',
              linkPath: toAbsolutePath('/home/user/.codex/skills/task'),
              targetPath: toAbsolutePath('/home/user/.agents/skills/task'),
            },
          ],
        },
      ]),
    )

    // Assert
    const state = store.getState().skills
    expect(state.bulkDeleting).toBe(false)
    expect(state.inFlightDeleteNames).toEqual([])
    expect(state.selectedSkillNames).toEqual([])
    expect(state.selectionAnchor).toBeNull()
    expect(state.bulkProgress).toBeNull()
  })

  test('keeps a failed orphan row selected for retry while ending the busy state', async () => {
    // Arrange
    const store = await createTestStore()
    await seedItems(store, [sampleSkill])
    mockClearOrphanSymlinks.mockResolvedValue({
      items: [
        {
          skillName: toSkillName('task'),
          outcome: 'error',
          error: { message: 'Rescan before cleanup.' },
        },
      ],
    } satisfies ClearOrphanSymlinksResult)
    const { clearSelectedOrphanSymlinks, toggleSelection } =
      await import('./skillsSlice')
    store.dispatch(toggleSelection(toSkillName('task')))

    // Act
    await store.dispatch(
      clearSelectedOrphanSymlinks([
        {
          skillName: toSkillName('task'),
          agents: [
            {
              agentId: 'codex',
              linkPath: toAbsolutePath('/home/user/.codex/skills/task'),
              targetPath: toAbsolutePath('/home/user/.agents/skills/task'),
            },
          ],
        },
      ]),
    )

    // Assert
    const state = store.getState().skills
    expect(state.bulkDeleting).toBe(false)
    expect(state.inFlightDeleteNames).toEqual([])
    expect(state.selectedSkillNames).toEqual(['task'])
    expect(state.selectionAnchor).toBe('task')
  })

  test('clears the in-flight orphan state and surfaces the error when cleanup is rejected', async () => {
    // Arrange
    const store = await createTestStore()
    await seedItems(store, [sampleSkill])
    mockClearOrphanSymlinks.mockRejectedValue(new Error('Permission denied'))
    const { clearSelectedOrphanSymlinks } = await import('./skillsSlice')

    // Act
    await store.dispatch(
      clearSelectedOrphanSymlinks([
        {
          skillName: toSkillName('task'),
          agents: [
            {
              agentId: 'codex',
              linkPath: toAbsolutePath('/home/user/.codex/skills/task'),
              targetPath: toAbsolutePath('/home/user/.agents/skills/task'),
            },
          ],
        },
      ]),
    )

    // Assert
    const state = store.getState().skills
    expect(state.bulkDeleting).toBe(false)
    expect(state.inFlightDeleteNames).toEqual([])
    expect(state.error).toBe('Permission denied')
  })
})

describe('skillsSlice clearSelectedBrokenSymlinkSlots thunk', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  test('matches a broken slot to its live skill by display name, not on-disk basename, while cleanup is in flight', async () => {
    // Arrange
    const store = await createTestStore()
    await seedItems(store, [sampleSkill])
    let resolve!: (value: ClearBrokenSymlinkSlotsResult) => void
    mockClearBrokenSymlinkSlots.mockReturnValue(
      new Promise<ClearBrokenSymlinkSlotsResult>((r) => {
        resolve = r
      }),
    )
    const { clearSelectedBrokenSymlinkSlots } = await import('./skillsSlice')

    // Act
    const promise = store.dispatch(
      clearSelectedBrokenSymlinkSlots({
        items: [
          {
            agentId: 'codex',
            // linkName (on-disk basename) intentionally differs from
            // displaySkillName to prove reconciliation matches the live
            // skill.name ('task'), not the symlink basename.
            linkName: toSkillName('task-symlink'),
            displaySkillName: toSkillName('task'),
            linkPath: toAbsolutePath('/home/user/.codex/skills/task-symlink'),
            targetPath: toAbsolutePath('/home/user/.agents/skills/task'),
          },
          {
            agentId: 'cursor',
            linkName: toSkillName('ghost'),
            displaySkillName: toSkillName('ghost'),
            linkPath: toAbsolutePath('/home/user/.cursor/skills/ghost'),
            targetPath: toAbsolutePath('/home/user/.agents/skills/ghost'),
          },
        ],
      }),
    )

    // Assert
    expect(store.getState().skills.bulkUnlinking).toBe(true)
    expect(store.getState().skills.inFlightUnlinkNames).toEqual(['task'])

    resolve({
      items: [
        {
          agentId: 'codex',
          skillName: toSkillName('task'),
          linkPath: toAbsolutePath('/home/user/.codex/skills/task'),
          outcome: 'unlinked',
        },
      ],
    })
    await promise
  })

  test('ends the broken-slot busy state once the cleanup completes', async () => {
    // Arrange
    const store = await createTestStore()
    await seedItems(store, [sampleSkill])
    mockClearBrokenSymlinkSlots.mockResolvedValue({
      items: [
        {
          agentId: 'codex',
          skillName: toSkillName('task'),
          linkPath: toAbsolutePath('/home/user/.codex/skills/task'),
          outcome: 'unlinked',
        },
      ],
    } satisfies ClearBrokenSymlinkSlotsResult)
    const { clearSelectedBrokenSymlinkSlots } = await import('./skillsSlice')

    // Act
    await store.dispatch(
      clearSelectedBrokenSymlinkSlots({
        items: [
          {
            agentId: 'codex',
            linkName: toSkillName('task'),
            displaySkillName: toSkillName('task'),
            linkPath: toAbsolutePath('/home/user/.codex/skills/task'),
            targetPath: toAbsolutePath('/home/user/.agents/skills/task'),
          },
        ],
      }),
    )

    // Assert
    const state = store.getState().skills
    expect(state.bulkUnlinking).toBe(false)
    expect(state.inFlightUnlinkNames).toEqual([])
  })

  test('ends the broken-slot busy state and surfaces the error when cleanup is rejected', async () => {
    // Arrange
    const store = await createTestStore()
    await seedItems(store, [sampleSkill])
    mockClearBrokenSymlinkSlots.mockRejectedValue(
      new Error('Permission denied'),
    )
    const { clearSelectedBrokenSymlinkSlots } = await import('./skillsSlice')

    // Act
    await store.dispatch(
      clearSelectedBrokenSymlinkSlots({
        items: [
          {
            agentId: 'codex',
            linkName: toSkillName('task'),
            displaySkillName: toSkillName('task'),
            linkPath: toAbsolutePath('/home/user/.codex/skills/task'),
            targetPath: toAbsolutePath('/home/user/.agents/skills/task'),
          },
        ],
      }),
    )

    // Assert
    const state = store.getState().skills
    expect(state.bulkUnlinking).toBe(false)
    expect(state.inFlightUnlinkNames).toEqual([])
    expect(state.error).toBe('Permission denied')
  })
})

describe('skillsSlice unlinkSelectedFromAgent thunk', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  test('marks only the still-present skills as unlinking and drops a ghost name while a bulk unlink is in flight', async () => {
    // Arrange
    const store = await createTestStore()
    await seedItems(store, [sampleSkill, secondSkill, thirdSkill])
    let resolve!: (value: BulkUnlinkResult) => void
    mockUnlinkManyFromAgent.mockReturnValue(
      new Promise<BulkUnlinkResult>((r) => {
        resolve = r
      }),
    )
    const { unlinkSelectedFromAgent } = await import('./skillsSlice')

    // Act — 'ghost' is not in state.items so reconciliation should drop it
    const promise = store.dispatch(
      unlinkSelectedFromAgent({
        agentId: 'cursor',
        selectedNames: [
          unlinkTarget(toSkillName('task')),
          unlinkTarget(toSkillName('browser')),
          unlinkTarget(toSkillName('ghost')),
        ],
      }),
    )

    // Assert
    expect(store.getState().skills.bulkUnlinking).toBe(true)
    expect(store.getState().skills.inFlightUnlinkNames).toEqual([
      'task',
      'browser',
    ])

    resolve({
      items: [
        { skillName: toSkillName('task'), outcome: 'unlinked' },
        { skillName: toSkillName('browser'), outcome: 'unlinked' },
      ],
    })
    await promise
  })

  test('sends the reviewed agent slot path through the unlinkManyFromAgent IPC call', async () => {
    // Arrange
    const store = await createTestStore()
    mockUnlinkManyFromAgent.mockResolvedValue({
      items: [
        { skillName: toSkillName('metadata-title'), outcome: 'unlinked' },
      ],
    } satisfies BulkUnlinkResult)
    const { unlinkSelectedFromAgent } = await import('./skillsSlice')

    // Act
    await store.dispatch(
      unlinkSelectedFromAgent({
        agentId: 'cursor',
        selectedNames: [
          {
            skillName: toSkillName('metadata-title'),
            linkPath: toAbsolutePath(
              '/home/user/.cursor/skills/folder-basename',
            ),
            targetPath: toAbsolutePath(
              '/home/user/.agents/skills/folder-basename',
            ),
          },
        ],
      }),
    )

    // Assert
    expect(mockUnlinkManyFromAgent).toHaveBeenCalledWith({
      agentId: 'cursor',
      items: [
        {
          skillName: 'metadata-title',
          linkPath: '/home/user/.cursor/skills/folder-basename',
          targetPath: '/home/user/.agents/skills/folder-basename',
        },
      ],
    })
  })

  test('resets the selection, anchor, and busy flag once a bulk unlink completes', async () => {
    // Arrange
    const store = await createTestStore()
    await seedItems(store, [sampleSkill])
    mockUnlinkManyFromAgent.mockResolvedValue({
      items: [{ skillName: toSkillName('task'), outcome: 'unlinked' }],
    } satisfies BulkUnlinkResult)
    const { unlinkSelectedFromAgent, toggleSelection } =
      await import('./skillsSlice')
    store.dispatch(toggleSelection(toSkillName('task')))

    // Act
    await store.dispatch(
      unlinkSelectedFromAgent({
        agentId: 'cursor',
        selectedNames: [unlinkTarget(toSkillName('task'))],
      }),
    )

    // Assert
    const state = store.getState().skills
    expect(state.bulkUnlinking).toBe(false)
    expect(state.inFlightUnlinkNames).toEqual([])
    expect(state.selectedSkillNames).toEqual([])
    expect(state.selectionAnchor).toBeNull()
  })

  test('clears the in-flight unlink state and surfaces the error when a bulk unlink is rejected', async () => {
    // Arrange
    const store = await createTestStore()
    await seedItems(store, [sampleSkill])
    mockUnlinkManyFromAgent.mockRejectedValue(new Error('Permission denied'))
    const { unlinkSelectedFromAgent } = await import('./skillsSlice')

    // Act
    await store.dispatch(
      unlinkSelectedFromAgent({
        agentId: 'cursor',
        selectedNames: [unlinkTarget(toSkillName('task'))],
      }),
    )

    // Assert
    const state = store.getState().skills
    expect(state.bulkUnlinking).toBe(false)
    expect(state.inFlightUnlinkNames).toEqual([])
    expect(state.error).toBe('Permission denied')
  })
})

describe('skillsSlice undoLastBulkDelete thunk', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  test('restores each tombstone one at a time in the order they were deleted', async () => {
    // Arrange
    const calls: TombstoneId[] = []
    mockRestoreDeletedSkill.mockImplementation(
      async ({ tombstoneId: id }: { tombstoneId: TombstoneId }) => {
        calls.push(id)
        return {
          outcome: 'restored',
          symlinksRestored: toSymlinkCount(1),
          symlinksSkipped: toSymlinkCount(0),
        } satisfies RestoreDeletedSkillResult
      },
    )
    const store = await createTestStore()
    const { undoLastBulkDelete } = await import('./skillsSlice')
    const ids = [
      tombstoneId('1-task-aaaaaaaa'),
      tombstoneId('1-theme-bbbbbbbb'),
    ]

    // Act
    await store.dispatch(undoLastBulkDelete(ids))

    // Assert
    expect(calls).toEqual(ids)
    expect(mockRestoreDeletedSkill).toHaveBeenCalledTimes(2)
  })

  test('reports each undo result in the same order as the requested tombstones', async () => {
    // Arrange
    mockRestoreDeletedSkill
      .mockResolvedValueOnce({
        outcome: 'restored',
        symlinksRestored: toSymlinkCount(1),
        symlinksSkipped: toSymlinkCount(0),
      } satisfies RestoreDeletedSkillResult)
      .mockResolvedValueOnce({
        outcome: 'error',
        error: { message: 'Trash entry missing' },
      } satisfies RestoreDeletedSkillResult)
    const store = await createTestStore()
    const { undoLastBulkDelete } = await import('./skillsSlice')
    const ids = [
      tombstoneId('1-task-aaaaaaaa'),
      tombstoneId('1-theme-bbbbbbbb'),
    ]

    // Act
    const action = await store.dispatch(undoLastBulkDelete(ids))

    // Assert
    if (!undoLastBulkDelete.fulfilled.match(action)) {
      throw new Error('Expected undoLastBulkDelete to fulfill, got rejected')
    }
    expect(action.payload).toHaveLength(2)
    expect(action.payload[0].result.outcome).toBe('restored')
    expect(action.payload[1].result.outcome).toBe('error')
  })

  // The thunk catches IPC rejections per-item and surfaces them as
  // `{ outcome: 'error' }` entries so a single failure does not discard the
  // restored-items in the same batch (see Batch 6 / CodeRabbit thread #18).
  // As a result `state.skills.error` is NOT set on IPC rejection — callers
  // must inspect the per-item payload to build a "N of M restored" toast.
  test('reports a failed restore as a per-item error without tripping the slice-level error banner', async () => {
    // Arrange
    mockRestoreDeletedSkill.mockRejectedValue(new Error('Disk full'))
    const store = await createTestStore()
    const { undoLastBulkDelete } = await import('./skillsSlice')

    // Act
    const action = await store.dispatch(
      undoLastBulkDelete([tombstoneId('1-task-aaaaaaaa')]),
    )

    // Assert
    if (!undoLastBulkDelete.fulfilled.match(action)) {
      throw new Error('Expected undoLastBulkDelete to fulfill, got rejected')
    }
    expect(action.payload).toHaveLength(1)
    expect(action.payload[0].result.outcome).toBe('error')
    if (action.payload[0].result.outcome === 'error') {
      expect(action.payload[0].result.error.message).toBe('Disk full')
    }
    expect(store.getState().skills.error).toBeNull()
  })

  test('surfaces the error banner when the whole undo restore batch is rejected', async () => {
    // Arrange — the per-item path swallows IPC errors, so a banner only appears
    // when the thunk itself rejects (e.g. the request creator throws upstream).
    const store = await createTestStore()
    const { undoLastBulkDelete } = await import('./skillsSlice')

    // Act
    store.dispatch(
      undoLastBulkDelete.rejected(new Error('Undo failed'), 'req-1', []),
    )

    // Assert
    expect(store.getState().skills.error).toBe('Undo failed')
  })
})

describe('skillsSlice named selectors', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  test('reads the loaded skills list, loading flag, and error banner the UI renders from', async () => {
    // Arrange — drive a full fetch lifecycle so all three read sites have data
    const store = await createTestStore()
    mockGetAll.mockResolvedValueOnce([sampleSkill])
    const {
      fetchSkills,
      selectSkillsItems,
      selectSkillsLoading,
      selectSkillsError,
    } = await import('./skillsSlice')
    await store.dispatch(fetchSkills())

    // Act
    const items = selectSkillsItems(store.getState() as RootState)
    const loading = selectSkillsLoading(store.getState() as RootState)
    const error = selectSkillsError(store.getState() as RootState)

    // Assert
    expect(items).toEqual([sampleSkill])
    expect(loading).toBe(false)
    expect(error).toBeNull()
  })

  test('reads the bulk-select state (ticked rows, copy-agent ticks, and range anchor) for the list header', async () => {
    // Arrange
    const store = await createTestStore()
    const {
      toggleSelection,
      toggleCopyAgentSelection,
      selectSelectedSkillNames,
      selectSelectedCopyAgentIds,
      selectSelectionAnchor,
    } = await import('./skillsSlice')
    store.dispatch(toggleSelection(toSkillName('task')))
    store.dispatch(toggleCopyAgentSelection('codex'))

    // Act
    const selectedSkillNames = selectSelectedSkillNames(
      store.getState() as RootState,
    )
    const selectedCopyAgentIds = selectSelectedCopyAgentIds(
      store.getState() as RootState,
    )
    const selectionAnchor = selectSelectionAnchor(store.getState() as RootState)

    // Assert
    expect(selectedSkillNames).toEqual(['task'])
    expect(selectedCopyAgentIds).toEqual(['codex'])
    expect(selectionAnchor).toBe('task')
  })

  test('reads the in-flight delete fade list and every busy flag the list header disables on', async () => {
    // Arrange — push the slice into delete/unlink/copy pending states at once
    const store = await createTestStore()
    await seedItems(store, [sampleSkill])
    const {
      deleteSelectedSkills,
      unlinkSelectedFromAgent,
      bulkCopyToAgents,
      selectInFlightDeleteNames,
      selectBulkCopying,
      selectIsBulkOpBusy,
    } = await import('./skillsSlice')
    store.dispatch(
      deleteSelectedSkills.pending('del-1', [
        deleteTarget(toSkillName('task')),
      ]),
    )
    store.dispatch(
      unlinkSelectedFromAgent.pending('unlink-1', {
        agentId: 'cursor',
        selectedNames: [unlinkTarget(toSkillName('task'))],
      }),
    )
    store.dispatch(
      bulkCopyToAgents.pending('copy-1', { items: [], agentIds: [] }),
    )

    // Act
    const inFlightDeleteNames = selectInFlightDeleteNames(
      store.getState() as RootState,
    )
    const { bulkDeleting, bulkUnlinking } = (store.getState() as RootState)
      .skills
    const bulkCopying = selectBulkCopying(store.getState() as RootState)
    const isBulkOpBusy = selectIsBulkOpBusy(store.getState() as RootState)

    // Assert
    expect(inFlightDeleteNames).toEqual(['task'])
    expect(bulkDeleting).toBe(true)
    expect(bulkUnlinking).toBe(true)
    expect(bulkCopying).toBe(true)
    expect(isBulkOpBusy).toBe(true)
  })

  test('reports the list busy while any bulk delete, unlink, or copy is running', async () => {
    // Arrange — one pending op per kind, each settled before the next starts
    const store = await createTestStore()
    await seedItems(store, [sampleSkill])
    const {
      deleteSelectedSkills,
      unlinkSelectedFromAgent,
      bulkCopyToAgents,
      selectIsBulkOpBusy,
    } = await import('./skillsSlice')
    const readIsBusy = (): boolean =>
      selectIsBulkOpBusy(store.getState() as RootState)

    // Act + Assert — idle before any bulk op starts
    expect(readIsBusy()).toBe(false)

    // Act + Assert — a bulk delete marks the list busy until it settles
    store.dispatch(
      deleteSelectedSkills.pending('del-1', [
        deleteTarget(toSkillName('task')),
      ]),
    )
    expect(readIsBusy()).toBe(true)
    store.dispatch(
      deleteSelectedSkills.fulfilled({ items: [] }, 'del-1', [
        deleteTarget(toSkillName('task')),
      ]),
    )
    expect(readIsBusy()).toBe(false)

    // Act + Assert — a bulk unlink does the same
    const unlinkArg: Parameters<typeof unlinkSelectedFromAgent>[0] = {
      agentId: 'cursor',
      selectedNames: [unlinkTarget(toSkillName('task'))],
    }
    store.dispatch(unlinkSelectedFromAgent.pending('unlink-1', unlinkArg))
    expect(readIsBusy()).toBe(true)
    store.dispatch(
      unlinkSelectedFromAgent.fulfilled({ items: [] }, 'unlink-1', unlinkArg),
    )
    expect(readIsBusy()).toBe(false)

    // Act + Assert — and so does a bulk copy
    store.dispatch(
      bulkCopyToAgents.pending('copy-1', { items: [], agentIds: [] }),
    )
    expect(readIsBusy()).toBe(true)
  })

  test('reads the bulk Copy-to-agents modal open flag and the progress counter', async () => {
    // Arrange
    const store = await createTestStore()
    const {
      setBulkCopyModalOpen,
      setBulkProgress,
      selectBulkCopyModalOpen,
      selectBulkProgress,
    } = await import('./skillsSlice')
    store.dispatch(setBulkCopyModalOpen(true))
    store.dispatch(
      setBulkProgress({
        current: toBatchItemIndex(2),
        total: toBatchItemCount(5),
      }),
    )

    // Act
    const bulkCopyModalOpen = selectBulkCopyModalOpen(
      store.getState() as RootState,
    )
    const bulkProgress = selectBulkProgress(store.getState() as RootState)

    // Assert
    expect(bulkCopyModalOpen).toBe(true)
    expect(bulkProgress).toEqual({ current: 2, total: 5 })
  })
})

describe('the inspected skill after a refresh, when agent links share one folder', () => {
  const firstLink: Skill = {
    ...sampleSkill,
    name: toSkillName('first-link'),
    isSource: false,
  }
  const secondLink: Skill = { ...firstLink, name: toSkillName('second-link') }

  test('stays on the link the user opened', async () => {
    // Arrange
    const store = await createTestStore()
    const { fetchSkills, selectSkill } = await import('./skillsSlice')
    store.dispatch(selectSkill(secondLink))

    // Act
    store.dispatch(
      fetchSkills.fulfilled([firstLink, secondLink], 'refresh-links'),
    )

    // Assert
    expect(store.getState().skills.selectedSkill?.name).toBe('second-link')
  })

  test('follows the folder when the title in SKILL.md changed', async () => {
    // Arrange
    const store = await createTestStore()
    const { fetchSkills, selectSkill } = await import('./skillsSlice')
    store.dispatch(selectSkill(firstLink))

    // Act
    store.dispatch(
      fetchSkills.fulfilled(
        [{ ...firstLink, name: toSkillName('new-title') }],
        'refresh-renamed',
      ),
    )

    // Assert
    expect(store.getState().skills.selectedSkill?.name).toBe('new-title')
  })
})

describe('the inspected skill when the Inspector is hidden or shown', () => {
  test('hiding ends the inspection, so no details modal opens by itself', async () => {
    // Arrange
    const store = await createTestStore()
    const { inspectSkillFile } = await import('./skillsSlice')
    const { setInspectorOpen } = await import('./rendererPreferencesSlice')
    store.dispatch(
      inspectSkillFile({
        skill: sampleSkill,
        path: toAbsolutePath('/skills/task/SKILL.md'),
      }),
    )

    // Act
    store.dispatch(setInspectorOpen(false))

    // Assert
    expect(store.getState().skills.selectedSkill).toBeNull()
    expect(store.getState().skills.inspectedFile).toBeNull()
    expect(store.getState().skills.inspectorTabOverride).toBeNull()
  })

  test('showing keeps the skill, so it moves from the modal into the Inspector', async () => {
    // Arrange
    const store = await createTestStore()
    const { selectSkill } = await import('./skillsSlice')
    const { setInspectorOpen } = await import('./rendererPreferencesSlice')
    store.dispatch(selectSkill(sampleSkill))

    // Act
    store.dispatch(setInspectorOpen(true))

    // Assert
    expect(store.getState().skills.selectedSkill?.name).toBe(sampleSkill.name)
  })
})
