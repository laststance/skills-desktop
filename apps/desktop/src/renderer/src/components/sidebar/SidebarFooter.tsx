import { Settings } from 'lucide-react'
import type React from 'react'

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/renderer/src/components/ui/tooltip'

/** Open the Settings window via IPC (footer gear), mirroring the App menu. */
function handleSettingsClick(): void {
  void window.electron.settings.open()
}

/**
 * Sidebar footer with a gear icon that opens the Settings window via IPC,
 * mirroring the App menu's `Settings… ⌘,` item (Inkdrop-style dual-route
 * open). The gear sits at the right edge, out of the way of the agent list.
 */
export const SidebarFooter = function SidebarFooter(): React.ReactElement {
  return (
    <div className="border-t border-border px-6 py-3 flex items-center justify-end">
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label="Open settings"
            onClick={handleSettingsClick}
            className="no-drag inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top">Settings (⌘,)</TooltipContent>
      </Tooltip>
    </div>
  )
}
