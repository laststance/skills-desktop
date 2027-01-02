import { join } from 'path'

import { app, BrowserWindow, Menu, screen, session } from 'electron'
import { match, P } from 'ts-pattern'

import { MACOS_TRAFFIC_LIGHT_POSITION_PX } from '@/shared/constants'
import { toAbsolutePath, toPixelHeight, toPixelWidth } from '@/shared/types'

import { registerAllHandlers } from './ipc/handlers'
import { startFirstSkillScan } from './ipc/skills'
import { typedSend } from './ipc/typedSend'
import { applyAppIcon } from './services/appIcon'
import { initializeBackgrounds } from './services/backgrounds'
import { getMainWindow, setMainWindow } from './services/mainWindowState'
import { openRecordStore } from './services/protection/protectionRecords'
import { finishInterruptedWork } from './services/protection/protectionService'
import { getSettings, loadSettings } from './services/settings'
import { createOrFocusSettingsWindow } from './services/settingsWindow'
import { startupCleanup as runTrashStartupCleanup } from './services/trashService'
import { initAutoUpdater, initAutoUpdaterForE2E } from './updater'
import { attachExternalLinkHandler } from './utils/attachExternalLinkHandler'
import { clampSizeToWorkArea } from './utils/clampSizeToWorkArea'
import { isE2EBackgroundLaunch } from './utils/e2eEnv'
import { installDevelopmentDevToolsExtensions } from './utils/installDevelopmentDevToolsExtensions'
import { getSecureWebPreferences } from './utils/secureWebPreferences'

process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason)
})

// E2E: redirect Electron's `userData` directory into the test's isolated
// HOME. On macOS `app.getPath('userData')` is implemented via
// `NSSearchPathForDirectoriesInDomains`, which uses `getpwuid(getuid())`
// for the user's home dir — it ignores `$HOME`. Without this override
// Playwright tests would write `settings.json` to the developer's REAL
// `~/Library/Application Support/skills-desktop`, polluting their actual
// app state and breaking any test that reads/writes settings under an
// "isolated" home. Must run synchronously at module load (before
// `app.whenReady()` and before any code path that touches `userData`)
// so `loadSettings()` and the BrowserWindow's session storage land in
// the isolated tree on first read. `setPath` is undocumented-but-safe to
// call this early — Electron resolves the path lazily on first use.
const e2eUserDataDir = process.env['E2E_USERDATA_DIR']
// e2eUserDataDir is string | undefined.
match(e2eUserDataDir)
  .with(undefined, '', () => undefined)
  .with(P.string, (e2eUserDataDir) => {
    app.setPath('userData', e2eUserDataDir)
  })
  .exhaustive()

/**
 * Whether this process won the single-instance lock. Requested here, after the
 * `userData` override above, because Chromium keys the singleton on that
 * directory — asking first would lock the developer's real profile and make
 * every isolated e2e launch contend with a running dev app.
 *
 * A second instance must never reach `app.whenReady`: its `startupCleanup`
 * would sweep the first instance's live tombstones out from under an on-screen
 * Undo toast, deleting staged skill data the user can still see a button for.
 */
const isPrimaryInstance = app.requestSingleInstanceLock()
// isPrimaryInstance is boolean.
match(isPrimaryInstance)
  .with(false, () => {
    app.quit()
  })
  .with(true, () => undefined)
  .exhaustive()

// Someone launched the app again while this instance owns the lock — surface
// the window we already have instead of leaving them with a dead click.
app.on('second-instance', () => {
  const existingWindow = getMainWindow()
  // existingWindow is BrowserWindow | null.
  return match(existingWindow)
    .with(null, () => undefined)
    .with(P.nonNullable, (existingWindow) => {
      if (existingWindow.isMinimized()) existingWindow.restore()
      existingWindow.focus()
    })
    .exhaustive()
})

