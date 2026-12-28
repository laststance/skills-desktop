import {
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test as baseTest, type Page } from '@playwright/test'

import { launchIsolatedElectron } from '../fixtures/electron-app'
import {
  countSourceSkillDirs,
  countValidSymlinks,
  entryKind,
  readSkillLock,
  snapshotProtectedDirectory,
  trashEntriesForSkill,
} from '../helpers/filesystem-truth'
import { getStoreState, waitForInitialScan } from '../helpers/redux'

/** Mirrors `UNDO_WINDOW_MS` in `src/shared/constants.ts`. */
const UNDO_WINDOW_MS_FOR_TEST = 15_000

/** Time allowed after the undo window for the app to rewrite the skill lock. */
const LOCK_REWRITE_MARGIN_MS = 3_000

const AZURE_AI_SKILL_MD =
  '---\nname: azure-ai\ndescription: Skill the real-filesystem lane deletes\n---\n\n# Azure AI\n'

/** Relative link target, the form the skills CLI writes for Continue. */
const AZURE_AI_LINK_TARGET = '../../.agents/skills/azure-ai'

const SAMPLE_SKILL_LOCK_ROW = {
  source: 'acme/sample-skills',
  sourceType: 'github',
  sourceUrl: 'https://github.com/acme/sample-skills.git',
  skillPath: 'skills/sample-skill/SKILL.md',
  skillFolderHash: '1111111111111111111111111111111111111111',
  installedAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

/** Skill lock before the test deletes anything: azure-ai plus one other row. */
const SEEDED_LOCK = {
  version: 3,
  skills: {
    'azure-ai': {
      source: 'microsoft/azure-skills',
      sourceType: 'github',
      sourceUrl: 'https://github.com/microsoft/azure-skills.git',
      skillPath: 'skills/azure-ai/SKILL.md',
      skillFolderHash: '0000000000000000000000000000000000000000',
      installedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    'sample-skill': SAMPLE_SKILL_LOCK_ROW,
  },
  dismissed: {},
}

/**
 * Creates the throwaway HOME the lane runs in, before the app launches.
 *
 * It holds `azure-ai` as an installed skill (folder, lock row, Continue link).
 * It also holds `sample-skill` and one skill each for Claude Code and Cursor,
 * so a delete that removes too much is visible.
 *
 * @returns Absolute path of the new HOME; the caller deletes it.
 * @example const home = await createSeededHome()
 */
async function createSeededHome(): Promise<string> {
  // The real path, because macOS reaches its temp folder through a symlink.
  const home = await realpath(
    await mkdtemp(join(tmpdir(), 'skills-desktop-real-fs-home-')),
  )
  for (const [agentDir, skillName, skillMd] of [
    ['.agents', 'azure-ai', AZURE_AI_SKILL_MD],
    [
      '.agents',
      'sample-skill',
      '---\nname: sample-skill\ndescription: Must survive\n---\n',
    ],
    [
      '.claude',
      'claude-only',
      '---\nname: claude-only\ndescription: Must survive\n---\n',
    ],
    [
      '.cursor',
      'cursor-only',
      '---\nname: cursor-only\ndescription: Must survive\n---\n',
    ],
  ]) {
    const skillDir = join(home, agentDir, 'skills', skillName)
    await mkdir(skillDir, { recursive: true })
    await writeFile(join(skillDir, 'SKILL.md'), skillMd)
  }
  const continueSkillsDir = join(home, '.continue', 'skills')
  await mkdir(continueSkillsDir, { recursive: true })
  await symlink(AZURE_AI_LINK_TARGET, join(continueSkillsDir, 'azure-ai'))
  await symlink(
    '../../.agents/skills/sample-skill',
    join(continueSkillsDir, 'sample-skill'),
  )
  await writeFile(
    join(home, '.agents', '.skill-lock.json'),
    JSON.stringify(SEEDED_LOCK),
  )
  return home
}

/** Runs the app against a seeded throwaway HOME that is deleted afterwards. */
const test = baseTest.extend<{ laneHome: string; appWindow: Page }>({
  // Playwright reads the destructured fixture names, so `{}` must stay.
  // eslint-disable-next-line no-empty-pattern
  laneHome: async ({}, use) => {
    const home = await createSeededHome()
    // Playwright's fixture callback is named `use`; this is not a React Hook.
    // react-doctor-disable-next-line react-hooks/rules-of-hooks
    await use(home)
    await rm(home, { recursive: true, force: true })
  },
  appWindow: async ({ laneHome }, use) => {
    const emptyPathDir = join(laneHome, 'empty-path')
    await mkdir(emptyPathDir)
    const app = await launchIsolatedElectron(laneHome, {
      // The app inherits this process's environment, and this variable would
      // move the skill lock out of the throwaway HOME.
      XDG_STATE_HOME: '',
      // Deleting must work without npx, node, git or gh on PATH.
      PATH: emptyPathDir,
    })
    try {
      const window = await app.firstWindow()
      await waitForInitialScan(window)
      // react-doctor-disable-next-line react-hooks/rules-of-hooks
      await use(window)
    } finally {
      await app.close()
    }
  },
})

/**
 * Selects what the app shows about azure-ai, the source folder and Continue.
 * @param state - Serialized renderer Redux state.
 * @returns The azure-ai row plus the two counts, in plain serializable form.
 * @example selectDisplayedState(store.getState())
 */
function selectDisplayedState(state: unknown) {
  const root = state as {
    skills: {
      items: Array<{
        name: string
        symlinks: Array<{ agentId: string; status: string }>
      }>
    }
    agents: { items: Array<{ id: string; skillCount: number }> }
    ui: { sourceStats: { skillCount: number } | null }
  }
  const azureAi = root.skills.items.find((skill) => skill.name === 'azure-ai')
  return {
    azureAiListed: Boolean(azureAi),
    continueLinkStatus:
      azureAi?.symlinks.find((link) => link.agentId === 'continue')?.status ??
      null,
    sourceSkillCount: root.ui.sourceStats?.skillCount ?? null,
    continueLinkedCount:
      root.agents.items.find((agent) => agent.id === 'continue')?.skillCount ??
      null,
  }
}

/**
 * Measures the disk directly and reads what the app displays, side by side, so
 * every step of the test can compare both with one expected value.
 * @param page - Electron renderer page.
 * @param home - Throwaway HOME the app runs in.
 * @returns Disk facts under `disk`, Redux facts under `displayed`.
 * @example expect(await measureDiskAndDisplay(page, home)).toEqual({ ... })
 */
async function measureDiskAndDisplay(page: Page, home: string) {
  const sourceSkillsDir = join(home, '.agents', 'skills')
  const continueSkillsDir = join(home, '.continue', 'skills')
  const appTrashDir = join(home, '.agents', '.trash')
  return {
    disk: {
      azureAiFolder: await entryKind(join(sourceSkillsDir, 'azure-ai')),
      azureAiContinueLink: await entryKind(join(continueSkillsDir, 'azure-ai')),
      azureAiTrashEntries: (await trashEntriesForSkill(appTrashDir, 'azure-ai'))
        .length,
      sourceSkillCount: await countSourceSkillDirs(sourceSkillsDir),
      continueLinkedCount: await countValidSymlinks(continueSkillsDir),
      lock: await readSkillLock(join(home, '.agents', '.skill-lock.json')),
    },
    displayed: await getStoreState(page, selectDisplayedState),
  }
}

/**
 * Deletes azure-ai the way a user does: tick the row, press the list header's
 * delete button, confirm.
 * @param page - Electron renderer page.
 * @returns Resolves once the confirmation is clicked, not once the delete ends.
 * @example await deleteAzureAiFromTheList(page)
 */
async function deleteAzureAiFromTheList(page: Page): Promise<void> {
  const azureAiCard = page.locator('[data-skill-name="azure-ai"]')
  await azureAiCard.hover()
  await azureAiCard.getByRole('checkbox', { name: 'Select azure-ai' }).click()
  await page
    .getByRole('group', { name: 'List header' })
    .getByRole('button', { name: 'Move selected skill to app trash' })
    .click()
  await expect(
    page.getByRole('heading', { name: 'Delete 1 skill?' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
}

/**
 * Fails when the Claude Code or Cursor skills folder differs from what the lane
 * seeded. Runs after every delete and undo, because neither may touch them.
 * @param home - Throwaway HOME the app runs in.
 * @returns Nothing; the assertions carry the failure.
 * @example await expectClaudeAndCursorSkillsUntouched(home)
 */
async function expectClaudeAndCursorSkillsUntouched(
  home: string,
): Promise<void> {
  expect(
    await snapshotProtectedDirectory(join(home, '.claude', 'skills')),
  ).toEqual({
    status: 'present',
    entries: [{ name: 'claude-only', kind: 'directory', target: null }],
  })
  expect(
    await snapshotProtectedDirectory(join(home, '.cursor', 'skills')),
  ).toEqual({
    status: 'present',
    entries: [{ name: 'cursor-only', kind: 'directory', target: null }],
  })
}

test('Undo keeps a deleted skill with its lock row, and letting the undo window end removes folder, link and lock row', async ({
  laneHome,
  appWindow,
}) => {
  // protects: the chain from the production delete UI to the real folder,
  // Continue symlink, app trash, skill lock and displayed state.
  // fails_when: a delete drops the lock row while Undo is still possible, Undo
  // loses the folder, link or row, an expired delete leaves any of them behind,
  // another skill is touched, or the display disagrees with the disk.
  // no_claim: this single lifecycle does not prove every matrix permutation,
  // and an empty PATH cannot detect a subprocess started by absolute path.

  // Arrange — the seeded skill is installed, locked and displayed.
  await expect
    .poll(async () => measureDiskAndDisplay(appWindow, laneHome), {
      timeout: 20_000,
    })
    .toEqual({
      disk: {
        azureAiFolder: 'directory',
        azureAiContinueLink: 'symlink',
        azureAiTrashEntries: 0,
        sourceSkillCount: 2,
        continueLinkedCount: 2,
        lock: SEEDED_LOCK,
      },
      displayed: {
        azureAiListed: true,
        continueLinkStatus: 'valid',
        sourceSkillCount: 2,
        continueLinkedCount: 2,
      },
    })
  const agentSidebar = appWindow.getByRole('complementary', {
    name: 'Agent sidebar',
  })
  await expect(
    agentSidebar.getByText('2 skills', { exact: true }),
  ).toBeVisible()
  await expect(
    agentSidebar.getByRole('button', {
      name: /^Filter skills by Continue \(2 linked/,
    }),
  ).toBeVisible()
  const azureAiCard = appWindow.locator('[data-skill-name="azure-ai"]')
  await expect(azureAiCard).toBeVisible()

  // Act — first delete.
  await deleteAzureAiFromTheList(appWindow)

  // Assert — folder and link are gone, but the lock row stays while Undo works.
  await expect
    .poll(async () => measureDiskAndDisplay(appWindow, laneHome), {
      timeout: 10_000,
    })
    .toEqual({
      disk: {
        azureAiFolder: null,
        azureAiContinueLink: null,
        azureAiTrashEntries: 1,
        sourceSkillCount: 1,
        continueLinkedCount: 1,
        lock: SEEDED_LOCK,
      },
      displayed: {
        azureAiListed: false,
        continueLinkStatus: null,
        sourceSkillCount: 1,
        continueLinkedCount: 1,
      },
    })
  await expect(azureAiCard).toHaveCount(0)
  await expectClaudeAndCursorSkillsUntouched(laneHome)

  // Act — undo the first delete, then wait past the undo window it opened. An
  // eviction timer that Undo failed to cancel would fire inside this wait.
  await appWindow
    .getByRole('button', { name: 'Undo delete of 1 skill' })
    .click()
  await expect(azureAiCard).toBeVisible()
  await appWindow.waitForTimeout(
    UNDO_WINDOW_MS_FOR_TEST + LOCK_REWRITE_MARGIN_MS,
  )

  // Assert — everything is back as seeded, including the lock row.
  expect(await measureDiskAndDisplay(appWindow, laneHome)).toEqual({
    disk: {
      azureAiFolder: 'directory',
      azureAiContinueLink: 'symlink',
      azureAiTrashEntries: 0,
      sourceSkillCount: 2,
      continueLinkedCount: 2,
      lock: SEEDED_LOCK,
    },
    displayed: {
      azureAiListed: true,
      continueLinkStatus: 'valid',
      sourceSkillCount: 2,
      continueLinkedCount: 2,
    },
  })
  expect(
    await readFile(
      join(laneHome, '.agents', 'skills', 'azure-ai', 'SKILL.md'),
      'utf8',
    ),
  ).toBe(AZURE_AI_SKILL_MD)
  expect(
    await readlink(join(laneHome, '.continue', 'skills', 'azure-ai')),
  ).toBe(AZURE_AI_LINK_TARGET)
  await expectClaudeAndCursorSkillsUntouched(laneHome)

  // Act — second delete, left alone until its undo window ends.
  await deleteAzureAiFromTheList(appWindow)

  // Assert — the skill is in the app trash first, with its lock row intact.
  await expect
    .poll(async () => measureDiskAndDisplay(appWindow, laneHome), {
      timeout: 10_000,
    })
    .toEqual({
      disk: {
        azureAiFolder: null,
        azureAiContinueLink: null,
        azureAiTrashEntries: 1,
        sourceSkillCount: 1,
        continueLinkedCount: 1,
        lock: SEEDED_LOCK,
      },
      displayed: {
        azureAiListed: false,
        continueLinkStatus: null,
        sourceSkillCount: 1,
        continueLinkedCount: 1,
      },
    })

  // Assert — the ended undo window empties the app trash and removes only the
  // azure-ai row; the other skill keeps its folder, link and row.
  await expect
    .poll(async () => measureDiskAndDisplay(appWindow, laneHome), {
      timeout: UNDO_WINDOW_MS_FOR_TEST + 15_000,
    })
    .toEqual({
      disk: {
        azureAiFolder: null,
        azureAiContinueLink: null,
        azureAiTrashEntries: 0,
        sourceSkillCount: 1,
        continueLinkedCount: 1,
        lock: {
          version: 3,
          skills: { 'sample-skill': SAMPLE_SKILL_LOCK_ROW },
          dismissed: {},
        },
      },
      displayed: {
        azureAiListed: false,
        continueLinkStatus: null,
        sourceSkillCount: 1,
        continueLinkedCount: 1,
      },
    })
  await expect(azureAiCard).toHaveCount(0)
  await expectClaudeAndCursorSkillsUntouched(laneHome)
})
