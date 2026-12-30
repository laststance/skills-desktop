import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import type * as React from 'react'

import { cn } from '@/renderer/src/lib/utils'

const TooltipProvider = TooltipPrimitive.Provider
const Tooltip = TooltipPrimitive.Root

/**
 * Opens its tooltip on hover and on keyboard focus. A closing dialog or menu
 * returns the focus to its button; after a pointer that is no request for help,
 * and the tooltip would stay open over the page.
 * @param onFocus - Runs first, as on any element.
 */
const TooltipTrigger = function TooltipTrigger({
  onFocus,
  ...props
}: React.ComponentPropsWithRef<typeof TooltipPrimitive.Trigger>) {
  return (
    <TooltipPrimitive.Trigger
      onFocus={(event) => {
        onFocus?.(event)
        // The trigger can be a wrapper, so ask the element that has the focus.
        if (!event.target.matches(':focus-visible')) event.preventDefault()
      }}
      {...props}
    />
  )
}

/**
 * Tooltip content with elevated background and subtle border.
 * Matches Pencil design: bg-elevated (#334155), border-subtle, shadow.
 * @param sideOffset - Distance from trigger element (default: 6px)
 * @param collisionPadding - Smallest gap to the window edge (default: 8px)
 */
const TooltipContent = function TooltipContent({
  className,
  sideOffset = 6,
  collisionPadding = 8,
  ref,
  ...props
}: React.ComponentPropsWithRef<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        ref={ref}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          'opaque-surface z-50 overflow-hidden rounded-md',
          'bg-slate-700 border border-slate-600',
          'px-3 py-2 text-xs font-medium text-white',
          'shadow-lg shadow-black/25',
          'animate-in fade-in-0 zoom-in-95',
          'data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95',
          'data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2',
          'data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2',
          className,
        )}
        {...props}
      />
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }
