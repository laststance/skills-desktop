import { afterEach, expect, test, vi } from 'vitest'

const electronApp = vi.hoisted(() => ({ isPackaged: false, appPath: '' }))
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return electronApp.isPackaged
    },
    getAppPath: () => electronApp.appPath,
  },
}))

const { bundledResourcePath } = await import('./bundledResourcePath')
const originalResourcesPath = process.resourcesPath

afterEach(() => {
  Object.defineProperty(process, 'resourcesPath', {
    value: originalResourcesPath,
    configurable: true,
  })
})

test.each([
  { start: 'pnpm dev', appPath: '/checkout/apps/desktop' },
  { start: 'the built file', appPath: '/checkout/apps/desktop/out/main' },
])('a development app started with $start finds its images', ({ appPath }) => {
  // Arrange
  electronApp.isPackaged = false
  electronApp.appPath = appPath

  // Act
  const path = bundledResourcePath('app-icons', 'default.png')

  // Assert
  expect(path).toBe('/checkout/apps/desktop/resources/app-icons/default.png')
})

test('the installed app finds its images beside the asar', () => {
  // Arrange
  electronApp.isPackaged = true
  Object.defineProperty(process, 'resourcesPath', {
    value: '/Applications/Skills Desktop.app/Contents/Resources',
    configurable: true,
  })

  // Act
  const path = bundledResourcePath('backgrounds', 'quiet-dunes.webp')

  // Assert
  expect(path).toBe(
    '/Applications/Skills Desktop.app/Contents/Resources/backgrounds/quiet-dunes.webp',
  )
})
