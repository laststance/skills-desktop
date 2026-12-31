import { match, P } from 'ts-pattern'

import type { DeletedItems } from '@/renderer/src/redux/slices/uiSlice'
import { pluralize } from '@/renderer/src/utils/pluralize'
import type {
  AbsolutePath,
  AgentName,
  BulkDeleteItemResult,
  BulkUnlinkResult,
  RemoveAllFromAgentResult,
  RemovedEntry,
} from '@/shared/types'

const TRASH_SENTENCE = 'now in the macOS Trash.'

const listFormat = new Intl.ListFormat('en', { type: 'conjunction' })

/** Folders held content and a symlink did not, so folders come first. */
const KIND_ORDER = ['folder', 'file', 'symlink'] as const

/** One agent folder that a delete worked on, with the answer of the main process. */
export interface DeletedAgentFolder {
  agentName: AgentName
  agentPath: AbsolutePath
  result: RemoveAllFromAgentResult
}

/**
 * Count entries by kind for a sentence, such as the summary line of the dialog.
 * @param entries - Removed entries of the whole operation.
 * @returns "25 folders and 212 symlinks", or an empty string without entries.
 * @example describeKinds([{ path: '/Users/me/.cursor/skills/task', kind: 'symlink' }]) // '1 symlink'
 */
function describeKinds(entries: readonly RemovedEntry[]): string {
  return listFormat.format(
    KIND_ORDER.flatMap((kind) => {
      const count = entries.filter((entry) => entry.kind === kind).length
      return count > 0 ? [`${count} ${pluralize(count, kind)}`] : []
    }),
  )
}

/**
 * Sort rows so that entries with content come before links, then by path.
 * @param entries - Entries of one group in disk order.
 * @returns A sorted copy.
 * @example sortEntries([link, folder]) // [folder, link]
 */
function sortEntries(entries: readonly RemovedEntry[]): RemovedEntry[] {
  return [...entries].sort(
    (a, b) =>
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      a.path.localeCompare(b.path),
  )
}

/**
 * Build the list for deleted agent skills folders, one group per agent.
 * Called by the hidden agents menu and by `AgentDeleteDialog`.
 * @param folders - Every folder the main process answered for.
 * @param failures - Folders that never reached it, for example after a settings change.
 * @param isHiddenGroup - true for "Delete skills folders..." of hidden agents.
 * @returns The list, or null when nothing was removed.
 * @example buildDeletedAgentFolders([{ agentName, agentPath, result }], [], false)
 */
export function buildDeletedAgentFolders(
  folders: readonly DeletedAgentFolder[],
  failures: DeletedItems['notDeleted'],
  isHiddenGroup: boolean,
): DeletedItems | null {
  const changedFolders = folders.filter(
    ({ result }) => result.removed.length > 0,
  )
  const entries = changedFolders.flatMap(({ result }) => result.removed)
  // entries is RemovedEntry[].
  return match(entries)
    .with([], () => null)
    .with([P._, ...P.array()], () => {
      // isHiddenGroup is boolean.
      const origin = match(isHiddenGroup)
        .with(
          true,
          () =>
            `${changedFolders.length} hidden ${pluralize(changedFolders.length, 'agent')}`,
        )
        .with(false, () => changedFolders[0].agentName)
        .exhaustive()

      return {
        title: `Deleted ${entries.length} ${pluralize(entries.length, 'item')}`,
        summary: `From ${origin}: ${describeKinds(entries)}. ${entries.length === 1 ? 'It is' : 'They are'} ${TRASH_SENTENCE}`,
        groups: changedFolders.map(({ agentName, agentPath, result }) => ({
          label: agentName,
          folderPath: agentPath,
          // result.trashName is string | undefined.
          note: match(result.trashName)
            .with(
              undefined,
              '',
              () => 'In Trash, each name ends with .trash-<id>',
            )
            .with(P.string, (trashName) => `In Trash as ${trashName}`)
            .exhaustive(),
          entries: sortEntries(result.removed),
        })),
        kept: folders.flatMap(({ result }) => result.kept),
        notDeleted: [
          ...folders.flatMap(({ result }) =>
            result.failed.map(({ path, message }) => ({
              label: path,
              message,
            })),
          ),
          ...failures,
        ],
        undo: null,
        restored: null,
      }
    })
    .exhaustive()
}

