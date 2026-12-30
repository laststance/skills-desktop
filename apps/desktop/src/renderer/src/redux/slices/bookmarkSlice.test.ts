import { configureStore } from '@reduxjs/toolkit'
import { describe, expect, test } from 'vitest'

import {
  toBookmarkCategoryId,
  repositoryId,
  toHttpUrl,
  toSkillName,
} from '@/shared/types'

async function createTestStore() {
  const { default: bookmarkReducer } = await import('./bookmarkSlice')
  return configureStore({ reducer: { bookmarks: bookmarkReducer } })
}

describe('bookmarkSlice', () => {
  test('renaming, recoloring and removing a category preserves every saved source', async () => {
    // Arrange
    const {
      addBookmark,
      assignBookmarkCategory,
      saveBookmarkCategory,
      deleteBookmarkCategory,
      selectCategoryForSkill,
    } = await import('./bookmarkSlice')
    const store = await createTestStore()
    const name = toSkillName('audit')
    store.dispatch(
      addBookmark({
        name,
        repo: repositoryId('owner/repo'),
        url: toHttpUrl('https://example.test/exact?q=1'),
      }),
    )
    const saved = store.getState().bookmarks.items[0]

    // Act
    store.dispatch(
      saveBookmarkCategory({
        category: {
          id: toBookmarkCategoryId('custom'),
          name: '  Auditing  ',
          color: 'teal',
        },
        createFor: name,
      }),
    )
    expect(selectCategoryForSkill(store.getState(), name)).toEqual({
      id: 'custom',
      name: 'Auditing',
      color: 'teal',
    })
    for (const invalid of [
      '   ',
      ' ALL categories ',
      'unCATEGORIZED',
      ' Security ',
    ]) {
      store.dispatch(
        saveBookmarkCategory({
          category: {
            id: toBookmarkCategoryId('custom'),
            name: invalid,
            color: 'red',
          },
        }),
      )
      expect(selectCategoryForSkill(store.getState(), name)?.name).toBe(
        'Auditing',
      )
    }
    store.dispatch(
      assignBookmarkCategory({
        name,
        categoryId: toBookmarkCategoryId('unknown-id'),
      }),
    )
    store.dispatch(
      saveBookmarkCategory({
        category: {
          id: toBookmarkCategoryId('custom'),
          name: 'Threat review',
          color: 'rose',
        },
      }),
    )
    expect(selectCategoryForSkill(store.getState(), name)).toEqual({
      id: 'custom',
      name: 'Threat review',
      color: 'rose',
    })
    store.dispatch(deleteBookmarkCategory('custom'))

    // Assert
    expect(store.getState().bookmarks.items).toEqual([saved])
    expect(selectCategoryForSkill(store.getState(), name)).toBeUndefined()
  })

  test('a category that was deleted meanwhile does not come back when its open editor is saved', async () => {
    // Arrange
    const { deleteBookmarkCategory, saveBookmarkCategory } =
      await import('./bookmarkSlice')
    const store = await createTestStore()
    const id = toBookmarkCategoryId('security')
    store.dispatch(deleteBookmarkCategory(id))

    // Act
    store.dispatch(
      saveBookmarkCategory({
        category: { id, name: 'Security checks', color: 'violet' },
      }),
    )

    // Assert
    expect(
      store.getState().bookmarks.categories.map((category) => category.name),
    ).toEqual(['Code Review', 'Frontend Design', 'Planning'])
  })

  test('a skill that is not saved cannot get a category', async () => {
    // Arrange
    const { assignBookmarkCategory, selectCategoryForSkill } =
      await import('./bookmarkSlice')
    const store = await createTestStore()
    const name = toSkillName('never-saved')

    // Act
    store.dispatch(
      assignBookmarkCategory({
        name,
        categoryId: toBookmarkCategoryId('security'),
      }),
    )

    // Assert
    expect(selectCategoryForSkill(store.getState(), name)).toBeUndefined()
    expect(store.getState().bookmarks.items).toEqual([])
  })

  test('starts with an empty saved list', async () => {
    // Arrange
    const store = await createTestStore()

    // Act
    const items = store.getState().bookmarks.items

    // Assert
    expect(items).toEqual([])
  })

  test('bookmarking a skill makes it appear in the saved list with its repo and url', async () => {
    // Arrange
    const { addBookmark } = await import('./bookmarkSlice')
    const store = await createTestStore()

    // Act
    store.dispatch(
      addBookmark({
        name: toSkillName('task'),
        repo: repositoryId('vercel-labs/skills'),
        url: toHttpUrl('https://github.com/acme/task'),
      }),
    )

    // Assert
    const items = store.getState().bookmarks.items
    expect(items).toHaveLength(1)
    expect(items[0].name).toBe('task')
    expect(items[0].repo).toBe('vercel-labs/skills')
    expect(items[0].url).toBe('https://github.com/acme/task')
    expect(items[0].bookmarkedAt).toBeTruthy()
  })

  test('stamps the saved skill with an ISO-formatted bookmark time', async () => {
    // Arrange
    const { addBookmark } = await import('./bookmarkSlice')
    const store = await createTestStore()

    // Act
    store.dispatch(
      addBookmark({
        name: toSkillName('task'),
        repo: repositoryId('vercel-labs/skills'),
        url: toHttpUrl('https://github.com/acme/task'),
      }),
    )

    // Assert
    const { bookmarkedAt } = store.getState().bookmarks.items[0]
    expect(new Date(bookmarkedAt).toISOString()).toBe(bookmarkedAt)
  })

  test('keeps a single entry when the same skill is bookmarked twice', async () => {
    // Arrange
    const { addBookmark } = await import('./bookmarkSlice')
    const store = await createTestStore()
    const payload = {
      name: toSkillName('task'),
      repo: repositoryId('vercel-labs/skills'),
      url: toHttpUrl('https://github.com/acme/task'),
    }

    // Act
    store.dispatch(addBookmark(payload))
    store.dispatch(addBookmark(payload))

    // Assert
    expect(store.getState().bookmarks.items).toHaveLength(1)
  })

  test('saves two distinct skills as separate entries', async () => {
    // Arrange
    const { addBookmark } = await import('./bookmarkSlice')
    const store = await createTestStore()

    // Act
    store.dispatch(
      addBookmark({
        name: toSkillName('task'),
        repo: repositoryId('vercel-labs/skills'),
        url: toHttpUrl('https://github.com/acme/task'),
      }),
    )
    store.dispatch(
      addBookmark({
        name: toSkillName('tdd'),
        repo: repositoryId('pbakaus/impeccable'),
        url: toHttpUrl('https://github.com/acme/tdd'),
      }),
    )

    // Assert
    expect(store.getState().bookmarks.items).toHaveLength(2)
  })

  test('removing a bookmark drops only that skill and leaves the rest saved', async () => {
    // Arrange
    const { addBookmark, removeBookmark } = await import('./bookmarkSlice')
    const store = await createTestStore()
    store.dispatch(
      addBookmark({
        name: toSkillName('task'),
        repo: repositoryId('vercel-labs/skills'),
        url: toHttpUrl('https://github.com/acme/task'),
      }),
    )
    store.dispatch(
      addBookmark({
        name: toSkillName('tdd'),
        repo: repositoryId('pbakaus/impeccable'),
        url: toHttpUrl('https://github.com/acme/tdd'),
      }),
    )

    // Act
    store.dispatch(removeBookmark(toSkillName('task')))

    // Assert
    const items = store.getState().bookmarks.items
    expect(items).toHaveLength(1)
    expect(items[0].name).toBe('tdd')
  })

  test('leaves the saved list unchanged when removing a name that was never bookmarked', async () => {
    // Arrange
    const { addBookmark, removeBookmark } = await import('./bookmarkSlice')
    const store = await createTestStore()
    store.dispatch(
      addBookmark({
        name: toSkillName('task'),
        repo: repositoryId('vercel-labs/skills'),
        url: toHttpUrl('https://github.com/acme/task'),
      }),
    )

    // Act
    store.dispatch(removeBookmark(toSkillName('nonexistent')))

    // Assert
    expect(store.getState().bookmarks.items).toHaveLength(1)
  })

  test('exposes the saved skill through the bookmark items state', async () => {
    // Arrange
    const { addBookmark } = await import('./bookmarkSlice')
    const store = await createTestStore()

    // Act
    store.dispatch(
      addBookmark({
        name: toSkillName('task'),
        repo: repositoryId('vercel-labs/skills'),
        url: toHttpUrl('https://github.com/acme/task'),
      }),
    )

    // Assert
    const items = store.getState().bookmarks.items
    expect(items).toHaveLength(1)
    expect(items[0].name).toBe('task')
  })

  test('reports a skill as bookmarked only when it is in the saved list', async () => {
    // Arrange
    const { addBookmark, selectIsBookmarked } = await import('./bookmarkSlice')
    const store = await createTestStore()
    store.dispatch(
      addBookmark({
        name: toSkillName('task'),
        repo: repositoryId('vercel-labs/skills'),
        url: toHttpUrl('https://github.com/acme/task'),
      }),
    )

    // Act
    const isTaskBookmarked = selectIsBookmarked(
      store.getState(),
      toSkillName('task'),
    )
    const isOtherBookmarked = selectIsBookmarked(
      store.getState(),
      toSkillName('other'),
    )

    // Assert
    expect(isTaskBookmarked).toBe(true)
    expect(isOtherBookmarked).toBe(false)
  })
})
