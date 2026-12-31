import { describe, expect, test } from 'vitest'

import type { SymlinkInfo } from '@/shared/types'
import { toAbsolutePath } from '@/shared/types'

import { listCleanupLinks } from './cleanupLinks'

const cursorLink: SymlinkInfo = {
  agentId: 'cursor',
  agentName: 'Cursor',
  status: 'broken',
  linkPath: toAbsolutePath('/Users/me/.cursor/skills/task'),
  targetPath: toAbsolutePath('/Users/me/.agents/skills/task'),
  isLocal: false,
}

describe('links that a cleanup offers', () => {
  // protects=no cleanup offers a link that Restore needs; fails_when=the link is in the list, and every try to clean it fails; no_claim=how the scan finds such a link
  test('leaves out a broken link that waits for a missing protected skill', () => {
    // Arrange
    const codexLink: SymlinkInfo = {
      ...cursorLink,
      agentId: 'codex',
      agentName: 'Codex',
      linkPath: toAbsolutePath('/Users/me/.codex/skills/task'),
      waitsForRestore: true,
    }

    // Act
    const links = listCleanupLinks({ symlinks: [cursorLink, codexLink] })

    // Assert
    expect(links.map(({ linkPath }) => linkPath)).toEqual([
      '/Users/me/.cursor/skills/task',
    ])
  })
})
