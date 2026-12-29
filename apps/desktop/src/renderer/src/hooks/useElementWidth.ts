import { useMemo, useState, useSyncExternalStore } from 'react'

/** Width of one element as React's external-store hook reads it. */
interface WidthStore {
  subscribe: (notify: () => void) => () => void
  getWidth: () => number
}

/**
 * Measure an element for {@link useElementWidth}. The width changes only when
 * the observer reports it. Reading the element during a render instead would
 * lose a change: a width that goes away and comes back within one frame is
 * never reported, and the render in between would keep the wrong one.
 * @param element - Element to measure; null until it is mounted.
 * @returns A store that starts with the current width.
 * @example
 * createWidthStore(pane).getWidth() // => 1429
 */
function createWidthStore(element: HTMLElement | null): WidthStore {
  let width = element?.clientWidth ?? 0
  return {
    getWidth: () => width,
    subscribe: (notify) => {
      if (element === null) return (): void => {}
      const observer = new ResizeObserver(() => {
        width = element.clientWidth
        notify()
      })
      observer.observe(element)
      return (): void => observer.disconnect()
    },
  }
}

/** What {@link useElementWidth} gives its component. */
interface MeasuredElement {
  /** Ref callback for the element to measure. */
  attach: (element: HTMLElement | null) => void
  /** The mounted element, or null. */
  element: HTMLElement | null
  /** Inner width in whole CSS pixels, 0 before the element is mounted. */
  width: number
}

/**
 * Tracks the inner width of an element, without its scrollbar. The skill
 * columns and the Inspector follow it, because a pane changes width with the
 * window, the separator and the Inspector. A store subscription, not a state
 * update from an effect: React then renders the new width before the next paint.
 * @returns The ref to attach, the element and its width.
 * @example
 * const { attach, width } = useElementWidth()
 * return <div ref={attach}>{width}</div> // => 1429
 */
export function useElementWidth(): MeasuredElement {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const store = useMemo(() => createWidthStore(element), [element])
  const width = useSyncExternalStore(store.subscribe, store.getWidth)
  return { attach: setElement, element, width }
}
