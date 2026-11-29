/**
 * QA matrix scale-out runner — ADR-0003's endgame gate.
 *
 * Enumerates the operation×state space (726 unique satisfiable patterns
 * expanded to exactly 1000 executions), chunks executions across parallel
 * test groups, and asserts after every single operation that displayed
 * state equals independently measured filesystem truth.
 *
 * CLI surface (devex review):
 *   MATRIX_LIST=1        print execution ids without booting Electron
 *   MATRIX_PATTERN=<id>  run exactly one execution id (replay command output)
 *   MATRIX_FAMILY=<op>   run one operation family (install/remove/update/…)
 *   MATRIX_WORKERS=n     playwright worker count (config reads it)
 * Playwright's own `--shard=k/n` partitions chunks across machines.
 *
 * protects=the ADR-0003 display-truth endgame gate
 * fails_when=any operation in any state makes the display drift from the filesystem
 * no_claim=pixel-level UI behavior — owned by the default and real-fs lanes
 */

import { test, expect } from '@playwright/test'

import {
  buildExecutionPlan,
  enumerateMatrixPatterns,
} from '../helpers/matrix/enumerate'
import { startMatrixWorker } from '../helpers/matrix/launch'
import {
  writePatternArtifacts,
  formatFailureLine,
} from '../helpers/matrix/report'
import { executePattern, serveMatrixRepo } from '../helpers/matrix/runner'

/** Executions per test group — boot amortization vs failure granularity. */
const CHUNK_SIZE = 25

function selectExecutions() {
  const plan = buildExecutionPlan(enumerateMatrixPatterns())
  const single = process.env.MATRIX_PATTERN
  if (single) {
    const found = plan.filter((entry) => entry.executionId === single)
    if (found.length === 0) {
      throw new Error(
        `unknown matrix pattern id "${single}" — run MATRIX_LIST=1 to print valid ids`,
      )
    }
    return found
  }
  const family = process.env.MATRIX_FAMILY
  if (family) return plan.filter((entry) => entry.pattern.operation === family)
  return plan
}

const executions = selectExecutions()

// MATRIX_LIST prints ids in the loader pass and runs a trivially-green
// placeholder so maintainers can enumerate without a build or boot.
if (process.env.MATRIX_LIST) {
  test('matrix execution id listing', () => {
    console.log(`matrix executions: ${executions.length}`)
    for (const entry of executions) console.log(entry.executionId)
    expect(executions.length).toBeGreaterThan(0)
  })
} else {
  const chunks: Array<typeof executions> = []
  for (let i = 0; i < executions.length; i += CHUNK_SIZE) {
    chunks.push(executions.slice(i, i + CHUNK_SIZE))
  }

  for (const [chunkIndex, chunk] of chunks.entries()) {
    test(`matrix chunk ${chunkIndex + 1}/${chunks.length} (${chunk.length} executions)`, async () => {
      test.setTimeout(600_000)
      const worker = await startMatrixWorker()
      const failures: string[] = []
      let executed = 0
      try {
        serveMatrixRepo(worker.fixture, 'v2')
        const domCheckedFamilies = new Set<string>()
        for (const entry of chunk) {
          // Stratified DOM spot checks: the first execution of each operation
          // family inside every chunk verifies the rendered document too, so
          // no operation class can escape Redux↔DOM coverage.
          const domCheck = !domCheckedFamilies.has(entry.pattern.operation)
          domCheckedFamilies.add(entry.pattern.operation)
          const outcome = await executePattern(
            worker.page,
            worker.home,
            entry.pattern,
            entry.executionId,
            { fixture: worker.fixture },
            { domCheck },
          )
          executed += 1
          if (!outcome.ok) {
            const artifactDir = await writePatternArtifacts(entry.executionId, {
              pattern: entry.pattern,
              discrepancies: outcome.discrepancies,
              filesystemTruth: outcome.filesystemTruth,
              displayTruth: outcome.displayTruth,
              driverResult: outcome.driverResult,
              notes: outcome.error ? [outcome.error] : [],
            })
            failures.push(
              formatFailureLine(
                entry.executionId,
                outcome.discrepancies,
                artifactDir,
              ),
            )
          }
        }
      } finally {
        await worker.cleanup()
      }
      expect(
        failures,
        `${executed} executions ran; ${failures.length} failed:\n${failures.join('\n\n')}`,
      ).toEqual([])
    })
  }
}
