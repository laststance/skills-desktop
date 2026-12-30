import * as SeparatorPrimitive from '@radix-ui/react-separator'
import type * as React from 'react'
import { match } from 'ts-pattern'

import { cn } from '@/renderer/src/lib/utils'

const Separator = function Separator({
  className,
  orientation = 'horizontal',
  decorative = true,
  ref,
  ...props
}: React.ComponentPropsWithoutRef<typeof SeparatorPrimitive.Root> & {
  ref?: React.ComponentPropsWithRef<typeof SeparatorPrimitive.Root>['ref']
}) {
  return (
    <SeparatorPrimitive.Root
      ref={ref}
      decorative={decorative}
      orientation={orientation}
      className={cn(
        'shrink-0 bg-border',
        // orientation is Orientation.
        match(orientation)
          .with('horizontal', () => 'h-px w-full')
          .with('vertical', () => 'h-full w-px')
          .exhaustive(),
        className,
      )}
      {...props}
    />
  )
}

export { Separator }
