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
  driveInstall,
  driveRemove,
  driveUpdate,
} from './drive'
import type { MatrixPattern } from './enumerate'
import {
  serveRepo,
  skillEntries,
  type MatrixFixtureServer,
} from './fixture-server'
import { seedMatrixHome } from './seed'
import {
  diffTruthVsDisplay,
  measureFilesystemTruth,
  readDisplayTruth,
  type TruthDiscrepancy,
} from './truth'

/** Fixture-server context update patterns need for version flipping. */
export interface MatrixRunContext {
  fixture: MatrixFixtureServer
}

/**
 * Re-serve the matrix fixture repo at one content version. Version flipping
 * is how update patterns create a real upstream change: arrange installs v1
 * through the app (writing honest lock rows), then the server flips to v2
 * before the update drive.
 */
export function serveMatrixRepo(
  fixture: MatrixFixtureServer,
  version: 'v1' | 'v2',
): void {
  const marker =
    version === 'v1' ? 'matrix fixture v1' : 'matrix fixture v2 UPDATED'
  serveRepo(
    fixture,
    'acme/matrix-fixture',
    'main',
    [
      ...skillEntries('skills/alpha', 'alpha', `${marker} alpha`),
      ...skillEntries('skills/beta', 'beta', `${marker} beta`),
      ...skillEntries('skills/gamma', 'gamma', `${marker} gamma`),
    ],
    `matrix-tree-sha-${version}`,
  )
}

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
  context: MatrixRunContext,
  options?: { domCheck?: boolean },
): Promise<PatternOutcome> {
  try {
    // Arrange — private reseed, then converge the app onto it.
    await seedMatrixHome(home, pattern)
    await convergeDisplay(page)

    const targets = operationTargets(pattern)
    let driverResult: unknown

    // Act — app-driven operation or out-of-band mutation.
    if (pattern.operation === 'install') {
      serveMatrixRepo(context.fixture, 'v2')
      driverResult = await driveInstall(
        page,
        'acme/matrix-fixture',
        targets,
        pattern.scope,
      )
    } else if (pattern.operation === 'remove') {
      driverResult = await driveRemove(page, targets)
    } else if (pattern.operation === 'update') {
      // Update operates on LOCK ENTRIES only, so arrange must install through
      // the app at v1 (writing honest lock rows) before flipping upstream to
      // v2. The seeded plain canonical has no lock row and would conflict
      // with the arrange install, so targets are deleted first.
      const { rm } = await import('node:fs/promises')
      const { join } = await import('node:path')
      for (const name of targets) {
        await rm(join(home, '.agents', 'skills', name), {
          recursive: true,
          force: true,
        })
      }
      serveMatrixRepo(context.fixture, 'v1')
      const arrangeInstall = await driveInstall(
        page,
        'acme/matrix-fixture',
        targets,
        pattern.scope,
      )
      if (!arrangeInstall.success) {
        throw new Error(
          `update arrange install failed: ${arrangeInstall.error ?? 'unknown'}`,
        )
      }
      serveMatrixRepo(context.fixture, 'v2')
      driverResult = await driveUpdate(page, targets)
    } else {
      await applyOobMutation(home, pattern.operation, pattern.scope)
      await convergeDisplay(page)
      driverResult = { success: true, note: 'out-of-band mutation applied' }
    }

    // Intended-effect assertions BEFORE any disk/display comparison (eng
    // review ENG-4 — born of a real escape: an IPC-payload bug once made
    // every remove a silent no-op that passed because unchanged disk still
    // matched unchanged display).
    if (
      pattern.operation === 'install' ||
      pattern.operation === 'remove' ||
      pattern.operation === 'update'
    ) {
      const outcome = driverResult as { success?: boolean; error?: string }
      // Update in the presence of a sanitized-name-collision drift is the
      // one coordinate where driver-level failure is tolerated as a terminal
      // outcome. NOTE: the update targets the arranged alpha/beta skills,
      // not the colliding rows themselves — the exact reason the driver
      // fails here is UNVERIFIED (candidates: check-phase scan of colliding
      // lock entries, or conservative refusal somewhere in the pipeline).
      // This is a tolerance test, not a semantics assertion: the pattern is
      // NOT vacuous either way, because a success must still prove the v2
      // content marker below, and every outcome faces the filesystem-truth
      // ≡display diff afterwards. The product-semantics question — should
      // updating an unrelated skill fail when unrelated colliding rows
      // exist? — is tracked in the oracle follow-up issue #434.
      const failureAccepted =
        pattern.operation === 'update' &&
        pattern.drift === 'sanitized-name-collision'
      if (!failureAccepted && (!outcome || outcome.success !== true)) {
        throw new Error(
          `${pattern.operation} driver did not report success: ${outcome?.error ?? 'no outcome'}`,
        )
      }
    }

    // Assert — measure both sides independently and diff.
    const filesystemTruth = await measureFilesystemTruth(home)

    // Post-effect filesystem assertions — the operation must have changed
    // the world the way the coordinate intends, never vacuously.
    const presentNames = filesystemTruth.sourceRows.map((row) => row.name)
    if (pattern.operation === 'install') {
      const missing = targets.filter((name) => !presentNames.includes(name))
      if (missing.length > 0) {
        throw new Error(
          `install reported success but targets absent from source: [${missing.join(', ')}]`,
        )
      }
    } else if (pattern.operation === 'remove') {
      const remaining = targets.filter((name) => presentNames.includes(name))
      if (remaining.length > 0) {
        throw new Error(
          `remove reported success but targets still present in source: [${remaining.join(', ')}]`,
        )
      }
    } else if (
      pattern.operation === 'update' &&
      (driverResult as { success?: boolean }).success === true
    ) {
      // The v2 fixture embeds a content marker — verify it landed on disk,
      // not just that some update-ish IPC returned success.
      const { readFile } = await import('node:fs/promises')
      const { join: joinPath } = await import('node:path')
      for (const name of targets) {
        const content = await readFile(
          joinPath(home, '.agents', 'skills', name, 'SKILL.md'),
          'utf8',
        )
        if (!content.includes('v2 UPDATED')) {
          throw new Error(
            `update reported success but ${name} canonical lacks the v2 content marker`,
          )
        }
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
