import { join } from 'path'

import { app, BrowserWindow } from 'electron'
import { match, P } from 'ts-pattern'

import { attachExternalLinkHandler } from '@/main/utils/attachExternalLinkHandler'
import { isE2EBackgroundLaunch } from '@/main/utils/e2eEnv'
import { getSecureWebPreferences } from '@/main/utils/secureWebPreferences'
import { MACOS_TRAFFIC_LIGHT_POSITION_PX } from '@/shared/constants'

/**
 * Single-instance reference to the Settings window. Held at module scope
 * so subsequent `createOrFocusSettingsWindow()` calls (App menu Cmd+, or
 * sidebar gear icon) focus the existing window instead of spawning a
 * second one. Cleared on `'closed'`.
 */
let settingsWindow: BrowserWindow | null = null

/**
 * Open (or focus, if already open) the Settings window. Loads the
 * separate `settings/index.html` Rollup entry — see
 * `electron.vite.config.ts` for the multi-entry config.
 *
 * Window chrome: hidden-inset like the main window so Electron's default
 * header frame never stacks above the Settings UI; not minimizable,
 * maximizable, or fullscreen-able to match Inkdrop's pattern.
 * @returns void.
 * @example
 * // Wired into the App menu and the sidebar gear icon button.
 * createOrFocusSettingsWindow()
 */
export function createOrFocusSettingsWindow(): void {
  if (settingsWindow !== null && !settingsWindow.isDestroyed()) {
    if (settingsWindow.isMinimized()) settingsWindow.restore()
    settingsWindow.focus()
    return
  }

  const window = new BrowserWindow({
    width: 960,
    height: 720,
    minWidth: 600,
    minHeight: 400,
    show: false,
    title: 'Settings',
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    backgroundColor: '#0A0F1C',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: MACOS_TRAFFIC_LIGHT_POSITION_PX,
    webPreferences: getSecureWebPreferences(),
  })

  // External-link routing: keeps About-tab anchor tags out of an in-app
  // BrowserWindow. Mirrors the main-window pattern in src/main/index.ts.
  attachExternalLinkHandler(window)

  window.on('ready-to-show', () => {
    // E2E: never reveal the Settings window — see the JSDoc on
    // `isE2EBackgroundLaunch` in src/main/utils/e2eEnv.ts.
    // isE2EBackgroundLaunch is boolean.
    return match(isE2EBackgroundLaunch)
      .with(true, () => undefined)
      .with(false, () => {
        window.show()
      })
      .exhaustive()
  })

  window.on('closed', () => {
    settingsWindow = null
  })

  // Dev: hot-reload via electron-vite renderer URL with explicit hash.
  // Prod: load the bundled HTML file directly.
  const rendererUrl = process.env['ELECTRON_RENDERER_URL']
  // app.isPackaged is boolean, rendererUrl is string | undefined.
  match([app.isPackaged, rendererUrl])
    .with([true, P._], [false, P.union(undefined, '')], () => {
      window.loadFile(join(__dirname, '../renderer/settings/index.html'))
    })
    .with([false, P.string], () => {
      window.loadURL(`${rendererUrl}/settings/index.html`)
    })
    .exhaustive()

  settingsWindow = window
}
