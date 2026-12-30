import { X } from 'lucide-react'
import type React from 'react'
import { match, P } from 'ts-pattern'

import { BackgroundAttribution } from '@/renderer/src/components/background/BackgroundAttribution'
import { resolveDetailPanelContent } from '@/renderer/src/components/layout/detailPanelHelpers'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import { selectIsInspectorOpen } from '@/renderer/src/redux/slices/rendererPreferencesSlice'
import { selectSkill } from '@/renderer/src/redux/slices/skillsSlice'

/**
 * Collapsible Inspector panel (Apple HIG pattern)
 * Routes between:
 * - skill selected → SkillDetail
 * - no skill       → DashboardCanvas (widgets)
 */
export const DetailPanel = function DetailPanel(): React.ReactElement {
  const dispatch = useAppDispatch()
  // While the pane is hidden the modal shows the skill, and one copy is enough.
  const selectedSkill = useAppSelector((state) =>
    // selectIsInspectorOpen(state) is boolean.
    match(selectIsInspectorOpen(state))
      .with(true, () => state.skills.selectedSkill)
      .with(false, () => null)
      .exhaustive(),
  )

  return (
    // `data-inspector-pane` lets the Installed list's ⌘A leave this pane's text to
    // native select-all ({@link isInspectorFocused}).
    <aside
      data-inspector-pane=""
      className="h-full border-l border-border bg-card flex flex-col overflow-hidden"
    >
      <div className="h-8 drag-region shrink-0 flex items-center justify-end pr-2">
        {
          // selectedSkill is Skill | null.
          match(selectedSkill)
            .with(P.nonNullable, () => (
              <button
                type="button"
                onClick={() => dispatch(selectSkill(null))}
                className="no-drag min-h-7 min-w-7 flex items-center justify-center rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                aria-label="Close detail panel"
              >
                <X size={14} />
              </button>
            ))
            .with(null, () => null)
            .exhaustive()
        }
      </div>
      {resolveDetailPanelContent(selectedSkill)}
      {/* Last in flow: the credit takes the window's bottom-right corner without covering footer controls. */}
      <BackgroundAttribution />
    </aside>
  )
}
