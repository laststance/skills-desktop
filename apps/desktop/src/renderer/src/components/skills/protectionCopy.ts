import { match } from 'ts-pattern'

import type { SkillProtection } from '@/renderer/src/redux/slices/protectionSlice'

/** Time of a backup or a check, in the user's own format. */
const DATE_TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
})

/**
 * Write a saved time for the Protect dialog.
 * @param timestamp - ISO time from the main process.
 * @example formatBackupTime('2026-12-29T14:40:00.000Z') // => 'Dec 29, 2026, 11:40 PM'
 */
export function formatBackupTime(timestamp: string): string {
  return DATE_TIME_FORMAT.format(new Date(timestamp))
}

/**
 * Word on the badge of a card and in the tree. Only a skill with two or more
 * folders can be protected in part.
 * @param protection - Protection of the skill.
 * @returns The word, or null when nothing is protected.
 * @example getProtectionLabel({ state: 'partly-protected', folders: [protectedFolder, otherFolder] }) // => 'Protected 1 of 2'
 */
export function getProtectionLabel({
  state,
  folders,
}: SkillProtection): string | null {
  // state is SkillProtection['state'].
  return match(state)
    .with('unprotected', () => null)
    .with('protected', () => 'Protected')
    .with(
      'partly-protected',
      () =>
        `Protected ${folders.filter(({ record }) => record).length} of ${folders.length}`,
    )
    .with('needs-repair', () => 'Needs repair')
    .exhaustive()
}

/**
 * Message for an IPC call that broke before the main process could answer.
 * @param error - Caught error.
 * @example describeCallError(new Error('No handler registered')) // => 'No handler registered'
 */
export function describeCallError(error: unknown): string {
  return error instanceof Error ? error.message : 'Unexpected error'
}
