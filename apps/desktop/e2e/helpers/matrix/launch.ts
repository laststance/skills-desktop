/**
 * Matrix worker launch plumbing: one bare fixture HOME (never the snapshot,
 * never hardlinked) and userData OUTSIDE the HOME so in-place reseeding cannot
 * destroy app state.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ElectronApplication, Page } from '@playwright/test'

import { launchIsolatedElectron } from '../../fixtures/electron-app'

import { waitForScansToEnd } from './drive'

export interface MatrixWorker {
  app: ElectronApplication
  page: Page
  home: string
  userData: string
  cleanup: () => Promise<void>
}

/**
 * Boot one matrix worker: a bare fixture HOME, a separate userData directory,
 * and Electron pointed at both. Runs once per matrix chunk; the caller owns
 * `cleanup()`.
 * @returns the running app, its first window, both directories, and `cleanup`.
 * @example
 * const worker = await startMatrixWorker()
 * try { await executePattern(worker.page, worker.home, pattern, pattern.id) }
 * finally { await worker.cleanup() }
 */
export async function startMatrixWorker(): Promise<MatrixWorker> {
  const home = await mkdtemp(join(tmpdir(), 'matrix-home-'))
  const userData = await mkdtemp(join(tmpdir(), 'matrix-userdata-'))
  let app: ElectronApplication | undefined
  const cleanup = async (): Promise<void> => {
    await app?.close().catch(() => undefined)
    for (const folder of [home, userData]) {
      await rm(folder, { recursive: true, force: true }).catch(() => undefined)
    }
  }
  try {
    app = await launchIsolatedElectron(home, { E2E_USERDATA_DIR: userData })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await waitForScansToEnd(page)
    return { app, page, home, userData, cleanup }
  } catch (error) {
    // The caller never gets `cleanup` when the launch fails.
    await cleanup()
    throw error
  }
}
