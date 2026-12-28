import type { ElectronApplication, Page } from '@playwright/test'

import { test, expect } from '../fixtures/electron-app'

/**
 * Both windows expose the preload API, so neither may ever show another page.
 * Only a real Electron window fires `will-navigate`, and each window attaches
 * its own handler, so the unit test cannot prove that both are covered.
 */

/**
 * Ask the page to leave, and report what became of it.
 *
 * The listener runs after the app's own, so it sees the app's decision. Without
 * it a slow website would look like a blocked one. Playwright locators cannot
 * read the page afterwards: they wait for the navigation to finish, and a
 * cancelled one never does.
 * @param electronApp - Running app that owns the window.
 * @param page - Main or Settings window.
 * @returns Whether the app cancelled the navigation, and the page after it.
 * @example await tryToLeave(electronApp, appWindow) // => { isCancelled: true, url: 'file:///…/index.html', text: 'Skills Desktop …' }
 */
async function tryToLeave(
  electronApp: ElectronApplication,
  page: Page,
): Promise<{ isCancelled: boolean; url: string; text: string }> {
  const listener = await electronApp.evaluateHandle(
    ({ BrowserWindow }, url) => {
      const window = BrowserWindow.getAllWindows().find(
        ({ webContents }) => webContents.getURL() === url,
      )
      if (!window) throw new Error(`no window shows ${url}`)
      return {
        isCancelled: new Promise<boolean>((resolve) => {
          window.webContents.once('will-navigate', (details) =>
            resolve(details.defaultPrevented),
          )
        }),
      }
    },
    page.url(),
  )
  await page.evaluate(() => {
    window.location.href = 'https://example.com/'
  })
  const isCancelled = await listener.evaluate(
    async (state) => state.isCancelled,
  )
  const after = await page.evaluate(() => ({
    url: window.location.href,
    text: document.body.innerText,
  }))
  return { isCancelled, ...after }
}

test('the main window stays on the app page when a script tries to open a website', async ({
  electronApp,
  appWindow,
}) => {
  // Arrange
  await appWindow.getByRole('button', { name: 'Open settings' }).waitFor()
  const appUrl = appWindow.url()

  // Act
  const after = await tryToLeave(electronApp, appWindow)

  // Assert
  expect(after.isCancelled).toBe(true)
  expect(after.url).toBe(appUrl)
  expect(after.text).toContain('Skills Desktop')
})

test('the Settings window stays on the app page when a script tries to open a website', async ({
  electronApp,
  appWindow,
}) => {
  // Arrange
  const settingsWindowPromise = electronApp.waitForEvent('window')
  await appWindow.getByRole('button', { name: 'Open settings' }).click()
  const settingsWindow = await settingsWindowPromise
  await settingsWindow
    .getByRole('button', { name: 'Appearance', exact: true })
    .waitFor()
  const settingsUrl = settingsWindow.url()

  // Act
  const after = await tryToLeave(electronApp, settingsWindow)

  // Assert
  expect(after.isCancelled).toBe(true)
  expect(after.url).toBe(settingsUrl)
  expect(after.text).toContain('Appearance')
})
