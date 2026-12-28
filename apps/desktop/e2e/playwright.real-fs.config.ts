import { resolve } from 'node:path'

import { defineConfig } from '@playwright/test'

const e2eRoot = __dirname

export default defineConfig({
  // Separate from `spec/` because this lane seeds its own HOME and so needs no
  // snapshot from global-setup.
  testDir: resolve(e2eRoot, 'spec-real'),
  testMatch: '**/*.e2e.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 10_000 },
  outputDir: resolve(e2eRoot, 'test-results-real-fs'),
  reporter: 'list',
  use: {
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
  },
})
