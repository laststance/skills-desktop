import { resolve } from 'node:path'

import { defineConfig } from '@playwright/test'

const e2eRoot = __dirname

/**
 * QA-matrix lane — ADR-0003's endgame gate. Hermetic: every worker boots its
 * own loopback GitHub fixture server and bare fixture HOME; nothing touches
 * the real HOME, real GitHub, or the committed azure snapshot.
 *
 * Worker count: benchmarked on the maintainer machine (M-series) over a
 * 125-execution shard — 1 worker 1.9m / 2 workers 1.1m / 4 workers 42.7s,
 * green at every level. 4 is the default; MATRIX_WORKERS overrides.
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
