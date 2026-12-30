import type React from 'react'
import { match, P } from 'ts-pattern'

import { DashboardCanvas } from '@/renderer/src/components/dashboard/DashboardCanvas'
import { SkillDetail } from '@/renderer/src/components/skills/SkillDetail'
import type { Skill } from '@/shared/types'

/**
 * Pick which Inspector panel the DetailPanel renders for the current selection.
 *
 * Extracted out of the JSX so the routing decision is unit-testable without React
 * Testing Library (per the src/renderer .coderabbit.yaml guideline).
 *
 * @param selectedSkill - The currently selected skill, or `null` when none is selected.
 * @returns
 * - a selected skill → `<SkillDetail skill={selectedSkill} />`
 * - no skill → `<DashboardCanvas />`
 * @example
 * resolveDetailPanelContent(skill) // => <SkillDetail skill={skill} />
 * resolveDetailPanelContent(null)  // => <DashboardCanvas />
 */
export function resolveDetailPanelContent(
  selectedSkill: Skill | null,
): React.ReactElement {
  // selectedSkill is Skill | null.
  return match(selectedSkill)
    .with(P.nonNullable, (selectedSkill) => (
      <SkillDetail skill={selectedSkill} />
    ))
    .with(null, () => <DashboardCanvas />)
    .exhaustive()
}
