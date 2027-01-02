import type { Page } from '@playwright/test'

import { RENDERER_PREFERENCES_STORAGE_KEY } from '@/shared/constants'

import { expect, test } from '../fixtures/electron-app'
import { resizeWindowContent } from '../helpers/layout'
import { waitForInitialScan } from '../helpers/redux'

/** Widget places on every page, as they are on the disk. */
async function readSavedLayout(appWindow: Page): Promise<unknown> {
  return appWindow.evaluate(() => {
    const saved = JSON.parse(
      localStorage.getItem('skills-desktop-state') ?? '{}',
    )
    return saved.state?.dashboard?.pages
  })
}

/** Left edge, top edge and width of a widget inside the grid, in pixels. */
async function readBox(appWindow: Page, name: string): Promise<number[]> {
  return appWindow
    .locator('.react-grid-item')
    .filter({ has: appWindow.getByText(name, { exact: true }) })
    .evaluate((card) => {
      const grid = card.parentElement?.getBoundingClientRect()
      const box = card.getBoundingClientRect()
      return [
        box.left - (grid?.left ?? 0),
        box.top - (grid?.top ?? 0),
        box.width,
      ].map(Math.round)
    })
}

test('a narrow Inspector stacks the widgets at their full width, and the saved layout stays the same after a restart of the window', async ({
  electronApp,
  appWindow,
}) => {
  // Arrange
  await waitForInitialScan(appWindow)
  await resizeWindowContent(electronApp, appWindow, 1400, 900)
  await expect
    .poll(async () => readBox(appWindow, 'Symlink Health'))
    .toEqual([228, 12, 208])
  await expect.poll(async () => readSavedLayout(appWindow)).toHaveLength(2)
  const before = await readSavedLayout(appWindow)

  // Act: pull the edge of the Inspector to its floor. It hides further right.
  const inspector = appWindow.locator('#inspector')
  const box = await inspector.boundingBox()
  if (!box) throw new Error('the Inspector is not visible')
  await appWindow.mouse.move(box.x, 450)
  await appWindow.mouse.down()
  await appWindow.mouse.move(box.x + box.width - 255, 450, { steps: 10 })
  await appWindow.mouse.up()

  // Assert
  await expect
    .poll(async () => Math.round((await inspector.boundingBox())?.width ?? 0))
    .toBe(264)
  await expect
    .poll(async () => readBox(appWindow, 'Symlink Health'))
    .toEqual([12, 228, 208])
  expect(await readSavedLayout(appWindow)).toEqual(before)

  // Act: the width of the Inspector has to be on the disk before the window goes
  await expect
    .poll(async () =>
      appWindow.evaluate(
        (key) =>
          /"inspectorWidthPx":26[34]/.test(localStorage.getItem(key) ?? ''),
        RENDERER_PREFERENCES_STORAGE_KEY,
      ),
    )
    .toBe(true)
  await appWindow.reload()
  await waitForInitialScan(appWindow)

  // Assert
  await expect
    .poll(async () => readBox(appWindow, 'Symlink Health'))
    .toEqual([12, 228, 208])
  expect(await readSavedLayout(appWindow)).toEqual(before)
})
