import { useMemo, useState, useSyncExternalStore } from 'react'
import { match, P } from 'ts-pattern'

/** Inner size of an element in whole CSS pixels, without its scrollbar. */
interface ElementSize {
  width: number
  height: number
}

/** Size of one element as React's external-store hook reads it. */
interface SizeStore {
  subscribe: (notify: () => void) => () => void
  getSize: () => ElementSize
}

/**
 * Measure an element for {@link useElementSize}. The size changes only when
 * the observer reports it. Reading the element during a render instead would
 * lose a change: a size that goes away and comes back within one frame is
 * never reported, and the render in between would keep the wrong one.
 * @param element - Element to measure; null until it is mounted.
 * @returns A store that starts with the current size.
 * @example
 * createSizeStore(pane).getSize() // => { width: 1429, height: 900 }
 */
function createSizeStore(element: HTMLElement | null): SizeStore {
  let size: ElementSize = {
    width: element?.clientWidth ?? 0,
    height: element?.clientHeight ?? 0,
  }
  return {
    getSize: () => size,
    subscribe: (notify) => {
      // element is HTMLElement | null.
      return match(element)
        .with(null, () => (): void => {})
        .with(P.nonNullable, (element) => {
          const observer = new ResizeObserver(() => {
            const { clientWidth: width, clientHeight: height } = element
            // The first report repeats the size read above; a new object would render again.
            if (width === size.width && height === size.height) return
            size = { width, height }
            notify()
          })
          observer.observe(element)
          return (): void => observer.disconnect()
        })
        .exhaustive()
    },
  }
}

/** What {@link useElementSize} gives its component. */
interface MeasuredElement extends ElementSize {
  /** Ref callback for the element to measure. */
  attach: (element: HTMLElement | null) => void
  /** The mounted element, or null. */
  element: HTMLElement | null
}

/**
 * Tracks the inner size of an element, without its scrollbar. The skill
 * columns and the Inspector follow it, because a pane changes size with the
 * window, the separator and the Inspector. Width and height arrive in the same
 * render. A store subscription, not a state update from an effect: React then
 * renders the new size before the next paint.
 * @returns The ref to attach, the element and its size; 0 by 0 before it is mounted.
 * @example
 * const { attach, width } = useElementSize()
 * return <div ref={attach}>{width}</div> // => 1429
 */
export function useElementSize(): MeasuredElement {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const store = useMemo(() => createSizeStore(element), [element])
  const { width, height } = useSyncExternalStore(store.subscribe, store.getSize)
  return { attach: setElement, element, width, height }
}
