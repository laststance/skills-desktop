import type React from 'react'
import { toast } from 'sonner'

import { buildDeletedAgentFolders } from '@/renderer/src/components/deletedItems/buildDeletedItems'
import { viewDeletedItems } from '@/renderer/src/components/deletedItems/useUndoDelete'
import { DestructiveConfirmDialog } from '@/renderer/src/components/shared/DestructiveConfirmDialog'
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

    const handleClose = (): void => {
      if (!deleting) {
        dispatch(setAgentToDelete(null))
      }
    }

    const handleDelete = async (): Promise<void> => {
      if (!agentToDelete) return

      const { name: agentName, path: agentPath } = agentToDelete
      const action = await dispatch(removeAllSymlinksFromAgent(agentToDelete))
      // After every answer: a delete that stopped halfway changed the folder too,
      // and a refused one means the last scan is outdated.
      refreshAllData(dispatch)

      if (!removeAllSymlinksFromAgent.fulfilled.match(action)) {
        toast.error('Failed to delete skills folder', {
          description: action.error?.message || 'An unexpected error occurred',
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

      if (failed.length > 0) {
        toast.error('Failed to delete skills folder', {
          description:
            removed.length > 0
              ? // Some reasons are whole sentences and end with a period already.
                `${failed[0].message.replace(/\.$/, '')}. ${removedText} before that.`
              : failed[0].message,
          ...view,
        })
      } else if (kept.length > 0) {
        toast.success(`Deleted unprotected skills for ${agentName}`, {
          description: `${removedText}; kept ${kept.length} protected`,
          ...view,
        })
      } else {
        toast.success(`Deleted skills folder for ${agentName}`, {
          description: removedText,
          ...view,
        })
      }
    }

    return (
      <DestructiveConfirmDialog
        open={!!agentToDelete}
        onClose={handleClose}
        onConfirm={handleDelete}
        loading={deleting}
        title="Delete Skills Folder"
        description={
          <>
            Delete the skills folder for <strong>{agentToDelete?.name}</strong>?
            <br />
            <span className="text-destructive/80 mt-2 block">
              This will delete all symlinks and local skills in this agent's
              directory. You can restore it from Trash.
            </span>
          </>
        }
        confirmLabel="Delete"
        loadingLabel="Deleting..."
      />
    )
  }
