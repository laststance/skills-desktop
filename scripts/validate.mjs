/**
 * Runs every fast check of the three packages: `pnpm validate`.
 *
 * The checks without tests run first, all at once. Then the tests run in four
 * parts at once. Keep them apart: with everything at the same time, 9 tests ran
 * into their timeout on correct code (2026-12-31), and the run was not shorter.
 *
 * It prints one line per check and keeps the full output in
 * `node_modules/.cache/validate/`. All checks run, also after a failure, so one run
 * shows everything that is wrong. The output of a failed check comes at the end.
 *
 * On a slower machine: `VITEST_MAX_WORKERS=1 pnpm validate --max-parallel 1`.
 * CI does not use this file. A new check needs a step in `.github/workflows/` too.
 */
import { spawn } from 'node:child_process'
import { createWriteStream, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const root = resolve(import.meta.dirname, '..')
const logs = join(root, 'node_modules/.cache/validate')
const { values } = parseArgs({
  options: { 'max-parallel': { type: 'string' } },
})
const maxParallel = Number(values['max-parallel'] ?? Infinity)
if (!(maxParallel >= 1)) throw new Error('--max-parallel needs a number from 1')

const script = (name) => [name, ['run', name]]
const vitest = (project, shard) => [
  `test ${project} ${shard}`,
  [
    ...['--filter', 'skills-desktop', 'exec', 'vitest', 'run'],
    `--project=${project}`,
    `--shard=${shard}`,
  ],
]
const staticChecks = [
  'sherif',
  'lint',
  'lint:contract',
  'format:check',
  'typecheck',
  'typecheck:e2e',
  'typecheck:contract',
  'test:contract',
  'test:scripts',
  'validate:website',
  'fallow:dead-code',
  'fallow:dupes',
  'fallow:health',
  'storybook:build',
].map(script)
const tests = [
  vitest('node', '1/2'),
  vitest('node', '2/2'),
  vitest('browser', '1/2'),
  vitest('browser', '2/2'),
]
const env = {
  ...process.env,
  // Four test runs share the cores, so each one takes a quarter.
  VITEST_MAX_WORKERS:
    process.env.VITEST_MAX_WORKERS ??
    String(Math.max(1, Math.floor(availableParallelism() / tests.length))),
}

rmSync(logs, { recursive: true, force: true })
mkdirSync(logs, { recursive: true })
const start = Date.now()
const failed = [...(await runAll(staticChecks)), ...(await runAll(tests))]
for (const { name, log } of failed)
  console.log(`\n─── ${name} ───\n${readFileSync(log, 'utf8').trimEnd()}`)
console.log(
  failed.length === 0
    ? `\n✅ All checks passed in ${seconds(start)}`
    : `\n❌ Failed: ${failed.map(({ name }) => name).join(', ')}`,
)
process.exitCode = failed.length === 0 ? 0 : 1

/** Runs the checks, at most `maxParallel` at once, and returns the failed ones. */
async function runAll(checks) {
  const waiting = [...checks]
  const failures = []
  const worker = async () => {
    for (let check = waiting.shift(); check; check = waiting.shift()) {
      const result = await run(...check)
      if (!result.passed) failures.push(result)
    }
  }
  await Promise.all(
    checks.slice(0, Math.min(maxParallel, checks.length)).map(worker),
  )
  return failures
}

/** Runs one check, writes its output to a file and prints one line about it. */
function run(name, args) {
  const log = join(logs, `${name.replace(/[^a-z0-9]+/g, '-')}.log`)
  const began = Date.now()
  return new Promise((done) => {
    const child = spawn('pnpm', args, { cwd: root, env })
    const file = createWriteStream(log)
    child.stdout.pipe(file, { end: false })
    child.stderr.pipe(file, { end: false })
    child.on('error', (error) => file.write(String(error)))
    child.on('close', (code) => {
      const passed = code === 0
      console.log(`${passed ? '✓' : '✗'} ${name} ${seconds(began)}`)
      file.end(() => done({ name, log, passed }))
    })
  })
}

function seconds(since) {
  return `${Math.round((Date.now() - since) / 1000)}s`
}
