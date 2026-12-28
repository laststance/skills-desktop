import { describe, expect, test } from 'vitest'

import { repositoryId, toSkillCount } from '@/shared/types'

import { renderBulkDeleteDescription } from './bulkDeleteCopy'

// The base trash + undo sentence the dialog always opens with (plural batch).
const BASE_PLURAL =
  'This moves the skills to the app trash and removes every symlink pointing to them. You can restore within 15 seconds from the notification.'

describe('renderBulkDeleteDescription', () => {
  test('returns the base trash-and-undo copy when no repo filter is active', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 3,
      sourceSummary: null,
    })

    // Assert — no scope clause is appended
    expect(description).toBe(BASE_PLURAL)
  })

  test('singularizes the base copy for a one-skill batch', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 1,
      sourceSummary: null,
    })

    // Assert — "skill"/"it" instead of "skills"/"them"
    expect(description).toBe(
      'This moves the skill to the app trash and removes every symlink pointing to it. You can restore within 15 seconds from the notification.',
    )
  })

  test('describes orphan-only cleanup without promising trash undo', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 2,
      trashCount: 0,
      orphanCleanupCount: 2,
      sourceSummary: null,
    })

    // Assert — orphan cleanup has no tombstone or UndoToast restore path
    expect(description).toBe(
      'This removes reviewed dangling symlinks for 2 orphan skills. Source skill files are already missing, and this cleanup cannot be undone from the notification.',
    )
  })

  test('separates trash undo from orphan cleanup in a mixed delete batch', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 3,
      trashCount: 1,
      orphanCleanupCount: 2,
      sourceSummary: null,
    })

    // Assert — only tombstoned source skills advertise the undo window
    expect(description).toBe(
      'This moves 1 skill to the app trash with a 15-second restore window and removes reviewed dangling symlinks for 2 orphan skills. Orphan cleanup cannot be undone from the notification.',
    )
  })

  test('warns when selected orphan rows require rescan before cleanup', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 1,
      trashCount: 0,
      orphanCleanupCount: 0,
      orphanRescanCount: 1,
      sourceSummary: null,
    })

    // Assert — stale orphan rows are not counted as cleanup-ready
    expect(description).toBe(
      'No selected orphan skills are cleanup-ready. 1 orphan skill needs a rescan before cleanup because the reviewed target identity is missing.',
    )
  })

  test('warns stale source rows with delete rescan copy, not orphan cleanup copy', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 1,
      trashCount: 0,
      staleDeleteCount: 1,
      sourceSummary: null,
    })

    // Assert — missing source/local identity is a delete rescan, not orphan cleanup.
    expect(description).toBe(
      'No selected skills are ready to delete. 1 selected skill needs a rescan before delete because the reviewed filesystem identity is missing.',
    )
  })

  test('keeps stale orphan copy separate from source-trash copy', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 2,
      trashCount: 1,
      orphanCleanupCount: 0,
      orphanRescanCount: 1,
      sourceSummary: null,
    })

    // Assert — only the source row promises trash/undo
    expect(description).toBe(
      'This moves 1 skill to the app trash with a 15-second restore window. 1 orphan skill needs a rescan before cleanup because the reviewed target identity is missing.',
    )
  })

  test('keeps stale source copy separate from orphan rescan copy in a mixed preflight batch', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 3,
      trashCount: 1,
      orphanCleanupCount: 0,
      staleDeleteCount: 1,
      orphanRescanCount: 1,
      sourceSummary: null,
    })

    // Assert — both stale categories are named without collapsing source into orphan.
    expect(description).toBe(
      'This moves 1 skill to the app trash with a 15-second restore window. 1 selected skill needs a rescan before delete because the reviewed filesystem identity is missing. 1 orphan skill needs a rescan before cleanup because the reviewed target identity is missing.',
    )
  })

  test('treats the entire batch as trash-bound when no separate trash count is given', () => {
    // Arrange / Act — omit trashCount so it defaults to totalCount (3)
    const description = renderBulkDeleteDescription({
      totalCount: 3,
      orphanCleanupCount: 2,
      sourceSummary: null,
    })

    // Assert — the "3 skills" count is the defaulted trashCount, not the 2 orphans
    expect(description).toBe(
      'This moves 3 skills to the app trash with a 15-second restore window and removes reviewed dangling symlinks for 2 orphan skills. Orphan cleanup cannot be undone from the notification.',
    )
  })

  test('names the single in-scope repository', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 2,
      sourceSummary: {
        mode: 'include',
        sources: [repositoryId('vercel-labs/skills')],
        localHiddenCount: toSkillCount(0),
      },
    })

    // Assert — the one repo is named verbatim
    expect(description).toBe(
      `${BASE_PLURAL} Only skills from vercel-labs/skills are in scope.`,
    )
  })

  test('spells a long repository in full, not the truncated trigger label', () => {
    // Arrange — a slug past the 28-char trigger-truncation threshold
    const longRepo = repositoryId(
      'very-long-owner-name/extremely-long-repository',
    )

    // Act
    const description = renderBulkDeleteDescription({
      totalCount: 2,
      sourceSummary: {
        mode: 'include',
        sources: [longRepo],
        localHiddenCount: toSkillCount(0),
      },
    })

    // Assert — the destructive confirm shows the exact source, no middle ellipsis
    expect(description).toBe(
      `${BASE_PLURAL} Only skills from very-long-owner-name/extremely-long-repository are in scope.`,
    )
  })

  test('summarizes multiple in-scope repositories by count', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 2,
      sourceSummary: {
        mode: 'include',
        sources: [
          repositoryId('vercel-labs/skills'),
          repositoryId('pbakaus/impeccable'),
        ],
        localHiddenCount: toSkillCount(0),
      },
    })

    // Assert — repos collapse to a count rather than a long list
    expect(description).toBe(
      `${BASE_PLURAL} Only skills from the 2 selected repositories are in scope.`,
    )
  })

  test('notes that hidden local skills are not affected (plural)', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 2,
      sourceSummary: {
        mode: 'include',
        sources: [],
        localHiddenCount: toSkillCount(2),
      },
    })

    // Assert — reassures the user the suppressed locals stay untouched
    expect(description).toBe(
      `${BASE_PLURAL} 2 local skills hidden by the source filter are not affected.`,
    )
  })

  test('singularizes the hidden-locals note for a single local skill', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 2,
      sourceSummary: {
        mode: 'include',
        sources: [],
        localHiddenCount: toSkillCount(1),
      },
    })

    // Assert — "1 local skill … is not affected"
    expect(description).toBe(
      `${BASE_PLURAL} 1 local skill hidden by the source filter is not affected.`,
    )
  })

  test('appends both the repo scope and the hidden-locals note', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 2,
      sourceSummary: {
        mode: 'include',
        sources: [repositoryId('vercel-labs/skills')],
        localHiddenCount: toSkillCount(1),
      },
    })

    // Assert — scope sentence first, then the hidden-locals reassurance
    expect(description).toBe(
      `${BASE_PLURAL} Only skills from vercel-labs/skills are in scope. 1 local skill hidden by the source filter is not affected.`,
    )
  })

  test('falls back to the base copy when the summary carries neither repos nor hidden locals', () => {
    // Defensive branch: a non-null summary with empty scope must not append a
    // dangling space or empty sentence.
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 2,
      sourceSummary: {
        mode: 'include',
        sources: [],
        localHiddenCount: toSkillCount(0),
      },
    })

    // Assert
    expect(description).toBe(BASE_PLURAL)
  })

  test('names Local beside the repository when both are the scope', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 2,
      sourceSummary: {
        mode: 'include',
        sources: ['Local', repositoryId('vercel-labs/skills')],
        localHiddenCount: toSkillCount(0),
      },
    })

    // Assert
    expect(description).toBe(
      `${BASE_PLURAL} Only skills from vercel-labs/skills and Local are in scope.`,
    )
  })

  test('counts the repositories and still names Local when several are the scope', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 2,
      sourceSummary: {
        mode: 'include',
        sources: [
          repositoryId('vercel-labs/skills'),
          'Local',
          repositoryId('pbakaus/impeccable'),
        ],
        localHiddenCount: toSkillCount(0),
      },
    })

    // Assert
    expect(description).toBe(
      `${BASE_PLURAL} Only skills from the 2 selected repositories and Local are in scope.`,
    )
  })

  test('says only Local skills are in scope when Local is the only included source', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 2,
      sourceSummary: {
        mode: 'include',
        sources: ['Local'],
        localHiddenCount: toSkillCount(0),
      },
    })

    // Assert
    expect(description).toBe(`${BASE_PLURAL} Only Local skills are in scope.`)
  })

  test('does not promise a Local-only delete while the lock file cannot be read', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 2,
      sourceSummary: {
        mode: 'include',
        sources: ['Local'],
        localHiddenCount: toSkillCount(0),
        hasUnreadableSource: true,
      },
    })

    // Assert
    expect(description).toBe(
      `${BASE_PLURAL} Only Local skills are in scope. Some skill lock records cannot be read, so skills from a repository can count as Local too.`,
    )
  })

  test('does not promise that an excluded repository is untouched while a record cannot be read', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 2,
      sourceSummary: {
        mode: 'exclude',
        sources: [repositoryId('vercel-labs/skills')],
        hasUnreadableSource: true,
      },
    })

    // Assert
    expect(description).toBe(
      `${BASE_PLURAL} Skills from vercel-labs/skills are excluded and not affected. Some skill lock records cannot be read, so skills from a repository can count as Local too.`,
    )
  })

  test('says the excluded sources are not affected instead of calling them the scope', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 2,
      sourceSummary: {
        mode: 'exclude',
        sources: [repositoryId('mattpocock/skills'), 'Local'],
      },
    })

    // Assert
    expect(description).toBe(
      `${BASE_PLURAL} Skills from mattpocock/skills and Local are excluded and not affected.`,
    )
  })

  test('says Local skills are excluded when Local is the only excluded source', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 2,
      sourceSummary: { mode: 'exclude', sources: ['Local'] },
    })

    // Assert
    expect(description).toBe(
      `${BASE_PLURAL} Local skills are excluded and not affected.`,
    )
  })

  test('counts the excluded repositories above three sources', () => {
    // Arrange
    const fourRepositories = [
      repositoryId('a/one'),
      repositoryId('b/two'),
      repositoryId('c/three'),
      repositoryId('d/four'),
    ]

    // Act
    const withoutLocal = renderBulkDeleteDescription({
      totalCount: 2,
      sourceSummary: { mode: 'exclude', sources: fourRepositories },
    })
    const withLocal = renderBulkDeleteDescription({
      totalCount: 2,
      sourceSummary: {
        mode: 'exclude',
        sources: ['Local', ...fourRepositories],
      },
    })

    // Assert
    expect(withoutLocal).toBe(
      `${BASE_PLURAL} Skills from the 4 excluded repositories are not affected.`,
    )
    expect(withLocal).toBe(
      `${BASE_PLURAL} Skills from the 4 excluded repositories and Local are not affected.`,
    )
  })

  test('appends a singular "protected skill will be skipped" sentence when one skill is locked', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 3,
      protectedCount: 1,
      sourceSummary: null,
    })

    // Assert — "skill" singular, not "skills"
    expect(description).toBe(
      `${BASE_PLURAL} 1 protected skill will be skipped.`,
    )
  })

  test('appends a plural "protected skills will be skipped" sentence when multiple skills are locked', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 5,
      protectedCount: 2,
      sourceSummary: null,
    })

    // Assert — "skills" plural
    expect(description).toBe(
      `${BASE_PLURAL} 2 protected skills will be skipped.`,
    )
  })

  test('omits the protected-skills sentence when protectedCount is zero', () => {
    // Arrange / Act
    const description = renderBulkDeleteDescription({
      totalCount: 3,
      protectedCount: 0,
      sourceSummary: null,
    })

    // Assert — zero protected skills → no extra sentence
    expect(description).toBe(BASE_PLURAL)
  })

  test('returns the all-protected message when every selected skill is locked and nothing will be deleted', () => {
    // Arrange — trashCount=0 and all other counts=0 means the confirm button is
    // disabled, but the dialog description must still explain why.
    const description = renderBulkDeleteDescription({
      totalCount: 2,
      trashCount: 0,
      orphanCleanupCount: 0,
      staleDeleteCount: 0,
      orphanRescanCount: 0,
      protectedCount: 2,
      sourceSummary: null,
    })

    // Assert — early guard replaces the "moves to trash" copy entirely
    expect(description).toBe(
      'All selected skills are protected and cannot be deleted.',
    )
  })
})
