import { match, P } from 'ts-pattern'

import type { BookmarkCategory } from '@/renderer/src/redux/bookmarkCategories'

/** Shows the saved category on read-only rows in Tree, the sidebar and the dashboard.
 * @example <BookmarkCategoryLabel category={category} />
 */
export function BookmarkCategoryLabel({
  category,
}: {
  category?: BookmarkCategory
}) {
  // category is BookmarkCategory | undefined.
  return match(category)
    .with(undefined, () => null)
    .with(P.nonNullable, (category) => (
      <span className="bookmark-category-label" title={category.name}>
        {category.name}
      </span>
    ))
    .exhaustive()
}
