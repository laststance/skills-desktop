import { ChevronDown } from 'lucide-react'
import type React from 'react'

/**
 * Native `<select>` of the Settings panes. The menu and type-to-search stay
 * native; only the arrow is drawn here, because Chromium puts its own almost on
 * the right border.
 * @param props - Props of the native select, `aria-label` and options included.
 * @returns The select, at least 224px wide, with its arrow 12px from the border.
 * @example <SettingsSelect aria-label="Code theme" value={id} onChange={save}>{options}</SettingsSelect>
 */
export const SettingsSelect = function SettingsSelect(
  props: React.ComponentProps<'select'>,
): React.ReactElement {
  return (
    <span className="relative inline-flex w-fit min-w-56">
      <select
        {...props}
        className="h-9 w-full appearance-none rounded-md border border-input bg-background pr-9 pl-3 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-ring"
      />
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground"
      />
    </span>
  )
}
