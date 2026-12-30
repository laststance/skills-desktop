import type { PayloadAction } from '@reduxjs/toolkit'
import { createAsyncThunk, createSlice, isPending } from '@reduxjs/toolkit'
import { match, P } from 'ts-pattern'

import { setInspectorOpen } from '@/renderer/src/redux/slices/rendererPreferencesSlice'
import type { RootState } from '@/renderer/src/redux/store'
import { AGENT_DEFINITIONS } from '@/shared/constants'
import type {
  AbsolutePath,
  AgentId,
  BulkCopyToAgentsResult,
  CreateSymlinksResult,
  BulkDeleteResult,
  BulkUnlinkResult,
  ClearBrokenSymlinkSlotsOptions,
  ClearBrokenSymlinkSlotsResult,
  ClearOrphanSymlinksResult,
  DeleteProgressPayload,
  FilesystemEntryIdentity,
  Skill,
  SkillName,
  SymlinkInfo,
  TombstoneId,
} from '@/shared/types'
import { toAgentCount } from '@/shared/types'

/**
 * Redux state for the Installed Skills feature area.
 * Pairs 'currently selected' entities with per-operation in-flight flags
 * so the UI can disable inputs and show spinners deterministically.
 *
 * Bulk selection fields model the user's checkbox selection, the anchor for
 * Shift+click range extension, and per-name in-flight sets that the list
 * consults to render rows at 50% opacity during an IPC round-trip. The
 * coarse `bulkDeleting` / `bulkUnlinking` / `bulkCopying` booleans, read
 * together through {@link selectIsBulkOpBusy}, gate the list header's buttons
 * and every selection input; `bulkProgress` is populated by the
 * `skills:deleteProgress` event when the batch is large enough to warrant a
 * live counter.
 */
interface SkillsState {
  /** All skills discovered under ~/.agents/skills/. */
  items: Skill[]
  /** Invalidates shared file discovery as soon as a scan starts. */
  filesGeneration: number
  /** Transient file navigation; never written to default tab preferences. */
  inspectedFile: {
    root: AbsolutePath
    path: AbsolutePath
    sequence: number
  } | null
  inspectorTabOverride: 'files' | 'info' | null
  /** Skill highlighted in the list (null = no selection). */
  selectedSkill: Skill | null
  /** true while the initial `fetchSkills` is in flight. */
  loading: boolean
  /** Human-readable error from the last failed thunk. */
  error: string | null
  /** Skill + symlink queued for unlink confirmation (modal target). */
  skillToUnlink: { skill: Skill; symlink: SymlinkInfo } | null
  /** true while an unlink IPC round-trip is in flight. */
  unlinking: boolean
  /** Skill targeted by the AddSymlinkModal. */
  skillToAddSymlinks: Skill | null
  /** Agent IDs checked in the AddSymlinkModal. */
  selectedAddAgentIds: AgentId[]
  /** true while createSymlinks is in flight. */
  addingSymlinks: boolean
  /** Skill targeted by the CopyToAgentsModal. */
  skillToCopy: Skill | null
  /** Agent IDs checked in the CopyToAgentsModal. */
  selectedCopyAgentIds: AgentId[]
  /** true while copyToAgents is in flight. */
  copying: boolean

  /** Names of skills currently ticked in the list. Source of truth for the list header's selected state. */
  selectedSkillNames: SkillName[]
  /** Last single-click origin used for Shift+click range selection. */
  selectionAnchor: SkillName | null
  /** Names currently in-flight for bulk delete (row fades while present). */
  inFlightDeleteNames: SkillName[]
  /** Names currently in-flight for bulk unlink (row fades while present). */
  inFlightUnlinkNames: SkillName[]
  /** true while a batch delete thunk is between .pending and settled. */
  bulkDeleting: boolean
  /** true while a batch unlink thunk is between .pending and settled. */
  bulkUnlinking: boolean
  /** true while a batch copy-to-agents thunk is between .pending and settled. */
  bulkCopying: boolean
  /** true while the BulkCopyToAgentsModal (global-view multi-skill copy) is open. */
  bulkCopyModalOpen: boolean
  /** Progress counter emitted by main for batches with total >= 10. */
  bulkProgress: DeleteProgressPayload | null
}

const initialState: SkillsState = {
  items: [],
  filesGeneration: 0,
  inspectedFile: null,
  inspectorTabOverride: null,
  selectedSkill: null,
  loading: false,
  error: null,
  skillToUnlink: null,
  unlinking: false,
  skillToAddSymlinks: null,
  selectedAddAgentIds: [],
  addingSymlinks: false,
  skillToCopy: null,
  selectedCopyAgentIds: [],
  copying: false,
  selectedSkillNames: [],
  selectionAnchor: null,
  inFlightDeleteNames: [],
  inFlightUnlinkNames: [],
  bulkDeleting: false,
  bulkUnlinking: false,
  bulkCopying: false,
  bulkCopyModalOpen: false,
  bulkProgress: null,
}

/**
 * Intersect a dispatched-names list with the live `state.items` set so a late
 * `fetchSkills.fulfilled` landing between click and thunk dispatch cannot turn
 * a valid request into a 500 on a ghost skill. Used by the bulk-delete and
 * bulk-unlink `.pending` reducers, which both need the same reconciliation,
 * and by `fetchSkills.fulfilled` to drop ticks on skills a refresh no longer finds.
 *
 * @param items - Current `state.items` (source of "currently installed")
 * @param names - Names the user selected at click-time
 * @returns `names` filtered to those still present in `items`
 * @example
 * reconcileByLiveNames(state.items, action.meta.arg) // deleteSelectedSkills.pending
 */
