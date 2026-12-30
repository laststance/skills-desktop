import { beforeEach, describe, expect, test, vi } from 'vitest'

import { DEFAULT_SETTINGS, type Settings } from '@/shared/settings'

type Handler = (event: unknown, ...args: unknown[]) => Promise<Settings>

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, unknown>(),
  applyAppIcon: vi.fn(),
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
}))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    handle: (channel: string, handler: unknown) =>
      mocks.handlers.set(channel, handler),
  },
}))
vi.mock('@/main/services/appIcon', () => ({ applyAppIcon: mocks.applyAppIcon }))
vi.mock('@/main/services/settings', () => ({
  getSettings: mocks.getSettings,
  saveSettings: mocks.saveSettings,
}))
vi.mock('@/main/services/settingsWindow', () => ({
  createOrFocusSettingsWindow: vi.fn(),
}))
vi.mock('@/main/updater', () => ({ applyUpdaterPreferences: vi.fn() }))

const { registerSettingsHandlers } = await import('./settings')
const event = { sender: { isDestroyed: () => true } }

/** Send a patch the way the Settings window does. */
async function setSettings(patch: Partial<Settings>): Promise<Settings> {
  return (mocks.handlers.get('settings:set') as Handler)(event, patch)
}

beforeEach(() => {
  vi.clearAllMocks()
  registerSettingsHandlers()
  mocks.getSettings.mockReturnValue(DEFAULT_SETTINGS)
})

// protects=the app icon follows only a saved change; fails_when=the icon changes
// after a failed save; no_claim=Electron is mocked.
describe('app icon after settings:set', () => {
  test('a saved icon change reaches the Dock', async () => {
    // Arrange
    mocks.saveSettings.mockResolvedValue({
      ...DEFAULT_SETTINGS,
      appIconId: 'icon_33_chalk_whale',
    })

    // Act
    await setSettings({ appIconId: 'icon_33_chalk_whale' })

    // Assert
    expect(mocks.applyAppIcon).toHaveBeenCalledExactlyOnceWith(
      'icon_33_chalk_whale',
    )
  })

  test('another setting leaves the Dock alone', async () => {
    // Arrange
    mocks.saveSettings.mockResolvedValue({
      ...DEFAULT_SETTINGS,
      codeFontSizePx: 16,
    })

    // Act
    await setSettings({ codeFontSizePx: 16 })

    // Assert
    expect(mocks.applyAppIcon).not.toHaveBeenCalled()
  })

  test('a failed save keeps the old icon', async () => {
    // Arrange
    mocks.saveSettings.mockRejectedValue(new Error('ENOSPC'))

    // Act
    const save = setSettings({ appIconId: 'icon_33_chalk_whale' })

    // Assert
    await expect(save).rejects.toThrow('ENOSPC')
    expect(mocks.applyAppIcon).not.toHaveBeenCalled()
  })
})
