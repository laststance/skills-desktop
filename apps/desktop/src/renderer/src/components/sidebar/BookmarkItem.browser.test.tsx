import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'

import { TooltipProvider } from '@/renderer/src/components/ui/tooltip'
import type { BookmarkForDetail } from '@/renderer/src/redux/slices/uiSlice'
import {
  repositoryId,
  toHttpUrl,
  toIsoTimestamp,
  toSkillName,
} from '@/shared/types'

/**
 * Build a sidebar bookmark fixture that no local skill matches yet.
 * @param overrides - Fields that differ from the default fixture.
 * @returns Complete BookmarkForDetail accepted by BookmarkItem.
 * @example makeBookmark({ name: 'lint' })
 */
function makeBookmark(
  overrides: Partial<BookmarkForDetail> = {},
): BookmarkForDetail {
  return {
    name: toSkillName('task'),
    repo: repositoryId('vercel-labs/skills'),
    url: toHttpUrl('https://github.com/acme/task'),
    bookmarkedAt: toIsoTimestamp('2026-04-01T08:00:00.000Z'),
    installStatus: 'not-installed',
    ...overrides,
  }
}

beforeEach(() => {
  // Stub the IPC bridge so any incidental window.electron access never throws
  // in the Chromium lane.
  vi.stubGlobal('electron', {
    skills: {
      getAll: vi.fn().mockResolvedValue([]),
      onDeleteProgress: vi.fn(() => (): void => {}),
    },
    agents: { getAll: vi.fn().mockResolvedValue([]) },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/**
 * Build the reducer store BookmarkItem dispatches into.
 * Includes bookmarks + ui slices so the remove/open-detail dispatches are observable.
 * @returns Redux store with agents, skills, bookmarks, and ui slices.
 */
async function createStore() {
  const [
    { default: agentsReducer },
    { default: skillsReducer },
    { default: bookmarkReducer },
    { default: uiReducer },
  ] = await Promise.all([
    import('@/renderer/src/redux/slices/agentsSlice'),
    import('@/renderer/src/redux/slices/skillsSlice'),
    import('@/renderer/src/redux/slices/bookmarkSlice'),
    import('@/renderer/src/redux/slices/uiSlice'),
  ])

  return configureStore({
    reducer: {
      agents: agentsReducer,
      skills: skillsReducer,
      bookmarks: bookmarkReducer,
      ui: uiReducer,
    },
  })
}

describe('BookmarkItem install status', () => {
  test('marks a bookmark whose own source is installed with a check', async () => {
    // Arrange
    const store = await createStore()
    const { BookmarkItem } = await import('./BookmarkItem')

    // Act
    const screen = await render(
      <Provider store={store}>
        <TooltipProvider>
          <BookmarkItem
            bookmark={makeBookmark({ installStatus: 'installed' })}
          />
        </TooltipProvider>
      </Provider>,
    )

    // Assert
    await expect
      .element(screen.getByRole('img', { name: 'Installed' }))
      .toBeVisible()
  })

  test.each(['different-source', 'unknown-source', 'not-installed'] as const)(
    'shows no check and no install button for a %s bookmark',
    async (installStatus) => {
      // Arrange
      const store = await createStore()
      const { BookmarkItem } = await import('./BookmarkItem')

      // Act
      const screen = await render(
        <Provider store={store}>
          <TooltipProvider>
            <BookmarkItem bookmark={makeBookmark({ installStatus })} />
          </TooltipProvider>
        </Provider>,
      )

      // Assert
      await expect
        .element(screen.getByRole('button', { name: 'View details for task' }))
        .toBeVisible()
      expect(screen.getByRole('img', { name: 'Installed' }).query()).toBeNull()
      expect(
        screen.getByRole('button', { name: /^Install/ }).query(),
      ).toBeNull()
    },
  )
})

describe('BookmarkItem source', () => {
  test('names a bookmark without a repository "Local" instead of a placeholder link', async () => {
    // Arrange
    const store = await createStore()
    const { BookmarkItem } = await import('./BookmarkItem')
    const screen = await render(
      <Provider store={store}>
        <TooltipProvider delayDuration={0}>
          <BookmarkItem
            bookmark={makeBookmark({
              repo: repositoryId(''),
              url: toHttpUrl('https://github.com/'),
            })}
          />
        </TooltipProvider>
      </Provider>,
    )

    // Act
    await screen.getByText('Local').hover()

    // Assert
    await expect.element(screen.getByRole('tooltip')).toHaveTextContent('Local')
  })
})

describe('BookmarkItem detail view', () => {
  test('opens the skill detail view when the row is clicked', async () => {
    // Arrange
    const store = await createStore()
    const { BookmarkItem } = await import('./BookmarkItem')
    const bookmark = makeBookmark()
    const screen = await render(
      <Provider store={store}>
        <TooltipProvider>
          <BookmarkItem bookmark={bookmark} />
        </TooltipProvider>
      </Provider>,
    )

    // Act
    await screen.getByRole('button', { name: 'View details for task' }).click()

    // Assert
    expect(store.getState().ui.selectedBookmarkForDetail).toEqual(bookmark.name)
  })

  test('opens the skill detail view when Enter is pressed on the focused row', async () => {
    // Arrange
    const store = await createStore()
    const { BookmarkItem } = await import('./BookmarkItem')
    const bookmark = makeBookmark()
    const screen = await render(
      <Provider store={store}>
        <TooltipProvider>
          <BookmarkItem bookmark={bookmark} />
        </TooltipProvider>
      </Provider>,
    )
    // Focus the row directly (not via click) so the keypress is the only trigger
    // that could open the detail view — clicking would itself open it and mask the result.
    const row = screen.getByRole('button', { name: 'View details for task' })
    row.element().focus()

    // Act
    await userEvent.keyboard('{Enter}')

    // Assert
    expect(store.getState().ui.selectedBookmarkForDetail).toEqual(bookmark.name)
  })
})

describe('BookmarkItem remove', () => {
  test('removing a bookmark drops it from the list without opening its detail view', async () => {
    // Arrange
    const store = await createStore()
    const { addBookmark } =
      await import('@/renderer/src/redux/slices/bookmarkSlice')
    const { BookmarkItem } = await import('./BookmarkItem')
    const bookmark = makeBookmark()
    // Seed the store so the remove reducer has a matching entry to filter out.
    store.dispatch(
      addBookmark({
        name: bookmark.name,
        repo: bookmark.repo,
        url: bookmark.url,
      }),
    )
    const screen = await render(
      <Provider store={store}>
        <TooltipProvider>
          <BookmarkItem bookmark={bookmark} />
        </TooltipProvider>
      </Provider>,
    )

    // Act
    await screen
      .getByRole('button', { name: 'Remove task from bookmarks' })
      .click()

    // Assert
    expect(store.getState().bookmarks.items).toEqual([])
    // stopPropagation must keep the row's own click (open detail) from firing.
    expect(store.getState().ui.selectedBookmarkForDetail).toBeNull()
  })
})
