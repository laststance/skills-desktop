import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { describe, expect, test } from 'vitest'

const COMPONENTS_DIR = resolve(__dirname, '../components')

/** Shared controls that fill with `accent` and set `accent-foreground` for a state. */
const ACCENT_CONTROLS = [
  { tag: 'Button', state: 'hover', isAccent: /variant="(?:ghost|outline)"/ },
  { tag: 'DropdownMenuItem', state: 'focus', isAccent: /^/ },
  { tag: 'DropdownMenuCheckboxItem', state: 'focus', isAccent: /^/ },
  { tag: 'DropdownMenuRadioItem', state: 'focus', isAccent: /^/ },
]

/** Every component source without its comments, by path relative to `components/`. */
const sources = readdirSync(COMPONENTS_DIR, { recursive: true })
  .map(String)
  .filter((path) => path.endsWith('.tsx') && !path.endsWith('.test.tsx'))
  .map((path) => ({
    path,
    code: readFileSync(join(COMPONENTS_DIR, path), 'utf-8').replace(
      /\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm,
      '',
    ),
  }))

/**
 * Cut the opening tags of one component out of a source.
 * @example readOpeningTags('<Button onClick={() => go()}>Go</Button>', 'Button') // => ['<Button onClick={() => go()}>']
 */
function readOpeningTags(code: string, tag: string): string[] {
  return [...code.matchAll(new RegExp(`<${tag}\\b`, 'g'))].map(({ index }) => {
    let depth = 0
    let end = index
    // An arrow function has a `>` too, but only inside braces.
    while (code[end] !== '>' || depth > 0) {
      if (code[end] === '{') depth += 1
      if (code[end] === '}') depth -= 1
      end += 1
      // A brace inside a quoted attribute is counted too; fail instead of hanging.
      if (end >= code.length) throw new Error(`No end of <${tag}> found`)
    }
    return code.slice(index, end + 1)
  })
}

/**
 * `accent` is a mid gray in the neutral themes. Only `accent-foreground` can be
 * read on it: other text falls to 2.5:1 and muted text to 1.2:1.
 */
describe('text on an accent fill', () => {
  test('every accent fill names its own text color', () => {
    // Arrange / Act — a class string holds no quotes, so they are its ends
    const unreadable = sources.flatMap(({ path, code }) =>
      [...code.matchAll(/[^"'`]*\bbg-accent\b[^"'`]*/g)]
        .map(([classString]) => classString.trim().split(/\s+/))
        .filter((classes) =>
          classes.some((name) => {
            const [, state] = /^(.*:)?bg-accent(?:\/\d+)?$/.exec(name) ?? []
            return (
              /(?:^|:)bg-accent(?:\/\d+)?$/.test(name) &&
              !classes.includes(`${state ?? ''}text-accent-foreground`)
            )
          }),
        )
        .map((classes) => `${path}: ${classes.join(' ').slice(0, 80)}`),
    )

    // Assert
    expect(unreadable).toEqual([])
  })

  test.each(ACCENT_CONTROLS)(
    'no $tag changes its $state text without changing the fill behind it',
    ({ tag, state, isAccent }) => {
      // Arrange
      const text = new RegExp(`\\b${state}:text-(?!accent-foreground)`)
      const fill = new RegExp(`\\b${state}:bg-(?!accent)`)

      // Act
      const unreadable = sources.flatMap(({ path, code }) =>
        readOpeningTags(code, tag)
          .filter(
            (tagCode) =>
              isAccent.test(tagCode) &&
              text.test(tagCode) &&
              !fill.test(tagCode),
          )
          .map((tagCode) => `${path}: ${text.exec(tagCode)?.[0]}…`),
      )

      // Assert
      expect(unreadable).toEqual([])
    },
  )
})
