import { PanelRightClose, PanelRightOpen } from 'lucide-react'
import type React from 'react'
import { match } from 'ts-pattern'

import { Button } from '@/renderer/src/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/renderer/src/components/ui/tooltip'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  selectIsInspectorOpen,
  setInspectorOpen,
} from '@/renderer/src/redux/slices/rendererPreferencesSlice'

/** Lets {@link useInspectorPanel} hand over the focus that a closing Inspector had. */
export const INSPECTOR_TOGGLE_ID = 'inspector-toggle'

/**
 * Shows or hides the Inspector. It sits in the main pane, not in the Inspector,
 * so it is in the same place in both states and keeps the keyboard focus.
 * {@link MainContent} renders it beside the List/Tree switch.
 * @returns A 28px icon button whose name says what a click does.
 * @example <InspectorToggle />
 */
export const InspectorToggle = function InspectorToggle(): React.ReactElement {
  const dispatch = useAppDispatch()
  const isOpen = useAppSelector(selectIsInspectorOpen)
  // isOpen is boolean.
  const label = match(isOpen)
    .with(true, () => 'Hide Inspector')
    .with(false, () => 'Show Inspector')
    .exhaustive()
  // isOpen is boolean.
  const Icon = match(isOpen)
    .with(true, () => PanelRightClose)
    .with(false, () => PanelRightOpen)
    .exhaustive()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          id={INSPECTOR_TOGGLE_ID}
          variant="ghost"
          size="icon"
          aria-label={label}
          aria-keyshortcuts="Control+Meta+I"
          className="text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
          onClick={() => dispatch(setInspectorOpen(!isOpen))}
        >
          <Icon aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label} ⌃⌘I</TooltipContent>
    </Tooltip>
  )
}