/**
 * Default launch size used when the user has no persisted `windowSize`
 * preference. Mirrors the previous hard-coded constructor values; with no
 * preference the app maximizes on `ready-to-show` so users keep the original
 * "fills the screen" behavior on first launch.
 */
const DEFAULT_LAUNCH_WIDTH = toPixelWidth(1200)
const DEFAULT_LAUNCH_HEIGHT = toPixelHeight(800)

function createWindow(): void {
  const settings = getSettings()
  // Resolve the launch size from settings. `undefined` means the user has
  // not chosen one — fall back to the default size + `maximize()` on
  // ready-to-show. When set, we clamp to the current display's work area
  // so a size saved on a wider monitor doesn't open off-screen on a smaller
  // one (clamping happens *before* the BrowserWindow is constructed because
  // Electron applies `width`/`height` literally — there's no built-in clamp).
  const persistedWindowSize = settings.windowSize
  const { width: workAreaWidth, height: workAreaHeight } =
    screen.getPrimaryDisplay().workAreaSize
  const primaryWorkArea = {
    width: toPixelWidth(workAreaWidth),
    height: toPixelHeight(workAreaHeight),
  }
  const hasCustomSize = persistedWindowSize !== undefined
  const launchSize = hasCustomSize
    ? clampSizeToWorkArea(persistedWindowSize, primaryWorkArea)
    : { width: DEFAULT_LAUNCH_WIDTH, height: DEFAULT_LAUNCH_HEIGHT }
  const window = new BrowserWindow({
    // `useContentSize` makes `width`/`height` (and `minWidth`/`minHeight`)
    // describe the content area instead of the outer frame. Required for
    // exact round-trip with the persisted size: the renderer captures via
    // `window:getMainBounds` → `getContentBounds()`, so the stored value
    // is content-area dimensions. Without this flag, restoring would treat
    // those as outer-frame dimensions and shave off the titlebar (~28px
    // even with `hiddenInset`) on every save→restore cycle.
    useContentSize: true,
    width: launchSize.width,
    height: launchSize.height,
    minWidth: 800,
    minHeight: 600,
    show: false,
    // Keep the canvas clear even at 100% so CSS can animate back to opaque without a native snap.
    backgroundColor: '#00000000',
    opacity: 1,
    // CSS alone controls backgrounds; vibrancy would obscure the desktop and contentView can hide the renderer.
    transparent: true,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: MACOS_TRAFFIC_LIGHT_POSITION_PX,
    webPreferences: getSecureWebPreferences(),
  })
  setMainWindow(window)

  window.on('closed', () => {
    setMainWindow(null)
  })

  window.on('ready-to-show', () => {
    // E2E: keep the window completely hidden. Skipping both maximize() and
    // show() prevents the OS from rendering the window at all — Playwright
    // still drives the renderer through webContents, which is loaded
    // independently of window visibility.
    // isE2EBackgroundLaunch is boolean.
    match(isE2EBackgroundLaunch)
      .with(true, () => undefined)
      .with(false, () => {
        // When the user has chosen a custom size in Settings we honor it
        // verbatim — calling `maximize()` here would override their choice.
        // No-preference still maximizes (preserves prior launch behavior).
        // hasCustomSize is boolean.
        match(hasCustomSize)
          .with(false, () => {
            window.maximize()
          })
          .with(true, () => undefined)
          .exhaustive()
        window.show()
      })
      .exhaustive()
    // Reading the image stops this process for about 20 ms, so the window goes first.
    applyAppIcon(getSettings().appIconId)
  })

  attachExternalLinkHandler(window)

  // Vite injects a hashed CSP meta into both entry documents; HTTP response headers do not protect file:// pages.

  // HMR for renderer based on electron-vite cli
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    window.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    window.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/**
 * Configure the native macOS About panel shown via the app menu's
 * `role: 'about'` item (or `app.showAboutPanel()`).
 *
 * macOS render order: icon → applicationName → applicationVersion → credits → copyright.
 * `setAboutPanelOptions` ignores `iconPath` on macOS. The installed app shows the
 * icon of its bundle here, which {@link applyAppIcon} changes too (checked on
 * macOS 27.3).
 *
 * The `credits` block mirrors VS Code's convention — listing runtime versions and a
 * repo link so users can copy the block into bug reports.
 * @example
 * configureAboutPanel() // Call once before createMenu() in app.whenReady()
 */
function configureAboutPanel(): void {
  const appVersion = app.getVersion()
  const electronVersion = process.versions.electron
  const chromiumVersion = process.versions.chrome
  const nodeVersion = process.versions.node
  const platformAndArch = `${process.platform}-${process.arch}`
  const currentYear = new Date().getFullYear()

  const creditsLines = [
    'Visualize installed Skills and symlink status across AI agents.',
    '',
    `Electron ${electronVersion}  ·  Chromium ${chromiumVersion}`,
    `Node.js ${nodeVersion}  ·  ${platformAndArch}`,
    '',
    'https://github.com/laststance/skills-desktop',
  ]

  app.setAboutPanelOptions({
    applicationName: 'Skills Desktop',
    applicationVersion: appVersion,
    copyright: `© ${currentYear} Laststance.io`,
    credits: creditsLines.join('\n'),
  })
}

// Minimal menu bar
function createMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        {
          label: 'Settings…',
          accelerator: 'Cmd+,',
          click: (): void => {
            createOrFocusSettingsWindow()
          },
        },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        // `toggleDevTools` carries the default Cmd+Opt+I accelerator and
        // dispatches to whichever window currently has focus — so the
        // shortcut works on both the main window and the Settings window
        // out of the box. Keep this entry available in packaged builds:
        // power users rely on the standard shortcut to inspect visual
        // glitches and capture detail for bug reports (issue #123).
        { role: 'toggleDevTools' },
        { type: 'separator' },
        {
          // The text stays the same like the toggles around it, so main does
          // not need to know whether the Inspector is open.
          label: 'Toggle Inspector',
          accelerator: 'Ctrl+Cmd+I',
          click: (_item, focusedWindow): void => {
            const mainWindow = getMainWindow()
            // Only the main window has an Inspector; with Settings in front,
            // changing a window behind it would go unnoticed.
            if (mainWindow === null || focusedWindow !== mainWindow) return
            typedSend(mainWindow.webContents, 'view:toggleInspector')
          },
        },
        {
          // A double-click on the sidebar edge does the same, but few find it.
          label: 'Reset Sidebar Width',
          click: (_item, focusedWindow): void => {
            const mainWindow = getMainWindow()
            // As above: only for the main window while it is in front.
            if (mainWindow === null || focusedWindow !== mainWindow) return
            typedSend(mainWindow.webContents, 'view:resetSidebarWidth')
          },
        },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'close' }],
    },
  ]

  const menu = Menu.buildFromTemplate(template)
  Menu.setApplicationMenu(menu)
}

