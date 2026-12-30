import { ChevronsDownUp } from 'lucide-react'
import type React from 'react'
import { match } from 'ts-pattern'

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/renderer/src/components/ui/tooltip'
import { cn } from '@/renderer/src/lib/utils'

/**
 * Closes every open skill of the Tree. {@link MainContent} shows it at the start
 * of the view strip in Tree only, because List has nothing to close.
 * @param props.hasOpenSkill - False while no skill is open; a click then does nothing.
 * @param props.onCollapse - Closes the skills.
 * @returns A 24px icon button with a tooltip.
 * @example <CollapseAllButton hasOpenSkill={treeExpanded} onCollapse={collapse} />
 */
export const CollapseAllButton = function CollapseAllButton({
  hasOpenSkill,
  onCollapse,
}: {
  hasOpenSkill: boolean
  onCollapse: () => void
}): React.ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label="Collapse all skills"
          // Not `disabled`: hover and focus must still open the tooltip, and a
          // click must not take the focus away from the button.
          aria-disabled={!hasOpenSkill}
          className={cn(
            'flex size-6 items-center justify-center rounded-sm text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            // hasOpenSkill is boolean.
            match(hasOpenSkill)
              .with(true, () => 'hover:bg-foreground/10 hover:text-foreground')
              .with(false, () => 'cursor-not-allowed')
              .exhaustive(),
          )}
          onClick={() => {
            // hasOpenSkill is boolean.
            match(hasOpenSkill)
              .with(true, () => {
                onCollapse()
              })
              .with(false, () => undefined)
              .exhaustive()
          }}
        >
          {/* Faint here and not on the button, which would fade its focus ring too. */}
          <ChevronsDownUp
            className={cn('size-3.5', !hasOpenSkill && 'opacity-30')}
          />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">Collapse all</TooltipContent>
    </Tooltip>
  )
}
