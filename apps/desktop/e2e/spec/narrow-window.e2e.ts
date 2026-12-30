import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Locator } from '@playwright/test'

import { test, expect } from '../fixtures/electron-app'
import { resizeWindowContent } from '../helpers/layout'
import {
  refreshAgentsState,
  refreshSkillsState,
  waitForInitialScan,
} from '../helpers/redux'

/** Window content sizes: the minimum, the first launch, and a large display. */
const WINDOW_SIZES = [
  { widthPx: 800, heightPx: 600 },
  { widthPx: 1200, heightPx: 800 },
  { widthPx: 1728, heightPx: 1000 },
] as const

/**
 * Stage a Claude Code folder with a linked, a Local and an orphaned skill, so
 * the toolbar shows its Orphan button and an agent view has a Local card.
 * @param isolatedHome - E2E fixture HOME.
 * @example stageClaudeCode(home)
 */
function stageClaudeCode(isolatedHome: string): void {
  const sourceDir = join(isolatedHome, '.agents', 'skills')
  const claudeDir = join(isolatedHome, '.claude', 'skills')
  mkdirSync(claudeDir, { recursive: true })
  const localDir = join(claudeDir, '_long-local-skill-name')
  mkdirSync(localDir)
  writeFileSync(
    join(localDir, 'SKILL.md'),
    '---\nname: _long-local-skill-name\ndescription: Narrow window fixture.\n---\n',
  )
  const linkedDir = join(sourceDir, 'narrow-window-linked-skill')
  mkdirSync(linkedDir, { recursive: true })
  writeFileSync(
    join(linkedDir, 'SKILL.md'),
    '---\nname: narrow-window-linked-skill\ndescription: Narrow window fixture.\n---\n',
  )
  symlinkSync(linkedDir, join(claudeDir, 'narrow-window-linked-skill'))
  symlinkSync(join(sourceDir, 'gone-skill'), join(claudeDir, 'gone-skill'))
}

/**
 * Count the lines that controls stand on, by the middle of each one.
 * @param controls - Controls of one toolbar.
 * @returns Number of distinct lines.
 * @example await countLines([categoryFilter, repoFilter]) // => 1
 */
async function countLines(controls: Locator[]): Promise<number> {
  const middles = await Promise.all(
    controls.map(async (control) => {
      const box = await control.boundingBox()
      if (box === null) throw new Error('Expected a rendered control')
      return Math.round(box.y + box.height / 2)
    }),
  )
  return new Set(middles).size
}

/**
 * Compare the width of a field's placeholder with the room it has.
 * @param field - The search field.
 * @returns Pixels left over; negative when the placeholder is cut.
 * @example await measurePlaceholderRoom(search) // => 40
 */
async function measurePlaceholderRoom(field: Locator): Promise<number> {
  return field.evaluate((element) => {
    const input = element as HTMLInputElement
    const style = getComputedStyle(input)
    const context = document.createElement('canvas').getContext('2d')
    if (context === null) throw new Error('No canvas to measure text with')
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    return (
      input.clientWidth -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight) -
      context.measureText(input.placeholder).width
    )
  })
}

test('the filters share one line and the search placeholder is whole at every window size', async ({
  electronApp,
  appWindow,
  isolatedHome,
}) => {
  // Arrange — an orphan adds the third filter, which made a third line at 800px
  // and stood alone on the second line at 1728px
  await waitForInitialScan(appWindow)
  stageClaudeCode(isolatedHome)
  await refreshSkillsState(appWindow)
  const search = appWindow.getByRole('combobox', { name: /^Search skills/ })
  const filters = [
    appWindow.getByRole('button', { name: /^Installed category filter/ }),
    appWindow.getByRole('button', { name: /Filter by source repository/ }),
    appWindow.getByRole('button', { name: /^Orphan view/ }),
  ]
  await expect(filters[2]).toBeVisible()

  for (const { widthPx, heightPx } of WINDOW_SIZES) {
    // Act
    await resizeWindowContent(electronApp, appWindow, widthPx, heightPx)

    // Assert
    expect(await countLines(filters), `filter lines at ${widthPx}px`).toBe(1)
    expect(
      await countLines([search, ...filters]),
      `toolbar lines at ${widthPx}px`,
    ).toBeLessThanOrEqual(2)
    expect(
      await measurePlaceholderRoom(search),
      `placeholder room at ${widthPx}px`,
    ).toBeGreaterThanOrEqual(0)
  }
})

test('names stay readable in the smallest window: 60px of a skill, all of Claude Code', async ({
  electronApp,
  appWindow,
  isolatedHome,
}) => {
  // Arrange
  await waitForInitialScan(appWindow)
  stageClaudeCode(isolatedHome)
  await refreshSkillsState(appWindow)
  await refreshAgentsState(appWindow)
  await resizeWindowContent(electronApp, appWindow, 800, 600)

  // Act
  await appWindow
    .getByRole('button', { name: /^Filter skills by Claude Code/ })
    .click()

  // Assert
  await appWindow
    .getByRole('combobox', { name: /^Search skills/ })
    .fill('Narrow window fixture')
  const cards = appWindow.locator('[data-skill-name]')
  await expect(cards).toHaveCount(2)
  for (const title of await cards.locator('h3 [title]').all()) {
    const box = await title.boundingBox()
    if (box === null) throw new Error('Expected a rendered skill name')
    const isWhole = await title.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    )
    expect(
      isWhole || box.width >= 60,
      `${await title.textContent()} has ${box.width}px`,
    ).toBe(true)
  }
  const agentName = appWindow
    .getByRole('complementary')
    .getByText('Claude Code', { exact: true })
    .first()
  expect(
    await agentName.evaluate(
      (element) => element.scrollWidth - element.clientWidth,
    ),
  ).toBe(0)
})

test('a narrow toolbar never shows an excluded repository as the one that is shown', async ({
  electronApp,
  appWindow,
}) => {
  // Arrange
  await waitForInitialScan(appWindow)
  await resizeWindowContent(electronApp, appWindow, 800, 600)
  const repoFilter = appWindow.getByRole('button', {
    name: /Filter(ing)? by source repository|excluded/,
  })

  // Act — the open menu hides the button from roles, so close it to read the text
  await repoFilter.click()
  await appWindow.getByRole('menuitemcheckbox').first().click()
  await appWindow.keyboard.press('Escape')

  // Assert — the pill names the repository, so the button keeps its short word
  await expect(repoFilter).toHaveText('Repo', { useInnerText: true })
  await expect(appWindow.getByTestId('source-filter-pill')).toContainText(
    'from microsoft/azure-skills',
  )

  // Act — turn the same filter around
  await repoFilter.click()
  await appWindow.getByRole('menuitemradio', { name: /^Exclude/ }).click()
  await appWindow.keyboard.press('Escape')

  // Assert
  await expect(repoFilter).toHaveText('1 excluded', { useInnerText: true })
})
