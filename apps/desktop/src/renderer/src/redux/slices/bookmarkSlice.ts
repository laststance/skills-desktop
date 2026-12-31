import type { PayloadAction } from '@reduxjs/toolkit'
import { createSelector, createSlice } from '@reduxjs/toolkit'
import { match, P } from 'ts-pattern'

import type { RootState } from '@/renderer/src/redux/store'
import type {
  BookmarkCategoryId,
  BookmarkedSkill,
  Skill,
  SkillName,
} from '@/shared/types'
import { toBookmarkCategoryId, toIsoTimestamp } from '@/shared/types'

import {
  ALL_CATEGORIES,
  UNCATEGORIZED,
  STARTER_CATEGORIES,
  categoryNameError,
  type BookmarkCategory,
} from '../bookmarkCategories'

/**
 * Payload for the `addBookmark` action — every BookmarkedSkill field
 * except `bookmarkedAt`, which the reducer stamps with `new Date().toISOString()`.
 * Named so callers (e.g. BookmarkButton) reference one shape
 * instead of repeating `Omit<BookmarkedSkill, 'bookmarkedAt'>` inline.
 * @example { name: 'task', repo: 'vercel-labs/skills', url: 'https://github.com/vercel-labs/skills' }
 */
type AddBookmarkPayload = Omit<BookmarkedSkill, 'bookmarkedAt' | 'categoryId'>

/**
 * Redux state for the Bookmarks feature.
 * Persisted to localStorage via redux-persist so entries survive app restarts.
 */
interface BookmarkState {
  /** Bookmark entries in insertion order (newest pushed to end). */
  items: BookmarkedSkill[]
  categories: BookmarkCategory[]
}

const initialState: BookmarkState = {
  items: [],
  categories: STARTER_CATEGORIES,
}

const bookmarkSlice = createSlice({
  name: 'bookmarks',
  initialState,
  reducers: {
    /**
     * Add a skill to bookmarks. Ignores duplicates by name.
     * @param action.payload - Skill info without bookmarkedAt (auto-set)
     * @example
     * dispatch(addBookmark({ name: 'task', repo: 'vercel-labs/skills', url: 'https://github.com/vercel-labs/skills' }))
     */
    addBookmark: (state, action: PayloadAction<AddBookmarkPayload>) => {
      const exists = state.items.some((b) => b.name === action.payload.name)
      // exists is boolean.
      match(exists)
        .with(false, () => {
          state.items.push({
            ...action.payload,
            bookmarkedAt: toIsoTimestamp(new Date().toISOString()),
          })
        })
        .with(true, () => undefined)
        .exhaustive()
    },
    /** Commit a name and color together. Creating from a bookmark also assigns its category. */
    saveBookmarkCategory: (
      state,
      {
        payload,
      }: PayloadAction<{ category: BookmarkCategory; createFor?: SkillName }>,
    ) => {
      const { category, createFor } = payload
      const current = state.categories.find((item) => item.id === category.id)
      // categoryNameError() is string | undefined.
      return match(
        categoryNameError(category.name, state.categories, current?.id),
      )
        .with(undefined, '', () => {
          const saved = { ...category, name: category.name.trim() }
          if (createFor !== undefined) {
            const bookmark = state.items.find((item) => item.name === createFor)
            if (!bookmark || current) return
            state.categories.push(saved)
            bookmark.categoryId = saved.id
          } else
            // current is WritableNonArrayDraft | undefined.
            match(current)
              .with(P.nonNullable, (current) => {
                Object.assign(current, saved)
              })
              .with(undefined, () => undefined)
              .exhaustive()
        })
        .with(P.string, () => undefined)
        .exhaustive()
    },
    /** Only saved skills can receive a category. Clearing is a single bookmark edit. */
    assignBookmarkCategory: (
      state,
      {
        payload,
      }: PayloadAction<{ name: SkillName; categoryId?: BookmarkCategoryId }>,
    ) => {
      const bookmark = state.items.find((item) => item.name === payload.name)
      // bookmark is WritableNonArrayDraft | undefined.
      return match(bookmark)
        .with(undefined, () => undefined)
        .with(P.nonNullable, (bookmark) => {
          // payload.categoryId is BookmarkCategoryId | undefined.
          match(payload.categoryId)
            .with(undefined, () => {
              delete bookmark.categoryId
            })
            .with(P.nonNullable, () => {
              if (
                state.categories.some((item) => item.id === payload.categoryId)
              )
                bookmark.categoryId = payload.categoryId
            })
            .exhaustive()
        })
        .exhaustive()
    },
    /** Delete the definition and release its assignments in the same dispatch. */
    deleteBookmarkCategory: (state, { payload }: PayloadAction<string>) => {
      state.categories = state.categories.filter(
        (category) => category.id !== payload,
      )
      for (const bookmark of state.items) {
        if (bookmark.categoryId === payload) delete bookmark.categoryId
      }
    },
    /**
     * Remove a bookmark by skill name.
     * @param action.payload - Skill name to remove
     * @example
     * dispatch(removeBookmark('task'))
     */
    removeBookmark: (state, action: PayloadAction<SkillName>) => {
      state.items = state.items.filter((b) => b.name !== action.payload)
    },
  },
})

