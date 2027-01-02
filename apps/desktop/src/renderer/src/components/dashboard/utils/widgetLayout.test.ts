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

  test('changes nothing when the widget is dropped where it was', () => {
    // Act: a narrow Inspector shows Symlink Health in the first column
    const saved = moveWidget(
      overview,
      drop({ stats: [0, 0], health: [0, 3], coverage: [0, 6] }),
      'health',
      284,
    )

    // Assert
    expect(places(saved)).toEqual(places(overview))
  })

  test.each(['stats', 'health'])(
    'swaps two widgets side by side when they change places in a narrow Inspector: the user drags %s',
    (movedId) => {
      // Act: Skill Stats goes below Symlink Health, or Symlink Health above it
      const saved = moveWidget(
        overview,
        drop({ health: [0, 0], stats: [0, 3], coverage: [0, 6] }),
        movedId,
        284,
      )

      // Assert
      expect(places(saved)).toEqual({
        health: [0, 0, 3, 3],
        stats: [3, 0, 3, 3],
        coverage: [0, 3, 6, 3],
      })
    },
  )

  test('a swap above two widgets side by side keeps those two side by side', () => {
    // Act: with Skill Stats in column 3, Bookmarks would rise above Agent Coverage
    const saved = moveWidget(
      [
        widget('stats', [0, 0, 2, 2]),
        widget('health', [2, 0, 3, 3]),
        widget('coverage', [0, 3, 3, 3]),
        widget('bookmarks', [3, 3, 3, 2]),
      ],
      drop({
        health: [0, 0],
        stats: [0, 3],
        coverage: [0, 5],
        bookmarks: [0, 8],
      }),
      'stats',
      240,
    )

    // Assert
    expect(places(saved)).toEqual({
      health: [0, 0, 3, 3],
      stats: [2, 3, 2, 2],
      coverage: [0, 5, 3, 3],
      bookmarks: [3, 5, 3, 2],
    })
  })

  test('a swap leaves the widgets below it where they were', () => {
    // Act: the two upper ones change places, the two lower ones would fit side by side
    const saved = moveWidget(
      [
        widget('stats', [0, 0, 3, 3]),
        widget('health', [3, 0, 3, 3]),
        widget('bookmarks', [0, 3, 2, 3]),
        widget('coverage', [0, 6, 4, 3]),
      ],
      drop({
        health: [0, 0],
        stats: [0, 3],
        bookmarks: [0, 6],
        coverage: [0, 9],
      }),
      'stats',
      240,
    )

    // Assert
    expect(places(saved)).toEqual({
      health: [0, 0, 3, 3],
      stats: [3, 0, 3, 3],
      bookmarks: [0, 3, 2, 3],
      coverage: [0, 6, 4, 3],
    })
  })

  test.each([
    { name: 'the wide one goes first', from: [0, 2, 2, 4], to: [4, 0] },
    { name: 'the narrow one goes first', from: [0, 4, 4, 2], to: [2, 0] },
  ])(
    'a swap of two different widths keeps them side by side: $name',
    ({
      from: [statsX, healthX, statsW, healthW],
      to: [newStatsX, newHealthX],
    }) => {
      // Act
      const saved = moveWidget(
        [
          widget('stats', [statsX, 0, statsW, 3]),
          widget('health', [healthX, 0, healthW, 3]),
        ],
        drop({ health: [0, 0], stats: [0, 3] }),
        'stats',
        240,
      )

      // Assert
      expect(places(saved)).toEqual({
        health: [newHealthX, 0, healthW, 3],
        stats: [newStatsX, 0, statsW, 3],
      })
    },
  )

  test('keeps widgets side by side when the saved columns would change the dropped order', () => {
    // Act: Symlink Health would rise beside Bookmarks and above Skill Stats
    const saved = moveWidget(
      [...overview, widget('bookmarks', [0, 6, 3, 3])],
      drop({
        bookmarks: [0, 0],
        stats: [0, 3],
        health: [0, 6],
        coverage: [0, 9],
      }),
      'bookmarks',
      284,
    )

    // Assert
    expect(places(saved)).toEqual({
      bookmarks: [0, 0, 3, 3],
      stats: [3, 0, 3, 3],
      health: [0, 3, 3, 3],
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

  test.each([5, 6])(
    'a widget that gets %i columns goes below its neighbours and not above them',
    (columns) => {
      // Act
      const saved = resizeWidget(
        [
          widget('stats', [0, 0, 2, 2]),
          widget('bookmarks', [2, 0, 2, 3]),
          widget('health', [4, 0, 2, 3]),
        ],
        'health' as WidgetInstanceId,
        size(columns, 3),
      )

      // Assert
      expect(places(saved)).toEqual({
        stats: [0, 0, 2, 2],
        bookmarks: [2, 0, 2, 3],
        health: [6 - columns, 3, columns, 3],
      })
    },
  )
})

describe('getNearestSize', () => {
  test.each([
    { columns: 6, widthPx: 274 },
    { columns: 4, widthPx: 290 },
  ])(
    'a pull down that drifts 10px sideways keeps $columns columns',
    ({ columns, widthPx }) => {
      // Act: 4 columns are 280px and 6 are 284px here
      const nearest = getNearestSize(
        { widthPx, heightPx: 210 },
        size(columns, 2),
        smallest,
        284,
      )

      // Assert
      expect(nearest).toEqual({ w: columns, h: 3 })
    },
  )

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
