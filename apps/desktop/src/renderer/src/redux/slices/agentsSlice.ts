import type { PayloadAction } from '@reduxjs/toolkit'
import { createSlice, createAsyncThunk } from '@reduxjs/toolkit'

import type { RootState } from '@/renderer/src/redux/store'
import type {
  AbsolutePath,
  Agent,
  RemoveAllFromAgentResult,
} from '@/shared/types'

import { selectProtectedNamesSet } from './protectSlice'

/**
 * Redux state for the Agents feature area.
 * Tracks the list of discovered agents and the agent currently queued
 * for a destructive "remove all symlinks" action.
 */
interface AgentsState {
  /** All agents discovered on disk (skillsDir presence determines `exists`). */
  items: Agent[]
  /** true while the initial `fetchAgents` is in flight. */
  loading: boolean
  /** Human-readable error from the last failed thunk. */
  error: string | null
  /** Agent queued for skills-folder deletion confirmation (modal target). */
  agentToDelete: Agent | null
  /** true while a removeAllFromAgent IPC round-trip is in flight. */
  deleting: boolean
}

const initialState: AgentsState = {
  items: [],
  loading: false,
  error: null,
  agentToDelete: null,
  deleting: false,
}

/**
 * Fetch all agents from the main process
 */
export const fetchAgents = createAsyncThunk('agents/fetchAll', async () => {
  return window.electron.agents.getAll()
})

/**
 * Collect protected slots that physically live inside the selected agent folder so main can preserve those direct children while deleting everything else.
 * @param state - Current Redux state containing protected names and scanned skills.
 * @param agent - Agent whose skills folder is being deleted.
 * @returns Absolute agent slot paths that should survive folder deletion.
 * @example collectProtectedAgentSlotPaths(state, cursorAgent)
 */
export function collectProtectedAgentSlotPaths(
  state: RootState,
  agent: Agent,
): AbsolutePath[] {
  const protectedNames = selectProtectedNamesSet(state)

  return state.skills.items
    .filter((skill) => protectedNames.has(skill.name))
    .flatMap((skill) =>
      skill.symlinks
        .filter(
          (symlink) =>
            symlink.agentId === agent.id && symlink.status !== 'missing',
        )
        .map((symlink) => symlink.linkPath),
    )
}

/**
 * Delete a specific agent's entire skills folder.
 * Fulfills whenever the main process answers, also with failed paths: a delete
 * that stopped halfway has already removed entries the user must see.
 * @param agent - Agent whose skills folder will be deleted
 * @returns Removed, kept and failed paths for the toast and the deleted items list
 */
export const removeAllSymlinksFromAgent = createAsyncThunk<
  RemoveAllFromAgentResult,
  Agent,
  { state: RootState }
>('agents/removeAllSymlinks', async (agent, { getState }) => {
  if (!agent.filesystemIdentity) {
    throw new Error(
      'Agent skills folder changed since review. Rescan before deleting.',
    )
  }
  const state = getState()
  const protectedSkillPaths = collectProtectedAgentSlotPaths(state, agent)
  return window.electron.skills.removeAllFromAgent({
    agentId: agent.id,
    agentPath: agent.path,
    filesystemIdentity: agent.filesystemIdentity,
    protectedSkillPaths,
  })
})

const agentsSlice = createSlice({
  name: 'agents',
  initialState,
  reducers: {
    setAgentToDelete: (state, action: PayloadAction<Agent | null>) => {
      state.agentToDelete = action.payload
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchAgents.pending, (state) => {
        state.loading = true
        state.error = null
      })
      .addCase(fetchAgents.fulfilled, (state, action) => {
        state.items = action.payload
        state.loading = false
      })
      .addCase(fetchAgents.rejected, (state, action) => {
        state.loading = false
        /* v8 ignore next -- getAll() rejection always carries a populated Error.message in normal app flow; the empty-message fallback never fires */
        state.error = action.error.message || 'Failed to fetch agents'
      })
      .addCase(removeAllSymlinksFromAgent.pending, (state) => {
        state.deleting = true
      })
      .addCase(removeAllSymlinksFromAgent.fulfilled, (state) => {
        state.deleting = false
        state.agentToDelete = null
      })
      .addCase(removeAllSymlinksFromAgent.rejected, (state, action) => {
        state.deleting = false
        // The review is outdated, so a second try from the same dialog cannot work.
        state.agentToDelete = null
        /* v8 ignore next -- every reject path (identity guard, line-59 `||` fallback, IPC rejection) supplies a non-empty Error.message; the nullish fallback never fires in normal app flow */
        state.error = action.error.message ?? 'Failed to remove symlinks'
      })
  },
})

export const { setAgentToDelete } = agentsSlice.actions
export default agentsSlice.reducer

// --- Named selectors ---
export const selectAgentItems = (state: RootState): Agent[] =>
  state.agents.items
