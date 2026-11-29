/**
 * Operation drivers and display-convergence machinery for the QA matrix.
 *
 * App-driven operations go through the real preload IPC surface — the same
 * typed bridge the UI controls invoke — followed by convergence through the
 * production `refreshAllData` fan-out exposed as `window.__e2eRefreshAll`
 * in E2E builds. Convergence detection is stabilization-based rather than
 * coupled to slice internals: the display projection must be byte-identical
 * across a quiet window before truth assertion runs (eng review ENG-5).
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

/** Signature of the display projection used for stabilization detection. */
async function displaySignature(page: Page): Promise<string> {
  return page.evaluate(() => {
    const store = window.__store__ ?? window.__store
    if (!store) return 'no-store'
    const state = store.getState() as {
      skills?: { items?: Array<{ name: string; symlinks?: unknown[] }> }
      agents?: { items?: Array<{ id: string; skillCount?: number }> }
      ui?: { sourceStats?: { skillCount?: number } | null }
    }
    return JSON.stringify({
      names: state.skills?.items?.map((skill) => skill.name),
      links: state.skills?.items?.map((skill) => skill.symlinks?.length ?? -1),
      counts: state.agents?.items?.map((agent) => agent.skillCount ?? -1),
      source: state.ui?.sourceStats?.skillCount ?? null,
    })
  })
}

/**
 * Trigger the production refresh fan-out and wait until the display
 * projection is stable: identical signatures across `quietPolls`
 * consecutive 100ms polls, bounded by `timeoutMs`.
 *
 * @throws Error naming the last observed signature when the deadline passes.
 */
export async function convergeDisplay(
  page: Page,
  { timeoutMs = 10_000, quietPolls = 3 } = {},
): Promise<void> {
  await page.evaluate(() => {
    const refresh = (window as unknown as { __e2eRefreshAll?: () => void })
      .__e2eRefreshAll
    if (!refresh) {
      throw new Error(
        'window.__e2eRefreshAll is not exposed — build with E2E_BUILD=1',
      )
    }
    refresh()
  })
  const startedAt = Date.now()
  let lastSignature = await displaySignature(page)
  let quiet = 0
  while (Date.now() - startedAt < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 100))
    const signature = await displaySignature(page)
    if (signature === lastSignature) {
      quiet += 1
      // Minimum-elapsed guard against the stale-pass race: refreshAllData is
      // fire-and-forget, so three identical 100ms polls can complete before
      // the first IPC roundtrip lands. 500ms covers realistic roundtrips;
      // anything slower still resolves through the change-detection path.
      if (quiet >= quietPolls && Date.now() - startedAt >= 500) return
    } else {
      quiet = 0
      lastSignature = signature
    }
  }
  throw new Error(
    `display did not converge within ${timeoutMs}ms; last signature: ${lastSignature}`,
  )
}

// ── App-driven operations ────────────────────────────────────────────────

export interface DriveResult {
  success: boolean
  error?: string
}

/**
 * Install fixture skills through the production install IPC.
 *
 * @param repo - fixture owner/repo served by the worker's fixture server.
 * @param skills - skill names inside the repo (single or multi cardinality).
 */
export async function driveInstall(
  page: Page,
  repo: string,
  skills: string[],
  scope: Scope,
): Promise<DriveResult> {
  const result: DriveResult = await page.evaluate(
    async ({ repoArg, skillsArg, scopeArg }) => {
      try {
        const agentIds =
          scopeArg === 'universal'
            ? ['codex', 'cursor']
            : (['claude-code'] as string[])
        // Scope decides placement semantics: universal installs into the
        // shared ~/.agents/skills source with symlinks; per-agent installs
        // non-globally so the skill lives in the agent's own directory.
        const outcome = await window.electron.skillsCli.install({
          repo: repoArg,
          global: scopeArg === 'universal',
          agents: agentIds,
          skills: skillsArg,
        })
        return { success: outcome.success !== false }
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        }
      }
    },
    { repoArg: repo, skillsArg: skills, scopeArg: scope },
  )
  await convergeDisplay(page)
  return result
}

/** Remove skills through the production batch-delete IPC. */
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

/**
 * Update skills through the production two-phase update IPC: dry-run check
 * then apply — the same sequence SkillUpdatesControl drives.
 */
export async function driveUpdate(
  page: Page,
  skillNames: string[],
): Promise<DriveResult> {
  const result: DriveResult = await page.evaluate(async (names) => {
    try {
      const operationId = `matrix-${Date.now()}`
      await window.electron.skillsCli.checkUpdates({ operationId })
      const outcome = (await window.electron.skillsCli.applyUpdates({
        skills: names,
        operationId: `${operationId}-apply`,
      })) as {
        success?: boolean
        userMessage?: string
        results?: Array<{ skillName?: string; status?: string; error?: string }>
      }
      // SkillUpdateOutcome carries failures in userMessage/results, not an
      // `error` field — surface them so a failing pattern names the cause.
      const failed = (outcome.results ?? []).filter(
        (r) => r.status === 'failed' || r.status === 'error',
      )
      const detail =
        outcome.userMessage ??
        failed.map((r) => `${r.skillName}: ${r.error ?? r.status}`).join('; ')
      return {
        success: outcome.success !== false,
        error: outcome.success === false ? detail : undefined,
      }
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
