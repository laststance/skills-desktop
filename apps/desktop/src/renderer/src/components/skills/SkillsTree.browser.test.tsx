import { configureStore } from '@reduxjs/toolkit'
import { StrictMode, useState } from 'react'
import { Provider } from 'react-redux'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest'
import { userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import { SkillFilesProvider } from '@/renderer/src/hooks/SkillFilesProvider'
import agents from '@/renderer/src/redux/slices/agentsSlice'
import bookmarks from '@/renderer/src/redux/slices/bookmarkSlice'
import protection, {
  closeProtectDialog,
} from '@/renderer/src/redux/slices/protectionSlice'
import skills, {
  fetchSkills,
  inspectSkillFile,
} from '@/renderer/src/redux/slices/skillsSlice'
import ui, {
  selectAgent,
  toggleSortOrder,
} from '@/renderer/src/redux/slices/uiSlice'
import { paintPage, readContrast } from '@/renderer/src/test-utils/contrast'
import { protectSkills } from '@/renderer/src/test-utils/protection'
import type { SkillFilesListing } from '@/shared/skillFiles'
import {
  toAbsolutePath,
  toFileExtension,
  toFileName,
  toFileSizeBytes,
  toPosixRelativePath,
  toSkillName,
  toSymlinkCount,
  type Skill,
} from '@/shared/types'
import '@/renderer/src/styles/globals.css'

import { SkillsTree } from './SkillsTree'

const alpha: Skill = {
  name: toSkillName('alpha'),
  path: toAbsolutePath('/skills/alpha'),
  description: '',
  symlinks: [],
  symlinkCount: toSymlinkCount(0),
  isSource: true,
  isOrphan: false,
}
const beta: Skill = {
  ...alpha,
  name: toSkillName('beta'),
  path: toAbsolutePath('/skills/beta'),
}
const file = {
  name: toFileName('a\\b%.md'),
  path: toAbsolutePath('/skills/alpha/guides/a\\b%.md'),
  relativePath: toPosixRelativePath('guides/a\\b%.md'),
  extension: toFileExtension('.md'),
  size: toFileSizeBytes(10),
  previewable: 'text' as const,
}
const listing: SkillFilesListing = {
  status: 'complete',
  files: [file],
  issues: [],
  observedEntries: 2,
}
const listDetailed = vi.fn().mockResolvedValue(listing)
const cancelList = vi.fn().mockResolvedValue(undefined)

beforeEach(() => {
  listDetailed.mockReset().mockResolvedValue(listing)
  cancelList.mockClear()
  vi.stubGlobal('electron', {
    files: { listDetailed, cancelList },
    skills: { getAll: vi.fn().mockResolvedValue([alpha, beta]) },
  })
})
afterEach(() => vi.unstubAllGlobals())

/** Mounts the real public Pierre model with the production virtualizer and StrictMode lifecycle.
 * @example const { screen, store } = await fixture()
 */
async function fixture(selected = false, items = [alpha, beta]) {
  const store = configureStore({
    reducer: { skills, ui, agents, bookmarks, protection },
  })
  store.dispatch(fetchSkills.fulfilled(items, 'seed', undefined))
  if (selected)
    store.dispatch(inspectSkillFile({ skill: alpha, path: file.path }))
  function Harness() {
    const [collapse, setCollapse] = useState(0)
    const [expanded, setExpanded] = useState(false)
    const [visible, setVisible] = useState(true)
    return (
      <>
        <button
          type="button"
          disabled={!expanded}
          onClick={() => setCollapse((value) => value + 1)}
        >
          Collapse all
        </button>
        <div style={{ height: 220, width: 264 }}>
          {visible && (
            <SkillsTree
              collapseToken={collapse}
              onExpandedChange={(expanded) => setExpanded(expanded)}
            />
          )}
        </div>
        <button type="button">After tree</button>
        <button type="button" onClick={() => setVisible(false)}>
          Hide tree
        </button>
      </>
    )
  }
  const screen = await render(
    <StrictMode>
      <Provider store={store}>
        <SkillFilesProvider>
          <Harness />
        </SkillFilesProvider>
      </Provider>
    </StrictMode>,
  )
  return { screen, store }
}

test('renders 44px skill roots without listing collapsed skills and focuses without inspecting', async () => {
  // Arrange
  const { screen, store } = await fixture()
  // Act
  screen.getByRole('tree').element().focus()
  await userEvent.keyboard('{Home}{ArrowDown}')
  // Assert
  expect(listDetailed).not.toHaveBeenCalled()
  expect(store.getState().skills.selectedSkill).toBeNull()
  const root = screen.getByRole('treeitem', { name: 'beta', exact: true })
  await expect.element(root).toHaveAttribute('data-focused', 'true')
  expect(root.element().getBoundingClientRect().height).toBe(44)
  await expect.element(root).toHaveAttribute('aria-level', '1')
  await expect.element(root).toHaveAttribute('aria-posinset', '2')
})

test('expands once, keeps 36px children, and activates a literal backslash filename atomically', async () => {
  // Arrange
  const { screen, store } = await fixture()
  // Act
  await screen
    .getByRole('button', { name: 'Expand alpha', exact: true })
    .click()
  await screen.getByRole('treeitem', { name: 'guides', exact: true }).click()
  await screen.getByRole('treeitem', { name: 'a\\b%.md', exact: true }).click()
  // Assert
  expect(listDetailed).toHaveBeenCalledTimes(1)
  expect(store.getState().skills.selectedSkill?.path).toBe('/skills/alpha')
  expect(store.getState().skills.inspectedFile?.path).toBe(
    '/skills/alpha/guides/a\\b%.md',
  )
  expect(store.getState().skills.inspectorTabOverride).toBe('files')
  const child = screen.getByRole('treeitem', { name: 'a\\b%.md', exact: true })
  expect(child.element().getBoundingClientRect().height).toBe(36)
  await expect.element(child).toHaveAttribute('aria-level', '3')
  expect(screen.getByRole('tree').element().scrollWidth).toBeLessThanOrEqual(
    264,
  )
})

test('collapses all without IPC and restores focused descendants to their root', async () => {
  // Arrange
  const { screen } = await fixture()
  await screen
    .getByRole('button', { name: 'Expand alpha', exact: true })
    .click()
  await screen.getByRole('treeitem', { name: 'guides', exact: true }).click()
  await screen.getByRole('treeitem', { name: 'a\\b%.md', exact: true }).click()
  // Act
  await screen
    .getByRole('button', { name: 'Collapse all', exact: true })
    .click()
  // Assert
  await expect
    .element(screen.getByRole('treeitem', { name: 'alpha', exact: true }))
    .toHaveAttribute('aria-expanded', 'false')
  expect(listDetailed).toHaveBeenCalledTimes(1)
  await expect
    .element(screen.getByRole('treeitem', { name: 'alpha', exact: true }))
    .toHaveAttribute('data-focused', 'true')
})

test('reveals the inspected file on first entry without moving DOM focus', async () => {
  // Arrange / Act
  const { screen } = await fixture(true)
  // Assert
  await expect
    .element(screen.getByRole('treeitem', { name: 'a\\b%.md', exact: true }))
    .toBeVisible()
  expect(listDetailed).toHaveBeenCalledTimes(1)
  expect(document.activeElement?.getAttribute('role')).not.toBe('tree')
})

test('keeps another root expanded while a delayed first-entry file reveal completes', async () => {
  // Arrange
  let release: (value: SkillFilesListing) => void = () => undefined
  const pending = new Promise<SkillFilesListing>((resolve) => {
    release = resolve
  })
  listDetailed.mockImplementation(async (request) =>
    request.root === alpha.path ? pending : { ...listing, files: [] },
  )
  const { screen } = await fixture(true)
  await screen.getByRole('button', { name: 'Expand beta', exact: true }).click()
  // Act
  release(listing)
  // Assert
  await expect
    .element(screen.getByRole('treeitem', { name: 'a\\b%.md', exact: true }))
    .toBeVisible()
  await expect
    .element(screen.getByRole('treeitem', { name: 'beta', exact: true }))
    .toHaveAttribute('aria-expanded', 'true')
})

test('disables Collapse all when the expanded tree is removed from the panel', async () => {
  // Arrange
  const { screen } = await fixture()
  await screen
    .getByRole('button', { name: 'Expand alpha', exact: true })
    .click()
  await expect
    .element(screen.getByRole('button', { name: 'Collapse all', exact: true }))
    .toBeEnabled()
  // Act
  await screen.getByRole('button', { name: 'Hide tree', exact: true }).click()
  // Assert
  await expect
    .element(screen.getByRole('button', { name: 'Collapse all', exact: true }))
    .toBeDisabled()
})

test('virtualizes a thousand roots and keeps End focus visible', async () => {
  // Arrange
  const items = Array.from({ length: 1000 }, (_, index) => ({
    ...alpha,
    name: toSkillName(`skill-${index}`),
    path: toAbsolutePath(`/skills/${index}`),
  }))
  const { screen } = await fixture(false, items)
  // Act
  screen.getByRole('tree').element().focus()
  await userEvent.keyboard('{End}')
  // Assert
  await expect
    .element(screen.getByRole('treeitem', { name: 'skill-999', exact: true }))
    .toBeVisible()
  expect(document.querySelectorAll('[role="treeitem"]').length).toBeLessThan(30)
  expect(listDetailed).not.toHaveBeenCalled()
})

test('keyboard disclosure and file activation leave bulk selection unchanged and Tab exits the tree', async () => {
  // Arrange
  const { screen, store } = await fixture()
  screen.getByRole('tree').element().focus()
  // Act
  await userEvent.keyboard('{Home}{ArrowRight}')
  await expect
    .element(screen.getByRole('treeitem', { name: 'guides', exact: true }))
    .toBeVisible()
  await userEvent.keyboard('{ArrowDown}{ArrowRight}{ArrowDown}{Enter}')
  // Assert
  expect(store.getState().skills.inspectedFile?.path).toBe(
    '/skills/alpha/guides/a\\b%.md',
  )
  expect(store.getState().skills.selectedSkillNames).toEqual([])
  await userEvent.keyboard('{ArrowLeft}{ArrowLeft}{ArrowLeft}{Tab}')
  await expect
    .element(screen.getByRole('button', { name: 'After tree' }))
    .toHaveFocus()
})

test('Collapse all wins over a delayed first-entry file reveal', async () => {
  // Arrange
  let release: (value: SkillFilesListing) => void = () => undefined
  listDetailed.mockImplementationOnce(
    async () =>
      new Promise((resolve) => {
        release = resolve
      }),
  )
  const { screen } = await fixture(true)
  await expect
    .element(screen.getByRole('button', { name: 'Collapse all', exact: true }))
    .toBeEnabled()
  // Act
  await screen
    .getByRole('button', { name: 'Collapse all', exact: true })
    .click()
  release(listing)
  // Assert
  await expect
    .element(screen.getByRole('treeitem', { name: 'alpha', exact: true }))
    .toHaveAttribute('aria-expanded', 'false')
  expect(
    screen.getByRole('treeitem', { name: 'a\\b%.md', exact: true }).query(),
  ).toBeNull()
  expect(listDetailed).toHaveBeenCalledTimes(1)
  await screen
    .getByRole('button', { name: 'Expand alpha', exact: true })
    .click()
  await expect
    .element(screen.getByRole('treeitem', { name: 'guides', exact: true }))
    .toBeVisible()
  expect(listDetailed).toHaveBeenCalledTimes(1)
})

test('root keyboard menus open Protect and add a skill without assigning child mutation actions', async () => {
  // Arrange
  const { screen, store } = await fixture(false, [
    { ...alpha, protectableFolders: [alpha.path] },
    beta,
  ])
  screen.getByRole('tree').element().focus()
  // Act
  await userEvent.keyboard('{Home}{Shift>}{F10}{/Shift}')
  await screen.getByRole('menuitem', { name: 'Protect…', exact: true }).click()
  // Assert
  expect(store.getState().protection.dialogTarget).toEqual({
    kind: 'skill',
    name: 'alpha',
  })
  // The main process protected it, and the next check reports so.
  store.dispatch(closeProtectDialog())
  protectSkills(store, alpha)
  await expect.element(screen.getByLabelText('Protected')).toBeVisible()
  await userEvent.keyboard('{Shift>}{F10}{/Shift}')
  await expect
    .element(screen.getByRole('menuitem', { name: 'Delete…', exact: true }))
    .toHaveAttribute('data-disabled', '')
  await expect
    .element(screen.getByRole('menuitem', { name: 'Protected…', exact: true }))
    .toBeVisible()
  await screen
    .getByRole('menuitem', { name: 'Add to agents…', exact: true })
    .click()
  expect(store.getState().skills.skillToAddSymlinks?.name).toBe('alpha')
})

test('keeps readable files after a partial listing and offers an explicit retry', async () => {
  // Arrange
  listDetailed.mockResolvedValueOnce({
    ...listing,
    status: 'partial',
    issues: [{ relativePath: 'private', code: 'denied' }],
  })
  const { screen } = await fixture()
  // Act
  await screen
    .getByRole('button', { name: 'Expand alpha', exact: true })
    .click()
  await expect
    .element(screen.getByRole('treeitem', { name: 'guides', exact: true }))
    .toBeVisible()
  await screen
    .getByRole('button', { name: 'Actions for alpha', exact: true })
    .click()
  await screen
    .getByRole('menuitem', { name: 'Retry loading files', exact: true })
    .click()
  // Assert
  expect(listDetailed).toHaveBeenCalledTimes(2)
  await expect
    .element(screen.getByRole('treeitem', { name: 'guides', exact: true }))
    .toBeVisible()
})

test('root Space and Shift range select only skills while Enter inspects without toggling them', async () => {
  // Arrange
  const { screen, store } = await fixture()
  screen.getByRole('tree').element().focus()
  // Act
  await userEvent.keyboard('{Home} {ArrowDown}{Shift>} {/Shift}{Enter}')
  // Assert
  expect(store.getState().skills.selectedSkillNames).toEqual(['alpha', 'beta'])
  expect(store.getState().skills.selectedSkill?.name).toBe('beta')
  await screen
    .getByRole('checkbox', { name: 'Select alpha', exact: true })
    .click()
  expect(store.getState().skills.selectedSkillNames).toEqual(['beta'])
})

test('a root Delete menu stages the reviewed dialog without deleting a child file', async () => {
  // Arrange
  const { screen, store } = await fixture()
  // Act
  await screen
    .getByRole('button', { name: 'Actions for alpha', exact: true })
    .click()
  await screen.getByRole('menuitem', { name: 'Delete…', exact: true }).click()
  // Assert
  expect(store.getState().ui.bulkConfirm).toMatchObject({
    kind: 'delete',
    origin: 'row',
    skillNames: ['alpha'],
  })
})

test('a missing-root notice requests Rescan instead of retrying the old folder', async () => {
  // Arrange
  listDetailed.mockResolvedValueOnce({
    status: 'error',
    files: [],
    issues: [],
    observedEntries: 0,
    code: 'missing',
  })
  const { screen, store } = await fixture()
  // Act
  await screen
    .getByRole('button', { name: 'Expand alpha', exact: true })
    .click()
  await screen
    .getByRole('treeitem', {
      name: 'Skill folder is missing · Rescan',
      exact: true,
    })
    .click()
  // Assert
  await expect.poll(() => store.getState().skills.filesGeneration).toBe(1)
})

test('keeps root ordering synchronized with the existing name sort control', async () => {
  // Arrange
  const { screen, store } = await fixture()
  // Act
  store.dispatch(toggleSortOrder())
  screen.getByRole('tree').element().focus()
  await userEvent.keyboard('{Home}{Enter}')
  // Assert
  expect(store.getState().skills.selectedSkill?.name).toBe('beta')
})

test('adds and removes bookmarks from the root menu without changing file navigation', async () => {
  // Arrange
  const { screen, store } = await fixture()
  // Act
  await screen
    .getByRole('button', { name: 'Actions for alpha', exact: true })
    .click()
  await screen.getByRole('menuitem', { name: 'Bookmark', exact: true }).click()
  // Assert
  expect(store.getState().bookmarks.items.map((entry) => entry.name)).toEqual([
    'alpha',
  ])
  await screen
    .getByRole('button', { name: 'Actions for alpha', exact: true })
    .click()
  await screen
    .getByRole('menuitem', { name: 'Remove bookmark', exact: true })
    .click()
  expect(store.getState().bookmarks.items).toEqual([])
})

test('opens the root context menu and stages agent copy and unlink with the same root identity', async () => {
  // Arrange
  const linked = {
    ...alpha,
    symlinks: [
      {
        agentId: 'cursor' as const,
        agentName: 'Cursor' as const,
        status: 'valid' as const,
        linkPath: toAbsolutePath('/cursor/skills/alpha'),
        targetPath: alpha.path,
        isLocal: false,
      },
    ],
  }
  const { screen, store } = await fixture(false, [linked])
  store.dispatch(selectAgent('cursor' as const))
  // Act
  screen
    .getByRole('treeitem', { name: 'alpha', exact: true })
    .element()
    .dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, cancelable: true }),
    )
  await screen.getByRole('menuitem', { name: 'Copy to…', exact: true }).click()
  // Assert
  expect(store.getState().skills.skillToCopy?.path).toBe('/skills/alpha')
  await screen
    .getByRole('button', { name: 'Actions for alpha', exact: true })
    .click()
  await screen.getByRole('menuitem', { name: 'Unlink…', exact: true }).click()
  expect(store.getState().skills.skillToUnlink?.symlink.linkPath).toBe(
    '/cursor/skills/alpha',
  )
})

