import { resolve } from 'node:path'

import { test, expect, launchIsolatedElectron } from '../fixtures/electron-app'
import { writeSettingsFile } from '../helpers/settings-file'

/** What `helpers/record-dock-icons.cjs` adds to the main process. */
type MainWithDockIcons = typeof globalThis & { dockIcons: string[] }

const desktopRoot = resolve(__dirname, '..', '..')

// protects=the icon chosen in Settings is in the Dock after the next launch; fails_when=the launch no longer applies the saved icon, or applies another one; no_claim=the Finder icon and the Dock after the app quits, which only the packaged app changes
test('the Dock shows the saved app icon after a launch', async ({
  isolatedHome,
}) => {
  // Arrange
  writeSettingsFile(isolatedHome, {
    windowBackgroundOpacityPercent: 100,
    appIconId: 'icon_19_negative_space_cat',
  })

  // Act
  const app = await launchIsolatedElectron(isolatedHome, {}, [
    '-r',
    resolve(desktopRoot, 'e2e/helpers/record-dock-icons.cjs'),
  ])

  // Assert
  try {
    const savedIcon = await app.evaluate(
      ({ nativeImage }, path) => nativeImage.createFromPath(path).toDataURL(),
      resolve(
        desktopRoot,
        'resources/app-icons/icon_19_negative_space_cat.png',
      ),
    )
    expect(savedIcon.length).toBeGreaterThan(1000)
    await expect
      .poll(async () =>
        app.evaluate(() => (globalThis as MainWithDockIcons).dockIcons),
      )
      .toEqual([savedIcon])
  } finally {
    await app.close()
  }
})
