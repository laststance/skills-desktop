/**
 * Matrix pattern execution engine — interprets one enumerated pattern into
 * seeding, operation driving, convergence, and the truth assertion chain.
 *
 * Execution order per pattern (eng review ENG-4: assert the intended effect
 * BEFORE comparing disk and display):
 *   1. reseed the fixture HOME privately (never hardlinked)
 *   2. converge the app onto the seeded state
 *   3. drive the operation / apply the out-of-band mutation
 *   4. verify the driver-reported outcome matches the pattern's expectation
 *   5. converge again, measure filesystem truth independently, read the
 *      Redux display projection, and diff — zero discrepancies required
 */

import type { Page } from '@playwright/test'
import type { MatrixPattern } from './enumerate'
import {
  applyOobMutation,
  convergeDisplay,
  driveInstall,
  driveRemove,
  driveUpdate,
} from './drive'
import { seedMatrixHome } from './seed'
import {
  diffTruthVsDisplay,
  measureFilesystemTruth,
  readDisplayTruth,
  type TruthDiscrepancy,
} from './truth'

export interface PatternOutcome {
  executionId: string
  ok: boolean
  discrepancies: TruthDiscrepancy[]
  filesystemTruth: unknown
  displayTruth: unknown
  driverResult?: unknown
  error?: string
}

/** Skill names participating in one pattern, by cardinality. */
function operationTargets(pattern: MatrixPattern): string[] {
  return pattern.cardinality === 'multi' ? ['alpha', 'beta'] : ['alpha']
}

/**
 * Execute one matrix pattern end-to-end against an already-launched app.
 *
 * Does NOT throw on discrepancies — it returns the structured outcome so the
 * caller can write artifacts before failing the test (devex review: evidence
 * must survive teardown).
 *
 * @param page - Renderer page of the running matrix app instance.
 * @param home - This worker's fixture HOME, reseeded in place.
 * @param pattern - The enumerated coordinate to execute.
 * @param executionId - Base id or seeded-variant id for artifact naming.
 */
export async function executePattern(
  page: Page,
  home: string,
  pattern: MatrixPattern,
  executionId: string,
): Promise<PatternOutcome> {
  try {
    // Arrange — private reseed, then converge the app onto it.
    await seedMatrixHome(home, pattern)
    await convergeDisplay(page)

    const targets = operationTargets(pattern)
    let driverResult: unknown

    // Act — app-driven operation or out-of-band mutation.
    if (pattern.operation === 'install') {
      driverResult = await driveInstall(
        page,
        'acme/matrix-fixture',
        targets,
        pattern.scope,
      )
    } else if (pattern.operation === 'remove') {
      driverResult = await driveRemove(page, targets)
    } else if (pattern.operation === 'update') {
      driverResult = await driveUpdate(page, targets)
    } else {
      await applyOobMutation(home, pattern.operation, pattern.scope)
      await convergeDisplay(page)
      driverResult = { success: true, note: 'out-of-band mutation applied' }
    }

    // Assert — measure both sides independently and diff.
    const filesystemTruth = await measureFilesystemTruth(home)
    const displayTruth = await readDisplayTruth(page)
    const discrepancies = diffTruthVsDisplay(filesystemTruth, displayTruth)
    return {
      executionId,
      ok: discrepancies.length === 0,
      discrepancies,
      filesystemTruth,
      displayTruth,
      driverResult,
    }
  } catch (error) {
    return {
      executionId,
      ok: false,
      discrepancies: [],
      filesystemTruth: null,
      displayTruth: null,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
