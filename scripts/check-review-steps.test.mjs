import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { findProblems, readSteps } from './check-review-steps.mjs'

const template = readFileSync(
  new URL('../.github/pull_request_template.md', import.meta.url),
  'utf8',
)
const twoSteps =
  '## Review steps\n\n| Step | Result |\n| --- | --- |\n| `/review` | |\n| QA | |\n'

// protects=the rows a pull request has to fill; fails_when=the template loses its
// table or a row; no_claim=whether a step really ran.
test('the template asks for the seven steps, and is itself not accepted', () => {
  assert.deepEqual(
    [...readSteps(template).keys()],
    [
      '/plan-eng-review',
      '/open-code-review-delegate',
      '/review',
      '/design-review',
      'QA',
      '/document-release',
      '/coderabbit-resolver',
    ],
  )
  assert.equal(findProblems(template, template).length, 7)
})

test('a table with a result or a reason in every row passes', () => {
  const body =
    'Text\r\n\r\n## Review steps\r\n\r\n| Step | Result |\r\n|---|:---|\r\n| **`/review`** | no finding |\r\n| QA | skipped: nothing on screen changes |\r\n\r\n## Security Checklist\r\n'
  assert.deepEqual(findProblems(body, twoSteps), [])
})

test('an empty row, a missing row and a missing section are named', () => {
  assert.deepEqual(
    findProblems('## Review steps\n| `/review` | |\n| QA | - |\n', twoSteps),
    ['The row `/review` is empty.', 'The row `QA` is empty.'],
  )
  assert.deepEqual(
    findProblems('## Review steps\n| `/review` | clean |\n', twoSteps),
    ['The row `QA` is missing.'],
  )
  assert.match(findProblems('## Summary\n', twoSteps)[0], /is missing/)
  assert.match(findProblems('', twoSteps)[0], /is missing/)
})

test('a row that says only that the step was left out does not count', () => {
  for (const word of ['skipped', 'N/A', 'n/a.', 'TODO', '`done`']) {
    const body = `## Review steps\n| \`/review\` | ${word} |\n| QA | 3 runs |\n`
    assert.match(findProblems(body, twoSteps)[0], /says only/, word)
  }
})

test('a row in a comment, in another section or behind an escaped pipe does not fool it', () => {
  assert.deepEqual(
    findProblems(
      '## Review steps\n<!-- | `/review` | clean | -->\n| `/review` | |\n| QA | a \\| b |\n\n## Other\n| `/review` | clean |\n',
      twoSteps,
    ),
    ['The row `/review` is empty.'],
  )
})

test('the folded section that gstack-post makes of a heading is read too', () => {
  const folded = (qa) =>
    `Summary\n\n<details><summary>Review steps</summary>\n\n| Step | Result |\n| --- | --- |\n| \`/review\` | clean |\n| QA | ${qa} |\n\n</details>\n\n<details><summary>Other</summary>\n\n| QA | 3 runs |\n\n</details>\n`
  assert.deepEqual(findProblems(folded('3 runs'), twoSteps), [])
  assert.deepEqual(findProblems(folded(''), twoSteps), [
    'The row `QA` is empty.',
  ])
})

test('rows without outer pipes count, as they do on GitHub', () => {
  const body =
    '## Review steps\n\nStep | Result\n--- | ---\n`/review` | clean\nQA | 3 runs\n'
  assert.deepEqual(findProblems(body, twoSteps), [])
})

test('text in a third column does not hide an empty result', () => {
  const body = '## Review steps\n| `/review` | clean |\n| QA | | 3 runs |\n'
  assert.deepEqual(findProblems(body, twoSteps), ['The row `QA` is empty.'])
})

test('an example in a code block is neither the section nor a result', () => {
  const example = `\`\`\`md\n${twoSteps}\`\`\`\n`
  const filled = '## Review steps\n| `/review` | clean |\n| QA | 3 runs |\n'
  assert.deepEqual(findProblems(`${example}\n${filled}`, twoSteps), [])
  assert.match(
    findProblems(`~~~\n${filled}~~~\n`, twoSteps)[0],
    /section .* is missing/,
  )
})

test('a comment that is never closed hides the table, as it does on GitHub', () => {
  const filled = '## Review steps\n| `/review` | clean |\n| QA | 3 runs |\n'
  assert.match(
    findProblems(`Text\n<!-- draft\n${filled}`, twoSteps)[0],
    /section .* is missing/,
  )
  // In the middle of a line it is only text, for example in inline code.
  assert.deepEqual(findProblems(`Text \`<!--\`\n${filled}`, twoSteps), [])
})

test('a hint in a comment and a struck-out word are not a result', () => {
  const body =
    '## Review steps\n| `/review` | <!-- fill in --> |\n| QA | ~~N/A~~ |\n'
  const problems = findProblems(body, twoSteps)
  assert.equal(problems[0], 'The row `/review` is empty.')
  assert.match(problems[1], /`QA` says only/)
})

test('a second row or an indented next section does not fill an empty row', () => {
  const empty = '## Review steps\n| `/review` | clean |\n| QA | |\n'
  const problem = ['The row `QA` is empty.']
  assert.deepEqual(findProblems(`${empty}| QA | 3 runs |\n`, twoSteps), problem)
  assert.deepEqual(
    findProblems(
      '## Review steps\n| `/review` | clean |\n\n  ## Other\n| QA | 3 runs |\n',
      twoSteps,
    ),
    ['The row `QA` is missing.'],
  )
})

test('a fence that is indented by four spaces does not end a code block', () => {
  const filled = '## Review steps\n| `/review` | clean |\n| QA | 3 runs |\n'
  assert.match(
    findProblems(`\`\`\`\n    \`\`\`\n${filled}\`\`\`\n`, twoSteps)[0],
    /section .* is missing/,
  )
})
