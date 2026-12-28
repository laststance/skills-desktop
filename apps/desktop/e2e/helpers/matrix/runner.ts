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

import {
  applyOobMutation,
  convergeDisplay,
  driveRemove,
  readStaleLockNames,
} from './drive'
import type { MatrixPattern } from './enumerate'
import { seedMatrixHome } from './seed'
import {
  diffTruthVsDisplay,
  measureFilesystemTruth,
  readDisplayTruth,
  type FsTruth,
  type TruthDiscrepancy,
} from './truth'

/** Cards that always fit the hidden test window, so a longer list may stop there. */
const MIN_DRAWN_CARDS = 4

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

    // Assert — measure both sides independently and diff. The stale record scan
    // goes first, because it writes removals that are still queued.
    const staleLockNames = await readStaleLockNames(page)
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
    const discrepancies = diffTruthVsDisplay(
      filesystemTruth,
      displayTruth,
      staleLockNames,
    )

    // Stratified DOM spot check (eng review ENG-4), on a deterministic subset
    // per operation family: the list draws one card for every skill in the
    // source folder.
    if (options?.domCheck && discrepancies.length === 0) {
      discrepancies.push(...(await diffRenderedCards(page, filesystemTruth)))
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

/**
 * Compare the cards of the Installed list with the disk. The app starts in the
 * source view, which lists the skills of the source folder A to Z. The store
 * cannot give the expected names: a skill it wrongly puts outside the source
 * folder would be missing on both sides.
 * @param page - Renderer page of the running matrix app.
 * @param fsTruth - Measured source folder the cards must match.
 * @returns One entry when the cards differ from the disk, else none.
 * @example await diffRenderedCards(page, filesystemTruth) // => []
 */
async function diffRenderedCards(
  page: Page,
  fsTruth: FsTruth,
): Promise<TruthDiscrepancy[]> {
  const expected = fsTruth.sourceRows
    .filter((row) => row.countsInSourceTotal)
    .map((row) => row.name)
    .sort((a, b) => a.localeCompare(b))
  const rendered = await page
    .locator('[data-skill-name]')
    .evaluateAll((cards) =>
      cards.map((card) => card.getAttribute('data-skill-name') ?? ''),
    )
  // The list draws only the rows near the visible part, so a long list may stop
  // early, but what it draws must be the start of the expected list.
  const isComplete =
    rendered.length === expected.length || rendered.length >= MIN_DRAWN_CARDS
  if (isComplete && rendered.every((name, index) => name === expected[index])) {
    return []
  }
  return [
    {
      surface: 'dom',
      summary: `dom cards | fs=[${expected.join(', ')}] dom=[${rendered.join(', ')}]`,
      detail:
        'the Installed list does not draw the skills of the source folder',
    },
  ]
}
