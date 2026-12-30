import { test, expect } from '../fixtures/electron-app'
import { waitForInitialScan } from '../helpers/redux'

// protects=the card buttons answer to the keyboard after an agent is picked, and
//   the list shortcuts still work from them;
// fails_when=the card cancels Enter or Space, or Esc no longer clears the ticks;
// no_claim=no screen reader, and nothing is unlinked.
test('the card buttons of an agent view work with the keys alone', async ({
  appWindow,
}) => {
  // Arrange
  await waitForInitialScan(appWindow)
  await appWindow
    .getByRole('button', { name: /^Filter skills by Claude Code/ })
    .click()
  const card = appWindow.locator('[data-skill-name="azure-ai"]')
  const checkbox = card.getByRole('checkbox')
  const unlink = card.getByRole('button', {
    name: 'Unlink azure-ai from Claude Code',
  })
  const add = card.getByRole('button', { name: 'Add azure-ai to an agent' })
  const dialog = appWindow.getByRole('dialog')

  // Act
  await checkbox.focus()
  await appWindow.keyboard.press('Space')

  // Assert
  await expect(checkbox).toBeChecked()

  // Act — the list shortcut, from a button of the card
  await unlink.focus()
  await appWindow.keyboard.press('Escape')

  // Assert
  await expect(checkbox).not.toBeChecked()

  for (const { button, key } of [
    { button: unlink, key: 'Enter' },
    { button: unlink, key: 'Space' },
    { button: add, key: 'Enter' },
    { button: add, key: 'Space' },
  ]) {
    // Act
    await button.focus()
    await appWindow.keyboard.press(key)

    // Assert
    await expect(dialog).toBeVisible()
    await expect(appWindow.getByRole('menu')).toHaveCount(0)

    // Act
    await appWindow.keyboard.press('Escape')

    // Assert
    await expect(dialog).toHaveCount(0)
    await expect(button).toBeFocused()
  }
})
