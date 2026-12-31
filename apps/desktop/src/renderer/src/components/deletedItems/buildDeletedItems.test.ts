import { describe, expect, test } from 'vitest'

import type { DeletedItems } from '@/renderer/src/redux/slices/uiSlice'
import {
  toAbsolutePath,
  toIsoTimestamp,
  toSkillName,
  tombstoneId,
} from '@/shared/types'
import type {
  BulkDeleteItemResult,
  RemoveAllFromAgentResult,
  RemovedEntry,
} from '@/shared/types'

import {
  buildDeletedAgentFolders,
  buildDeletedEmptyFolders,
  buildDeletedSkills,
  buildUnlinkedSkills,
  describeDeletedItems,
  filterDeletedItems,
  getGroupOutcome,
} from './buildDeletedItems'

const link = (path: string): RemovedEntry => ({
  path: toAbsolutePath(path),
  kind: 'symlink',
})
const folder = (path: string): RemovedEntry => ({
  path: toAbsolutePath(path),
  kind: 'folder',
})

const ALPHA_ID = tombstoneId('1729180800000-alpha-a1b2c3d4')
const BETA_ID = tombstoneId('1729180800000-beta-e5f6a7b8')

/**
 * Two deleted skills with one link each, before any Undo.
 * @returns A list with 2 folders and 2 symlinks.
 * @example const deletedItems = deletedAlphaAndBeta()
 */
function deletedAlphaAndBeta(): DeletedItems {
  return buildDeletedSkills({
    items: [
      {
        skillName: toSkillName('alpha'),
        outcome: 'deleted',
        tombstoneId: ALPHA_ID,
        removed: [
          folder('/Users/me/.agents/skills/alpha'),
          link('/Users/me/.cursor/skills/alpha'),
        ],
      },
      {
        skillName: toSkillName('beta'),
        outcome: 'deleted',
        tombstoneId: BETA_ID,
        removed: [
          folder('/Users/me/.agents/skills/beta'),
          link('/Users/me/.cursor/skills/beta'),
        ],
      },
    ],
    reviewedPaths: new Map(),
    kept: [],
    undo: {
      toastId: 'bulk-delete-1',
      expiresAt: toIsoTimestamp('2026-12-29T12:00:15.000Z'),
    },
  })!
}

describe('deleted agent folders', () => {
  test('counts what is gone, says where it is and lists folders before links', () => {
    // Arrange
    const codex: RemoveAllFromAgentResult = {
      removed: [
        link('/Users/me/.codex/skills/alpha'),
        {
          path: toAbsolutePath('/Users/me/.codex/skills/.DS_Store'),
          kind: 'file',
        },
        folder('/Users/me/.codex/skills/my-draft'),
      ],
      kept: [toAbsolutePath('/Users/me/.codex/skills/locked')],
      failed: [],
    }
    const cline: RemoveAllFromAgentResult = {
      removed: [link('/Users/me/.cline/skills/alpha')],
      kept: [],
      failed: [],
      trashName: 'skills.trash-3f2a91c4',
    }

    // Act
    const deletedItems = buildDeletedAgentFolders(
      [
        {
          agentName: 'Codex',
          agentPath: toAbsolutePath('/Users/me/.codex/skills'),
          result: codex,
        },
        {
          agentName: 'Cline',
          agentPath: toAbsolutePath('/Users/me/.cline/skills'),
          result: cline,
        },
      ],
      [],
      true,
    )

    // Assert
    expect(deletedItems).toEqual({
      title: 'Deleted 4 items',
      summary:
        'From 2 hidden agents: 1 folder, 1 file, and 2 symlinks. They are now in the macOS Trash.',
      groups: [
        {
          label: 'Codex',
          folderPath: '/Users/me/.codex/skills',
          note: 'In Trash, each name ends with .trash-<id>',
          entries: [
            { path: '/Users/me/.codex/skills/my-draft', kind: 'folder' },
            { path: '/Users/me/.codex/skills/.DS_Store', kind: 'file' },
            { path: '/Users/me/.codex/skills/alpha', kind: 'symlink' },
          ],
        },
        {
          label: 'Cline',
          folderPath: '/Users/me/.cline/skills',
          note: 'In Trash as skills.trash-3f2a91c4',
          entries: [{ path: '/Users/me/.cline/skills/alpha', kind: 'symlink' }],
        },
      ],
      kept: ['/Users/me/.codex/skills/locked'],
      notDeleted: [],
      undo: null,
      restored: null,
    })
  })

  test('names one agent instead of counting hidden agents, and lists what stayed with its reason', () => {
    // Act
    const deletedItems = buildDeletedAgentFolders(
      [
        {
          agentName: 'Codex',
          agentPath: toAbsolutePath('/Users/me/.codex/skills'),
          result: {
            removed: [folder('/Users/me/.codex/skills/a')],
            kept: [],
            failed: [
              {
                path: toAbsolutePath('/Users/me/.codex/skills/b'),
                message: 'Trash is full',
              },
            ],
          },
        },
      ],
      [],
      false,
    )

    // Assert
    expect(deletedItems?.summary).toBe(
      'From Codex: 1 folder. It is now in the macOS Trash.',
    )
    expect(deletedItems?.notDeleted).toEqual([
      { label: '/Users/me/.codex/skills/b', message: 'Trash is full' },
    ])
  })

  test('has nothing to open when no path was removed', () => {
    // Act
    const deletedItems = buildDeletedAgentFolders(
      [
        {
          agentName: 'Codex',
          agentPath: toAbsolutePath('/Users/me/.codex/skills'),
          result: {
            removed: [],
            kept: [toAbsolutePath('/Users/me/.codex/skills/locked')],
            failed: [],
          },
        },
      ],
      [],
      true,
    )

    // Assert
    expect(deletedItems).toBeNull()
  })
})

