import { randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, join } from 'node:path'

import type { Locator, Page } from '@playwright/test'

import { test, expect } from '../fixtures/electron-app'
import {
  dispatchAction,
  protectSkills,
  refreshAgentsState,
  refreshSkillsState,
  waitForInitialScan,
} from '../helpers/redux'
import {
  canReadUserTrash,
  cleanupTrashEntries,
  diffUserTrash,
  findTrashEntriesByRunId,
  isSameVolumeAsUserTrash,
  snapshotUserTrash,
} from '../helpers/user-trash'

/**
 * The list a deletion toast opens must match the disk. These specs delete
 * through the real UI, open `View`, and compare every row with what is really
 * gone, because a list that is wrong is worse than the old count.
 */

/**
 * Create a source skill in the isolated HOME.
 * @param isolatedHome - Test HOME from the Electron fixture.
 * @param name - Folder name of the skill.
 * @returns Path of the skill folder.
 * @example stageSkill(home, 'task') // '<home>/.agents/skills/task'
 */
function stageSkill(isolatedHome: string, name: string): string {
  const skillPath = join(isolatedHome, '.agents', 'skills', name)
  mkdirSync(skillPath, { recursive: true })
  writeFileSync(join(skillPath, 'SKILL.md'), `# ${name}\n\nE2E fixture.\n`)
  return skillPath
}

/**
 * List the full paths of a folder's direct children.
 * @param folder - Folder that may be gone already.
 * @returns Sorted paths; empty when the folder is gone.
 * @example childPaths('/tmp/home/.warp/skills')
 */
function childPaths(folder: string): string[] {
  return existsSync(folder)
    ? readdirSync(folder)
        .map((name) => join(folder, name))
        .sort()
    : []
}

/**
 * Read the red rows of the open list as kind and path.
 * @param dialog - The open deleted items dialog.
 * @returns Rows sorted by path. A row in another state fails the parse, so a
 * restored row can never count as deleted.
 * @example await readDeletedRows(dialog) // [{ path: '/tmp/a', kind: 'symlink' }]
 */
async function readDeletedRows(
  dialog: Locator,
): Promise<Array<{ path: string; kind: string }>> {
  const texts = await dialog
    .getByTestId('deleted-items-list')
    .getByRole('listitem')
    .allTextContents()
  return texts
    .map((text) => {
      const match = /^Deleted (\/.+)(folder|symlink|file)$/.exec(text)
      if (!match) throw new Error(`Unexpected row: ${text}`)
      return { path: match[1], kind: match[2] }
    })
    .sort((a, b) => a.path.localeCompare(b.path))
}

/**
 * Tick skills by name, as the card checkboxes do.
 * @param page - Renderer window.
 * @param names - Skill names to select.
 * @example await selectSkills(appWindow, ['task'])
 */
async function selectSkills(page: Page, names: string[]): Promise<void> {
  for (const name of names) {
    await dispatchAction(page, {
      type: 'skills/toggleSelection',
      payload: name,
    })
  }
}

