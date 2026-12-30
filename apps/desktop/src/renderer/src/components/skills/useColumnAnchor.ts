import { useLayoutEffect, useRef } from 'react'
import { match, P } from 'ts-pattern'

/** The view's own way to find and show items; List names skills, Tree names rows. */
interface ColumnAnchorOptions {
  /** Scrolling element of the view; null until it is mounted. */
  scroller: HTMLElement | null
  /** Column count of this render. */
  columns: number
  /** Height of the scroller in this render. */
  height: number
  /** What the view lists now; a new array means that items may have moved. */
  items: readonly unknown[]
  /** Names the first visible item of a layout with that many columns, scrolled that far. */
  findFirstVisible: (columns: number, scrollTop: number) => string | null
  /** Names the item with the focus, if it was visible in that layout and height. */
  findVisibleFocus: (
    columns: number,
    scrollTop: number,
    height: number,
  ) => string | null
  /** Moves the item into the first visible row; null means the top of the list. */
  scrollToItem: (item: string | null) => void
}

/**
 * Keeps the reader's place when the number of skill columns changes, because
 * every item then moves to another row. List and Tree both use it. The first
 * rule that fits picks the item to keep: the visible item with the focus, the
 * top of the list, the first visible item. The choice stays until the user
 * scrolls or the list changes, so going from 4 columns to 1 and back ends where
 * it started.
 * @param options - Scroller, its column count and height, items and the view's own lookups.
 * @returns Scroll handler for the scroller; it notes where the user scrolled to.
 * @example
 * const handleScroll = useColumnAnchor({ scroller, columns, height, items, findFirstVisible, findVisibleFocus, scrollToItem })
 */
export function useColumnAnchor({
  scroller,
  columns,
  height,
  items,
  findFirstVisible,
  findVisibleFocus,
  scrollToItem,
}: ColumnAnchorOptions): () => void {
  /** The item kept by the last column change, and the list it was chosen in. */
  const kept = useRef<{
    item: string | null
    items: readonly unknown[]
  } | null>(null)
  const lastScrollTop = useRef(0)
  const lastColumns = useRef(columns)
  const lastHeight = useRef(height)

  useLayoutEffect(() => {
    const previousColumns = lastColumns.current
    // A window can change both at once; what was visible depends on the old height.
    const previousHeight = lastHeight.current
    lastHeight.current = height
    if (scroller === null || previousColumns === columns) return
    lastColumns.current = columns
    // The new layout can be shorter and has then moved `scroller.scrollTop`
    // already, so only the noted position tells what the user was looking at.
    const scrollTop = lastScrollTop.current
    let item = findVisibleFocus(previousColumns, scrollTop, previousHeight)
    if (item === null && kept.current?.items === items) {
      item = kept.current.item
    } else if (item === null && scrollTop > 0) {
      item = findFirstVisible(previousColumns, scrollTop)
    }
    kept.current = { item, items }
    scrollToItem(item)
    // Note our own position, so its scroll event is not taken for the user's.
    lastScrollTop.current = scroller.scrollTop
  })

  return (): void => {
    // scroller is HTMLElement | null.
    return match(scroller)
      .with(null, () => undefined)
      .with(P.nonNullable, (scroller) => {
        const { scrollTop } = scroller
        // The event of our own scroll above, not a new choice by the user.
        if (Math.abs(scrollTop - lastScrollTop.current) <= 1) return
        lastScrollTop.current = scrollTop
        kept.current = null
      })
      .exhaustive()
  }
}
