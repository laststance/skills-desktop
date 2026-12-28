import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { render } from 'vitest-browser-react'

import { TooltipProvider } from '@/renderer/src/components/ui/tooltip'

const mockSettingsOpen = vi.fn()

beforeEach(() => {
  mockSettingsOpen.mockReset()
  mockSettingsOpen.mockResolvedValue(undefined)
  // Browser mode replaces Electron's preload bridge, so install the
  // settings IPC surface the footer's gear reaches through.
  vi.stubGlobal('electron', {
    settings: {
      open: mockSettingsOpen,
    },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/**
 * Render SidebarFooter inside the same TooltipProvider App.tsx wraps the tree
 * with, mirroring the production composition the gear tooltip depends on.
 * @returns The rendered browser screen.
 * @example
 * const { screen } = await renderFooter()
 */
async function renderFooter() {
  const { SidebarFooter } = await import('./SidebarFooter')
  const screen = await render(
    <TooltipProvider>
      <SidebarFooter />
    </TooltipProvider>,
  )
  return { screen }
}

describe('Sidebar → SidebarFooter', () => {
  test('opens the Settings window when the gear button is clicked', async () => {
    // Arrange
    const { screen } = await renderFooter()

    // Act
    await screen.getByRole('button', { name: 'Open settings' }).click()

    // Assert
    expect(mockSettingsOpen).toHaveBeenCalledTimes(1)
  })
})
