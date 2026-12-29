import {
  SKILL_COLUMN_END_INSET_PX,
  SKILL_COLUMN_GAP_PX,
  SKILL_COLUMN_MAX_COUNT,
  SKILL_COLUMN_MIN_WIDTH_PX,
} from '@/shared/constants'

/**
 * Decide how many skill columns fit; List and Tree both ask, so they agree.
 * @param scrollerWidth - Inner width of the List or Tree scroller.
 * @returns 1 to {@link SKILL_COLUMN_MAX_COUNT}; 1 also before the first measurement.
 * @example
 * getSkillColumnCount(1429) // => 4
 * getSkillColumnCount(0)    // => 1
 */
export function getSkillColumnCount(scrollerWidth: number): number {
  const cardsWidth = scrollerWidth - SKILL_COLUMN_END_INSET_PX
  // N columns hold N - 1 gaps, so one extra gap on both sides makes it a plain division.
  const fitting = Math.floor(
    (cardsWidth + SKILL_COLUMN_GAP_PX) /
      (SKILL_COLUMN_MIN_WIDTH_PX + SKILL_COLUMN_GAP_PX),
  )
  return Math.min(SKILL_COLUMN_MAX_COUNT, Math.max(1, fitting))
}

/**
 * Turn row heights into row tops, so both views can place and find rows
 * without measuring the page.
 * @param heights - Row heights in px, top to bottom.
 * @returns One more entry than `heights`; the last one is the total height.
 * @example
 * getRowTops([44, 36]) // => [0, 44, 80]
 */
export function getRowTops(heights: readonly number[]): number[] {
  const tops = [0]
  for (const height of heights) tops.push(tops[tops.length - 1] + height)
  return tops
}

/**
 * Find the first row that is still visible at a scroll position.
 * @param tops - Row tops from {@link getRowTops}.
 * @param scrollTop - Distance scrolled from the top.
 * @returns Row index, or -1 when every row ends above the view.
 * @example
 * findFirstVisibleRow([0, 44, 80], 50) // => 1
 * findFirstVisibleRow([0, 44, 80], 90) // => -1
 */
export function findFirstVisibleRow(
  tops: readonly number[],
  scrollTop: number,
): number {
  // Row N ends where row N + 1 starts.
  const nextTop = tops.findIndex((top) => top > scrollTop)
  return nextTop === -1 ? -1 : nextTop - 1
}

/** The part of a Tree row that decides its column. */
interface LeveledRow {
  level: number
  path: string
}

/**
 * Split the visible Tree rows into columns that read top to bottom. A skill
 * keeps all its open files in its own column, so opening it moves no other
 * column.
 * @param rows - Visible rows in tree order; level 0 is a skill.
 * @param columnCount - Columns that fit, from {@link getSkillColumnCount}.
 * @returns `columnCount` lists; their skill counts differ by at most one.
 * @example
 * // skills a (open), b, c in 2 columns
 * splitTreeColumns(rows, 2) // => [[a, a/SKILL.md, b], [c]]
 */
export function splitTreeColumns<Row extends LeveledRow>(
  rows: readonly Row[],
  columnCount: number,
): Row[][] {
  const skillCount = rows.filter((row) => row.level === 0).length
  const shortest = Math.floor(skillCount / columnCount)
  // The first columns take the skills left over by the division.
  const longerColumns = skillCount % columnCount
  const columns: Row[][] = Array.from({ length: columnCount }, () => [])
  let column = 0
  let skillsInColumn = 0
  for (const row of rows) {
    if (row.level === 0) {
      const capacity = shortest + (column < longerColumns ? 1 : 0)
      if (skillsInColumn === capacity) {
        column += 1
        skillsInColumn = 0
      }
      skillsInColumn += 1
    }
    columns[column].push(row)
  }
  return columns
}

/** Where a Tree row is drawn. */
interface TreeRowPosition {
  column: number
  /** Index inside that column. */
  index: number
}

/**
 * Find a Tree row in its column, so the Tree can scroll the right one.
 * @param columns - Result of {@link splitTreeColumns}.
 * @param path - Tree path of the row.
 * @returns Its column and index, or null when the row is not visible in the tree.
 * @example
 * findTreeRow([[a], [b, c]], 'c') // => { column: 1, index: 1 }
 */
export function findTreeRow(
  columns: readonly (readonly LeveledRow[])[],
  path: string,
): TreeRowPosition | null {
  for (const [column, rows] of columns.entries()) {
    const index = rows.findIndex((row) => row.path === path)
    if (index >= 0) return { column, index }
  }
  return null
}
