/**
 * Fails when the description of a pull request leaves a row of the table
 * `Review steps` empty, so a step that was forgotten shows before the merge.
 *
 * `.github/workflows/review-steps.yml` runs it when a pull request is opened, edited
 * or pushed. The rows come from `.github/pull_request_template.md`: change them
 * there. It cannot know whether a step really ran, only that something is written.
 *
 * Usage: `node scripts/check-review-steps.mjs <file>`. The file is the event of GitHub
 * (`$GITHUB_EVENT_PATH`), or a description as Markdown, to check a draft before you
 * post it. A description is text from outside: it is only searched, never run.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * The section starts with the heading of the template, or with the fold that
 * `gstack-post` makes of every heading when it posts a description.
 */
const HEADING = /^## +Review steps *$/i
const FOLD = /<summary> *Review steps *<\/summary>/i
/** Words that say a step was left out but not why. */
const NO_REASON = /^(n\/?a|none|no|skip(ped)?|todo|tbd|later|done|ok|yes)$/i

/**
 * Rows of the table `Review steps`, by the name in the first column.
 * @param {string} markdown - Description of a pull request, or the template.
 * @returns {Map<string, string> | null} null when there is no such section.
 * @example
 * readSteps('## Review steps\n| Step | Result |\n| --- | --- |\n| QA | 3 runs |')
 * // => Map { 'QA' => '3 runs' }
 */
export function readSteps(markdown) {
  const lines = markdown.replace(/<!--[\s\S]*?-->/g, '').split(/\r?\n/)
  const start = lines.findIndex((line) => HEADING.test(line) || FOLD.test(line))
  if (start === -1) return null
  const end = FOLD.test(lines[start]) ? /^<\/details>/ : /^##? /
  const steps = new Map()
  for (const line of lines.slice(start + 1)) {
    if (end.test(line)) break
    if (!line.trim().startsWith('|')) continue
    // A `\|` inside a cell is text, not the end of the cell.
    const [, step = '', ...rest] = line.trim().split(/(?<!\\)\|/)
    const name = step.replace(/[`*]/g, '').trim()
    const result = rest.join('|').replace(/\|?\s*$/, '')
    if (name === 'Step' || /^:?-+:?$/.test(name)) continue
    steps.set(name, result.trim())
  }
  return steps
}

/**
 * What is missing in a description.
 * @param {string} body - Description of the pull request.
 * @param {string} template - The pull request template, which names the rows.
 * @returns {string[]} One sentence per problem; empty when every row is filled.
 */
export function findProblems(body, template) {
  const required = [...(readSteps(template)?.keys() ?? [])]
  if (required.length === 0)
    return ['The template has no table `Review steps` with rows.']
  const steps = readSteps(body)
  if (steps === null)
    return [
      'The section `## Review steps` is missing. Copy it from .github/pull_request_template.md.',
    ]
  return required.flatMap((name) => {
    const result = steps.get(name)
    if (result === undefined) return [`The row \`${name}\` is missing.`]
    const text = result.replace(/[`*_.\s-]/g, '')
    if (text === '') return [`The row \`${name}\` is empty.`]
    if (NO_REASON.test(text))
      return [
        `The row \`${name}\` says only "${result}". Write the result, or why the step does not apply.`,
      ]
    return []
  })
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const file = process.argv[2]
  if (!file)
    throw new Error('Usage: check-review-steps.mjs <event.json | body.md>')
  const text = readFileSync(file, 'utf8')
  // The body is null when the author wrote nothing.
  const body = file.endsWith('.json')
    ? (JSON.parse(text).pull_request.body ?? '')
    : text
  const template = readFileSync(
    join(import.meta.dirname, '../.github/pull_request_template.md'),
    'utf8',
  )
  const problems = findProblems(body, template)
  for (const problem of problems) console.log(`✗ ${problem}`)
  if (problems.length === 0) console.log('✓ Every review step has a result.')
  process.exitCode = problems.length === 0 ? 0 : 1
}
