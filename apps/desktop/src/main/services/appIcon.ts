import { app, nativeImage, systemPreferences, type NativeImage } from 'electron'
import { match, P } from 'ts-pattern'

import { bundledResourcePath } from '@/main/utils/bundledResourcePath'
import { DEFAULT_APP_ICON_ID, type AppIconId } from '@/shared/constants'

/** User default that `AppIconDockTile.m` reads. Change both together. */
const DOCK_TILE_ICON_KEY = 'appIconId'
/** Notification that makes `AppIconDockTile.m` draw again. Change both together. */
const DOCK_TILE_CHANGED_EVENT = 'io.laststance.skills-desktop.appIconChanged'

/** Icon that {@link applyAppIcon} applied last; null before the first start call. */
let appliedIconId: AppIconId | null = null

/**
 * Shows the chosen icon in the Dock and the app switcher, and tells the Dock
 * plug-in which icon to keep after the app quits.
 *
 * Runs at every start, from `configureAboutPanel()`, and after every change that
 * `settings:set` saved. It compares with the icon on screen, not with the
 * settings before the save: two saves can overlap, and going back to the first
 * icon would then look like no change. `settings.json` is the source of truth.
 * The user default is only a copy for the plug-in, which cannot find the
 * settings of this app.
 *
 * @param id - Icon from the saved settings.
 * @example
 * applyAppIcon('icon_19_negative_space_cat')
 */
export function applyAppIcon(id: AppIconId): void {
  if (process.platform !== 'darwin' || id === appliedIconId) return
  appliedIconId = id
  const image = loadAppIcon(id)
  // image is NativeImage | null.
  match(image)
    .with(P.nonNullable, (image) => {
      app.dock?.setIcon(image)
    })
    .with(null, () => undefined)
    .exhaustive()

  // Development, E2E and packaged test runs share the user defaults of the
  // installed app, so they must not change its Dock icon.
  if (!app.isPackaged || process.env['E2E_USERDATA_DIR']) return
  if (id === DEFAULT_APP_ICON_ID) {
    systemPreferences.removeUserDefault(DOCK_TILE_ICON_KEY)
  } else {
    systemPreferences.setUserDefault(DOCK_TILE_ICON_KEY, 'string', id)
  }
  // `true`: the Dock is never the active app, so it would get this late.
  systemPreferences.postNotification(DOCK_TILE_CHANGED_EVENT, {}, true)
}

/**
 * Loads the Dock image of an icon, or the default one when its file is missing.
 * @returns The image, or null when even the default one cannot be read.
 */
function loadAppIcon(id: AppIconId): NativeImage | null {
  const image = nativeImage.createFromPath(
    bundledResourcePath('app-icons', `${id}.png`),
  )
  if (!image.isEmpty()) return image
  console.warn(`[app icon] ${id}.png is missing or cannot be read`)
  return id === DEFAULT_APP_ICON_ID ? null : loadAppIcon(DEFAULT_APP_ICON_ID)
}
