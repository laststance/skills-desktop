import { Bookmark, ExternalLink, X } from 'lucide-react'
import type React from 'react'
import { match, P } from 'ts-pattern'

import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  removeBookmark,
  selectBookmarkItems,
  selectCategoryForSkill,
} from '@/renderer/src/redux/slices/bookmarkSlice'
import type { BookmarkedSkill, SkillName } from '@/shared/types'

import { BookmarkCategoryLabel } from '../../bookmarks/BookmarkCategoryLabel'
import { categoryAppearance } from '../../bookmarks/categoryAppearance'

// ----------------------------------------------------------------------------
// BookmarkRow — single saved skill entry with open + remove affordances.
// Extracted so the scroll list can stay trivially readable.
// ----------------------------------------------------------------------------

interface BookmarkRowProps {
  bookmark: BookmarkedSkill
  onRemove: (name: SkillName) => void
}

const BookmarkRow = function BookmarkRow({
  bookmark,
  onRemove,
}: BookmarkRowProps): React.ReactElement {
  const category = useAppSelector((state) =>
    selectCategoryForSkill(state, bookmark.name),
  )
  return (
    <li
      data-bookmark-category={category?.id}
      style={categoryAppearance(category)}
      className="group relative flex items-center gap-2 rounded-md px-2 py-1.5 pr-1 hover:bg-muted"
    >
      <Bookmark className="h-3 w-3 shrink-0 text-primary" aria-hidden="true" />
      {bookmark.repo ? (
        <a
          href={bookmark.url}
          target="_blank"
          rel="noopener noreferrer"
          className="
            flex-1 min-w-0 inline-flex items-center gap-1 pr-7 text-xs
            text-foreground hover:text-primary focus-visible:outline-none
            focus-visible:ring-2 focus-visible:ring-ring rounded
          "
        >
          <span className="truncate font-medium">{bookmark.name}</span>
          <BookmarkCategoryLabel category={category} />
          <span className="truncate text-muted-foreground">
            {bookmark.repo}
          </span>
          <ExternalLink
            className="h-2.5 w-2.5 shrink-0 opacity-0 group-hover:opacity-60 transition-opacity"
            aria-hidden="true"
          />
        </a>
      ) : (
        // No repository was recorded, so there is no source page to open.
        <span className="flex-1 min-w-0 inline-flex items-center gap-1 pr-7 text-xs text-foreground">
          <span className="truncate font-medium">{bookmark.name}</span>
          <BookmarkCategoryLabel category={category} />
        </span>
      )}
      <button
        type="button"
        onClick={() => onRemove(bookmark.name)}
        aria-label={`Remove bookmark ${bookmark.name}`}
        title={`Remove ${bookmark.name}`}
        data-bookmark-remove-button
        // Absolute placement keeps the destructive action out of row layout,
        // reserving 32px (28px button + 4px offset) on the right edge.
        className="
          absolute right-1 top-1/2 z-10 flex size-7 -translate-y-1/2 items-center justify-center
          rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive
          opacity-0 group-hover:opacity-100 focus-visible:opacity-100
          transition-[opacity,background-color,color]
          focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring
        "
      >
        <X className="h-3 w-3" aria-hidden="true" />
      </button>
    </li>
  )
}

/**
 * Bookmarks widget body.
 *
 * Lists the user's saved skills. A row with a repository opens its source URL
 * in the system browser (the main process's setWindowOpenHandler routes
 * `<a target="_blank">` through `shell.openExternal`, so no IPC needed); a row
 * without one is plain text.
 * Remove button pulls the entry out of the persisted bookmarks slice.
 *
 * Rendering the empty state inline rather than hiding the whole widget
 * keeps the dashboard layout stable — the user's grid position is preserved
 * even before they've saved anything.
 */
export const BookmarksWidget = function BookmarksWidget(): React.ReactElement {
  const dispatch = useAppDispatch()
  const bookmarks = useAppSelector(selectBookmarkItems)

  const handleRemove = (name: SkillName): void => {
    dispatch(removeBookmark(name))
  }

  // bookmarks is BookmarkedSkill[].
  return match(bookmarks)
    .with([], () => (
      <div className="h-full w-full flex flex-col items-center justify-center gap-1 px-4 text-center">
        <Bookmark
          className="h-5 w-5 text-muted-foreground/60"
          aria-hidden="true"
        />

        <p className="text-xs text-muted-foreground">
          Bookmark a skill to find it here.
        </p>
      </div>
    ))
    .with([P._, ...P.array()], () => (
      <div className="h-full w-full overflow-y-auto py-1">
        <ul className="flex flex-col gap-0.5 px-1">
          {bookmarks.map((bookmark) => (
            <BookmarkRow
              key={bookmark.name}
              bookmark={bookmark}
              onRemove={handleRemove}
            />
          ))}
        </ul>
      </div>
    ))
    .exhaustive()
}
