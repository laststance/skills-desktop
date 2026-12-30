import { Loader2, Undo2 } from 'lucide-react'
import type React from 'react'
import { useState } from 'react'
import { toast } from 'sonner'
import { match } from 'ts-pattern'

import { Button } from '@/renderer/src/components/ui/button'
import { useRemainingMs } from '@/renderer/src/hooks/useRemainingMs'
import { cn } from '@/renderer/src/lib/utils'
import { pluralize } from '@/renderer/src/utils/pluralize'
import type {
  IsoTimestamp,
  SkillName,
  ToastId,
  TombstoneId,
} from '@/shared/types'

/** Seconds remaining at which the text transitions from muted to foreground. */
const URGENT_SECONDS_THRESHOLD = 5

interface UndoToastProps {
  skillNames: SkillName[]
  /** Empty for unlink (no tombstones produced). */
  tombstoneIds: TombstoneId[]
  /** Absolute ISO time the undo window closes. */
  expiresAt: IsoTimestamp
  /** Pre-formatted summary line. */
  summary: string
  /** Callback when the user presses Undo. MainContent owns the dispatch. */
  onUndo: (tombstoneIds: TombstoneId[]) => Promise<void> | void
  /** Opens the deleted items list. The toast stays for when the list closes. */
  onView: () => void
  /** Explicit Sonner id assigned by MainContent so Undo can dismiss itself. */
  toastId: ToastId
}

/**
 * Body rendered as the JSX content of `sonner.toast(<UndoToast ... />)`. Two
 * lines:
 *   1. Summary (e.g. "Deleted 3 skills. 7 symlinks removed.")
 *   2. Countdown + buttons (e.g. "12s [View] [Undo]")
 *
 * The toast must be rendered via sonner's default-styled wrapper (NOT
 * `toast.custom`) because sonner only injects its built-in close button on
 * styled toasts; `toast.custom` opts out of the styled wrapper.
 *
 * Behavior:
 *   - Tick every 250ms; display `Math.ceil(remainingMs / 1000)` so "15..1..0"
 *     reads linearly without snapping to the next integer early.
 *   - Swap text color from `text-muted-foreground` to `text-foreground` when
 *     `remainingMs <= URGENT_SECONDS_THRESHOLD * 1000`.
 *   - On Undo click: swap the button for a spinner + "Restoring N skills..."
 *     and await `onUndo`. Then dismiss this toast via `toast.dismiss(toastId)`.
 *   - Keyboard: the wrapper is `tabIndex={-1}` so arrow-key focus cycles do
 *     not land on the toast body (it is supplemental, not a required
 *     interaction). The Undo button and sonner's close button remain focusable.
 *
 * @param props - UndoToastProps — see interface above
 * @returns Rendered toast body
 * @example
 * const toastId = `bulk-delete-${Date.now()}`
 * toast(<UndoToast skillNames={['task','theme']} ... toastId={toastId} />, {
 *   id: toastId,
 *   duration: 15_000,
 *   style: { paddingRight: '16px' },
 *   onDismiss,
 *   onAutoClose,
 * })
 */
export const UndoToast = function UndoToast({
  skillNames,
  tombstoneIds,
  expiresAt,
  summary,
  onUndo,
  onView,
  toastId,
}: UndoToastProps): React.ReactElement {
  const [isRestoring, setIsRestoring] = useState(false)
  // Paused once the user commits to Undo: the parent dismisses the toast as
  // soon as restore resolves, so the frozen value is only briefly visible.
  const remainingMs = useRemainingMs(expiresAt, isRestoring)

  const remainingSeconds = Math.ceil(remainingMs / 1_000)
  const isUrgent = remainingSeconds <= URGENT_SECONDS_THRESHOLD
  // Unlink toasts are informational — they carry no tombstone ids because
  // nothing was moved to trash. We decide whether the Undo affordance should
  // even render here rather than relying on a visibly-disabled "dead" button.
  const isUndoableOperation = tombstoneIds.length > 0
  const canUndo = isUndoableOperation && !isRestoring && remainingMs > 0

  const handleUndoClick = async (): Promise<void> => {
    if (!canUndo) return
    setIsRestoring(true)
    try {
      await onUndo(tombstoneIds)
    } finally {
      // Whether success or failure, the parent emits the appropriate sonner
      // toast and dismisses this one. We don't reset `isRestoring` because
      // the component will unmount immediately.
      toast.dismiss(toastId)
    }
  }

  return (
    <div
      tabIndex={-1}
      className="flex flex-col gap-2 min-w-0"
      aria-live="polite"
    >
      {/*
         `pr-6` keeps the summary clear of sonner's built-in × at top-right:
         with the 16px padding of the toast it leaves 40px, for the 8px inset,
         the 24px button and an 8px gap. Only this line needs it, so the
         countdown row below keeps the full width.
        */}
      <div className="text-sm font-medium truncate pr-6" title={summary}>
        {summary}
      </div>
      <div className="flex items-center justify-between gap-3">
        <span
          className={cn(
            'text-xs tabular-nums transition-colors motion-reduce:transition-none',
            // isUrgent is boolean.
            match(isUrgent)
              .with(true, () => 'text-foreground')
              .with(false, () => 'text-muted-foreground')
              .exhaustive(),
          )}
          aria-label={`${remainingSeconds} seconds remaining`}
        >
          {remainingSeconds}s
        </span>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="sm"
            type="button"
            variant="outline"
            onClick={onView}
            disabled={isRestoring}
          >
            View
          </Button>
          {match({ isUndoableOperation, isRestoring })
            .with({ isUndoableOperation: false }, () => null)
            .with({ isUndoableOperation: true, isRestoring: true }, () => (
              <Button
                size="sm"
                type="button"
                disabled
                className="shrink-0"
                aria-label={`Restoring ${skillNames.length} ${pluralize(skillNames.length, 'skill')}`}
              >
                <Loader2 className="animate-spin motion-reduce:animate-none" />
                Restoring {skillNames.length}{' '}
                {pluralize(skillNames.length, 'skill')}…
              </Button>
            ))
            .with({ isUndoableOperation: true, isRestoring: false }, () => (
              <Button
                size="sm"
                type="button"
                onClick={handleUndoClick}
                disabled={!canUndo}
                className="shrink-0"
                aria-label={`Undo delete of ${skillNames.length} ${pluralize(skillNames.length, 'skill')}`}
              >
                <Undo2 />
                Undo
              </Button>
            ))
            .exhaustive()}
        </div>
      </div>
    </div>
  )
}
