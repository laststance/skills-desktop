import { describe, expect, test } from 'vitest'

import {
  findFirstVisibleRow,
  findTreeRow,
  getRowTops,
  getSkillColumnCount,
  splitTreeColumns,
} from './skillColumns'

/** One visible Tree row; `skill` rows are level 0, their files sit below them. */
function treeRows(...paths: string[]) {
  return paths.map((path) => ({ path, level: path.split('/').length - 1 }))
}

describe('getSkillColumnCount', () => {
  test.each([
    // Scroller width of a pane is the pane minus 27px: 16 left, 5 right, 6 gutter.
    { scrollerWidth: 0, columns: 1 },
    { scrollerWidth: 237, columns: 1 },
    { scrollerWidth: 688, columns: 1 },
    { scrollerWidth: 689, columns: 2 },
    { scrollerWidth: 1036, columns: 2 },
    { scrollerWidth: 1037, columns: 3 },
    { scrollerWidth: 1384, columns: 3 },
    { scrollerWidth: 1385, columns: 4 },
    { scrollerWidth: 5000, columns: 4 },
  ])(
    'fits $columns columns into a $scrollerWidth px scroller, so no card gets under 336px',
    ({ scrollerWidth, columns }) => {
      expect(getSkillColumnCount(scrollerWidth)).toBe(columns)
    },
  )
})

describe('findFirstVisibleRow', () => {
  test('skips a row that ends exactly where the view starts', () => {
    // Arrange
    const tops = getRowTops([44, 36, 44])

    // Act + Assert
    expect(tops).toEqual([0, 44, 80, 124])
    expect(findFirstVisibleRow(tops, 0)).toBe(0)
    expect(findFirstVisibleRow(tops, 43)).toBe(0)
    expect(findFirstVisibleRow(tops, 44)).toBe(1)
    expect(findFirstVisibleRow(tops, 124)).toBe(-1)
  })
})

describe('splitTreeColumns', () => {
  test('keeps the open files of a skill in the column of that skill', () => {
    // Arrange
    const rows = treeRows('a', 'a/SKILL.md', 'a/docs', 'a/docs/x.md', 'b', 'c')

    // Act
    const columns = splitTreeColumns(rows, 2)

    // Assert
    expect(columns.map((column) => column.map((row) => row.path))).toEqual([
      ['a', 'a/SKILL.md', 'a/docs', 'a/docs/x.md', 'b'],
      ['c'],
    ])
  })

  test('gives every column a skill before one gets two', () => {
    // Arrange
    const rows = treeRows('a', 'b', 'c', 'd', 'e')

    // Act
    const columns = splitTreeColumns(rows, 4)

    // Assert
    expect(columns.map((column) => column.map((row) => row.path))).toEqual([
      ['a', 'b'],
      ['c'],
      ['d'],
      ['e'],
    ])
  })

  test('leaves the last columns empty when there are fewer skills than columns', () => {
    expect(splitTreeColumns(treeRows('a', 'b'), 4)).toEqual([
      [{ path: 'a', level: 0 }],
      [{ path: 'b', level: 0 }],
      [],
      [],
    ])
  })
})

describe('findTreeRow', () => {
  test('names the column and the place inside it', () => {
    // Arrange
    const columns = splitTreeColumns(treeRows('a', 'b', 'c', 'c/SKILL.md'), 2)

    // Act + Assert
    expect(findTreeRow(columns, 'c/SKILL.md')).toEqual({ column: 1, index: 1 })
    expect(findTreeRow(columns, 'gone')).toBeNull()
  })
})
