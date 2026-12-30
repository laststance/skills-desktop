import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import { Packager } from 'electron-builder'
import { expect, test } from 'vitest'

const desktopDir = fileURLToPath(new URL('../..', import.meta.url))

test('the release packager accepts the workspace catalog and records the installed updater version', async () => {
  // Arrange
  const require = createRequire(import.meta.url)
  const updater = require('electron-updater/package.json') as {
    version: string
  }
  const packager = new Packager({ projectDir: desktopDir })

  // Act
  await packager.validateConfig()

  // Assert
  expect(packager.metadata.dependencies?.['electron-updater']).toBe(
    updater.version,
  )
})

test('the release packager builds a DMG and a ZIP for Apple Silicon only', async () => {
  // Arrange
  const packager = new Packager({ projectDir: desktopDir })

  // Act
  await packager.validateConfig()

  // Assert — an Intel target would also break the release scripts, which expect 2 files
  expect(packager.config.mac?.target).toEqual([
    { target: 'dmg', arch: ['arm64'] },
    { target: 'zip', arch: ['arm64'] },
  ])
})

test('the release packager ships the Dock plug-in, the Finder addon and every icon', async () => {
  // Arrange
  const packager = new Packager({ projectDir: desktopDir })

  // Act
  await packager.validateConfig()

  // Assert — without the Info.plist key macOS never loads the plug-in
  expect(packager.config.mac?.extendInfo).toEqual({
    NSDockTilePlugIn: 'AppIcon.docktileplugin',
  })
  expect(packager.config.mac?.extraFiles).toEqual([
    {
      from: 'native/app-icon-dock-tile/build/AppIcon.docktileplugin',
      to: 'PlugIns/AppIcon.docktileplugin',
    },
  ])
  // appIcon.ts loads the addon from this place.
  expect(packager.config.mac?.extraResources).toEqual([
    {
      from: 'native/app-icon-finder/build/app-icon-finder.node',
      to: 'app-icon-finder.node',
    },
  ])
  expect(packager.config.extraResources).toContainEqual({
    from: 'resources/app-icons',
    to: 'app-icons',
    filter: ['*.png'],
  })
})

test('the macOS signer leaves Chromium locale data to the framework seal and signs native code individually', async () => {
  // Arrange
  const packager = new Packager({ projectDir: desktopDir })
  const framework =
    'Skills Desktop.app/Contents/Frameworks/Electron Framework.framework/Versions/A'
  const frameworkResources =
    'Skills Desktop.app/Contents/Frameworks/Electron Framework.framework/Resources'
  await packager.validateConfig()
  const patterns = [packager.config.mac?.signIgnore ?? []].flat()

  // Act
  const sealedAsData = [
    `${framework}/Resources/cs.lproj/locale.pak`,
    `${framework}/Resources/bg_NEUTER.lproj/locale.pak`,
    `${frameworkResources}/ar_FEMININE.lproj/locale.pak`,
    `${framework}/Electron Framework`,
    `${framework}/Libraries/libEGL.dylib`,
    'Skills Desktop.app/Contents/Resources/native.node',
    'Skills Desktop.app/Contents/Resources/cs.lproj/locale.pak',
  ].filter((path) => patterns.some((pattern) => new RegExp(pattern).test(path)))

  // Assert
  expect(sealedAsData).toEqual([
    `${framework}/Resources/cs.lproj/locale.pak`,
    `${framework}/Resources/bg_NEUTER.lproj/locale.pak`,
    `${frameworkResources}/ar_FEMININE.lproj/locale.pak`,
  ])
})
