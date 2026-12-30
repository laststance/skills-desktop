import { execFileSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { test, expect } from '../fixtures/electron-app'

const desktopDir = resolve(__dirname, '../..')
const iconsDir = join(desktopDir, 'resources/app-icons')

// protects=the addon changes the icon macOS shows for an app, and gives the old one
// back; fails_when=Finder keeps the default icon, or Default leaves a file in the
// signed app; no_claim=the app here is an empty folder, not the signed release.
test('Finder shows the chosen app icon, and the default one again after Default', async ({
  electronApp,
}) => {
  // Arrange
  execFileSync(
    'node',
    [join(desktopDir, 'scripts/build-native-code.mjs'), '--unsigned'],
    { stdio: 'inherit' },
  )
  const folder = realpathSync.native(
    mkdtempSync(join(tmpdir(), 'skills-desktop-e2e-finder-icon-')),
  )
  const installedApp = join(folder, 'Skills Desktop.app')
  mkdirSync(join(installedApp, 'Contents'), { recursive: true })
  cpSync(
    join(desktopDir, 'native/app-icon-dock-tile/Info.plist'),
    join(installedApp, 'Contents/Info.plist'),
  )
  const setFinderIcon = async (icon: string | null): Promise<boolean> =>
    electronApp.evaluate(
      (_electron, [addonPath, appPath, imagePath]) => {
        const addon = {
          exports: {} as {
            setFinderIcon: (app: string, image: string | null) => boolean
          },
        }
        process.dlopen(addon, addonPath)
        return addon.exports.setFinderIcon(appPath, imagePath)
      },
      [
        join(desktopDir, 'native/app-icon-finder/build/app-icon-finder.node'),
        installedApp,
        icon && join(iconsDir, `${icon}.png`),
      ] as const,
    )
  // How far the icon macOS draws for the app is from an image: 0 is the same.
  const differenceTo = async (icon: string): Promise<number> =>
    electronApp.evaluate(
      async ({ nativeImage }, [appPath, imagePath]) => {
        const size = { width: 32, height: 32 }
        const shown = await nativeImage.createThumbnailFromPath(appPath, {
          width: 256,
          height: 256,
        })
        const shownPixels = shown.resize(size).toBitmap()
        const pixels = nativeImage
          .createFromPath(imagePath)
          .resize(size)
          .toBitmap()
        return (
          pixels.reduce(
            (sum, value, index) =>
              sum + Math.abs(value - (shownPixels[index] ?? 0)),
            0,
          ) / pixels.length
        )
      },
      [installedApp, join(iconsDir, `${icon}.png`)] as const,
    )

  try {
    expect(await differenceTo('icon_33_chalk_whale')).toBeGreaterThan(20)

    // Act
    expect(await setFinderIcon('icon_33_chalk_whale')).toBe(true)

    // Assert
    expect(await differenceTo('icon_33_chalk_whale')).toBeLessThan(5)
    expect(existsSync(join(installedApp, 'Icon\r'))).toBe(true)

    // A name without an image must not take the icon away.
    expect(await setFinderIcon('icon_99_removed')).toBe(false)
    expect(await differenceTo('icon_33_chalk_whale')).toBeLessThan(5)

    // Act
    expect(await setFinderIcon(null)).toBe(true)

    // Assert
    expect(await differenceTo('icon_33_chalk_whale')).toBeGreaterThan(20)
    expect(existsSync(join(installedApp, 'Icon\r'))).toBe(false)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
