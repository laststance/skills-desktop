import type { Page } from '@playwright/test'

/**
 * Action type that the `skillsSlice` `fetchAll` thunk dispatches on success.
 *
 * Kept in the Playwright helper because `helpers/*` runs in Node and cannot
 * import the renderer bundle; one literal keeps thunk renames grep-able.
 *
 * @see refreshSkillsState for the consumer.
 */
const SKILLS_FETCH_ALL_FULFILLED_TYPE = 'skills/fetchAll/fulfilled'

/** Same as {@link SKILLS_FETCH_ALL_FULFILLED_TYPE}, for the protection slice. */
const PROTECTION_CHECK_FULFILLED_TYPE = 'protection/check/fulfilled'

/** Same as {@link SKILLS_FETCH_ALL_FULFILLED_TYPE}, for the agents slice. */
const AGENTS_FETCH_ALL_FULFILLED_TYPE = 'agents/fetchAll/fulfilled'

/**
 * E2E specs read renderer state snapshots and run selectors in Node without dynamic code evaluation.
 * @param page - The Electron renderer page built with E2E store access.
 * @param selector - The pure selector applied to the serialized Redux snapshot.
 * @param args - Optional input passed to the selector.
 * @returns The selected value; throws with selector context on failure.
 * @example
 * const agentId = await getStoreState(page, (state: any) => state.ui.selectedAgentId)
 * @example
 * const present = await getStoreState(
 *   page,
 *   (state, name) => {
 *     const root = state as { skills: { items: Array<{ name: string }> } }
 *     return root.skills.items.some((s) => s.name === name)
 *   },
 *   skillName,
 * )
 */
export async function getStoreState<T, A = undefined>(
  page: Page,
  selector: (state: unknown, args: A) => T,
  args?: A,
): Promise<T> {
  const state: unknown = await page.evaluate(() => {
    const store = window.__store__ ?? window.__store
    // A missing store means the app was built without the E2E harness.
    if (!store) {
      throw new Error(
        'window.__store__ is not exposed. Did you build with E2E_BUILD=1?',
      )
    }
    return store.getState()
  })

  try {
    return selector(state, args as A)
  } catch (selectorError) {
    // Keep selector context in assertion failures after crossing the browser boundary.
    const errorMessage =
      selectorError instanceof Error
        ? selectorError.message
        : String(selectorError)
    throw new Error(
      `getStoreState selector threw: ${errorMessage}\nselector source:\n${selector.toString()}`,
    )
  }
}

/**
 * Read the refreshed symlink status for `skillName` against `agentId` directly
 * from the renderer store. Used by IPC specs after `refreshSkillsState` to
 * confirm an IPC-driven mutation (copy / unlink) propagated correctly.
 *
 * Returns `undefined` when the skill is not present in the store OR the agent
 * has no symlink entry — both shapes are legitimate inputs depending on test
 * setup, so the caller should compare against the expected literal
 * (`'valid' | 'broken' | 'missing' | undefined`) rather than `?.toBe('valid')`.
 *
 * Pass `skillName` and `agentId` as explicit `evaluate` arguments because
 * this callback runs in the renderer and cannot capture Node variables.
 *
 * @example
 * const status = await getRefreshedSymlinkStatus(appWindow, 'azure-ai', 'cursor')
 * expect(status).toBe('valid')
 */
export async function getRefreshedSymlinkStatus(
  page: Page,
  skillName: string,
  agentId: string,
): Promise<string | undefined> {
  return page.evaluate(
    ({ skillNameLiteral, agentIdLiteral }) => {
      const store = window.__store__ ?? window.__store
      const state = store?.getState() as
        | {
            skills?: {
              items?: Array<{
                name: string
                symlinks?: Array<{ agentId: string; status: string }>
              }>
            }
          }
        | undefined
      const skill = state?.skills?.items?.find(
        (item) => item.name === skillNameLiteral,
      )
      return skill?.symlinks?.find(
        (symlink) => symlink.agentId === agentIdLiteral,
      )?.status
    },
    { skillNameLiteral: skillName, agentIdLiteral: agentId },
  )
}