/**
 * Build the list for "Delete empty agent folders...".
 * @param folderPaths - Folders that reached the Trash.
 * @param notDeleted - Folders that stayed, with the reason.
 * @returns The list, or null when nothing was removed.
 * @example buildDeletedEmptyFolders([toAbsolutePath('/Users/me/.cline')], [])
 */
export function buildDeletedEmptyFolders(
  folderPaths: readonly AbsolutePath[],
  notDeleted: DeletedItems['notDeleted'],
): DeletedItems | null {
  // folderPaths is readonly AbsolutePath[].
  return match(folderPaths)
    .with([], () => null)
    .with([P._, ...P.array()], () => ({
      title: `Deleted ${folderPaths.length} empty agent ${pluralize(folderPaths.length, 'folder')}`,
      summary: `${folderPaths.length === 1 ? 'It is' : 'They are'} ${TRASH_SENTENCE} Each name there ends with .cleanup-<id>.`,
      groups: [
        {
          label: '',
          entries: sortEntries(
            folderPaths.map((path) => ({ path, kind: 'folder' })),
          ),
        },
      ],
      kept: [],
      notDeleted,
      undo: null,
      restored: null,
    }))
    .exhaustive()
}

/**
 * Build the list for a bulk unlink from one agent.
 * @param agentName - Agent the links belonged to.
 * @param linkPaths - Reviewed link paths, index-aligned with the answer.
 * @param result - Answer of the main process.
 * @returns The list, or null when no link was removed.
 * @example buildUnlinkedSkills('Cursor', ['/Users/me/.cursor/skills/task'], { items: [{ skillName: 'task', outcome: 'unlinked' }] })
 */
export function buildUnlinkedSkills(
  agentName: string,
  linkPaths: readonly AbsolutePath[],
  result: BulkUnlinkResult,
): DeletedItems | null {
  const entries = result.items.flatMap((item, index): RemovedEntry[] =>
    // item.outcome is 'unlinked' | 'already-missing' | 'error'.
    match(item.outcome)
      .returnType<RemovedEntry[]>()
      .with('unlinked', () => [{ path: linkPaths[index], kind: 'symlink' }])
      .with('already-missing', 'error', () => [])
      .exhaustive(),
  )
  // entries is RemovedEntry[].
  return match(entries)
    .with([], () => null)
    .with([P._, ...P.array()], () => {
      const failedItems = result.items.flatMap((item, index) =>
        // item.outcome is 'unlinked' | 'already-missing' | 'error'.
        match(item)
          .with({ outcome: 'error' }, (item) => [
            { path: linkPaths[index], error: item.error },
          ])
          .with(
            { outcome: 'unlinked' },
            { outcome: 'already-missing' },
            () => [],
          )
          .exhaustive(),
      )

      return {
        title: `Unlinked ${entries.length} ${pluralize(entries.length, 'skill')} from ${agentName}`,
        summary: `${describeKinds(entries)} removed. The ${pluralize(entries.length, 'skill')} ${entries.length === 1 ? 'itself was' : 'themselves were'} not touched.`,
        groups: [{ label: '', entries: sortEntries(entries) }],
        // The main process refuses a protected link: a skip, not a failure.
        kept: failedItems
          .filter(({ error }) => error.code === 'EPROTECTED')
          .map(({ path }) => path),
        notDeleted: failedItems
          .filter(({ error }) => error.code !== 'EPROTECTED')
          .map(({ path, error }) => ({ label: path, message: error.message })),
        undo: null,
        restored: null,
      }
    })
    .exhaustive()
}

/** Input of {@link buildDeletedSkills}. */
interface DeletedSkillsInput {
  /** Outcomes of the skill delete and the orphan cleanup together. */
  items: readonly BulkDeleteItemResult[]
  /** Reviewed folder or orphan links per skill name, to name a failure by its paths. */
  reviewedPaths: ReadonlyMap<string, readonly AbsolutePath[]>
  /** Paths of protected skills that the delete skipped. */
  kept: readonly AbsolutePath[]
  undo: DeletedItems['undo']
}

