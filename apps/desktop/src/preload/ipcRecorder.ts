import { match } from 'ts-pattern'

/**
 * IPC event recorder for E2E tests.
 * Active only when `__E2E_BUILD__` is true (via `E2E_BUILD=1` build flag).
 * Normal builds tree-shake the push call to a no-op so production users
 * never accumulate event payloads in memory.
 */
export interface RecordedIpcEvent {
  channel: string
  data: unknown
  timestamp: number
}

export const recordedIpcEvents: RecordedIpcEvent[] = []

export function recordIpcEvent(channel: string, data: unknown): void {
  // __E2E_BUILD__ is boolean.
  return match(__E2E_BUILD__)
    .with(false, () => undefined)
    .with(true, () => {
      recordedIpcEvents.push({ channel, data, timestamp: Date.now() })
    })
    .exhaustive()
}