app.whenReady().then(async () => {
  // Lost the single-instance race. `app.quit()` above does not stop a pending
  // `ready`, so bail before any init runs — startupCleanup especially.
  // isPrimaryInstance is boolean.
  return match(isPrimaryInstance)
    .with(false, async () => undefined)
    .with(true, async () => {
      // Electron starts the process for the first page when this session is first
      // used. Without this line that happens while the window is built, which
      // takes about 50 ms, so the two would not overlap.
      void session.defaultSession

      // E2E: hide from Dock / Cmd-Tab BEFORE any other init runs. Done first
      // because `applyAppIcon()` calls `app.dock.setIcon()` later,
      // which would briefly flash the Dock icon if the policy is still
      // `regular`. macOS-only API; guard with platform check to avoid
      // runtime errors on Linux/Windows CI runners.
      // isE2EBackgroundLaunch is boolean, process.platform is Platform.
      match([isE2EBackgroundLaunch, process.platform])
        .with([true, 'darwin'], () => {
          app.setActivationPolicy('accessory')
        })
        .with(
          [false, P._],
          [
            true,
            P.union(
              'aix',
              'android',
              'freebsd',
              'haiku',
              'linux',
              'openbsd',
              'sunos',
              'win32',
              'cygwin',
              'netbsd',
            ),
          ],
          () => undefined,
        )
        .exhaustive()

      // Protect must know its records before any handler can delete something.
      openRecordStore(toAbsolutePath(app.getPath('userData')))
      // Takes its place in the protection queue now, so the first check of the
      // window already runs behind it.
      const interruptedWorkFinished = finishInterruptedWork()

      // Register IPC handlers before creating window
      registerAllHandlers()

      // Dev-only: load React/Redux DevTools before renderer windows exist so
      // Cmd+Opt+I opens with the extension panels already registered.
      await installDevelopmentDevToolsExtensions()

      // Hydrate settings cache before any window opens so the first
      // `settings:get` from the renderer returns persisted values rather
      // than racing the disk read. Must be awaited: `getSettings()`
      // populates cache with `DEFAULT_SETTINGS` on first call when cache is
      // still null, and the later `loadSettings()` resolution does not
      // broadcast `settings:changed`, so a fast renderer mount would lock
      // in defaults until the user manually flips a setting. loadSettings
      // swallows its own errors and falls back to defaults internally.
      await loadSettings()
      // Awaited, although the window does not need the image: sending it while the
      // page starts made the first paint later than these few milliseconds do.
      await initializeBackgrounds()

      // Sweep every orphan trash entry. Fire-and-forget: errors per entry are
      // caught + logged inside trashService; we never block startup.
      void runTrashStartupCleanup()

      // Configure the About panel before the menu wires up `role: 'about'`
      configureAboutPanel()
      createMenu()
      createWindow()
      // Not earlier: the scan would take turns with the code above and delay the
      // window. Now the page needs longer to load than the scan needs to run.
      startFirstSkillScan(interruptedWorkFinished)

      // Initialize the auto updater.
      //
      // First branch: a TEST-ONLY seam. `E2E_UPDATE_FEED_URL` is injected only by
      // the Electron update-detection e2e spec to point the updater at a localhost
      // feed for a deterministic, offline detection check. It is NEVER set in
      // production, so this branch is dead code in shipped builds. `app.isPackaged`
      // is deliberately NOT required here because the e2e build runs unpacked.
      //
      // Else branch: preserves the EXACT original packaged gate — the updater runs
      // only in a packaged build, and E2E_DISABLE_UPDATE=1 lets the other Playwright
      // specs launch a packaged-shaped build without the updater hitting the network
      // or showing toasts.
      const e2eUpdateFeedUrl = process.env['E2E_UPDATE_FEED_URL']
      // e2eUpdateFeedUrl is string | undefined.
      match(e2eUpdateFeedUrl)
        .with(undefined, '', () => {
          if (app.isPackaged && process.env['E2E_DISABLE_UPDATE'] !== '1') {
            initAutoUpdater()
          }
        })
        .with(P.string, (e2eUpdateFeedUrl) => {
          initAutoUpdaterForE2E({
            feedUrl: e2eUpdateFeedUrl,
            currentVersion: process.env['E2E_UPDATE_CURRENT_VERSION'],
          })
        })
        .exhaustive()

      // Recreate ONLY the main window if it has been closed — the Settings
      // window may still be open, so checking `getAllWindows().length === 0`
      // would incorrectly leave a Settings-only state without a main window
      // when the user clicks the dock icon. `getMainWindow()` already returns
      // null for both the never-created and post-destroy cases.
      app.on('activate', () => {
        // getMainWindow() is BrowserWindow | null.
        match(getMainWindow())
          .with(null, () => {
            createWindow()
          })
          .with(P.nonNullable, () => undefined)
          .exhaustive()
      })
    })
    .exhaustive()
})

app.on('window-all-closed', () => {
  // macOS: Keep app running when all windows are closed (standard behavior)
})
