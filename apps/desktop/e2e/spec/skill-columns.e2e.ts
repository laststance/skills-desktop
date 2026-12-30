import type { Page } from '@playwright/test'

import { RENDERER_PREFERENCES_STORAGE_KEY } from '@/shared/constants'

import { test, expect, launchIsolatedElectron } from '../fixtures/electron-app'
import { resizeWindowContent } from '../helpers/layout'
import { waitForInitialScan } from '../helpers/redux'

/** A skill of the committed snapshot HOME, which every launch finds. */
const SNAPSHOT_SKILL_NAME = 'azure-ai'

/**
 * Count the cards on the first line of the List.
 * @param page - Main window page.
 * @returns Number of columns with a card in them.
 * @example await countCardColumns(page) // => 3
 */
async function countCardColumns(page: Page): Promise<number> {
  return page.locator('[data-skill-name]').evaluateAll((cards) => {
    const tops = cards.map((card) => card.getBoundingClientRect().top)
    const firstTop = Math.min(...tops)
    return tops.filter((top) => Math.abs(top - firstTop) < 1).length
  })
}

/** Counts the columns that hold a skill in the Tree. */
async function countTreeColumns(page: Page): Promise<number> {
  return page
    .locator('[role="treeitem"][data-tree-kind="root"]')
    .evaluateAll(
      (rows) =>
        new Set(rows.map((row) => Math.round(row.getBoundingClientRect().left)))
          .size,
    )
}

/** Reads the width of the right pane in whole pixels. */
async function readInspectorWidth(page: Page): Promise<number> {
  return page
    .locator('[data-group] [data-group] [data-panel]')
    .nth(1)
    .evaluate((panel) => Math.round(panel.getBoundingClientRect().width))
}

test('fills the space of a hidden Inspector with columns and opens skills and files in a modal', async ({
  electronApp,
  appWindow,
}) => {
  // Arrange — half of a 1400px window holds one column
  await waitForInitialScan(appWindow)
  await resizeWindowContent(electronApp, appWindow, 1400, 900)
  await expect.poll(async () => countCardColumns(appWindow)).toBe(1)

  // Act + Assert — List: 1128px without the Inspector
  await appWindow.getByRole('button', { name: 'Hide Inspector' }).click()
  await expect.poll(async () => countCardColumns(appWindow)).toBe(3)
  // The Inspector's own drag strip is gone, so the list pane needs one
  expect(
    await appWindow
      .locator('main > .drag-region')
      .evaluate((strip) =>
        getComputedStyle(strip).getPropertyValue('app-region'),
      ),
  ).toBe('drag')

  // A card opens its details in the modal; Esc leaves the list as it was
  await appWindow.locator(`[data-skill-name="${SNAPSHOT_SKILL_NAME}"]`).click()
  const dialog = appWindow.getByRole('dialog', { name: SNAPSHOT_SKILL_NAME })
  await expect(dialog).toBeVisible()
  await appWindow.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  expect(await countCardColumns(appWindow)).toBe(3)

  // Tree: the same number of columns
  await appWindow.getByRole('radio', { name: 'Tree', exact: true }).click()
  await expect.poll(async () => countTreeColumns(appWindow)).toBe(3)
  await appWindow
    .getByRole('button', {
      name: `Expand ${SNAPSHOT_SKILL_NAME}`,
      exact: true,
    })
    .click()
  await appWindow
    .getByRole('treeitem', { name: 'SKILL.md', exact: true })
    .click()
  await expect(dialog).toBeVisible()
  await expect(
    dialog.getByRole('button', { name: 'Files', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true')

  // The arrow keys go on from the opened file
  await appWindow.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(appWindow.getByRole('tree')).toBeFocused()
  await appWindow.keyboard.press('ArrowUp')
  await expect(
    appWindow.getByRole('treeitem', {
      name: SNAPSHOT_SKILL_NAME,
      exact: true,
    }),
  ).toHaveAttribute('data-focused', 'true')
})

test('the View menu item toggles the Inspector and moves an open modal into it', async ({
  electronApp,
  appWindow,
}) => {
  // Arrange
  await waitForInitialScan(appWindow)
  await resizeWindowContent(electronApp, appWindow, 1200, 800)
  const nativeWindow = await electronApp.browserWindow(appWindow)
  /** What AppKit does for ⌃⌘I; the test window is never the focused one. */
  const chooseMenuItem = async (): Promise<string | undefined> =>
    electronApp.evaluate(({ Menu }, window) => {
      const item = Menu.getApplicationMenu()
        ?.items.find((menu) => menu.label === 'View')
        ?.submenu?.items.find((entry) => entry.label === 'Toggle Inspector')
      item?.click(undefined, window, undefined)
      return item?.accelerator?.toString()
    }, nativeWindow)

  // Act + Assert — hide
  expect(await chooseMenuItem()).toBe('Ctrl+Cmd+I')
  await expect.poll(async () => readInspectorWidth(appWindow)).toBe(0)

  // Act + Assert — the skill in the modal continues in the Inspector
  await appWindow.locator(`[data-skill-name="${SNAPSHOT_SKILL_NAME}"]`).click()
  await expect(
    appWindow.getByRole('dialog', { name: SNAPSHOT_SKILL_NAME }),
  ).toBeVisible()
  await chooseMenuItem()
  await expect(appWindow.getByRole('dialog')).toBeHidden()
  await expect(
    appWindow
      .locator('[data-inspector-pane]')
      .getByRole('heading', { name: SNAPSHOT_SKILL_NAME }),
  ).toBeVisible()
  expect(await readInspectorWidth(appWindow)).toBe(464)
})

test('starts with the Inspector as it was left: hidden, and then at its last width', async ({
  isolatedHome,
}) => {
  /** Waits until the choice reached storage; a save is delayed by 300ms. */
  const expectSaved = async (
    page: Page,
    expected: { inspectorOpen: boolean; inspectorWidthPx: number },
  ): Promise<void> => {
    await expect
      .poll(async () =>
        page.evaluate(
          (key) =>
            JSON.parse(window.localStorage.getItem(key) ?? '{}').state
              ?.rendererPreferences,
          RENDERER_PREFERENCES_STORAGE_KEY,
        ),
      )
      .toMatchObject(expected)
  }

  // Arrange — make the Inspector 5% narrower, then hide it
  const firstApp = await launchIsolatedElectron(isolatedHome)
  let savedWidth = 0
  try {
    const page = await firstApp.firstWindow()
    await waitForInitialScan(page)
    await resizeWindowContent(firstApp, page, 1200, 800)
    await page.getByRole('separator', { name: 'Resize Inspector' }).focus()
    await page.keyboard.press('ArrowRight')
    await expect.poll(async () => readInspectorWidth(page)).toBeLessThan(464)
    savedWidth = await readInspectorWidth(page)
    await page.getByRole('button', { name: 'Hide Inspector' }).click()
    await expectSaved(page, {
      inspectorOpen: false,
      inspectorWidthPx: savedWidth,
    })
  } finally {
    // Chromium flushes localStorage to userData here.
    await firstApp.close()
  }

  // Act — a second process on the same HOME and userData
  const secondApp = await launchIsolatedElectron(isolatedHome)
  try {
    const page = await secondApp.firstWindow()
    await waitForInitialScan(page)

    // Assert
    expect(await readInspectorWidth(page)).toBe(0)
    await page.getByRole('button', { name: 'Show Inspector' }).click()
    await expect.poll(async () => readInspectorWidth(page)).toBe(savedWidth)
  } finally {
    await secondApp.close()
  }
})
