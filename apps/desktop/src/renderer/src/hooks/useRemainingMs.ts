import { useState } from 'react'
import { match, P } from 'ts-pattern'

import { useCycleEffect } from '@/renderer/src/hooks/useCycleEffect'
import type { IsoTimestamp } from '@/shared/types'

/** Tick interval for the countdown (ms). 250 gives smooth updates without thrashing. */
const COUNTDOWN_TICK_MS = 250

/**
 * Count down to the end of an undo window, for `UndoToast` and
 * `DeletedItemsDialog`, so both show the same second.
 * @param expiresAt - Deadline from the main process, or null without an undo.
 * @param isPaused - true while a restore runs, so the number does not keep
 * dropping behind a spinner.
 * @returns Milliseconds left, never below 0.
 * @example const remainingMs = useRemainingMs(expiresAt, isRestoring)
 */
export function useRemainingMs(
  expiresAt: IsoTimestamp | null,
  isPaused: boolean,
): number {
  // expiresAt is IsoTimestamp | null.
  const expiresAtMs = match(expiresAt)
    .with(null, () => 0)
    .with(P.nonNullable, (expiresAt) => new Date(expiresAt).getTime())
    .exhaustive()
  const [remainingMs, setRemainingMs] = useState(() =>
    Math.max(0, expiresAtMs - Date.now()),
  )

  useCycleEffect(() => {
    if (expiresAtMs === 0 || isPaused) return
    const timer = setInterval(() => {
      const nextRemainingMs = Math.max(0, expiresAtMs - Date.now())
      setRemainingMs(nextRemainingMs)
      // The deadline never moves, so the last tick can stop the timer.
      if (nextRemainingMs === 0) clearInterval(timer)
    }, COUNTDOWN_TICK_MS)
    return (): void => clearInterval(timer)
  }, [expiresAtMs, isPaused])

  return remainingMs
}
