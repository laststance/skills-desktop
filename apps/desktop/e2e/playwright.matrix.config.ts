import { resolve } from 'node:path'

import { defineConfig } from '@playwright/test'

const e2eRoot = __dirname

/**
 * QA-matrix lane — ADR-0003's endgame gate. Hermetic: every worker boots its
 * own loopback GitHub fixture server and bare fixture HOME; nothing touches
 * the real HOME, real GitHub, or the committed azure snapshot.
 *
 * Worker count is deliberately conservative until the P6 benchmark measures
 * boot+pattern timings at 1/2/4 workers on the maintainer machine.
 */
export default defineConfig({
  testDir: resolve(e2eRoot, 'spec-matrix'),
  testMatch: '**/*.e2e.ts',
  fullyParallel: true,
  workers: process.env.MATRIX_WORKERS ? Number(process.env.MATRIX_WORKERS) : 2,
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