function reconcileByLiveNames(
  items: readonly Skill[],
  names: readonly SkillName[],
): SkillName[] {
  const liveNames = new Set(items.map((skill) => skill.name))
  return names.filter((name) => liveNames.has(name))
}

/**
 * Settle the fulfilled state of a bulk-removal thunk: clear the delete
 * in-flight fade and busy flag, untick the rows that actually left the list,
 * and release the Shift+click anchor when the selection emptied or the
 * anchor itself was removed.
 *
 * Called by `deleteSelectedSkills.fulfilled` and
 * `clearSelectedOrphanSymlinks.fulfilled`, which differ only in which
 * outcomes count as "removed". Keeping failed rows selected lets the user
 * retry without re-ticking them.
 *
 * @param state - Draft skills state from the reducer.
 * @param items - Per-item outcomes reported by the fulfilled payload.
 * @param wasRemoved - Predicate marking an outcome as "removed from the list".
 *
 * @example
 * ```ts
 * settleBulkRemoval(state, action.payload.items, (o) => o === 'orphan-cleared')
 * ```
 */
function settleBulkRemoval(
  state: SkillsState,
  items: readonly { skillName: SkillName; outcome: string }[],
  wasRemoved: (outcome: string) => boolean,
): void {
  state.inFlightDeleteNames = []
  state.bulkDeleting = false
  state.bulkProgress = null
  // Narrow the selection to the items that actually disappeared from the list.
  const removedNames = new Set(
    items
      .filter((item) => wasRemoved(item.outcome))
      .map((item) => item.skillName),
  )
  state.selectedSkillNames = state.selectedSkillNames.filter(
    (name) => !removedNames.has(name),
  )
  // Reconcile anchor: drop if selection emptied or if the anchor itself was
  // removed. Otherwise leave it so Shift+click continues from the same origin.
  const anchorWasRemoved =
    state.selectionAnchor !== null && removedNames.has(state.selectionAnchor)
  if (state.selectedSkillNames.length === 0 || anchorWasRemoved) {
    state.selectionAnchor = null
  }
}

/**
 * Reviewed bulk-delete row identity: the display name plus the exact source
 * path and filesystem identity main revalidates before deleting the source.
 */
export type DeleteSelectedSkillTarget = {
  skillName: SkillName
  skillPath: AbsolutePath
  filesystemIdentity: FilesystemEntryIdentity
}

/**
 * Reviewed bulk-unlink row identity: the display name plus the exact agent link
 * path and its symlink target captured when the confirm dialog opened.
 */
export type UnlinkSelectedSkillTarget = {
  skillName: SkillName
  linkPath: AbsolutePath
  targetPath: AbsolutePath
}

/**
 * Reviewed broken-slot target carrying the on-disk `linkName` (basename, used by
 * main for path identity) alongside the `displaySkillName` (the source skill's
 * display name) so the pending reducer can reconcile selection by the live
 * `skill.name`, which can differ from the symlink basename.
 */
type ClearBrokenSymlinkSlotTarget =
  ClearBrokenSymlinkSlotsOptions['items'][number] & {
    displaySkillName: SkillName
  }

/**
 * Read the display name from a bulk-delete target that carries reviewed path identity.
 * @param target - Reviewed delete target object.
 * @returns Display skill name used for selection reconciliation.
 * @example getDeleteTargetName({ skillName: 'metadata-title', skillPath: '/x/folder' })
 */
function getDeleteTargetName(target: DeleteSelectedSkillTarget): SkillName {
  return target.skillName
}

/**
 * Convert renderer delete targets into the IPC item shape that preserves reviewed paths.
 * @param target - Reviewed delete target object.
 * @returns IPC delete item with mandatory skillPath.
 * @example toDeleteSkillItem({ skillName: 'metadata-title', skillPath: '/x/folder' })
 */
function toDeleteSkillItem(target: DeleteSelectedSkillTarget): {
  skillName: SkillName
  skillPath: AbsolutePath
  filesystemIdentity: FilesystemEntryIdentity
} {
  return target
}

/**
 * Read the display name from a bulk-unlink target that carries reviewed path identity.
 * @param target - Reviewed unlink target object.
 * @returns Display skill name used for selection reconciliation.
 * @example getUnlinkTargetName({ skillName: 'metadata-title', linkPath: '/x/slot', targetPath: '/x/source' })
 */
function getUnlinkTargetName(target: UnlinkSelectedSkillTarget): SkillName {
  return target.skillName
}

/**
 * Convert renderer unlink targets into the IPC item shape that preserves reviewed link paths.
 * @param target - Reviewed unlink target object.
 * @returns IPC unlink item with mandatory linkPath.
 * @example toUnlinkSkillItem({ skillName: 'metadata-title', linkPath: '/x/slot', targetPath: '/x/source' })
 */
function toUnlinkSkillItem(target: UnlinkSelectedSkillTarget): {
  skillName: SkillName
  linkPath: AbsolutePath
  targetPath: AbsolutePath
} {
  return target
}

/**
 * Fetch all skills from the main process
 * @returns Promise<Skill[]> - Array of skill objects from ~/.agents/skills/
 */
export const fetchSkills = createAsyncThunk('skills/fetchAll', async () => {
  return window.electron.skills.getAll()
})

/**
 * Unlink a skill from a specific agent
 * @param params - skill and symlink info
 * @returns Promise with success status
 */
