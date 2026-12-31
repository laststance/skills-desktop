import type React from 'react'
import { match, P } from 'ts-pattern'

import type { SourceFilterSummary } from '@/renderer/src/redux/slices/uiSlice'
import {
  formatSourceNames,
  getRepositories,
} from '@/renderer/src/utils/formatSourceNames'
import { pluralize } from '@/renderer/src/utils/pluralize'
import { SOURCE_FILTER_MAX_VISIBLE_REPOS } from '@/shared/constants'

/**
 * Say what the repository filter means for this batch, for
 * {@link renderBulkDeleteDescription}. This is a destructive confirm, so few
 * sources are spelled in full (NOT the truncated trigger label); many
 * repositories collapse to a count.
 * @param summary - Filter snapshot captured when the dialog opened.
 * @returns Zero to two sentences, in reading order.
 * @example
 * getSourceScopeSentences({ mode: 'exclude', sources: ['Local'] })
 * // => ['Local skills are excluded and not affected.']
 */
function getSourceScopeSentences(summary: SourceFilterSummary): string[] {
  const { sources, hasUnreadableSource } = summary
  const repositories = getRepositories(sources)
  const isOnlyLocal = sources.length > 0 && repositories.length === 0

  // summary.mode is 'include' | 'exclude'.
  return match(summary)
    .with({ mode: 'exclude' }, () => {
      // isOnlyLocal is boolean.
      const excluded = match(isOnlyLocal)
        .with(true, () => 'Local skills')
        .with(
          false,
          () =>
            `Skills from ${formatSourceNames(
              sources,
              (count) => `the ${count} excluded repositories`,
            )}`,
        )
        .exhaustive()
      // One of them may be in the batch under Local, so promise nothing.
      // hasUnreadableSource is true | undefined.
      return match(hasUnreadableSource)
        .with(true, () => [
          `${excluded} are excluded, except skills whose lock record cannot be read.`,
        ])
        .with(undefined, () =>
          sources.length <= SOURCE_FILTER_MAX_VISIBLE_REPOS
            ? [`${excluded} are excluded and not affected.`]
            : [`${excluded} are not affected.`],
        )
        .exhaustive()
    })
    .with({ mode: 'include' }, (summary) => {
      const sentences: string[] = []
      // hasUnreadableSource is true | undefined.
      const unreadableScope = match(hasUnreadableSource)
        .with(true, () => ', including skills whose lock record cannot be read')
        .with(undefined, () => '')
        .exhaustive()
      // isOnlyLocal is boolean.
      match(isOnlyLocal)
        .with(true, () => {
          sentences.push(`Only Local skills are in scope${unreadableScope}.`)
        })
        .with(false, () => {
          // repositories is RepositoryId[].
          match(repositories)
            .with([P._, ...P.array()], () => {
              const repoScope =
                repositories.length === 1
                  ? repositories[0]
                  : `the ${repositories.length} selected repositories`
              const localScope =
                repositories.length < sources.length ? ' and Local' : ''
              sentences.push(
                `Only skills from ${repoScope}${localScope} are in scope${unreadableScope}.`,
              )
            })
            .with([], () => undefined)
            .exhaustive()
        })
        .exhaustive()
      // Reassure that source-less local skills the filter hides stay untouched.
      const { localHiddenCount } = summary
      if (localHiddenCount > 0) {
        sentences.push(
          `${localHiddenCount} local ${pluralize(localHiddenCount, 'skill')} hidden by the source filter ${pluralize(localHiddenCount, 'is', 'are')} not affected.`,
        )
      }
      return sentences
    })
    .exhaustive()
}

/**
 * Render the DialogDescription body for the bulk-delete confirm dialog.
 *
 * Source-backed skills are trashed with a 15s undo window; orphan rows remove
 * reviewed dangling symlinks directly and therefore have no undo toast.
 *
 * When the repository filter is active, `sourceSummary` appends a scope clause:
 * which sources the batch is drawn from and how many source-less local skills
 * the filter is hiding (include), or which sources stay untouched (exclude).
 *
 * Extracted out of the JSX so the dialog render stays readable and so the
 * copy stays testable without mounting the full MainContent tree.
 *
 * @param totalCount - Total skills in the pending batch.
 * @param trashCount - Source-backed rows that produce tombstones and undo.
 * @param orphanCleanupCount - Orphan rows cleaned as dangling symlinks only.
 * @param staleDeleteCount - Source/local rows that need a fresh scan before delete.
 * @param orphanRescanCount - Stale orphan rows that need a fresh scan first.
 * @param sourceSummary - Active repo-filter scope snapshot, or null when the
 *   repo filter has nothing to say about the current view.
 * @returns
 * - Trash + undo sentence for source rows, or no-undo cleanup copy for orphan rows.
 * - `+ " Only skills from <repo> are in scope."` when ≥1 repo is in scope.
 * - `+ " N local skills hidden by the source filter are not affected."` when
 *   the filter suppresses source-less local skills.
 * - `+ " Skills from <repo> are excluded and not affected."` when the filter
 *   excludes sources.
 * @example
 * renderBulkDeleteDescription({ totalCount: 3, sourceSummary: null })
 * // => "This moves the skills to the app trash ... from the notification."
 * @example
 * renderBulkDeleteDescription({
 *   totalCount: 2,
 *   sourceSummary: {
 *     mode: 'include',
 *     sources: [repositoryId('vercel-labs/skills')],
 *     localHiddenCount: 1,
 *   },
 * })
 * // => "... from the notification. Only skills from vercel-labs/skills are in
 * //     scope. 1 local skill hidden by the source filter is not affected."
 */
