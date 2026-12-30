import { describe, expect, test } from 'vitest'
import { render } from 'vitest-browser-react'

import type { BookmarkCategory } from '@/renderer/src/redux/bookmarkCategories'
import { toBookmarkCategoryId } from '@/shared/types'

import { BookmarkCategoryLabel } from './BookmarkCategoryLabel'

const category: BookmarkCategory = {
  id: toBookmarkCategoryId('cat-1'),
  name: 'Research',
  color: 'blue',
}

describe('BookmarkCategoryLabel', () => {
  test('shows the category name with its full label as the tooltip', async () => {
    // Arrange + Act
    const screen = await render(<BookmarkCategoryLabel category={category} />)

    // Assert
    const label = screen.getByText('Research')
    await expect.element(label).toBeVisible()
    await expect.element(label).toHaveAttribute('title', 'Research')
  })

  test('renders nothing when the row has no category', async () => {
    // Arrange + Act
    const screen = await render(<BookmarkCategoryLabel category={undefined} />)

    // Assert — read-only rows without a category stay silent instead of
    // showing an empty chip.
    expect(
      screen.container.querySelector('.bookmark-category-label'),
    ).toBeNull()
  })
})