/**
 * Build the list for deleted skills, one group per skill and one for orphan
 * symlinks, which Undo cannot bring back.
 * @param input - Outcomes, reviewed paths, protected paths and undo data.
 * @returns The list, or null when nothing was removed.
 * @example buildDeletedSkills({ items, reviewedPaths: new Map(), kept: [], undo: { toastId, expiresAt } })
 */
export function buildDeletedSkills({
  items,
  reviewedPaths,
  kept,
  undo,
}: DeletedSkillsInput): DeletedItems | null {
  const skillGroups = items.flatMap((item): DeletedItems['groups'] =>
    // item.outcome is 'error' | 'deleted' | 'orphan-cleared'.
    match(item)
      .with({ outcome: 'deleted' }, (item) => [
        {
          label: item.skillName,
          entries: sortEntries(item.removed),
          tombstoneId: item.tombstoneId,
        },
      ])
      .with({ outcome: 'error' }, { outcome: 'orphan-cleared' }, () => [])
      .exhaustive(),
  )
  const orphanEntries = items.flatMap((item) =>
    // item.outcome is 'error' | 'deleted' | 'orphan-cleared'.
    match(item)
      .with({ outcome: 'deleted' }, () => [])
      .with(
        { outcome: 'error' },
        { outcome: 'orphan-cleared' },
        (item) => item.removed ?? [],
      )
      .exhaustive(),
  )
  // skillGroups is DeletedItemsGroup[], orphanEntries is RemovedEntry[].
  return match([skillGroups, orphanEntries])
    .with([[], []], () => null)
    .with([[P._, ...P.array()], P._], [[], [P._, ...P.array()]], () => {
      const failedItems = items.flatMap((item) => {
        // item.outcome is 'error' | 'deleted' | 'orphan-cleared'.
        return match(item)
          .with({ outcome: 'deleted' }, { outcome: 'orphan-cleared' }, () => [])
          .with({ outcome: 'error' }, (item) => {
            // Each link of an orphan can stay for another reason.
            if (item.failedLinks) {
              // Two agents can share one folder, and then one link comes twice.
              const errorByPath = new Map(
                item.failedLinks.map(({ linkPath, error }) => [
                  linkPath,
                  error,
                ]),
              )
              return [...errorByPath].map(([path, error]) => ({
                paths: [path],
                skillName: item.skillName,
                error,
              }))
            }
            const paths = reviewedPaths.get(item.skillName) ?? []
            return [{ paths, skillName: item.skillName, error: item.error }]
          })
          .exhaustive()
      })
      const orphanGroup = {
        label: 'Orphan symlinks',
        note: 'Cannot be undone',
        entries: sortEntries(orphanEntries),
      }

      return {
        // skillGroups is DeletedItemsGroup[].
        title: match(skillGroups)
          .with(
            [P._, ...P.array()],
            () =>
              `Deleted ${skillGroups.length} ${pluralize(skillGroups.length, 'skill')}`,
          )
          .with(
            [],
            () =>
              `Cleaned up ${orphanEntries.length} orphan ${pluralize(orphanEntries.length, 'symlink')}`,
          )
          .exhaustive(),
        // skillGroups is DeletedItemsGroup[].
        summary: match(skillGroups)
          .with(
            [P._, ...P.array()],
            () =>
              `${describeKinds(skillGroups.flatMap((group) => group.entries))}.`,
          )
          .with(
            [],
            () =>
              `${orphanEntries.length} broken ${pluralize(orphanEntries.length, 'symlink')} removed. This cannot be undone.`,
          )
          .exhaustive(),
        // orphanEntries is RemovedEntry[].
        groups: match(orphanEntries)
          .with([P._, ...P.array()], () => [...skillGroups, orphanGroup])
          .with([], () => skillGroups)
          .exhaustive(),
        kept: [
          ...kept,
          ...failedItems.flatMap(({ paths, error }) =>
            error.code === 'EPROTECTED' ? paths : [],
          ),
        ],
        notDeleted: failedItems
          .filter(({ error }) => error.code !== 'EPROTECTED')
          .flatMap(({ paths, skillName, error }) =>
            // paths is AbsolutePath[].
            match(paths)
              .with([P._, ...P.array()], () => paths)
              .with([], () => [skillName])
              .exhaustive()
              .map((label) => ({
                label,
                message: error.message,
              })),
          ),
        // skillGroups is DeletedItemsGroup[].
        undo: match(skillGroups)
          .with([P._, ...P.array()], () => undo)
          .with([], () => null)
          .exhaustive(),
        restored: null,
      }
    })
    .exhaustive()
}

