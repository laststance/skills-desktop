import { useRef, useTransition } from 'react'
import { toast } from 'sonner'
import { match, P } from 'ts-pattern'

import {
  buildDeletedAgentFolders,
  buildDeletedEmptyFolders,
  type DeletedAgentFolder,
} from '@/renderer/src/components/deletedItems/buildDeletedItems'
import { viewDeletedItems } from '@/renderer/src/components/deletedItems/useUndoDelete'
import {
  useAppDispatch,
  useAppSelector,
  useAppStore,
} from '@/renderer/src/redux/hooks'
import { removeAllSymlinksFromAgent } from '@/renderer/src/redux/slices/agentsSlice'
import { collectProtectedAgentSlotPaths } from '@/renderer/src/redux/slices/protectionSlice'
import { selectHiddenAgentIds } from '@/renderer/src/redux/slices/settingsSlice'
import {
  clearAgentFoldersDeleteReview,
  selectAgentFoldersDeleteReview,
  setAgentFoldersDeleteReview,
  type AgentFolderGroup,
  type DeletedItems,
} from '@/renderer/src/redux/slices/uiSlice'
import type { AppDispatch, AppStore } from '@/renderer/src/redux/store'
import { refreshAllData } from '@/renderer/src/redux/thunks'
import { getAgentFolderDeleteSuccessTitle } from '@/renderer/src/utils/getAgentFolderDeleteSuccessTitle'
import { getDeletableAgentFolders } from '@/renderer/src/utils/getDeletableAgentFolders'
import { pluralize } from '@/renderer/src/utils/pluralize'
import { toAgentCount } from '@/shared/types'
import type { AbsolutePath, Agent } from '@/shared/types'

/** A reviewed folder that no delete answer exists for. */
interface SkippedFolder {
  agentName: Agent['name']
  /** Path of the folder, or the agent name when it has none any more. */
  label: string
  message: string
}

/** What one confirmed review came to, ready for the toasts. */
interface FolderDeleteOutcome {
  /** Folders without any failure. Zero means there is no success to report. */
  completedCount: number
  /** Folders that lost something, for the success title. */
  deletedCount: number
  description: string
  /** One text per folder with a failure. */
  failures: string[]
  deletedItems: DeletedItems | null
}

/**
 * Delete the empty parent folders of agents that are not installed.
 * Empty-parent cleanup has its own IPC guard; a folder with content stays.
 * @param agents - Reviewed agents in review order.
 * @param store - Read again before each folder, because a scan can finish meanwhile.
 * @returns Counts, texts and the list for the toasts.
 * @example await deleteEmptyFolders(review.agents, store)
 */
async function deleteEmptyFolders(
  agents: Agent[],
  store: AppStore,
): Promise<FolderDeleteOutcome> {
  let completedCount = 0
  const deletedPaths: AbsolutePath[] = []
  const skipped: SkippedFolder[] = []

  // Preserve review order and continue so one inaccessible folder cannot block the rest.
  for (const { id, name, emptyParentFolder } of agents) {
    const skip = (message: string): void => {
      skipped.push({
        agentName: name,
        label: emptyParentFolder?.path ?? name,
        message,
      })
    }
    const currentAgent = store
      .getState()
      .agents.items.find((candidate) => candidate.id === id)
    // Installing skills makes the folder ineligible.
    if (currentAgent?.exists || !emptyParentFolder) {
      skip('no longer eligible; skipped')
      continue
    }
    try {
      const result = await window.electron.agents.removeEmptyFolder({
        agentId: id,
        ...emptyParentFolder,
      })
      if (!result.success) {
        skip(result.error)
        continue
      }
      completedCount += 1
      // A folder that had already disappeared is not our deletion.
      // result.deleted is boolean.
      match(result.deleted)
        .with(true, () => {
          deletedPaths.push(emptyParentFolder.path)
        })
        .with(false, () => undefined)
        .exhaustive()
    } catch (error) {
      skip(error instanceof Error ? error.message : 'Folder deletion failed')
    }
  }

  return {
    completedCount,
    deletedCount: deletedPaths.length,
    description:
      'Folders containing files, settings, history, or skills were kept.',
    failures: skipped.map(
      ({ agentName, message }) => `${agentName}: ${message}`,
    ),
    deletedItems: buildDeletedEmptyFolders(deletedPaths, skipped),
  }
}

/**
 * Delete the skills folders of hidden agents through the guarded thunk.
 * @param agents - Reviewed agents in review order.
 * @param store - Read again before each folder, because Settings can show an
 * agent again while the previous folder is awaiting IPC.
 * @param dispatch - App dispatch.
 * @returns Counts, texts and the list for the toasts.
 * @example await deleteHiddenFolders(review.agents, store, dispatch)
 */
