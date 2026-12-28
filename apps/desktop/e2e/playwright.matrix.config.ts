import { resolve } from 'node:path'

import { defineConfig } from '@playwright/test'

const e2eRoot = __dirname

/**
 * QA-matrix lane — ADR-0003's endgame gate. Hermetic: every worker boots its
 * own bare fixture HOME; nothing touches the real HOME or the committed azure
 * snapshot, and no operation needs the network.
 *
 * Worker count: 4 workers run all 1000 executions in about 30 seconds on an
 * M-series Mac. CI sets MATRIX_WORKERS=2 for its 3-core runner.
 */
export default defineConfig({
  testDir: resolve(e2eRoot, 'spec-matrix'),
  testMatch: '**/*.e2e.ts',
  fullyParallel: true,
  workers: process.env.MATRIX_WORKERS ? Number(process.env.MATRIX_WORKERS) : 4,
  retries: 0,
  timeout: 300_000,
  expect: { timeout: 10_000 },
  outputDir: resolve(e2eRoot, 'matrix-results'),
  reporter: 'list',
  use: {
    trace: 'off',
    video: 'off',
  },
})
