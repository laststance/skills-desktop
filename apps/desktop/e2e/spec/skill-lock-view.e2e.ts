import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { test, expect } from '../fixtures/electron-app'
import { waitForInitialScan } from '../helpers/redux'

/**
 * The skill lock in the real app: the browser tests stub the IPC, so these two
 * prove that the button, the preload and the file on the disk belong together.
 */
const LOCK_TEXT = `{
  "version": 3,
  "skills": {
    "shown-in-the-dialog": { "source": "owner/repo" }
  }
}
`

test('shows the skill lock from the disk in a dialog', async ({
  isolatedHome,
  launchApp,
}) => {
  // Arrange
  const lockPath = join(isolatedHome, '.agents', '.skill-lock.json')
  rmSync(lockPath, { force: true })
  writeFileSync(lockPath, LOCK_TEXT)
  const appWindow = await launchApp()
  await waitForInitialScan(appWindow)

  // Act
  await appWindow.getByRole('button', { name: 'View .skill-lock.json' }).click()

  // Assert
  const dialog = appWindow.getByRole('dialog', { name: '.skill-lock.json' })
  await expect(dialog.getByText(lockPath)).toBeVisible()
  await expect(dialog.getByText('"shown-in-the-dialog"')).toBeVisible()
})

test('takes the skill lock button away on Refresh after the file was deleted', async ({
  isolatedHome,
  launchApp,
}) => {
  // Arrange
  const lockPath = join(isolatedHome, '.agents', '.skill-lock.json')
  rmSync(lockPath, { force: true })
  writeFileSync(lockPath, LOCK_TEXT)
  const appWindow = await launchApp()
  await waitForInitialScan(appWindow)
  const button = appWindow.getByRole('button', {
    name: 'View .skill-lock.json',
  })
  await expect(button).toBeVisible()
  rmSync(lockPath)

  // Act
  await appWindow.getByRole('button', { name: /^Refresh skills/ }).click()

  // Assert
  await expect(button).toHaveCount(0)
})
