import type {
  DashboardPage,
  DashboardPageName,
  GridColumnSpan,
  GridColumnStart,
  GridRowSpan,
  GridRowStart,
  WidgetInstance,
  WidgetType,
} from '@/renderer/src/components/dashboard/types'
import {
  toDashboardPageName,
  toGridColumnSpan,
  toGridColumnStart,
  toGridRowSpan,
  toGridRowStart,
} from '@/renderer/src/components/dashboard/types'
import { WIDGET_SIZES } from '@/renderer/src/components/dashboard/widgets/sizes'

import { newDashboardPageId, newWidgetInstanceId } from './ids'

// ============================================================================
// Default dashboard preset
// ----------------------------------------------------------------------------
// Shown on first launch. Two pages: Overview (at-a-glance state) → Personal
// (your saved work). Overview holds three widgets, one below
// MAX_WIDGETS_PER_PAGE, so one more can be added in place. Adding a widget to a
// full page is non-destructive: `addWidget` drops it onto a freshly-created
// page and navigates there.
// ============================================================================

/** Specification for a page-to-be-built — layout is laid out by hand per preset. */
interface PageSpec {
  name: DashboardPageName
  widgets: readonly {
    type: WidgetType
    x: GridColumnStart
    y: GridRowStart
    /** Optional size overrides. If omitted, the registry default is used. */
    w?: GridColumnSpan
    h?: GridRowSpan
  }[]
}

const PAGE_SPECS: readonly PageSpec[] = [
  {
    name: toDashboardPageName('Overview'),
    widgets: [
      // As tall as health beside it, or the page starts with a hole below stats.
      {
        type: 'stats',
        x: toGridColumnStart(0),
        y: toGridRowStart(0),
        h: toGridRowSpan(3),
      },
      // health inherits its h=3 default (sizes.ts), occupying rows 0-2 at
      // x3-5, so coverage starts at row 3 to clear it. (At y=2 the vertical
      // compactor would push coverage to 3 on mount anyway; hand-author the
      // honest value rather than rely on runtime collision-resolution.)
      { type: 'health', x: toGridColumnStart(3), y: toGridRowStart(0) },
      {
        type: 'coverage',
        x: toGridColumnStart(0),
        y: toGridRowStart(3),
        w: toGridColumnSpan(6),
        h: toGridRowSpan(3),
      },
    ],
  },
  {
    name: toDashboardPageName('Personal'),
    widgets: [
      {
        type: 'bookmarks',
        x: toGridColumnStart(0),
        y: toGridRowStart(0),
        w: toGridColumnSpan(6),
        h: toGridRowSpan(4),
      },
    ],
  },
]

/**
 * Build the default 2-page dashboard. Called once on first launch (or when
 * the persisted state is empty). Subsequent launches load whatever the user
 * arranged.
 *
 * @returns Two dashboard pages with preset widget layouts.
 * @example
 * const state = buildDefaultDashboardPages()
 * state.length                       // => 2
 * state[0].name                      // => "Overview"
 * state[0].widgets.map(w => w.type)  // => ["stats", "health", "coverage"]
 */
export function buildDefaultDashboardPages(): DashboardPage[] {
  return PAGE_SPECS.map((spec) => ({
    id: newDashboardPageId(),
    name: spec.name,
    widgets: spec.widgets.map((widgetSpec) => {
      const sizes = WIDGET_SIZES[widgetSpec.type]
      const instance: WidgetInstance = {
        id: newWidgetInstanceId(),
        type: widgetSpec.type,
        x: widgetSpec.x,
        y: widgetSpec.y,
        w: widgetSpec.w ?? sizes.defaultSize.w,
        h: widgetSpec.h ?? sizes.defaultSize.h,
      }
      return instance
    }),
  }))
}