export const unlinkSkillFromAgent = createAsyncThunk(
  'skills/unlinkFromAgent',
  async (params: { skill: Skill; symlink: SymlinkInfo }) => {
    const { skill, symlink } = params
    const result = await window.electron.skills.unlinkFromAgent(
      symlink.isLocal
        ? (() => {
            if (!symlink.filesystemIdentity) {
              throw new Error(
                'Rescan before delete. The reviewed local folder identity is missing.',
              )
            }
            return {
              skillName: skill.name,
              agentId: symlink.agentId,
              linkPath: symlink.linkPath,
              confirmedLocalDirectoryDelete: true,
              reviewedDirectoryIdentity: symlink.filesystemIdentity,
            }
          })()
        : (() => {
            if (!symlink.targetPath) {
              throw new Error(
                'Rescan before unlink. The reviewed symlink target is missing.',
              )
            }
            return {
              skillName: skill.name,
              agentId: symlink.agentId,
              linkPath: symlink.linkPath,
              targetPath: symlink.targetPath,
            }
          })(),
    )
    // result.success is boolean.
    return match(result.success)
      .with(false, () => {
        /* v8 ignore next -- the unlink IPC contract supplies a non-empty error string when success=false; the 'Failed to unlink skill' fallback only fires for a malformed result missing error */
        throw new Error(result.error || 'Failed to unlink skill')
      })
      .with(true, () => ({
        skillName: skill.name,
        agentName: symlink.agentName,
      }))
      .exhaustive()
  },
)

/**
 * Reasons of a link or copy that no agent got, for the message the user reads.
 * The main process refuses to write over what is already in the agent's folder,
 * and only this text says so. Used by {@link createSymlinks} and {@link copyToAgents}.
 * @example describeAgentFailures([{ agentId: 'codex', error: 'Already exists' }]) // => 'Codex: Already exists'
 */
function describeAgentFailures(
  failures: CreateSymlinksResult['failures'],
): string {
  return failures
    .map(({ agentId, error }) => {
      const name =
        AGENT_DEFINITIONS.find((agent) => agent.id === agentId)?.name ?? agentId
      return `${name}: ${error}`
    })
    .join(', ')
}

/**
 * Create symlinks for a skill to multiple agents
 * @param params - skill and target agent IDs
 * @returns Created count and failures
 */
export const createSymlinks = createAsyncThunk(
  'skills/createSymlinks',
  async (params: { skill: Skill; agentIds: AgentId[] }) => {
    const { skill, agentIds } = params
    const result = await window.electron.skills.createSymlinks({
      skillName: skill.name,
      skillPath: skill.path,
      agentIds,
    })
    if (!result.success && result.created === 0) {
      throw new Error(
        describeAgentFailures(result.failures) ||
          'Failed to create any symlinks',
      )
    }
    return {
      skillName: skill.name,
      created: result.created,
      failures: result.failures,
    }
  },
)

/**
 * Copy a skill source into other agents.
 * @param params - skill, sourcePath, and target agent IDs
 * @returns Copied count and failures
 */
export const copyToAgents = createAsyncThunk(
  'skills/copyToAgents',
  async (params: {
    skill: Skill
    sourcePath: AbsolutePath
    agentIds: AgentId[]
  }) => {
    const { skill, sourcePath, agentIds } = params
    const result = await window.electron.skills.copyToAgents({
      skillName: skill.name,
      sourcePath,
      targetAgentIds: agentIds,
    })
    if (!result.success && result.copied === 0) {
      throw new Error(
        describeAgentFailures(result.failures) || 'Failed to copy to any agent',
      )
    }
    return {
      skillName: skill.name,
      copied: result.copied,
      failures: result.failures,
    }
  },
)

/**
 * Copy every selected skill to the chosen target agents in one batch.
 *
 * Renderer-side fan-out: loops the RAW `copyToAgents` IPC once per selected
 * skill — NOT the single `copyToAgents` thunk, which throws when a skill copies
 * to zero agents and would abort the whole batch. Each skill's per-agent result
 * is collected even when some targets fail ("Already exists", broken source),
 * so one bad skill never blocks the rest. Non-destructive: the source skills are
 * never modified or removed, so the list selection survives the operation.
 * @param params.items - selected skills as `{ skillName, sourcePath }`; sourcePath = `skill.path` in global view
 * @param params.agentIds - target agents every selected skill is copied into
 * @returns BulkCopyToAgentsResult — one PerSkillCopyOutcome per item, in dispatch order
 * @example
 * await dispatch(bulkCopyToAgents({ items: [{ skillName: 'a', sourcePath: '/Users/me/.agents/skills/a' }], agentIds: ['codex'] }))
 */
export const bulkCopyToAgents = createAsyncThunk<
  BulkCopyToAgentsResult,
  {
    items: Array<{ skillName: SkillName; sourcePath: AbsolutePath }>
    agentIds: AgentId[]
  },
  // The condition only reads `state.skills.bulkCopying`, so depend on exactly
  // that slice (indexed from RootState) rather than the whole store. This keeps
  // the thunk dispatchable from both the app store and the skills-only test
  // store, and documents the thunk's true state surface.
  { state: Pick<RootState, 'skills'> }