async function deleteHiddenFolders(
  agents: Agent[],
  store: AppStore,
  dispatch: AppDispatch,
): Promise<FolderDeleteOutcome> {
  const folders: DeletedAgentFolder[] = []
  const skipped: SkippedFolder[] = []

  // Preserve review order and continue so one inaccessible folder cannot block the rest.
  for (const agent of agents) {
    const { name: agentName, path: agentPath } = agent
    if (!selectHiddenAgentIds(store.getState()).includes(agent.id)) {
      skipped.push({
        agentName,
        label: agentPath,
        message: 'no longer hidden; skipped',
      })
      continue
    }
    const action = await dispatch(removeAllSymlinksFromAgent(agent))
    if (removeAllSymlinksFromAgent.fulfilled.match(action)) {
      // Also with a failure inside: entries before it are already in the Trash.
      folders.push({ agentName, agentPath, result: action.payload })
    } else {
      skipped.push({
        agentName,
        label: agentPath,
        message: action.error.message ?? 'Folder deletion failed',
      })
    }
  }

  const removedCount = folders.flatMap(({ result }) => result.removed).length
  const keptCount = folders.flatMap(({ result }) => result.kept).length
  return {
    completedCount: folders.filter(({ result }) => result.failed.length === 0)
      .length,
    // A protected-only or empty folder must not claim that skills were deleted.
    deletedCount: folders.filter(({ agentPath, result }) =>
      result.removed.some((entry) => entry.path !== agentPath),
    ).length,
    description: `Removed ${removedCount} ${pluralize(removedCount, 'item')}; kept ${keptCount} protected`,
    failures: [
      ...skipped.map(({ agentName, message }) => `${agentName}: ${message}`),
      // The handler stops at its first failure, so that one is the cause.
      ...folders.flatMap(({ agentName, result }) =>
        result.failed
          .slice(0, 1)
          .map(({ message }) => `${agentName}: ${message}`),
      ),
    ],
    deletedItems: buildDeletedAgentFolders(folders, skipped, true),
  }
}

/**
 * Raise the toasts of a finished folder delete: one for what worked, one for
 * what did not. Only one of them gets `View`, since both share one list.
 * @param dispatch - App dispatch.
 * @param group - Reviewed sidebar group.
 * @param outcome - Result of the delete.
 * @example reportOutcome(dispatch, 'hidden', outcome)
 */
function reportOutcome(
  dispatch: AppDispatch,
  group: AgentFolderGroup,
  outcome: FolderDeleteOutcome,
): void {
  const { completedCount, deletedCount, description, failures, deletedItems } =
    outcome
  const view = viewDeletedItems(dispatch, deletedItems)
  if (completedCount > 0) {
    toast.success(
      getAgentFolderDeleteSuccessTitle(group, toAgentCount(deletedCount)),
      {
        description,
        ...view,
      },
    )
  }
  // failures is string[].
  match(failures)
    .with([P._, ...P.array()], () => {
      toast.error(
        // group is AgentFolderGroup.
        match(group)
          .with('unused', () => 'Some empty agent folders could not be deleted')
          .with('hidden', () => 'Some skills folders could not be deleted')
          .exhaustive(),
        {
          description: failures.join('; '),
          ...(completedCount > 0 ? {} : view),
        },
      )
    })
    .with([], () => undefined)
    .exhaustive()
}

/**
 * Owns the reviewed folder snapshot and serial deletion when AgentFoldersMenu opens or confirms its dialog.
 * @param agents - Current agents in the sidebar group.
 * @param group - Hidden skills folders or not-installed agents' empty parent folders.
 * @returns Review state, protected count, pending status, and review/close/delete actions.
 * @example const deletion = useDeleteAgentFolders(hiddenInstalled, 'hidden')
 */
// eslint-disable-next-line @laststance/react-next/no-single-use-hook-file -- Deletion controller stays separate from its menu and confirmation view.
export function useDeleteAgentFolders(
  agents: Agent[],
  group: AgentFolderGroup,
) {
  const dispatch = useAppDispatch()
  const store = useAppStore()
  const activeReview = useAppSelector(selectAgentFoldersDeleteReview)
  const review = activeReview?.group === group ? activeReview : null
  const [isDeleting, startDeletion] = useTransition()
  const deletingRef = useRef(false)
  const eligibleAgents = getDeletableAgentFolders(agents, group)
  const protectedCount = useAppSelector((state) =>
    // group is AgentFolderGroup.
    match(group)
      .with('hidden', () => review?.agents ?? [])
      .with('unused', () => [])
      .exhaustive()
      .reduce(
        (count, agent) =>
          count + collectProtectedAgentSlotPaths(state, agent).length,
        0,
      ),
  )

  /**
   * Captures only eligible folders when the menu's delete item is selected.
   * @returns Nothing; opens the confirmation when at least one folder is eligible.
   * @example deletion.openReview()
   */
  const openReview = (): void => {
    // Keep the reviewed filesystem identities stable until confirmation.
    if (eligibleAgents.length === 0 || deletingRef.current) return
    dispatch(
      setAgentFoldersDeleteReview({
        group,
        agents: eligibleAgents,
        skippedCount: agents.length - eligibleAgents.length,
      }),
    )
  }

  /**
   * Dismisses the confirmation from Cancel, Escape, or the backdrop while idle.
   * @returns Nothing; active deletion keeps its dialog open.
   * @example deletion.closeReview()
   */
  const closeReview = (): void => {
    if (!deletingRef.current) dispatch(clearAgentFoldersDeleteReview())
  }

  /**
   * Runs the confirmed folders through the existing guarded deletion thunk and reports partial outcomes.
   * @returns Nothing; the transition stays pending until every reviewed folder is attempted.
   * @example deletion.deleteAction()
   */
  const deleteAction = (): void => {
    // A synchronous guard prevents repeated activation before React repaints.
    if (!review || deletingRef.current) return
    deletingRef.current = true
    startDeletion(async () => {
      try {
        reportOutcome(
          dispatch,
          group,
          // group is AgentFolderGroup.
          await match(group)
            .with(
              'unused',
              async () => await deleteEmptyFolders(review.agents, store),
            )
            .with(
              'hidden',
              async () =>
                await deleteHiddenFolders(review.agents, store, dispatch),
            )
            .exhaustive(),
        )
      } finally {
        deletingRef.current = false
        dispatch(clearAgentFoldersDeleteReview())
        // Even a rejected folder operation can have removed some unprotected children.
        refreshAllData(dispatch)
      }
    })
  }

  return {
    review,
    protectedCount,
    isDeleting,
    canDelete: eligibleAgents.length > 0,
    openReview,
    closeReview,
    deleteAction,
  }
}