test('keyboard file Space previews without checking a root and ArrowUp moves focus only', async () => {
  // Arrange
  const { screen, store } = await fixture()
  await screen
    .getByRole('button', { name: 'Expand alpha', exact: true })
    .click()
  await expect
    .element(screen.getByRole('treeitem', { name: 'guides', exact: true }))
    .toBeVisible()
  screen.getByRole('tree').element().focus()
  // Act
  await userEvent.keyboard('{Home}{ArrowDown} {ArrowDown} {ArrowUp}')
  // Assert
  expect(store.getState().skills.inspectedFile?.path).toBe(
    '/skills/alpha/guides/a\\b%.md',
  )
  expect(store.getState().skills.selectedSkillNames).toEqual([])
  await expect
    .element(screen.getByRole('treeitem', { name: 'guides', exact: true }))
    .toHaveAttribute('data-focused', 'true')
})

test('modifier selection checks roots while duplicate names cannot create ambiguous mutations', async () => {
  // Arrange
  const { screen, store } = await fixture(false, [
    alpha,
    { ...beta, name: alpha.name },
  ])
  // Act
  const roots = screen
    .getByRole('treeitem', { name: 'alpha', exact: true })
    .all()
  roots[0]
    .element()
    .dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))
  // Assert
  expect(store.getState().skills.selectedSkillNames).toEqual([])
  await expect
    .element(
      screen
        .getByRole('checkbox', { name: 'Select alpha', exact: true })
        .first(),
    )
    .toBeDisabled()
})

