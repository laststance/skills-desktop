/**
 * Matrix worker launch plumbing: one bare fixture HOME (never the snapshot,
 * never hardlinked) and userData OUTSIDE the HOME so in-place reseeding cannot
 * destroy app state.
 *
 * `XDG_STATE_HOME` is emptied because the app inherits this process's
 * environment: an operator's own value would point the app at the real skill
 * lock. An empty string is falsy in the production reader, so the lock path
 * falls back to the fixture HOME.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ElectronApplication, Page } from '@playwright/test'

import { launchIsolatedElectron } from '../../fixtures/electron-app'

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
  const app = await launchIsolatedElectron(home, {
    E2E_USERDATA_DIR: userData,
    XDG_STATE_HOME: '',
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return {
    app,
    page,
    home,
    userData,
    cleanup: async (): Promise<void> => {
      await app.close().catch(() => undefined)
      await rm(home, { recursive: true, force: true }).catch(() => undefined)
      await rm(userData, { recursive: true, force: true }).catch(
        () => undefined,
      )
    },
  }
}
