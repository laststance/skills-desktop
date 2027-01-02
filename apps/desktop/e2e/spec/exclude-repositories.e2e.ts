import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { test, expect } from '../fixtures/electron-app'
import { waitForInitialScan } from '../helpers/redux'

/** `source` is left out for a skill the lock file does not record. */
const STAGED_SKILLS = [
  { name: 'tdd-e2e', source: 'mattpocock/skills' },
  { name: 'grilling-e2e', source: 'mattpocock/skills' },
  { name: 'polish-e2e', source: 'pbakaus/impeccable' },
  { name: 'handmade-e2e' },
]

/**
 * Stage skills and their lock file in a fresh HOME before Electron scans it.
 * @param home - Isolated E2E HOME used by the Electron fixture.
 * @example stageHome('/tmp/home')
 */
function stageHome(home: string): void {
  for (const { name } of STAGED_SKILLS) {
    const sourcePath = join(home, '.agents', 'skills', name)
    mkdirSync(sourcePath, { recursive: true })
    writeFileSync(
      join(sourcePath, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${name} description\n---\n# ${name}\n`,
      'utf8',
    )
  }
  const recorded = STAGED_SKILLS.filter((skill) => skill.source !== undefined)
  writeFileSync(
    join(home, '.agents', '.skill-lock.json'),
    JSON.stringify({
      version: 3,
      skills: Object.fromEntries(
        recorded.map(({ name, source }) => [
          name,
          {
            source,
            sourceType: 'github',
            sourceUrl: `https://github.com/${source}.git`,
          },
        ]),
      ),
    }),
    'utf8',
  )
}

const excludeTest = test.extend<{ isolatedHome: string }>({
  // eslint-disable-next-line no-empty-pattern
  isolatedHome: async ({}, use) => {
    const home = realpathSync.native(
      mkdtempSync(join(tmpdir(), 'skills-desktop-e2e-exclude-')),
    )
    try {
      stageHome(home)
      await use(home)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  },
})

excludeTest(
  'a repository excluded in the menu stays out of a search until "Show it" brings the match back',
  async ({ appWindow }) => {
    // Arrange
    await waitForInitialScan(appWindow)
    const cards = appWindow.locator('[data-skill-name]')
    const search = appWindow.getByRole('combobox', {
      name: 'Search skills by name, repository, or description',
    })
    await expect(cards).toHaveCount(4)

    // Act — pick Exclude, then tick one repository in the same open menu
    await appWindow
      .getByRole('button', { name: 'Filter by source repository' })
      .click()
    await appWindow.getByRole('menuitemradio', { name: /^Exclude/ }).click()
    await appWindow
      .getByRole('menuitemcheckbox', { name: 'mattpocock/skills, 2 skills' })
      .click()
    await appWindow.keyboard.press('Escape')

    // Assert — the skill with no recorded repository stays
    await expect(cards).toHaveCount(2)
    await expect(
      appWindow.locator('[data-skill-name="handmade-e2e"]'),
    ).toBeVisible()
    await expect(appWindow.getByTestId('source-exclusion-strip')).toContainText(
      '2 hidden',
    )

    // Act — search for a skill the exclusion hides
    await search.fill('tdd-e2e')

    // Assert
    await expect(
      appWindow.getByText('1 match is hidden by the repository filter'),
    ).toBeVisible()

    // Act
    await appWindow.getByRole('button', { name: 'Show it' }).click()

    // Assert
    await expect(cards).toHaveCount(1)
    await expect(appWindow.locator('[data-skill-name="tdd-e2e"]')).toBeVisible()
    await expect(search).toHaveValue('tdd-e2e')
    await expect(
      appWindow.getByRole('button', { name: 'Filter by source repository' }),
    ).toHaveText('All repos', { useInnerText: true })
  },
)

excludeTest(
  'Option-click on a repository name excludes that repository',
  async ({ appWindow }) => {
    // Arrange
    await waitForInitialScan(appWindow)
    const cards = appWindow.locator('[data-skill-name]')
    await expect(cards).toHaveCount(4)

    // Act
    await appWindow
      .getByRole('button', {
        name: 'Filter skills by repository pbakaus/impeccable',
      })
      .click({ modifiers: ['Alt'] })

    // Assert
    await expect(cards).toHaveCount(3)
    await expect(
      appWindow.getByRole('button', {
        name: 'Excluding skills from pbakaus/impeccable',
      }),
    ).toHaveText('1 excluded')
  },
)

excludeTest(
  'the search field of the repository menu finds a repository by a part of its name and filters the list by it',
  async ({ appWindow }) => {
    // Arrange
    await waitForInitialScan(appWindow)
    const cards = appWindow.locator('[data-skill-name]')
    await expect(cards).toHaveCount(4)
    await appWindow
      .getByRole('button', { name: 'Filter by source repository' })
      .click()
    await expect(
      appWindow.getByRole('searchbox', { name: 'Search repositories' }),
    ).toBeFocused()

    // Act
    await appWindow.keyboard.type('pocock')
    const rows = appWindow.getByRole('menuitemcheckbox')
    await expect(rows).toHaveCount(1)
    await appWindow.keyboard.press('ArrowDown')
    await expect(rows).toBeFocused()
    await appWindow.keyboard.press('Space')

    // Assert
    await expect(rows).toBeChecked()
    await expect(cards).toHaveCount(2)
    await appWindow.keyboard.press('Escape')
    await expect(rows).toHaveCount(3)
    await appWindow.keyboard.press('Escape')
    await expect(rows).toHaveCount(0)
    await expect(cards).toHaveCount(2)
  },
)