>(
  'skills/bulkCopyToAgents',
  async ({ items, agentIds }) => {
    const perSkill: BulkCopyToAgentsResult['perSkill'] = []
    // Serial fan-out: one IPC round-trip per skill. Each iteration is isolated so
    // a rejected copy (e.g. source path failed validation) fails only that skill.
    for (const item of items) {
      try {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- sequential per-skill IPC (copyToAgents) so each result updates Redux progress in order; concurrent IPC would interleave progress and main-process fs writes.
        const result = await window.electron.skills.copyToAgents({
          skillName: item.skillName,
          sourcePath: item.sourcePath,
          targetAgentIds: agentIds,
        })
        perSkill.push({
          skillName: item.skillName,
          copied: result.copied,
          failures: result.failures,
        })
      } catch (error) {
        // IPC rejected outright → record every target as failed for this skill
        // and keep going; the aggregate surfaces it as a partial failure.
        perSkill.push({
          skillName: item.skillName,
          copied: toAgentCount(0),
          failures: agentIds.map((agentId) => ({
            agentId,
            /* v8 ignore next -- copyToAgents IPC rejects with Error objects in normal flow; the 'Copy failed' arm only runs for a non-Error throw */
            error: error instanceof Error ? error.message : 'Copy failed',
          })),
        })
      }
    }
    return { perSkill }
  },
  {
    // Dispatch-level single-flight guard: the modal's disabled button and early
    // return both read a render-stale `bulkCopying`, so a same-frame double click
    // (or any programmatic re-dispatch) could slip a second batch through before
    // React re-renders. `bulkCopying` flips true synchronously in this thunk's
    // `pending` reducer, so cancelling when it is already set makes the re-entrant
    // dispatch a no-op — the only race-free point to enforce single-flight.
    condition: (_arg, { getState }) => {
      // getState().skills.bulkCopying is boolean.
      return match(getState().skills.bulkCopying)
        .with(true, () => false)
        .with(false, () => undefined)
        .exhaustive()
    },
  },
)

/**
 * Delete every selected skill in a single batch. Serial execution happens in
 * main; the renderer receives a `BulkDeleteResult` with a per-item outcome.
 *
 * The thunk does NOT narrow `selectedSkillNames` by itself — the caller is
 * expected to pass in exactly the names that should be deleted. The
 * `.pending` reducer intersects the passed list with `state.items` to
 * reconcile against any fresh `fetchSkills` that landed between the user
 * click and thunk dispatch.
 * @param selectedTargets - Reviewed row identities to delete.
 * @returns BulkDeleteResult with per-item outcome
 * @example
 * await dispatch(deleteSelectedSkills([{ skillName: 'task', skillPath: '/Users/me/.agents/skills/task' }]))
 */
export const deleteSelectedSkills = createAsyncThunk<
  BulkDeleteResult,
  DeleteSelectedSkillTarget[],
  { state: Pick<RootState, 'skills'> }
>(
  'skills/deleteSelected',
  async (selectedTargets) => {
    const result = await window.electron.skills.deleteSkills({
      items: selectedTargets.map(toDeleteSkillItem),
    })
    return result
  },
  {
    // Single-flight per removal family, mirroring {@link bulkCopyToAgents}:
    // overlapping delete-family dispatches would clobber inFlightDeleteNames
    // and drop bulkDeleting on the first settle, unfading a still-running op.
    condition: (_arg, { getState }) => {
      if (getState().skills.bulkDeleting) return false
    },
  },
)

/**
 * Clear reviewed orphan symlink records without invoking source deletion.
 * @param orphanRecords - Orphan skill name plus exact agent link and target paths reviewed in the cleanup dialog.
 * @returns Per-orphan cleanup result with no tombstones.
 * @example
 * await dispatch(clearSelectedOrphanSymlinks([{ skillName: 'abandoned', agents: [{ agentId: 'codex', linkPath: '/Users/me/.codex/skills/abandoned', targetPath: '/Users/me/.agents/skills/abandoned' }] }]))
 */
export const clearSelectedOrphanSymlinks = createAsyncThunk<
  ClearOrphanSymlinksResult,
  Array<{
    skillName: SkillName
    agents: Array<{
      agentId: AgentId
      linkPath: AbsolutePath
      targetPath: AbsolutePath
    }>
  }>,
  { state: Pick<RootState, 'skills'> }
>(
  'skills/clearSelectedOrphanSymlinks',
  async (orphanRecords) => {
    return window.electron.skills.clearOrphanSymlinks({
      items: orphanRecords,
    })
  },
  {
    // Same delete-family single-flight guard as {@link deleteSelectedSkills}.
    condition: (_arg, { getState }) => {
      if (getState().skills.bulkDeleting) return false
    },
  },
)

/**
 * Clear reviewed broken symlink slots after main revalidates exact path and target identity.
 * @param brokenSlots - Broken agent symlinks selected in Symlink Health cleanup.
 * @returns BulkUnlinkResult with per-slot outcome.
 * @example
 * await dispatch(clearSelectedBrokenSymlinkSlots({ items: [{ agentId: 'codex', linkName: 'task', displaySkillName: 'task', linkPath: '/Users/me/.codex/skills/task', targetPath: '/Users/me/.agents/skills/task' }] }))
 */
export const clearSelectedBrokenSymlinkSlots = createAsyncThunk<
  ClearBrokenSymlinkSlotsResult,
  { items: ClearBrokenSymlinkSlotTarget[] },
  { state: Pick<RootState, 'skills'> }
>(
  'skills/clearSelectedBrokenSymlinkSlots',
  async ({ items }) => {
    // Strip the renderer-only `displaySkillName` before crossing IPC — main
    // validates path identity from linkName/linkPath/targetPath only.
    return window.electron.skills.clearBrokenSymlinkSlots({
      items: items.map(({ agentId, linkName, linkPath, targetPath }) => ({
        agentId,
        linkName,
        linkPath,
        targetPath,
      })),
    })
  },
  {
    // Same unlink-family single-flight guard as {@link unlinkSelectedFromAgent}.
    condition: (_arg, { getState }) => {
      if (getState().skills.bulkUnlinking) return false
    },
  },
)

/**
 * Unlink every selected skill from a single agent. No tombstone produced —
 * unlink is benign (removes one symlink/folder, keeps source intact).
 * @param params - agentId + reviewed link paths to unlink.
 * @returns BulkUnlinkResult with per-item outcome
 * @example
 * await dispatch(unlinkSelectedFromAgent({ agentId: 'cursor', selectedNames: [{ skillName: 'task', linkPath: '/Users/me/.cursor/skills/task', targetPath: '/Users/me/.agents/skills/task' }] }))
 */
