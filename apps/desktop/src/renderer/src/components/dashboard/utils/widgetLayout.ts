import type {
  GridColumnSpan,
  WidgetInstance,
  WidgetInstanceId,
  WidgetSize,
} from '@/renderer/src/components/dashboard/types'
import {
  toGridColumnSpan,
  toGridColumnStart,
  toGridRowSpan,
  toGridRowStart,
} from '@/renderer/src/components/dashboard/types'

import { cellSpanPx } from './cellSpanPx'
import {
  GRID_CELL_PX,
  GRID_COLS,
  GRID_GAP_PX,
  MIN_WIDTH_PULL_PX,
} from './gridConstants'

// ============================================================================
// Two layouts of one page
// ----------------------------------------------------------------------------
// The saved layout has 6 columns and never depends on the width of the Inspector.
// The shown layout is made from it for one width and never saved: it holds as many
// 64px columns as fit, and a widget that would end past the edge starts at the left,
// below the widgets before it. Only a move or a resize by the user changes the
// saved layout.
// ============================================================================

const COLUMN_STEP_PX = GRID_CELL_PX + GRID_GAP_PX

/** The layout of a page for one width of the Inspector. */
export interface ShownLayout {
  /** Columns that fit. Not a whole number: the edge cuts off the last one. */
  columns: number
  /** Widgets in grid cells. One that fills the Inspector is `columns` wide. */
  widgets: WidgetInstance[]
}

/** Where react-grid-layout has a widget after a drag, in cells of the shown layout. */
type DroppedWidget = Pick<WidgetInstance, 'x' | 'y'> & { i: string }

/**
 * Put every widget as high as it goes below the widgets before it, so that no two
 * overlap and no row stays empty.
 * @example stack([stats, health]) // health beside stats keeps y 0, below it gets its height
 */
function stack(ordered: readonly WidgetInstance[]): WidgetInstance[] {
  return ordered.reduce<WidgetInstance[]>((placed, widget) => {
    const bottoms = placed
      .filter(
        ({ x, w }) => x < widget.x + widget.w && widget.x < x + w, // share a column
      )
      .map(({ y, h }) => y + h)
    return [
      ...placed,
      { ...widget, y: toGridRowStart(Math.max(0, ...bottoms)) },
    ]
  }, [])
}

/** Top to bottom, then left to right. Widgets at one place keep their order. */
function inReadingOrder(widgets: readonly WidgetInstance[]): WidgetInstance[] {
  return [...widgets].sort((a, b) => a.y - b.y || a.x - b.x)
}

/**
 * Close the gaps and overlaps of a saved layout, for example after a widget left.
 * The canvas calls it for every change before it saves.
 * @param widgets - Widgets of one page in the 6 saved columns.
 * @returns The same widgets in reading order, moved up as far as they go.
 * @example closeGaps([{ ...stats, x: 0, y: 5 }]) // => [{ ...stats, x: 0, y: 0 }]
 */
export function closeGaps(
  widgets: readonly WidgetInstance[],
): WidgetInstance[] {
  return stack(
    // First the order, then the columns: a widget that starts further left because it
    // got wider stays behind its neighbours.
    inReadingOrder(widgets).map((widget) => {
      const w = Math.min(widget.w, GRID_COLS)
      const x = Math.max(0, Math.min(widget.x, GRID_COLS - w))
      return { ...widget, x: toGridColumnStart(x), w: toGridColumnSpan(w) }
    }),
  )
}

/**
 * Make the layout for the current width of the Inspector.
 * @param widgets - Widgets of one page in the 6 saved columns.
 * @param innerWidthPx - Width between the paddings of the Dashboard.
 * @returns Columns and widgets for react-grid-layout. At 424px and more every widget
 *   keeps its saved place.
 * @example
 * getShownLayout(defaultOverview, 424) // columns 6, Symlink Health beside Skill Stats
 * getShownLayout(defaultOverview, 284) // columns 4.06, Symlink Health below Skill Stats
 */
export function getShownLayout(
  widgets: readonly WidgetInstance[],
  innerWidthPx: number,
): ShownLayout {
  const columns = Math.max(1, (innerWidthPx + GRID_GAP_PX) / COLUMN_STEP_PX)
  const fitted = inReadingOrder(widgets).map((widget) => {
    const w = widget.w >= GRID_COLS ? columns : Math.min(widget.w, columns)
    const x = widget.x + w > columns ? 0 : widget.x
    return { ...widget, x: toGridColumnStart(x), w: toGridColumnSpan(w) }
  })
  return { columns, widgets: stack(fitted) }
}

/**
 * Turn a drop on the shown layout into the saved one. Of the layouts that look as
 * dropped in this Inspector it takes the one that changes the least, so a page that is
 * stacked only because the Inspector is narrow is side by side again in a wide one.
 * @param widgets - Widgets of one page in the 6 saved columns, before the move.
 * @param dropped - All widgets as react-grid-layout shows them after the drop.
 * @param movedId - The widget the user moved.
 * @param innerWidthPx - Width between the paddings of the Dashboard.
 * @returns The first of these that looks as dropped:
 * - The widgets as they were, when nothing on the screen changed.
 * - New rows, and a new column for the moved widget only.
 * - The saved columns with the widgets in the dropped order in them. Skill Stats goes
 *   below Symlink Health: in a wide Inspector they change sides.
 * - The columns of all widgets as shown.
 * @example moveWidget(widgets, dropped, coverage.id, 284)
 */
