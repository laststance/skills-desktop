import { describe, expect, test } from 'vitest'

import type {
  WidgetInstance,
  WidgetInstanceId,
} from '@/renderer/src/components/dashboard/types'
import {
  toGridColumnSpan,
  toGridColumnStart,
  toGridRowSpan,
  toGridRowStart,
} from '@/renderer/src/components/dashboard/types'

import {
  closeGaps,
  getNearestSize,
  getShownLayout,
  moveWidget,
  resizeWidget,
} from './widgetLayout'

/** One widget in saved cells. Its name stands for its id. */
function widget(
  name: string,
  [x, y, w, h]: [number, number, number, number],
): WidgetInstance {
  return {
    id: name as WidgetInstanceId,
    type: 'stats',
    x: toGridColumnStart(x),
    y: toGridRowStart(y),
    w: toGridColumnSpan(w),
    h: toGridRowSpan(h),
  }
}

const size = (w: number, h: number) => ({
  w: toGridColumnSpan(w),
  h: toGridRowSpan(h),
})

/** `{ name: [x, y, w, h] }`, so a test reads like the page. */
const places = (widgets: readonly WidgetInstance[]) =>
  Object.fromEntries(
    widgets.map(({ id, x, y, w, h }) => [id, [x, y, Number(w.toFixed(2)), h]]),
  )

/** What react-grid-layout reports after a drop. */
const drop = (spots: Record<string, [number, number]>) =>
  Object.entries(spots).map(([i, [x, y]]) => ({
    i,
    x: toGridColumnStart(x),
    y: toGridRowStart(y),
  }))

const overview = [
  widget('stats', [0, 0, 3, 3]),
  widget('health', [3, 0, 3, 3]),
  widget('coverage', [0, 3, 6, 3]),
]

describe('getShownLayout', () => {
  test('keeps the saved places when the six columns fit', () => {
    // Act
    const shown = getShownLayout(overview, 424)

    // Assert
    expect(shown.columns).toBe(6)
    expect(places(shown.widgets)).toEqual(places(overview))
  })

  test('makes only a widget of 6 columns wider in a wide Inspector', () => {
    // Act
    const shown = getShownLayout(overview, 876)

    // Assert: 12.28 columns are 876px
    expect(places(shown.widgets)).toEqual({
      stats: [0, 0, 3, 3],
      health: [3, 0, 3, 3],
      coverage: [0, 3, 12.28, 3],
    })
  })

  test('puts a widget that would end past the edge below the ones before it', () => {
    // Act: 1px less than both need
    const shown = getShownLayout(overview, 423)

    // Assert
    expect(places(shown.widgets)).toEqual({
      stats: [0, 0, 3, 3],
      health: [0, 3, 3, 3],
      coverage: [0, 6, 5.99, 3],
    })
  })

  test('keeps two small widgets side by side while the third goes below', () => {
    // Arrange
    const row = [
      widget('a', [0, 0, 2, 2]),
      widget('b', [2, 0, 2, 4]),
      widget('c', [4, 0, 2, 2]),
    ]

    // Act: 284px hold two widgets of 136px
    const shown = getShownLayout(row, 284)

    // Assert
    expect(places(shown.widgets)).toEqual({
      a: [0, 0, 2, 2],
      b: [2, 0, 2, 4],
      c: [0, 2, 2, 2],
    })
  })

  test('never makes a widget wider than the Inspector', () => {
    // Act: 156px are 2.28 columns
    const shown = getShownLayout(overview, 156)

    // Assert
    expect(places(shown.widgets)).toEqual({
      stats: [0, 0, 2.28, 3],
      health: [0, 3, 2.28, 3],
      coverage: [0, 6, 2.28, 3],
    })
  })
})

