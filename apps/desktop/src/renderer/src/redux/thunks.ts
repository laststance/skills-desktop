import { fetchAgents } from './slices/agentsSlice'
import {
  adoptSavedProtection,
  checkProtection,
  selectProtectionRecords,
} from './slices/protectionSlice'
import { fetchStaleLockEntries } from './slices/skillLockSlice'
import { fetchSkills } from './slices/skillsSlice'
import { fetchSourceStats } from './slices/uiSlice'
import type { AppDispatch, RootState } from './store'

/**
 * Refresh all data after a mutation (skill create/delete/unlink/copy/sync).
 * Dispatches fetchSkills, fetchAgents, fetchSourceStats, the stale skill-lock
 * scan and the protection check in parallel. Centralises the dispatch pattern
 * used by every mutation dialog. Returns at once; use
 * {@link refreshAllDataAndWait} when the next click needs the new data.
 * @param dispatch - Redux dispatch function
 * @example
 * const dispatch = useAppDispatch()
 * await dispatch(deleteSkill(skill))
 * refreshAllData(dispatch)
 */
export function refreshAllData(dispatch: AppDispatch): void {
  void refreshAllDataAndWait(dispatch)
}

/**
 * Refresh all data and wait for it. The Protect dialog closes only after this:
 * Protect and Unprotect change the folder's `ctime`, and Delete refuses a folder
 * whose `ctime` is not the scanned one.
 * @param dispatch - Redux dispatch function
 * @returns Promise that resolves when the store holds the new state. A failed
 *   request does not reject; its slice keeps the error.
 * @example
 * await window.electron.protection.unprotect({ id })
 * await refreshAllDataAndWait(dispatch)
 */
export async function refreshAllDataAndWait(
  dispatch: AppDispatch,
): Promise<void> {
  await Promise.all([
    dispatch(fetchSkills()),
    dispatch(fetchAgents()),
    dispatch(fetchSourceStats()),
    dispatch(fetchStaleLockEntries()),
    dispatch(checkProtection()),
  ])
}

/**
 * First check after launch. Names that an older version saved are handed over
 * before it, because protecting them changes what the scan reported.
 * `App` dispatches it once.
 * @example void dispatch(startProtection())
 */
export function startProtection() {
  return async (dispatch: AppDispatch): Promise<void> => {
    const adoption = await dispatch(adoptSavedProtection())
    if (adoptSavedProtection.fulfilled.match(adoption)) {
      await refreshAllDataAndWait(dispatch)
    } else await dispatch(checkProtection())
  }
}

/**
 * Check again when the user comes back to the window. Only when a protected
 * folder changed its state or place meanwhile, the list is read again too.
 * `App` dispatches it on every focus.
 * @example void dispatch(checkProtectionAfterFocus())
 */
export function checkProtectionAfterFocus() {
  return async (
    dispatch: AppDispatch,
    getState: () => RootState,
  ): Promise<void> => {
    const describe = (): string =>
      JSON.stringify(
        selectProtectionRecords(getState()).map(({ id, state, path }) => [
          id,
          state,
          path,
        ]),
      )
    const before = describe()
    await dispatch(checkProtection())
    if (describe() !== before) refreshAllData(dispatch)
  }
}