export const renderBulkDeleteDescription = ({
  totalCount,
  trashCount = totalCount,
  orphanCleanupCount = 0,
  staleDeleteCount = 0,
  orphanRescanCount = 0,
  protectedCount = 0,
  sourceSummary,
}: {
  totalCount: number
  trashCount?: number
  orphanCleanupCount?: number
  staleDeleteCount?: number
  orphanRescanCount?: number
  /** Protected skills; the delete skips them. */
  protectedCount?: number
  sourceSummary: SourceFilterSummary | null
}): React.ReactNode => {
  // All selected skills are protected and nothing will be moved — the confirm
  // button is disabled, but the dialog description must still be accurate.
  if (
    protectedCount > 0 &&
    trashCount === 0 &&
    orphanCleanupCount === 0 &&
    staleDeleteCount === 0 &&
    orphanRescanCount === 0
  ) {
    return 'All selected skills are protected and cannot be deleted.'
  }

  const hasBaseTrashCopy =
    orphanCleanupCount === 0 &&
    orphanRescanCount === 0 &&
    staleDeleteCount === 0
  const hasTrashRows = trashCount > 0
  const hasOrphanCleanupRows = orphanCleanupCount > 0
  const hasOnlyOrphanRescan = orphanRescanCount > 0 && staleDeleteCount === 0
  // Bulk delete copy exhaustively covers preflight buckets before scope/rescan details append.
  const base = match({
    hasBaseTrashCopy,
    hasTrashRows,
    hasOrphanCleanupRows,
    hasOnlyOrphanRescan,
  })
    .with({ hasBaseTrashCopy: true }, () => {
      return `This moves the ${pluralize(totalCount, 'skill')} to the app trash and removes every symlink pointing to ${pluralize(totalCount, 'it', 'them')}. You can restore within 15 seconds from the notification.`
    })
    .with(
      { hasTrashRows: true, hasOrphanCleanupRows: false },
      () =>
        `This moves ${trashCount} ${pluralize(trashCount, 'skill')} to the app trash with a 15-second restore window.`,
    )
    .with(
      { hasTrashRows: false, hasOrphanCleanupRows: true },
      () =>
        `This removes reviewed dangling symlinks for ${orphanCleanupCount} orphan ${pluralize(orphanCleanupCount, 'skill')}. The skill files were not found. If they are on a disk that is not connected, connect it first. This cleanup cannot be undone.`,
    )
    .with(
      { hasTrashRows: true, hasOrphanCleanupRows: true },
      () =>
        `This moves ${trashCount} ${pluralize(trashCount, 'skill')} to the app trash with a 15-second restore window and removes reviewed dangling symlinks for ${orphanCleanupCount} orphan ${pluralize(orphanCleanupCount, 'skill')}. Orphan cleanup cannot be undone from the notification.`,
    )
    .with(
      { hasOnlyOrphanRescan: true },
      () => 'No selected orphan skills are cleanup-ready.',
    )
    .with(
      {
        hasBaseTrashCopy: false,
        hasTrashRows: false,
        hasOrphanCleanupRows: false,
        hasOnlyOrphanRescan: false,
      },
      () => 'No selected skills are ready to delete.',
    )
    .exhaustive()

  const scopeSentences: string[] = []
  if (protectedCount > 0) {
    scopeSentences.push(
      `${protectedCount} protected ${pluralize(protectedCount, 'skill')} will be skipped.`,
    )
  }
  if (staleDeleteCount > 0) {
    scopeSentences.push(
      `${staleDeleteCount} selected ${pluralize(staleDeleteCount, 'skill')} ${pluralize(staleDeleteCount, 'needs', 'need')} a rescan before delete because the reviewed filesystem identity is missing.`,
    )
  }
  if (orphanRescanCount > 0) {
    scopeSentences.push(
      `${orphanRescanCount} orphan ${pluralize(orphanRescanCount, 'skill')} ${pluralize(orphanRescanCount, 'needs', 'need')} a rescan before cleanup because the reviewed target identity is missing.`,
    )
  }
  // sourceSummary is SourceFilterSummary | null.
  match(sourceSummary)
    .with(P.nonNullable, (sourceSummary) => {
      scopeSentences.push(...getSourceScopeSentences(sourceSummary))
    })
    .with(null, () => undefined)
    .exhaustive()

  // scopeSentences is string[].
  return match(scopeSentences)
    .with([], () => base)
    .with([P._, ...P.array()], () => `${base} ${scopeSentences.join(' ')}`)
    .exhaustive()
}
