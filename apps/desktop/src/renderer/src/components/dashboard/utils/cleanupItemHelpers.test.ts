import { describe, expect, test } from 'vitest'

import type { CleanupLink } from '@/renderer/src/components/skills/cleanupLinks'
import { toAbsolutePath, toSkillName, toSymlinkCount } from '@/shared/types'

import { createOrphanCleanupItemId } from './buildSymlinkCleanupPlan'
import type { OrphanCleanupPlanItem } from './buildSymlinkCleanupPlan'
import {
  describeLinkOwners,
  describeRowFailure,
  doesFreshItemMatchReviewedItem,
  isRestOfReviewedItem,
} from './cleanupItemHelpers'

const sourceLink: CleanupLink = {
  agentId: null,
  ownerName: '~/.agents/skills',
  linkPath: toAbsolutePath('/Users/me/.agents/skills/task'),
  targetPath: toAbsolutePath('/Users/me/dev/task'),
}
const cursorLink: CleanupLink = {
  agentId: 'cursor',
  ownerName: 'Cursor',
  linkPath: toAbsolutePath('/Users/me/.cursor/skills/task'),
  targetPath: toAbsolutePath('/Users/me/.agents/skills/task'),
}
const codexLink: CleanupLink = {
  agentId: 'codex',
  ownerName: 'Codex',
  linkPath: toAbsolutePath('/Users/me/.codex/skills/task'),
  targetPath: toAbsolutePath('/Users/me/.agents/skills/task'),
}

/** Build the row of one orphan with these links.
 * @example makeOrphan([sourceLink]).symlinkCount // => 1
 */
function makeOrphan(links: CleanupLink[]): OrphanCleanupPlanItem {
  return {
    id: createOrphanCleanupItemId(toSkillName('task')),
    kind: 'orphan-record',
    skillName: toSkillName('task'),
    links,
    symlinkCount: toSymlinkCount(links.length),
  }
}

describe('Symlink Health rows', () => {
  // protects=the badge of an orphan says where all of its links are; fails_when=the source folder counts as an agent or is left out; no_claim=how the row shows the text
  test.each([
    { links: [sourceLink], text: '~/.agents/skills' },
    { links: [cursorLink], text: '1 agent' },
    { links: [cursorLink, codexLink], text: '2 agents' },
    { links: [sourceLink, cursorLink], text: '1 agent and ~/.agents/skills' },
    {
      links: [sourceLink, cursorLink, codexLink],
      text: '2 agents and ~/.agents/skills',
    },
  ])('names the owners of the links as "$text"', ({ links, text }) => {
    // Act
    const label = describeLinkOwners(links)

    // Assert
    expect(label).toBe(text)
  })

  // protects=Cleanup stops when the disk is not as reviewed; fails_when=a row with a new, a lost or another link passes as the reviewed one; no_claim=the check of the main process
  test.each([
    { change: 'has the same links', links: [sourceLink, cursorLink], ok: true },
    { change: 'lost a link', links: [sourceLink], ok: false },
    {
      change: 'has one more link',
      links: [sourceLink, cursorLink, codexLink],
      ok: false,
    },
    {
      change: 'has a link that leads somewhere else now',
      links: [
        { ...sourceLink, targetPath: toAbsolutePath('/Users/me/other') },
        cursorLink,
      ],
      ok: false,
    },
  ])('before a cleanup, a row that $change matches: $ok', ({ links, ok }) => {
    // Arrange
    const reviewed = makeOrphan([sourceLink, cursorLink])

    // Act
    const isSame = doesFreshItemMatchReviewedItem(reviewed, makeOrphan(links))

    // Assert
    expect(isSame).toBe(ok)
  })

  // protects=a row that lost some links still shows why the rest stayed; fails_when=it counts as changed, or a link the user never saw counts as the rest; no_claim=the text of the reason
  test.each([
    { change: 'kept one of its links', links: [cursorLink], ok: true },
    {
      change: 'has a link the user never saw',
      links: [cursorLink, codexLink],
      ok: false,
    },
  ])(
    'after a cleanup, a row that $change is the rest: $ok',
    ({ links, ok }) => {
      // Arrange
      const reviewed = makeOrphan([sourceLink, cursorLink])

      // Act
      const isRest = isRestOfReviewedItem(reviewed, makeOrphan(links))

      // Assert
      expect(isRest).toBe(ok)
    },
  )

  // protects=a row says why each of its links stayed; fails_when=only the first reason is there, or one reason stands there twice; no_claim=the main process, its own test covers that
  test('names every reason of a row once', () => {
    // Arrange
    const denied = { message: 'Permission denied', code: 'EACCES' }
    const changed = { message: 'The target changed.', code: 'ESTALE' }

    // Act
    const text = describeRowFailure({
      skillName: toSkillName('task'),
      outcome: 'error',
      error: denied,
      failedLinks: [
        { linkPath: sourceLink.linkPath, error: denied },
        { linkPath: cursorLink.linkPath, error: changed },
        { linkPath: codexLink.linkPath, error: denied },
      ],
    })

    // Assert
    expect(text).toBe('Permission denied\nThe target changed.')
  })

  test('after a cleanup, a row that is gone is not the rest', () => {
    // Act
    const isRest = isRestOfReviewedItem(makeOrphan([sourceLink]), undefined)

    // Assert
    expect(isRest).toBe(false)
  })
})
