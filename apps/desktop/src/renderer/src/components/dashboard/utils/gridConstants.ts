/**
 * Grid layout constants of the Dashboard.
 *
 * A saved layout has 6 columns. A column is always 64px wide, so a widget keeps its
 * width when the Inspector gets wider or narrower: 3 columns are 208px. Six columns
 * mean "as wide as the Inspector". `utils/widgetLayout.ts` turns the saved layout
 * into the one that fits.
 *
 * Row height is 64px. `WidgetShell` burns a fixed 36px header on every widget
 * (see WidgetShell.tsx — `h-9` Tailwind class; keep both sites in sync if the
 * header height ever changes). A 48px row left h=2 widgets with only ~68px of
 * body — not enough for stat tiles (icon+number+label ≈ 72px). Bumping to 64
 * gives h=2 ≈ 100px body, fitting the stat tiles with breathing room, and keeps
 * h=3/h=4 generous for lists and cards. The Symlink Health widget is the
 * exception that needs h=3, not h=2: its "Scan issues" action row sits below
 * the label/bar/legend stack, so `minSize.h` is 3 (see widgets/sizes.ts) and a
 * v3 → v4 migration clamps persisted layouts up.
 */
export const GRID_COLS = 6
/** Width of a column and height of a row. */
export const GRID_CELL_PX = 64
export const GRID_GAP_PX = 8
export const GRID_PADDING_PX = 12

/**
 * How far the pointer has to pull the corner of a widget sideways before the width
 * changes. In some Inspectors 4 and 6 columns differ by 4px only, and a hand that pulls
 * down drifts more.
 */
export const MIN_WIDTH_PULL_PX = 16

/**
 * How close to the edge of the Inspector a pulled corner means "as wide as it". In a
 * maximized window the pointer stops at the last pixel before the edge.
 */
export const EDGE_REACH_PX = 2

/**
 * Maximum widgets per page before auto-overflow kicks in.
 * 4 keeps pages scannable at a glance on a narrow side panel — adding a 5th
 * widget creates a new page automatically (macOS home-screen style).
 */
export const MAX_WIDGETS_PER_PAGE = 4

/**
 * Maximum number of rows tried when searching for an empty spot.
 * Beyond this, the page is treated as full and overflow triggers a new page.
 */
export const MAX_GRID_ROWS_SEARCH = 40

/** Class name used as the draggable handle on each WidgetShell header. */
export const WIDGET_DRAG_HANDLE_CLASS = 'widget-drag-handle'