test('lists empty agent folders and the name they have in the Trash', () => {
  // Act
  const deletedItems = buildDeletedEmptyFolders(
    [toAbsolutePath('/Users/me/.warp'), toAbsolutePath('/Users/me/.cline')],
    [{ label: '/Users/me/.roo', message: 'no longer eligible; skipped' }],
  )

  // Assert
  expect(deletedItems).toMatchObject({
    title: 'Deleted 2 empty agent folders',
    summary:
      'They are now in the macOS Trash. Each name there ends with .cleanup-<id>.',
    groups: [
      {
        label: '',
        entries: [
          { path: '/Users/me/.cline', kind: 'folder' },
          { path: '/Users/me/.warp', kind: 'folder' },
        ],
      },
    ],
    notDeleted: [{ label: '/Users/me/.roo' }],
  })
})

test('lists only links the app unlinked, and treats a protected link as kept', () => {
  // Arrange
  const paths = ['gone', 'removed', 'protected', 'failed'].map((name) =>
    toAbsolutePath(`/Users/me/.cursor/skills/${name}`),
  )

  // Act
  const deletedItems = buildUnlinkedSkills('Cursor', paths, {
    items: [
      { skillName: toSkillName('gone'), outcome: 'already-missing' },
      { skillName: toSkillName('removed'), outcome: 'unlinked' },
      {
        skillName: toSkillName('protected'),
        outcome: 'error',
        error: { message: 'Skill is protected', code: 'EPROTECTED' },
      },
      {
        skillName: toSkillName('failed'),
        outcome: 'error',
        error: { message: 'EACCES' },
      },
    ],
  })

  // Assert
  expect(deletedItems).toMatchObject({
    title: 'Unlinked 1 skill from Cursor',
    summary: '1 symlink removed. The skill itself was not touched.',
    groups: [
      {
        label: '',
        entries: [
          { path: '/Users/me/.cursor/skills/removed', kind: 'symlink' },
        ],
      },
    ],
    kept: ['/Users/me/.cursor/skills/protected'],
    notDeleted: [
      { label: '/Users/me/.cursor/skills/failed', message: 'EACCES' },
    ],
    undo: null,
  })
})