test('View after deleting hidden agents’ folders lists exactly the paths that left the disk', async ({
  appWindow,
  isolatedHome,
}) => {
  // Arrange: OS Trash is uid-based even with isolated HOME; only our unique fixture is cleaned up.
  test.skip(
    !canReadUserTrash(),
    'OS Trash inspection is unavailable for safe fixture cleanup',
  )
  test.skip(
    !isSameVolumeAsUserTrash(isolatedHome),
    'Isolated HOME must share the OS Trash volume',
  )
  const runId = randomUUID()
  const keptName = `list-kept-${runId}`
  const linkedName = `list-linked-${runId}`
  const localName = `list-local-${runId}`
  const keptSource = stageSkill(isolatedHome, keptName)
  const linkedSource = stageSkill(isolatedHome, linkedName)
  const clinePath = join(isolatedHome, '.cline', 'skills')
  const warpPath = join(isolatedHome, '.warp', 'skills')
  for (const agentPath of [clinePath, warpPath]) {
    mkdirSync(agentPath, { recursive: true })
    symlinkSync(linkedSource, join(agentPath, linkedName))
    // A real folder and a file: a delete takes them too, and the scan shows neither as a link.
    mkdirSync(join(agentPath, localName))
    writeFileSync(join(agentPath, localName, 'SKILL.md'), `# ${localName}\n`)
    writeFileSync(join(agentPath, `${localName}.txt`), 'notes\n')
  }
  symlinkSync(keptSource, join(clinePath, keptName))
  await waitForInitialScan(appWindow)
  await refreshSkillsState(appWindow)
  await refreshAgentsState(appWindow)
  await appWindow.evaluate(async () => {
    await window.electron.settings.set({ hiddenAgentIds: ['cline', 'warp'] })
  })
  await protectSkills(appWindow, [keptSource])
  const pathsBefore = [...childPaths(clinePath), ...childPaths(warpPath)]
  expect(pathsBefore).toHaveLength(7)
  const trashBefore = snapshotUserTrash()

  try {
    // Act
    await appWindow
      .getByRole('button', { name: 'Hidden agent actions' })
      .click()
    await appWindow
      .getByRole('menuitem', { name: 'Delete skills folders...' })
      .click()
    await appWindow
      .getByRole('button', { name: 'Delete folders', exact: true })
      .click()
    await appWindow.getByRole('button', { name: 'View', exact: true }).click()

    // Assert: the rows are the difference between the disk before and after.
    const dialog = appWindow.getByRole('dialog', { name: 'Deleted 6 items' })
    await expect(dialog).toBeVisible()
    // Keys must reach the list, not the page behind it.
    await expect(
      dialog.getByRole('heading', { name: 'Deleted 6 items' }),
    ).toBeFocused()
    const pathsAfter = new Set([
      ...childPaths(clinePath),
      ...childPaths(warpPath),
    ])
    expect([...pathsAfter]).toEqual([join(clinePath, keptName)])
    expect((await readDeletedRows(dialog)).map(({ path }) => path)).toEqual(
      pathsBefore
        .filter((path) => !pathsAfter.has(path))
        .sort((a, b) => a.localeCompare(b)),
    )
    expect(await readDeletedRows(dialog)).toContainEqual({
      path: join(warpPath, localName),
      kind: 'folder',
    })
    await expect(
      dialog.getByRole('region', { name: 'Kept 1 protected item' }),
    ).toContainText(join(clinePath, keptName))

    // The name that the header gives for the Trash is really there.
    const trashNote = await dialog
      .getByText(/^In Trash as skills\.trash-/)
      .textContent()
    expect(
      diffUserTrash(trashBefore).newPaths.map((path) => basename(path)),
    ).toContain(trashNote?.replace('In Trash as ', ''))

    // The toast shares the corner with Done, so it has to be behind the dialog (z-50).
    const toaster = appWindow.locator('[data-sonner-toaster]')
    await expect(toaster).toHaveCSS('z-index', '40')

    // The toast is still there after the list closes, in front again.
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(toaster).toHaveCSS('z-index', '999999999')
    await expect(
      appWindow.getByRole('button', { name: 'View', exact: true }),
    ).toBeVisible()

    // Act: close the toast before its 15 seconds end.
    // protects=the toast of the hidden agents can be closed; fails_when=it stays
    // or the Trash entry is gone; no_claim=other delete flows.
    await appWindow.getByRole('button', { name: 'Close toast' }).click()

    // Assert: only the toast is gone.
    await expect(appWindow.locator('[data-sonner-toast]')).toHaveCount(0)
    expect(
      diffUserTrash(trashBefore).newPaths.map((path) => basename(path)),
    ).toContain(trashNote?.replace('In Trash as ', ''))
    expect(childPaths(clinePath)).toEqual([join(clinePath, keptName)])
  } finally {
    cleanupTrashEntries(
      findTrashEntriesByRunId(diffUserTrash(trashBefore).newPaths, runId),
    )
  }
})

test('Undo inside the list brings the skill and its links back, and the rows say so', async ({
  appWindow,
  isolatedHome,
}) => {
  // Arrange
  const skillName = 'deleted-items-undo'
  const sourcePath = stageSkill(isolatedHome, skillName)
  const linkPaths = ['.cursor', '.codex'].map((agentFolder) => {
    const agentPath = join(isolatedHome, agentFolder, 'skills')
    mkdirSync(agentPath, { recursive: true })
    const linkPath = join(agentPath, skillName)
    symlinkSync(sourcePath, linkPath)
    return linkPath
  })
  await waitForInitialScan(appWindow)
  await refreshSkillsState(appWindow)
  await selectSkills(appWindow, [skillName])
  await appWindow
    .getByRole('button', { name: 'Move selected skill to app trash' })
    .click()
  await appWindow.getByRole('button', { name: 'Delete', exact: true }).click()

  // Act: open the list while the countdown runs.
  await appWindow.getByRole('button', { name: 'View', exact: true }).click()
  const deletedDialog = appWindow.getByRole('dialog', {
    name: 'Deleted 1 skill',
  })
  await expect(deletedDialog).toBeVisible()
  for (const path of [sourcePath, ...linkPaths]) {
    expect(() => lstatSync(path)).toThrow(/ENOENT/)
  }
  expect(await readDeletedRows(deletedDialog)).toEqual(
    [
      { path: sourcePath, kind: 'folder' },
      ...linkPaths.map((path) => ({ path, kind: 'symlink' })),
    ].sort((a, b) => a.path.localeCompare(b.path)),
  )
  await deletedDialog.getByRole('button', { name: 'Undo', exact: true }).click()

  // Assert
  const restoredDialog = appWindow.getByRole('dialog', {
    name: 'Restored 1 skill',
  })
  await expect(restoredDialog).toBeVisible()
  expect(existsSync(join(sourcePath, 'SKILL.md'))).toBe(true)
  for (const linkPath of linkPaths) {
    expect(readlinkSync(linkPath)).toBe(sourcePath)
  }
  await expect(
    restoredDialog
      .getByTestId('deleted-items-list')
      .getByRole('listitem')
      .filter({ hasText: /^Restored / }),
  ).toHaveCount(3)
  await expect(
    restoredDialog.getByRole('button', { name: 'Undo', exact: true }),
  ).toHaveCount(0)
  // The toast offered the same Undo, so it must not offer it a second time.
  await restoredDialog.getByRole('button', { name: 'Done' }).click()
  await expect(
    appWindow.getByRole('button', { name: /^Undo delete of/ }),
  ).toHaveCount(0)
})

