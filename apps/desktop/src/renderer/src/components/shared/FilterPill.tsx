import { X } from 'lucide-react'
import type React from 'react'

import { Button } from '@/renderer/src/components/ui/button'
import { cn } from '@/renderer/src/lib/utils'
import { MIN_TOUCH_TARGET_PX } from '@/shared/constants'

const filterPillButtonStyle = {
  minHeight: MIN_TOUCH_TARGET_PX,
} satisfies React.CSSProperties

interface FilterPillProps {
  /**
   * Trailing label content rendered after the static "Showing skills " prefix.
   * Pass JSX so callers can emphasize the filter target (e.g. wrap an agent
   * name in `<strong className="text-primary">`).
   */
  label: React.ReactNode
  /**
   * Short result count such as `61 hidden`. It never truncates; in a narrow
   * pane it stays while the label becomes screen-reader-only text.
   */
  count?: string
  /** Full sentence for the native tooltip, for a label that can truncate. */
  title?: string
  /** Invoked when the user clicks the Clear button. */
  onClear: () => void
  /** Optional `data-testid` for browser-mode assertions. */
  testId?: string
}

/**
 * Horizontal filter indicator bar shown above the skills list when a
 * filter (agent, source repo, …) is active. Displays "Showing skills {label}"
 * with a Clear action that dispatches whatever reset reducer the caller wires.
 *
 * Multiple instances stack vertically — the agent pill and the source-repo
 * pill are orthogonal so both can render at once. The exclusion strip is one
 * pill with a `count`: how many skills the exclusion hides.
 *
 * @example
 *   <FilterPill
 *     label={<>for <strong className="text-primary">{agent.name}</strong></>}
 *     onClear={() => dispatch(selectAgent(null))}
 *     testId="agent-filter-pill"
 *   />
 */
export const FilterPill = function FilterPill({
  label,
  count,
  title,
  onClear,
  testId,
}: FilterPillProps): React.ReactElement {
  return (
    <div
      data-testid={testId}
      className={cn(
        'px-4 py-2 border-b border-border bg-primary/5 flex items-center justify-between gap-3 shrink-0',
        // The label gives way by the pill's own width, which the panes set.
        count !== undefined && '@container',
      )}
    >
      {count === undefined ? (
        <span className="min-w-0 flex-1 truncate text-sm" title={title}>
          Showing skills {label}
        </span>
      ) : (
        <span className="relative flex min-w-0 flex-1 text-sm" title={title}>
          <span className="truncate @max-sm:sr-only">
            Showing skills {label}
          </span>
          <span className="shrink-0 whitespace-pre text-muted-foreground">
            <span className="@max-sm:sr-only"> · </span>
            {count}
          </span>
        </span>
      )}
      <Button
        variant="ghost"
        size="sm"
        onClick={onClear}
        style={filterPillButtonStyle}
        className="shrink-0 px-3"
      >
        <X className="h-3 w-3 mr-1" />
        Clear
      </Button>
    </div>
  )
}
