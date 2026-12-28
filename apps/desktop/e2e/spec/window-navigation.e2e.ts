import type { Page } from '@playwright/test'

import { test, expect } from '../fixtures/electron-app'

/**
 * Both windows expose the preload API, so neither may ever show another page.
 * Only a real Electron window fires `will-navigate`, and each window attaches
 * its own handler, so the unit test cannot prove that both are covered.
 */

/**
 * Ask the page to leave, then report where the window is and what it shows.
 * Playwright locators cannot answer: they wait for the navigation to finish, and
 * a cancelled one never does.
 * @param page - Main or Settings window.
 * @returns Address and visible text after the attempt.
 * @example await tryToLeave(appWindow) // => { url: 'file:///…/index.html', text: 'Skills Desktop …' }
 */
async function tryToLeave(page: Page): Promise<{ url: string; text: string }> {
  await page.evaluate(() => {
    window.location.href = 'https://example.com/'
  })
  // The navigation starts after the script returns, so give it time to happen.
  await page.waitForTimeout(500)
  return page.evaluate(() => ({
    url: window.location.href,
    text: document.body.innerText,
  }))
}

test('the main window stays on the app page when a script tries to open a website', async ({
  appWindow,
}) => {
  // Arrange
  await appWindow.getByRole('button', { name: 'Open settings' }).waitFor()
  const appUrl = appWindow.url()

  // Act
  const after = await tryToLeave(appWindow)

  // Assert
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
  const after = await tryToLeave(settingsWindow)

  // Assert
  expect(after.url).toBe(settingsUrl)
  expect(after.text).toContain('Appearance')
})