test('a bulk unlink counts and lists only the links it removed itself', async ({
  appWindow,
  isolatedHome,
}) => {
  // Arrange: two links are reviewed, and one disappears before the confirmation.
  const names = ['unlink-list-one', 'unlink-list-two']
  const cursorPath = join(isolatedHome, '.cursor', 'skills')
  mkdirSync(cursorPath, { recursive: true })
  for (const name of names) {
    symlinkSync(stageSkill(isolatedHome, name), join(cursorPath, name))
  }
  await waitForInitialScan(appWindow)
  await refreshSkillsState(appWindow)
  await dispatchAction(appWindow, {
    type: 'ui/selectAgent',
    payload: 'cursor',
  })
  await selectSkills(appWindow, names)
  await appWindow
    .getByRole('button', { name: 'Unlink 2 selected skills from Cursor' })
    .click()
  rmSync(join(cursorPath, 'unlink-list-one'))

  // Act
  await appWindow.getByRole('button', { name: 'Unlink', exact: true }).click()

  // Assert
  await expect(
    appWindow.getByText('Unlinked 1 skill from Cursor. 1 was already gone.'),
  ).toBeVisible()
  await appWindow.getByRole('button', { name: 'View', exact: true }).click()
  const dialog = appWindow.getByRole('dialog', {
    name: 'Unlinked 1 skill from Cursor',
  })
  await expect(dialog).toBeVisible()
  await expect(
    dialog.getByRole('heading', { name: 'Unlinked 1 skill from Cursor' }),
  ).toBeFocused()
  expect(await readDeletedRows(dialog)).toEqual([
    { path: join(cursorPath, 'unlink-list-two'), kind: 'symlink' },
  ])
  expect(() => lstatSync(join(cursorPath, 'unlink-list-two'))).toThrow(/ENOENT/)
  for (const name of names) {
    expect(
      existsSync(join(isolatedHome, '.agents', 'skills', name, 'SKILL.md')),
    ).toBe(true)
  }
})

test('View opens the list in front of the skill details, and Escape closes only the list', async ({
  appWindow,
  isolatedHome,
}) => {
  // Arrange: with the Inspector hidden, a skill opens in a dialog of its own.
  const deletedPath = stageSkill(isolatedHome, 'list-over-details-deleted')
  stageSkill(isolatedHome, 'list-over-details-open')
  await waitForInitialScan(appWindow)
  await refreshSkillsState(appWindow)
  await appWindow.getByRole('button', { name: 'Hide Inspector' }).click()
  await dispatchAction(appWindow, {
    type: 'ui/setSearchQuery',
    payload: 'list-over-details',
  })
  await selectSkills(appWindow, ['list-over-details-deleted'])
  await appWindow
    .getByRole('button', { name: 'Move selected skill to app trash' })
    .click()
  await appWindow.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(
    appWindow.getByRole('button', { name: 'View', exact: true }),
  ).toBeVisible()
  await appWindow
    .locator('[data-skill-name="list-over-details-open"]')
    .getByText('list-over-details-open', { exact: true })
    .click()
  const details = appWindow.getByRole('dialog', {
    name: 'list-over-details-open',
  })
  await expect(details).toBeVisible()

  // Act: the toast stays usable above the details.
  await appWindow.locator('[data-sonner-toaster]').getByText('View').click()

  // Assert
  const list = appWindow.getByRole('dialog', { name: 'Deleted 1 skill' })
  await expect(
    list.getByRole('heading', { name: 'Deleted 1 skill' }),
  ).toBeFocused()
  await expect(list.getByText(deletedPath, { exact: true })).toBeVisible()
  await list.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(
    appWindow.getByRole('dialog', { name: 'Restored 1 skill' }),
  ).toBeVisible()
  // Undo takes the toast away, so its View button cannot get the focus back.
  await expect(appWindow.locator('[data-sonner-toast]')).toHaveCount(0)
  await appWindow.keyboard.press('Escape')
  await expect(
    appWindow.getByRole('dialog', { name: 'Restored 1 skill' }),
  ).toHaveCount(0)
  await expect(details).toBeVisible()
  // The keyboard goes on in the details, not on the page behind them.
  await expect
    .poll(async () =>
      details.evaluate((dialog) => dialog.contains(document.activeElement)),
    )
    .toBe(true)
  expect(existsSync(join(deletedPath, 'SKILL.md'))).toBe(true)
})
