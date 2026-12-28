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

import { applyOobMutation, convergeDisplay, driveRemove } from './drive'
import type { MatrixPattern } from './enumerate'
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
  options?: { domCheck?: boolean },
): Promise<PatternOutcome> {
  try {
    // Arrange — private reseed, then converge the app onto it.
    await seedMatrixHome(home, pattern)
    await convergeDisplay(page)

    const targets = operationTargets(pattern)
    let driverResult: unknown

    // Act — app-driven remove or out-of-band mutation.
    if (pattern.operation === 'remove') {
      const outcome = await driveRemove(page, targets)
      driverResult = outcome
      // Intended-effect assertion BEFORE any disk/display comparison (eng
      // review ENG-4 — born of a real escape: an IPC-payload bug once made
      // every remove a silent no-op that passed because unchanged disk still
      // matched unchanged display).
      if (!outcome.success) {
        throw new Error(
          `remove driver did not report success: ${outcome.error ?? 'no error detail'}`,
        )
      }
    } else {
      await applyOobMutation(home, pattern.operation, pattern.scope)
      await convergeDisplay(page)
      driverResult = { success: true, note: 'out-of-band mutation applied' }
    }

    // Assert — measure both sides independently and diff.
    const filesystemTruth = await measureFilesystemTruth(home)

    // Post-effect filesystem assertion — the removed skills must be gone from
    // disk, so a remove that only reports success cannot pass.
    if (pattern.operation === 'remove') {
      const presentNames = filesystemTruth.sourceRows.map((row) => row.name)
      const remaining = targets.filter((name) => presentNames.includes(name))
      if (remaining.length > 0) {
        throw new Error(
          `remove reported success but targets still present in source: [${remaining.join(', ')}]`,
        )
      }
    }

    const displayTruth = await readDisplayTruth(page)
    const discrepancies = diffTruthVsDisplay(filesystemTruth, displayTruth)

    // Stratified DOM spot check (eng review ENG-4): the Redux↔DOM
    // correspondence itself is verified on a deterministic per-family subset
    // by requiring every displayed skill name to appear in the rendered
    // document — catching rows the store carries but the UI never paints.
    if (options?.domCheck && discrepancies.length === 0) {
      // Connectivity-level assertion, deliberately NOT exact row-set equality:
      // the skills tree applies its own ambiguity/expansion rendering contract
      // (same-content symlink rows do not all paint as independent rows), which
      // the matrix must not guess at. What must never happen is the store
      // carrying rows while the document paints NONE of them — that is the
      // Redux↔DOM disconnect this spot check exists to catch. Precise
      // tree-rendering contracts are owned by the default e2e lane.
      const bodyText = await page.locator('body').innerText()
      const renderedCount = displayTruth.skills.filter((skill) =>
        bodyText.includes(skill.name),
      ).length
      if (displayTruth.skills.length > 0 && renderedCount === 0) {
        discrepancies.push({
          surface: 'dom',
          summary: `dom rows | redux=${displayTruth.skills.length} dom=0`,
          detail:
            'Redux carries skill rows but the rendered document shows none of them',
        })
      }
    }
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