export const unlinkSelectedFromAgent = createAsyncThunk<
  BulkUnlinkResult,
  { agentId: AgentId; selectedNames: UnlinkSelectedSkillTarget[] },
  { state: Pick<RootState, 'skills'> }
>(
  'skills/unlinkSelectedFromAgent',
  async ({ agentId, selectedNames }) => {
    const result = await window.electron.skills.unlinkManyFromAgent({
      agentId,
      items: selectedNames.map(toUnlinkSkillItem),
    })
    return result
  },
  {
    // Single-flight per removal family, mirroring {@link bulkCopyToAgents}:
    // overlapping unlink-family dispatches would clobber inFlightUnlinkNames
    // and drop bulkUnlinking on the first settle, unfading a still-running op.
    condition: (_arg, { getState }) => {
      if (getState().skills.bulkUnlinking) return false
    },
  },
)

/**
 * Restore the skills of one bulk delete. The main process gets every id in one
 * call, so it can stop all eviction timers before it restores the first skill.
 *
 * Session-scoped: if the app is restarted, the tombstoneIds referenced here
 * are gone (in-memory only, Redux is not persisted per store.ts:33 whitelist),
 * so the only entry points are a live UndoToast and `DeletedItemsDialog`.
 * @param tombstoneIds - The trash entry ids of that bulk delete.
 * @returns One result per id. Rejects only when nothing was touched.
 * @example
 * await dispatch(undoLastBulkDelete(['1729...-task-a1b2c3d4']))
 */
export const undoLastBulkDelete = createAsyncThunk(
  'skills/undoLastBulkDelete',
  async (tombstoneIds: TombstoneId[]) => {
    const { items } = await window.electron.skills.restoreDeletedSkills({
      tombstoneIds,
    })
    return items
  },
)

