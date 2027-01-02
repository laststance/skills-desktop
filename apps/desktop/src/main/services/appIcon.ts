import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { app, nativeImage, systemPreferences, type NativeImage } from 'electron'
import { match, P } from 'ts-pattern'

import { bundledResourcePath } from '@/main/utils/bundledResourcePath'
import { DEFAULT_APP_ICON_ID, type AppIconId } from '@/shared/constants'

/** User default that `AppIconDockTile.m` reads. Change both together. */
const DOCK_TILE_ICON_KEY = 'appIconId'
/** Notification that makes `AppIconDockTile.m` draw again. Change both together. */
const DOCK_TILE_CHANGED_EVENT = 'io.laststance.skills-desktop.appIconChanged'
/**
 * How long the bundle stays without an icon before the next one is written. Finder
 * reads an icon again only after it saw the old one go: with 0.3 s an open window
 * sometimes kept the old icon for good, with 0.5 s it never did.
 */
const FINDER_NOTICE_MS = 1000
/** File macOS writes into a folder or an app that has an icon of its own. */
const FINDER_ICON_FILE = 'Icon\r'

/** What `AppIconFinder.m` exports. Change both together. */
interface AppIconFinderAddon {
  /** `null` removes the icon again. Returns false when macOS did not allow it. */
  setFinderIcon: (appPath: string, imagePath: string | null) => boolean
}

/** Icon that {@link applyAppIcon} applied last; null before the first start call. */
let appliedIconId: AppIconId | null = null
/** Write of the Finder icon that waits for {@link FINDER_NOTICE_MS}. */
let pendingFinderIcon: NodeJS.Timeout | undefined

/**
 * Shows the chosen icon in the Dock, the app switcher and Finder, and tells the
 * Dock plug-in which icon to keep after the app quits.
 *
 * Runs at every start, as soon as the window is shown, and after every change that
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
  const previousId = systemPreferences.getUserDefault(
    DOCK_TILE_ICON_KEY,
    'string',
  )
  if (id === DEFAULT_APP_ICON_ID) {
    systemPreferences.removeUserDefault(DOCK_TILE_ICON_KEY)
  } else {
    systemPreferences.setUserDefault(DOCK_TILE_ICON_KEY, 'string', id)
  }
  // `true`: the Dock is never the active app, so it would get this late.
  systemPreferences.postNotification(DOCK_TILE_CHANGED_EVENT, {}, true)
  applyFinderIcon(id, previousId)
}

/**
 * Gives the installed app the chosen icon in Finder and the About panel, which read
 * the app bundle and not the Dock. {@link applyAppIcon} calls it at every start and
 * after every change.
 *
 * It removes the old icon at once and writes the new one a second later, so Finder
 * notices the change. Of several quick choices only the last one is written: one
 * write takes about 0.15 s and stops the main process for that time.
 *
 * A start writes only when the icon is missing. That is so after an update, which
 * replaces the bundle, and after a quit within that second.
 *
 * @param id - Icon to show.
 * @param previousId - Icon the installed app applied last; empty for the default one.
 */
function applyFinderIcon(id: AppIconId, previousId: string): void {
  clearTimeout(pendingFinderIcon)
  // <app>/Contents/Resources -> <app>
  const appPath = join(process.resourcesPath, '../..')
  if (id === DEFAULT_APP_ICON_ID) {
    // An icon the user pasted in Finder > Get Info stays.
    if (previousId !== '') setFinderIcon(appPath, null)
    return
  }
  if (previousId === id && existsSync(join(appPath, FINDER_ICON_FILE))) return
  setFinderIcon(appPath, null)
  pendingFinderIcon = setTimeout(() => {
    setFinderIcon(appPath, bundledResourcePath('app-icons', `${id}.png`))
  }, FINDER_NOTICE_MS)
}

/**
 * Calls the native addon, which only the installed app has.
 *
 * A failure is only logged: the app may run from the DMG or belong to another
 * user, and the Dock shows the icon anyway.
 *
 * @param appPath - Bundle of the installed app.
 * @param imagePath - Image to write, or null to go back to the icon of the bundle.
 */
function setFinderIcon(appPath: string, imagePath: string | null): void {
  try {
    const addon = { exports: {} as AppIconFinderAddon }
    process.dlopen(addon, join(process.resourcesPath, 'app-icon-finder.node'))
    if (!addon.exports.setFinderIcon(appPath, imagePath))
      console.warn('[app icon] macOS did not change the Finder icon')
  } catch (error) {
    console.warn('[app icon] the Finder icon cannot be changed', error)
  }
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
