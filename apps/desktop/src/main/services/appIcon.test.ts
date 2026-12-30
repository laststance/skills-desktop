import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type * as AppIconModule from './appIcon'

const electronMock = vi.hoisted(() => ({
  isPackaged: false,
  missingFiles: [] as string[],
  setIcon: vi.fn(),
  setUserDefault: vi.fn(),
  removeUserDefault: vi.fn(),
  postNotification: vi.fn(),
}))
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return electronMock.isPackaged
    },
    getAppPath: () => '/checkout/apps/desktop',
    dock: { setIcon: electronMock.setIcon },
  },
  nativeImage: {
    createFromPath: (path: string) => ({
      path,
      isEmpty: () =>
        electronMock.missingFiles.some((file) => path.endsWith(file)),
    }),
  },
  systemPreferences: {
    setUserDefault: electronMock.setUserDefault,
    removeUserDefault: electronMock.removeUserDefault,
    postNotification: electronMock.postNotification,
  },
}))

let applyAppIcon: (typeof AppIconModule)['applyAppIcon']
const originalPlatform = process.platform
const originalResourcesPath = process.resourcesPath

beforeEach(async () => {
  // The service remembers the icon on screen, so every test starts the app anew.
  vi.resetModules()
  ;({ applyAppIcon } = await import('./appIcon'))
  // CI runs this lane on Linux; the feature is macOS only.
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  Object.defineProperty(process, 'resourcesPath', {
    value: '/Applications/Skills Desktop.app/Contents/Resources',
    configurable: true,
  })
  vi.stubEnv('E2E_USERDATA_DIR', '')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  Object.defineProperty(process, 'resourcesPath', {
    value: originalResourcesPath,
    configurable: true,
  })
  electronMock.isPackaged = false
  electronMock.missingFiles = []
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

// protects=which image the Dock gets, and when the user defaults of the
// installed app change; fails_when=wrong path, or a write in development;
// no_claim=Electron is mocked, so no real Dock.
describe('applyAppIcon', () => {
  test('the installed app shows the chosen icon and hands it to the Dock plug-in', () => {
    // Arrange
    electronMock.isPackaged = true

    // Act
    applyAppIcon('icon_19_negative_space_cat')

    // Assert
    expect(electronMock.setIcon).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path: '/Applications/Skills Desktop.app/Contents/Resources/app-icons/icon_19_negative_space_cat.png',
      }),
    )
    expect(electronMock.setUserDefault).toHaveBeenCalledExactlyOnceWith(
      'appIconId',
      'string',
      'icon_19_negative_space_cat',
    )
    expect(electronMock.postNotification).toHaveBeenCalledExactlyOnceWith(
      'io.laststance.skills-desktop.appIconChanged',
      {},
      true,
    )
    // The plug-in reads the value when the notification arrives.
    expect(
      electronMock.setUserDefault.mock.invocationCallOrder[0],
    ).toBeLessThan(
      electronMock.postNotification.mock.invocationCallOrder[0] ?? 0,
    )
  })

  test('Default gives the closed app the icon of its bundle again', () => {
    // Arrange
    electronMock.isPackaged = true

    // Act
    applyAppIcon('default')

    // Assert
    expect(electronMock.setIcon).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path: '/Applications/Skills Desktop.app/Contents/Resources/app-icons/default.png',
      }),
    )
    expect(electronMock.removeUserDefault).toHaveBeenCalledExactlyOnceWith(
      'appIconId',
    )
    expect(electronMock.setUserDefault).not.toHaveBeenCalled()
    expect(electronMock.postNotification).toHaveBeenCalledOnce()
  })

  test('a missing image shows the default icon and logs a warning', () => {
    // Arrange
    electronMock.missingFiles = ['icon_21_pixel_chest.png']

    // Act
    applyAppIcon('icon_21_pixel_chest')

    // Assert
    expect(electronMock.setIcon).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path: '/checkout/apps/desktop/resources/app-icons/default.png',
      }),
    )
    expect(console.warn).toHaveBeenCalledExactlyOnceWith(
      '[app icon] icon_21_pixel_chest.png is missing or cannot be read',
    )
  })

  test('the Dock icon stays when even the default image is missing', () => {
    // Arrange
    electronMock.missingFiles = ['icon_21_pixel_chest.png', 'default.png']

    // Act
    applyAppIcon('icon_21_pixel_chest')

    // Assert
    expect(electronMock.setIcon).not.toHaveBeenCalled()
  })

  test.each([
    { run: 'a development run', isPackaged: false, userData: '' },
    { run: 'an E2E run', isPackaged: false, userData: '/tmp/e2e' },
    { run: 'a packaged test run', isPackaged: true, userData: '/tmp/e2e' },
  ])(
    '$run leaves the Dock icon of the installed app alone',
    ({ isPackaged, userData }) => {
      // Arrange
      electronMock.isPackaged = isPackaged
      vi.stubEnv('E2E_USERDATA_DIR', userData)

      // Act
      applyAppIcon('icon_21_pixel_chest')
      applyAppIcon('default')

      // Assert
      expect(electronMock.setIcon).toHaveBeenCalledTimes(2)
      expect(electronMock.setUserDefault).not.toHaveBeenCalled()
      expect(electronMock.removeUserDefault).not.toHaveBeenCalled()
      expect(electronMock.postNotification).not.toHaveBeenCalled()
    },
  )

  test('the icon on screen is not applied a second time', () => {
    // Arrange
    electronMock.isPackaged = true
    applyAppIcon('icon_21_pixel_chest')

    // Act
    applyAppIcon('icon_21_pixel_chest')

    // Assert
    expect(electronMock.setIcon).toHaveBeenCalledOnce()
    expect(electronMock.postNotification).toHaveBeenCalledOnce()
  })

  test('nothing happens on a system without a Dock', () => {
    // Arrange
    Object.defineProperty(process, 'platform', { value: 'linux' })
    electronMock.isPackaged = true

    // Act
    applyAppIcon('icon_21_pixel_chest')

    // Assert
    expect(electronMock.setIcon).not.toHaveBeenCalled()
    expect(electronMock.setUserDefault).not.toHaveBeenCalled()
  })
})
