/**
 * Failure reporting for the QA matrix.
 *
 * The devex review's core demand: a failing pattern's FIRST output line is
 * the discrepancy in `<op> | <surface> | fs=<x> redux=<y>` form, followed by
 * a copy-pasteable single-pattern replay command and a per-pattern artifact
 * directory captured BEFORE teardown destroys the evidence.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { MatrixPattern } from './enumerate'
import type { TruthDiscrepancy } from './truth'

/** Root for matrix artifacts; gitignored test output. */
export function matrixArtifactRoot(): string {
  return join(process.cwd(), 'e2e', 'matrix-artifacts')
}

/** Copy-pasteable replay command for one pattern id (devex review DEVEX-1). */
export function replayCommand(executionId: string): string {
  return `MATRIX_PATTERN="${executionId}" pnpm test:e2e:matrix`
}

/** Sanitize an execution id into a filesystem-safe artifact directory name. */
export function artifactDirName(executionId: string): string {
  return executionId.replace(/[^a-zA-Z0-9._-]+/g, '_')
}

/**
 * Persist per-pattern evidence: the discrepancy list, the full filesystem
 * and display snapshots, plus runner context. Called BEFORE any teardown so
 * the evidence survives fixture cleanup.
 *
 * @returns the artifact directory path for the failure line.
 */
export async function writePatternArtifacts(
  executionId: string,
  payload: {
    pattern: MatrixPattern
    discrepancies: TruthDiscrepancy[]
    filesystemTruth: unknown
    displayTruth: unknown
    driverResult?: unknown
    notes?: string[]
  },
): Promise<string> {
  const dir = join(matrixArtifactRoot(), artifactDirName(executionId))
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, 'discrepancies.json'),
    JSON.stringify(
      {
        executionId,
        pattern: payload.pattern,
        discrepancies: payload.discrepancies,
        driverResult: payload.driverResult ?? null,
        notes: payload.notes ?? [],
      },
      null,
      2,
    ),
  )
  await writeFile(
    join(dir, 'filesystem-truth.json'),
    JSON.stringify(payload.filesystemTruth, null, 2),
  )
  await writeFile(
    join(dir, 'display-truth.json'),
    JSON.stringify(payload.displayTruth, null, 2),
  )
  return dir
}

/**
 * Format the failure's first line: discrepancy summary, then the replay
 * command and artifact path — everything a maintainer needs before reading
 * any other output.
 */
export function formatFailureLine(
  executionId: string,
  discrepancies: TruthDiscrepancy[],
  artifactDir: string,
): string {
  const first = discrepancies[0]
  const head = first
    ? `${executionId} | ${first.summary}`
    : `${executionId} | driver-or-convergence failure`
  const surfaces = discrepancies
    .map((d) => `${d.surface}: ${d.detail}`)
    .join('; ')
  return [
    head,
    `details: ${surfaces || 'see driver result in artifacts'}`,
    `replay: ${replayCommand(executionId)}`,
    `artifacts: ${artifactDir}`,
  ].join('\n')
}
