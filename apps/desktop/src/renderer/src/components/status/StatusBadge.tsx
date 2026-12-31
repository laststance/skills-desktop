import { CheckCircle, AlertCircle, Circle } from 'lucide-react'
import type React from 'react'
import { match, P } from 'ts-pattern'

import { Badge } from '@/renderer/src/components/ui/badge'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/renderer/src/components/ui/tooltip'
import type { LinkOwnerName } from '@/shared/constants'
import type { SymlinkCount, SymlinkStatus } from '@/shared/types'

interface StatusBadgeProps {
  status: SymlinkStatus
  count?: SymlinkCount
  /** Who holds the links, for the tooltip (e.g. ["Claude", "Cursor"]) */
  ownerNames?: LinkOwnerName[]
}

const STATUS_CONFIG = {
  valid: {
    icon: CheckCircle,
    label: 'Valid',
    variant: 'valid' as const,
    tooltip: 'Linked to agent',
  },
  broken: {
    icon: AlertCircle,
    label: 'Broken',
    variant: 'broken' as const,
    tooltip: 'Broken symlink',
  },
  inaccessible: {
    icon: AlertCircle,
    label: 'Inaccessible',
    variant: 'broken' as const,
    tooltip: 'Symlink target cannot be checked safely',
  },
  missing: {
    icon: Circle,
    label: 'Missing',
    variant: 'missing' as const,
    tooltip: 'Not linked',
  },
}

/**
 * Badge showing symlink status with optional count.
 * Displays tooltip on hover explaining the status meaning.
 * @param status - The symlink status: 'valid' | 'broken' | 'inaccessible' | 'missing'
 * @param count - Optional count to display instead of label
 * @param ownerNames - Agents, or the source folder, to list in tooltip
 * @returns Badge with icon and tooltip
 * @example
 * <StatusBadge status="valid" count={3} ownerNames={["Claude", "Cursor", "Devin Desktop"]} />
 * // Shows: ✓ 3 with tooltip listing "Claude, Cursor, Devin Desktop"
 */
export const StatusBadge = function StatusBadge({
  status,
  count,
  ownerNames,
}: StatusBadgeProps): React.ReactElement {
  const config = STATUS_CONFIG[status]
  const Icon = config.icon
  // count is SymlinkCount | undefined.
  const accessibleLabel = match(count)
    .with(P.nonNullable, (count) => `${config.label}: ${count}`)
    .with(undefined, () => config.label)
    .exhaustive()

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          variant={config.variant}
          className="gap-1 cursor-default"
          aria-label={accessibleLabel}
        >
          <Icon className="h-3 w-3" aria-hidden="true" />
          <span>
            {
              // count is SymlinkCount | undefined.
              match(count)
                .with(P.nonNullable, (count) => count)
                .with(undefined, () => config.label)
                .exhaustive()
            }
          </span>
        </Badge>
      </TooltipTrigger>
      <TooltipContent>
        {ownerNames && ownerNames.length > 0 ? (
          <div className="flex flex-col gap-0.5">
            {ownerNames.map((name) => (
              <span key={name}>{name}</span>
            ))}
          </div>
        ) : (
          <span>{config.tooltip}</span>
        )}
      </TooltipContent>
    </Tooltip>
  )
}
