import { describe, expect, test } from 'vitest'

import { buildDefaultDashboardPages } from './widgetPresets'

describe('buildDefaultDashboardPages', () => {
  test('lays out the default dashboard as Overview, Personal in that tab order', () => {
    // Arrange / Act
    const pages = buildDefaultDashboardPages()

    // Assert
    expect(pages.map((page) => page.name)).toEqual(['Overview', 'Personal'])
  })

  test('fills Overview from the top row with stats beside health and coverage below them', () => {
    // Arrange / Act
    const [overviewPage] = buildDefaultDashboardPages()

    // Assert
    expect(
      overviewPage.widgets.map(({ type, x, y, w, h }) => ({
        type,
        x,
        y,
        w,
        h,
      })),
    ).toEqual([
      { type: 'stats', x: 0, y: 0, w: 3, h: 2 },
      { type: 'health', x: 3, y: 0, w: 3, h: 3 },
      { type: 'coverage', x: 0, y: 3, w: 6, h: 3 },
    ])
  })

  test('keeps every default widget addressable by never reusing a widget id', () => {
    // Arrange / Act
    const pages = buildDefaultDashboardPages()
    const widgetIds = pages.flatMap((page) =>
      page.widgets.map((widget) => widget.id),
    )

    // Assert — Set size equals array length only when every id is unique.
    expect(new Set(widgetIds).size).toBe(widgetIds.length)
  })

  test('keeps every default page addressable by never reusing a page id', () => {
    // Arrange / Act
    const pages = buildDefaultDashboardPages()
    const pageIds = pages.map((page) => page.id)

    // Assert
    expect(new Set(pageIds).size).toBe(pageIds.length)
  })

  test('sizes a size-less preset widget from its registry default so the stats card mounts at 3x2', () => {
    // Arrange
    const [overviewPage] = buildDefaultDashboardPages()

    // Act — the stats preset omits w/h, so the builder must fall back to the registry defaultSize.
    const statsWidget = overviewPage.widgets.find(
      (widget) => widget.type === 'stats',
    )

    // Assert
    expect(statsWidget?.w).toBe(3)
    expect(statsWidget?.h).toBe(2)
  })

  test('places every default widget on-grid with a positive footprint', () => {
    // Arrange / Act
    const pages = buildDefaultDashboardPages()

    // Assert
    for (const page of pages) {
      for (const widget of page.widgets) {
        expect(widget.x).toBeGreaterThanOrEqual(0)
        expect(widget.y).toBeGreaterThanOrEqual(0)
        expect(widget.w).toBeGreaterThan(0)
        expect(widget.h).toBeGreaterThan(0)
      }
    }
  })
})
