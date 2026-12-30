import { Check, X } from 'lucide-react'
import type React from 'react'
import { match } from 'ts-pattern'

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/renderer/src/components/ui/tooltip'
import { cn } from '@/renderer/src/lib/utils'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  removeBookmark,
  selectCategoryForSkill,
} from '@/renderer/src/redux/slices/bookmarkSlice'
import type { BookmarkForDetail } from '@/renderer/src/redux/slices/uiSlice'
import { setSelectedBookmarkForDetail } from '@/renderer/src/redux/slices/uiSlice'
import { LOCAL_SOURCE_LABEL } from '@/shared/constants'

import { BookmarkCategoryLabel } from '../bookmarks/BookmarkCategoryLabel'
import { categoryAppearance } from '../bookmarks/categoryAppearance'

interface BookmarkItemProps {
  bookmark: BookmarkForDetail
}

/**
 * Single bookmarked skill row in the sidebar; opens the detail modal on click.
 * Shows name + repo with an inline "Installed" check when the same source is installed.
 * Remove (X) fades in small at the top-right on hover (Sonner-style), sharing
 * the app's canonical remove vocabulary with BookmarksWidget — destructive-tint
 * hover, not a gray box — so the title keeps full width with no permanent slot.
 */
export const BookmarkItem = function BookmarkItem({
  bookmark,
}: BookmarkItemProps): React.ReactElement {
  const dispatch = useAppDispatch()
  const category = useAppSelector((state) =>
    selectCategoryForSkill(state, bookmark.name),
  )

  const handleRemove = (e: React.MouseEvent): void => {
    e.stopPropagation()
    dispatch(removeBookmark(bookmark.name))
  }

  const handleClick = (): void => {
    dispatch(setSelectedBookmarkForDetail(bookmark.name))
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault()
      handleClick()
    }
  }

  return (
    <div
      // react-doctor-disable-next-line react-doctor/prefer-tag-over-role -- the row contains a nested Remove <button>; a native <button> cannot nest interactive children, so role="button" + tabIndex={0} + Enter/Space onKeyDown is the accessible equivalent.
      role="button"
      tabIndex={0}
      data-bookmark-category={category?.id}
      style={categoryAppearance(category)}
      aria-label={`View details for ${bookmark.name}`}
      aria-description={category?.name}
      className={cn(
        'relative flex w-full items-center py-1.5 px-2 rounded-md transition-colors group cursor-pointer hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
      )}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
    >
      {/* pr-7 reserves the top-right strip for the absolute Remove (X) below, */}
      {/* so it never overlaps the title/status and the row doesn't shift on hover. */}
      <div className="flex min-w-0 flex-1 items-center gap-2 pr-7">
        <Tooltip>
          <TooltipTrigger asChild>
            <div className="flex flex-col min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-1">
                <span className="text-sm truncate">{bookmark.name}</span>
                <BookmarkCategoryLabel category={category} />
              </span>
              <span className="text-xs text-muted-foreground truncate">
                {bookmark.repo || LOCAL_SOURCE_LABEL}
              </span>
            </div>
          </TooltipTrigger>
          <TooltipContent side="right">
            {/* Without a repository the saved URL is only a placeholder. */}
            <span>{bookmark.repo ? bookmark.url : LOCAL_SOURCE_LABEL}</span>
          </TooltipContent>
        </Tooltip>

        {
          // bookmark.installStatus is BookmarkInstallStatus.
          match(bookmark.installStatus)
            .with('installed', () => (
              <Tooltip>
                <TooltipTrigger asChild>
                  {/* Non-interactive status glyph — matches SkillItem's linked */}
                  {/* check vocabulary (text-success/70), calmer than the X beside it. */}
                  <span
                    // react-doctor-disable-next-line react-doctor/prefer-tag-over-role -- composed status glyph (Check icon) collapsed to one labelled graphic via role="img"+aria-label. <img> needs a src and cannot wrap an icon component.
                    role="img"
                    aria-label="Installed"
                    className="shrink-0 text-success/70"
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                </TooltipTrigger>
                <TooltipContent side="left">Installed</TooltipContent>
              </Tooltip>
            ))
            .with(
              'different-source',
              'unknown-source',
              'not-installed',
              () => null,
            )
            .exhaustive()
        }
      </div>

      {/* Sonner-style remove: hidden at rest, fades in small at the top-right */}
      {/* corner on hover/focus (absolute → frees the title's full width). Shares */}
      {/* BookmarksWidget's destructive-tint hover vocabulary; 24px meets WCAG 2.5.8 AA. */}
      <button
        type="button"
        aria-label={`Remove ${bookmark.name} from bookmarks`}
        className="absolute top-1 right-1 flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-[opacity,background-color,color] hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={handleRemove}
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}
