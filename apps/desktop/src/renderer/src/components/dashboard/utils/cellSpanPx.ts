import { GRID_CELL_PX, GRID_GAP_PX } from './gridConstants'

/**
 * Size of `cells` grid cells side by side, with the gaps between them. Columns and
 * rows are equally large, so it holds for widths and heights.
 * The canvas uses it for widgets, the WidgetPicker for its preview.
 * @param cells - Number of columns or rows.
 * @returns Pixels from the first to the last edge.
 * @example
 * cellSpanPx(1) // => 64
 * cellSpanPx(3) // => 208
 */
export function cellSpanPx(cells: number): number {
  return cells * GRID_CELL_PX + (cells - 1) * GRID_GAP_PX
}
