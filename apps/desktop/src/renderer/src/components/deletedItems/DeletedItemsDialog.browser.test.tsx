import { configureStore } from '@reduxjs/toolkit'
import type React from 'react'
import { Provider } from 'react-redux'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import { AppToaster } from '@/renderer/src/components/AppToaster'
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from '@/renderer/src/components/ui/dialog'
import { useAppSelector } from '@/renderer/src/redux/hooks'
import agentsReducer from '@/renderer/src/redux/slices/agentsSlice'
import protectReducer from '@/renderer/src/redux/slices/protectSlice'
import skillsReducer from '@/renderer/src/redux/slices/skillsSlice'
import themeReducer from '@/renderer/src/redux/slices/themeSlice'
import uiReducer, {
  selectDeletedItems,
  showDeletedItems,
  type DeletedItems,
} from '@/renderer/src/redux/slices/uiSlice'
import type { AppDispatch } from '@/renderer/src/redux/store'
import '@/renderer/src/styles/globals.css'
import {
  toAbsolutePath,
  toIsoTimestamp,
  tombstoneId as toTombstoneId,
} from '@/shared/types'
import type { RestoreDeletedSkillsResult } from '@/shared/types'

import { DeletedItemsDialog } from './DeletedItemsDialog'
import { useUndoDelete, viewDeletedItems } from './useUndoDelete'

const mockRestoreDeletedSkills =
  vi.fn<() => Promise<RestoreDeletedSkillsResult>>()
const mockSkillsGetAll = vi.fn()
const mockWriteText = vi.fn<(text: string) => Promise<void>>()

const ALPHA_ID = toTombstoneId('1729180800000-alpha-a1b2c3d4')

beforeEach(async () => {
  await page.viewport(1200, 800)
  mockRestoreDeletedSkills.mockReset()
  mockSkillsGetAll.mockReset().mockResolvedValue([])
  mockWriteText.mockReset().mockResolvedValue(undefined)
  vi.stubGlobal('electron', {
    skills: {
      restoreDeletedSkills: mockRestoreDeletedSkills,
      getAll: mockSkillsGetAll,
    },
    agents: { getAll: vi.fn().mockResolvedValue([]) },
    source: { getStats: vi.fn().mockResolvedValue({}) },
  })
  vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(mockWriteText)
})

