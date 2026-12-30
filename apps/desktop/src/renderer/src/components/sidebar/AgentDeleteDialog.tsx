import type React from 'react'
import { toast } from 'sonner'
import { match, P } from 'ts-pattern'

import { buildDeletedAgentFolders } from '@/renderer/src/components/deletedItems/buildDeletedItems'
import { viewDeletedItems } from '@/renderer/src/components/deletedItems/useUndoDelete'
import { DestructiveConfirmDialog } from '@/renderer/src/components/shared/DestructiveConfirmDialog'
import { useLastValue } from '@/renderer/src/hooks/useLastValue'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  removeAllSymlinksFromAgent,
  setAgentToDelete,
} from '@/renderer/src/redux/slices/agentsSlice'
import { refreshAllData } from '@/renderer/src/redux/thunks'
import { pluralize } from '@/renderer/src/utils/pluralize'

/**
 * Confirmation dialog for deleting an agent's entire skills folder
 * Removes everything: symlinks, local skills, and the directory itself
 */
export const AgentDeleteDialog =
  function AgentDeleteDialog(): React.ReactElement {
    const dispatch = useAppDispatch()
    const { agentToDelete, deleting } = useAppSelector((state) => state.agents)
    const shownAgent = useLastValue(agentToDelete)

    const handleClose = (): void => {
      // deleting is boolean.
      match(deleting)
        .with(false, () => {
          dispatch(setAgentToDelete(null))
        })
        .with(true, () => undefined)
        .exhaustive()
    }

    const handleDelete = async (): Promise<void> => {
      // agentToDelete is Agent | null.
      return match(agentToDelete)
        .with(null, async () => undefined)
        .with(P.nonNullable, async (agentToDelete) => {
          const { name: agentName, path: agentPath } = agentToDelete
          const action = await dispatch(
            removeAllSymlinksFromAgent(agentToDelete),
          )
          // After every answer: a delete that stopped halfway changed the folder too,
          // and a refused one means the last scan is outdated.
          refreshAllData(dispatch)

          if (!removeAllSymlinksFromAgent.fulfilled.match(action)) {
            toast.error('Failed to delete skills folder', {
              description:
                action.error?.message || 'An unexpected error occurred',
            })
            return
          }

          const { removed, kept, failed } = action.payload
          const view = viewDeletedItems(
            dispatch,
            buildDeletedAgentFolders(
              [{ agentName, agentPath, result: action.payload }],
              [],
              false,
            ),
          )
          const removedText = `Removed ${removed.length} ${pluralize(removed.length, 'item')}`

          // failed is FailedEntry[].
          match(failed)
            .with([P._, ...P.array()], () => {
              toast.error('Failed to delete skills folder', {
                // removed is RemovedEntry[].
                description: match(removed)
                  .with(
                    [P._, ...P.array()],
                    () =>
                      // Some reasons are whole sentences and end with a period already.
                      `${failed[0].message.replace(/\.$/, '')}. ${removedText} before that.`,
                  )
                  .with([], () => failed[0].message)
                  .exhaustive(),
                ...view,
              })
            })
            .with([], () => {
              // kept is AbsolutePath[].
              match(kept)
                .with([P._, ...P.array()], () => {
                  toast.success(`Deleted unprotected skills for ${agentName}`, {
                    description: `${removedText}; kept ${kept.length} protected`,
                    ...view,
                  })
                })
                .with([], () => {
                  toast.success(`Deleted skills folder for ${agentName}`, {
                    description: removedText,
                    ...view,
                  })
                })
                .exhaustive()
            })
            .exhaustive()
        })
        .exhaustive()
    }

    return (
      <DestructiveConfirmDialog
        open={!!agentToDelete}
        onClose={handleClose}
        onConfirm={handleDelete}
        loading={deleting}
        title={`Delete skills folder for ${shownAgent?.name ?? 'agent'}?`}
        description="This deletes all symlinks and local skills in the folder. You can restore it from Trash."
        confirmLabel="Delete"
        loadingLabel="Deleting…"
      />
    )
  }