/**
 * Wait until the renderer's initial filesystem scan has populated both
 * `skills.items` and `agents.items`. The fetchSkills + fetchAgents thunks
 * fire on mount, but assertions against the store race the empty initial
 * state until both lists are non-empty.
 *
 * Why 10s and not less?
 *   - Local dev p50 ≈ 250ms (render boot + 2 IPC roundtrips against an
 *     empty agent dir). p99 ≈ 1s when the snapshot HOME has all 7
 *     azure-* skills × 21 agents to scan.
 *   - GitHub Actions macOS-13 runners under load (4-job matrix concurrent)
 *     show a 3-5× slowdown vs local. Empirical p99 sits around 3-4s.
 *   - 10s leaves 2-3× headroom over measured CI p99 to absorb a slow
 *     cold-start of `RUN_E2E=1 pnpm build` artifacts on a stressed runner.
 *   - Setting `E2E_TIMING=1` exports the actual elapsed millis to a
 *     console line tagged `[e2e:timing] waitForInitialScan=...ms` so a
 *     future operator can re-aggregate p99 from CI logs without touching
 *     call sites. Tighten the default to 5s once a meaningful sample of
 *     measurements (≥50 successful CI runs) confirms p99 <2s.
 *   - Tightening below 5s would buy ~3s of saved time on a SUITE-wide
 *     timeout that almost never fires; any savings are dwarfed by the
 *     suite-level Playwright timeout. Premature tightening would
 *     re-introduce flake on first slow CI runner without operational
 *     benefit.
 *
 * @example
 * await waitForInitialScan(appWindow)
 * @example
 * // Measurement run, evidence for future tightening
 * E2E_TIMING=1 pnpm test:e2e
 */
export async function waitForInitialScan(
  page: Page,
  timeoutMs = 10_000,
): Promise<void> {
  const startedAt = Date.now()
  await page.waitForFunction(
    () => {
      const store = window.__store__ ?? window.__store
      if (!store) return false
      const state = store.getState() as {
        skills?: { items?: unknown[] }
        agents?: { items?: unknown[] }
      }
      return Boolean(state.skills?.items?.length && state.agents?.items?.length)
    },
    undefined,
    { timeout: timeoutMs },
  )
  // `E2E_TIMING=1` opt-in keeps the default test output unchanged while
  // letting CI runs export per-call latency for offline p99 analysis.
  // Logging only on opt-in avoids polluting failure-mode triage where
  // every console line costs reading time.
  if (process.env['E2E_TIMING'] === '1') {
    const elapsedMs = Date.now() - startedAt
    console.log(`[e2e:timing] waitForInitialScan=${elapsedMs}ms`)
  }
}

/**
 * Wait until the renderer's sync flow is settled — `state.ui.isSyncing`
 * has returned to `false` AND the relevant outcome slice is populated.
 *
 * Why a single helper with a discriminator instead of two functions: a
 * naive `isSyncing === false` poll resolves immediately because the slice
 * starts at `false` BEFORE the trigger ever fires (`fetchSyncPreview`
 * pending/`executeSyncAction` pending flip it to `true`). The race
 * window is tens of milliseconds in tests, so polling on the OUTCOME
 * (`syncPreview` for the preview phase, `syncResult` for the execute
 * phase) is the unambiguous signal.
 *
 * Both phases share the same slice flag, so a single helper with the
 * `expects` discriminator avoids duplication while keeping the failure
 * message specific to the phase under test ("expected syncResult, found
 * null after 10s" pinpoints the failed assertion better than a generic
 * "isSyncing" timeout).
 *
 * @param page - The Playwright page
 * @param expects - Which slice to wait for. `'preview'` for
 *                  `fetchSyncPreview`, `'result'` for `executeSyncAction`
 * @param timeoutMs - Poll timeout (default 10s, matches `waitForInitialScan`)
 * @example
 * await dispatchPreview(appWindow)
 * await waitForSyncSettled(appWindow, 'preview')
 * @example
 * await clickDialogSync(appWindow)
 * await waitForSyncSettled(appWindow, 'result')
 */
