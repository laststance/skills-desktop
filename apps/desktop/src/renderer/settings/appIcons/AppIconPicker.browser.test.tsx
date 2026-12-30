import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import settingsReducer from '@/renderer/src/redux/slices/settingsSlice'
import '@/renderer/src/styles/globals.css'
import type { AppIconId } from '@/shared/constants'
import { DEFAULT_SETTINGS, type SettingsPatch } from '@/shared/settings'

import { AppIconPicker } from './AppIconPicker'

const saveSettings = vi.fn()

beforeEach(() => {
  vi.stubGlobal('electron', { settings: { set: saveSettings } })
  saveSettings.mockImplementation(async (patch: SettingsPatch) => ({
    ...DEFAULT_SETTINGS,
    ...patch,
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

/** Render the picker with one saved icon. */
async function renderPicker(appIconId: AppIconId = 'default') {
  const store = configureStore({
    reducer: { settings: settingsReducer },
    preloadedState: { settings: { ...DEFAULT_SETTINGS, appIconId } },
  })
  return render(
    <Provider store={store}>
      <AppIconPicker />
    </Provider>,
  )
}

// protects=mouse and keyboard choice; fails_when=a choice is not saved, or has
// no name or image; no_claim=the main process is mocked.
test('shows the 21 icons with their names and images, and checks Default at first', async () => {
  // Arrange / Act
  const screen = await renderPicker()

  // Assert
  await expect
    .element(screen.getByRole('radio', { name: 'Default', exact: true }))
    .toBeChecked()
  const names = screen
    .getByRole('radio')
    .elements()
    .map((radio) => radio.closest('label')?.textContent)
  expect(names).toEqual([
    'Default',
    'Liquid Glass',
    'Halftone Rocket',
    'Layered Papercut',
    'Isometric Workshop',
    'Negative Space Cat',
    'Pixel Chest',
    'Crayon Robot',
    'Chalk Whale',
    'Neon Infinity',
    'Synthwave Pyramid',
    'Vaporwave Column',
    'Hologram Jellyfish',
    'Wireframe Torus',
    'Aurora Gradient',
    'CRT Prompt',
    'Anime Sky Island',
    'Tarot Hand',
    'Neumorphic Hub',
    'Macro Dewdrop',
    'Macaron Stack',
  ])
  await expect
    .poll(() =>
      [...document.querySelectorAll('img')].map((image) => image.naturalWidth),
    )
    .toEqual(Array.from({ length: 21 }, () => 160))
})

test('a click on an icon checks and saves it', async () => {
  // Arrange
  const screen = await renderPicker()

  // Act
  await screen.getByText('Negative Space Cat').click()

  // Assert
  await expect
    .element(screen.getByRole('radio', { name: 'Negative Space Cat' }))
    .toBeChecked()
  expect(saveSettings).toHaveBeenCalledExactlyOnceWith({
    appIconId: 'icon_19_negative_space_cat',
  })
})

test('Tab reaches the saved icon, and the arrow keys check and save the next one', async () => {
  // Arrange
  const screen = await renderPicker('icon_21_pixel_chest')

  // Act
  await userEvent.keyboard('{Tab}')

  // Assert
  await expect
    .element(screen.getByRole('radio', { name: 'Pixel Chest' }))
    .toHaveFocus()

  // Act
  await userEvent.keyboard('{ArrowRight}')

  // Assert
  await expect
    .element(screen.getByRole('radio', { name: 'Crayon Robot' }))
    .toBeChecked()
  expect(saveSettings).toHaveBeenCalledExactlyOnceWith({
    appIconId: 'icon_32_crayon_robot',
  })
})