describe('deleted skills', () => {
  const orphan: BulkDeleteItemResult = {
    skillName: toSkillName('abandoned'),
    outcome: 'orphan-cleared',
    removed: [link('/Users/me/.codex/skills/abandoned')],
  }

  test('puts orphan symlinks in their own group, because Undo cannot bring them back', () => {
    // Act
    const deletedItems = buildDeletedSkills({
      items: [
        {
          skillName: toSkillName('alpha'),
          outcome: 'deleted',
          tombstoneId: ALPHA_ID,
          removed: [folder('/Users/me/.agents/skills/alpha')],
        },
        orphan,
        {
          skillName: toSkillName('beta'),
          outcome: 'error',
          error: { message: 'Permission denied', code: 'EACCES' },
        },
        {
          skillName: toSkillName('stale'),
          outcome: 'error',
          error: { message: 'Rescan before delete.', code: 'ESTALE' },
        },
      ],
      reviewedPaths: new Map([
        ['beta', [toAbsolutePath('/Users/me/.agents/skills/beta')]],
      ]),
      kept: [toAbsolutePath('/Users/me/.agents/skills/locked')],
      undo: {
        toastId: 'bulk-delete-1',
        expiresAt: toIsoTimestamp('2026-12-29T12:00:15.000Z'),
      },
    })

    // Assert
    expect(deletedItems).toMatchObject({
      title: 'Deleted 1 skill',
      summary: '1 folder.',
      groups: [
        { label: 'alpha', tombstoneId: ALPHA_ID },
        {
          label: 'Orphan symlinks',
          note: 'Cannot be undone',
          entries: [
            { path: '/Users/me/.codex/skills/abandoned', kind: 'symlink' },
          ],
        },
      ],
      kept: ['/Users/me/.agents/skills/locked'],
      notDeleted: [
        {
          label: '/Users/me/.agents/skills/beta',
          message: 'Permission denied',
        },
        // No reviewed folder is known for this one, so its name has to do.
        { label: 'stale', message: 'Rescan before delete.' },
      ],
      undo: { toastId: 'bulk-delete-1' },
    })
  })

  // protects=the list names the real reason for each link, and only a protected one is listed as kept; fails_when=the first reason stands for all links; no_claim=a row that was refused before any link was tried
  test('gives each link of a partly cleaned orphan its own reason', () => {
    // Arrange
    const sourceLink = toAbsolutePath('/Users/me/.agents/skills/abandoned')
    const codexLink = toAbsolutePath('/Users/me/.codex/skills/abandoned')
    const cursorLink = toAbsolutePath('/Users/me/.cursor/skills/abandoned')
    const isProtected = {
      message: 'abandoned is protected',
      code: 'EPROTECTED',
    }

    // Act
    const deletedItems = buildDeletedSkills({
      items: [
        {
          skillName: toSkillName('abandoned'),
          outcome: 'error',
          removed: [link('/Users/me/.cursor/skills/abandoned')],
          error: isProtected,
          failedLinks: [
            { linkPath: sourceLink, error: isProtected },
            // Claude Code and Codex can share one folder, so one link has two owners.
            {
              linkPath: codexLink,
              error: { message: 'Permission denied', code: 'EACCES' },
            },
            {
              linkPath: codexLink,
              error: { message: 'Permission denied', code: 'EACCES' },
            },
          ],
        },
      ],
      reviewedPaths: new Map([
        ['abandoned', [sourceLink, codexLink, cursorLink]],
      ]),
      kept: [],
      undo: null,
    })

    // Assert
    expect(deletedItems?.kept).toEqual(['/Users/me/.agents/skills/abandoned'])
    expect(deletedItems?.notDeleted).toEqual([
      {
        label: '/Users/me/.codex/skills/abandoned',
        message: 'Permission denied',
      },
    ])
  })

  test('offers no Undo when only orphan symlinks were cleaned up', () => {
    // Act
    const deletedItems = buildDeletedSkills({
      items: [orphan],
      reviewedPaths: new Map(),
      kept: [],
      undo: null,
    })

    // Assert
    expect(deletedItems).toMatchObject({
      title: 'Cleaned up 1 orphan symlink',
      summary: '1 broken symlink removed. This cannot be undone.',
      undo: null,
    })
  })
})

describe('title and summary of a skill delete', () => {
  test('promises Undo only while the countdown runs', () => {
    // Arrange
    const deletedItems = deletedAlphaAndBeta()

    // Act / Assert
    expect(describeDeletedItems(deletedItems, false)).toEqual({
      title: 'Deleted 2 skills',
      summary:
        '2 folders and 2 symlinks. You can undo this until the countdown ends.',
      tone: 'deleted',
    })
    expect(describeDeletedItems(deletedItems, true).summary).toBe(
      'Undo expired. This app can no longer restore these skills, and they are not in the macOS Trash.',
    )
  })

  test('speaks of one skill when only one was deleted', () => {
    // Arrange
    const both = deletedAlphaAndBeta()
    const deletedItems: DeletedItems = {
      ...both,
      title: 'Deleted 1 skill',
      groups: both.groups.slice(0, 1),
    }

    // Act
    const { summary } = describeDeletedItems(deletedItems, true)

    // Assert
    expect(summary).toBe(
      'Undo expired. This app can no longer restore this skill, and it is not in the macOS Trash.',
    )
  })

  test.each<{
    scenario: string
    alpha: NonNullable<DeletedItems['restored']>[number]['result']
    beta: NonNullable<DeletedItems['restored']>[number]['result']
    expected: ReturnType<typeof describeDeletedItems>
  }>([
    {
      scenario: 'everything is back',
      alpha: { outcome: 'restored', notRestored: [] },
      beta: { outcome: 'restored', notRestored: [] },
      expected: {
        title: 'Restored 2 skills',
        summary: '2 folders and 2 symlinks are back in place.',
        tone: 'restored',
      },
    },
    {
      scenario: 'only a link is missing',
      alpha: {
        outcome: 'restored',
        notRestored: [
          {
            path: toAbsolutePath('/Users/me/.cursor/skills/alpha'),
            message: 'Something else is at this path now',
          },
        ],
      },
      beta: { outcome: 'restored', notRestored: [] },
      expected: {
        title: 'Restored 2 skills',
        summary: '1 symlink did not come back.',
        tone: 'restored',
      },
    },
    {
      scenario: 'one skill and a link of the other are missing',
      alpha: {
        outcome: 'restored',
        notRestored: [
          {
            path: toAbsolutePath('/Users/me/.cursor/skills/alpha'),
            message: 'Something else is at this path now',
          },
        ],
      },
      beta: { outcome: 'error', error: { message: 'The undo time is over' } },
      expected: {
        title: 'Restored 1 of 2 skills',
        summary: '1 skill and 1 symlink did not come back.',
        tone: 'deleted',
      },
    },
    {
      scenario: 'nothing is back',
      alpha: { outcome: 'error', error: { message: 'The undo time is over' } },
      beta: { outcome: 'error', error: { message: 'The undo time is over' } },
      expected: {
        title: 'Could not restore 2 skills',
        summary: '2 skills did not come back.',
        tone: 'deleted',
      },
    },
  ])(
    'says what is missing after Undo when $scenario',
    ({ alpha, beta, expected }) => {
      // Arrange
      const deletedItems: DeletedItems = {
        ...deletedAlphaAndBeta(),
        restored: [
          { tombstoneId: ALPHA_ID, result: alpha },
          { tombstoneId: BETA_ID, result: beta },
        ],
      }

      // Act
      const headline = describeDeletedItems(deletedItems, false)

      // Assert
      expect(headline).toEqual(expected)
    },
  )
})

