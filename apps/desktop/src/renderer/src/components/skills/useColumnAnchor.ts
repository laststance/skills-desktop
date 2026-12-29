import { useLayoutEffect, useRef } from 'react'

/** The view's own way to find and show items; List names skills, Tree names rows. */
interface ColumnAnchorOptions {
  /** Scrolling element of the view; null until it is mounted. */
  scroller: HTMLElement | null
  /** Column count of this render. */
  columns: number
  /** Names the item to keep when the user has scrolled to `scrollTop`. */
  findFirstVisible: (scrollTop: number) => string | null
  /** Names the item with the focus, if it was visible in the layout before the change. */
  findVisibleFocus: (
    previousColumns: number,
    previousScrollTop: number,
  ) => string | null
  /** Moves the item into the first visible row; null means the top of the list. */
  scrollToItem: (item: string | null) => void
}

/**
 * Keeps the reader's place when the number of skill columns changes, because
 * every item then moves to another row. List and Tree both use it. The first
 * rule that fits picks the item to keep: the visible item with the focus, the
 * top of the list, the first visible item. The choice stays until the user
 * scrolls, so going from 4 columns to 1 and back ends where it started.
 * @param options - Scroller, column count and the view's own lookups.
 * @returns Scroll handler for the scroller; it notes where the user scrolled to.
 * @example
 * const handleScroll = useColumnAnchor({ scroller, columns, findFirstVisible, findVisibleFocus, scrollToItem })
 */
export function useColumnAnchor({
  scroller,
  columns,
  findFirstVisible,
  findVisibleFocus,
  scrollToItem,
}: ColumnAnchorOptions): () => void {
  const anchor = useRef<string | null>(null)
  const lastScrollTop = useRef(0)
  const lastColumns = useRef(columns)

  useLayoutEffect(() => {
    const previousColumns = lastColumns.current
    if (scroller === null || previousColumns === columns) return
    lastColumns.current = columns
    scrollToItem(
      findVisibleFocus(previousColumns, lastScrollTop.current) ??
        anchor.current,
    )
    // Note our own position, so its scroll event is not taken for the user's.
    lastScrollTop.current = scroller.scrollTop
  })

  return (): void => {
    if (scroller === null) return
    const { scrollTop } = scroller
    // The event of our own scroll above, not a new choice by the user.
    if (Math.abs(scrollTop - lastScrollTop.current) <= 1) return
    lastScrollTop.current = scrollTop
    anchor.current = scrollTop <= 0 ? null : findFirstVisible(scrollTop)
  }
}