test('disclosure and checkbox clicks keep arrow navigation on the tree', async () => {
  // Arrange
  const { screen, store } = await fixture()
  // Act
  await screen
    .getByRole('button', { name: 'Expand alpha', exact: true })
    .click()
  // Assert
  await expect.element(screen.getByRole('tree')).toHaveFocus()
  await screen
    .getByRole('checkbox', { name: 'Select beta', exact: true })
    .click()
  await expect.element(screen.getByRole('tree')).toHaveFocus()
  await userEvent.keyboard('{ArrowUp}')
  expect(store.getState().skills.selectedSkillNames).toEqual(['beta'])
})

/**
 * Two Cursor links with other names that point at the alpha folder. The scanner
 * gives both the path of that folder, and the Cursor view lists both.
 */
function linksToOneFolder(): Skill[] {
  return ['first-link', 'second-link'].map((name) => ({
    ...alpha,
    name: toSkillName(name),
    isSource: false,
    symlinkCount: toSymlinkCount(1),
    symlinks: [
      {
        agentId: 'cursor',
        agentName: 'Cursor',
        status: 'valid',
        linkPath: toAbsolutePath(`/home/user/.cursor/skills/${name}`),
        targetPath: alpha.path,
        isLocal: false,
      },
    ],
  }))
}