export const {
  addBookmark,
  removeBookmark,
  assignBookmarkCategory,
  saveBookmarkCategory,
  deleteBookmarkCategory,
} = bookmarkSlice.actions

/** Redux state shape required by bookmark selectors (slice tests use a minimal store). */
type BookmarkSelectorState = Pick<RootState, 'bookmarks'>

/**
 * Select all bookmarked skills.
 * @returns BookmarkedSkill[]
 */
export const selectBookmarkItems = (
  state: BookmarkSelectorState,
): BookmarkedSkill[] => state.bookmarks.items

/** Monitors bookmarks by their existing name key across the four supported surfaces. */
const selectBookmarksByName = createSelector(
  [selectBookmarkItems],
  (items) => new Map(items.map((item) => [item.name, item])),
)

export const selectBookmarkCategories = (
  state: BookmarkSelectorState,
): BookmarkCategory[] => state.bookmarks.categories
const selectCategoryById = createSelector(
  [selectBookmarkCategories],
  (categories) =>
    new Map(categories.map((category) => [category.id, category])),
)

/** Resolve an assignment against the live registry; a deleted or unknown ID is unclassified.
 * @example selectCategoryForSkill(state, skill.name)?.name
 */
export function selectCategoryForSkill(
  state: BookmarkSelectorState,
  name: SkillName,
): BookmarkCategory | undefined {
  const id = selectBookmarksByName(state).get(name)?.categoryId
  return id === undefined ? undefined : selectCategoryById(state).get(id)
}

const selectAssignedNames = createSelector(
  [
    selectBookmarkItems,
    selectCategoryById,
    (_state: BookmarkSelectorState, filter: string) => filter,
  ],
  (items, byId, filter) =>
    new Set(
      items
        .filter(
          (item) =>
            (byId.get(item.categoryId ?? toBookmarkCategoryId(''))?.id ??
              UNCATEGORIZED) === filter,
        )
        .map((item) => item.name),
    ),
)

/** A category limits results to saved names. All reuses the existing list without reading bookmark state.
 * @example selectCategoryMemberNames(state, 'security')?.has(skill.name)
 */
export function selectCategoryMemberNames(
  state: BookmarkSelectorState,
  filter: string = ALL_CATEGORIES,
): ReadonlySet<SkillName> | undefined {
  return filter === ALL_CATEGORIES
    ? undefined
    : selectAssignedNames(state, filter)
}

/**
 * The name under which a skill is bookmarked, or would be. While a dead link has the
 * title of the skill, the list shows its folder name, and then a new bookmark gets the
 * title. A bookmark under the folder name wins, because v0.43.1 and older saved it so.
 * Every card, menu and row goes through it, so none of them adds a second bookmark.
 * @example selectBookmarkName(state, { name: 'renamed-dir', title: 'task' }) // => 'task'
 * @example selectBookmarkName(state, { name: 'task' }) // => 'task'
 */
export const selectBookmarkName = (
  state: BookmarkSelectorState,
  { name, title }: Pick<Skill, 'name' | 'title'>,
): SkillName =>
  title === undefined || selectBookmarksByName(state).has(name) ? name : title

/**
 * Check if a skill is bookmarked by name.
 * @param name - Name of the bookmark, from {@link selectBookmarkName} for a skill
 * @returns boolean
 * @example
 * const isBookmarked = useAppSelector((state) => selectIsBookmarked(state, 'task'))
 */
export const selectIsBookmarked = (
  state: BookmarkSelectorState,
  name: SkillName,
): boolean => selectBookmarksByName(state).has(name)

export default bookmarkSlice.reducer
