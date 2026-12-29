# TODOS

Deferred items captured during planning. Pick up when scope and bandwidth allow.

## Tree view follow-ups (2026-10-24)

### Full filename and file-content search

**What:** Evaluate opt-in filename/content search after the optional Tree view ships.
**Why:** Help developers find a nested file when they do not remember its skill.
**Context:** Autoplan C5 deferred this expansion. Tree initially retains the existing skill-metadata filter; child names do not bypass a filtered parent. Start with measured task failures and a safe indexing budget before changing search scope.
**Pros:** Direct file discovery across skills.
**Cons:** Adds filesystem work, invalidation, privacy boundaries and potentially misleading incomplete results.
**Effort:** L
**Priority:** P3
**Depends on:** Tree adoption evidence; explicit search-scope and bounded-index design.

### Optional repository grouping for Tree view

**What:** Evaluate repository groups above skill roots as an optional presentation.
**Why:** Help users navigate large collections by source when skill names are insufficient.
**Context:** Autoplan C6 deferred this expansion. The proposed initial hierarchy is skill -> relative directory -> previewable file. Preserve agent/source filters, stable root identity and existing bulk target rules if a later grouping mode is justified.
**Pros:** Source-oriented navigation for large collections.
**Cons:** Extra hierarchy and ungrouped-source cases can make common skill lookup slower.
**Effort:** M
**Priority:** P3
**Depends on:** Tree adoption evidence; owner approval of source-group semantics.

## Opacity design review follow-ups (2026-09-05)

### P2. Open Settings should follow theme changes in the main window

**Status:** FIXED.

**Finding:** Switching the main window from Dark to Light leaves an already-open Settings window in Dark until reload. This makes two windows from the same app look inconsistent.

**Fix:** Theme lives in renderer Redux (persisted to localStorage), not in
`settings.json`, so it had no main-process owner to broadcast from. The window
that changes the theme now publishes its resolved `ThemeState` over
`theme:broadcast`; main relays it as `theme:changed` and every window adopts it
with a `syncTheme` action. `syncTheme` is deliberately excluded from the
listener that publishes, so adopting a broadcast never re-publishes and the two
windows cannot bounce state at each other. Covered by
`e2e/spec/settings-window-theme-sync.e2e.ts` (mode switch and accent preset,
both across the two real windows).

**Fixed alongside it:** the OS-appearance ("Auto") subscription and the new
cross-window subscription were both installed from the
`ACTION_HYDRATE_COMPLETE` handler, and the storage middleware does not dispatch
that action when localStorage is still empty. On a first launch neither
subscription existed, so "Auto" silently stopped following macOS Appearance
until the app had been restarted once. Both now install from `store.ts` at
store creation.

**Known ceiling:** a broadcast is a one-shot event, so a window that is mid-load
when another window changes the theme misses it and keeps the palette it read
from localStorage at boot. The window that changed the theme has already
persisted the new state by then, so this only bites if the two overlap within
the few hundred ms before the second window's store evaluates.

### P2. Main-window cards should fit the minimum desktop width

**Status:** Implemented — both resizable panels got a shared 264px pixel floor (`PANEL_MIN_WIDTH_PX` in `shared/constants.ts`, replacing `minSize="20%"` which allowed ~106px drags at the 800px minimum), and the skill-card title row gained an icon tier below a 20rem card width that collapses the `Protected`/`inaccessible`/`orphan`/`unreadable` word badges and the `Add`/`G-Stack` labels to icons (`SkillItem.tsx`; DESIGN.md "Panel resizing" + Lists and Rows). Covers the #347 list-header clip note: the header can no longer be asked to render under its 264px compact tier.

**Finding:** At 800 × 600, skill titles and dashboard metrics crowded within the 264px center/right panels even though the window itself did not overflow.