test('shows one row per skill when two links of an agent share one folder', async () => {
  // Arrange
  const { screen, store } = await fixture(false, linksToOneFolder())
  store.dispatch(selectAgent('cursor'))

  // Act
  await screen
    .getByRole('treeitem', { name: 'second-link', exact: true })
    .click()

  // Assert — both links have a row, and only the clicked one is marked
  await expect
    .element(screen.getByRole('treeitem', { name: 'first-link', exact: true }))
    .toHaveAttribute('aria-selected', 'false')
  await expect
    .element(screen.getByRole('treeitem', { name: 'second-link', exact: true }))
    .toHaveAttribute('aria-selected', 'true')
  expect(store.getState().skills.selectedSkill?.name).toBe('second-link')
  await expect
    .element(screen.getByText('1 linked agent', { exact: true }).first())
    .toBeVisible()
})

test('marks an open file only under the link it was opened from', async () => {
  // Arrange — the same file is listed under both links
  const { screen, store } = await fixture(false, linksToOneFolder())
  store.dispatch(selectAgent('cursor'))
  const guides = screen.getByRole('treeitem', { name: 'guides', exact: true })
  const files = screen.getByRole('treeitem', {
    name: 'a\\b%.md',
    exact: true,
  })
  for (const name of ['first-link', 'second-link']) {
    await screen
      .getByRole('button', { name: `Expand ${name}`, exact: true })
      .click()
  }
  await vi.waitFor(() => expect(guides.all()).toHaveLength(2))
  await guides.nth(1).click()
  await guides.nth(0).click()
  await vi.waitFor(() => expect(files.all()).toHaveLength(2))

  // Act
  await files.nth(1).click()

  // Assert
  await expect.element(files.nth(1)).toHaveAttribute('aria-selected', 'true')
  await expect.element(files.nth(0)).toHaveAttribute('aria-selected', 'false')
})

