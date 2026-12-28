import type { Page } from '@playwright/test'

import { test, expect } from '../fixtures/electron-app'

/**
 * Both windows expose the preload API, so neither may ever show another page.
 * Only a real Electron window fires `will-navigate`, and each window attaches
 * its own handler, so the unit test cannot prove that both are covered.
 */

/** Ask the page to leave, then report where it is and whether its API is still there. */
async function tryToLeave(page: Page): Promise<string> {
  await page.evaluate(() => {
    window.location.href = 'https://example.com/'
  })
  // The navigation starts after the script returns, so give it time to happen.
  await page.waitForTimeout(500)
  return page.evaluate(() => window.location.href)
}

test('the main window stays on the app page when a script tries to open a website', async ({
  appWindow,
}) => {
  // Arrange
  const appUrl = appWindow.url()

  // Act
  const urlAfter = await tryToLeave(appWindow)

  // Assert
  expect(urlAfter).toBe(appUrl)
  await expect(
    appWindow.getByRole('button', { name: 'Open settings' }),
  ).toBeVisible()
})

test('the Settings window stays on the app page when a script tries to open a website', async ({
  electronApp,
  appWindow,
}) => {
  // Arrange
  const settingsWindowPromise = electronApp.waitForEvent('window')
  await appWindow.getByRole('button', { name: 'Open settings' }).click()
  const settingsWindow = await settingsWindowPromise
  const appearance = settingsWindow.getByRole('button', {
    name: 'Appearance',
    exact: true,
  })
  await appearance.waitFor()
  const settingsUrl = settingsWindow.url()

  // Act
  const urlAfter = await tryToLeave(settingsWindow)

  // Assert
  expect(urlAfter).toBe(settingsUrl)
  await expect(appearance).toBeVisible()
})