/** Title, sentence and icon of the dialog in its current state. */
export interface DeletedItemsHeadline {
  title: string
  summary: string
  /** `restored` swaps the red trash icon for the green check. */
  tone: 'deleted' | 'restored'
}

/**
 * Describe the list for the dialog title and for the toast after Undo, so both
 * always say the same.
 * @param deletedItems - The open list.
 * @param isTimeOver - true once the countdown of an undoable delete has ended.
 * @returns Title, summary line and icon tone.
 * @example describeDeletedItems(deletedItems, false).title // 'Deleted 2 skills'
 */
export function describeDeletedItems(
  deletedItems: DeletedItems,
  isTimeOver: boolean,
): DeletedItemsHeadline {
  const { restored, title, summary, undo } = deletedItems
  // restored is Array | null.
  return match(restored)
    .with(P.nonNullable, (restored) => describeRestore(deletedItems, restored))
    .with(null, () => {
      // undo is { toastId: ToastId; expiresAt: IsoTimestamp; } | null.
      return match(undo)
        .returnType<DeletedItemsHeadline>()
        .with(null, () => ({ title, summary, tone: 'deleted' }))
        .with(P.nonNullable, () => {
          const isSingleSkill = getTombstoneIds(deletedItems).length === 1
          return {
            title,
            // isTimeOver is boolean.
            // isSingleSkill is boolean.
            summary: match(isTimeOver)
              .with(
                true,
                () =>
                  `Undo expired. This app can no longer restore ${match(
                    isSingleSkill,
                  )
                    .with(true, () => 'this skill, and it is')
                    .with(false, () => 'these skills, and they are')
                    .exhaustive()} not in the macOS Trash.`,
              )
              .with(
                false,
                () => `${summary} You can undo this until the countdown ends.`,
              )
              .exhaustive(),
            tone: 'deleted',
          }
        })
        .exhaustive()
    })
    .exhaustive()
}

/**
 * The {@link describeDeletedItems} branch for a list whose Undo has answered.
 * @param deletedItems - The list, for the restored entries by kind.
 * @param restored - One answer per undoable group.
 * @returns "Restored 1 of 2 skills" and what did not come back.
 * @example describeRestore(deletedItems, []).tone // 'restored'
 */
function describeRestore(
  deletedItems: DeletedItems,
  restored: NonNullable<DeletedItems['restored']>,
): DeletedItemsHeadline {
  const total = restored.length
  const backCount = restored.filter(
    ({ result }) => result.outcome === 'restored',
  ).length
  const missingLinkCount = restored.reduce(
    (sum, { result }) =>
      // result.outcome is 'restored' | 'error'.
      sum +
      match(result)
        .with({ outcome: 'restored' }, (result) => result.notRestored.length)
        .with({ outcome: 'error' }, () => 0)
        .exhaustive(),
    0,
  )
  const missing = [
    ...(total > backCount
      ? [`${total - backCount} ${pluralize(total - backCount, 'skill')}`]
      : []),
    ...(missingLinkCount > 0
      ? [`${missingLinkCount} ${pluralize(missingLinkCount, 'symlink')}`]
      : []),
  ]
  const undoableEntries = deletedItems.groups
    .filter((group) => group.tombstoneId !== undefined)
    .flatMap((group) => group.entries)

  let title = `Restored ${backCount} of ${total} ${pluralize(total, 'skill')}`
  if (backCount === total) {
    title = `Restored ${total} ${pluralize(total, 'skill')}`
  } else if (backCount === 0) {
    title = `Could not restore ${total} ${pluralize(total, 'skill')}`
  }

  return {
    title,
    // missing is string[].
    summary: match(missing)
      .with(
        [P._, ...P.array()],
        () => `${listFormat.format(missing)} did not come back.`,
      )
      .with(
        [],
        () =>
          `${describeKinds(undoableEntries)} ${undoableEntries.length === 1 ? 'is' : 'are'} back in place.`,
      )
      .exhaustive(),
    tone: backCount === total ? 'restored' : 'deleted',
  }
}

