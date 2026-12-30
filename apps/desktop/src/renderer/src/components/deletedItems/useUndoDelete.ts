import { toast, type ExternalToast } from 'sonner'
import { match, P } from 'ts-pattern'

import { useAppDispatch } from '@/renderer/src/redux/hooks'
import { undoLastBulkDelete } from '@/renderer/src/redux/slices/skillsSlice'
import {
  clearUndoToastIfCurrent,
  showDeletedItems,
  type DeletedItems,
} from '@/renderer/src/redux/slices/uiSlice'
import type { AppDispatch } from '@/renderer/src/redux/store'
import { refreshAllData } from '@/renderer/src/redux/thunks'
import { errorToastDescription } from '@/renderer/src/utils/errorToastDescription'
import { UNDO_WINDOW_MS } from '@/shared/constants'
import type { ToastId } from '@/shared/types'

import { describeDeletedItems, getTombstoneIds } from './buildDeletedItems'

/**
 * Sonner options that give a toast its `View` button.
 * `preventDefault` keeps the toast, so the list can be opened again until the
 * toast's time ends.
 * @param dispatch - App dispatch.
 * @param deletedItems - List of this very operation, or null when nothing was removed.
 * @returns Options to spread into a toast call; empty without a list, so that
 * toast keeps its normal 4 seconds.
 * @example toast.success('Deleted', { description, ...viewDeletedItems(dispatch, deletedItems) })
 */
export function viewDeletedItems(
  dispatch: AppDispatch,
  deletedItems: DeletedItems | null,
): Pick<ExternalToast, 'action' | 'duration'> {
  // deletedItems is DeletedItems | null.
  return match(deletedItems)
    .returnType<Pick<ExternalToast, 'action' | 'duration'>>()
    .with(null, () => ({}))
    .with(P.nonNullable, (deletedItems) => ({
      duration: UNDO_WINDOW_MS,
      action: {
        label: 'View',
        onClick: (event): void => {
          event.preventDefault()
          dispatch(showDeletedItems(deletedItems))
        },
      },
    }))
    .exhaustive()
}

/**
 * Id of the `Restore failed` toast of one delete, so a later Undo that works
 * can take it away.
 * @param toastId - Id of the undo toast of that delete.
 * @returns A second id that belongs to the same delete.
 * @example getFailureToastId('bulk-delete-1') // 'bulk-delete-1-failed'
 */
function getFailureToastId(toastId: ToastId): ToastId {
  return `${toastId}-failed`
}

/** What an Undo came to: the list with its answers, or why it never started. */
type UndoOutcome =
  | { isDone: true; deletedItems: DeletedItems }
  | { isDone: false; message: string }

/**
 * Undo a bulk skill delete, for the toast (`MainContent`) and for
 * `DeletedItemsDialog`.
 * @returns
 * - `undoDelete`: restores, refreshes the app and removes the undo toast.
 * - `undoDeleteFromToast`: the same, then reports in a new toast.
 * @example const { undoDelete } = useUndoDelete()
 */
export function useUndoDelete(): {
  undoDelete: (deletedItems: DeletedItems) => Promise<UndoOutcome>
  undoDeleteFromToast: (deletedItems: DeletedItems) => Promise<void>
} {
  const dispatch = useAppDispatch()

  const undoDelete = async (
    deletedItems: DeletedItems,
  ): Promise<UndoOutcome> => {
    const action = await dispatch(
      undoLastBulkDelete(getTombstoneIds(deletedItems)),
    )
    // Also after a rejection: it clears the error that hides the skills list.
    refreshAllData(dispatch)
    if (!undoLastBulkDelete.fulfilled.match(action)) {
      return { isDone: false, message: errorToastDescription(action) }
    }
    // deletedItems.undo is { toastId: ToastId; expiresAt: IsoTimestamp; } | null.
    match(deletedItems.undo)
      .with(P.nonNullable, (undo) => {
        const { toastId } = undo
        toast.dismiss(toastId)
        // Its View would open the list from before this restore.
        toast.dismiss(getFailureToastId(toastId))
        dispatch(clearUndoToastIfCurrent(toastId))
      })
      .with(null, () => undefined)
      .exhaustive()
    return {
      isDone: true,
      deletedItems: { ...deletedItems, restored: action.payload },
    }
  }

  const undoDeleteFromToast = async (
    deletedItems: DeletedItems,
  ): Promise<void> => {
    const outcome = await undoDelete(deletedItems)
    // outcome.isDone is boolean.
    return match(outcome)
      .with({ isDone: false }, (outcome) => {
        // The skills are still in the trash folder; View offers Undo again.
        toast.error('Restore failed', {
          ...(deletedItems.undo && {
            id: getFailureToastId(deletedItems.undo.toastId),
          }),
          description: outcome.message,
          ...viewDeletedItems(dispatch, deletedItems),
        })
        return
      })
      .with({ isDone: true }, (outcome) => {
        const { title, summary } = describeDeletedItems(
          outcome.deletedItems,
          false,
        )
        const isEverythingBack = outcome.deletedItems.restored?.every(
          ({ result }) =>
            result.outcome === 'restored' && result.notRestored.length === 0,
        )
        // isEverythingBack is boolean | undefined.
        return match(isEverythingBack)
          .with(true, () => {
            toast.success(title)
            return
          })
          .with(undefined, false, () => {
            toast.warning(title, {
              description: summary,
              ...viewDeletedItems(dispatch, outcome.deletedItems),
            })
          })
          .exhaustive()
      })
      .exhaustive()
  }

  return { undoDelete, undoDeleteFromToast }
}
