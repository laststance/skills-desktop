import { readFile } from 'fs/promises'
import { join, basename } from 'path'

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
      name: toSkillName(readField(frontmatter, 'name') || dirName),
      description: readField(frontmatter, 'description'),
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
 * Find the lines between the two `---` of a SKILL.md, without the indentation
 * they all share. Accepts a leading byte order mark and Windows (CRLF) line
 * endings, as the skills CLI does.
 * @param content - Raw markdown content
 * @returns The YAML lines, or none when the file has no frontmatter
 * @example
 * extractFrontmatterLines('---\nname: foo\n---\n# Title')
 * // => ['name: foo']
 */
function extractFrontmatterLines(content: string): string[] {
  const match = content.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/)
  if (!match) return []

  const lines = match[1].split(/\r?\n/)
  const firstLine = lines.find((line) => line.trim() !== '') ?? ''
  const indent = firstLine.slice(0, firstLine.search(/\S|$/))
  return lines.map((line) =>
    line.startsWith(indent) ? line.slice(indent.length) : line,
  )
}

/**
 * Read one top-level field as a single line of text, for the skill list and its
 * search. Only this field goes to the YAML parser, so a mistake in another one
 * (`argument-hint: [a] [b]`) does not hide it.
 * @param lines - Lines from {@link extractFrontmatterLines}
 * @param key - Field to read; the last one counts when it is there twice
 * @returns The text with its lines joined, or '' when the field is missing or empty
 * @example
 * readField(['description: >-', '  Long', '  text'], 'description')
 * // => 'Long text'
 */
function readField(
  lines: readonly string[],
  key: 'name' | 'description',
): string {
  const start = lines
    .map((line) => line.startsWith(key) && /^\s*:/.test(line.slice(key.length)))
    .lastIndexOf(true)
  if (start === -1) return ''

  // The field goes on until the next line that is neither indented nor empty.
  const next = lines.findIndex(
    (line, index) => index > start && /^\S/.test(line),
  )
  const field = lines.slice(start, next === -1 ? undefined : next).join('\n')
  return joinLines(parseText(field, key) ?? readPlainText(field))
}

/**
 * Read a field as YAML, which resolves block markers, quotes and escapes.
 * @param field - The lines of one field, `key: value`
 * @param key - Its key
 * @returns The text, or null when YAML refuses it or reads less than was written
 * @example
 * parseText('name: "a \\"b\\""', 'name') // => 'a "b"'
 * parseText('name: [TODO]', 'name') // => null
 */
function parseText(field: string, key: string): string | null {
  // `failsafe` reads every value as text, so `1.10` and `true` stay as written.
  const document = parseDocument(field, { schema: 'failsafe' })
  if (document.errors.length > 0 || document.warnings.length > 0) return null

  const node = isMap(document.contents)
    ? document.contents.get(key, true)
    : undefined
  if (!isScalar(node)) return null

  // To YAML the end of `Fixes issue #42` is a comment; here it is a part of the text.
  // A lone `#` at the end gives an empty comment, so look at the type.
  const hasComment = [node.comment, document.comment].some(
    (comment) => typeof comment === 'string',
  )
  if (node.type === 'PLAIN' && hasComment) return null

  return String(node.value)
}

/**
 * Read a field that is not valid YAML, or not a text to YAML, as it was written.
 * Skills with such a field work in many agents, so the list shows it too.
 * @param field - The lines of one field, `key: value`
 * @returns The value without its block marker and outer quotes
 * @example
 * readPlainText('description: Use when: asked') // => 'Use when: asked'
 */
function readPlainText(field: string): string {
  return field
    .slice(field.indexOf(':') + 1)
    .trim()
    .replace(/^[|>][-+]?(?=\s|$)/, '')
    .replace(/^["']|["']$/g, '')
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
