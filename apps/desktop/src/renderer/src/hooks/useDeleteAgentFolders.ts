import { useRef, useTransition } from 'react'
import { toast } from 'sonner'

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
import {
  collectProtectedAgentSlotPaths,
  removeAllSymlinksFromAgent,
} from '@/renderer/src/redux/slices/agentsSlice'
import { selectHiddenAgentIds } from '@/renderer/src/redux/slices/settingsSlice'
import {
  clearAgentFoldersDeleteReview,
  selectAgentFoldersDeleteReview,
  setAgentFoldersDeleteReview,
  type AgentFolderGroup,
} from '@/renderer/src/redux/slices/uiSlice'
import { refreshAllData } from '@/renderer/src/redux/thunks'
import { getAgentFolderDeleteSuccessTitle } from '@/renderer/src/utils/getAgentFolderDeleteSuccessTitle'
import { getDeletableAgentFolders } from '@/renderer/src/utils/getDeletableAgentFolders'
import { pluralize } from '@/renderer/src/utils/pluralize'
import type { AbsolutePath, Agent } from '@/shared/types'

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
    (group === 'hidden' ? (review?.agents ?? []) : []).reduce(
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
      let completedCount = 0
      const deletedFolders: DeletedAgentFolder[] = []
      const deletedParentPaths: AbsolutePath[] = []
      const failures: Array<{
        agentName: Agent['name']
        label: string
        message: string
      }> = []

      try {
        // Preserve review order and continue so one inaccessible folder cannot block the rest.
        for (const agent of review.agents) {
          // Empty-parent cleanup has its own IPC guard; installing skills makes the folder ineligible.
          if (group === 'unused') {
            try {
              const currentAgent = store
                .getState()
                .agents.items.find((candidate) => candidate.id === agent.id)
              if (currentAgent?.exists || !agent.emptyParentFolder) {
                failures.push({
                  agentName: agent.name,
                  label: agent.emptyParentFolder?.path ?? agent.name,
                  message: 'no longer eligible; skipped',
                })
                continue
              }
              const result = await window.electron.agents.removeEmptyFolder({
                agentId: agent.id,
                ...agent.emptyParentFolder,
              })
              if (result.success) {
                completedCount += 1
                if (result.deleted) {
                  deletedParentPaths.push(agent.emptyParentFolder.path)
                }
              } else {
                failures.push({
                  agentName: agent.name,
                  label: agent.emptyParentFolder.path,
                  message: result.error,
                })
              }
            } catch (error) {
              failures.push({
                agentName: agent.name,
                label: agent.emptyParentFolder?.path ?? agent.name,
                message:
                  error instanceof Error
                    ? error.message
                    : 'Folder deletion failed',
              })
            }
            continue
          }
          // Settings can change visibility while the previous folder is awaiting IPC.
          if (!selectHiddenAgentIds(store.getState()).includes(agent.id)) {
            failures.push({
              agentName: agent.name,
              label: agent.path,
              message: 'no longer hidden; skipped',
            })
            continue
          }
          const result = await dispatch(removeAllSymlinksFromAgent(agent))
          if (!removeAllSymlinksFromAgent.fulfilled.match(result)) {
            failures.push({
              agentName: agent.name,
              label: agent.path,
              message: result.error.message ?? 'Folder deletion failed',
            })
            continue
          }
          // Also after a failure: entries before it are already in the Trash.
          deletedFolders.push({
            agentName: agent.name,
            agentPath: agent.path,
            result: result.payload,
          })
          if (result.payload.failed.length === 0) completedCount += 1
        }

        const removedCount = deletedFolders.reduce(
          (count, { result }) => count + result.removed.length,
          0,
        )
        const keptCount = deletedFolders.reduce(
          (count, { result }) => count + result.kept.length,
          0,
        )
        const deletedItems =
          group === 'unused'
            ? buildDeletedEmptyFolders(deletedParentPaths, failures)
            : buildDeletedAgentFolders(deletedFolders, failures, true)
        const view = viewDeletedItems(dispatch, deletedItems)

        if (completedCount > 0) {
          toast.success(
            getAgentFolderDeleteSuccessTitle(
              group,
              group === 'unused'
                ? deletedParentPaths.length
                : // A protected-only or empty folder must not claim that skills were deleted.
                  deletedFolders.filter(({ agentPath, result }) =>
                    result.removed.some((entry) => entry.path !== agentPath),
                  ).length,
            ),
            {
              description:
                group === 'unused'
                  ? 'Folders containing files, settings, history, or skills were kept.'
                  : `Removed ${removedCount} ${pluralize(removedCount, 'item')}; kept ${keptCount} protected`,
              ...view,
            },
          )
        }
        const failureTexts = [
          ...failures.map(
            ({ agentName, message }) => `${agentName}: ${message}`,
          ),
          ...deletedFolders
            .filter(({ result }) => result.failed.length > 0)
            .map(
              ({ agentName, result }) =>
                `${agentName}: ${result.failed[0].message}`,
            ),
        ]
        if (failureTexts.length > 0) {
          toast.error(
            group === 'unused'
              ? 'Some empty agent folders could not be deleted'
              : 'Some skills folders could not be deleted',
            {
              description: failureTexts.join('; '),
              // One View per delete: here only when no success toast has it.
              ...(completedCount > 0 ? {} : view),
            },
          )
        }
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
