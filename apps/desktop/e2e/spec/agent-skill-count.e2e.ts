import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { test, expect } from '../fixtures/electron-app'
import {
  refreshAgentsState,
  refreshSkillsState,
  waitForInitialScan,
} from '../helpers/redux'

/** Writes a real skill folder.
 * @example writeSkill(join(home, '.agents', 'skills'), 'linked')
 */
function writeSkill(parent: string, name: string): string {
  const folder = join(parent, name)
  mkdirSync(folder, { recursive: true })
  writeFileSync(
    join(folder, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Count fixture\n---\n`,
  )
  return folder
}

test('sidebar and list show the same number for an agent that has a folder without SKILL.md', async ({
  appWindow,
  isolatedHome,
}) => {
  // Arrange: Codex links one shared skill, has its own copy of the second, and
  // an empty folder with the name of the third.
  const shared = join(isolatedHome, '.agents', 'skills')
  const codex = join(isolatedHome, '.codex', 'skills')
  mkdirSync(codex, { recursive: true })
  symlinkSync(writeSkill(shared, 'count-linked'), join(codex, 'count-linked'))
  writeSkill(shared, 'count-copied')
  writeSkill(codex, 'count-copied')
  writeSkill(shared, 'count-empty')
  mkdirSync(join(codex, 'count-empty'))
  await waitForInitialScan(appWindow)
  await refreshAgentsState(appWindow)
  await refreshSkillsState(appWindow)

  // Act
  await appWindow
    .getByRole('button', {
      name: 'Filter skills by Codex (1 linked, 1 local)',
    })
    .click()

  // Assert
  await expect(appWindow.getByText('2 skills', { exact: true })).toBeVisible()
  const cards = appWindow.locator('[data-skill-name]')
  await expect(cards).toHaveCount(2)
  await expect(
    appWindow.locator('[data-skill-name="count-empty"]'),
  ).toHaveCount(0)
})

test('creating a symlink in that agent keeps the folder and names the reason', async ({
  appWindow,
  isolatedHome,
}) => {
  // Arrange
  const shared = join(isolatedHome, '.agents', 'skills')
  const folder = join(isolatedHome, '.codex', 'skills', 'count-empty')
  writeSkill(shared, 'count-empty')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'notes.txt'), 'mine')
  await waitForInitialScan(appWindow)
  await refreshAgentsState(appWindow)
  await refreshSkillsState(appWindow)

  // Act
  await appWindow
    .locator('[data-skill-name="count-empty"]')
    .click({ button: 'right' })
  await appWindow.getByRole('menuitem', { name: 'Create symlink…' }).click()
  const dialog = appWindow.getByRole('dialog', { name: 'Create symlink' })
  await dialog.getByRole('checkbox', { name: 'Codex' }).click()
  await dialog.getByRole('button', { name: 'Create symlink' }).click()

  // Assert
  await expect(dialog.getByRole('alert')).toHaveText(
    'No symlink created. Codex: Already exists',
  )
  expect(readFileSync(join(folder, 'notes.txt'), 'utf8')).toBe('mine')
})
