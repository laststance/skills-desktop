import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { match } from 'ts-pattern'

import { useAppDispatch } from '@/renderer/src/redux/hooks'
import { executeSyncAction } from '@/renderer/src/redux/slices/uiSlice'
import { errorToastDescription } from '@/renderer/src/utils/errorToastDescription'
import type { SyncExecuteOptions } from '@/shared/types'

/**
 * Dispatch the per-agent recovery requested by {@link CleanupAgentDialog}.
 * Keeps execution, failure feedback and duplicate-submit protection together.
 *
 * The hook owns the component-local executing flag so dialogs no longer
 * need their own `useState`. `run` resolves to `true` only when the thunk
 * fulfills; it returns `false` for rejections AND for re-entrant calls
 * that arrive while a previous run is still in flight. Callers therefore
 * gate success-only side effects on the boolean without re-implementing
 * the rejected-match check or worrying about double-dispatch.
 *
 * Internally guarded by a `useRef` flag so that double-clicks or rapid
 * re-renders cannot fire `dispatch(executeSyncAction)` twice in parallel,
 * and by `try/finally` so an unexpected throw still releases both the
 * ref guard and the `isExecuting` state.
 *
 * @param toastTitle - Title used for the failure toast (e.g. "Sync failed").
 * @returns
 * - `run(options)`: dispatches the thunk, raises a toast on rejection, returns `true` when fulfilled and `false` when rejected or skipped due to a still-running call
 * - `isExecuting`: `true` from the moment `run` is called until the thunk settles
 * @example
 * const { run, isExecuting } = useExecuteSync('Cleanup failed')
 * const handleCleanup = async (): Promise<void> => {
 *   await run({ agentId }) // The fulfilled reducer hands off to results.
 * }
 */
// eslint-disable-next-line @laststance/react-next/no-single-use-hook-file -- Dedicated sync module has direct error and duplicate-submit regression tests.
export function useExecuteSync(toastTitle: string): {
  run: (options: SyncExecuteOptions) => Promise<boolean>
  isExecuting: boolean
} {
  const dispatch = useAppDispatch()
  const [isExecuting, setIsExecuting] = useState(false)
  const isExecutingRef = useRef(false)

  const run = async (options: SyncExecuteOptions): Promise<boolean> => {
    // isExecutingRef.current is boolean.
    return match(isExecutingRef.current)
      .with(true, async () => false)
      .with(false, async () => {
        isExecutingRef.current = true
        setIsExecuting(true)
        try {
          const result = await dispatch(executeSyncAction(options))
          const succeeded = !executeSyncAction.rejected.match(result)
          if (!succeeded) {
            toast.error(toastTitle, {
              description: errorToastDescription(result),
            })
          }
          return succeeded
        } finally {
          isExecutingRef.current = false
          setIsExecuting(false)
        }
      })
      .exhaustive()
  }

  return { run, isExecuting }
}