describe('closeGaps', () => {
  test('moves widgets up into the rows that a removed widget left', () => {
    // Act
    const closed = closeGaps([
      widget('health', [3, 2, 3, 3]),
      widget('coverage', [0, 5, 6, 3]),
    ])

    // Assert
    expect(places(closed)).toEqual({
      health: [3, 0, 3, 3],
      coverage: [0, 3, 6, 3],
    })
  })

  test('repairs a layout whose widgets overlap or leave the six columns', () => {
    // Act
    const closed = closeGaps([
      widget('tooWide', [0, 0, 9, 2]),
      widget('tooFarRight', [5, 0, 3, 2]),
    ])

    // Assert
    expect(places(closed)).toEqual({
      tooWide: [0, 0, 6, 2],
      tooFarRight: [3, 2, 3, 2],
    })
  })
})

describe('moveWidget', () => {
  test('keeps the columns of the widgets that the user did not move', () => {
    // Act: Agent Coverage goes to the top of a narrow Inspector
    const saved = moveWidget(
      overview,
      drop({ coverage: [0, 0], stats: [0, 3], health: [0, 6] }),
      'coverage',
      284,
    )

    // Assert
    expect(places(saved)).toEqual({
      coverage: [0, 0, 6, 3],
      stats: [0, 3, 3, 3],
      health: [3, 3, 3, 3],
    })
  })

  test('keeps the dropped order when the saved columns would undo it', () => {
    // Act: Skill Stats goes below Symlink Health in a narrow Inspector
    const saved = moveWidget(
      overview,
      drop({ health: [0, 0], stats: [0, 3], coverage: [0, 6] }),
      'stats',
      284,
    )

    // Assert
    expect(places(saved)).toEqual({
      health: [0, 0, 3, 3],
      stats: [0, 3, 3, 3],
      coverage: [0, 6, 6, 3],
    })
  })
})

describe('resizeWidget', () => {
  test('starts a widget further left when it would end past the last column', () => {
    // Act
    const saved = resizeWidget(
      overview,
      'health' as WidgetInstanceId,
      size(5, 3),
    )

    // Assert: it no longer fits beside Skill Stats
    expect(places(saved)).toEqual({
      stats: [0, 0, 3, 3],
      health: [1, 3, 5, 3],
      coverage: [0, 6, 6, 3],
    })
  })
})

describe('getNearestSize', () => {
  const smallest = size(2, 2)

  test.each([
    { widthPx: 100, innerWidthPx: 876, columns: 2 },
    { widthPx: 215, innerWidthPx: 876, columns: 3 },
    { widthPx: 613, innerWidthPx: 876, columns: 5 },
    { widthPx: 615, innerWidthPx: 876, columns: 6 },
    { widthPx: 278, innerWidthPx: 284, columns: 4 },
    { widthPx: 283, innerWidthPx: 284, columns: 6 },
    { widthPx: 999, innerWidthPx: 284, columns: 6 },
  ])(
    'a corner at $widthPx px of $innerWidthPx px means $columns columns',
    ({ widthPx, innerWidthPx, columns }) => {
      // Act
      const nearest = getNearestSize(
        { widthPx, heightPx: 136 },
        size(columns === 3 ? 2 : 3, 2),
        smallest,
        innerWidthPx,
      )

      // Assert
      expect(nearest).toEqual({ w: columns, h: 2 })
    },
  )

  test('keeps the saved width when only the height changes', () => {
    // Act: 5 and 6 columns both fill a 284px Inspector
    const nearest = getNearestSize(
      { widthPx: 284, heightPx: 210 },
      size(5, 2),
      smallest,
      284,
    )

    // Assert
    expect(nearest).toEqual({ w: 5, h: 3 })
  })

  test('stops at the smallest size of the widget', () => {
    // Act
    const nearest = getNearestSize(
      { widthPx: 0, heightPx: 0 },
      size(6, 3),
      size(4, 3),
      876,
    )

    // Assert
    expect(nearest).toEqual({ w: 4, h: 3 })
  })
})