afterEach(() => {
  toast.dismiss()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/**
 * One deleted skill with a Cursor link, still inside its undo window.
 * @param secondsLeft - Rest of the countdown; negative for an expired one.
 * @returns A list as `buildDeletedSkills` makes it.
 * @example deletedAlpha(12)
 */
function deletedAlpha(secondsLeft: number): DeletedItems {
  return {
    title: 'Deleted 1 skill',
    summary: '1 folder and 1 symlink.',
    groups: [
      {
        label: 'alpha',
        tombstoneId: ALPHA_ID,
        entries: [
          {
            path: toAbsolutePath('/Users/me/.agents/skills/alpha'),
            kind: 'folder',
          },
          {
            path: toAbsolutePath('/Users/me/.cursor/skills/alpha'),
            kind: 'symlink',
          },
        ],
      },
    ],
    kept: [],
    notDeleted: [],
    undo: {
      toastId: 'bulk-delete-1',
      expiresAt: toIsoTimestamp(
        new Date(Date.now() + secondsLeft * 1_000).toISOString(),
      ),
    },
    restored: null,
  }
}

/** 239 links of two hidden agents, two protected items and one failure. */
const HIDDEN_AGENTS: DeletedItems = {
  title: 'Deleted 239 items',
  summary:
    'From 2 hidden agents: 239 symlinks. They are now in the macOS Trash.',
  groups: [
    { label: 'Codex', dir: '.codex', count: 120 },
    { label: 'Cline', dir: '.cline', count: 119 },
  ].map(({ label, dir, count }) => ({
    label,
    folderPath: toAbsolutePath(`/Users/me/${dir}/skills`),
    note: 'In Trash as skills.trash-3f2a91c4',
    entries: Array.from({ length: count }, (_, index) => ({
      path: toAbsolutePath(`/Users/me/${dir}/skills/skill-${index}`),
      kind: 'symlink' as const,
    })),
  })),
  kept: [
    toAbsolutePath('/Users/me/.codex/skills/locked-one'),
    toAbsolutePath('/Users/me/.codex/skills/locked-two'),
  ],
  notDeleted: [
    { label: '/Users/me/.cline/skills/stuck', message: 'Trash is full' },
  ],
  undo: null,
  restored: null,
}

/**
 * The toaster and the dialog, wired like in `App.tsx`.
 * @returns Both elements.
 * @example <Notifications />
 */
function Notifications(): React.ReactElement {
  const isOpen = useAppSelector((state) => selectDeletedItems(state) !== null)
  return (
    <>
      <AppToaster isBelowDialog={isOpen} />
      <DeletedItemsDialog />
    </>
  )
}

/**
 * Mount the dialog and the toaster as `App.tsx` does, over a page landmark.
 * @returns Screen and store.
 * @example const { screen, store } = await renderApp()
 */
async function renderApp() {
  const store = configureStore({
    reducer: {
      agents: agentsReducer,
      skills: skillsReducer,
      protect: protectReducer,
      theme: themeReducer,
      ui: uiReducer,
    },
  })
  const screen = await render(
    <Provider store={store}>
      <main id="main-content" tabIndex={-1}>
        Skills
      </main>
      <Notifications />
    </Provider>,
  )
  return { screen, store }
}

describe('reading the list', () => {
  test('shows every full path with its kind, and says that the row was deleted without relying on color', async () => {
    // Arrange
    const { screen, store } = await renderApp()

    // Act
    store.dispatch(showDeletedItems(deletedAlpha(12)))

    // Assert
    await expect
      .element(screen.getByRole('dialog', { name: 'Deleted 1 skill' }))
      .toBeVisible()
    expect(
      screen
        .getByRole('listitem')
        .elements()
        .map((row) => row.textContent),
    ).toEqual([
      'Deleted /Users/me/.agents/skills/alphafolder',
      'Deleted /Users/me/.cursor/skills/alphasymlink',
    ])
  })

  test('keeps the title, the kept items, the failure and the buttons on screen with 239 rows in the smallest window', async () => {
    // Arrange
    await page.viewport(800, 600)
    const { screen, store } = await renderApp()

    // Act
    store.dispatch(showDeletedItems(HIDDEN_AGENTS))

    // Assert
    const dialog = screen.getByRole('dialog', { name: 'Deleted 239 items' })
    await expect.element(dialog).toBeVisible()
    for (const part of [
      screen.getByRole('heading', { name: 'Deleted 239 items' }),
      screen.getByText('/Users/me/.codex/skills/skill-0', { exact: true }),
      screen.getByRole('heading', { name: '1 not deleted' }),
      screen.getByRole('button', { name: 'Copy 239 paths' }),
      screen.getByRole('button', { name: 'Done' }),
    ]) {
      await expect.element(part.first()).toBeInViewport({ ratio: 1 })
    }
    await expect
      .element(screen.getByRole('heading', { name: 'Kept 2 protected items' }))
      .toBeInViewport()
    // The red rows scroll; the dialog itself never outgrows the window.
    const list = screen.getByTestId('deleted-items-list').element()
    expect(list.clientHeight).toBeGreaterThanOrEqual(138)
    expect(list.scrollHeight).toBeGreaterThan(list.clientHeight)
    expect(dialog.element().getBoundingClientRect().height).toBeLessThanOrEqual(
      552,
    )
  })

  test('finds a path in every section, and says so when nothing matches', async () => {
    // Arrange
    const { screen, store } = await renderApp()
    store.dispatch(showDeletedItems(HIDDEN_AGENTS))
    const filter = screen.getByRole('searchbox', { name: 'Filter paths' })

    // Act / Assert: one agent only.
    await filter.fill('.CLINE/skills/skill-11')
    await expect.element(screen.getByText('10 of 239')).toBeVisible()
    await expect
      .element(screen.getByRole('heading', { name: 'Codex' }))
      .not.toBeInTheDocument()

    // Act / Assert: a protected item.
    await filter.fill('locked-two')
    await expect
      .element(screen.getByRole('heading', { name: 'Kept 1 protected item' }))
      .toBeVisible()

    // Act / Assert: nothing, and the way back.
    await filter.fill('no-such-skill')
    await expect
      .element(screen.getByText('No paths match “no-such-skill”'))
      .toBeVisible()
    await screen.getByRole('button', { name: 'Clear' }).click()
    await expect
      .element(screen.getByRole('button', { name: 'Copy 239 paths' }))
      .toBeVisible()
  })

  test('copies exact paths, one per line, and only the ones the filter shows', async () => {
    // Arrange
    const { screen, store } = await renderApp()
    store.dispatch(showDeletedItems(deletedAlpha(12)))

    // Act
    await screen.getByRole('button', { name: 'Copy 2 paths' }).click()
    await expect
      .element(screen.getByRole('button', { name: 'Copied' }))
      .toBeVisible()
    await screen
      .getByRole('searchbox', { name: 'Filter paths' })
      .fill('.cursor')
    await screen.getByRole('button', { name: 'Copy 1 path' }).click()

    // Assert
    expect(mockWriteText.mock.calls).toEqual([
      ['/Users/me/.agents/skills/alpha\n/Users/me/.cursor/skills/alpha'],
      ['/Users/me/.cursor/skills/alpha'],
    ])
  })

  test('says inside the dialog when the paths could not be copied', async () => {
    // Arrange
    mockWriteText.mockRejectedValue(new Error('denied'))
    const { screen, store } = await renderApp()
    store.dispatch(showDeletedItems(deletedAlpha(12)))

    // Act
    await screen.getByRole('button', { name: 'Copy 2 paths' }).click()

    // Assert
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent('Could not copy the paths')
  })
})

describe('undo in the dialog', () => {
  test('brings the skill back once, however often Undo is pressed, and marks the rows where they are', async () => {
    // Arrange
    let finishRestore = (): void => {}
    mockRestoreDeletedSkills.mockImplementation(
      async () =>
        new Promise((resolve) => {
          finishRestore = (): void =>
            resolve({
              items: [
                {
                  tombstoneId: ALPHA_ID,
                  result: { outcome: 'restored', notRestored: [] },
                },
              ],
            })
        }),
    )
    const { screen, store } = await renderApp()
    store.dispatch(showDeletedItems(deletedAlpha(12)))

    // Act: a double click, then Escape while the restore runs.
    await screen.getByRole('button', { name: 'Undo' }).dblClick()
    await expect
      .element(screen.getByRole('button', { name: 'Restoring...' }))
      .toBeDisabled()
    await userEvent.keyboard('{Escape}')
    await expect
      .element(screen.getByRole('dialog', { name: 'Deleted 1 skill' }))
      .toBeVisible()
    finishRestore()

    // Assert
    await expect
      .element(screen.getByRole('dialog', { name: 'Restored 1 skill' }))
      .toBeVisible()
    expect(mockRestoreDeletedSkills).toHaveBeenCalledExactlyOnceWith({
      tombstoneIds: [ALPHA_ID],
    })
    expect(
      screen
        .getByRole('listitem')
        .elements()
        .map((row) => row.textContent),
    ).toEqual([
      'Restored /Users/me/.agents/skills/alphaRestored',
      'Restored /Users/me/.cursor/skills/alphaRestored',
    ])
    await expect
      .element(screen.getByRole('button', { name: 'Undo' }))
      .not.toBeInTheDocument()
    // The skills list behind the dialog has to show the skill again.
    expect(mockSkillsGetAll).toHaveBeenCalled()
  })

  test('says once, in the header, why a skill did not come back', async () => {
    // Arrange
    mockRestoreDeletedSkills.mockResolvedValue({
      items: [
        {
          tombstoneId: ALPHA_ID,
          result: {
            outcome: 'error',
            error: { message: 'A skill already exists at the original path' },
          },
        },
      ],
    })
    const { screen, store } = await renderApp()
    store.dispatch(showDeletedItems(deletedAlpha(12)))

    // Act
    await screen.getByRole('button', { name: 'Undo' }).click()

    // Assert
    await expect
      .element(
        screen.getByRole('dialog', { name: 'Could not restore 1 skill' }),
      )
      .toBeVisible()
    expect(
      screen
        .getByText('A skill already exists at the original path')
        .elements(),
    ).toHaveLength(1)
    expect(
      screen
        .getByRole('listitem')
        .elements()
        .map((row) => row.textContent),
    ).toEqual([
      'Deleted /Users/me/.agents/skills/alphafolder',
      'Deleted /Users/me/.cursor/skills/alphasymlink',
    ])
  })

  test('keeps Undo and shows the reason when the restore could not start', async () => {
    // Arrange
    mockRestoreDeletedSkills.mockRejectedValue(
      new Error('The skill lock is damaged'),
    )
    const { screen, store } = await renderApp()
    store.dispatch(showDeletedItems(deletedAlpha(12)))

    // Act
    await screen.getByRole('button', { name: 'Undo' }).click()

    // Assert
    await expect
      .element(screen.getByRole('alert'))
      .toHaveTextContent('Could not restore: The skill lock is damaged')
    await expect
      .element(screen.getByRole('button', { name: 'Undo' }))
      .toBeEnabled()
    await expect
      .element(screen.getByRole('dialog', { name: 'Deleted 1 skill' }))
      .toBeVisible()
  })

  test('takes Undo away when the time ends while the list is open, and the list stays', async () => {
    // Arrange
    const { screen, store } = await renderApp()

    // Act
    store.dispatch(showDeletedItems(deletedAlpha(1)))
    await expect
      .element(screen.getByRole('button', { name: 'Undo' }))
      .toBeVisible()

    // Assert
    await expect
      .element(screen.getByText(/^Undo expired\./), { timeout: 3_000 })
      .toBeVisible()
    await expect
      .element(screen.getByRole('button', { name: 'Undo' }))
      .not.toBeInTheDocument()
    await expect
      .element(screen.getByText('/Users/me/.agents/skills/alpha'))
      .toBeVisible()
  })
})

describe('dialog and toast together', () => {
  /**
   * Raise a deletion toast with `View`, as every delete does.
   * @param dispatch - Store dispatch.
   * @example raiseToast(store.dispatch)
   */
  function raiseToast(dispatch: unknown): void {
    toast.success('Deleted skills from 2 hidden agents', {
      description: 'Removed 239 items; kept 2 protected',
      ...viewDeletedItems(dispatch as AppDispatch, HIDDEN_AGENTS),
    })
  }

  test('View opens the list, the toast waits under it, and can open it again afterwards', async () => {
    // Arrange
    const { screen, store } = await renderApp()
    raiseToast(store.dispatch)
    const view = screen.getByRole('button', { name: 'View' })
    await view.click()
    const dialog = screen.getByRole('dialog', { name: 'Deleted 239 items' })
    await expect.element(dialog).toBeVisible()

    // Assert: nothing covers the button in the corner that the toast shares.
    const done = screen.getByRole('button', { name: 'Done' })
    const { left, top, width, height } = done.element().getBoundingClientRect()
    expect(
      document
        .elementFromPoint(left + width / 2, top + height / 2)
        ?.closest('button'),
    ).toBe(done.element())
    const toaster = document.querySelector('[data-sonner-toaster]')!
    expect(Number(getComputedStyle(toaster).zIndex)).toBeLessThan(50)

    // Act: close, and use the same toast once more.
    await done.click()
    await expect.element(dialog).not.toBeInTheDocument()

    // Assert
    expect(Number(getComputedStyle(toaster).zIndex)).toBeGreaterThan(50)
    await view.click()
    await expect.element(dialog).toBeVisible()
  })

  test('puts focus on the title, then back on View when the list closes', async () => {
    // Arrange
    const { screen, store } = await renderApp()
    raiseToast(store.dispatch)
    const view = screen.getByRole('button', { name: 'View' })
    // Something on the page has focus, as after a confirmation dialog. Sonner
    // gives focus back to it as soon as its View button loses it.
    document.querySelector<HTMLElement>('#main-content')?.focus()

    // Act / Assert: Return on the title must not press a button.
    await view.click()
    await expect
      .element(screen.getByRole('heading', { name: 'Deleted 239 items' }))
      .toHaveFocus()

    // Act / Assert
    await userEvent.keyboard('{Escape}')
    await expect.element(view).toHaveFocus()
  })

  test('puts focus into the dialog behind the list when the element that had it is gone', async () => {
    // Arrange: the skill details are open, and their content reloads meanwhile.
    const { screen, store } = await renderApp()
    function DetailsBehind({
      hasButton,
    }: {
      hasButton: boolean
    }): React.ReactElement {
      return (
        <Dialog open>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>Skill details</DialogTitle>
            {hasButton && <button type="button">Open file</button>}
          </DialogContent>
        </Dialog>
      )
    }
    const details = await render(<DetailsBehind hasButton />)
    const openFile = details.getByRole('button', { name: 'Open file' })
    openFile.element().focus()
    store.dispatch(showDeletedItems(deletedAlpha(12)))
    await expect
      .element(screen.getByRole('heading', { name: 'Deleted 1 skill' }))
      .toHaveFocus()
    await details.rerender(<DetailsBehind hasButton={false} />)

    // Act
    await userEvent.keyboard('{Escape}')

    // Assert: keys must not reach the page that the details block.
    await expect
      .poll(() =>
        details
          .getByRole('dialog', { name: 'Skill details' })
          .element()
          .contains(document.activeElement),
      )
      .toBe(true)
  })

  test('puts focus on the page when the toast has gone while the list was open', async () => {
    // Arrange
    const { screen, store } = await renderApp()
    raiseToast(store.dispatch)
    await screen.getByRole('button', { name: 'View' }).click()
    await expect
      .element(screen.getByRole('heading', { name: 'Deleted 239 items' }))
      .toHaveFocus()
    toast.dismiss()
    await expect
      .poll(() => document.querySelector('[data-sonner-toast]'))
      .toBeNull()

    // Act
    await screen.getByRole('button', { name: 'Done' }).click()

    // Assert
    await expect.poll(() => document.activeElement?.id).toBe('main-content')
  })

  test('an Undo that works in the list takes the older failure toast away, because its list is outdated', async () => {
    // Arrange: Undo in the toast could not start.
    mockRestoreDeletedSkills.mockRejectedValueOnce(
      new Error('The skill lock is damaged'),
    )
    const { screen, store } = await renderApp()
    function UndoFromToast(): React.ReactElement {
      const { undoDeleteFromToast } = useUndoDelete()
      return (
        <button
          type="button"
          onClick={async () => undoDeleteFromToast(deletedAlpha(12))}
        >
          Undo from toast
        </button>
      )
    }
    const toastScreen = await render(
      <Provider store={store}>
        <UndoFromToast />
      </Provider>,
    )
    await toastScreen.getByRole('button', { name: 'Undo from toast' }).click()
    const failureToast = screen.getByText('Restore failed')
    await expect.element(failureToast).toBeVisible()
    mockRestoreDeletedSkills.mockResolvedValueOnce({
      items: [
        {
          tombstoneId: ALPHA_ID,
          result: { outcome: 'restored', notRestored: [] },
        },
      ],
    })

    // Act
    await screen.getByRole('button', { name: 'View' }).click()
    await screen.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect
      .element(screen.getByRole('dialog', { name: 'Restored 1 skill' }))
      .toBeVisible()

    // Assert
    await expect.element(failureToast).not.toBeInTheDocument()
  })

  test('a toast without a list keeps its normal time and has no View', async () => {
    // Arrange
    const { store } = await renderApp()

    // Act
    const options = viewDeletedItems(store.dispatch as AppDispatch, null)

    // Assert: no duration of ours, so sonner's 4 seconds apply.
    expect(options).toEqual({})
  })
})
