import { spawnSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'

import type { Locator, Page } from '@playwright/test'

import { expect, launchIsolatedElectron, test } from '../fixtures/electron-app'
import {
  dispatchAction,
  protectSkills,
  waitForInitialScan,
} from '../helpers/redux'

/**
 * Protect against the real app and a real HOME: what another program can do while
 * the app is closed, and what the user sees afterwards. The states of every single
 * step are covered by `protectionService*.integration.test.ts`.
 */

const SKILL_NAME = 'my-notes'
const SKILL_TEXT =
  '---\nname: my-notes\ndescription: Notes I wrote myself\n---\n\n# My notes\n'

/** Write a skill the user made, with a subfolder and a link in the Cursor folder. */
function stageOwnSkill(home: string): { path: string; link: string } {
  const path = join(home, '.agents', 'skills', SKILL_NAME)
  const link = join(home, '.cursor', 'skills', SKILL_NAME)
  mkdirSync(join(path, 'docs'), { recursive: true })
  mkdirSync(join(home, '.cursor', 'skills'), { recursive: true })
  writeFileSync(join(path, 'SKILL.md'), SKILL_TEXT)
  writeFileSync(join(path, 'docs', 'ideas.md'), 'ideas')
  symlinkSync(path, link)
  return { path, link }
}

/** Run a command in a shell, as Terminal or an AI agent does. */
function runOutside(command: string): number | null {
  return spawnSync('/bin/sh', ['-c', command]).status
}

/** Start the app, run the steps, and quit it. */
async function withApp(
  home: string,
  steps: (window: Page) => Promise<void>,
): Promise<void> {
  const app = await launchIsolatedElectron(home)
  try {
    const window = await app.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await waitForInitialScan(window)
    await steps(window)
  } finally {
    await app.close()
  }
}

/** Narrow the list to the skill and return its card. */
async function showCard(window: Page): Promise<Locator> {
  await dispatchAction(window, {
    type: 'ui/setSearchQuery',
    payload: SKILL_NAME,
  })
  return window.locator(`[data-skill-name="${SKILL_NAME}"]`)
}

test('a skill protected in the dialog survives rm -rf on the whole skills folder while the app is closed', async ({
  isolatedHome,
}) => {
  // Arrange
  const { path } = stageOwnSkill(isolatedHome)
  const skillsFolder = join(isolatedHome, '.agents', 'skills')
  await withApp(isolatedHome, async (window) => {
    const card = await showCard(window)
    await card.getByRole('button', { name: 'Protect my-notes' }).click()
    const dialog = window.getByRole('dialog', { name: 'Protect my-notes?' })
    await expect(dialog.getByText(path)).toBeVisible()
    await dialog.getByRole('button', { name: 'Protect', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(card.getByText('Protected', { exact: true })).toBeVisible()
  })
  expect(readdirSync(skillsFolder).length).toBeGreaterThan(1)

  // Act
  const exitCode = runOutside(`rm -rf '${skillsFolder}'`)

  // Assert
  expect(exitCode).not.toBe(0)
  expect(readdirSync(skillsFolder)).toEqual([SKILL_NAME])
  expect(readFileSync(join(path, 'SKILL.md'), 'utf8')).toBe(SKILL_TEXT)
  expect(readFileSync(join(path, 'docs', 'ideas.md'), 'utf8')).toBe('ideas')
  await withApp(isolatedHome, async (window) => {
    const card = await showCard(window)
    await expect(card.getByText('Protected', { exact: true })).toBeVisible()
  })
})

test('a skill deleted by force shows as missing at the next launch, and Restore brings back files and links', async ({
  isolatedHome,
}) => {
  // Arrange
  const { path, link } = stageOwnSkill(isolatedHome)
  await withApp(isolatedHome, async (window) => {
    await protectSkills(window, [path])
  })
  expect(runOutside(`chmod -R u+w '${path}' && rm -rf '${path}'`)).toBe(0)
  rmSync(link)

  // Act
  await withApp(isolatedHome, async (window) => {
    await expect(window.getByText('my-notes is missing.')).toBeVisible()
    await window.getByRole('button', { name: 'Restore my-notes…' }).click()
    const dialog = window.getByRole('dialog', { name: 'my-notes is missing' })
    await dialog.getByRole('button', { name: 'Restore', exact: true }).click()

    // Assert
    await expect(dialog).toHaveCount(0)
    const card = await showCard(window)
    await expect(card.getByText('Protected', { exact: true })).toBeVisible()
    await expect(window.getByLabel('Protect notices')).toHaveCount(0)
  })
  expect(readFileSync(join(path, 'SKILL.md'), 'utf8')).toBe(SKILL_TEXT)
  expect(readFileSync(join(path, 'docs', 'ideas.md'), 'utf8')).toBe('ideas')
  expect(readlinkSync(link)).toBe(path)
  expect(runOutside(`rm -rf '${path}'`)).not.toBe(0)
})

test('an overwritten skill gets its earlier text back, saved when the user returned to the window', async ({
  isolatedHome,
  appWindow,
}) => {
  // Arrange
  const { path } = stageOwnSkill(isolatedHome)
  await waitForInitialScan(appWindow)
  await protectSkills(appWindow, [path])
  writeFileSync(join(path, 'SKILL.md'), `${SKILL_TEXT}\nBad edit by an agent\n`)
  await appWindow.evaluate(() => window.dispatchEvent(new Event('focus')))
  const card = await showCard(appWindow)

  // Act
  await card.getByRole('button', { name: 'Protected: my-notes' }).click()
  const dialog = appWindow.getByRole('dialog', {
    name: 'my-notes is protected',
  })
  await expect(dialog.getByRole('radio')).toHaveCount(2)
  await dialog.getByRole('radio', { name: /First version/ }).check()
  await dialog.getByRole('button', { name: 'Restore' }).click()

  // Assert
  await expect(dialog).toHaveCount(0)
  await expect(card.getByText('Protected', { exact: true })).toBeVisible()
  expect(readFileSync(join(path, 'SKILL.md'), 'utf8')).toBe(SKILL_TEXT)
})

test('Delete works right after Unprotect, without a manual refresh', async ({
  isolatedHome,
  appWindow,
}) => {
  // Arrange
  const { path } = stageOwnSkill(isolatedHome)
  await waitForInitialScan(appWindow)
  await protectSkills(appWindow, [path])
  const card = await showCard(appWindow)
  await card.getByRole('button', { name: 'Protected: my-notes' }).click()

  // Act
  await appWindow
    .getByRole('dialog', { name: 'my-notes is protected' })
    .getByRole('button', { name: 'Unprotect' })
    .click()
  await expect(appWindow.getByRole('dialog')).toHaveCount(0)
  await card.hover()
  await card.getByRole('button', { name: 'Delete my-notes' }).click()
  await appWindow
    .getByRole('dialog', { name: 'Delete my-notes?' })
    .getByRole('button', { name: 'Delete', exact: true })
    .click()

  // Assert
  await expect(card).toHaveCount(0)
  expect(existsSync(path)).toBe(false)
})

test('names that an older version saved are protected on the disk once, and the notice explains each group', async ({
  isolatedHome,
  appWindow,
}) => {
  // Arrange — the shape v0.41.0 saved. `azure-ai` is downloaded, `docs` is gone.
  const { path } = stageOwnSkill(isolatedHome)
  await waitForInitialScan(appWindow)
  await appWindow.addInitScript(() => {
    if (sessionStorage.getItem('did-seed') !== null) return
    sessionStorage.setItem('did-seed', 'yes')
    const key = 'skills-desktop-state'
    const saved = JSON.parse(localStorage.getItem(key) ?? '{"state":{}}')
    saved.version = 8
    saved.state.protect = {
      items: [
        { name: 'my-notes', identity: { dev: 16777229, ino: 12345 } },
        { name: 'azure-ai' },
        { name: 'docs' },
      ],
    }
    localStorage.setItem(key, JSON.stringify(saved))
  })

  // Act
  await appWindow.reload()
  await waitForInitialScan(appWindow)

  // Assert
  const notices = appWindow.getByRole('region', { name: 'Protect notices' })
  await expect(notices).toContainText('unprotect them first: my-notes')
  await expect(notices).toContainText('downloaded again: azure-ai')
  await expect(notices).toContainText('No longer installed: docs')
  expect(lstatSync(path).mode & 0o222).toBe(0)
  const card = await showCard(appWindow)
  await expect(card.getByText('Protected', { exact: true })).toBeVisible()
  await expect
    .poll(async () =>
      appWindow.evaluate(() => {
        const saved = JSON.parse(
          localStorage.getItem('skills-desktop-state') ?? '{}',
        )
        return saved.state?.protect?.items
      }),
    )
    .toEqual([])

  // Act — the next start has nothing left to hand over.
  await appWindow.reload()
  await waitForInitialScan(appWindow)

  // Assert
  await expect(
    (await showCard(appWindow)).getByText('Protected', { exact: true }),
  ).toBeVisible()
  await expect(notices).toHaveCount(0)
})

test('backups stay out of the skills folder, and only the user can read them', async ({
  isolatedHome,
  appWindow,
}) => {
  // Arrange
  const { path } = stageOwnSkill(isolatedHome)
  await waitForInitialScan(appWindow)
  const skillsFolder = join(isolatedHome, '.agents', 'skills')
  const before = readdirSync(skillsFolder)

  // Act
  await protectSkills(appWindow, [path])

  // Assert
  const store = join(isolatedHome, 'userData', 'protected-skills')
  const [record] = readdirSync(store)
  expect(record).toMatch(/^my-notes-[a-f0-9]{8}$/)
  expect(lstatSync(join(store, record)).mode & 0o077).toBe(0)
  expect(readdirSync(skillsFolder)).toEqual(before)
})