const skillsSlice = createSlice({
  name: 'skills',
  initialState,
  reducers: {
    selectSkill: (state, action: PayloadAction<Skill | null>) => {
      if (state.selectedSkill?.path !== action.payload?.path) {
        state.inspectedFile = null
        state.inspectorTabOverride = null
      }
      state.selectedSkill = action.payload
    },
    /** Tree file activation atomically selects the root and opens its Files tab.
     * @example dispatch(inspectSkillFile({ skill, path: file.path }))
     */
    inspectSkillFile: (
      state,
      action: PayloadAction<{ skill: Skill; path: AbsolutePath }>,
    ) => {
      state.selectedSkill = action.payload.skill
      state.inspectedFile = {
        root: action.payload.skill.path,
        path: action.payload.path,
        sequence: (state.inspectedFile?.sequence ?? 0) + 1,
      }
      state.inspectorTabOverride = 'files'
    },
    /** Files-tab clicks synchronize the Tree highlight without reopening branches.
     * @example dispatch(selectPreviewFile({ root: skill.path, path: file.path }))
     */
    selectPreviewFile: (
      state,
      action: PayloadAction<{ root: AbsolutePath; path: AbsolutePath }>,
    ) => {
      state.inspectedFile = {
        ...action.payload,
        sequence: (state.inspectedFile?.sequence ?? 0) + 1,
      }
    },
    setInspectorTabOverride: (
      state,
      action: PayloadAction<'files' | 'info' | null>,
    ) => {
      state.inspectorTabOverride = action.payload
    },
    setSkillToUnlink: (
      state,
      action: PayloadAction<{ skill: Skill; symlink: SymlinkInfo } | null>,
    ) => {
      state.skillToUnlink = action.payload
    },
    setSkillToAddSymlinks: (state, action: PayloadAction<Skill | null>) => {
      state.skillToAddSymlinks = action.payload
      state.selectedAddAgentIds = []
    },
    setSkillToCopy: (state, action: PayloadAction<Skill | null>) => {
      state.skillToCopy = action.payload
      state.selectedCopyAgentIds = []
    },
    /**
     * Toggle one target agent in the CopyToAgentsModal selection.
     */
    toggleCopyAgentSelection: (state, action: PayloadAction<AgentId>) => {
      const agentId = action.payload
      const existingIndex = state.selectedCopyAgentIds.indexOf(agentId)
      if (existingIndex === -1) {
        state.selectedCopyAgentIds.push(agentId)
        return
      }
      state.selectedCopyAgentIds.splice(existingIndex, 1)
    },
    /**
     * Clear CopyToAgentsModal selection when the modal target changes or closes.
     */
    clearCopyAgentSelection: (state) => {
      state.selectedCopyAgentIds = []
    },
    /**
     * Open/close the BulkCopyToAgentsModal (global-view multi-skill copy).
     * The list header's "Copy to…" opens it; the modal dispatches false on
     * dismiss/Cancel/completion. List selection is untouched (non-destructive).
     */
    setBulkCopyModalOpen: (state, action: PayloadAction<boolean>) => {
      state.bulkCopyModalOpen = action.payload
    },
    /**
     * Toggle one target agent in the AddSymlinkModal selection.
     */
    toggleAddAgentSelection: (state, action: PayloadAction<AgentId>) => {
      const agentId = action.payload
      const existingIndex = state.selectedAddAgentIds.indexOf(agentId)
      if (existingIndex === -1) {
        state.selectedAddAgentIds.push(agentId)
        return
      }
      state.selectedAddAgentIds.splice(existingIndex, 1)
    },
    /**
     * Toggle a single skill in `selectedSkillNames` and make it the anchor.
     * Called by SkillItem's row checkbox and by a ⌘-click on its card (or a
     * ⇧-click while there is no anchor yet).
     */
    toggleSelection: (state, action: PayloadAction<SkillName>) => {
      const skillName = action.payload
      const existingIndex = state.selectedSkillNames.indexOf(skillName)
      if (existingIndex === -1) {
        state.selectedSkillNames.push(skillName)
      } else {
        state.selectedSkillNames.splice(existingIndex, 1)
      }
      state.selectionAnchor = skillName
    },
    /**
     * Extend `selectedSkillNames` with the eligible names between the anchor
     * and the ⇧-clicked row (inclusive), in visible order. {@link SkillItem}
     * precomputes the payload with {@link computeRangeSelection} because the
     * slice does not know the ordered visible list. The anchor becomes the
     * last payload name, which is not the clicked row when that row is
     * ineligible or sits above the anchor.
     */
    selectRange: (state, action: PayloadAction<SkillName[]>) => {
      const namesInRange = action.payload
      const existingSet = new Set(state.selectedSkillNames)
      for (const skillName of namesInRange) {
        if (!existingSet.has(skillName)) {
          state.selectedSkillNames.push(skillName)
          existingSet.add(skillName)
        }
      }
      // The anchor moves to the payload's last name, the span's far end in
      // visible order (see the JSDoc for when that is not the clicked row).
      const lastTargetName = namesInRange[namesInRange.length - 1]
      if (lastTargetName) {
        state.selectionAnchor = lastTargetName
      }
    },
    /**
     * Replace the selection with the given names. ⌘/Ctrl+A and the list
     * header's master checkbox pass every visible eligible row. Passing an
     * empty array effectively clears the selection.
     */
    selectAll: (state, action: PayloadAction<SkillName[]>) => {
      state.selectedSkillNames = [...action.payload]
      // action.payload is SkillName[].
      state.selectionAnchor = match(action.payload)
        .with(
          [P._, ...P.array()],
          () => action.payload[action.payload.length - 1],
        )
        .with([], () => null)
        .exhaustive()
    },
    /**
     * Clear the selection + anchor. Fired by the list header's Clear button
     * and its checked master checkbox ({@link InstalledListHeader}), the Esc
     * shortcut ({@link MainContent}), {@link SymlinkCleanupDialog}, and the
     * `listener.ts` bridge on an agent switch, a sync preview start, or
     * a failed skills refresh.
     */
    clearSelection: (state) => {
      state.selectedSkillNames = []
      state.selectionAnchor = null
    },
    /**
     * Keep only the selected names that are also in the payload — the
     * selection hand-off after a header-started Delete/Unlink settles.
     * MainContent calls it with the rows the user can retry (or the attempted
     * targets when the thunk rejects). It can only shrink the selection, so an
     * agent switch or a sync that cleared it mid-op is never undone.
     * @param action.payload - Names allowed to stay selected; `[]` clears.
     * @example
     * // selected: ['a', 'b', 'c'], anchor 'c'
     * dispatch(narrowSelection(['b', 'z'])) // selected: ['b'], anchor null
     */
    narrowSelection: (state, action: PayloadAction<SkillName[]>) => {
      const allowedNames = new Set(action.payload)
      state.selectedSkillNames = state.selectedSkillNames.filter((skillName) =>
        allowedNames.has(skillName),
      )
      // The anchor survives only while its row is still ticked.
      const isAnchorStillSelected =
        state.selectionAnchor !== null &&
        state.selectedSkillNames.includes(state.selectionAnchor)
      if (!isAnchorStillSelected) {
        state.selectionAnchor = null
      }
    },
    /**
     * Update the bulk progress counter. Dispatched by the MainContent effect
     * that subscribes to `window.electron.skills.onDeleteProgress`. Pass null
     * to clear (e.g. on thunk settled).
     */
    setBulkProgress: (
      state,
      action: PayloadAction<DeleteProgressPayload | null>,
    ) => {
      state.bulkProgress = action.payload
    },
  },
  extraReducers: (builder) => {
    builder
      // One action for both, so no render sees a hidden Inspector with a skill
      // still selected: that state means "show the details modal".
      .addCase(setInspectorOpen, (state, action) => {
        // action.payload is boolean.
        return match(action.payload)
          .with(true, () => undefined)
          .with(false, () => {
            state.selectedSkill = null
            state.inspectedFile = null
            state.inspectorTabOverride = null
          })
          .exhaustive()
      })
      .addCase(fetchSkills.pending, (state) => {
        state.filesGeneration += 1
        state.loading = true
        state.error = null
      })
      .addCase(fetchSkills.fulfilled, (state, action) => {
        state.items = action.payload
        state.loading = false
        // Refresh the inspected root identity or clear navigation after its removal.
        if (state.selectedSkill) {
          const { name, path } = state.selectedSkill
          // Skills can share a folder, so the name decides between them. A new
          // title changes the name, and then the folder alone still matches.
          const sameFolder = state.items.filter((skill) => skill.path === path)
          state.selectedSkill =
            sameFolder.find((skill) => skill.name === name) ??
            sameFolder[0] ??
            null
          if (!state.selectedSkill) {
            state.inspectedFile = null
            state.inspectorTabOverride = null
          }
        }
        // A skill removed outside the app drops out on this refresh. Drop its
        // tick and anchor too, or the list header keeps counting it as hidden
        // by a filter. Reassign only on a change, so the selection keeps its
        // reference through a routine refresh.
        const liveSelectedNames = reconcileByLiveNames(
          state.items,
          state.selectedSkillNames,
        )
        if (liveSelectedNames.length !== state.selectedSkillNames.length) {
          state.selectedSkillNames = liveSelectedNames
        }
        if (
          state.selectionAnchor !== null &&
          !state.items.some((skill) => skill.name === state.selectionAnchor)
        ) {
          state.selectionAnchor = null
        }
      })
      .addCase(fetchSkills.rejected, (state, action) => {
        state.loading = false
        state.error = action.error.message || 'Failed to fetch skills'
      })
      // Unlink skill from agent
      .addCase(unlinkSkillFromAgent.pending, (state) => {
        state.unlinking = true
      })
      .addCase(unlinkSkillFromAgent.fulfilled, (state, action) => {
        state.unlinking = false
        if (state.selectedSkill?.name === action.payload.skillName) {
          state.selectedSkill = null
        }
        state.skillToUnlink = null
      })
      .addCase(unlinkSkillFromAgent.rejected, (state, action) => {
        state.unlinking = false
        /* v8 ignore next -- redux serializes thrown Errors with a message; the ?? fallback only fires for a hand-crafted rejected action lacking error.message */
        state.error = action.error.message ?? 'Failed to unlink skill'
      })
      // Create symlinks
      .addCase(createSymlinks.pending, (state) => {
        state.addingSymlinks = true
      })
      .addCase(createSymlinks.fulfilled, (state) => {
        state.addingSymlinks = false
        state.skillToAddSymlinks = null
        state.selectedAddAgentIds = []
      })
      .addCase(createSymlinks.rejected, (state, action) => {
        state.addingSymlinks = false
        /* v8 ignore next -- redux serializes thrown Errors with a message; the ?? fallback only fires for a hand-crafted rejected action lacking error.message */
        state.error = action.error.message ?? 'Failed to create symlinks'
      })
      // Copy to agents
      .addCase(copyToAgents.pending, (state) => {
        state.copying = true
      })
      .addCase(copyToAgents.fulfilled, (state) => {
        state.copying = false
        state.skillToCopy = null
        state.skillToAddSymlinks = null
        state.selectedAddAgentIds = []
        state.selectedCopyAgentIds = []
      })
      .addCase(copyToAgents.rejected, (state, action) => {
        state.copying = false
        /* v8 ignore next -- redux serializes thrown Errors with a message; the ?? fallback only fires for a hand-crafted rejected action lacking error.message */
        state.error = action.error.message ?? 'Failed to copy skill'
      })
      // Bulk copy to agents (renderer fan-out over the copyToAgents IPC)
      .addCase(bulkCopyToAgents.pending, (state) => {
        state.bulkCopying = true
        state.error = null
      })
      .addCase(bulkCopyToAgents.fulfilled, (state) => {
        // Selection is intentionally preserved: copy is non-destructive, so the
        // user can keep the same rows ticked to copy elsewhere. The modal closes
        // itself and refreshAllData repopulates the list.
        state.bulkCopying = false
      })
      .addCase(bulkCopyToAgents.rejected, (state, action) => {
        state.bulkCopying = false
        /* v8 ignore next -- redux serializes thrown Errors with a message; the ?? fallback only fires for a hand-crafted rejected action lacking error.message */
        state.error = action.error.message ?? 'Failed to copy skills'
      })
      .addCase(deleteSelectedSkills.pending, (state, action) => {
        state.inFlightDeleteNames = reconcileByLiveNames(
          state.items,
          action.meta.arg.map(getDeleteTargetName),
        )
        state.bulkDeleting = true
        state.error = null
      })
      .addCase(deleteSelectedSkills.fulfilled, (state, action) => {
        // Refetch happens via the component (thunks.ts refreshAllData); the
        // slice only settles flags and prunes the selection.
        settleBulkRemoval(
          state,
          action.payload.items,
          (outcome) => outcome === 'deleted' || outcome === 'orphan-cleared',
        )
      })
      .addCase(deleteSelectedSkills.rejected, (state, action) => {
        state.inFlightDeleteNames = []
        state.bulkDeleting = false
        state.bulkProgress = null
        /* v8 ignore next -- redux serializes thrown Errors with a message; the ?? fallback only fires for a hand-crafted rejected action lacking error.message */
        state.error = action.error.message ?? 'Bulk delete failed'
      })
      .addCase(clearSelectedOrphanSymlinks.pending, (state, action) => {
        state.inFlightDeleteNames = reconcileByLiveNames(
          state.items,
          action.meta.arg.map((record) => record.skillName),
        )
        state.bulkDeleting = true
        state.error = null
      })
      .addCase(clearSelectedOrphanSymlinks.fulfilled, (state, action) => {
        settleBulkRemoval(
          state,
          action.payload.items,
          (outcome) => outcome === 'orphan-cleared',
        )
      })
      .addCase(clearSelectedOrphanSymlinks.rejected, (state, action) => {
        state.inFlightDeleteNames = []
        state.bulkDeleting = false
        state.bulkProgress = null
        /* v8 ignore next -- redux serializes thrown Errors with a message; the ?? fallback only fires for a hand-crafted rejected action lacking error.message */
        state.error = action.error.message ?? 'Orphan cleanup failed'
      })
      .addCase(clearSelectedBrokenSymlinkSlots.pending, (state, action) => {
        state.inFlightUnlinkNames = reconcileByLiveNames(
          state.items,
          // Reconcile by display name (`skill.name`), not the symlink basename —
          // the two can differ, and reconcileByLiveNames matches `skill.name`.
          action.meta.arg.items.map((item) => item.displaySkillName),
        )
        state.bulkUnlinking = true
        state.error = null
      })
      .addCase(clearSelectedBrokenSymlinkSlots.fulfilled, (state) => {
        state.inFlightUnlinkNames = []
        state.bulkUnlinking = false
      })
      .addCase(clearSelectedBrokenSymlinkSlots.rejected, (state, action) => {
        state.inFlightUnlinkNames = []
        state.bulkUnlinking = false
        /* v8 ignore next -- redux serializes thrown Errors with a message; the ?? fallback only fires for a hand-crafted rejected action lacking error.message */
        state.error = action.error.message ?? 'Broken symlink cleanup failed'
      })
      .addCase(unlinkSelectedFromAgent.pending, (state, action) => {
        state.inFlightUnlinkNames = reconcileByLiveNames(
          state.items,
          action.meta.arg.selectedNames.map(getUnlinkTargetName),
        )
        state.bulkUnlinking = true
        state.error = null
      })
      .addCase(unlinkSelectedFromAgent.fulfilled, (state, action) => {
        state.inFlightUnlinkNames = []
        state.bulkUnlinking = false
        // Keep failed items selected so the user can retry without re-ticking.
        const unlinkedNames = new Set(
          action.payload.items
            .filter((item) => item.outcome === 'unlinked')
            .map((item) => item.skillName),
        )
        state.selectedSkillNames = state.selectedSkillNames.filter(
          (name) => !unlinkedNames.has(name),
        )
        // Mirror the delete path: clear anchor when selection empties or when
        // the anchor itself was unlinked; keep it otherwise.
        const anchorWasUnlinked =
          state.selectionAnchor !== null &&
          unlinkedNames.has(state.selectionAnchor)
        if (state.selectedSkillNames.length === 0 || anchorWasUnlinked) {
          state.selectionAnchor = null
        }
      })
      .addCase(unlinkSelectedFromAgent.rejected, (state, action) => {
        state.inFlightUnlinkNames = []
        state.bulkUnlinking = false
        /* v8 ignore next -- redux serializes thrown Errors with a message; the ?? fallback only fires for a hand-crafted rejected action lacking error.message */
        state.error = action.error.message ?? 'Bulk unlink failed'
      })
      // undoLastBulkDelete.fulfilled is handled via the fetchSkills refetch
      // that follows; only the rejection path mutates slice state.
      .addCase(undoLastBulkDelete.rejected, (state, action) => {
        /* v8 ignore next -- redux serializes thrown Errors with a message; the ?? fallback only fires for a hand-crafted rejected action lacking error.message */
        state.error = action.error.message ?? 'Undo failed'
      })
      .addMatcher(
        isPending(
          deleteSelectedSkills,
          clearSelectedOrphanSymlinks,
          clearSelectedBrokenSymlinkSlots,
          unlinkSelectedFromAgent,
          unlinkSkillFromAgent,
          createSymlinks,
          copyToAgents,
          bulkCopyToAgents,
          undoLastBulkDelete,
        ),
        (state) => {
          state.filesGeneration += 1
        },
      )
  },
})

