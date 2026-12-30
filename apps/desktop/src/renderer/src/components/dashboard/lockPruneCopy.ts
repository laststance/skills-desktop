import { match, P } from 'ts-pattern'

import { pluralize } from '@/renderer/src/utils/pluralize'
import type {
  SkillName,
  UnprunableLockEntry,
  UnprunableReason,
} from '@/shared/types'

/**
 * The count-dependent wording the prune dialog renders, resolved once so the
 * sentence, the button and the pronoun can never disagree about how many
 * records are in play.
 */
export interface LockPruneCopy {
  /**
   * Subject clause: what the CLI still tracks. Counts RECORDS, never skills —
   * one noun is countable across this feature so the dialog, the banner and the
   * widget cannot appear to disagree about how many things are wrong.
   */
  subject: string
  /** Singular or plural noun for a lock record. */
  recordNoun: string
  /** Verb agreeing with {@link LockPruneCopy.recordNoun}. */
  recordVerb: string
  /** Object pronoun for what `skills -g update` would reinstall. */
  pronoun: string
  /** Label on the destructive confirm button. */
  confirmLabel: string
}

/**
 * Resolve every count-dependent phrase in the prune dialog from one number, so
 * the copy is testable without rendering React; called on each render of
 * {@link LockPruneDialog}.
 * @param count - How many lock records the dialog is asking about.
 * @returns The wording for that count.
 * @example describeLockPruneTarget(1).confirmLabel // => 'Remove 1 record'
 * @example describeLockPruneTarget(3).subject // => '3 records for skills'
 */
export function describeLockPruneTarget(count: number): LockPruneCopy {
  const isSingular = count === 1
  return {
    // isSingular is boolean.
    subject: match(isSingular)
      .with(true, () => '1 record for a skill')
      .with(false, () => `${count} records for skills`)
      .exhaustive(),
    recordNoun: pluralize(count, 'record'),
    // isSingular is boolean.
    recordVerb: match(isSingular)
      .with(true, () => 'is')
      .with(false, () => 'are')
      .exhaustive(),
    // isSingular is boolean.
    pronoun: match(isSingular)
      .with(true, () => 'it')
      .with(false, () => 'them')
      .exhaustive(),
    confirmLabel: `Remove ${count} ${pluralize(count, 'record')}`,
  }
}

/**
 * Drop the names a scan has since blocked from the list the user consented to,
 * so the prune request can never contain a record the dialog is simultaneously
 * explaining it cannot touch; called on each render of {@link LockPruneDialog}.
 *
 * Filtering only ever removes names, so the consent snapshot still holds: the
 * user can never have more deleted than they read.
 * @param consentedNames - The snapshot taken when the dialog opened.
 * @param unprunableEntries - What the newest scan reports as blocked.
 * @returns The subset still safe to send to the prune.
 * @example selectRemovableNames(['a', 'b'], [{ name: 'b', reason: 'agent-copy' }]) // => ['a']
 */
export function selectRemovableNames(
  consentedNames: readonly SkillName[],
  unprunableEntries: readonly UnprunableLockEntry[],
): SkillName[] {
  const blockedNames = new Set(unprunableEntries.map((entry) => entry.name))
  return consentedNames.filter((name) => !blockedNames.has(name))
}

/** The blocked records that share one reason, in scan order. */
interface UnprunableGroup {
  reason: UnprunableReason
  names: SkillName[]
}

/**
 * Puts blocked records with the same reason together, so {@link LockPruneDialog}
 * says each reason once above its names and not once per record.
 * @param entries - Blocked records of the newest scan.
 * @returns One group per reason, in the order the reasons first appear.
 * @example groupByReason([{ name: 'a', reason: 'agent-copy' }, { name: 'b', reason: 'agent-copy' }])
 * // => [{ reason: 'agent-copy', names: ['a', 'b'] }]
 */
export function groupByReason(
  entries: readonly UnprunableLockEntry[],
): UnprunableGroup[] {
  const groups: UnprunableGroup[] = []
  for (const { name, reason } of entries) {
    const group = groups.find((candidate) => candidate.reason === reason)
    // group is UnprunableGroup | undefined.
    match(group)
      .with(P.nonNullable, (group) => {
        group.names.push(name)
      })
      .with(undefined, () => {
        groups.push({ reason, names: [name] })
      })
      .exhaustive()
  }
  return groups
}

/**
 * Why a group of stale records cannot be pruned, shown once above their names in
 * {@link LockPruneDialog}. Exhaustive over {@link UnprunableReason} with
 * no default arm on purpose: a new reason should fail the build here rather than
 * render a blocked record with nothing said about it.
 * @param reason - What the scan found blocking the prune.
 * @param count - How many records share it.
 * @returns Plain-language explanation ending in a period.
 * @example describeUnprunableReason('agent-copy', 2) // => 'Agents have real folders…'
 */
export function describeUnprunableReason(
  reason: UnprunableReason,
  count: number,
): string {
  // reason is UnprunableReason.
  return match(reason)
    .with('name-collision', () =>
      count === 1
        ? 'Another lock record maps to the same folder, so removing either one could remove the wrong record.'
        : 'Other lock records map to the same folders, so removing one could remove the wrong record.',
    )
    .with('agent-copy', () =>
      count === 1
        ? 'An agent has a real folder with this name, not a link. Removing the record would delete that folder too.'
        : 'Agents have real folders with these names, not links. Removing the records would delete those folders too.',
    )
    .exhaustive()
}

/**
 * Heading for the blocked-records section, agreeing with its own count.
 * Separate from {@link describeLockPruneTarget} because the two counts are
 * independent: a dialog can have three removable records and one blocked.
 * @param count - How many records are blocked.
 * @returns Heading text.
 * @example describeUnprunableSection(1) // => '1 record needs attention first'
 */
export function describeUnprunableSection(count: number): string {
  return `${count} ${pluralize(count, 'record')} ${count === 1 ? 'needs' : 'need'} attention first`
}
