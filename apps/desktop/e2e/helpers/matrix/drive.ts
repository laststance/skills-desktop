/**
 * Operation drivers and display-convergence machinery for the QA matrix.
 *
 * `remove`, the app-driven operation, goes through the real preload IPC surface
 * — the same typed bridge the UI controls invoke — then converges through the
 * production `refreshAllData` fan-out exposed as `window.__e2eRefreshAll`
 * in E2E builds. Truth is asserted only after the loading flags of that refresh
 * have cleared: a display that merely looks stable can still be the old one.
 *
 * Out-of-band mutations are pure filesystem operations. The app has NO
 * skills-directory watcher, so the documented promise is correctness after
 * explicit refresh — exactly what the matrix then triggers and asserts.
 */

import { cp, mkdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { Page } from '@playwright/test'

import type { OobMutation, Scope } from './enumerate'
import { agentsForScope, skillMdText, SOURCE_REL } from './seed'

/**
 * Wait until no scan is running and the agents are loaded, which a bare HOME
 * reaches too. {@link convergeDisplay} calls it after each refresh, and the
 * launch calls it once: the first refresh would otherwise take the end of the
 * app's own start-up scan for its own.
 * @param page - Renderer page of the running matrix app.
 * @throws Error when a scan does not finish in time.
 * @example await waitForScansToEnd(page)
 */
export async function waitForScansToEnd(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const state = window.__store__?.getState() as
        | {
            skills: { loading: boolean }
            agents: { loading: boolean; items: unknown[] }
            ui: { isRefreshing: boolean }
          }
        | undefined
      return (
        state !== undefined &&
        state.agents.items.length > 0 &&
        !state.skills.loading &&
        !state.agents.loading &&
        !state.ui.isRefreshing
      )
    },
    undefined,
    { timeout: 10_000, polling: 25 },
  )
}

/**
 * Trigger the production refresh and wait until every part of it has landed.
 *
 * The three thunks set their loading flags in the same tick as the dispatch, so
 * cleared flags after the call mean that this refresh finished. The stale record
 * scan has no flag; {@link readStaleLockNames} asks the main process instead.
 * @param page - Renderer page of the running matrix app.
 * @throws Error when the refresh does not finish in time.
 * @example await convergeDisplay(page)
 */
export async function convergeDisplay(page: Page): Promise<void> {
  await page.evaluate(() => {
    if (!window.__e2eRefreshAll) {
      throw new Error(
        'window.__e2eRefreshAll is not exposed — build with E2E_BUILD=1',
      )
    }
    window.__e2eRefreshAll()
  })
  await waitForScansToEnd(page)
}

/**
 * Ask the app which lock records it calls stale, as the dashboard does. The scan
 * first writes removals that are still queued, so read the disk after it.
 * @returns Sorted record names, or null when the app cannot compare.
 * @example await readStaleLockNames(page) // => ['stale-ghost']
 */
export async function readStaleLockNames(page: Page): Promise<string[] | null> {
  return page.evaluate(async () => {
    const scan = await window.electron.skills.scanStaleLockEntries()
    return scan.status === 'ok' ? [...scan.names].sort() : null
  })
}

// ── App-driven operations ────────────────────────────────────────────────

export interface DriveResult {
  success: boolean
  error?: string
}

/**
 * Remove skills through the production batch-delete IPC.
 *
 * The delete schema requires reviewed items — skillName + canonical path +
 * scan-time filesystem identity — exactly as the production delete flow
 * builds them from Redux rows. The driver therefore reads the store rows
 * inside the page (the same data the UI selection would carry) instead of
 * fabricating identities test-side. An earlier draft sent bare names, IPC
 * validation rejected every delete, and remove patterns passed vacuously
 * because the unchanged display still matched the unchanged disk — the
 * intended-effect assertions in executePattern exist because of that bug.
 */
export async function driveRemove(
  page: Page,
  skillNames: string[],
): Promise<DriveResult> {
  const result: DriveResult = await page.evaluate(async (names) => {
    try {
      const store = (
        window as unknown as {
          __store__?: {
            getState: () => {
              skills: {
                items: Array<{
                  name: string
                  path: string
                  filesystemIdentity?: unknown
                }>
              }
            }
          }
        }
      ).__store__
      if (!store) return { success: false, error: 'window.__store__ missing' }
      const rows = store.getState().skills.items
      const items = []
      for (const name of names) {
        const row = rows.find((r) => r.name === name)
        if (!row) {
          return { success: false, error: `no store row for target "${name}"` }
        }
        if (!row.filesystemIdentity) {
          return {
            success: false,
            error: `store row "${name}" lacks filesystemIdentity`,
          }
        }
        items.push({
          skillName: row.name,
          skillPath: row.path,
          filesystemIdentity: row.filesystemIdentity,
        })
      }
      // BulkDeleteResult has no top-level success flag — synthesize it from
      // per-item outcomes ('deleted'/'orphan-cleared' count as success).
      const outcome = (await window.electron.skills.deleteSkills({
        items,
      } as never)) as {
        items?: Array<{
          skillName: string
          outcome: string
          error?: { message?: string }
        }>
      }
      const failures = (outcome.items ?? []).filter(
        (item) =>
          item.outcome !== 'deleted' && item.outcome !== 'orphan-cleared',
      )
      if (failures.length > 0) {
        return {
          success: false,
          error: failures
            .map(
              (f) => `${f.skillName}: ${f.outcome} ${f.error?.message ?? ''}`,
            )
            .join('; '),
        }
      }
      return { success: true }
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }, skillNames)
  await convergeDisplay(page)
  return result
}

// ── Out-of-band mutations ────────────────────────────────────────────────

/**
 * Apply one out-of-band filesystem mutation behind the app's back.
 *
 * Pure filesystem work — the app only learns about it through the explicit
 * refresh the matrix triggers afterwards (there is no fs watcher).
 */
export async function applyOobMutation(
  home: string,
  mutation: OobMutation,
  scope: Scope,
): Promise<void> {
  const source = join(home, SOURCE_REL)
  const [firstAgent] = agentsForScope(scope)
  const agentSkills = join(home, firstAgent, 'skills')
  switch (mutation) {
    case 'copy-skill': {
      // Copy canonical alpha to a new sibling name, exactly as a user
      // duplicating a skill directory in Finder would.
      await cp(join(source, 'alpha'), join(source, 'alpha-copy'), {
        recursive: true,
      })
      return
    }
    case 'rename-skill': {
      await rename(join(source, 'alpha'), join(source, 'alpha-renamed'))
      return
    }
    case 'edit-content': {
      await writeFile(
        join(source, 'alpha', 'SKILL.md'),
        skillMdText('alpha', 'edited out of band'),
      )
      return
    }
    case 'break-symlink': {
      // Point the agent's alpha link at a nonexistent target.
      const linkPath = join(agentSkills, 'alpha')
      await rm(linkPath, { force: true })
      await symlink(join(source, 'alpha-nonexistent'), linkPath)
      return
    }
    case 'delete-canonical': {
      await rm(join(source, 'alpha'), { recursive: true, force: true })
      return
    }
    case 'inject-foreign': {
      const foreign = join(source, 'injected-folder')
      await mkdir(foreign, { recursive: true })
      await writeFile(join(foreign, 'notes.txt'), 'not a skill')
      return
    }
  }
}