export async function waitForSyncSettled(
  page: Page,
  expects: 'preview' | 'result' = 'preview',
  timeoutMs = 10_000,
): Promise<void> {
  await page.waitForFunction(
    (expectsLiteral) => {
      const store = window.__store__ ?? window.__store
      if (!store) return false
      const state = store.getState() as {
        ui?: {
          syncPreview?: unknown
          syncResult?: unknown
          isSyncing?: boolean
        }
      }
      if (state.ui?.isSyncing !== false) return false
      if (expectsLiteral === 'preview') return Boolean(state.ui?.syncPreview)
      return Boolean(state.ui?.syncResult)
    },
    expects,
    { timeout: timeoutMs },
  )
}

/**
 * Wait until `state.skills.selectedSkillNames.length === count`. Useful after
 * agent switches that should clear selection (regression 2f05684).
 *
 * @example
 * await waitForSelectionCount(appWindow, 0)
 */
export async function waitForSelectionCount(
  page: Page,
  count: number,
  timeoutMs = 5_000,
): Promise<void> {
  await page.waitForFunction(
    (expected) => {
      const store = window.__store__ ?? window.__store
      if (!store) return false
      const state = store.getState() as {
        skills?: { selectedSkillNames?: unknown[] }
      }
      return state.skills?.selectedSkillNames?.length === expected
    },
    count,
    { timeout: timeoutMs },
  )
}

/**
 * Synchronously read `state.skills.selectedSkillNames.length`. Pair with
 * `waitForSelectionCount` when the assertion is *stability* (the listener
 * should NOT have cleared) rather than eventual consistency.
 *
 * @example
 * expect(await getSelectionCount(appWindow)).toBe(1)
 */
export async function getSelectionCount(page: Page): Promise<number> {
  return getStoreState(page, (state) => {
    const root = state as { skills: { selectedSkillNames: string[] } }
    return root.skills.selectedSkillNames.length
  })
}

/**
 * Dispatch a Redux action against the renderer store. Throws when the store
 * is not exposed, mirroring `getStoreState`'s contract — a test against a
 * non-E2E build should fail loud, not silently no-op.
 *
 * @param action - Plain serializable action; thunks are not supported
 *                 (use `evaluate` directly when you need lifecycle dispatch).
 *
 * @example
 * await dispatchAction(appWindow, { type: 'skills/toggleSelection', payload: 'azure-ai' })
 * @example
 * await dispatchAction(appWindow, {
 *   type: 'ui/fetchSyncPreview/pending',
 *   meta: { requestId: 'e2e-x', requestStatus: 'pending' },
 * })
 */
export async function dispatchAction(
  page: Page,
  action: { type: string; payload?: unknown; meta?: Record<string, unknown> },
): Promise<void> {
  await page.evaluate((actionLiteral) => {
    const store = window.__store__ ?? window.__store
    if (!store) {
      throw new Error(
        'window.__store__ is not exposed. Did you build with E2E_BUILD=1?',
      )
    }
    store.dispatch(actionLiteral)
  }, action)
}

/**
 * Snapshot the recorded IPC events. Returns events in chronological order.
 * Throws if `__ipcEvents__` is not exposed (build flag mismatch).
 */
export async function getIpcEvents(
  page: Page,
): Promise<Array<{ channel: string; data: unknown; timestamp: number }>> {
  return page.evaluate(() => {
    if (!window.__ipcEvents__) {
      throw new Error(
        'window.__ipcEvents__ is not exposed. Did you build with E2E_BUILD=1?',
      )
    }
    return window.__ipcEvents__.list()
  })
}

/**
 * Clear the IPC event recorder. Call before triggering a flow you want to
 * assert against. Throws if `__ipcEvents__` is not exposed (build-flag
 * mismatch) — same contract as `getIpcEvents` so a missing recorder fails
 * loud at the call site instead of silently no-op'ing and producing an
 * empty assertion downstream.
 */
