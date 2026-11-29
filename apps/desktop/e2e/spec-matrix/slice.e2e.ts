/**
 * Vertical-slice proof for the QA matrix: a handful of representative
 * patterns driven through the entire pipeline (enumerate → private seed →
 * launch → production-IPC drive → independent truth diff) inside ONE worker
 * launch. Exists to prove the architecture — especially in-place reseed
 * convergence — before the full enumeration scales out, and doubles as the
 * benchmark harness for the worker-count decision.
 *
 * protects=the matrix pipeline architecture itself
 * fails_when=reseeded state leaks between patterns, convergence never
 *   settles, or display drifts from filesystem truth on any slice pattern
 * no_claim=the full 1000-pattern enumeration passes; that is the matrix
 *   lane's own job once scaled
 */

import { test, expect } from '@playwright/test'
import {
  enumerateMatrixPatterns,
  type MatrixPattern,
} from '../helpers/matrix/enumerate'
import { serveRepo, skillEntries } from '../helpers/matrix/fixture-server'
import { startMatrixWorker, type MatrixWorker } from '../helpers/matrix/launch'
import { executePattern } from '../helpers/matrix/runner'
import {
  writePatternArtifacts,
  formatFailureLine,
} from '../helpers/matrix/report'

/** Representative slice: one per operation family plus drift variety. */
function slicePatterns(): MatrixPattern[] {
  const all = enumerateMatrixPatterns()
  const wanted = [
    'install/single/universal/clean/empty',
    'install/multi/universal/clean/empty',
    'remove/single/universal/clean/seeded',
    'copy-skill/single/universal/clean/seeded',
    'rename-skill/single/universal/clean/seeded',
    'edit-content/single/universal/clean/seeded',
    'break-symlink/single/universal/clean/seeded',
    'delete-canonical/single/universal/clean/seeded',
  ]
  return wanted
    .map((id) => all.find((pattern) => pattern.id === id))
    .filter((pattern): pattern is MatrixPattern => Boolean(pattern))
}

test('matrix vertical slice keeps display equal to filesystem truth', async () => {
  test.setTimeout(600_000)
  const worker: MatrixWorker = await startMatrixWorker()
  const failures: string[] = []
  try {
    // Arrange — the fixture repo carries alpha/beta/gamma for every cardinality.
    serveRepo(
      worker.fixture,
      'acme/matrix-fixture',
      'main',
      [
        ...skillEntries('skills/alpha', 'alpha', 'matrix fixture alpha'),
        ...skillEntries('skills/beta', 'beta', 'matrix fixture beta'),
        ...skillEntries('skills/gamma', 'gamma', 'matrix fixture gamma'),
      ],
      'matrix-tree-sha-v1',
    )

    const patterns = slicePatterns()
    expect(patterns.length).toBeGreaterThanOrEqual(6)

    for (const pattern of patterns) {
      // Act — execute the full pipeline for this coordinate.
      const outcome = await executePattern(
        worker.page,
        worker.home,
        pattern,
        pattern.id,
      )

      // Assert — zero discrepancies; on failure write artifacts BEFORE teardown.
      if (!outcome.ok) {
        const artifactDir = await writePatternArtifacts(pattern.id, {
          pattern,
          discrepancies: outcome.discrepancies,
          filesystemTruth: outcome.filesystemTruth,
          displayTruth: outcome.displayTruth,
          driverResult: outcome.driverResult,
          notes: outcome.error ? [outcome.error] : [],
        })
        failures.push(
          formatFailureLine(pattern.id, outcome.discrepancies, artifactDir),
        )
      }
    }
  } finally {
    await worker.cleanup()
  }
  expect(failures, `\n${failures.join('\n\n')}`).toEqual([])
})
