/**
 * Measures the test coverage of the lines this branch changes, counted the way the
 * required check `codecov/patch` counts them, so the answer comes before the push.
 *
 * It runs only the unit and browser tests that import a changed file. A test that
 * does not import a file cannot cover it, so the number is the same as in CI.
 *
 * Run: `pnpm coverage:patch`, or `pnpm coverage:patch <base>` for another base than
 * `origin/main`. Changes that are not committed count too. Exits with 1 when a test
 * fails or the coverage is below the target in `codecov.yml`.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const desktop = resolve(import.meta.dirname, '..')
const git = (...args) =>
  // Without quotePath=false git prints a name like `日本語.ts` as escaped bytes.
  // A large branch has a diff of several megabytes.
  execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd: desktop,
    encoding: 'utf8',
    maxBuffer: Infinity,
  }).trim()

const target = Number(
  /patch:\s+default:\s+target: (\d+)%/.exec(
    readFileSync(join(desktop, '../../codecov.yml'), 'utf8'),
  )?.[1],
)
if (Number.isNaN(target)) throw new Error('codecov.yml has no patch target')

const base = git('merge-base', 'HEAD', process.argv[2] ?? 'origin/main')
const changed = changedLines()
if (changed.size === 0) {
  console.log('No source line of apps/desktop changed.')
  process.exit(0)
}

const report = mkdtempSync(join(tmpdir(), 'patch-coverage-'))
try {
  const files = [...changed.keys()]
  const tests = spawnSync(
    'pnpm',
    [
      ...['exec', 'vitest', 'related', '--run', ...files],
      ...['--passWithNoTests', '--coverage', '--coverage.reporter=lcovonly'],
      `--coverage.reportsDirectory=${report}`,
      ...files.map((file) => `--coverage.include=${file}`),
      // The floors of vitest.config.ts are for the whole app, not for a few files.
      ...['lines', 'functions', 'statements', 'branches'].map(
        (kind) => `--coverage.thresholds.${kind}=0`,
      ),
    ],
    { cwd: desktop, stdio: 'inherit' },
  )
  if (tests.status !== 0) process.exitCode = 1
  else printResult(readLcov(join(report, 'lcov.info')))
} finally {
  rmSync(report, { recursive: true, force: true })
}

/**
 * Line numbers that differ from the base, by file. Test files do not count.
 * @returns {Map<string, Set<number>>}
 */
function changedLines() {
  const isSource = (file) =>
    /^src\/.*\.tsx?$/.test(file) && !/\.(test|d)\.tsx?$/.test(file)
  const lines = new Map()
  let file = ''
  const diff = git(
    'diff',
    '-U0',
    '--relative',
    // The settings of the user can add unchanged lines between two changes, and
    // change the prefix, the color and the program.
    ...['--inter-hunk-context=0', '--dst-prefix=b/', '--no-color'],
    '--no-ext-diff',
    ...[base, '--', 'src'],
  )
  for (const line of diff.split('\n')) {
    // git ends a name that has a space with a tab
    file = /^\+\+\+ b\/([^\t]*)/.exec(line)?.[1] ?? file
    // @@ -old,count +start,count @@   a missing count means 1
    const hunk = /^@@ \S+ \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (!hunk || !isSource(file)) continue
    const [start, count] = [Number(hunk[1]), Number(hunk[2] ?? 1)]
    const known = lines.get(file) ?? new Set()
    for (let offset = 0; offset < count; offset++) known.add(start + offset)
    if (known.size > 0) lines.set(file, known)
  }
  // A new file that git does not know yet: every line is new.
  const untracked = git('ls-files', '--others', '--exclude-standard', 'src')
  for (const name of untracked.split('\n').filter(isSource)) {
    const { length } = readFileSync(join(desktop, name), 'utf8').split('\n')
    lines.set(name, new Set(Array.from({ length }, (_, index) => index + 1)))
  }
  return lines
}

/**
 * State of every line in the report, by the rules of Codecov (`lcov.py` in
 * codecov/umbrella): the branches of a line decide, and its own count only when it
 * has none. So a line can count that has branches and no count of its own, for
 * example the second line of a call.
 * @returns {Map<string, Map<number, 'covered' | 'partly' | 'missed'>>}
 */
function readLcov(path) {
  const files = new Map()
  let file = ''
  let branches = new Map()
  const finishFile = () => {
    for (const [number, taken] of branches) {
      const some = taken.includes(true) ? 'partly' : 'missed'
      files.get(file).set(number, taken.includes(false) ? some : 'covered')
    }
    branches = new Map()
  }
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const [kind, value = ''] = line.split(/:(.*)/)
    const [number, second, , taken] = value.split(',')
    if (kind === 'SF') {
      file = value
      files.set(file, new Map())
    } else if (kind === 'DA') {
      files
        .get(file)
        .set(Number(number), Number(second) > 0 ? 'covered' : 'missed')
    } else if (kind === 'BRDA') {
      // Codecov leaves out the branches of line 1 in a .ts file.
      if (number === '1' && file.endsWith('.ts')) continue
      const known = branches.get(Number(number)) ?? []
      branches.set(Number(number), [...known, Number(taken) > 0])
    } else if (kind === 'end_of_record') finishFile()
  }
  return files
}

/** Lists the changed lines without full coverage, and compares with the target. */
function printResult(coverage) {
  let covered = 0
  let all = 0
  for (const [file, lines] of changed) {
    for (const number of [...lines].sort((a, b) => a - b)) {
      const state = coverage.get(file)?.get(number)
      // No entry: a comment, a type, or a file that vitest.config.ts leaves out.
      if (state === undefined) continue
      all++
      if (state === 'covered') covered++
      else
        console.log(
          `${file}:${number} ${state === 'missed' ? 'never runs' : 'has a branch that never runs'}`,
        )
    }
  }
  if (all === 0) {
    console.log('No changed line counts for coverage.')
    return
  }
  const percent = (100 * covered) / all
  const isEnough = percent >= target
  console.log(
    `${isEnough ? '✅' : '❌'} ${percent.toFixed(2)}% of ${all} changed lines are covered, codecov/patch wants ${target}%`,
  )
  if (!isEnough) process.exitCode = 1
}