/** The parts of a list that a filter leaves. */
interface FilteredDeletedItems {
  /** Groups that still have a row, with only those rows. */
  groups: Array<{
    group: DeletedItems['groups'][number]
    entries: RemovedEntry[]
  }>
  /** Every red path that is shown, in order. This is what Copy copies. */
  paths: AbsolutePath[]
  kept: DeletedItems['kept']
  notDeleted: DeletedItems['notDeleted']
  /** true when no section has anything to show. */
  isEmpty: boolean
}

/**
 * Apply the filter field of the dialog to every section of the list.
 * @param deletedItems - The open list.
 * @param query - Text of the field; case and outer spaces do not matter.
 * @returns The rows to show and the paths to copy.
 * @example filterDeletedItems(deletedItems, '.cursor').paths
 */
export function filterDeletedItems(
  deletedItems: DeletedItems,
  query: string,
): FilteredDeletedItems {
  const normalizedQuery = query.trim().toLowerCase()
  const matches = (text: string): boolean =>
    text.toLowerCase().includes(normalizedQuery)

  const groups = deletedItems.groups
    .map((group) => ({
      group,
      entries: group.entries.filter((entry) => matches(entry.path)),
    }))
    .filter(({ entries }) => entries.length > 0)
  const paths = groups.flatMap(({ entries }) =>
    entries.map((entry) => entry.path),
  )
  const kept = deletedItems.kept.filter(matches)
  const notDeleted = deletedItems.notDeleted.filter(({ label }) =>
    matches(label),
  )
  return {
    groups,
    paths,
    kept,
    notDeleted,
    isEmpty: paths.length + kept.length + notDeleted.length === 0,
  }
}

/** What Undo did to one group, for its header and its rows. */
export interface GroupOutcome {
  /** Why nothing of the group came back. The header says it once for all rows. */
  failure?: string
  /** Paths that are back in place. */
  restoredPaths: ReadonlySet<AbsolutePath>
  /** Reasons for single paths that did not come back with the rest. */
  reasons: ReadonlyMap<AbsolutePath, string>
}

/**
 * Tell which rows of a group came back, and why the others did not.
 * @param deletedItems - The open list.
 * @param group - Group the header and rows belong to.
 * @returns An empty outcome before Undo and for orphan symlinks, which have no
 * tombstone.
 * @example getGroupOutcome(deletedItems, group).restoredPaths.has(entry.path)
 */
export function getGroupOutcome(
  deletedItems: DeletedItems,
  group: DeletedItems['groups'][number],
): GroupOutcome {
  const result = deletedItems.restored?.find(
    ({ tombstoneId }) => tombstoneId === group.tombstoneId,
  )?.result
  // result is RestoreDeletedSkillResult | undefined.
  return match(result)
    .returnType<GroupOutcome>()
    .with(undefined, () => ({ restoredPaths: new Set(), reasons: new Map() }))
    .with(P.nonNullable, (result) => {
      if (result.outcome === 'error') {
        return {
          failure: result.error.message,
          restoredPaths: new Set(),
          reasons: new Map(),
        }
      }
      const reasons = new Map(
        result.notRestored.map(({ path, message }) => [path, message]),
      )
      return {
        restoredPaths: new Set(
          group.entries
            .map(({ path }) => path)
            .filter((path) => !reasons.has(path)),
        ),
        reasons,
      }
    })
    .exhaustive()
}

/**
 * Tombstones of a list, in the order of its groups.
 * @param deletedItems - The open list.
 * @returns Ids for `undoLastBulkDelete`.
 * @example getTombstoneIds(deletedItems) // ['1729180800000-task-a1b2c3d4']
 */
export function getTombstoneIds(
  deletedItems: DeletedItems,
): NonNullable<DeletedItems['groups'][number]['tombstoneId']>[] {
  return deletedItems.groups.flatMap((group) =>
    group.tombstoneId ? [group.tombstoneId] : [],
  )
}
