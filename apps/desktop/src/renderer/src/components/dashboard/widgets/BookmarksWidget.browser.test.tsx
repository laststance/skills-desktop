import { configureStore } from '@reduxjs/toolkit'
import { Provider } from 'react-redux'
import { describe, expect, test } from 'vitest'
import { render } from 'vitest-browser-react'

import '@/renderer/src/styles/globals.css'
import type { RepositoryId, SkillName } from '@/shared/types'
import { toHttpUrl, toSkillName } from '@/shared/types'

/**
 * Render the real BookmarksWidget reducer with one bookmark.
 * @param name - Skill name shown in the widget row.
 * @returns Render screen plus the backing Redux store.
 */
async function renderBookmarksWidget(
  name: SkillName = toSkillName('very-long-skill-name'),
) {
  const [{ default: bookmarkReducer, addBookmark }, { BookmarksWidget }] =
    await Promise.all([
      import('@/renderer/src/redux/slices/bookmarkSlice'),
      import('./BookmarksWidget'),
    ])
  const store = configureStore({
    reducer: {
      bookmarks: bookmarkReducer,
    },
  })

  store.dispatch(
    addBookmark({
      name,
      repo: 'laststance/skills' as RepositoryId,
      url: toHttpUrl('https://github.com/acme/very-long-skill-name'),
    }),
  )

  const screen = await render(
    <Provider store={store}>
      <div style={{ width: 160 }}>
        <BookmarksWidget />
      </div>
    </Provider>,
  )

  return { screen, store }
}

describe('BookmarksWidget', () => {
  test('keeps long bookmark text reachable alongside the remove control', async () => {
    // Arrange + Act
    const { screen } = await renderBookmarksWidget()

    // Assert
    await expect.element(screen.getByText('very-long-skill-name')).toBeVisible()
    await expect.element(screen.getByText('laststance/skills')).toBeVisible()

    const removeButton = screen
      .getByRole('button', { name: /Remove bookmark very-long-skill-name/i })
      .element() as HTMLButtonElement

    expect(removeButton.title).toBe('Remove very-long-skill-name')
  })

  test('still removes the bookmark through the compact control', async () => {
    // Arrange
    const { screen, store } = await renderBookmarksWidget(toSkillName('task'))
    const removeButton = screen
      .getByRole('button', { name: /Remove bookmark task/i })
      .element() as HTMLButtonElement

    // Act
    removeButton.click()

    // Assert
    expect(store.getState().bookmarks.items).toEqual([])
  })

  test('shows the repository alongside a bookmark that has a source repo', async () => {
    // Arrange
    const [{ default: bookmarkReducer, addBookmark }, { BookmarksWidget }] =
      await Promise.all([
        import('@/renderer/src/redux/slices/bookmarkSlice'),
        import('./BookmarksWidget'),
      ])
    const store = configureStore({
      reducer: {
        bookmarks: bookmarkReducer,
      },
    })
    store.dispatch(
      addBookmark({
        name: toSkillName('task'),
        repo: 'vercel-labs/skills' as RepositoryId,
        url: toHttpUrl('https://github.com/acme/task'),
      }),
    )

    // Act
    const screen = await render(
      <Provider store={store}>
        <BookmarksWidget />
      </Provider>,
    )

    // Assert
    await expect.element(screen.getByText('vercel-labs/skills')).toBeVisible()
  })

  test('shows a bookmark saved without a source repo as plain text, not a link', async () => {
    // Arrange
    const [{ default: bookmarkReducer, addBookmark }, { BookmarksWidget }] =
      await Promise.all([
        import('@/renderer/src/redux/slices/bookmarkSlice'),
        import('./BookmarksWidget'),
      ])
    const store = configureStore({
      reducer: {
        bookmarks: bookmarkReducer,
      },
    })
    store.dispatch(
      addBookmark({
        name: toSkillName('repo-less-skill'),
        repo: '',
        url: toHttpUrl('https://github.com/acme/repo-less-skill'),
      }),
    )

    // Act
    const screen = await render(
      <Provider store={store}>
        <BookmarksWidget />
      </Provider>,
    )

    // Assert
    await expect.element(screen.getByText('repo-less-skill')).toBeVisible()
    // There is no source page to open, so the name must not be a link.
    expect(screen.getByRole('link').query()).toBeNull()
  })
})
