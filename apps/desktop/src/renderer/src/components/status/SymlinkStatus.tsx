import { CheckCircle, AlertCircle, Circle } from 'lucide-react'
import type React from 'react'

import { cn } from '@/renderer/src/lib/utils'
import type { LinkOwnerName } from '@/shared/constants'
import type { SymlinkStatus as SymlinkState } from '@/shared/types'

interface SymlinkStatusProps {
  /** The agent, or the source folder for a link in it. */
  ownerName: LinkOwnerName
  status: SymlinkState
}

const STATUS_STYLES = {
  valid: {
    icon: CheckCircle,
    iconClass: 'text-success',
    bgClass: 'bg-success/10',
  },
  broken: {
    icon: AlertCircle,
    iconClass: 'text-needs-review',
    bgClass: 'bg-warning/10',
  },
  inaccessible: {
    icon: AlertCircle,
    iconClass: 'text-needs-review',
    bgClass: 'bg-warning/10',
  },
  missing: {
    icon: Circle,
    iconClass: 'text-muted-foreground',
    bgClass: 'bg-muted/40',
  },
}

/**
 * Single symlink status row in the Info tab, for an agent or the source folder.
 * @example <SymlinkStatus ownerName="Cursor" status="broken" />
 */
export const SymlinkStatus = function SymlinkStatus({
  ownerName,
  status,
}: SymlinkStatusProps): React.ReactElement {
  const style = STATUS_STYLES[status]
  const Icon = style.icon

  return (
    <div
      className={cn(
        'flex items-center gap-3 px-3 py-2 rounded-md',
        style.bgClass,
      )}
    >
      <Icon className={cn('h-4 w-4 shrink-0', style.iconClass)} />
      <span className="text-sm flex-1 truncate">{ownerName}</span>
      <span className="text-xs text-muted-foreground capitalize">{status}</span>
    </div>
  )
}
