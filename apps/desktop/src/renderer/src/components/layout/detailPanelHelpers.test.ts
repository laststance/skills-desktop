import { describe, expect, test } from 'vitest'

import { DashboardCanvas } from '@/renderer/src/components/dashboard/DashboardCanvas'
import { resolveDetailPanelContent } from '@/renderer/src/components/layout/detailPanelHelpers'
import { SkillDetail } from '@/renderer/src/components/skills/SkillDetail'
import type { Skill } from '@/shared/types'
import { toAbsolutePath, toSkillName, toSymlinkCount } from '@/shared/types'

// Minimal selected skill — only its identity is threaded through, never read here.
const SELECTED_SKILL: Skill = {
  name: toSkillName('foo'),
  description: 'foo skill',
  path: toAbsolutePath('/u/me/.agents/skills/foo'),
  symlinkCount: toSymlinkCount(0),
  symlinks: [],
  isSource: true,
  isOrphan: false,
}

describe('resolveDetailPanelContent', () => {
  test('shows the selected skill detail when a skill is selected', () => {
    // Arrange / Act
    const content = resolveDetailPanelContent(SELECTED_SKILL)

    // Assert — routes to SkillDetail and threads the exact selected skill through
    expect(content.type).toBe(SkillDetail)
    expect(content).toMatchObject({ props: { skill: SELECTED_SKILL } })
  })

  test('shows the dashboard canvas when no skill is selected', () => {
    // Arrange / Act
    const content = resolveDetailPanelContent(null)

    // Assert
    expect(content.type).toBe(DashboardCanvas)
  })
})
