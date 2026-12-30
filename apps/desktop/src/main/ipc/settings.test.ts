import { basename } from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { AppIconId } from '@/shared/constants'
import { DEFAULT_SETTINGS, type Settings } from '@/shared/settings'

type Handler = (event: unknown, ...args: unknown[]) => Promise<Settings>

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, unknown>(),
  dockImages: [] as string[],
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
}))
vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => '/checkout/apps/desktop',
    dock: {
      setIcon: (image: { path: string }) => mocks.dockImages.push(image.path),
    },
  },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    handle: (channel: string, handler: unknown) =>
      mocks.handlers.set(channel, handler),
  },
  nativeImage: {
    createFromPath: (path: string) => ({ path, isEmpty: () => false }),
  },
}))
vi.mock('@/main/services/settings', () => ({
  getSettings: mocks.getSettings,
  saveSettings: mocks.saveSettings,
}))
vi.mock('@/main/services/settingsWindow', () => ({
  createOrFocusSettingsWindow: vi.fn(),
}))
vi.mock('@/main/updater', () => ({ applyUpdaterPreferences: vi.fn() }))

const originalPlatform = process.platform

/** Send a patch the way the Settings window does. */
async function setSettings(patch: Partial<Settings>): Promise<Settings> {
  return (mocks.handlers.get('settings:set') as Handler)(
    { sender: { isDestroyed: () => true } },
    patch,
  )
}

/** File names of the images the Dock got, oldest first. */
function readDockImages(): string[] {
  return mocks.dockImages.map((path) => basename(path))
}

/** Start the app with the default icon in the Dock. */
beforeEach(async () => {
  // CI runs this lane on Linux; the Dock is macOS only.
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  vi.resetModules()
  vi.clearAllMocks()
  mocks.dockImages = []
  mocks.getSettings.mockReturnValue(DEFAULT_SETTINGS)
  mocks.saveSettings.mockImplementation(async (patch: Partial<Settings>) => ({
    ...DEFAULT_SETTINGS,
    ...patch,
  }))
  const { applyAppIcon } = await import('@/main/services/appIcon')
  const { registerSettingsHandlers } = await import('./settings')
  registerSettingsHandlers()
  applyAppIcon(DEFAULT_SETTINGS.appIconId)
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
})

// protects=the app icon follows only a saved change; fails_when=the icon changes
// after a failed save, or a quick change back leaves the wrong one in the Dock;
// no_claim=Electron is mocked.
describe('app icon after settings:set', () => {
  test('a saved icon change reaches the Dock', async () => {
    // Act
    await setSettings({ appIconId: 'icon_33_chalk_whale' })

    // Assert
    expect(readDockImages()).toEqual(['default.png', 'icon_33_chalk_whale.png'])
  })

  test('another setting leaves the Dock alone', async () => {
    // Act
    await setSettings({ codeFontSizePx: 16 })

    // Assert
    expect(readDockImages()).toEqual(['default.png'])
  })

  test('a failed save keeps the old icon', async () => {
    // Arrange
    mocks.saveSettings.mockRejectedValue(new Error('ENOSPC'))

    // Act
    const save = setSettings({ appIconId: 'icon_33_chalk_whale' })

    // Assert
    await expect(save).rejects.toThrow('ENOSPC')
    expect(readDockImages()).toEqual(['default.png'])
  })

  test('going back to the first icon before the save of another one ends shows the first one', async () => {
    // Arrange: both calls see the settings from before the first save.
    const choices: AppIconId[] = ['icon_33_chalk_whale', 'default']

    // Act
    await Promise.all(
      choices.map(async (appIconId) => setSettings({ appIconId })),
    )

    // Assert
    expect(readDockImages()).toEqual([
      'default.png',
      'icon_33_chalk_whale.png',
      'default.png',
    ])
  })
})
