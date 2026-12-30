import { FileWarning, X } from 'lucide-react'
import type React from 'react'

import { Button } from '@/renderer/src/components/ui/button'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  dismissLockPruneBanner,
  selectLockPruneBannerDismissed,
} from '@/renderer/src/redux/slices/dashboardSlice'
import { selectStaleLockEntryCount } from '@/renderer/src/redux/slices/skillLockSlice'
import { openLockPruneDialog } from '@/renderer/src/redux/slices/uiSlice'

import { describeLockPruneTarget } from './lockPruneCopy'

/**
 * One-time announcement that the app can now prune the skills CLI lock.
 *
 * Renders only when there is something to act on and the user has not
 * dismissed it. Dismissal is permanent (persisted in `dashboard`) because the
 * Symlink Health widget carries the recurring surface — the banner exists to
 * introduce the capability once, not to nag.
 */
export const LockPruneBanner =
  function LockPruneBanner(): React.ReactElement | null {
    const dispatch = useAppDispatch()
    // Prunable records only, deliberately narrower than the widget's
    // `selectLockRecordsNeedingAttention`. Every sentence below promises a
    // prune, and blocked records cannot be pruned — announcing them here would
    // hand the user a button that can only tell them no. The widget is the
    // surface that reports those, and it says "Review lock" instead.
    const staleCount = useAppSelector(selectStaleLockEntryCount)
    // Same call the dialog makes, so the banner's subject clause and pronouns
    // cannot drift from the ones behind the button it opens.
    const copy = describeLockPruneTarget(staleCount)
    const isDismissed = useAppSelector(selectLockPruneBannerDismissed)

    if (isDismissed || staleCount === 0) return null

    return (
      <div className="@container rounded-lg border border-border bg-muted/40">
        {/* In a narrow Inspector the button goes below the text. Beside it, the
            text got 46px of an 800px window and broke after almost every word. */}
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2 gap-y-2 py-2.5 pr-1.5 pl-3 @min-[24rem]:grid-cols-[auto_minmax(0,1fr)_auto_auto] @min-[24rem]:items-center">
          <FileWarning
            className="mt-0.5 h-4 w-4 text-foreground @min-[24rem]:mt-0"
            aria-hidden="true"
          />
          <p className="text-xs text-foreground">
            The skill lock has {copy.subject} you deleted.{' '}
            <code className="text-[11px] whitespace-nowrap">
              skills -g update
            </code>{' '}
            reinstalls {copy.pronoun}.
          </p>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => dispatch(openLockPruneDialog())}
            className="col-start-2 row-start-2 justify-self-start @min-[24rem]:col-start-3 @min-[24rem]:row-start-1"
          >
            Prune lock
          </Button>
          <button
            type="button"
            onClick={() => dispatch(dismissLockPruneBanner())}
            aria-label="Dismiss skill lock announcement"
            className="col-start-3 row-start-1 -mt-1.5 inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring @min-[24rem]:col-start-4 @min-[24rem]:mt-0"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    )
  }