export const {
  selectSkill,
  inspectSkillFile,
  selectPreviewFile,
  setInspectorTabOverride,
  setSkillToUnlink,
  setSkillToAddSymlinks,
  setSkillToCopy,
  toggleCopyAgentSelection,
  clearCopyAgentSelection,
  toggleAddAgentSelection,
  toggleSelection,
  selectRange,
  selectAll,
  clearSelection,
  narrowSelection,
  setBulkProgress,
  setBulkCopyModalOpen,
} = skillsSlice.actions
export default skillsSlice.reducer

// --- Named selectors ---
export const selectSkillsItems = (state: Pick<RootState, 'skills'>): Skill[] =>
  state.skills.items
export const selectSkillsLoading = (state: RootState): boolean =>
  state.skills.loading
export const selectSkillsError = (state: RootState): string | null =>
  state.skills.error
export const selectSelectedSkillNames = (state: RootState): SkillName[] =>
  state.skills.selectedSkillNames
export const selectSelectedCopyAgentIds = (state: RootState): AgentId[] =>
  state.skills.selectedCopyAgentIds
export const selectSelectionAnchor = (state: RootState): SkillName | null =>
  state.skills.selectionAnchor
export const selectInFlightDeleteNames = (state: RootState): SkillName[] =>
  state.skills.inFlightDeleteNames
