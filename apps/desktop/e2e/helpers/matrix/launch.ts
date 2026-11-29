/**
 * Matrix worker launch plumbing: one bare fixture HOME (never the snapshot,
 * never hardlinked), userData OUTSIDE the HOME so in-place reseeding cannot
 * destroy app state, a worker-local fixture server, and the environment
 * contract that keeps every byte hermetic.
 *
 * Token hygiene (eng review ENG-2): inherited GitHub credentials are
 * explicitly emptied — empty strings are falsy in the production readers —
 * so an operator's real token can never authenticate a fixture request or,
 * worse, a leaked egress. `XDG_STATE_HOME` is emptied the same way so the
 * lock file resolution falls back to the fixture HOME.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ElectronApplication, Page } from '@playwright/test'

import { launchIsolatedElectron } from '../../fixtures/electron-app'

import {
  startMatrixFixtureServer,
  type MatrixFixtureServer,
} from './fixture-server'

export interface MatrixWorker {
  app: ElectronApplication
  page: Page
  home: string
  userData: string
  fixture: MatrixFixtureServer
  cleanup: () => Promise<void>
}

/**
 * Boot one matrix worker: fixture server, bare home, Electron with the
 * hermetic env contract. Caller owns `cleanup()`.
 */
export async function startMatrixWorker(): Promise<MatrixWorker> {
  const fixture = await startMatrixFixtureServer()
  const home = await mkdtemp(join(tmpdir(), 'matrix-home-'))
  const userData = await mkdtemp(join(tmpdir(), 'matrix-userdata-'))
  const app = await launchIsolatedElectron(home, {
    E2E_USERDATA_DIR: userData,
    SKILLS_MANAGER_GITHUB_API_URL: fixture.baseUrl,
    SKILLS_MANAGER_CODELOAD_URL: fixture.baseUrl,
    SKILLS_API_URL: fixture.baseUrl,
    GH_TOKEN: '',
    GITHUB_TOKEN: '',
    XDG_STATE_HOME: '',
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return {
    app,
    page,
    home,
    userData,
    fixture,
    cleanup: async (): Promise<void> => {
      await app.close().catch(() => undefined)
      await fixture.close().catch(() => undefined)
      await rm(home, { recursive: true, force: true }).catch(() => undefined)
      await rm(userData, { recursive: true, force: true }).catch(
        () => undefined,
      )
    },
  }
}
