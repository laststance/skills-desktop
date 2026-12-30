import type { ReactElement } from 'react'

import { useUpdateSettings } from '@/renderer/src/hooks/useUpdateSettings'
import { useAppSelector } from '@/renderer/src/redux/hooks'
import { APP_ICON_DEFINITIONS } from '@/shared/constants'

/** Thumbnail URL by file path, for example `./thumbnails/default.webp`. */
const THUMBNAIL_URLS = import.meta.glob<string>('./thumbnails/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
})

/**
 * Lets the user choose the app icon in Settings → Appearance.
 *
 * Native radio buttons, so Tab, arrow keys and Space work without code here. A
 * choice applies and saves at once. When the save fails, `useUpdateSettings`
 * shows a toast and puts the old choice back.
 *
 * @returns One tile per icon, with the saved one checked.
 * @example
 * <SectionRow label="App icon"><AppIconPicker /></SectionRow>
 */
export function AppIconPicker(): ReactElement {
  const appIconId = useAppSelector((state) => state.settings.appIconId)
  const updateSettings = useUpdateSettings()

  return (
    <fieldset className="grid grid-cols-[repeat(auto-fill,minmax(96px,1fr))] gap-3">
      <legend className="sr-only">App icon</legend>
      {APP_ICON_DEFINITIONS.map((icon) => (
        <label
          key={icon.id}
          className="relative flex cursor-pointer flex-col items-center gap-2 rounded-md border border-border p-2 text-center text-xs text-muted-foreground hover:bg-accent/50 has-checked:border-primary has-checked:text-foreground has-checked:ring-1 has-checked:ring-primary has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring"
        >
          {/* `relative` on the label keeps this hidden input in its tile, so a
              focus change does not scroll the pane somewhere else. */}
          <input
            type="radio"
            name="app-icon"
            value={icon.id}
            checked={icon.id === appIconId}
            onChange={() => updateSettings({ appIconId: icon.id })}
            className="sr-only"
          />
          <img
            src={THUMBNAIL_URLS[`./thumbnails/${icon.id}.webp`]}
            alt=""
            width={64}
            height={64}
            className="size-16"
          />
          {icon.label}
        </label>
      ))}
    </fieldset>
  )
}
