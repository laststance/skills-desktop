import { match, P } from 'ts-pattern'

import { getMainWindow } from '@/main/services/mainWindowState'
import { IPC_CHANNELS } from '@/shared/ipc-channels'
import { toPixelHeight, toPixelWidth } from '@/shared/types'

import { typedHandle } from './typedHandle'

/**
 * Wires IPC handlers that introspect the main BrowserWindow.
 *
 * `window:getMainBounds` returns the live content bounds (CSS pixels,
 * matching what the renderer's `window.innerWidth/Height` would report) so
 * the Settings window can capture the user's current size and persist it
 * to `settings.windowSize`. Returns `null` when the main window is gone
 * (closed but Settings still open) — the caller treats null as "feature
 * unavailable" and disables the button.
 */
export function registerWindowHandlers(): void {
  typedHandle(IPC_CHANNELS.WINDOW_GET_MAIN_BOUNDS, () => {
    const mainWindow = getMainWindow()
    // mainWindow is BrowserWindow | null.
    return match(mainWindow)
      .with(null, () => null)
      .with(P.nonNullable, (mainWindow) => {
        const bounds = mainWindow.getContentBounds()
        return {
          width: toPixelWidth(bounds.width),
          height: toPixelHeight(bounds.height),
        }
      })
      .exhaustive()
  })
}
