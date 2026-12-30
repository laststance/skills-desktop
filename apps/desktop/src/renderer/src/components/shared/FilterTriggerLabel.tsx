import type React from 'react'
import { match, P } from 'ts-pattern'

/**
 * Classes of every filter button in the Installed toolbar, so they look like one
 * group. The toolbar (`@container/toolbar`) is 232px wide in an 800px window;
 * in the compact tier the buttons drop their icons and use the short label, so three of
 * them still fit on one line.
 */
export const FILTER_TRIGGER_CLASS =
  'min-w-0 @max-compact/toolbar:gap-1 @max-compact/toolbar:px-1.5 @max-compact/toolbar:text-xs'

/**
 * An active filter: the tint of a selected segment with full-strength text.
 * `text-primary` is gray in the neutral themes, so an active filter looked weaker
 * than the unused ones beside it.
 */
export const FILTER_TRIGGER_ACTIVE_CLASS = 'bg-primary/20'

/** For the decorative icon at the start of a filter button. */
export const FILTER_TRIGGER_ICON_CLASS = '@max-compact/toolbar:hidden'

/**
 * Text of a filter button, for {@link BookmarkCategoryFilter} and the filters of
 * the Installed toolbar.
 * @param label - What the filter shows now, such as `All repos` or a repository.
 * @param shortLabel - Text for a narrow toolbar. Pass it only while nothing is
 *   filtered, or when the chosen value also stands elsewhere on screen.
 * @returns The label, and in a narrow toolbar the short one instead.
 * @example <FilterTriggerLabel label="All repos" shortLabel="Repo" />
 */
export const FilterTriggerLabel = function FilterTriggerLabel({
  label,
  shortLabel,
}: {
  label: string
  shortLabel?: string
}): React.ReactElement {
  // shortLabel is string | undefined.
  return match(shortLabel)
    .with(undefined, () => <span className="truncate">{label}</span>)
    .with(P.nonNullable, (shortLabel) => (
      <>
        <span className="truncate @max-compact/toolbar:hidden">{label}</span>
        <span className="hidden @max-compact/toolbar:inline">{shortLabel}</span>
      </>
    ))
    .exhaustive()
}
