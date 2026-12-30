import type { PayloadAction } from '@reduxjs/toolkit'
import { createSlice, createAsyncThunk } from '@reduxjs/toolkit'
import { match, P } from 'ts-pattern'

import type { RootState } from '@/renderer/src/redux/store'
import type { Agent, RemoveAllFromAgentResult } from '@/shared/types'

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
 * Delete a specific agent's entire skills folder.
 * Fulfills whenever the main process answers, also with failed paths: a delete
 * that stopped halfway has already removed entries the user must see.
 * @param agent - Agent whose skills folder will be deleted
 * @returns Removed, kept and failed paths for the toast and the deleted items list
 */
export const removeAllSymlinksFromAgent = createAsyncThunk<
  RemoveAllFromAgentResult,
  Agent
>('agents/removeAllSymlinks', async (agent) => {
  // agent.filesystemIdentity is FilesystemEntryIdentity | undefined.
  return match(agent.filesystemIdentity)
    .with(undefined, () => {
      throw new Error(
        'Agent skills folder changed since review. Rescan before deleting.',
      )
    })
    .with(P.nonNullable, async (filesystemIdentity) =>
      window.electron.skills.removeAllFromAgent({
        agentId: agent.id,
        agentPath: agent.path,
        filesystemIdentity: filesystemIdentity,
      }),
    )
    .exhaustive()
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