**List header (#347):** The Installed list header stays on one 36px row down to a 264px center column through its compact tier. The center panel's `minSize="20%"` (`src/renderer/src/App.tsx`) allowed narrower drags (about 106px at the 800px window) where the header's buttons clipped; the pixel floor removes that range entirely.

## List header selection review follow-ups (2026-09-26)

Deferred from the #347 pre-landing review (cycle 3) and its adversarial pass.

### P2. An ineligible row's checkbox should say why it cannot be picked

**Finding:** In agent view a broken, inaccessible, or local row keeps a disabled checkbox. Its accessible name says "{name} is not eligible for bulk selection", but a sighted user gets no tooltip naming the reason, so the dimmed box reads as a glitch.

**Fix direction:** Wrap the disabled box in a tooltip trigger (a span, since a disabled control gets no pointer events) that names the row's reason, the way the master checkbox tooltip names its key.

**Status:** Fixed in this branch (#361) — `getBulkIneligibilityReason` names the cause (protected, local folder, inaccessible, broken link); the wrapping label is the tooltip trigger and the accessible name carries the reason.

### P3. The narrow-tier `+N` indicators read alike

**Finding:** Below the header's 30rem tier, `+N hidden by filter` and `+N not eligible` keep only their numbers (the words go `sr-only`, the `title` keeps the sentence). Side by side, `+2` and `+1` do not say which is which without hovering.

**Fix direction:** Give each indicator a small glyph at the narrow tier (a filter icon for hidden rows, a ban icon for ineligible ones) while the number stays whole.

**Status:** Fixed in this branch (#361) — `SelectionIndicator` takes a `LucideIcon` (Funnel for hidden, Ban for not-eligible) rendered inline in place of the `+` mark below 30rem, so it stays distinct without overlapping the sibling indicator.

### P3. Focus falls to the page after a keyboard-confirmed bulk dialog

**Finding:** Confirming a header Delete or Unlink from the keyboard closes the dialog after the selection has changed, so the primary button that opened it may be gone, and focus lands on `<body>`. Keyboard users then Tab from the top of the window. The same happens on `main` (not a #347 regression).

**Fix direction:** On close, return focus to the master checkbox when the dialog's trigger no longer exists (Radix `onCloseAutoFocus` with a fallback target).

**Status:** Fixed in this branch (#361) — `handleBulkConfirmCloseAutoFocus` preventDefaults and focuses `[data-master-selection-checkbox]` when enabled, else `#main-content`.

### P3. A failed op's error screen counts its ticks as not eligible

**Finding:** When an op other than a refresh rejects (copy, link, unlink, delete, symlink cleanup, undo), `skills.error` is set and `SkillsList` draws only the error text. The listener clears the selection only on `fetchSkills.rejected`, so the ticks stay. `selectBulkSelectableVisibleSkillNames` returns `[]` while the error is set, so the header reads `+N not eligible` over a screen that shows no rows. Every action stays disabled, so nothing runs against those ticks.

**Fix direction:** While `skills.error` is set, have the header drop both indicators (or say the list is unavailable) and keep the ticks, so a successful refresh brings them back with their rows. Clearing the selection on these rejections instead would also drop the ticks a failed bulk op keeps for a retry.

**Status:** Fixed in this branch (#361) — `selectHiddenSelectedCount` and `selectVisibleIneligibleSelectedCount` both return 0 while `skills.error` is set; ticks are preserved for retry.

### P3. `inFlightUnlinkNames` is written but never read

**Finding:** `skillsSlice` fills and clears `inFlightUnlinkNames` around a bulk unlink, and its JSDoc says the row fades while present, but nothing reads it. `selectAnyInFlightRemovalSet`, which `SkillItem` reads to fade rows, is built from the delete names alone despite its name. The same is true on `main`, so this is not a #347 regression.

**Fix direction:** Either add the unlink names to `selectAnyInFlightRemovalSet` so unlinking rows fade the way deleting rows do, or delete the field and its reducer writes.

**Status:** Fixed in this branch (#361) — `selectInFlightUnlinkNames` is exported and unioned into `selectAnyInFlightRemovalSet`, so unlinking rows fade like deleting rows.

## Symlink Health cleanup subagent review follow-ups (2026-05-28)

### P0. Orphan cleanup must not reuse source skill deletion

**Status:** Fixed in this branch.

**Finding:** The Symlink Health dialog currently calls the generic source-delete flow for orphan cleanup. If a source skill is restored between scan and cleanup, or if the reviewed display name does not match the destructive link name, cleanup can delete a live source skill instead of unlinking only dangling agent links.

**Fix direction:** Add an orphan-only main-process IPC path that revalidates selected dangling symlink paths, refuses when source/local copies exist, and only unlinks confirmed orphan agent links.

### P0. Stale-plan guard must compare reviewed cleanup snapshots

**Status:** Fixed in this branch.

**Finding:** The stale-plan check only verifies that selected item IDs still exist. The same ID can later represent a different agent/link path/target, so cleanup can act on rows the user did not review.

**Fix direction:** Compare full selected snapshots against the fresh plan before mutation, and execute from the fresh matched rows.

### P1. Inaccessible symlink targets must not be treated as cleanup-ready broken links

**Status:** Fixed in this branch.

**Finding:** `access()` failures are all classified as `broken`, including `EACCES`, `EPERM`, and `ELOOP`. The cleanup UI can then offer a symlink to a real but inaccessible target for unlinking.

**Fix direction:** Classify only `ENOENT` and `ENOTDIR` as cleanup-eligible broken targets. Represent other access failures as non-cleanup-safe and exclude them from cleanup.

### P1. Relative target resolution must match between scan and destructive cleanup

**Status:** Fixed in this branch.

**Finding:** The scanner resolves relative readlink targets against the physical parent directory, but the orphan sweep in `trashService` still resolves against the logical symlink path parent. Under symlinked parents, scan and cleanup can disagree.

**Fix direction:** Share the physical-parent resolver between scanner and cleanup code and cover it with a real filesystem test.

### P1. Add missing destructive-flow regression tests

**Status:** Fixed in this branch.

**Finding:** Current E2E covers a valid Devin symlink under symlinked `~/.config` and a generic cleanup unlink, but not the combined case: broken Devin symlink under symlinked `~/.config` cleaned through the UI.

**Fix direction:** Add E2E coverage that cleans a broken Devin slot under symlinked `~/.config`, preserves the source skill, preserves the `~/.config` symlink, and removes only the selected agent link.

### P1. Add stale-plan and partial-failure dialog coverage

**Status:** Fixed in this branch.

**Finding:** Stale plan and partial failure branches are destructive-flow guards, but dialog-level tests do not cover them.

**Fix direction:** Add browser/component tests proving stale cleanup does not call destructive IPC, and partial failure keeps failed rows selected with visible row errors.

### P2. Dialog state and accessibility polish

**Status:** Fixed in this branch.

**Finding:** Partial failure renders from the old plan after refresh, scans are not generation-guarded, the close button remains focusable during cleaning, close autofocus can fall through when the trigger disappears, and the live region wraps the whole interactive body.

**Fix direction:** Rebuild error state from fresh plan, guard late scan results, hide/disable the close affordance while cleaning, always prevent close autofocus with a stable fallback target, and move live announcements to status/error-only nodes.

### P0. Broken-slot cleanup must revalidate exact reviewed symlink in main

**Status:** Fixed in follow-up amend.

**Finding:** The post-fix subagent review found that non-orphan broken-slot cleanup still called generic `unlinkManyFromAgent` with only `agentId + linkName`. A source/target restored after renderer fresh-scan could turn a reviewed dangling slot into a live symlink before main unlinks it.

**Fix direction:** Add a broken-slot cleanup IPC that receives exact `agentId`, `linkName`, `linkPath`, and `targetPath`, then main revalidates slot path, symlink kind, resolved target equality, and missing-target error before unlinking.

### P1. Partial-failure retry state must compare fresh row snapshots

**Status:** Fixed in follow-up amend.

**Finding:** Partial failure rendering rebuilt from fresh plan but only retained failed row IDs. If the same ID now represented a different path/target, row errors and retry selection could attach to the wrong target.

**Fix direction:** Compare failed attempted rows against the post-cleanup plan with the same full snapshot matcher; stale out if any failed row no longer matches.

### P2. Inaccessible-only health state must not say Healthy

**Status:** Fixed in follow-up amend.

**Finding:** HealthWidget counted inaccessible slots in the amber/degraded health ratio but still rendered `Healthy` when `broken === 0`.

**Fix direction:** Render a non-cleanup manual-review state for inaccessible-only attention and add browser coverage.

### P0. Missing-path helper must not parse path text for ENOENT

**Status:** Fixed after second subagent review.

**Finding:** `isMissingPathError` falls back to `error.message.includes('ENOENT')`, so an `EACCES`/`EPERM` path containing the text `ENOENT` can be misclassified as a missing target and become cleanup-eligible.

**Fix direction:** Trust Node filesystem `error.code` only, and add a regression where `code: 'EACCES'` plus an `ENOENT` path returns inaccessible/manual-review.

### P0. Broken-slot cleanup results must preserve reviewed row identity

**Status:** Fixed after second subagent review.

**Finding:** `skills:clearBrokenSymlinkSlots` returns only `skillName`, and the dialog reconstructs failed row ownership with `find(linkName)`. Two agents with the same broken basename can attach an error/retry selection to the wrong row.

**Fix direction:** Return `agentId` and `linkPath` for each broken-slot result and group renderer summaries by the returned agent identity, not by skill name.

### P1. Inaccessible slots must not render as unlinked in skill views

**Status:** Fixed after second subagent review.

**Finding:** `SkillItem` and `SkillDetail` count only `valid` and `broken`, so a skill with only `inaccessible` slots can say `Not linked to any agent` and under-report the manual-review state.

**Fix direction:** Count and display inaccessible slots as their own amber/manual-review status in both summary and detail views.

### P2. Dialog live-region and pending-cleaning coverage

**Status:** Fixed after second subagent review.

**Finding:** The ready live region is always mounted, including scan/clean phases, and browser tests do not hold cleanup pending to assert the cleaning state.

**Fix direction:** Render the ready announcement only while the review list is shown, and add a deferred-IPC browser test for pending cleanup UI.

### P1. HealthWidget must not label inaccessible slots as broken

**Status:** Fixed after final subagent review.

**Finding:** The HealthWidget footer correctly says `Manual review` for inaccessible-only state, but the health bar aria-label and legend still aggregate `broken + inaccessible` under the word `broken`.

**Fix direction:** Use neutral `needs review` wording for the amber segment and add browser coverage so inaccessible-only state is not announced as broken.

### P1. Orphan cleanup must revalidate reviewed target identity

**Status:** Fixed after final parallel subagent review.

**Finding:** Orphan cleanup sends only `agentId + linkPath` for each reviewed agent link. If that same slot is replaced with a different dangling symlink before cleanup, main still unlinks it because the current target is missing.

**Fix direction:** Carry reviewed orphan `targetPath` through the cleanup plan, IPC schema, shared contract, and main handler, then reject cleanup when the current resolved target differs from the reviewed target.

### P1. Inaccessible agent slots must not use the normal unlink affordance

**Status:** Fixed after final parallel subagent review.

**Finding:** In agent view, `inaccessible` symlinks still qualify for the row X button and `UnlinkDialog` falls through to the valid-link copy. Users can be told the removal is a normal safe unlink even though the target could not be verified.

**Fix direction:** Keep inaccessible slots visible as amber manual-review state, hide the normal unlink button for non-local inaccessible links, and make `UnlinkDialog` treat inaccessible as a separate manual-review variant if it is ever reached defensively.

### P1. Stale and partial-failure dialog tests must cover same-id snapshot drift

**Status:** Fixed after final parallel subagent review.

**Finding:** Browser tests cover disappearing rows and matching failed rows, but not the fixed guard where a row keeps the same id while `linkPath`, `targetPath`, or preserved source identity changes.

**Fix direction:** Add dialog browser tests where the second/final scan keeps the same row id but changes `targetPath`; stale cleanup must not call destructive IPC and partial failure must switch to rescan-required state.

### P2. Pending destructive cleanup must prove close affordances are blocked

**Status:** Fixed after final parallel subagent review.

**Finding:** Pending-cleanup coverage asserts the loading title and disabled buttons, but not the corner close button or Escape/outside dismissal guards.

**Fix direction:** While cleanup IPC is unresolved, assert the close button is hidden and Escape leaves the dialog in the cleaning phase.

### P2. Broken-slot cleanup rows must show destructive link identity first

**Status:** Fixed after final parallel subagent review.

**Finding:** When metadata skill name differs from the agent-side link basename, cleanup row labels and checkbox accessible names use only the display skill name, while main unlinks by the link basename.

**Fix direction:** Show the agent-side `linkName` first and include the metadata display name when it differs; add browser coverage for the mismatch case.

### P1. Global orphan Delete must use reviewed target identity

**Status:** Fixed after post-fix subagent review.

**Finding:** The global orphan row Delete / bulk delete path still routes through `deleteSelectedSkills(skillName)`, which rescans by name and calls `clearOrphanSymlinks` from fresh name matches. That bypasses the reviewed `linkPath + targetPath` identity now used by the Symlink Health dialog.

**Fix direction:** Route selected global orphan deletes through the exact reviewed orphan cleanup IPC payload (`skillName`, `agentId`, `linkPath`, `targetPath`) and never fall back to name-only orphan sweeping for orphan rows. Added MainContent browser coverage for the IPC payload and deleteSkills bypass.

### P2. Symlink cleanup should avoid check-then-unlink races

**Status:** Fixed after post-fix subagent review.

**Finding:** Broken-slot and orphan cleanup now revalidate the reviewed target immediately before unlinking, but the unlink is still a separate filesystem operation. A concurrent replacement between check and unlink could still remove a slot that was not reviewed.

**Fix direction:** Use an atomic same-directory quarantine/rename cleanup path that validates the quarantined symlink and unlinks that exact entry, with conservative restoration behavior when validation fails.

### P2. HealthWidget must distinguish cleanup-ready and manual-review counts

**Status:** Fixed after post-fix subagent review.

**Finding:** Mixed health states compress cleanup-ready `broken` slots and non-cleanup-safe `inaccessible` slots into one "needs review" count, while the cleanup dialog only shows cleanup-eligible broken rows. Users can see a higher widget count than the dialog can clean without an explanation.

**Fix direction:** Split the widget footer/accessible copy into cleanup issue and manual-review counts while keeping the dialog button scoped to cleanup-ready rows. Added mixed-state browser coverage.

### P2. E2E must assert removed symlink paths with `lstat`

**Status:** Fixed after post-fix subagent review.

**Finding:** The destructive cleanup E2E asserts removed symlink paths with `existsSync`, which follows symlinks. A broken symlink also returns false, so the test can pass when the symlink itself remains.

**Fix direction:** Assert `lstatSync(path)` throws `ENOENT` after cleanup for both Devin and Codex cleanup E2E paths.

### P2. Mismatched cleanup-row browser test must assert destructive payload

**Status:** Fixed after post-fix subagent review.

**Finding:** The mismatch test checks that the row label shows `linkName` first, but it does not prove the cleanup IPC payload uses that destructive link identity.

**Fix direction:** Extend the browser test to click cleanup and assert `clearBrokenSymlinkSlots` receives the exact `skillName`, `linkPath`, and `targetPath` from the reviewed row.

### P3. IPC schema tests must cover cleanup target paths

**Status:** Fixed after post-fix subagent review.

**Finding:** `ipc-schemas.test.ts` does not include the new cleanup IPC channels in the skill-name rejection coverage, and does not verify that cleanup `targetPath` values are required absolute paths.

**Fix direction:** Add cleanup channel cases to the malicious skill-name table and add required/absolute `targetPath` schema tests for orphan and broken-slot cleanup payloads.

### P1. Scanner orphan rows must carry reviewed target identity

**Status:** Fixed after second post-fix subagent review follow-up.

**Finding:** Real scanner-created orphan slots only carry `status` and `linkPath`, while cleanup eligibility now requires `targetPath`. Fixture-based tests passed because they manually populated `targetPath`, but real orphan rows can disappear from Symlink Health cleanup and global orphan Delete can fall into the rescan-required preflight error.

**Fix direction:** Carry resolved `targetPath` through agent symlink status hits into `scanOrphanSymlinks`, and add scanner-to-plan regression coverage.

### P1. Quarantine cleanup must restore non-symlink replacements

**Status:** Fixed after second post-fix subagent review follow-up.

**Finding:** Atomic quarantine currently restores only after `readlink` succeeds. If a reviewed symlink is replaced by a local folder or regular file between precheck and `rename`, cleanup can move that replacement to `.cleanup-*`, throw stale, and leave the original slot missing.

**Fix direction:** Restore quarantined non-symlink entries back to the reviewed path on validation failure when possible, and cover the swap-before-rename race.

### P1. Cleanup mutation success must not become cleanup failure after refresh failure

**Status:** Fixed after second post-fix subagent review follow-up.

**Finding:** `SymlinkCleanupDialog` runs destructive cleanup and post-cleanup refresh in the same `try`. If cleanup succeeds but `fetchSkills`, `fetchAgents`, or `fetchSourceStats` later rejects, the dialog reports `Cleanup failed`, encouraging a retry of a mutation that already happened.

**Fix direction:** Finalize cleanup results first, refresh with `Promise.allSettled`, preserve success/partial-failure state, and surface refresh failures as secondary copy.

### P1. Global orphan Delete confirm copy must not promise trash undo

**Status:** Fixed after second post-fix subagent review follow-up.

**Finding:** Global Delete confirmation still says rows move to app trash and can be restored within 15 seconds, but orphan rows now call orphan symlink cleanup and return no tombstone or undo path.

**Fix direction:** Derive confirmation copy from the selected delete/orphan split, advertise undo only for tombstoned rows, and describe orphan rows as dangling symlink cleanup with no undo window.

### P2. Agent-only inaccessible symlinks must stay visible

**Status:** Fixed after second post-fix subagent review follow-up.

**Finding:** Agent-only `inaccessible` symlink hits are dropped because linked scan keeps only `valid` and orphan scan keeps only `broken`. A manual-review symlink with no source skill can disappear from Health/manual-review UI.

**Fix direction:** Group agent-only inaccessible symlinks into visible non-orphan skill records with inaccessible slots and no cleanup action, plus scanner coverage.

### P2. Cleanup rows must expose full reviewed path identity

**Status:** Fixed after second post-fix subagent review follow-up.

**Finding:** Cleanup rows truncate the path detail and orphan checkbox labels omit the exact paths. Long links that differ only near the end can look identical, and screen-reader users cannot audit the reviewed destructive identity.

**Fix direction:** Render full wrapped `linkPath -> targetPath` details, include orphan agent path pairs, and connect details to the checkbox via accessible description.

### P2. E2E ambient cleanup contract must include targetPath

**Status:** Fixed after second post-fix subagent review follow-up.

**Finding:** `e2e/types.d.ts` still types `clearOrphanSymlinks` agent records without `targetPath`, even though shared IPC types and Zod require it.

**Fix direction:** Update the E2E ambient type or reuse the shared contract so Playwright `page.evaluate` cleanup calls cannot type-check with stale payloads.

### P3. Broken-slot cleanup request should name link identity explicitly

**Status:** Fixed after second post-fix subagent review follow-up.

**Finding:** `ClearBrokenSymlinkSlotsOptions.skillName` is semantically the agent-side link basename, not necessarily the visible source skill name. Future callers can reasonably pass the display skill name and trigger a false stale-path rejection.

**Fix direction:** Rename the request field to `linkName` or derive it from `linkPath` in main; keep result identity backward-compatible where useful.

### P3. Scan failure states need a retry affordance

**Status:** Fixed after second post-fix subagent review follow-up.

**Finding:** Initial scan failures show an error body but only Cancel plus disabled Clean; Rescan is gated to stale-plan states.

**Fix direction:** Show Rescan for error states as well, especially when no actionable plan is available.

### P1. Mixed global Delete must preserve failed source rows

**Status:** Fixed after third post-fix subagent review follow-up.

**Finding:** Mixed global delete batches that include orphan cleanup clear selection and leave bulk mode before source-backed deletion resolves. If a source delete fails, the failed row no longer stays selected for retry.

**Fix direction:** Clear selection eagerly only for true orphan-only batches, or reconcile final selection after both source delete and orphan cleanup so failed source rows remain selected.

### P1. Complete-but-stale cleanup state needs a Rescan action

**Status:** Fixed after third post-fix subagent review follow-up.

**Finding:** When destructive cleanup succeeds but the post-cleanup dashboard refresh fails, the dialog says `Rescan to refresh the dashboard state` but the footer exposes only `Done`.

**Fix direction:** Surface `Rescan` in the complete footer when the summary contains a post-cleanup refresh failure.

### P1. Reviewed cleanup must not quarantine an unreviewed replacement

**Status:** Fixed after third post-fix subagent review follow-up.

**Finding:** The atomic quarantine path renames whatever currently occupies `linkPath` before proving it is still the reviewed symlink. If another process swaps in a local folder, a crash or restore failure can strand the user's folder under `.cleanup-*`.

**Fix direction:** Avoid rename-first cleanup for paths that can become non-symlinks. Revalidate the reviewed symlink target immediately before unlinking, and treat non-symlink unlink failures as stale/manual rescan.

### P2. Global Delete confirm copy must separate stale orphan rows

**Status:** Fixed after third post-fix subagent review follow-up.

**Finding:** The global delete confirmation counts preflight `orphanErrors` as actionable orphan cleanup, so stale orphan rows can be described as if they will remove reviewed dangling symlinks.

**Fix direction:** Count only cleanup-ready orphan records as orphan cleanup and add a separate rescan warning for stale orphan rows.

### P1. Reviewed cleanup must revalidate immediately before unlink

**Status:** Fixed after fourth post-fix subagent review follow-up.

**Finding:** `unlinkReviewedDanglingSymlink` verifies the reviewed symlink and missing target, then awaits blocker probes before unlinking by path. A same-path symlink replacement or target restore during that window can make cleanup remove a slot that is no longer the reviewed dangling entry.

**Fix direction:** Re-read `lstat + readlink + targetPath` immediately before unlink and repeat the missing-target probe, with integration tests for symlink-to-symlink replacement and target restore after the first probe.

### P1. Refresh-failed cleanup Rescan must retry every failed dashboard source

**Status:** Fixed after fourth post-fix subagent review follow-up.

**Finding:** The complete-but-refresh-failed footer shows `Rescan`, but that action only reruns `fetchSkills`; if `fetchAgents` or `fetchSourceStats` failed, the dashboard state can remain stale after the advertised retry.

**Fix direction:** In refresh-failed complete state, make Rescan retry `fetchSkills`, `fetchAgents`, and `fetchSourceStats` before rebuilding the cleanup plan.

### P1. Stale orphan preflight failures must not become retry loops

**Status:** Fixed after fourth post-fix subagent review follow-up.

**Finding:** Global Delete mixes preflight `orphanErrors` into normal failed rows and reselects them. A stale orphan that requires rescan can stay selected and fail repeatedly, while the toast summary hides the rescan requirement.

**Fix direction:** Separate rescan-required orphan failures from retryable failures, exclude them from retry selection, and append explicit rescan-required copy to the post-action summary.

### P1. Mixed Delete rejection must restore unresolved selection

**Status:** Fixed after fourth post-fix subagent review follow-up.

**Finding:** If source delete rejects at the thunk level in a mixed source+orphan batch, the handler returns before orphan cleanup and does not restore source/orphan selection for retry.

**Fix direction:** On rejected source delete with orphan cleanup involved, re-enter bulk mode and reselect unresolved source names plus not-yet-run cleanup-ready orphan records.

### P1. Delete reducer must treat orphan-cleared as successful removal

**Status:** Fixed after fourth post-fix subagent review follow-up.

**Finding:** `deleteSelectedSkills.fulfilled` removes only `deleted` names from selection. If main returns `orphan-cleared`, a ghost selected row and anchor can remain until another context switch.

**Fix direction:** Treat both `deleted` and `orphan-cleared` as successful removal outcomes in selection and anchor reconciliation, with reducer coverage.

### P1. Cleanup commit must not path-unlink a post-validation replacement

**Status:** Fixed in `fix: close symlink cleanup fifth-review findings`.

**Finding:** Final symlink/target revalidation still commits with `fs.unlink(linkPath)`. A replacement after final validation but before unlink can delete an unreviewed same-path symlink/file.

**Fix direction:** Use a guarded commit step: rename the reviewed slot to a private same-directory path, revalidate that moved entry and missing target, restore on mismatch/stale target, and unlink only the verified temp entry.

### P1. Restore must resolve relative symlink targets through physical parents

**Status:** Fixed in `fix: close symlink cleanup fifth-review findings`.

**Finding:** Undo restore resolves recorded relative symlink targets against the logical `linkPath` parent. For Devin under symlinked `~/.config`, this can resolve to `/Users/.agents/...` and skip restoring the symlink.

**Fix direction:** Use `resolveRawSymlinkTarget(link.linkPath, link.target)` during restore and add a real filesystem symlinked-`.config` restore regression.

### P1. Agent-row broken cleanup must not use generic unlink

**Status:** Fixed in `fix: close symlink cleanup fifth-review findings`.

**Finding:** Agent view exposes normal unlink for broken non-local rows, routing through generic `unlinkFromAgent` without reviewed `targetPath` revalidation. A broken row that becomes live after scan can be removed as if still broken.

**Fix direction:** Hide the normal unlink affordance for non-local broken rows unless routed through `clearBrokenSymlinkSlots`; add browser/helper coverage.

### P2. CopyToAgents must resolve symlinked-parent relative targets physically

**Status:** Fixed in `fix: close symlink cleanup fifth-review findings`.

**Finding:** `copyToAgents` resolves a source symlink's raw target with `resolve(dirname(sourcePath), rawTarget)`, reproducing the symlinked `~/.config` physical-parent bug for valid Devin links.

**Fix direction:** Use `resolveRawSymlinkTarget(sourcePath, rawTarget)` and add an integration test for copying a valid Devin symlink under symlinked `.config`.

### P2. Orphan cleanup thunk must set bulk busy state

**Status:** Fixed in `fix: close symlink cleanup fifth-review findings`.

**Finding:** Global orphan-only Delete dispatches `clearSelectedOrphanSymlinks`, but the slice never sets `bulkDeleting` or `inFlightDeleteNames`; toolbar controls stay enabled and duplicate submissions are possible.

**Fix direction:** Add pending/fulfilled/rejected reducers and UI pending handling for `clearSelectedOrphanSymlinks`.

### P2. Inaccessible rows must not expose Add or Copy fan-out

**Status:** Fixed in `fix: close symlink cleanup fifth-review findings`.

**Finding:** Inaccessible symlinks are manual-review rows but still expose Add/Copy actions, allowing the UI to replicate a target the app could not verify.

**Fix direction:** Gate Add/Copy on `!isInaccessibleSkill` and add helper/browser coverage.

### P2. Refresh-failed Rescan must not lose dashboard retry context

**Status:** Fixed in `fix: close symlink cleanup fifth-review findings`.

**Finding:** If the first refresh-failed Rescan retries `fetchAgents`/`fetchSourceStats` and one fails again, the dialog enters error state; future Rescan calls become skills-only.

**Fix direction:** Treat auxiliary dashboard refresh failures as secondary when `fetchSkills` succeeds, keeping the scan result usable and avoiding downgrade to skills-only retry.

### P2. Mixed Delete rejection must refresh sticky error state

**Status:** Fixed in `fix: close symlink cleanup fifth-review findings`.

**Finding:** Mixed Delete source thunk rejection restores selection but does not refetch, leaving `skills.error` set and hiding the restored retry state behind the SkillsList error view.

**Fix direction:** Call `refreshAllData(dispatch)` in the mixed rejection path after restoring unresolved selection.

### P1. Agent-view bulk Unlink must not bypass reviewed cleanup

**Status:** Fixed after sixth post-fix subagent review follow-up.

**Finding:** Per-row Unlink is hidden for broken/inaccessible agent rows, but bulk selection still allows those rows and `MainContent` routes agent bulk actions through name-only `unlinkSelectedFromAgent`. That bypasses reviewed `linkPath`/`targetPath` revalidation and can remove a symlink that became live after scan.

**Fix direction:** Exclude broken/inaccessible non-local rows from agent-view bulk-select names and checkbox rendering, with selector/browser coverage.

### P1. Name-rescan orphan delete must not direct-unlink stale links

**Status:** Fixed after sixth post-fix subagent review follow-up.

**Finding:** `moveToTrash` orphan branch still scans by name and then `fs.unlink(orphan.linkPath)` directly. If the target/source is restored between scan and unlink, a live symlink can be removed outside the guarded cleanup path.

**Fix direction:** Carry resolved reviewed target identity from orphan scan and commit through the same guarded rename/revalidate/unlink model, returning `ESTALE` when the target is restored.

### P1. Restore loop must not abort after source restore when one symlink parent is missing

**Status:** Fixed after sixth post-fix subagent review follow-up.

**Finding:** `restoreSourceBacked` calls `resolveRawSymlinkTarget` before ensuring the agent skills directory exists and lets resolver failures escape the per-link skip loop. A missing agent dir can abort restore after the source has already been moved back.

**Fix direction:** Resolve absolute targets without parent realpath, create the agent skills dir before relative resolution, and treat per-link resolver failures as skipped symlinks.

### P1. Guarded stale cleanup needs E2E coverage

**Status:** Fixed after sixth post-fix subagent review follow-up.

**Finding:** E2E covers immediate cleanup but not the stale-after-review case where the selected slot changes before mutation. The lower-level race tests do not prove the UI preserves replacements and asks for rescan.

**Fix direction:** Add an Electron E2E that opens Symlink Health cleanup, mutates the selected slot, clicks Clean, and asserts rescan/error copy plus preserved replacement.

### P1. Orphan-only Delete rejection must refresh and restore retry state

**Status:** Fixed after sixth post-fix subagent review follow-up.

**Finding:** If `clearSelectedOrphanSymlinks` rejects before per-item results and no source delete ran, `MainContent` shows a toast and returns without refresh or re-entering bulk mode.

**Fix direction:** On orphan cleanup thunk rejection with no prior delete items, reselect unresolved orphan rows, refresh all data, and add browser coverage.

### P2. Broken cleanup thunk must update Redux busy state

**Status:** Fixed after sixth post-fix subagent review follow-up.

**Finding:** `clearSelectedBrokenSymlinkSlots` is dispatched by Symlink Cleanup but has no pending/fulfilled/rejected reducers, so global busy/error/ephemeral UI state can remain stale during broken-only cleanup.

**Fix direction:** Add reducer and UI pending handling mirroring unlink cleanup state, with slice tests.

### P2. Stale-only orphan confirm must not enable a no-op destructive Delete

**Status:** Fixed after sixth post-fix subagent review follow-up.

**Finding:** A selection containing only stale orphan rows shows "No selected orphan skills are cleanup-ready" but still enables the destructive Delete button. Clicking it does nothing because `deleteItems.length === 0`.

**Fix direction:** Disable the confirm primary action when there are no source deletes and no cleanup-ready orphan records.

### P2. Refresh-failed Rescan should preserve auxiliary refresh failure warning

**Status:** Fixed after sixth post-fix subagent review follow-up.

**Finding:** `runScan({ refreshDashboard: true })` now ignores `fetchAgents`/`fetchSourceStats` rejection when `fetchSkills` succeeds. That avoids a hard error but can make the stale-dashboard warning disappear.

**Fix direction:** Keep the scan usable while surfacing an auxiliary refresh failure message and keeping a Rescan affordance.

### P2. Inaccessible destination labels must not say "broken link"

**Status:** Fixed after sixth post-fix subagent review follow-up.

**Finding:** Add/Copy modal occupancy maps inaccessible destinations to the same `broken link` label, collapsing manual-review and cleanup-ready states.

**Fix direction:** Add an `inaccessible` occupancy reason and label it as manual review required.

### P2. Orphan cleanup needs route-specific guarded-race coverage

**Status:** Fixed after sixth post-fix subagent review follow-up.

**Finding:** Broken-slot guarded races are covered, but orphan cleanup has its own source/local-copy blocker and lacks analogous integration tests.

**Fix direction:** Add orphan cleanup tests for target restored, local folder/source appearing, and commit-time replacement preservation.

### P2. Symlink Cleanup orphan-record path needs E2E coverage

**Status:** Fixed after sixth post-fix subagent review follow-up.

**Finding:** Symlink Cleanup E2E covers broken slots, not source-absent orphan-record cleanup, busy controls, or no-undo/tombstone behavior.

**Fix direction:** Add an Electron E2E with a dangling agent symlink and no source, asserting cleanup removes the orphan without creating undo affordance.

### P2. Inaccessible/manual-review affordances need E2E coverage

**Status:** Fixed after sixth post-fix subagent review follow-up.

**Finding:** Unit/browser tests cover hidden Add/Copy/Unlink, but E2E does not assert the manual-review surface and absence of destructive affordances.

**Fix direction:** Add or extend E2E coverage for inaccessible state if a stable fixture can create it without touching protected user paths.

### P1. Legacy single unlink must derive the agent slot in main

**Status:** Fixed after seventh post-fix subagent review follow-up.

**Finding:** `skills:unlinkFromAgent` validates the renderer-supplied `linkPath` against broad allowed bases, so a tampered renderer can request a source path or another agent slot while presenting a different `agentId`.

**Fix direction:** Resolve `agentId + skillName` in the main process, require the supplied `linkPath` to match that exact slot, and operate on the derived path only.

### P1. Remove-all agent deletion must derive the agent path in main

**Status:** Fixed after seventh post-fix subagent review follow-up.

**Finding:** `skills:removeAllFromAgent` validates the renderer-supplied `agentPath` against all agent bases, so a tampered renderer can delete a different non-shared agent folder than the selected `agentId`.

**Fix direction:** Resolve the selected agent by `agentId`, require the supplied `agentPath` to match the selected agent path exactly, and call `trashItem` only on the derived path.

### P1. Guarded stale cleanup E2E must hit the main IPC commit guard

**Status:** Fixed after seventh post-fix subagent review follow-up.

**Finding:** The stale cleanup E2E mutates before the renderer fresh-scan, so it verifies the renderer `Plan changed` guard but not the main-process guarded cleanup path.

**Fix direction:** Exercise the real renderer-to-main cleanup IPC with a reviewed stale payload after UI review, then assert the replacement survives and main returns an `ESTALE` cleanup result.

### P2. Source-backed delete cascade must verify symlink target identity

**Status:** Fixed after seventh post-fix subagent review follow-up.

**Finding:** Source-backed deletion removes same-name agent symlinks without verifying that those symlinks point to the source being deleted.

**Fix direction:** Resolve each candidate symlink target and skip stale or mismatched links instead of unlinking links that belong to another source.

### P2. Refresh-failed ready scan must preserve the warning

**Status:** Fixed after seventh post-fix subagent review follow-up.

**Finding:** `runScan({ refreshDashboard: true })` preserves auxiliary refresh errors only for the no-safe-cleanup state. A fresh scan that still has cleanup items drops the warning and the Rescan affordance.

**Fix direction:** Carry auxiliary refresh failure messages into the ready state and keep Rescan available while the dashboard refresh warning is present.

### P2. Destructive E2Es must not depend on pre-existing snapshot skills

**Status:** Fixed after seventh post-fix subagent review follow-up.

**Finding:** Several symlink cleanup E2Es call `waitForInitialScan()` before arranging their throwaway fixture data, so an empty or skipped-install snapshot can timeout before the test reaches the intended path.

**Fix direction:** Arrange the fixture first, then drive `refreshSkillsState()` or a direct scan so the test owns the data it needs.

### P2. Agent-view toolbar bulk unlink needs real integration coverage

**Status:** Fixed after seventh post-fix subagent review follow-up.

**Finding:** `MainContent.browser.test.tsx` mocks `SelectionToolbar`, so the real toolbar Select all and Unlink path is not proving that broken or inaccessible rows are excluded from destructive bulk payloads.

**Fix direction:** Add browser coverage with the real `SelectionToolbar`, select all visible agent rows, and assert the unlink payload contains only cleanup-safe valid rows.

### P3. Inaccessible manual-review state needs health-surface E2E coverage

**Status:** Fixed after seventh post-fix subagent review follow-up.

**Finding:** The inaccessible E2E verifies row affordances but not the HealthWidget / scan-issues surface that tells users the item needs manual review rather than cleanup.

**Fix direction:** Extend the inaccessible E2E to assert the manual-review health copy and absence of cleanup-ready scan issues.

### P1. Source-backed quarantine restore failure must abort delete

**Status:** Fixed after eighth post-fix subagent review follow-up.

**Finding:** Source-backed cascade catches every `ESTALE` from `unlinkReviewedSourceSymlink` as a safe skip. If the reviewed symlink is quarantined, validation fails, and restoring the quarantined entry also fails because the original slot became occupied, that restore failure is also `ESTALE`. The source delete can then continue and leave an unmanifested `.cleanup-*` entry behind.

**Fix direction:** Distinguish stale-skip with successful restore from quarantine restore failure. Restore failure must abort source-backed delete before moving the source into trash and be covered by a race test.

### P2. Unlink regular-file E2E must not depend on snapshot install

**Status:** Fixed after eighth post-fix subagent review follow-up.

**Finding:** The adjusted `unlinkFromAgent` regular-file E2E still calls `waitForInitialScan()` before staging its own fixture. With `E2E_SKIP_INSTALL=1`, an empty snapshot can timeout before the deletion-safety assertion runs.

**Fix direction:** Stage the regular-file fixture directly and invoke IPC without waiting for pre-existing scanned skills.

### P1. Source-backed cascade abort must roll back earlier symlinks

**Status:** Fixed after ninth post-fix subagent review follow-up.

**Finding:** `moveSourceBackedToTrash` rolls back symlinks if the source move fails, but a fatal symlink-removal error during the earlier source-backed cascade throws before rollback. If agent A was already unlinked and agent B then hits a quarantine restore failure, the source stays in place while agent A's symlink is lost without a tombstone or Undo path.

**Fix direction:** Roll back all previously recorded symlinks before throwing from fatal cascade-removal failures, and add a multi-agent regression where an earlier removed symlink is restored after a later agent aborts.

### P1. Unlink-agent E2E must support `E2E_SKIP_INSTALL`

**Status:** Fixed after ninth post-fix subagent review follow-up.

**Finding:** `unlink-agent.e2e.ts` still assumes snapshot-installed `azure-ai` / populated `SOURCE_DIR` in a few tests. With `E2E_SKIP_INSTALL=1`, the file can fail before reaching the deletion-safety assertions.

**Fix direction:** Make snapshot-dependent tests skip on explicit fixture absence or stage their own fixture data, and remove `waitForInitialScan()` from direct-IPC tests that do not need scanned renderer state.

### P2. Toolbar primary copy must count visible action targets

**Status:** Fixed after ninth post-fix subagent review follow-up.

**Finding:** The selection toolbar labels the destructive primary action with the total selected count, while `MainContent` acts on only selected rows that remain visible. With filtered selections, the button can say `Delete 5 skills` while the confirmation and IPC operate on 2 visible targets.

**Fix direction:** Derive primary labels and aria labels from `visibleCount`, keeping the separate selected/hidden summary as the source of total-selection context.

### P3. Hidden-only toolbar selection needs explicit zero-visible copy

**Status:** Fixed after tenth post-fix subagent review follow-up.

**Finding:** After switching primary labels to visible action targets, a hidden-only selection collapses to the single-item variant. The disabled button can still say `Delete skill` or `Unlink from Cursor` even though zero visible rows can be acted on.

**Fix direction:** Add an explicit zero-visible toolbar state with disabled copy and aria labels that say no visible selected skills can be deleted or unlinked.

### P2. Unlink-agent offline skip must not hide fixture-owned safety tests

**Status:** Fixed after tenth post-fix subagent review follow-up.

**Finding:** `unlink-agent.e2e.ts` has a file-level offline skip even though only the first `azure-ai` test depends on snapshot-installed skills. When the snapshot is genuinely offline/empty, the self-staged IPC and Trash safety tests are skipped unnecessarily.

**Fix direction:** Remove the file-level offline skip and move the snapshot/offline guard into the single `azure-ai`-dependent test.

### P1. Quarantine rollback tests must assert recovered symlink identity

**Status:** Fixed after eleventh post-fix subagent review.

**Finding:** `trashService.orphanRace.test.ts` only asserts that a `.cleanup-*` entry exists after rollback failure. The test can pass even if the quarantined leftover is not the original reviewed symlink.

**Fix direction:** Capture the exact cleanup entry, assert it is still a symlink, and assert `readlink()` points to the original source path in both rollback-failure regressions.

### P1. Global orphan Delete must not seed source-delete undo state

**Status:** Fixed after eleventh post-fix subagent review.

**Finding:** `MainContent.browser.test.tsx` verifies that global orphan Delete routes to reviewed orphan cleanup IPC and bypasses `deleteSkills`, but does not assert that the orphan-only path leaves no source-delete undo/tombstone state.

**Fix direction:** Add a post-confirm assertion that `ui.undoToast` remains `null` after orphan-only cleanup succeeds.

### P2. IPC integration fs mocks must be unmocked after cleanup-target tests

**Status:** Fixed after eleventh post-fix subagent review.

**Finding:** The cleanup target identity integration describe in `skills.clearOrphanSymlinks.integration.test.ts` mocks `node:fs/promises` but does not unmock it in `afterEach`, which can leak module state into later tests.

**Fix direction:** Mirror the first describe's cleanup and call `vi.doUnmock('node:fs/promises')` in the second describe `afterEach`.

### P1. Broken selected-agent rows must not expose Add or Copy affordances

**Status:** Fixed after eleventh post-fix subagent review.

**Finding:** `getSkillItemVisibility()` treats a broken selected-agent symlink as "present", enabling Add/Copy controls while the normal unlink control is hidden. Broken non-orphan rows can look actionable through the wrong flow instead of requiring cleanup/manual review.

**Fix direction:** Derive Add/Copy visibility from a usable selected-agent slot (`local` or `valid`) rather than any selected-agent slot, and cover broken-slot visibility with focused tests.

### P2. Cleanup-dialog bulk cleanup must not resurrect stale row selection

**Status:** Fixed after eleventh post-fix subagent review.

**Finding:** Cleanup thunks close bulk-select chrome on `.pending` but preserve `selectedSkillNames` for retry semantics. When cleanup starts from `SymlinkCleanupDialog`, stale list selection can later reappear when the user re-enters Select.

**Fix direction:** Clear list selection only for the dashboard cleanup-dialog entry point, while preserving the existing fulfilled-time retry narrowing used by `MainContent` bulk actions.

### P3. Selection toolbar must distinguish hidden rows from visible ineligible rows

**Status:** Fixed after eleventh post-fix subagent review.

**Finding:** `SelectionToolbar` reports selected rows outside `selectBulkSelectableVisibleSkillNames` as hidden by filter. Visible but ineligible rows, such as broken/manual-review rows, can be described as hidden even though they are on screen.

**Fix direction:** Separate filtered-hidden counts from visible-but-ineligible counts or clear/reconcile ineligible selections before rendering toolbar copy.

### P2. Cleanup-dialog stale-plan return must clear list selection

**Status:** Fixed after twelfth post-fix subagent review.

**Finding:** `SymlinkCleanupDialog` clears Installed-list selection only after the fresh plan still matches. If the plan is stale, the dialog returns before clearing stale row ticks, so closing the dialog can resurrect actionable selection.

**Fix direction:** Clear list selection immediately after entering the cleaning phase, before fresh-scan stale checks can return.

### P1. Source-backed manifest rollback must preserve stranded source recovery path

**Status:** Fixed after twelfth post-fix subagent review.

**Finding:** On source-backed manifest-write failure, rollback can fail to restore the source from the trash entry. The catch path still removes `entryDir`, deleting the `entrySourceDir` path mentioned as the manual recovery location.

**Fix direction:** Only remove `entryDir` when source rollback succeeded; if rollback failed, preserve the trash entry and surface the stranded `entrySourceDir` path.

### P1. Local-only partial restore must not delete skipped staged copies

**Status:** Fixed after twelfth post-fix subagent review.

**Finding:** `restoreLocalOnly()` skips occupied, invalid, unknown-agent, or failed copy restores but then finalizes the tombstone, deleting the whole `local-copies/` tree and any skipped staged folders.

**Fix direction:** Treat skipped local-only restore copies as partial restore requiring manual recovery: keep the trash entry, cancel the evict timer, and return skipped counts without deleting staged copies.

### P2. Single-agent unlink must allow metadata name and slot basename mismatch

**Status:** Fixed after Codex built-in review during twelfth subagent review.

**Finding:** `skills:unlinkFromAgent` derives the reviewed link path from `skillName`, but renderer `skill.name` can come from `SKILL.md` metadata while the actual agent-side slot basename is carried by `symlink.linkPath`. A valid unlink can be rejected when those differ.

**Fix direction:** Validate the reviewed `linkPath` as a direct child of the selected agent path instead of deriving it from the display skill name, while still rejecting source paths and other-agent paths.

### P1. Startup trash cleanup must preserve manual-recovery entries

**Status:** Fixed after thirteenth post-fix subagent review.

**Finding:** Preserved tombstone entries that require manual recovery can still be swept by `startupCleanup()` after the 24h trash TTL. The recovery path is preserved during the failed operation, but restart-time cleanup can later delete it without checking that the entry is intentionally stranded.

**Fix direction:** Mark stranded/manual-recovery trash entries and teach `startupCleanup()` to skip marked entries instead of evicting them by age.

### P1. Cross-device fallback failures must not delete staged recovery copies

**Status:** Fixed after thirteenth post-fix subagent review.

**Finding:** The EXDEV fallback paths copy into the trash entry before removing the original path. If the copy succeeds but the remove fails, the current fatal rollback cleanup can delete the staged copy, which may be the only complete recovery copy.

**Fix direction:** Track when a cross-device fallback has staged data in the trash entry, preserve that entry on fallback failure, and mark it for manual recovery.

### P1. Source delete must use reviewed source path when metadata name differs

**Status:** Fixed after thirteenth post-fix subagent review.

**Finding:** Bulk source delete still sends only `skillName`, so main derives `SOURCE_DIR/<skillName>`. If `Skill.name` comes from `SKILL.md` metadata and differs from the actual source folder basename, delete can miss the selected folder or tombstone the wrong folder when a same-name folder exists.

**Fix direction:** Pass the reviewed `Skill.path` through delete IPC and have main prefer that path as the filesystem identity after validating it under allowed skill directories.

### P2. Bulk agent unlink must use reviewed link path when metadata name differs

**Status:** Fixed after thirteenth post-fix subagent review.

**Finding:** Bulk unlink still sends only `skillName`, so main derives `agent.path/skillName`. A selected row whose display metadata name differs from the actual agent slot basename can report success while leaving the reviewed slot untouched.

**Fix direction:** Pass reviewed per-row `symlink.linkPath` through bulk unlink IPC and have main validate/remove that exact direct child of the selected agent directory.

### P1. Reviewed-path source delete needs Electron E2E coverage

**Status:** Fixed in this branch.

**Finding:** `e2e/types.d.ts` and the current delete E2E still model `deleteSkills` items as `{ skillName }` only. Service and browser tests cover metadata-name vs folder-basename deletion, but the Electron IPC path can regress without an E2E failure.

**Fix direction:** Update the E2E bridge type and add an Electron E2E that deletes a `metadata-title` row via reviewed `skillPath` pointing at `folder-basename`, while a decoy `metadata-title` folder remains untouched.

### P1. Reviewed-link bulk unlink needs Electron E2E coverage

**Status:** Fixed in this branch.

**Finding:** `e2e/types.d.ts` and the current bulk unlink E2E still model `unlinkManyFromAgent` items as `{ skillName }` only. Main and renderer tests cover metadata-name vs slot-basename unlink, but the full Electron destructive flow does not.

**Fix direction:** Update the E2E bridge type and add an Electron E2E that unlinks the reviewed `folder-basename` slot while a decoy `metadata-title` slot and the source directory remain intact.

### P0. Destructive delete IPC must require reviewed skill paths

**Status:** Fixed in this branch.

**Finding:** `skills:deleteSkill` and `skills:deleteSkills` still accept payloads without `skillPath`, preserving the old name-derived `SOURCE_DIR/<skillName>` delete path for any stale renderer, preload caller, or test harness.

**Fix direction:** Make reviewed `skillPath` mandatory in the shared contract, Zod IPC schemas, renderer thunk targets, and E2E bridge types so destructive source delete cannot fall back to a display-name-derived path.

### P0. Agent-local delete must not collapse to a source-folder delete

**Status:** Fixed in this branch.

**Finding:** A reviewed agent-local folder path such as `~/.claude/skills/folder-basename` resolves to `SOURCE_DIR/folder-basename`; if a source folder with the same basename exists, delete can tombstone the unreviewed source instead of the reviewed local copy.

**Fix direction:** Preserve source-backed and reviewed agent-local delete identities as separate branches. Agent-local deletes must require the exact reviewed local folder to still exist, then use the local-only trash flow without probing or moving a source folder.

### P1. Bulk unlink IPC must require reviewed link paths

**Status:** Fixed in this branch.

**Finding:** `skills:unlinkManyFromAgent` still allows `linkPath` to be omitted and falls back to `removeFromAgent(agent.path, skillName)`, keeping the old display-name-derived unlink behavior reachable.

**Fix direction:** Make `linkPath` mandatory for every bulk unlink item in shared types, schemas, renderer thunk targets, and E2E bridge types, then remove the name-derived fallback in main.

### P1. Bulk agent unlink must exclude local folders

**Status:** Fixed in this branch.

**Finding:** `selectBulkSelectableVisibleSkillNames` treats selected-agent local folders as bulk unlink eligible, but bulk unlink is now reviewed-symlink-only and refuses real directories. The toolbar can offer a doomed destructive action.

**Fix direction:** In selected-agent view, bulk unlink should select only valid non-local symlink rows until a separate reviewed local-delete batch flow exists.

### P1. Source-backed delete must remove metadata-named agent links

**Status:** Fixed in this branch.

**Finding:** When `SKILL.md` metadata name differs from the source folder basename, renderer add/sync flows can create agent links at `agent.path/<metadataName>`. Source-backed delete only probes `agent.path/<sourceFolderName>`, leaving metadata-named links dangling after the source is moved to trash.

**Fix direction:** Source-backed delete should remove reviewed source symlinks for both the display skill name and source folder basename, validating each link still resolves to the reviewed source before unlinking.

### P1. Delete IPC must reject same-path filesystem replacements

**Status:** Fixed in follow-up after parallel subagent review.

**Finding:** Reviewed delete payloads carried `skillPath`, but main re-statted the current path without binding it to the entry the user reviewed. A stale payload replay could delete a replacement folder created at the same path after review.

**Fix direction:** Capture scan-time filesystem identity for source and local skill directories, require it in single and bulk delete IPC payloads, and revalidate `lstat` identity plus `SKILL.md` validity before moving anything to trash.

### P1. Single-agent local folder unlink must require reviewed directory identity

**Status:** Fixed in follow-up after parallel subagent review.

**Finding:** `skills:unlinkFromAgent` protected local folder deletion with `confirmedLocalDirectoryDelete`, but did not bind that confirmation to the reviewed directory. A stale or malicious renderer payload could trash a different direct child local skill folder.

**Fix direction:** Pass `reviewedDirectoryIdentity` for local-folder unlink, reject missing or mismatched identities in main, and verify the current directory is still a valid skill before `shell.trashItem`.

### P1. Bulk confirm must snapshot reviewed destructive targets

**Status:** Fixed in follow-up after parallel subagent review.

**Finding:** `BulkConfirmState` stored only names. If `fetchSkills` refreshed while the dialog was open, confirm rebuilt delete/unlink paths from live rows instead of the rows the user reviewed.

**Fix direction:** Store reviewed delete targets, orphan cleanup records, orphan preflight errors, and unlink targets in `BulkConfirmState`; confirm now executes from that snapshot and only falls back to live reconstruction for legacy/test state.

### P1. `moveToTrash` must validate reviewed paths are valid skill directories

**Status:** Fixed in follow-up after parallel subagent review.

**Finding:** `moveToTrash` accepted any direct child under a known skills directory. It did not revalidate that the reviewed path was still a real, non-symlink skill directory with `SKILL.md`.

**Fix direction:** Add shared reviewed-directory validation that uses `lstat`, filesystem identity comparison, and `isValidSkillDir` before both source-backed and agent-local trash moves.

### P1. Delete E2E must assert removed symlink entries with `lstat`

**Status:** Fixed in follow-up after parallel subagent review.

**Finding:** The source-backed delete E2E used `existsSync` on symlink paths. Since `existsSync` follows links, a leftover dangling symlink can look absent and make the test pass.

**Fix direction:** Assert removal with `lstatSync` expecting `ENOENT`, so a dangling symlink left on disk fails the test.

### P2. Bulk delete aria copy must not promise permanent deletion

**Status:** Fixed in follow-up after parallel subagent review.

**Finding:** Bulk delete accessibility copy said selected skills would be deleted permanently, even though source-backed delete moves files to app trash with an undo window.

**Fix direction:** Change the label to "Move ... to app trash" so screen-reader copy matches the actual reversible behavior.

### P2. Single-agent unlink path schema must require absolute reviewed paths

**Status:** Fixed in follow-up after parallel subagent review.

**Finding:** `skills:unlinkFromAgent.linkPath` was still validated as a non-empty string, leaving relative reviewed paths accepted at the IPC schema boundary.

**Fix direction:** Reuse the absolute-path schema for the single-agent unlink payload and add IPC schema regression coverage.

### P2. Source delete `ESTALE` must not be labeled as orphan cleanup rescan

**Status:** Fixed after second parallel subagent review.

**Finding:** `isRescanRequiredDeleteError` treated every `ESTALE` as an orphan-cleanup rescan. Source/local delete identity mismatches also return `ESTALE`, so stale source deletes could show orphan-specific copy and be dropped from retry selection.

**Fix direction:** Pass the reviewed orphan cleanup candidate names into mixed-delete reconciliation, and only exclude/describe `ESTALE` rows as orphan rescans when they came from orphan cleanup or orphan preflight errors.

### P1. Source trash move must revalidate identity at commit time

**Status:** Fixed after second parallel subagent review.

**Finding:** Source-backed delete validates the reviewed source directory before cascading agent symlink removal, then later moves `sourcePath` into the app trash by path. A same-path replacement between those steps can be the folder actually tombstoned.

**Fix direction:** Carry the reviewed filesystem identity into the source trash move, validate the staged trash entry after rename/copy, and roll back symlink removals plus source staging when the staged identity differs.

### P1. Local-only delete must not sweep same-basename agent folders

**Status:** Fixed after second parallel subagent review and Codex review.

**Finding:** Agent-local delete validates the reviewed local folder, then scans every agent for the same folder basename and moves all matches. That can delete unreviewed same-basename local skills and misses same-metadata skills under different folder basenames.

**Fix direction:** Execute local-only delete from the exact reviewed local folder snapshot and filesystem identity, not from a fresh basename scan, and verify the staged directory identity before manifest write.

### P1. Single local-folder unlink must be guarded through OS Trash commit

**Status:** Fixed after second parallel subagent review.

**Finding:** Single-agent local-folder unlink checks `reviewedDirectoryIdentity`, validates `SKILL.md`, then calls `shell.trashItem(derivedLinkPath)` by path. A same-path replacement between validation and OS Trash can move an unreviewed folder.

**Fix direction:** Rename the reviewed directory to a private same-directory quarantine path, verify the quarantined entry identity, then call `shell.trashItem` on the quarantined path; restore on mismatch or trash failure.

### P1. Remove-all-agent must require reviewed agent directory identity

**Status:** Fixed after second parallel subagent review.

**Finding:** `skills:removeAllFromAgent` accepts only `agentId + agentPath`, then trashes the whole selected skills directory by path. A stale confirm can trash a same-path replacement agent directory.

**Fix direction:** Populate `Agent.filesystemIdentity` during agent scan, require it in remove-all IPC options/schema, verify the current directory identity, and use the same quarantine-then-trash commit path.

### P2. Generic symlink unlink must bind reviewed target identity

**Status:** Fixed after second parallel subagent review.

**Finding:** Generic single/bulk unlink validates that `linkPath` is in the selected agent directory, but removes the current symlink by path without checking that it still points at the reviewed target. A stale confirm can unlink a replacement symlink in the same slot.

**Fix direction:** Carry reviewed `targetPath` for symlink unlink payloads and verify the current resolved target before unlinking with guarded same-directory quarantine.

### P2. Local source-agent slots must expose filesystem identity

**Status:** Fixed after Codex review.

**Finding:** Source skill rows can include a real local folder in an agent slot, but `checkSkillSymlinks()` does not attach `filesystemIdentity` for that local slot. The new local-folder unlink guard then rejects the supported Delete-from-Agent flow.

**Fix direction:** Attach `filesystemIdentity` to local slots returned by `checkSkillSymlinks()` and add coverage proving local source-agent slot unlink passes the reviewed identity.

### P2. Offline snapshot skip must not hide self-staged destructive E2Es

**Status:** Fixed after second-round subagent review.

**Finding:** `e2e/spec/delete.e2e.ts` skips the whole file when the global azure snapshot is offline. The local-only delete and orphan cleanup tests stage their own Codex fixtures, so they should still run in offline/smoke mode.

**Fix direction:** Move `isSnapshotOffline()` gating to only azure-dependent source-backed delete/restore/TTL tests, leaving self-staged destructive tests active against an empty isolated HOME.

### P2. Bulk confirm state must require reviewed destructive snapshots

**Status:** Fixed after second-round subagent review.

**Finding:** `BulkConfirmState` still allows optional `deleteTargets` / `unlinkTargets`, and `MainContent` can rebuild targets from live rows at confirm time. That leaves a stale same-name replacement bypass path for future callers that omit the snapshot.

**Fix direction:** Make `BulkConfirmState` a discriminated union with required reviewed delete/unlink snapshots, and remove live-row recompute fallbacks from dialog rendering and confirm execution.

### P2. Source/local stale delete rows must not use orphan rescan copy

**Status:** Fixed after second-round subagent review.

**Finding:** Non-orphan source/local rows missing `filesystemIdentity` are currently stored in `orphanErrors`, so dialog copy can label a stale source/local row as an orphan cleanup rescan case.

**Fix direction:** Split generic stale delete preflight errors from orphan cleanup preflight errors, render separate source/local rescan copy, and keep only orphan cleanup names in orphan-specific retry suppression.

### P2. Deletion spec must stop claiming CLI-managed deletes are irreversible CLI removals

**Status:** Fixed after second-round subagent review.

**Finding:** `SPEC.md` still says CLI-managed skills are uninstalled with irreversible `npx skills remove`, but current delete flows move reviewed source/local skill folders to the app trash with undo.

**Fix direction:** Update the Skill Types and Actions docs to describe reviewed app-trash delete/undo for both CLI-managed and plain skills; keep CLI uninstall wording only for marketplace uninstall hints.

### P2. Status docs must include inaccessible symlink state

**Status:** Fixed after second-round subagent review.

**Finding:** README, SPEC, CLAUDE guidance, and symlinkChecker comments still document only `valid` / `broken` / `missing`, even though the branch adds `inaccessible` for manual-review symlinks.

**Fix direction:** Update user/docs and code comments/type snippets to include `inaccessible` as distinct from broken and missing.

### P2. Source scan must tolerate vanished source directories

**Status:** Fixed after Codex CLI review during second-round subagent review.

**Finding:** `scanSourceSkills()` lists valid source skill directories, then later captures `lstat(dir.path)` inside a per-row `Promise.all`. If another process deletes one source directory between listing/stat and identity capture, that single `ENOENT` rejects the whole scan and hides otherwise valid skills.

**Fix direction:** Catch missing-path filesystem races per source row, drop only the vanished source skill from the scan result, and keep non-missing errors fatal.

### P1. Quarantine restore must not overwrite same-path replacements

**Status:** Fixed after final gstack-review subagent review.

**Finding:** `restoreQuarantinedPath()` used `fs.rename(quarantinePath, originalPath)`. If a file, symlink, or folder appeared at the original reviewed path after quarantine, rollback could overwrite that replacement.

**Fix direction:** Restore quarantined entries with no-clobber behavior, refuse occupied original paths, preserve the quarantine for manual recovery, and surface the quarantine path in the error.

### P1. EXDEV fallback copies must not overwrite recovery destinations

**Status:** Fixed after final gstack-review subagent review.

**Finding:** `fs.cp(source, destination, { recursive: true })` defaults to overwrite. Cross-device restore/rollback could copy into a destination that appeared after the previous existence check.

**Fix direction:** Use no-overwrite copy options (`force: false`, `errorOnExist: true`) for EXDEV fallback copies and preserve staged trash/manual-recovery entries on destination collisions.

### P1. Missing-identity unlink integration test must expect schema rejection

**Status:** Fixed after Codex CLI review during final subagent review.

**Finding:** After tightening `skills:unlinkFromAgent` to a symlink-vs-local schema union, the missing `reviewedDirectoryIdentity` case throws in `typedHandle` before the handler returns, but the integration test still expected `{ success: false }`.

**Fix direction:** Assert the IPC validation rejection directly, then keep filesystem and trash-call assertions proving the unsafe local folder remains untouched.

### P1. Cleanup rollback must restore moved candidates without overwrite-prone rename

**Status:** Fixed after re-run gstack-review subagent review.

**Finding:** `restoreMovedCleanupCandidate()` checked that `linkPath` was absent and then restored with `fs.rename(movedPath, linkPath)`. Another process could recreate `linkPath` after the check but before rename, allowing rollback to overwrite the replacement.

**Fix direction:** Restore moved symlinks by recreating the symlink, restore directories/files with no-overwrite copy, remove the moved candidate only after success, and leave the moved path in place when restoration collides.

### P1. Quarantine restore must recover regular-file replacements

**Status:** Fixed after re-run gstack-review subagent review.

**Finding:** `restoreQuarantinedPath()` restored symlinks and directories but returned `false` for regular files. If a reviewed symlink slot was replaced by a file between lstat and quarantine rename, the replacement could be stranded as `.unlink-*`.

**Fix direction:** Add no-overwrite regular-file restoration and cover the race where unlink review sees a symlink but the quarantined entry is a regular file.

### P1. Azure-backed E2E skip must detect empty skip-install snapshots

**Status:** Fixed after re-run gstack-review subagent review.

**Finding:** Azure-dependent E2E skip helpers only checked `snapshot.offline`; `E2E_SKIP_INSTALL=1` writes `offline: false` while leaving the snapshot empty, causing azure-backed tests to time out instead of skipping.

**Fix direction:** Treat the azure fixture as unavailable when the snapshot is offline or `~/.agents/skills/azure-ai` is absent in the isolated HOME, while keeping self-staged destructive tests active.

### P2. Source restore must treat dangling source-path symlinks as occupied

**Status:** Fixed after re-run gstack-review subagent review.

**Finding:** Source-backed undo used `fs.stat(manifest.sourcePath)` to check whether the original source path was free. A dangling symlink at that path returns `ENOENT` through `stat`, so restore could overwrite an occupied directory entry.

**Fix direction:** Use `lstat` for the source-path occupancy gate and add a restore regression where a dangling symlink occupies the original source path.

### P2. Restore E2E must assert recreated symlink targets

**Status:** Fixed after re-run gstack-review subagent review.

**Finding:** Undo/restore E2E asserted that agent entries exist and are symlinks, but not that they point back to the reviewed restored source. A wrong-target symlink restore could still pass.

**Fix direction:** Assert `realpathSync.native(symlink.linkPath) === realpathSync.native(expectedSourcePath)` after restore in both IPC and UI undo coverage.

### P3. README tool versions and SymlinkInfo docs must match current code

**Status:** Fixed after re-run gstack-review subagent review.

**Finding:** README still said `pnpm 9+` / Electron 41, while the repo pins pnpm 10 and Electron 42. `SymlinkInfo.status` docs also omitted the `inaccessible` state.

**Fix direction:** Update README prerequisites / tech stack and the one-line `SymlinkInfo.status` comment.

### P1. Restore rollback directory moves must not overwrite empty-directory replacements

**Status:** Fixed after final re-run gstack-review subagent review.

**Finding:** Restore and rollback paths use `fs.rename(source, destination)` after a previous destination-free check. On macOS, renaming a directory over an existing empty directory can replace it, so another process recreating the destination after the check can still be clobbered.

**Fix direction:** Use no-overwrite directory copy plus source removal for restore-direction moves, preserve staged recovery entries on destination collisions, and add regressions for source-backed and local-only restore races.

### P3. Website public copy must include inaccessible symlink state

**Status:** Fixed after final re-run gstack-review subagent review.

**Finding:** `website/src/components/Features.tsx` and `website/public/llms.txt` still described only valid/broken/missing symlink states after the app added `inaccessible` manual-review status.

**Fix direction:** Update website feature and LLM copy to mention inaccessible/manual-review symlink status.

### P2. Directory restore copies must preserve relative symlink bytes

**Status:** Fixed after final re-run gstack-review subagent review.

**Finding:** `copyDirectoryNoOverwrite()` uses `fs.cp(..., { recursive: true, force: false, errorOnExist: true })` without `verbatimSymlinks: true`. Restore/rollback copies can therefore rewrite relative symlink targets inside a skill directory instead of restoring the bytes the user had before deletion.

**Fix direction:** Copy directory restores with `verbatimSymlinks: true` and add a local-only restore regression that asserts an internal relative symlink target stays relative.

### P1. Manifest write rollback must not overwrite same-device source replacements

**Status:** Fixed after final re-run gstack-review subagent review.

**Finding:** Manifest write rollback still used `fs.rename(entrySourceDir, sourcePath)`. A same-device empty directory recreated at `sourcePath` after the restore check could be overwritten before the delete failure is surfaced.

**Fix direction:** Route manifest rollback through the same no-overwrite directory restore helper and add a same-device rollback collision regression.

### P3. Website public copy must match current agent and theme counts

**Status:** Fixed after final re-run gstack-review subagent review.

**Finding:** Website feature and LLM copy still said 21 agents and 26 theme presets, while current README/SPEC/constants document 54 agents and 27 presets.

**Fix direction:** Update website feature and LLM copy to the current counts.

### P1. Quarantine directory restore must preserve relative symlink bytes

**Status:** Fixed after final re-run gstack-review subagent review.

**Finding:** `restoreQuarantinedPath()` copies quarantined local skill folders without `verbatimSymlinks: true`. A local-folder delete rollback could restore internal relative symlinks as absolute paths pointing into the quarantine directory that is then removed.

**Fix direction:** Add `verbatimSymlinks: true` to the IPC quarantine directory copy and add a rollback regression that asserts an internal relative symlink target stays relative.

### P3. Remaining public copy and theme docs must match current counts

**Status:** Fixed after final re-run gstack-review subagent review.

**Finding:** `Hero.tsx`, `layout.tsx`, and the top of `llms.txt` still said 21 AI agents. `ThemePresetName` docs still described 12 OKLCH hues and 2 neutral variants.

**Fix direction:** Update the remaining website/SEO/LLM copy to 54 agents and update the theme type comment to 17 OKLCH hues, 2 pure neutrals, and 8 tinted neutrals.

### P2. Undo toast E2E must not depend on snapshot-installed azure-ai

**Status:** Fixed after final gstack-review subagent review.

**Finding:** `e2e/spec/undo-toast.e2e.ts` skipped the whole UI bulk-delete to Undo restore flow when the snapshot was offline, even though the spec can stage its own source skill and agent symlink.

**Fix direction:** Stage a throwaway source skill and symlink inside the isolated HOME, remove the blanket snapshot skip, and keep the renderer click-chain restore assertion active in offline runs.

### P2. Regression E2E offline skip must not hide self-staged destructive safety tests

**Status:** Fixed after final gstack-review subagent review.

**Finding:** `e2e/spec/regression.e2e.ts` skipped the entire file when the azure snapshot was offline, hiding self-staged remove-all and cleanup safety regressions that do not need azure fixture data.

**Fix direction:** Move snapshot gating into only azure-dependent tests, and make self-staged destructive tests own their source/local fixtures.

### P2. Unlink-agent E2E must assert removed symlinks with lstat

**Status:** Fixed after final gstack-review subagent review.

**Finding:** `unlink-agent.e2e.ts` used `existsSync(path) === false` to prove symlink removal. A dangling symlink left behind at the same path also returns false.

**Fix direction:** Add an `lstatSync`-based missing-path assertion and use it for every agent symlink expected to be removed.

### P2. Single unlink IPC schema must require destructive identity variant fields

**Status:** Fixed after final gstack-review subagent review.

**Finding:** `UnlinkFromAgentOptions` and the Zod schema kept `targetPath` and `reviewedDirectoryIdentity` optional. Main rejected unsafe local deletes, but renderer/preload could still send a local delete without identity and show a failed mutation instead of a rescan-required preflight.

**Fix direction:** Make the single unlink payload a symlink-vs-local discriminated union, require `targetPath` for symlink unlink and `reviewedDirectoryIdentity` for confirmed local folder delete, and add renderer preflight for missing identity.

### P3. Inaccessible status spec color must match UI amber treatment

**Status:** Fixed after final gstack-review subagent review.

**Finding:** `SPEC.md` documented inaccessible status as red, while the UI renders inaccessible with the same amber/manual-review treatment used by broken status.

**Fix direction:** Update the spec table to amber/manual-review copy unless the product intentionally adds a separate red variant.

### P3. SPEC type snippets must include reviewed identity fields

**Status:** Fixed after final gstack-review subagent review.

**Finding:** `SPEC.md` still showed `SymlinkInfo.targetPath` as required and omitted `filesystemIdentity` / `skillMdSymlinkTarget`, despite destructive flows now depending on those reviewed identities.

**Fix direction:** Update the type snippets to mirror `src/shared/types.ts` for `Skill`, `Agent`, and `SymlinkInfo`.

## Design review follow-ups (2026-05-29)

### P1. Skill row Add action must not be part of the heading

**Status:** Fixed after gstack-design-review.

**Finding:** The Installed list renders the `Add` button inside the row `<h3>`, so the accessibility tree exposes headings like `auto Add`. The action also uses a 20px-tall target, below the compact desktop 24px control floor in `DESIGN.md`.

**Fix direction:** Split the title and row action into a header flex row, keep the `<h3>` to skill identity only, and size the compact `Add` button to at least 24px tall.

### P1. Symlink cleanup dialog must make destructive path identity readable

**Status:** Fixed after gstack-design-review.

**Finding:** The cleanup dialog shows the exact `linkPath -> targetPath` identity in 11px muted monospace text. For a deletion-adjacent flow, that evidence is critical but visually recedes behind the row label and red action.

**Fix direction:** Promote the path evidence into a compact tinted block with higher contrast, 12px monospace text, and wrapping that preserves long path inspection.

## Orphan filter follow-ups (2026-05-09)

### 1. Source-view orphan visibility

**Status:** Fixed in this branch (Issue #362). Source view now renders an Orphan toggle in the toolbar when orphan rows exist; activating it swaps the list to orphan rows, suppresses the repo facet (orphans carry no repo provenance), and shows a `marked as orphaned` pill with a Clear action. Implemented via `selectOrphanCount`, an `'orphan'` arm in `applyAgentAndTypeFilters`, `OrphanModeToggle`, and `orphanMode` gating in `InstalledFilterPills`.

**Context:** The Orphan filter in `SkillTypeFilter` only renders in agent view (`selectedAgentId !== null`). In source view (no agent selected), `selectFilteredSkills` filters to `isSource: true` only — orphans are invisible there because their source dir was deleted.

**Possible directions:**

- Add a separate "Show orphans" toggle/checkbox in source view header
- Render orphans as a dedicated bottom section below sources (visually demarcated)
- Add a synthetic "Orphans" entry in the agent sidebar (treats orphans as a pseudo-agent)

**Why deferred:** Decision needs design input on where orphans live in source view conceptually — they're not sources, but they're also not agent-scoped state.

### 2. Filter persistence across agent switches

**Status:** Fixed in this branch (Issue #362). `selectAgent` no longer resets `skillTypeFilter` / `excludedSkillTypeFilters`, so include and exclude filters persist across agent switches — the cross-agent orphan/local/unique audit workflow that motivated this item. Switching back to source view clears filters explicitly via `SourceCard.handlePathClick` (repo facets stay coherent).

**Context:** `selectAgent` reducer in `src/renderer/src/redux/slices/uiSlice.ts:246` resets `skillTypeFilter = 'all'` whenever the user picks a different agent. With the new Orphan option, a user investigating orphans across agents has to re-select Orphan each time.

**Possible directions:**

- Persist `skillTypeFilter` across `selectAgent` (drop the reset)
- Persist Orphan specifically (`'orphan'` survives, `'symlinked'` / `'local'` reset to `'all'`)
- Surface a "Sticky filter" preference toggle in Settings

**Why deferred:** Reset behavior was a deliberate UX choice for the original 3-option filter; changing it now needs a usage-based justification rather than speculation.

## Skill deletion protection follow-ups (2026-06-16)

Since [ADR 0005](docs/adr/0005-protect-removes-folder-write-permission.md) Protect works on the disk, in the main process. The two fixed entries below describe the earlier list in `localStorage`; only the upgrade still reads it.

### ~~P2. Skill rename silently drops its lock~~

**Status:** FIXED (PR K). Two corrections to the original entry. First, "renamed on disk" understated the trigger: `Skill.name` is `SKILL.md` frontmatter `name:` falling back to the directory name (`metadataParser.ts:25`), so editing that one frontmatter line renames the skill just as effectively as `mv` does, and neither touches the directory's inode. Second, the deferral rested on "same accepted trade-off as bookmarks" — a false analogy. `BookmarkedSkill` (`shared/types.ts`) points at a remote `repo`/`url` and has no local path, so no stable local identity exists for it; `protect.items` names a local directory whose `Skill.filesystemIdentity` the scan already captures on every source row. Bookmarks genuinely cannot do this; locks always could.

**Finding:** locks were stored as bare names. A rename stranded the lock on a name nothing resolves to, and the renamed row came back unlocked — one unconfirmed bulk delete away from being gone, which is exactly what the lock exists to prevent.

**Fix:** `protect.items` is now `ProtectedSkill[]` — `{ name, identity?: { dev, ino } }`. `ProtectButton` records the identity at lock time, and a `fetchSkills.fulfilled` handler in `protectSlice` follows any inode whose name changed and backfills identities for locks that have none (mirroring the same-action prune already in `uiSlice`). Reconciling against each scan rather than a rename event is deliberate: a rename made while the app is closed emits no event, and that is the common case. The `dev`+`ino` pair is narrower than the repo's `FilesystemEntryIdentity` on purpose — `ctimeMs`, which the destructive-delete guards compare to reject reused-inode replacements, is bumped by `rename(2)` itself. `PERSIST_STATE_VERSION` 4 → 5 wraps existing names; it cannot invent an inode, so upgraded locks stay identity-less until the first scan.

**Known ceiling:** a recycled inode can move a lock onto a different skill. The failure direction is over-protection (an extra confirmation), never a silent unlock, and macOS/APFS does not reuse inode numbers in practice.

### P3. isLocal auto-protect

**Status:** DEFERRED (user decision — manual lock only this release; revisit only with usage evidence).

**Context:** Skills with `isLocal: true` (agent-unique, not in the universal `~/.agents/skills/` dir) are at higher risk of accidental deletion. The plan considered auto-protecting them, but user chose manual lock only for this release.

**Fix direction:** After gathering usage data on Protect, consider offering it for the other Local skills when the user protects the first one.

**Why deferred:** User explicitly chose "manual lock only" — deferred until there is evidence of demand.

### ~~P3. Protection state persistence failure in private browsing~~

**Status:** FIXED (PR F). Was: deferred as a private-mode-only edge case. Two corrections to the original entry: this repo does not use `redux-persist` (it uses `@laststance/redux-storage-middleware`), and the trigger is not specific to private browsing — any rejected `localStorage.setItem`, `QuotaExceededError` included, loses the same state just as silently.

**Finding:** `createStorageMiddleware` defaults to `createSafeLocalStorage()`, whose `setItem` catches its own throw and only `console.error`s (`dist/index.mjs:147-155`), and which returns `createNoopStorage()` outright when `localStorage` is unavailable (`:132-135`). The middleware's `onError(error, 'save')` hook is therefore unreachable for a failed write — `saveToStorage`'s try/catch never fires because the adapter never rethrows. Locked skills, bookmarks, theme and dashboard layout all stop persisting with nothing on screen to say so.

**Fix:** `createReportingLocalStorage` (`src/renderer/src/redux/reportingLocalStorage.ts`) is passed as the middleware's `storage` option. It retries on every rejected write until the warning is actually delivered, then latches on that one — a non-expiring `toast.error` naming every persisted slice — so the debounced repeat does not spam. The retry exists because `rehydrate` performs one undebounced write (the persist-version migration) before React has rendered a toast surface; latching on that would swallow the only warning the user gets. Reads and removes keep the lenient behavior of the default adapter.

## skill-lock prune eng-review follow-ups (2026-09-06)

### ~~P2. Inaccessible source skills must not vanish silently from the list~~

**Status:** FIXED (PR E). Was: deferred; the prune feature guards its own destructive path separately (it uses a dedicated ENOENT/ENOTDIR existence check per lock key, not the shared validator), so this was an independent pre-existing bug.

**Finding:** `isValidSkillDir` (`src/main/services/skillValidation.ts:15-22`) ends in `catch { return false }`, so `EACCES`, `EIO`, and `ELOOP` on a skill's `SKILL.md` are all reported as "not a valid skill directory". `listValidSourceSkillDirs` then drops the entry, and the skill disappears from the list with nothing shown to explain why. The same swallow exists one level up in `dirScanner.ts:45-47`, where any `readdir` failure returns `[]` — indistinguishable from "no skills installed".

This is the source-directory counterpart of the already-fixed P1 "Inaccessible symlink targets must not be treated as cleanup-ready broken links": the repo decided there that only `ENOENT` and `ENOTDIR` mean "genuinely absent", and the same rule belongs here.

**Fix direction:** Make both `isValidSkillDir` and `listValidSourceSkillDirs` distinguish "succeeded and absent" from "could not determine". Keep today's degrade-to-empty behavior at the four production call sites (`skillScanner.ts:284`, `skillScanner.ts:606`, `syncService.ts:78`, `syncService.ts:145`) but write it explicitly, and surface an indeterminate result in the UI rather than rendering it as absence. `dirScanner.ts` has no test file today, so the change needs one.

**Depends on / blocked by:** Nothing. Fully independent of the prune work.

**What shipped:** `probeSkillDir` in `skillValidation.ts` returns
`valid | not-a-skill | unreadable`, applying the repo's settled rule that only
`ENOENT`/`ENOTDIR` prove absence. `listValidSourceSkillDirs` became
`listSourceSkillDirs`, returning `{ status: 'listed', entries } | { status:
'unreadable' }` and logging the failing code once at the catch site; kept
entries carry `isUnreadable`. The three surfaces:

- A source skill whose `SKILL.md` cannot be probed **stays in the list** with an
  amber `unreadable` badge, mirroring the existing `orphan` badge.
- A source directory that cannot be read shows "Folder could not be read" in
  `SourceCard` instead of "0 skills", which was the actual lie.
- `getSourceStats.skillCount` counts what the list renders (unreadable rows
  included) so the sidebar and the list cannot disagree.

`isValidSkillDir` kept its exact boolean behaviour and became a one-line wrapper.
That was deliberate: its other four callers (`ipc/skills.ts:167`, `:716`,
`skillScanner.ts:486`, `trashService.ts:275`) are all guards in front of a
destructive or fanning-out action, and for them an unreadable probe must stay
fail-closed. Widening the shared function would have forced "fail-closed" to be
re-stated at each of those sites instead of inherited.

Sync deliberately does NOT fan out an unreadable skill (`syncableSourceSkills`
in `syncService.ts`): creating agent symlinks for a directory we cannot confirm
is a skill is an action on a guess. That is a behaviour statement now, not the
side effect of a swallowed error.

The outer `catch` in `getSourceStats` is **gone**, not deferred. It was first
written off as unreachable on the reasoning that `readdir` fails before `stat`
does — true when only the source directory itself is unreadable, false when its
**parent** is not traversable, where `stat(SOURCE_DIR)` rejects too and the
shared catch threw away the `unreadable` fact to return an honest-looking
"0 skills". `stat` is now settled with `.catch(() => null)`, which leaves all
three reads total and makes `getSourceStats` unable to throw.

## skill-lock prune /review follow-ups (2026-09-06)

Filed by `/review` on `feat/prune-stale-skill-lock-entries`. The five CRITICALs
that review found were fixed on the branch; everything below is what it found
and deliberately did NOT fix.

### P1. Decide how prune should treat skills with real agent-directory copies

`pruneLockEntries` now refuses to delegate any name that still owns a real
(non-symlink) directory under an agent, because `skills remove --global`
`rm -rf`s `<agent globalSkillsDir>/<name>` with no symlink check and
`~/.claude/skills` / `~/.cursor/skills` are among the targets. That guard is
correct but leaves a dead end: a user holding such a copy — including anyone
who ran `skills add --copy`, which creates no universal source at all and so
reads as permanently stale — gets a lock record that can never be pruned and
no explanation in the UI.

**Status:** Half fixed — the dead end is explained, the delegation decision is
still open.

The scan now runs `holdsRealAgentDirectory` over the names it already proved
stale and reports them as `unprunable` with `reason: 'agent-copy'`, so the user
is told before clicking a button that would only ever report a failure. Cost is
bounded by the stale list (normally empty), not the lock size: running it per
lock key on a timer-fired scan would have been a filesystem storm, which is why
the check lives after the absence probe rather than beside it. The prune keeps
its own copy of the check as the TOCTOU backstop.

REMAINING: the record still cannot be pruned at all. That needs the delegation
decision below, which is an architecture call, not a UI one.

**Fix direction:** ~~either narrow the delegation (pass `--agent` restricted to
universal-source agents), or~~ stop delegating and edit the lock directly,
accepting ownership of the lock format. See
`docs/adr/0001-prune-the-skill-lock-at-trash-eviction.md`
(corrected 2026-09-06).

**The `--agent` branch is closed — it provably cannot work.** Read from the
pinned bundle (`skills@1.5.23`, `dist/cli.mjs`, `removeCommand`), not inferred:

```js
let targetAgents
if (options.agent && options.agent.length > 0) targetAgents = options.agent
else targetAgents = Object.keys(agents)
// ...
const remainingAgents = (await detectInstalledAgents()).filter(
  (a) => !targetAgents.includes(a),
)
let isStillUsed = false
for (const agentKey of remainingAgents)
  if (
    await lstat(
      getInstallPath(skillName, agentKey, { global: isGlobal, cwd }),
    ).catch(() => null)
  ) {
    isStillUsed = true
    break
  }
// ...
if (!isStillUsed) await removeSkillFromLock(skillName)
```

Narrowing `--agent` to universal-source agents puts the agent holding the real
copy into `remainingAgents`. Its install path exists, so `isStillUsed` is true,
so `removeSkillFromLock` is never called and the lock record survives — exactly
the state the fix was meant to clear. Narrowing the flag changes which
directories get deleted; it cannot change whether the lock entry goes.

**So the only branch left is owning the lock format**, which ADR 0001 rejected
because the lock carries a `"version"` field and a parser means tracking the CLI
forever. Nothing found here overturns that reasoning — this evidence only
removes the alternative to it. That leaves a genuine architecture decision with
no good option, which is a call for a human to make, not one to settle quietly
inside a cleanup pass. **Still open, now with one branch eliminated.**

**Depends on / blocked by:** Nothing.

### P1. `startupCleanup` evicts live undo windows, with no single-instance lock

**Status:** Fixed (second-instance half). The grace re-arm was investigated and
deliberately not implemented — see below.

The 24h age floor is gone, so every orphan tombstone is evicted on launch. Two
consequences review flagged: a crash or force-quit inside the 15s undo window
now destroys staged data on next launch (where 24h of manual Finder recovery
used to exist), and with no `requestSingleInstanceLock` anywhere in `src/main/`
a second instance evicts the first instance's live tombstones out from under
its on-screen Undo toast.

**Fixed:** `src/main/index.ts` now takes `app.requestSingleInstanceLock()`
immediately after the `E2E_USERDATA_DIR` override (Chromium keys the singleton
on `userData`, so asking earlier would lock the developer's real profile and
make every isolated e2e launch contend with a running dev app). A losing
instance calls `app.quit()` AND returns at the top of the `whenReady` callback,
because `app.quit()` does not cancel an already-registered `ready`. Covered by
`e2e/spec/single-instance-lock.e2e.ts`, which asserts both that the second
process exits on its own and that the first instance's staged tombstone
survives; with the lock removed that second assertion fails. The two stale 24h
comments (`src/main/index.ts`, `src/main/ipc/ipc-schemas.ts`) are corrected.

**Not implemented — re-deriving grace from `manifest.deletedAt`:** the review
proposed re-arming the evict timer for each orphan's remaining window. Checked
against the code: restore is driven only by the Redux `UndoToast`, there is no
trash-browsing UI and no `listTrash` IPC channel, and the bulk-delete copy
promises restore "from the notification". So after a restart nothing in the app
can restore a tombstone, and re-arming would keep an unrestorable directory
alive for at most 15 more seconds without enabling any recovery. It also
contradicts `trashService.lockPrune.test.ts:196`, whose rationale (a held
tombstone keeps its lock record alive, so `skills -g update` reinstalls the
deleted skill) still stands. The second-instance exposure this was co-filed
with is closed by the lock above.

**Reopen when:** a persistent restore affordance exists — a trash view, or an
undo window rehydrated from disk on launch. At that point grace re-arming
becomes meaningful, because there would finally be something to restore with.
That is a feature, not a follow-up to this entry.

**Depends on / blocked by:** Nothing.

### ~~P2. `moveToTrash` writes `manifest.json` after moving the source in~~

FIXED: the source-backed path now assembles the entry under
`.staging-<entryName>` (`STAGED_ENTRY_PREFIX`) and publishes it with one
`fs.rename`. Until that rename lands nothing parses the directory as a
tombstone — `tombstoneIdSchema` and `startupCleanup`'s name parse both require
a leading `\d+`, which the prefix breaks — so a kill in the window leaves the
source parked in the trash instead of swept away. One reader changed:
`startupCleanup` now also refuses to sweep a published entry that still holds a
`source/` or `local-copies/` payload but whose manifest will not parse (see the
fsync entry below for why that state is still reachable).

Writing the manifest first was considered and rejected: it swaps this window
for a worse one, an entry claiming a skill is trashed while the source is still
live, and `evict` would prune that skill's lock key.

Two consequences worth knowing:

- **Nothing may ever sweep a `.staging-` entry.** It can hold the user's only
  copy of a skill. A leaked one is a bounded disk leak in a crash-only path;
  that is the deliberate trade.
- **`readTrashedSourceDirNames` was left alone on purpose.** A staged entry now
  falls through to "foreign" instead of `unavailable`, but a staged window is
  not a live undo window: no tombstone id has reached the renderer yet.
  Teaching the scan to recognise `.staging-` would make one leaked directory
  brick stale-lock detection permanently, which is strictly worse. Its
  ENOENT-on-parseable-tombstone branch stays live for entries written by the
  pre-staging build and for manifests deleted after the fact; the comment there
  was retargeted to say so.

**Depends on / blocked by:** Nothing.

### ~~P2. `moveLocalOnlyToTrash` has the same manifest-after-move ordering~~

**Status:** FIXED (verified 2026-10-01 on main). `moveLocalOnlyToTrash`
(`trashService.ts:1394`) now builds under
`<TRASH_DIR>/${STAGED_ENTRY_PREFIX}${entryName}` (`:1409`), moves each agent's
real folder into `<stagingDir>/local-copies/<agentId>` (`:1411`), and
publishes with `writeManifestThenPublish(manifest, stagingDir, entryDir)`
(`:1621`) — a kill in the move window leaves a staging-prefixed entry that
`startupCleanup` sweeps, never a tombstone-named entry with no manifest.
The `"stranded in ${recoveryDir}/local-copies"` messages now point at the
staging path, so they stay truthful both before and after publish.

### ~~P3. Trash writes are not fsynced, so a power cut can still tear a manifest~~

FIXED. `fs.writeFile` and `fs.rename` return once the change is in the page
cache, so a power cut (not a process kill -- a kill leaves the page cache
intact) could land a renamed tombstone while losing the `manifest.json`
contents inside it. Both trash write sites now flush.

`writeManifestThenPublish` does three flushes, none redundant: the manifest's
bytes, `stagingDir` (the directory entry that _names_ the manifest), then
`TRASH_DIR` after the publish rename. Dropping the middle one leaves a power
cut able to land the tombstone with the manifest dirent missing from inside
it -- the entry the rename promises, holding nothing that says what it holds.

`markManualRecoveryEntry` flushes too, and its loss mode is the worse of the
two: if the marker bytes vanish while the rename lands, the entry is a
tombstone-named directory with a manifest that still parses, so
`classifyEntryForSweep` answers `'sweep'` and `startupCleanup` evicts the only
copy the marker existed to protect. A torn manifest merely downgrades the
entry to `'unreadable-manifest'`, which is kept.

**The deferral reason was empirically wrong, not merely outgrown.** This was
held back from PR #311 because "durability ordering is a policy for every write
in the trash and lock paths, not one call site." Checked: `skillLockService`
performs **zero** writes -- the skills CLI owns `.skill-lock.json`, this app
only reads it (and says so at `skillLockService.ts:49,68`). So the policy
surface is two `fs.writeFile` calls, both covered here, and there is no
neighbouring write left to imply a weaker guarantee than.

`fsyncPath` (`src/main/utils/fsyncPath.ts`) opens read-only, which POSIX
allows for `fsync` and is what lets one helper cover files and directories.
It never throws: a failed flush means the bytes are still cached and the
caller's operation genuinely succeeded, so propagating it would roll back a
delete that worked.

The manifest write stays on the module-level `fs.writeFile` on purpose.
Rewriting it through a `FileHandle` would stop
`trashService.durability.test.ts`'s `writeFileSpy` matching
`path.endsWith('manifest.json')`, silently defanging `onManifestWrite` and
`failManifestWrite` into vacuous passes rather than failing loudly. Verified by
breaking the spy's match: two tests fail. One extra `open` is the cheaper side
of that trade.

**Depends on / blocked by:** Nothing.

### ~~P3. A bookkeeping name that is a directory reads as empty to the sweep guard~~

FIXED (Issue #364). `hasTrashEntryPayload` now reads Dirents — a bookkeeping
name counts as bookkeeping only on a regular file, so a `manifest.json`
directory makes the entry read as payload and is kept. The shared
`readdirSpy` forwards `withFileTypes` (the `failReaddirFor` arm stays
unconditional), with two durability tests pinning both bookkeeping-dir
corners. Original finding kept below.

`hasTrashEntryPayload` decides "this entry still holds user data" by name:
anything that is not `manifest.json` or `.manual-recovery` counts as payload.
That direction is deliberate (a payload directory added later is protected
without anyone widening a list), but it leaves the inverse corner open. An
entry whose only content is a _directory_ named `manifest.json` lists as all
bookkeeping, so `classifyEntryForSweep` returns `'sweep'` and `evict` removes
it recursively.

NOT REACHED BY THE APP, and deliberately left open in PR #311. Every write to
that path is `fs.writeFile`, so no code path and no torn write can produce a
directory there — a truncated write yields a short file, never a directory
inode. Reaching it needs a user hand-creating the directory, and in that case
the swept content is something the app never wrote and `restore` could never
restore, because restore needs a parseable manifest at exactly that path. Any
entry that also holds real payload (`source`, `local-copies`) is already kept.

**Fix direction:** `fs.readdir(entryDir, { withFileTypes: true })` and treat a
bookkeeping name as bookkeeping only when `isFile()`. The production change is
two lines; the cost is all in the test harness.

**Depends on / blocked by:** No other TODO, but it cannot land without first
widening the shared `readdirSpy` in `trashService.durability.test.ts`. That spy
narrows `readdir` to one argument on purpose ("Single-arg on purpose") and is
routed through by seven tests, so forwarding an options argument means working
around the `typeof actual.readdir` overload set — the spy cannot be annotated
with it, because `readdir` is an overload set and `Promise<string[]>` is not
assignable to `Promise<NonSharedBuffer[]>`.

### ~~P2. A kill landing mid-write can still truncate the lock~~

FIXED. All three exposures are closed.

Upstream writes `.skill-lock.json` with a plain `writeFile` (no temp+rename)
and reads a truncated file as an EMPTY lock, so any signal landing between the
`O_TRUNC` open and the write loses every install record.

ADDRESSED (PR #306), two of the three exposures:

- The concurrency race is gone. `execCli` no longer resolves on the kill; it
  keeps the promise pending until the child's `close`, so `runLockWrite` holds
  its mutex until the dying CLI can no longer touch the file. A SIGTERM the
  child ignores escalates to SIGKILL after `KILL_GRACE_MS` and then releases —
  bounded on purpose, since hanging the queue on an unkillable child is worse.
- The timeout no longer fires during the write. Non-cancellable commands (the
  prune path) get `LOCK_WRITE_SPAWN_TIMEOUT_MS` (180s) instead of the 60s
  `SPAWN_TIMEOUT_MS`. The write is sub-millisecond; the 60s was being spent on
  `npx` resolving the package, so the kill was landing during the fetch.

REMAINING: a kill can still truncate the lock on its own, with no second writer
involved. `cancel()` SIGTERMs an already-spawned install at a moment the user
picks, and `install` keeps the 60s ceiling by design. The mutex cannot help
here — the damage is a single interrupted write.

FIXED at `runLockWrite` (`skillLockService.ts:75`), NOT at `execCli` as the
fix direction said. Two reasons, both discovered while implementing it:

- `skillLockService.ts:21` already imports `skillsCliService`, so importing
  `getSkillLockPath` back into `skillsCliService` would be a circular import.
- The signal is not needed. `execCli` was the privileged place only because it
  is where a kill is observable (`proc.on('close')` does not even capture
  `signal` today). A cause-independent predicate is strictly safer: restore
  only when the lock **parsed before and does not parse now**. That covers the
  CLI child dying by any cause -- SIGTERM from `cancel()`, SIGKILL after the
  grace window, or a crash -- and it can never undo a legitimate write, because
  a legitimately emptied lock is still valid JSON (`{version, skills:{}}`).

  NOT covered: a power cut or a crash of the Electron process itself. The
  snapshot is in memory and the repair runs from a `finally`, so if the parent
  dies there is nothing left to repair with; on the next launch the torn lock
  reads as `untrusted` and is left alone. Surviving that would need the
  snapshot on disk, which is a bigger change than the exposure warrants -- the
  CLI is the only thing this app kills on purpose.

`runLockWrite` is also the one chokepoint every lock writer already routes
through -- install via `ipc/skillsCli.ts:37`, prune via
`skillLockService.ts:542` -- so nothing can write the lock outside the repair.

Three details worth keeping:

- The predicate is a raw `JSON.parse`, deliberately **not**
  `readSkillLockKeys`. That helper reports `version > SUPPORTED_LOCK_VERSION`
  as `unavailable` (`skillLockService.ts:152`), so a lock a newer CLI wrote
  would be classified as damage and clobbered with our stale snapshot -- new
  data loss introduced by the repair.
- Snapshot-absent means `unlink`, not "do nothing". A killed FIRST install
  leaves a 0-byte file, which is worse than no file: `readSkillLockKeys` maps
  missing to `{ok, keys:[]}` but unparseable to `unavailable`, so the leftover
  would permanently degrade every prune scan.
- The repair writes through temp+rename+`fsyncPath`, the atomicity the CLI's
  own writer lacks. Recovering from a torn write with another torn-able write
  would leave the same hole one level down.

A snapshot that cannot be read (EACCES) logs and lets the install proceed:
blocking it on a permissions quirk trades a rare corruption for a common
outage.

**Depends on / blocked by:** Nothing.

### P2. Collided lock keys are unprunable and never explained

`buildUniqueDirNameIndex` drops keys that sanitize to the same directory name,
which is the safe direction but means a colliding pair can never be reported
stale nor pruned; `skills -g update` resurrects them forever with nothing in
the UI saying why. Separately, `pruneLockEntries` does not re-run the collision
index, and upstream `removeSkillFromLock` is last-write-wins over sanitized
names, so a collision appearing between scan and confirm removes the _other_
record while the requested one is reported failed.

**Status:** Fixed.

Prune half: the prune mutex re-checks the collision index
(`skillLockService.ts` `pruneLockEntries`): a name whose sanitized form is no
longer uniquely its own is routed to `failed` and never delegated, so a
collision appearing between scan and confirm can no longer delete the other
record. Covered by `skillLockService.test.ts` "refuses a name another lock key
started sharing a directory with after the scan".

Scan half: `StaleLockScanResult` now carries
`unprunable: { name, reason }[]`, and a collided key is reported there with
`reason: 'name-collision'` instead of being dropped. `LockPruneDialog` renders
the pair with one sentence saying why removing either could remove the wrong
record, and the Symlink Health count includes blocked records so an all-blocked
lock cannot report "Healthy". No extra I/O: the collision set falls straight out
of the index the scan already builds.

Note the grouping in the old text was wrong. Only the agent-copy entry (P1
above) shares this shape; the manual-recovery entry below turned out to be a
scan false-negative, not an unprunable state — see there.

### P3. Smaller items from the same review

**Status:** All sub-items FIXED (see struck bullets).

- ~~`resolveLockKeyForDirectory` reads the lock outside `runLockWrite`.~~
  FIXED: it now runs inside the mutex. Nesting was verified safe against
  source first — all three `evict` call sites are detached timers or the
  startup sweep, none holding the lock.
- ~~Manual-recovery trash entries keep their lock record alive forever:
  `readTrashedSourceDirNames` counts them as "still restorable" although their
  restore already failed permanently.~~ FIXED, and it was worse than filed. Both
  source-backed writers of the `.manual-recovery` marker fire on paths that never
  wrote a manifest (`trashService.ts` source-move failure, and the publish
  rollback), so
  the entry read as ENOENT on a parseable tombstone id — which
  `readTrashedSourceDirNames` treats as "one of our entries caught mid-write" and
  answers `unavailable` for the whole scan. `startupCleanup` deliberately never
  sweeps a marked entry, so that was permanent: one stuck entry killed the
  stale-lock feature outright and failed every prune closed, with no way back.
  `readTrashedSourceDirNames` now checks the marker first, which both keeps the
  scan alive and stops a terminally-stuck entry counting as a live undo window.
  The marker filename moved to `@/main/constants` so both services read one
  source (the import direction between them is already spent).
- ~~The prune dialog's corner X stayed clickable mid-prune.~~ FIXED:
  `hideCloseButton={isPruning}`. `handleClose` already refused to close during a
  prune, so Esc and outside-click were never a gap — the X was simply a visible
  control that silently did nothing.
- ~~`LockPruneDialog` reads `staleNames` live rather than snapshotting at
  open.~~ FIXED: `openLockPruneDialog` snapshots into `consentedNames` and the
  dialog reads only that, so the list, the count, the button label and the
  delete request cannot disagree. Nothing clears it on close, deliberately:
  the dialog stays mounted through its 200ms exit animation, so clearing there
  blanked the whole body mid-fade on Cancel. The unconditional re-snapshot at
  open is what keeps a reopen from inheriting the previous list.
- ~~`pruneStaleLockEntries.fulfilled` replaces `staleNames` wholesale with
  `failed`.~~ FIXED: a `pruneRequestId` guard mirroring the existing
  `scanRequestId` idiom — a scan landing mid-prune clears it and its newer
  list wins.
- ~~`SUPPORTED_LOCK_VERSION` guards `version < 3` with no upper bound.~~
  FIXED: a higher version now reports `unavailable`, reusing the existing
  three-valued status channel.
- ~~`HealthWidget`'s `hasManualReviewOnly` now requires `!hasStaleLockEntries`,
  so the "Manual review" affordance disappears whenever a stale lock coexists
  with inaccessible links; and the two CTAs can co-occur in a widget footer
  with no wrap at minimum widget size.~~ FIXED, and wider than filed. The flag
  also required `!hasBrokenLinks`, which hid the label for the same reason in a
  second state — neither CTA resolves an inaccessible link ("Scan issues" opens
  the broken-link cleanup, "Prune lock" touches lock records), so suppressing
  the label whenever one of them rendered left those links with nothing pointing
  at them. It is now `hasManualReview = totals.inaccessible > 0`, which cannot
  collide with `isHealthy` (that requires `inaccessible === 0`). The footer got
  `flex-wrap`. One existing test asserted `getByText('manual')` non-exact and
  began matching the footer label too; it is now `{ exact: true }`, matching the
  sibling assertion that already was.
- ~~Feature copy uses four nouns for one concept ("deleted skills", "records",
  "stale records", "skills that are no longer installed") against the internal
  `StaleLockEntry` naming. Pick one.~~ FIXED. The rule picked: **"record" is the
  only countable noun**, and "skill" appears solely to say what a record points
  at, never with a number. So the banner reads "still tracks 3 records for
  skills you deleted" and the dialog "still tracks 3 records for skills that are
  no longer installed"; the "stale" qualifier left the success toast, which the
  button label already established. Both counts now agree with `recordNoun`
  because they come from the same `describeLockPruneTarget` call.
- ~~`PruneLockEntriesResult.skipped` has no reader in the renderer.~~ Not true
  as filed: `LockPruneDialog.tsx` reads it for the "Kept N records" toast on the
  nothing-pruned branch.
- ~~Dead JSDoc link `{@link skillLockService}` at `skillsCliService.ts:210`
  (the line number in the original filing has drifted; the link itself is real).~~
  FIXED: it now links `{@link pruneLockEntries}`, which is the actual caller and
  a symbol a reader can reach.
- ~~No E2E reaches the npx-unavailable prune path. `e2e/spec/skill-lock-prune.e2e.ts`
  (added by /qa on `feat/prune-stale-skill-lock-entries`, 2026-09-06) covers
  every guard plus one real `npx skills remove`, but the branch where the CLI
  itself cannot be spawned needs a fixture-level PATH/env override the
  `electron-app` fixture does not expose.~~ FIXED (Issue #365). The fixture
  already exposed `envOverrides` — the real missing piece was a main-side
  spawn-target seam: `E2E_SKILLS_CLI_BIN` points `execCli`'s `spawn()` at a
  missing binary so the `proc.on('error')` ENOENT arm runs for real (a
  scrubbed PATH alone cannot — `buildCliPath` appends system npx dirs). The
  spec drives the real UI: dashboard banner → LockPruneDialog → "Could not
  remove 1 of 1 record." toast, and asserts the lock file keeps the key.

## Markdown preview review follow-ups (2026-09-30)

**Status:** All eight items fixed on `feat/markdown-preview-followups`
(2026-10-01). The eng/devex plan reviews converged on content-identity keys —
`key={file.content}` on both `MarkdownReadingPreview` and
`SyntaxHighlightedCode` — which closed four items at once:

- Code-mode scroll reset on file switch (same key on the code pane).
- Identical-shape corner (different bytes always differ as keys).
- Double-mount/stale-scroll window (the OLD document stays mounted until the
  new bytes land; no selection-commit remount, no scroll jump, no wasted
  react-markdown parse). The `filePath` prop + its missing-path warn were
  deleted with the path-segmented key.
- Mid-session mode revert on storage failure (module-level session cache read
  ahead of storage; `resetMarkdownPreviewModeForTests()` is the test seam).

Plus: write failures toast via sonner (transient, deduped by id); `storage`
event listener covers other windows (newValue === null resets to default) and
a same-window listener set covers sibling surfaces the event can't reach;
mode-specific symbols renamed to `MarkdownPreviewMode`/`MARKDOWN_PREVIEW_*`
(TextPreview stays generic — it renders all text files); true relaunch e2e in
`e2e/spec/markdown-preview-mode.e2e.ts` via the shared
`launchIsolatedElectron` helper extracted to `e2e/fixtures/electron-app.ts`.

## List-header review follow-ups (2026-10-01)

### ~~P3. `SourceLink` renders a raw `href` without a URL-scheme check~~ — FIXED (Issue #372)

`SourceLink.tsx` passes `sourceUrl` straight into `<a href>`; `handleExternalClick`
routes external opens through `shell.openExternal`, but the constructed URL is
never validated for scheme. If a marketplace row ever carried a non-https URL
(e.g. `javascript:`), the anchor would expose it. Add an `http(s)` allowlist at
the boundary where `sourceUrl` is built. Pre-existing; surfaced by the security
specialist during the #361 review — outside that diff's scope.

**Fix:** `toHttpUrl` now verifies `new URL` + `http(s)` protocol before branding
(throws `TypeError` otherwise), and a non-throwing `tryHttpUrl` serves
untrusted-input boundaries. The poisoned path — `.skill-lock.json` `sourceUrl`
in `skillScanner` — goes through `tryHttpUrl`, so a crafted `javascript:`/`file:`
entry drops the URL but keeps the source id (SourceLink `text` mode).
`getSourceLinkModel` also re-verifies via `tryHttpUrl` since a brand crossing
IPC can lie. Downstream gates (`attachExternalLinkHandler` allowlist,
`shell:openExternal` zod refine, `isAllowedSkillsUrl`) are unchanged second
layers.