describe('filter of the list', () => {
  const deletedItems: DeletedItems = {
    ...deletedAlphaAndBeta(),
    kept: [toAbsolutePath('/Users/me/.cursor/skills/locked')],
    notDeleted: [
      { label: '/Users/me/.codex/skills/stuck', message: 'Trash is full' },
    ],
  }

  test('copies exactly the red paths it shows, and never a kept or failed one', () => {
    // Act
    const filtered = filterDeletedItems(deletedItems, '  .CURSOR ')

    // Assert
    expect(filtered.paths).toEqual([
      '/Users/me/.cursor/skills/alpha',
      '/Users/me/.cursor/skills/beta',
    ])
    expect(filtered.groups.map(({ group }) => group.label)).toEqual([
      'alpha',
      'beta',
    ])
    expect(filtered.kept).toEqual(['/Users/me/.cursor/skills/locked'])
    expect(filtered.notDeleted).toEqual([])
    expect(filtered.isEmpty).toBe(false)
  })

  test('drops a group without a match, and is empty only when no section has one', () => {
    // Act
    const beta = filterDeletedItems(deletedItems, 'beta')
    const stuck = filterDeletedItems(deletedItems, 'stuck')
    const nothing = filterDeletedItems(deletedItems, 'no-such-skill')

    // Assert
    expect(beta.groups.map(({ group }) => group.label)).toEqual(['beta'])
    expect(stuck).toMatchObject({ paths: [], isEmpty: false })
    expect(nothing.isEmpty).toBe(true)
  })
})

test('after Undo, names what is back, gives a lone link its reason, and gives a failed skill one reason for all rows', () => {
  // Arrange
  const deletedItems: DeletedItems = {
    ...deletedAlphaAndBeta(),
    restored: [
      {
        tombstoneId: ALPHA_ID,
        result: {
          outcome: 'restored',
          notRestored: [
            {
              path: toAbsolutePath('/Users/me/.cursor/skills/alpha'),
              message: 'Something else is at this path now',
            },
          ],
        },
      },
      {
        tombstoneId: BETA_ID,
        result: {
          outcome: 'error',
          error: { message: 'A skill already exists at the original path' },
        },
      },
    ],
  }
  const orphanGroup = {
    label: 'Orphan symlinks',
    entries: [link('/Users/me/.codex/skills/abandoned')],
  }

  // Act
  const [alpha, beta] = deletedItems.groups.map((group) =>
    getGroupOutcome(deletedItems, group),
  )
  const orphan = getGroupOutcome(deletedItems, orphanGroup)

  // Assert
  expect(alpha).toEqual({
    restoredPaths: new Set(['/Users/me/.agents/skills/alpha']),
    reasons: new Map([
      ['/Users/me/.cursor/skills/alpha', 'Something else is at this path now'],
    ]),
  })
  expect(beta).toEqual({
    failure: 'A skill already exists at the original path',
    restoredPaths: new Set(),
    reasons: new Map(),
  })
  // Undo never reaches an orphan symlink, so its row simply stays deleted.
  expect(orphan).toEqual({ restoredPaths: new Set(), reasons: new Map() })
})
