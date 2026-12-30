import type React from 'react'
import { Separator, type SeparatorProps } from 'react-resizable-panels'
import { match } from 'ts-pattern'

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/renderer/src/components/ui/tooltip'
import { cn } from '@/renderer/src/lib/utils'

/**
 * The edge between two panes. It shows a line under the pointer, while dragging
 * and with the keyboard focus, and its tooltip names the double-click, which
 * nobody finds otherwise. {@link App} puts one on each side of the list.
 * @param props.disabled - True while there is nothing to resize; it is then 0px wide.
 * @param props.aria-label - What the edge resizes, for screen readers.
 * @param props - All other props of the library's `Separator`.
 * @returns A separator over the first 8px of the pane on its right. It takes no space.
 * @example
 * <ResizeSeparator aria-label="Resize sidebar" disableDoubleClick onDoubleClick={reset} />
 */
export const ResizeSeparator = function ResizeSeparator({
  disabled = false,
  ...props
}: Omit<SeparatorProps, 'className' | 'children'> & {
  'aria-label': string
}): React.ReactElement {
  return (
    <Separator
      // Both panes on the right start with a strip that moves the window;
      // `no-drag` keeps the edge usable there.
      className={cn(
        'group/edge no-drag relative z-10 outline-none',
        // disabled is boolean.
        match(disabled)
          .with(true, () => 'w-0')
          .with(false, () => '-mr-2 w-2 cursor-col-resize')
          .exhaustive(),
      )}
      disabled={disabled}
      {...props}
    >
      {
        // disabled is boolean.
        match(disabled)
          .with(false, () => (
            <>
              <Tooltip>
                {/* The separator has no `ref` for the trigger, so a child fills it. */}
                <TooltipTrigger asChild>
                  <div className="absolute inset-0" />
                </TooltipTrigger>
                <TooltipContent side="right">
                  Drag to resize, double-click to reset
                </TooltipContent>
              </Tooltip>
              <div
                data-edge-line
                className="pointer-events-none absolute inset-y-0 -left-px w-0.5 transition-colors group-hover/edge:bg-primary/50 group-focus-visible/edge:bg-ring group-data-[separator=active]/edge:bg-primary"
              />
            </>
          ))
          .with(true, () => null)
          .exhaustive()
      }
    </Separator>
  )
}
