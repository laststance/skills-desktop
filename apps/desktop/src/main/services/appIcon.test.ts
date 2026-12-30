import { existsSync } from 'node:fs'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type * as AppIconModule from './appIcon'

const electronMock = vi.hoisted(() => ({
  isPackaged: false,
  missingFiles: [] as string[],
  setIcon: vi.fn(),
  // Icon the installed app applied last; empty for the default one.
  getUserDefault: vi.fn(() => ''),
  setUserDefault: vi.fn(),
  removeUserDefault: vi.fn(),
  postNotification: vi.fn(),
}))
// The addon exists only in the installed app.
const setFinderIcon = vi.hoisted(() => vi.fn(() => true))
vi.mock('node:fs', () => ({ existsSync: vi.fn(() => false) }))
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
    getUserDefault: electronMock.getUserDefault,
    setUserDefault: electronMock.setUserDefault,
    removeUserDefault: electronMock.removeUserDefault,
    postNotification: electronMock.postNotification,
  },
}))

let applyAppIcon: (typeof AppIconModule)['applyAppIcon']
const originalPlatform = process.platform
const originalResourcesPath = process.resourcesPath

beforeEach(async () => {
  vi.useFakeTimers()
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
  vi.spyOn(process, 'dlopen').mockImplementation((addon) => {
    Object.assign(addon, { exports: { setFinderIcon } })
  })
})

afterEach(() => {
  vi.useRealTimers()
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
  electronMock.getUserDefault.mockReturnValue('')
  vi.mocked(existsSync).mockReturnValue(false)
})

// protects=which image the Dock and Finder get, and when the user defaults and
// the bundle of the installed app change; fails_when=wrong path, a write in
// development, or an icon of the user removed; no_claim=Electron and the addon are
// mocked, so no real Dock and no real Finder: finder-app-icon.e2e.ts runs the addon.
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
    '$run leaves the Dock and Finder icon of the installed app alone',
    ({ isPackaged, userData }) => {
      // Arrange
      electronMock.isPackaged = isPackaged
      vi.stubEnv('E2E_USERDATA_DIR', userData)

      // Act
      applyAppIcon('icon_21_pixel_chest')
      vi.advanceTimersByTime(5000)
      applyAppIcon('default')

      // Assert
      expect(electronMock.setIcon).toHaveBeenCalledTimes(2)
      expect(electronMock.setUserDefault).not.toHaveBeenCalled()
      expect(electronMock.removeUserDefault).not.toHaveBeenCalled()
      expect(electronMock.postNotification).not.toHaveBeenCalled()
      expect(setFinderIcon).not.toHaveBeenCalled()
    },
  )

  test('Finder gets the chosen icon a second after the old one went away', () => {
    // Arrange
    electronMock.isPackaged = true

    // Act
    applyAppIcon('icon_19_negative_space_cat')

    // Assert — Finder keeps the old icon when it never sees the bundle without one
    expect(process.dlopen).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      '/Applications/Skills Desktop.app/Contents/Resources/app-icon-finder.node',
    )
    expect(setFinderIcon).toHaveBeenCalledExactlyOnceWith(
      '/Applications/Skills Desktop.app',
      null,
    )
    vi.advanceTimersByTime(1000)
    expect(setFinderIcon).toHaveBeenCalledTimes(2)
    expect(setFinderIcon).toHaveBeenLastCalledWith(
      '/Applications/Skills Desktop.app',
      '/Applications/Skills Desktop.app/Contents/Resources/app-icons/icon_19_negative_space_cat.png',
    )
  })

  test('Finder gets only the last one of several quick choices', () => {
    // Arrange
    electronMock.isPackaged = true

    // Act
    applyAppIcon('icon_19_negative_space_cat')
    vi.advanceTimersByTime(500)
    applyAppIcon('icon_21_pixel_chest')
    vi.advanceTimersByTime(5000)

    // Assert
    expect(setFinderIcon.mock.calls).toEqual([
      ['/Applications/Skills Desktop.app', null],
      ['/Applications/Skills Desktop.app', null],
      [
        '/Applications/Skills Desktop.app',
        '/Applications/Skills Desktop.app/Contents/Resources/app-icons/icon_21_pixel_chest.png',
      ],
    ])
  })

  test('Finder gets the chosen icon again after an update replaced the app', () => {
    // Arrange
    electronMock.isPackaged = true
    electronMock.getUserDefault.mockReturnValue('icon_21_pixel_chest')
    vi.mocked(existsSync).mockReturnValue(false)

    // Act
    applyAppIcon('icon_21_pixel_chest')
    vi.advanceTimersByTime(1000)

    // Assert
    expect(setFinderIcon).toHaveBeenLastCalledWith(
      '/Applications/Skills Desktop.app',
      '/Applications/Skills Desktop.app/Contents/Resources/app-icons/icon_21_pixel_chest.png',
    )
  })

  test('a start does not write the Finder icon that is already there', () => {
    // Arrange
    electronMock.isPackaged = true
    electronMock.getUserDefault.mockReturnValue('icon_21_pixel_chest')
    vi.mocked(existsSync).mockImplementation(
      (path) => path === '/Applications/Skills Desktop.app/Icon\r',
    )

    // Act
    applyAppIcon('icon_21_pixel_chest')
    vi.advanceTimersByTime(5000)

    // Assert
    expect(setFinderIcon).not.toHaveBeenCalled()
  })

  test('Default takes the chosen icon away from Finder, also right after a choice', () => {
    // Arrange
    electronMock.isPackaged = true
    applyAppIcon('icon_21_pixel_chest')
    electronMock.getUserDefault.mockReturnValue('icon_21_pixel_chest')
    setFinderIcon.mockClear()

    // Act
    applyAppIcon('default')
    vi.advanceTimersByTime(5000)

    // Assert
    expect(setFinderIcon).toHaveBeenCalledExactlyOnceWith(
      '/Applications/Skills Desktop.app',
      null,
    )
  })

  test('an icon the user pasted in Finder stays while the app uses Default', () => {
    // Arrange
    electronMock.isPackaged = true
    vi.mocked(existsSync).mockReturnValue(true)

    // Act
    applyAppIcon('default')
    vi.advanceTimersByTime(5000)

    // Assert
    expect(setFinderIcon).not.toHaveBeenCalled()
  })

  test('the Dock shows the icon when macOS refuses the Finder icon', () => {
    // Arrange
    electronMock.isPackaged = true
    setFinderIcon.mockReturnValueOnce(false)

    // Act
    applyAppIcon('icon_21_pixel_chest')

    // Assert
    expect(electronMock.setIcon).toHaveBeenCalledOnce()
    expect(electronMock.postNotification).toHaveBeenCalledOnce()
    expect(console.warn).toHaveBeenCalledExactlyOnceWith(
      '[app icon] macOS did not change the Finder icon',
    )
  })

  test('the app starts when the addon cannot be loaded', () => {
    // Arrange
    electronMock.isPackaged = true
    const loadError = new Error('dlopen failed')
    vi.mocked(process.dlopen).mockImplementation(() => {
      throw loadError
    })

    // Act
    applyAppIcon('icon_21_pixel_chest')

    // Assert
    expect(electronMock.setIcon).toHaveBeenCalledOnce()
    expect(console.warn).toHaveBeenCalledExactlyOnceWith(
      '[app icon] the Finder icon cannot be changed',
      loadError,
    )
  })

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
