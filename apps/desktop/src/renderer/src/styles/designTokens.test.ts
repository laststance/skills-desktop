import { readdir, readFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'

import { expect, test } from 'vitest'

const RENDERER = resolve('src/renderer')

/** A Tailwind palette color behind any utility that takes a color. */
const PALETTE_CLASS =
  /\b(?:text|bg|border(?:-[trblxyse])?|ring(?:-offset)?|outline|fill|stroke|from|via|to|divide|shadow|placeholder|caret|accent|decoration)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)\b/g

/** A text size that ignores the scale. The preview scales its sizes in `em`. */
const FIXED_TEXT_SIZE = /\btext-\[(?:length:)?[\d.]+(?:px|rem)\]/g

/**
 * Colors with one use each: a token would only rename them. A second use of the
 * same meaning needs a token (DESIGN.md "Color System").
 */
const ALLOWED = [
  // Badge text on the dense amber tint, where `needs-review` is too dark, and the note that explains it.
  'src/components/skills/SkillItem.tsx text-amber-300',
  'src/components/sidebar/SourceCard.tsx text-amber-300',
  // The `G-Stack` link on a card.
  'src/components/skills/SkillItem.tsx border-sky-400',
  'src/components/skills/SkillItem.tsx bg-sky-500',
  'src/components/skills/SkillItem.tsx text-sky-300',
  // The left edge of a row that a bulk action could not change.
  'src/components/skills/SkillItem.tsx border-l-red-500',
  // The dot of the `Unique` skill type.
  'src/components/layout/MainContent.tsx bg-violet-400',
  // The tooltip is dark in both themes.
  'src/components/ui/tooltip.tsx bg-slate-700',
  'src/components/ui/tooltip.tsx border-slate-600',
]

/**
 * Lists the raw colors and sizes of one source file, comments included, because
 * people copy from them.
 * @param path - Path below the renderer folder, as {@link ALLOWED} writes it.
 * @param source - Text of the file.
 * @returns One `path:line class` per raw value that no exception covers.
 * @example findRawValues('src/a.tsx', 'x\ntext-amber-400') // => ['src/a.tsx:2 text-amber-400']
 */
function findRawValues(path: string, source: string): string[] {
  return source.split('\n').flatMap((line, index) =>
    [...line.matchAll(PALETTE_CLASS), ...line.matchAll(FIXED_TEXT_SIZE)]
      .map(([className]) => className)
      .filter((className) => !ALLOWED.includes(`${path} ${className}`))
      .map((className) => `${path}:${index + 1} ${className}`),
  )
}

test('gives every color and text size of the screens a token name', async () => {
  // Arrange
  const entries = await readdir(RENDERER, {
    recursive: true,
    withFileTypes: true,
  })
  const files = entries
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .filter((entry) => !/\.test\.tsx?$/.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))

  // Act
  const rawValues = await Promise.all(
    files.map(async (file) =>
      findRawValues(relative(RENDERER, file), await readFile(file, 'utf8')),
    ),
  )

  // Assert — an empty list of files would also have no raw values
  expect(files.length).toBeGreaterThan(100)
  expect(rawValues.flat()).toEqual([])
})

test('names the file and the line of a palette color or a fixed size', () => {
  // Arrange
  const source = [
    '<p className="text-sm">',
    '<p className="hover:text-amber-400/70 text-[11px]">',
    '<p className="border-l-emerald-400 text-[0.85em] text-needs-review">',
    '<p className="text-[length:0.7rem] text-[length:inherit]">',
  ].join('\n')

  // Act
  const rawValues = findRawValues('src/components/Example.tsx', source)

  // Assert
  expect(rawValues).toEqual([
    'src/components/Example.tsx:2 text-amber-400',
    'src/components/Example.tsx:2 text-[11px]',
    'src/components/Example.tsx:3 border-l-emerald-400',
    'src/components/Example.tsx:4 text-[length:0.7rem]',
  ])
})

test('allows an exception in its own file only', () => {
  // Arrange
  const dot = "dotClass: 'bg-violet-400'"

  // Act / Assert
  expect(findRawValues('src/components/layout/MainContent.tsx', dot)).toEqual(
    [],
  )
  expect(findRawValues('src/components/layout/DetailPanel.tsx', dot)).toEqual([
    'src/components/layout/DetailPanel.tsx:1 bg-violet-400',
  ])
})
