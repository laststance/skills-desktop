import type { Page } from '@playwright/test'

import { test, expect } from '../fixtures/electron-app'
import { waitForInitialScan } from '../helpers/redux'

/**
 * Click a menu item that opens a dialog, and close the dialog with Escape.
 * @example await openAndEscape(page, 'Cleanup missing skills...')
 */
async function openAndEscape(page: Page, menuItem: string): Promise<void> {
  await page.getByRole('menuitem', { name: menuItem }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

test('closing a dialog from the agent menu puts the keyboard back on the menu button', async ({
  appWindow,
}) => {
  // Arrange
  await waitForInitialScan(appWindow)
  const actions = appWindow.getByRole('button', {
    name: 'Actions for Claude Code',
  })

  for (const menuItem of [
    'Cleanup missing skills...',
    'Delete skills folder',
  ]) {
    // Act
    await actions.click()
    await openAndEscape(appWindow, menuItem)

    // Assert
    await expect(actions).toBeFocused()
  }
})

test('a dialog opened and closed with the keys alone puts the keyboard back on the menu button', async ({
  appWindow,
}) => {
  // Arrange
  await waitForInitialScan(appWindow)
  const actions = appWindow.getByRole('button', {
    name: 'Actions for Claude Code',
  })

  for (const { menuItem, key } of [
    { menuItem: 'Cleanup missing skills...', key: 'Enter' },
    { menuItem: 'Delete skills folder', key: 'Space' },
  ]) {
    // Act
    await actions.focus()
    await appWindow.keyboard.press('Enter')
    // Wait for the focus on every item: the menu moves it a moment after the key,
    // and a second key before that would run past the item.
    for (const name of [
      'Reveal in Finder',
      'Open in Terminal',
      'Hide from sidebar',
      'Cleanup missing skills...',
      'Delete skills folder',
    ]) {
      await expect(appWindow.getByRole('menuitem', { name })).toBeFocused()
      if (name === menuItem) break
      await appWindow.keyboard.press('ArrowDown')
    }
    await appWindow.keyboard.press(key)
    await expect(appWindow.getByRole('dialog')).toBeVisible()
    await appWindow.keyboard.press('Escape')
    await expect(appWindow.getByRole('dialog')).toHaveCount(0)

    // Assert
    await expect(actions).toBeFocused()
  }
})

test('closing Copy to… puts the keyboard back on the Tree, or on the list for a card', async ({
  appWindow,
}) => {
  // Arrange
  await waitForInitialScan(appWindow)
  await appWindow
    .getByRole('button', { name: /^Filter skills by Claude Code/ })
    .click()

  // Act — a card cannot take the focus, so the list area does
  await appWindow
    .locator('[data-skill-name="azure-ai"]')
    .click({ button: 'right' })
  await openAndEscape(appWindow, 'Copy to…')

  // Assert
  await expect(appWindow.getByRole('main')).toBeFocused()

  // Act
  await appWindow.getByRole('radio', { name: 'Tree', exact: true }).click()
  await appWindow
    .getByRole('button', { name: 'Actions for azure-ai', exact: true })
    .click()
  await openAndEscape(appWindow, 'Copy to…')

  // Assert
  await expect(appWindow.getByRole('tree')).toBeFocused()
})