export const selectInFlightUnlinkNames = (state: RootState): SkillName[] =>
  state.skills.inFlightUnlinkNames
export const selectBulkCopying = (state: RootState): boolean =>
  state.skills.bulkCopying
/**
 * True while any bulk Delete, Unlink or Copy runs. The list header, the row
 * checkboxes, card modifier clicks, card Delete buttons and the ⌘A / Esc
 * shortcuts all go inert then, so the user cannot change the selection under
 * an op that is still settling. Context switches still can: the listener clears
 * it mid-op on an agent change, a sync preview or a failed scan, which is
 * why the settle hand-off only ever narrows the selection.
 * @returns Whether a bulk op is in flight.
 * @example
 * const isBulkOpBusy = useAppSelector(selectIsBulkOpBusy) // => false
 */
export const selectIsBulkOpBusy = (state: RootState): boolean =>
  state.skills.bulkDeleting ||
  state.skills.bulkUnlinking ||
  state.skills.bulkCopying
export const selectBulkCopyModalOpen = (state: RootState): boolean =>
  state.skills.bulkCopyModalOpen
export const selectBulkProgress = (
  state: RootState,
): DeleteProgressPayload | null => state.skills.bulkProgress

/**
 * True while the details modal shows the selected skill, which is whenever the
 * Inspector is hidden. Derived, so no third flag can disagree with the two.
 * @example const isOpen = useAppSelector(selectIsSkillDetailDialogOpen)
 */
export const selectIsSkillDetailDialogOpen = (
  state: Pick<RootState, 'skills' | 'rendererPreferences'>,
): boolean =>
  !state.rendererPreferences.inspectorOpen &&
  state.skills.selectedSkill !== null
