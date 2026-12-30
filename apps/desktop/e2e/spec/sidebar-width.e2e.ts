import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { ElectronApplication, Page } from '@playwright/test'

import { RENDERER_PREFERENCES_STORAGE_KEY } from '@/shared/constants'

import { test, expect, launchIsolatedElectron } from '../fixtures/electron-app'
import { resizeWindowContent } from '../helpers/layout'
import { waitForInitialScan } from '../helpers/redux'

/** Reads the width of the sidebar in whole pixels. */
async function readSidebarWidth(page: Page): Promise<number> {
  return page
    .getByRole('complementary', { name: 'Agent sidebar' })
    .evaluate((sidebar) => Math.round(sidebar.getBoundingClientRect().width))
}

/** Waits until the choice reached storage; a save is delayed by 300ms. */
async function expectSavedWidth(
  page: Page,
  sidebarWidthPx: number | null,
): Promise<void> {
  await expect
    .poll(async () =>
      page.evaluate(
        (key) =>
          JSON.parse(window.localStorage.getItem(key) ?? '{}').state
            ?.rendererPreferences,
        RENDERER_PREFERENCES_STORAGE_KEY,
      ),
    )
    .toMatchObject({ sidebarWidthPx })
}

/** Chooses `View > Reset Sidebar Width`; the test window is never the focused one. */
async function chooseResetSidebarWidth(
  app: ElectronApplication,
  page: Page,
): Promise<void> {
  const nativeWindow = await app.browserWindow(page)
  await app.evaluate(({ Menu }, window) => {
    Menu.getApplicationMenu()
      ?.items.find((menu) => menu.label === 'View')
      ?.submenu?.items.find((entry) => entry.label === 'Reset Sidebar Width')
      ?.click(undefined, window, undefined)
  }, nativeWindow)
}

test('keeps the sidebar width after a restart, and the View menu resets it', async ({
  isolatedHome,
}) => {
  // Arrange — drag the edge 100px to the right
  const firstApp = await launchIsolatedElectron(isolatedHome)
  try {
    const page = await firstApp.firstWindow()
    await waitForInitialScan(page)
    await resizeWindowContent(firstApp, page, 1200, 800)
    await expect.poll(async () => readSidebarWidth(page)).toBe(272)
    await page.mouse.move(276, 400)
    await page.mouse.down()
    await page.mouse.move(376, 400, { steps: 5 })
    await page.mouse.up()
    await expect.poll(async () => readSidebarWidth(page)).toBe(372)
    await expectSavedWidth(page, 372)
  } finally {
    await firstApp.close()
  }

  // Act
  const secondApp = await launchIsolatedElectron(isolatedHome)
  try {
    const page = await secondApp.firstWindow()
    await waitForInitialScan(page)
    await resizeWindowContent(secondApp, page, 1200, 800)

    // Assert
    await expect.poll(async () => readSidebarWidth(page)).toBe(372)

    // Act
    await chooseResetSidebarWidth(secondApp, page)

    // Assert
    await expect.poll(async () => readSidebarWidth(page)).toBe(272)
    await expectSavedWidth(page, null)
  } finally {
    await secondApp.close()
  }
})

test('a drag on the sidebar scrollbar scrolls and leaves the width alone', async ({
  isolatedHome,
  launchApp,
}) => {
  // Arrange — more agents than a 600px window can show
  for (const agent of ['.claude', '.cursor', '.codex', '.gemini', '.copilot']) {
    const skill = join(isolatedHome, agent, 'skills', `${agent.slice(1)}-own`)
    mkdirSync(skill, { recursive: true })
    writeFileSync(
      join(skill, 'SKILL.md'),
      `---\nname: ${agent.slice(1)}-own\ndescription: Sidebar fixture\n---\n`,
    )
  }
  const page = await launchApp()
  await waitForInitialScan(page)
  const sidebar = page.getByRole('complementary', { name: 'Agent sidebar' })
  await sidebar.getByText('not installed').click()
  const viewport = sidebar.locator('[data-radix-scroll-area-viewport]')
  const thumb = sidebar.locator('[data-orientation="vertical"] > div').first()
  await sidebar.hover()
  await expect(thumb).toBeVisible()
  const box = await thumb.boundingBox()
  if (box === null) throw new Error('Expected the scrollbar to render')
  // The outermost pixel column of the scrollbar is the closest to the edge.
  const x = box.x + box.width - 1

  // Act
  await page.mouse.move(x, box.y + 20)
  await page.mouse.down()
  await page.mouse.move(x + 60, box.y + 120, { steps: 5 })
  await page.mouse.up()

  // Assert
  expect(
    await viewport.evaluate((element) => element.scrollTop),
  ).toBeGreaterThan(0)
  expect(await readSidebarWidth(page)).toBe(272)
})