export async function clearIpcEvents(page: Page): Promise<void> {
  await page.evaluate(() => {
    if (!window.__ipcEvents__) {
      throw new Error(
        'window.__ipcEvents__ is not exposed. Did you build with E2E_BUILD=1?',
      )
    }
    window.__ipcEvents__.clear()
  })
}

/**
 * Refresh `state.skills.items` from disk. Used after specs that mutate the
 * filesystem via direct IPC calls (bypassing thunks), since the IPC handlers
 * do not push back into the renderer store on their own.
 *
 * Internally calls `skills:getAll` and dispatches a synthetic
 * `SKILLS_FETCH_ALL_FULFILLED_TYPE` action so the slice's existing reducer
 * applies the payload — equivalent in effect to dispatching the `fetchSkills`
 * thunk. The action type literal is centralized at the top of this file so
 * future renames in `skillsSlice` only need to update one place.
 */
export async function refreshSkillsState(page: Page): Promise<void> {
  await page.evaluate(
    async ({ actionType }) => {
      const skills = await window.electron.skills.getAll()
      const store = window.__store__ ?? window.__store
      if (!store) {
        throw new Error(
          'window.__store__ is not exposed. Did you build with E2E_BUILD=1?',
        )
      }
      store.dispatch({
        type: actionType,
        payload: skills,
        meta: { requestId: 'e2e-refresh', requestStatus: 'fulfilled' },
      })
    },
    { actionType: SKILLS_FETCH_ALL_FULFILLED_TYPE },
  )
}

/**
 * Refresh `state.agents.items` from disk. Used after a spec creates an agent
 * folder: the fixture launches the app first, so the scan at launch can miss the
 * folder and leave the agent under "not installed".
 * @param page - The Electron renderer page built with E2E store access.
 * @returns Promise that resolves once the store holds the new scan.
 * @example
 * mkdirSync(join(isolatedHome, '.cursor', 'skills'), { recursive: true })
 * await refreshAgentsState(appWindow)
 */
export async function refreshAgentsState(page: Page): Promise<void> {
  await page.evaluate(
    async ({ actionType }) => {
      const agents = await window.electron.agents.getAll()
      const store = window.__store__ ?? window.__store
      if (!store) {
        throw new Error(
          'window.__store__ is not exposed. Did you build with E2E_BUILD=1?',
        )
      }
      store.dispatch({
        type: actionType,
        payload: agents,
        meta: { requestId: 'e2e-refresh-agents', requestStatus: 'fulfilled' },
      })
    },
    { actionType: AGENTS_FETCH_ALL_FULFILLED_TYPE },
  )
}

/**
 * Protect Local skills on the disk, and show it in the renderer, without walking
 * through the dialog. For specs that need a protected skill as a starting point.
 * @param page - The Electron renderer page built with E2E store access.
 * @param paths - Skill folders inside the isolated HOME.
 * @returns Promise that resolves once the store holds the new state.
 * @example await protectSkills(appWindow, [join(isolatedHome, '.agents/skills/task')])
 */
export async function protectSkills(
  page: Page,
  paths: string[],
): Promise<void> {
  const errors = await page.evaluate(
    async ({ folders, actionType }) => {
      const { items } = await window.electron.protection.protect({
        paths: folders as Parameters<
          typeof window.electron.protection.protect
        >[0]['paths'],
      })
      const store = window.__store__ ?? window.__store
      store?.dispatch({
        type: actionType,
        payload: await window.electron.protection.check(),
        meta: { requestId: 'e2e-protect', requestStatus: 'fulfilled' },
      })
      return items.flatMap(({ error }) => (error ? [error] : []))
    },
    { folders: paths, actionType: PROTECTION_CHECK_FULFILLED_TYPE },
  )
  if (errors.length > 0) throw new Error(errors.join('\n'))
  await refreshSkillsState(page)
}
