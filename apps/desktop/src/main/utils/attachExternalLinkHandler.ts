import { type BrowserWindow, shell } from 'electron'
import { match } from 'ts-pattern'

/**
 * Tell whether a navigation stays on the page a window already shows. A page
 * reload is such a navigation, and Vite reloads the page in development.
 * @param targetUrl - Where the page wants to go.
 * @param currentUrl - What the window shows now.
 * @returns True when only the query or the hash differs.
 * @example
 * isSamePage('file:///app/index.html#a', 'file:///app/index.html') // => true
 * isSamePage('https://example.com/', 'file:///app/index.html') // => false
 */
function isSamePage(targetUrl: string, currentUrl: string): boolean {
  if (!URL.canParse(targetUrl) || !URL.canParse(currentUrl)) return false
  const target = new URL(targetUrl)
  const current = new URL(currentUrl)
  // `origin` is the string "null" for every file: URL, so compare the parts.
  return (
    target.protocol === current.protocol &&
    target.host === current.host &&
    target.pathname === current.pathname
  )
}

/**
 * Route any `window.open()` / target="_blank" anchor click out of the
 * given BrowserWindow into the OS default browser via `shell.openExternal`.
 * Denies non-http(s) schemes (e.g. `javascript:`, `file:`) so a malicious
 * SKILL.md or About-tab content cannot pivot through this hook
 * to navigate the embedding window.
 *
 * Also keeps the window on its own page: a plain link, a script that sets
 * `location.href` or a file dropped on the window could otherwise load another
 * page with the preload API in reach. `loadURL` and `loadFile` do not fire
 * `will-navigate`, so the app can still open its own pages.
 *
 * Mirrors the pattern recommended by Electron's security docs and is
 * applied to every window we create — main window plus Settings window —
 * so external link behavior is consistent across surfaces.
 * @param window - BrowserWindow whose webContents should hand off external links to the OS.
 * @example
 * const window = new BrowserWindow({ ... })
 * attachExternalLinkHandler(window)
 */
export function attachExternalLinkHandler(window: BrowserWindow): void {
  window.webContents.setWindowOpenHandler((details) => {
    try {
      const url = new URL(details.url)
      if (['http:', 'https:'].includes(url.protocol)) {
        shell.openExternal(details.url)
      }
    } catch {
      // Invalid URL, ignore
    }
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (details) => {
    // isSamePage() is boolean.
    match(isSamePage(details.url, window.webContents.getURL()))
      .with(false, () => {
        details.preventDefault()
      })
      .with(true, () => undefined)
      .exhaustive()
  })
}