export function moveWidget(
  widgets: readonly WidgetInstance[],
  dropped: readonly DroppedWidget[],
  movedId: string,
  innerWidthPx: number,
): readonly WidgetInstance[] {
  const spotById = new Map(dropped.map((spot) => [spot.i, spot]))
  const looksAsDropped = (layout: readonly WidgetInstance[]): boolean =>
    getShownLayout(layout, innerWidthPx).widgets.every(({ id, x, y }) => {
      const spot = spotById.get(id)
      return spot?.x === x && spot.y === y
    })
  const place = (takesColumn: (id: string) => boolean): WidgetInstance[] =>
    widgets.map((widget) => {
      const spot = spotById.get(widget.id) ?? widget
      return {
        ...widget,
        x: takesColumn(widget.id) ? spot.x : widget.x,
        y: spot.y,
      }
    })
  const asShown = place(() => true)
  return (
    [
      widgets,
      closeGaps(place((id) => id === movedId)),
      refillColumns(widgets, inReadingOrder(asShown)),
    ].find(looksAsDropped) ?? closeGaps(asShown)
  )
}

/**
 * Put widgets in a new order into the columns that the old order had: what was side by
 * side and what was below each other stays so, with other widgets in it.
 * @param before - The same widgets before the move, in the 6 saved columns.
 * @param ordered - The widgets in their new order.
 * @example refillColumns([stats, health, coverage], [health, stats, coverage])
 * // Symlink Health on the left, Skill Stats on the right, Agent Coverage below
 */
function refillColumns(
  before: readonly WidgetInstance[],
  ordered: readonly WidgetInstance[],
): WidgetInstance[] {
  const places = inReadingOrder(before)
  const refilled = ordered.reduce<WidgetInstance[]>((done, widget, index) => {
    const x = places[index]?.x ?? 0
    const placeBefore = places[index - 1]
    const left = done.at(-1)
    const isBeside =
      placeBefore !== undefined && x >= placeBefore.x + placeBefore.w
    // The widget on the left can be wider than the one before the move.
    const start = isBeside && left ? Math.max(x, left.x + left.w) : x
    return [
      ...done,
      { ...widget, x: toGridColumnStart(start), y: toGridRowStart(index) },
    ]
  }, [])
  return closeGaps(refilled) // makes real rows of the order
}

/**
 * Give one widget a new size. Called for each step while the user pulls its corner,
 * and for each arrow key on it.
 * @param widgets - Widgets of one page in the 6 saved columns.
 * @param id - The widget that changes.
 * @param size - Its new size in saved cells.
 * @returns The new saved layout. A widget that would end past the last column starts
 *   further left.
 * @example resizeWidget(widgets, health.id, { w: 5, h: 3 }) // x 3 becomes 1
 */
export function resizeWidget(
  widgets: readonly WidgetInstance[],
  id: WidgetInstanceId,
  size: WidgetSize,
): WidgetInstance[] {
  return closeGaps(
    widgets.map((widget) =>
      // `closeGaps` moves it left when it is too wide for its column.
      widget.id === id ? { ...widget, w: size.w, h: size.h } : widget,
    ),
  )
}

/**
 * Width of a widget on the screen.
 * @param span - Saved width in columns.
 * @param innerWidthPx - Width between the paddings of the Dashboard.
 * @returns Pixels: all of the Inspector for 6 columns, and never more than that.
 * @example
 * shownWidthPx(3, 424) // => 208
 * shownWidthPx(6, 876) // => 876
 */
export function shownWidthPx(
  span: GridColumnSpan,
  innerWidthPx: number,
): number {
  return span >= GRID_COLS
    ? innerWidthPx
    : Math.min(cellSpanPx(span), innerWidthPx)
}

/**
 * Find the size that is nearest to where the user holds the corner of a widget.
 * @param corner - Width and height in pixels up to the pointer.
 * @param saved - The size before the resize.
 * @param minSize - Smallest size of this widget.
 * @param innerWidthPx - Width between the paddings of the Dashboard.
 * @returns Saved cells. The width stays when the pointer went less than 16px sideways,
 *   and when the new one would look the same, so pulling down changes only the height.
 * @example
 * getNearestSize({ widthPx: 215, heightPx: 130 }, { w: 6, h: 3 }, { w: 2, h: 2 }, 284)
 * // => { w: 3, h: 2 }
 * getNearestSize({ widthPx: 274, heightPx: 210 }, { w: 6, h: 2 }, { w: 2, h: 2 }, 284)
 * // => { w: 6, h: 3 }
 */
export function getNearestSize(
  corner: { widthPx: number; heightPx: number },
  saved: WidgetSize,
  minSize: WidgetSize,
  innerWidthPx: number,
): WidgetSize {
  const distance = (span: GridColumnSpan): number =>
    Math.abs(shownWidthPx(span, innerWidthPx) - corner.widthPx)
  const spans = Array.from({ length: GRID_COLS + 1 - minSize.w }, (_, index) =>
    toGridColumnSpan(GRID_COLS - index),
  )
  // From wide to narrow: of two that look the same, 6 columns wins.
  const nearest = spans.reduce((best, span) =>
    distance(span) < distance(best) ? span : best,
  )
  const savedWidthPx = shownWidthPx(saved.w, innerWidthPx)
  const keepsWidth =
    Math.abs(corner.widthPx - savedWidthPx) < MIN_WIDTH_PULL_PX ||
    shownWidthPx(nearest, innerWidthPx) === savedWidthPx
  const rows = Math.round((corner.heightPx + GRID_GAP_PX) / COLUMN_STEP_PX)
  return {
    w: keepsWidth ? saved.w : nearest,
    h: toGridRowSpan(Math.max(minSize.h, rows)),
  }
}