test('keeps the content of a row in place when the row is inspected', async () => {
  // Arrange
  const { screen, store } = await fixture(false)
  const row = screen.getByRole('treeitem', { name: 'alpha', exact: true })
  const title = row.getByText('alpha', { exact: true })
  const leftBefore = title.element().getBoundingClientRect().left

  // Act
  await title.click()

  // Assert
  await expect.element(row).toHaveAttribute('aria-selected', 'true')
  expect(store.getState().skills.selectedSkill?.name).toBe('alpha')
  expect(title.element().getBoundingClientRect().left).toBe(leftBefore)
})

describe('row text in the default dark theme', () => {
  test.each(['checked', 'hovered'] as const)(
    'keeps the name and the agent count readable on a %s row',
    async (state) => {
      // Arrange
      onTestFinished(paintPage('dark'))
      const { screen } = await fixture(false)
      const row = screen.getByRole('treeitem', { name: 'alpha', exact: true })

      // Act
      if (state === 'checked') await row.getByRole('checkbox').click()
      else await row.hover()

      // Assert — users read these rows before they confirm Delete
      const name = row.getByText('alpha', { exact: true })
      const agentCount = row.getByText(/linked agents?$/)
      await vi.waitFor(() =>
        expect(getComputedStyle(row.element()).backgroundColor).not.toBe(
          'rgba(0, 0, 0, 0)',
        ),
      )
      expect(await readContrast(name.element())).toBeGreaterThanOrEqual(4.5)
      expect(await readContrast(agentCount.element())).toBeGreaterThanOrEqual(
        4.5,
      )
    },
  )
})

