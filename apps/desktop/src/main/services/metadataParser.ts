import { readFile } from 'fs/promises'
import { join, basename } from 'path'

import { match, P } from 'ts-pattern'
import { isMap, isScalar, parseDocument } from 'yaml'

import type { AbsolutePath, SkillMetadata } from '@/shared/types'
import { toSkillName } from '@/shared/types'

/**
 * Parse SKILL.md frontmatter to extract metadata
 * @param skillPath - Path to the skill directory
 * @returns Parsed metadata or default values
 * @example
 * parseSkillMetadata('/Users/.agents/skills/theme-generator')
 * // => { name: 'theme-generator', description: 'Generate color themes...' }
 */
export async function parseSkillMetadata(
  skillPath: AbsolutePath,
): Promise<SkillMetadata> {
  const skillMdPath = join(skillPath, 'SKILL.md')
  const dirName = basename(skillPath) || 'Unknown'

  try {
    const content = await readFile(skillMdPath, 'utf-8')
    const frontmatter = extractFrontmatterLines(content)

    return {
      name: toSkillName(readName(frontmatter) || dirName),
      description: readDescription(frontmatter),
    }
  } catch {
    // SKILL.md not found or unreadable
    return {
      name: toSkillName(dirName),
      description: '',
    }
  }
}

/**
 * Find the lines between the two `---` of a SKILL.md. Accepts a leading byte
 * order mark and Windows (CRLF) line endings, as the skills CLI does.
 * @param content - Raw markdown content
 * @returns The YAML lines, or none when the file has no frontmatter
 * @example
 * extractFrontmatterLines('---\nname: foo\n---\n# Title')
 * // => ['name: foo']
 */
function extractFrontmatterLines(content: string): string[] {
  const match = content.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/)
  return match ? match[1].split(/\r?\n/) : []
}

/**
 * Read the skill name as it is written, without YAML escapes. Bookmarks are saved
 * under this text, so another way to read it would lose them.
 * @param lines - Lines from {@link extractFrontmatterLines}
 * @returns The text of the last `name`, or '' when there is none
 * @example
 * readName(['name: "foo"']) // => 'foo'
 * readName(['name: >-', '  foo']) // => 'foo'
 */
function readName(lines: readonly string[]): string {
  let name = ''
  for (const [index, line] of lines.entries()) {
    const written = /^\s*name\s*:(.*)$/.exec(line)?.[1].trim()
    if (!written) continue

    // A block marker (`>`, `|-`, `>2`) stands for the first line of text below it.
    if (/^[|>](?:[-+]?[1-9]?|[1-9][-+])$/.test(written)) {
      let below = index + 1
      while (lines[below]?.trim() === '') below++
      name = /^\s+(\S.*)$/.exec(lines[below] ?? '')?.[1].trimEnd() ?? name
    } else {
      name = stripQuotes(written) || name
    }
  }
  return name
}

/**
 * Read the description as one line of text, for the skill list and its search.
 * Only this field goes to the YAML parser, so a mistake in another one
 * (`argument-hint: [a] [b]`) does not hide it.
 * @param lines - Lines from {@link extractFrontmatterLines}
 * @returns The text with its lines joined, or '' when the field is missing or empty
 * @example
 * readDescription(['description: >-', '  Long', '  text']) // => 'Long text'
 */
function readDescription(lines: readonly string[]): string {
  let description = ''
  let depth = Infinity
  for (let index = 0; index < lines.length; index++) {
    // A deeper one belongs to another key, such as `metadata`.
    const ownDepth = lines[index].search(/\S/)
    if (!/^\s*description\s*:/.test(lines[index]) || ownDepth > depth) continue

    const field = [lines[index]]
    while (index + 1 < lines.length && !endsField(lines[index + 1], ownDepth)) {
      index++
      field.push(lines[index])
    }

    // The last one counts when it is there twice, unless it is empty.
    const written = field.join('\n')
    const text = parseDescription(written) ?? readAsWritten(written)
    if (text !== '') {
      description = text
      depth = ownDepth
    }
  }
  return description
}

/**
 * Tell whether a line starts something new after a field: another key, or a
 * comment, that is not indented deeper. Any other text still belongs to the field.
 * @param line - The line below
 * @param depth - Indentation of the field's key
 * @returns true when the field ends before this line
 * @example
 * endsField('license: MIT', 0) // => true
 * endsField('  more text', 0) // => false
 */
function endsField(line: string, depth: number): boolean {
  return line.search(/\S/) <= depth && /^\s*#|:/.test(line)
}

/**
 * Read a description field as YAML, which resolves block markers, quotes and escapes.
 * @param field - The lines of the field, with its key
 * @returns The text, or null when YAML refuses it or reads less than was written
 * @example
 * parseDescription('description: "a \\"b\\""') // => 'a "b"'
 * parseDescription('description: [TODO]') // => null
 */
function parseDescription(field: string): string | null {
  // `failsafe` reads every value as text, so `1.10` and `true` stay as written.
  const document = parseDocument(field, { schema: 'failsafe' })
  // document.errors is YAMLError[], document.warnings is YAMLWarning[].
  return match([document.errors, document.warnings])
    .with([[P._, ...P.array()], P._], [[], [P._, ...P.array()]], () => null)
    .with([[], []], () => {
      const node = isMap(document.contents)
        ? document.contents.get('description', true)
        : undefined
      if (!isScalar(node)) return null

      // To YAML the end of `Fixes issue #42` is a comment; here it is a part of the text.
      // A lone `#` at the end gives an empty comment, so look at the type.
      const hasComment = [node.comment, document.comment].some(
        (comment) => typeof comment === 'string',
      )
      // node.type is Type | undefined, hasComment is boolean.
      return match([node.type, hasComment])
        .with(['PLAIN', true], () => null)
        .with(
          [
            P.union(
              undefined,
              'BLOCK_FOLDED',
              'BLOCK_LITERAL',
              'QUOTE_DOUBLE',
              'QUOTE_SINGLE',
            ),
            P._,
          ],
          ['PLAIN', false],
          () => joinLines(String(node.value)),
        )
        .exhaustive()
    })
    .exhaustive()
}

/**
 * Read a description that is not valid YAML, or not a text to YAML, as it was written.
 * Skills with such a field work in many agents, so the list shows it too.
 * @param field - The lines of the field, with its key
 * @returns The text without its block marker and outer quotes
 * @example
 * readAsWritten('description: Use when: asked') // => 'Use when: asked'
 */
function readAsWritten(field: string): string {
  const value = field.slice(field.indexOf(':') + 1).trim()
  return stripQuotes(joinLines(value.replace(/^[|>][-+]?(?=\s|$)/, '')))
}

/**
 * Remove a quote at the start and one at the end.
 * @param text - Trimmed text
 * @returns The text inside the quotes
 * @example
 * stripQuotes('"foo"') // => 'foo'
 */
function stripQuotes(text: string): string {
  return text.replace(/^["']|["']$/g, '')
}

/**
 * Put a text of several lines on one line, as the cards and the search need it.
 * @param text - Text with line breaks
 * @returns The lines, trimmed, with one space between them
 * @example
 * joinLines('one\n  two\n\nthree') // => 'one two three'
 */
function joinLines(text: string): string {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join(' ')
}
