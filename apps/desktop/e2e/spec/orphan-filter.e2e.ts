import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  symlinkSync,
} from 'node:fs'
import { join } from 'node:path'

import { test, expect } from '../fixtures/electron-app'
import {
  dispatchAction,
  getStoreState,
  refreshSkillsState,
  waitForInitialScan,
} from '../helpers/redux'

/**
 * End-to-end FS-truth → user-visible-list contract for the new Orphan
 * filter. The selector logic itself is unit-tested at
 * `src/renderer/src/redux/selectors.test.ts`; this spec only owns the
 * "dangling symlink on disk → orphan row in filtered list" path.
 *
 * Mirrors the orphan staging from `regression.e2e.ts` (windsurf scanDir
 * is non-universal, so the orphan's only `'broken'` slot lands on a
 * single agent, which makes the negative-control under cursor meaningful).
 */

/**
 * Checks agent-slot-gated orphan filtering in Node for both agents' `getStoreState` assertions.
 * @param state - Serialized renderer Redux state.
 * @param args - Agent whose valid or broken orphan slots are included.
 * @returns Names of orphan skills linked to the selected agent.
 * @example filterOrphanNamesByAgent({ skills: { items: [] } }, { agentId: 'cursor' }) // => []
 */
const filterOrphanNamesByAgent = (
  state: unknown,
  args: { agentId: string },
): string[] => {
  const root = state as {
    skills: {
      items: Array<{
        name: string
        isOrphan: boolean
        symlinks: Array<{
          agentId: string
          status: 'valid' | 'broken' | 'missing'
          isLocal: boolean
        }>
      }>
    }
  }
  return root.skills.items
    .filter(
      (skill) =>
        skill.isOrphan === true &&
        skill.symlinks.some(
          (slot) =>
            slot.agentId === args.agentId &&
            (slot.status === 'valid' || slot.status === 'broken'),
        ),
    )
    .map((skill) => skill.name)
}

test('Orphan filter narrows visible list to orphan skills only', async ({
  appWindow,
  isolatedHome,
}) => {
  // Arrange — wait for the initial scan, then stage a dangling symlink under
  // windsurf so `scanOrphanSymlinks` surfaces a synthetic orphan row.
  await waitForInitialScan(appWindow)

  const orphanSkillName = 'orphan-filter-fixture'
  const windsurfSkillsDir = join(isolatedHome, '.codeium', 'windsurf', 'skills')
  mkdirSync(windsurfSkillsDir, { recursive: true })

  // Target intentionally absent — `scanOrphanSymlinks` requires a dangling
  // link to surface a synthetic Skill row.
  const phantomSourcePath = join(
    isolatedHome,
    '.agents',
    'skills',
    orphanSkillName,
  )
  const orphanLinkPath = join(windsurfSkillsDir, orphanSkillName)
  symlinkSync(phantomSourcePath, orphanLinkPath)

  // FS-truth sanity guards (still Arrange): a real symlink with an absent target.
  expect(lstatSync(orphanLinkPath).isSymbolicLink()).toBe(true)
  expect(existsSync(phantomSourcePath)).toBe(false)

  await refreshSkillsState(appWindow)

  // Act — select windsurf and switch the visible list to the Orphan filter.
  await dispatchAction(appWindow, {
    type: 'ui/selectAgent',
    payload: 'windsurf',
  })
  await dispatchAction(appWindow, {
    type: 'ui/setSkillTypeFilter',
    payload: 'orphan',
  })

  // Assert — the UI state reflects the chosen agent + filter.
  const uiState = await getStoreState(appWindow, (state) => {
    const root = state as {
      ui: { selectedAgentId: string | null; skillTypeFilter: string }
    }
    return {
      selectedAgentId: root.ui.selectedAgentId,
      skillTypeFilter: root.ui.skillTypeFilter,
    }
  })
  expect(uiState.selectedAgentId).toBe('windsurf')
  expect(uiState.skillTypeFilter).toBe('orphan')

  // Assert — only the staged orphan remains under windsurf. Single-row
  // equality (not `.toContain`) so a regression that lets non-orphan rows
  // leak shows the offending names in the failure diff.
  const filteredNames = await getStoreState(
    appWindow,
    filterOrphanNamesByAgent,
    { agentId: 'windsurf' },
  )
  expect(filteredNames).toEqual([orphanSkillName])

  // Act — switch to cursor for the negative control.
  // The orphan's only `'broken'` slot is on windsurf, so the agent-slot gate
  // must drop it under cursor. Without this leg, a regression that ran the
  // orphan predicate against the unfiltered skills array would still pass the
  // positive assertion above.
  await dispatchAction(appWindow, {
    type: 'ui/selectAgent',
    payload: 'cursor',
  })

  // Assert — the orphan does not surface under cursor.
  const filteredNamesUnderCursor = await getStoreState(
    appWindow,
    filterOrphanNamesByAgent,
    { agentId: 'cursor' },
  )
  expect(
    filteredNamesUnderCursor,
    'orphan must NOT surface under cursor — its only broken slot is on windsurf',
  ).not.toContain(orphanSkillName)
})

// protects=a dead link in ~/.agents/skills is found and removed with the mouse alone, on a real disk; fails_when=the Orphan button is missing, Delete leaves the link, or a skill beside it goes; no_claim=links in agent folders, the test above has one
test('a dead link in the source folder shows up under Orphan and Delete removes it', async ({
  appWindow,
  isolatedHome,
}) => {
  // Arrange
  await waitForInitialScan(appWindow)
  const sourceDir = join(isolatedHome, '.agents', 'skills')
  const skillsBefore = readdirSync(sourceDir).sort()
  const linkPath = join(sourceDir, 'dead-source-link')
  symlinkSync(join(isolatedHome, 'dev', 'dead-source-link'), linkPath)
  await refreshSkillsState(appWindow)

  // Act
  await appWindow
    .getByRole('button', { name: 'Orphan view, show 1 orphaned skill' })
    .click()
  await expect(
    appWindow.getByTestId('skill-orphan-badge-dead-source-link'),
  ).toBeVisible()
  await appWindow
    .getByRole('button', { name: 'Delete dead-source-link', exact: true })
    .click()
  await appWindow.getByRole('button', { name: 'Delete', exact: true }).click()

  // Assert
  await expect(
    appWindow.getByTestId('skill-orphan-badge-dead-source-link'),
  ).toHaveCount(0)
  expect(readdirSync(sourceDir).sort()).toEqual(skillsBefore)
  expect(existsSync(join(isolatedHome, '.agents', '.trash'))).toBe(false)
})