describe('Tree columns', () => {
  /** Skills s-00, s-01, … that list one file each. */
  function makeSkills(count: number): Skill[] {
    return Array.from({ length: count }, (_value, index) => {
      const name = `s-${String(index).padStart(2, '0')}`
      return {
        ...alpha,
        name: toSkillName(name),
        path: toAbsolutePath(`/skills/${name}`),
      }
    })
  }

  /** The Tree in a pane of the given width; `resize` stands for a window or Inspector change. */
  async function renderTree(items: Skill[], widthPx: number, heightPx = 440) {
    const store = configureStore({
      reducer: { skills, ui, agents, bookmarks, protection },
    })
    store.dispatch(fetchSkills.fulfilled(items, 'seed', undefined))
    const screen = await render(
      <Provider store={store}>
        <SkillFilesProvider>
          <div data-testid="pane" style={{ height: heightPx, width: widthPx }}>
            <SkillsTree collapseToken={0} onExpandedChange={() => undefined} />
          </div>
        </SkillFilesProvider>
      </Provider>,
    )
    const pane = screen.getByTestId('pane').element()
    const resize = (nextWidthPx: number, nextHeightPx = heightPx): void => {
      if (!(pane instanceof HTMLElement)) return
      pane.style.width = `${nextWidthPx}px`
      pane.style.height = `${nextHeightPx}px`
    }
    return { screen, store, resize }
  }

  /** Visible tree rows of each column, left to right. */
  function readColumns(): string[][] {
    const columns = new Map<number, string[]>()
    for (const row of document.querySelectorAll('[role="treeitem"]')) {
      const left = Math.round(row.getBoundingClientRect().left)
      columns.set(left, [
        ...(columns.get(left) ?? []),
        row.getAttribute('aria-label') ?? '',
      ])
    }
    return [...columns.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, names]) => names)
  }

  function getRow(name: string): Element {
    const row = document.querySelector(
      `[role="treeitem"][aria-label="${name}"]`,
    )
    if (row === null) throw new Error(`${name} is not rendered`)
    return row
  }

  test('reads top to bottom, then goes on in the next column', async () => {
    // Arrange + Act
    await renderTree(makeSkills(6), 1429)

    // Assert
    await expect
      .poll(() => readColumns())
      .toEqual([['s-00', 's-01'], ['s-02', 's-03'], ['s-04'], ['s-05']])
  })

  test('opening a skill moves no row of another column', async () => {
    // Arrange
    const { screen } = await renderTree(makeSkills(8), 1429)
    await expect.poll(() => readColumns()).toHaveLength(4)
    const neighborTop = getRow('s-03').getBoundingClientRect().top
    const belowTop = getRow('s-01').getBoundingClientRect().top

    // Act
    await screen
      .getByRole('button', { name: 'Expand s-00', exact: true })
      .click()
    await expect
      .element(screen.getByRole('treeitem', { name: 'guides', exact: true }))
      .toBeVisible()

    // Assert — the row below in the same column moves, the neighbor does not
    expect(getRow('s-01').getBoundingClientRect().top).toBeGreaterThan(belowTop)
    expect(getRow('s-03').getBoundingClientRect().top).toBe(neighborTop)
  })

  test('ArrowDown on the last row of a column continues at the top of the next column', async () => {
    // Arrange
    const { screen } = await renderTree(makeSkills(8), 1429)
    await expect.poll(() => readColumns()).toHaveLength(4)
    const tree = screen.getByRole('tree').element() as HTMLElement
    tree.focus()

    // Act — s-00, s-01, then across
    await userEvent.keyboard('{ArrowDown}{ArrowDown}')

    // Assert
    expect(getRow('s-02').hasAttribute('data-focused')).toBe(true)
    expect(getRow('s-02').getBoundingClientRect().top).toBe(
      getRow('s-00').getBoundingClientRect().top,
    )
  })

  test('a Shift range across columns ticks exactly the skills between the two in list order', async () => {
    // Arrange
    const { store } = await renderTree(makeSkills(8), 1429)
    await expect.poll(() => readColumns()).toHaveLength(4)

    // Act — from column one to column three
    await userEvent.click(getRow('s-01'), { modifiers: ['Meta'] })
    await userEvent.click(getRow('s-04'), { modifiers: ['Shift'] })

    // Assert
    expect([...store.getState().skills.selectedSkillNames].sort()).toEqual([
      's-01',
      's-02',
      's-03',
      's-04',
    ])
  })

  test('renders only the rows near the view and brings End into view in the last column', async () => {
    // Arrange
    const items = Array.from({ length: 1000 }, (_value, index) => ({
      ...alpha,
      name: toSkillName(`skill-${index}`),
      path: toAbsolutePath(`/skills/${index}`),
    }))
    const { screen } = await renderTree(items, 1429)
    await expect.poll(() => readColumns()).toHaveLength(4)

    // Act
    ;(screen.getByRole('tree').element() as HTMLElement).focus()
    await userEvent.keyboard('{End}')

    // Assert
    await expect
      .element(screen.getByRole('treeitem', { name: 'skill-999', exact: true }))
      .toBeVisible()
    expect(document.querySelectorAll('[role="treeitem"]').length).toBeLessThan(
      100,
    )
  })

  test('keeps the focused row in view when four columns become one', async () => {
    // Arrange
    const { screen, resize } = await renderTree(makeSkills(80), 1429)
    await expect.poll(() => readColumns()).toHaveLength(4)
    await userEvent.click(getRow('s-60'))

    // Act
    resize(437)
    await expect.poll(() => readColumns()).toHaveLength(1)

    // Assert
    await expect
      .element(screen.getByRole('treeitem', { name: 's-60', exact: true }))
      .toBeVisible()
    expect(getRow('s-60').hasAttribute('data-focused')).toBe(true)
  })

  test('keeps the focused row in view when the pane gets wider and shorter at once', async () => {
    // Arrange — one column at the top; the row starts at 528 of 660px
    const { resize } = await renderTree(makeSkills(90), 437, 660)
    await expect.poll(() => readColumns()[0]).toContain('s-12')
    await userEvent.click(getRow('s-12'))

    // Act — four columns; the row still starts at 528, now below 440px
    resize(1429, 440)
    await expect.poll(() => readColumns()).toHaveLength(4)

    // Assert
    const scroller = document.querySelector('.skills-list-scrollbar')
    expect(getRow('s-12').getBoundingClientRect().top).toBe(
      scroller?.getBoundingClientRect().top,
    )
  })

  test('stays at the top when a shorter pane hid the focused row before the columns changed', async () => {
    // Arrange — the row starts at 528px, so only the taller pane shows it
    const { resize } = await renderTree(makeSkills(90), 437, 660)
    await expect.poll(() => readColumns()[0]).toContain('s-12')
    await userEvent.click(getRow('s-12'))
    resize(437, 440)
    const scroller = document.querySelector('.skills-list-scrollbar')
    await expect.poll(() => scroller?.clientHeight).toBe(440)
    // The page reports the new height with its next frames.
    await new Promise((resolve) => requestAnimationFrame(resolve))
    await new Promise((resolve) => requestAnimationFrame(resolve))

    // Act
    resize(1429, 440)
    await expect.poll(() => readColumns()).toHaveLength(4)

    // Assert
    expect(scroller?.scrollTop).toBe(0)
  })

  test('keeps the skill the user scrolled to when the columns change without focus', async () => {
    // Arrange — one column, scrolled to skill 20
    const { resize } = await renderTree(makeSkills(80), 437)
    await expect.poll(() => readColumns()).toHaveLength(1)
    const scroller = document.querySelector('.skills-list-scrollbar')
    if (scroller === null) throw new Error('scroller is not rendered')
    scroller.scrollTop = 20 * 44
    await expect
      .poll(() => Math.round(getRow('s-20').getBoundingClientRect().top))
      .toBe(Math.round(scroller.getBoundingClientRect().top))

    // Act + Assert — a narrower column does not take the view back to the top
    resize(400)
    await expect
      .poll(() => Math.round(getRow('s-20').getBoundingClientRect().width))
      .toBe(389)
    expect(scroller.scrollTop).toBe(20 * 44)

    // Act — two columns of 40
    resize(700)
    await expect.poll(() => readColumns()).toHaveLength(2)

    // Assert
    await expect
      .poll(() => Math.round(getRow('s-20').getBoundingClientRect().top))
      .toBe(Math.round(scroller.getBoundingClientRect().top))
  })

  test('keeps the skill the user scrolled to when it moves into an added column', async () => {
    // Arrange — one column, scrolled to skill 30
    const { resize } = await renderTree(makeSkills(80), 437)
    await expect.poll(() => readColumns()).toHaveLength(1)
    const scroller = document.querySelector('.skills-list-scrollbar')
    if (scroller === null) throw new Error('scroller is not rendered')
    scroller.scrollTop = 30 * 44
    await expect
      .poll(() => Math.round(getRow('s-30').getBoundingClientRect().top))
      .toBe(Math.round(scroller.getBoundingClientRect().top))

    // Act — four columns of 20; skill 30 is the eleventh of the second
    resize(1429)
    await expect.poll(() => readColumns()).toHaveLength(4)

    // Assert
    expect(scroller.scrollTop).toBe(10 * 44)
    expect(getRow('s-30').getBoundingClientRect().top).toBe(
      scroller.getBoundingClientRect().top,
    )
  })

  test('keeps the focused row rendered for screen readers when it moves into an added column', async () => {
    // Arrange — one column, the keyboard on skill 50
    const { screen, resize } = await renderTree(makeSkills(80), 437)
    await expect.poll(() => readColumns()).toHaveLength(1)
    const scroller = document.querySelector('.skills-list-scrollbar')
    if (scroller === null) throw new Error('scroller is not rendered')
    scroller.scrollTop = 48 * 44
    await expect
      .element(screen.getByRole('treeitem', { name: 's-50', exact: true }))
      .toBeVisible()
    await userEvent.click(getRow('s-50'))

    // Act
    resize(1429)
    await expect.poll(() => readColumns()).toHaveLength(4)

    // Assert
    expect(getRow('s-50').getBoundingClientRect().top).toBe(
      scroller.getBoundingClientRect().top,
    )
    expect(
      screen.getByRole('tree').element().getAttribute('aria-activedescendant'),
    ).toBe(getRow('s-50').id)
  })
})
