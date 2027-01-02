import type { WidgetSize } from '@/renderer/src/components/dashboard/types'

import { cellSpanPx } from './cellSpanPx'

/**
 * Pixel dimensions for rendering a widget at its default grid footprint inside
 * a static preview (the WidgetPicker live preview), so wide widgets look wide
 * and compact ones look compact instead of all filling one generic box.
 *
 * It is the size on the Dashboard too, except for 6 columns: there they are as wide
 * as the Inspector, here 424px.
 *
 * @param size - A widget's `defaultSize` in 6-col grid cells (`{ w, h }`).
 * @returns Pixel box `{ widthPx, heightPx }`, inter-cell margins included.
 * @example
 * widgetPreviewSize({ w: 3, h: 2 }) // => { widthPx: 208, heightPx: 136 }
 * widgetPreviewSize({ w: 6, h: 3 }) // => { widthPx: 424, heightPx: 208 }
 */
export function widgetPreviewSize(size: WidgetSize): {
  widthPx: number
  heightPx: number
} {
  return { widthPx: cellSpanPx(size.w), heightPx: cellSpanPx(size.h) }
}
