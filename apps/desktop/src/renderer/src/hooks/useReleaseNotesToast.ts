import { useEffect } from 'react'
import { toast } from 'sonner'
import { match } from 'ts-pattern'

import {
  useAppDispatch,
  useAppSelector,
  useAppStore,
} from '@/renderer/src/redux/hooks'
import { markReleaseNotesSeen } from '@/renderer/src/redux/slices/rendererPreferencesSlice'
import { getReleaseNotesUrl } from '@/renderer/src/utils/getReleaseNotesUrl'

/**
 * Publishes the update cue after Redux preferences hydrate, then records it through storage middleware.
 * Called by {@link App}; first installs stay silent and remounts cannot repeat a claimed version.
 * @example useReleaseNotesToast()
 */
// eslint-disable-next-line @laststance/react-next/no-single-use-hook-file -- Dedicated release cue module has direct browser tests and an App mock seam.
export function useReleaseNotesToast(): void {
  const dispatch = useAppDispatch()
  const store = useAppStore()
  const hydrated = useAppSelector((state) => state.rendererPreferences.hydrated)

  useEffect(() => {
    // hydrated is boolean.
    return match(hydrated)
      .with(false, () => undefined)
      .with(true, () => {
        const currentVersion = __APP_VERSION__
        // Read live state because StrictMode can replay this effect before another render.
        const lastSeenVersion =
          store.getState().rendererPreferences.lastSeenVersion
        if (lastSeenVersion === currentVersion) return
        dispatch(markReleaseNotesSeen(currentVersion))

        const shouldShowToast =
          lastSeenVersion !== null && lastSeenVersion !== currentVersion

        // shouldShowToast is boolean.
        match(shouldShowToast)
          .with(true, () => {
            const releaseNotesUrl = getReleaseNotesUrl(currentVersion)
            toast(`Updated to v${currentVersion}`, {
              description: 'See what changed in this release.',
              duration: 8000,
              action: {
                label: 'View',
                onClick: () => {
                  window.open(releaseNotesUrl, '_blank', 'noopener,noreferrer')
                },
              },
            })
          })
          .with(false, () => undefined)
          .exhaustive()
      })
      .exhaustive()
  }, [dispatch, hydrated, store])
}
