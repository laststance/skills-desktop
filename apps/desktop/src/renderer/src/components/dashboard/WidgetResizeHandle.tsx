import type React from 'react'
import { useRef } from 'react'
import { match, P } from 'ts-pattern'

import type { WidgetDefinition, WidgetInstance, WidgetSize } from './types'
import { toGridColumnSpan, toGridRowSpan } from './types'
import { cellSpanPx } from './utils/cellSpanPx'
import {
  EDGE_REACH_PX,
  GRID_COLS,
  MIN_WIDTH_PULL_PX,
} from './utils/gridConstants'
import { getNearestSize, shownWidthPx } from './utils/widgetLayout'

interface WidgetResizeHandleProps {
  widget: WidgetInstance
  definition: WidgetDefinition
  /** Width between the paddings of the Dashboard. */
  innerWidthPx: number
  /** Saves the size. It starts from the layout at the time of the render that made it. */
  onResize: (size: WidgetSize) => void
}

/** What the pointer took hold of, until it lets go. */
interface Grip {
  startX: number
  startY: number
  /** The right edge of the Inspector. */
  edgeX: number
  widget: WidgetInstance
  /** The size that is saved now. */
  size: WidgetSize
  /**
   * From the render in which the pull began. Every step starts from the layout of that
   * moment, so a widget that had to make room goes back when the pointer does.
   */
  resize: WidgetResizeHandleProps['onResize']
}

/**
 * The corner that changes the size of a widget in Edit mode. The Dashboard shows one
 * per widget. The widget takes the nearest size at once while the user pulls, so what
 * is on the screen is what stays. Arrow keys change the size by one cell.
 * @param props.widget - The widget in saved cells.
 * @param props.definition - Gives the name for screen readers and the smallest size.
 * @param props.innerWidthPx - To tell which widths fit into the Inspector.
 * @param props.onResize - Called once for each new size, not for each pixel.
 * @example
 * <WidgetResizeHandle widget={widget} definition={definition} innerWidthPx={424} onResize={save} />
 */
export const WidgetResizeHandle = function WidgetResizeHandle({
  widget,
  definition,
  innerWidthPx,
  onResize,
}: WidgetResizeHandleProps): React.ReactElement {
  const gripRef = useRef<Grip | null>(null)
  const { minSize } = definition

  const resizeTo = (grip: Grip, size: WidgetSize): void => {
    if (size.w === grip.size.w && size.h === grip.size.h) return
    grip.size = size
    grip.resize(size)
  }

  const handlePointerDown = (event: React.PointerEvent): void => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    const scrollArea = event.currentTarget.closest('[data-dashboard-scroll]')
    gripRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      edgeX: scrollArea?.getBoundingClientRect().right ?? Infinity,
      widget,
      size: widget,
      resize: onResize,
    }
  }

  const handlePointerMove = (event: React.PointerEvent): void => {
    const grip = gripRef.current
    if (!grip) return
    // Only the pointer counts, not scrolling: a page that gets shorter scrolls too, and
    // its last widget would shrink on and on.
    const corner = {
      widthPx: getPulledWidthPx(grip, event.clientX, innerWidthPx),
      heightPx: cellSpanPx(grip.widget.h) + event.clientY - grip.startY,
    }
    resizeTo(grip, getNearestSize(corner, grip.widget, minSize, innerWidthPx))
  }

  const handlePointerCancel = (): void => {
    const grip = gripRef.current
    if (grip) resizeTo(grip, grip.widget)
  }

  const handleKeyDown = (event: React.KeyboardEvent): void => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    // event.key is string: every other key does nothing here.
    const step = match(event.key)
      .with('ArrowRight', () => ({ w: 1, h: 0 }))
      .with('ArrowLeft', () => ({ w: -1, h: 0 }))
      .with('ArrowDown', () => ({ w: 0, h: 1 }))
      .with('ArrowUp', () => ({ w: 0, h: -1 }))
      .with(P.string, () => null)
      .exhaustive()
    if (!step) return
    event.preventDefault()
    const w = Math.min(GRID_COLS, Math.max(minSize.w, widget.w + step.w))
    const h = Math.max(minSize.h, widget.h + step.h)
    if (w === widget.w && h === widget.h) return
    onResize({ w: toGridColumnSpan(w), h: toGridRowSpan(h) })
  }

  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={`Resize ${definition.label} widget`}
      aria-valuemin={minSize.w}
      aria-valuemax={GRID_COLS}
      aria-valuenow={widget.w}
      aria-valuetext={`${widget.w} columns by ${widget.h} rows`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={() => {
        gripRef.current = null
      }}
      onKeyDown={handleKeyDown}
      className="group/corner absolute right-0 bottom-0 flex size-6 cursor-se-resize touch-none items-end justify-end rounded-br-lg p-1.5 outline-none select-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <span
        aria-hidden
        className="size-2 rounded-br-[3px] border-r-2 border-b-2 border-muted-foreground transition-colors group-hover/corner:border-foreground"
      />
    </div>
  )
}

/**
 * Width that the user asks for with the pointer at `clientX`.
 * @returns
 * - At the edge of the Inspector: all of it. A widget on the right starts so close to
 *   the edge that the pointer could not ask for 6 columns in another way.
 * - Less than 16px from where the pull began: the width of the widget.
 * - Else: that width and what the user pulled.
 * @example getPulledWidthPx(grip, grip.startX + 72, 424) // => 280 for a widget of 208px
 */
function getPulledWidthPx(
  grip: Grip,
  clientX: number,
  innerWidthPx: number,
): number {
  if (clientX >= grip.edgeX - EDGE_REACH_PX) return innerWidthPx
  const pulledPx = clientX - grip.startX
  const widthPx = shownWidthPx(grip.widget.w, innerWidthPx)
  return Math.abs(pulledPx) < MIN_WIDTH_PULL_PX ? widthPx : widthPx + pulledPx
}
