# e2e harness

Playwright drives the built Electron app against an isolated, throwaway `HOME`
so specs never touch the developer's real `~/.claude`, `~/.cursor`, etc.

## Snapshot fixture

`global-setup.ts` needs a `HOME` populated with the seven `microsoft/azure-skills`
skills before any spec runs. It unpacks them from a committed archive, so setup
never uses the network and never runs the skills CLI.

| Artifact                                   | Purpose                                                                      |
| ------------------------------------------ | ---------------------------------------------------------------------------- |
| `fixtures/azure-skills-snapshot.tar.gz`    | gzip archive of a `HOME` with the azure-\* skills and HOME-relative symlinks |
| `fixtures/azure-skills-snapshot.meta.json` | record of its contents: `{repo, skillNames}`                                 |
| `helpers/snapshot-fixture.ts`              | checks the record, then unpacks the archive                                  |

- Setup compares the record with `AZURE_SKILLS_REPO` and `AZURE_SKILL_NAMES` in
  `e2e/constants.ts`, then checks that each skill was unpacked. A missing, corrupt
  or mismatched fixture fails the run.
- `E2E_SKIP_INSTALL=1` leaves the snapshot empty for smoke tests. Most specs that
  need an azure-\* skill then skip; `copy` and `panel-floor` fail.
- To change the fixture, unpack the archive into an empty folder, edit the files,
  and pack that folder again with `COPYFILE_DISABLE=1 tar -czf`. Keep every
  symlink relative, then update the record and the constants.

## Running

```bash
pnpm test:e2e          # build + run (uses the committed fixture, hermetic)
pnpm test:e2e:headed   # same, headed
```

CI splits the suite over two macOS jobs with `--shard=1/2` and `--shard=2/2`, two
workers each. `fullyParallel` is off, so Playwright assigns whole spec files to a
shard and splits by test count, not by time. Do not start several Playwright
processes in one checkout: they overwrite each other's `.snapshot/info.json`.

`spec/update-detection.e2e.ts` uses a loopback update feed and isolated updater
metadata. It seeds the legacy `autoDownloadUpdates: true` setting and verifies
that startup, repeated checks and live settings changes request no artifact until
Download is clicked. The fake ZIP then returns 404, so the spec observes Update
Error without staging or installing an update. The flow records video in the test output.

`spec/outbound-requests.e2e.ts` loads `helpers/record-outbound-requests.cjs` with Electron's `-r`, before the app's own code. It opens every dashboard page, searches, previews a skill that names outside hosts, opens a bookmark and deletes the skill, and expects no outbound request and no child process. It then sends one request and starts one process through each path to show that the recorder was live. See [ADR 0004](../../../docs/adr/0004-the-app-does-not-download-skills.md).

`spec/skills-tree.e2e.ts` adds two throwaway skills with three nested files under the isolated HOME. It verifies Tree-to-Inspector navigation, List/Tree continuity, temporary Files-tab intent and view preference persistence across a real Electron restart. New fixture files never overwrite hardlinked snapshot content. Manual visual QA additionally attaches `playwright-cli` to the isolated Electron CDP port and records the expand/preview/collapse flow; screenshots alone are not motion evidence.

## Real-filesystem lane

`spec-real/real-filesystem.e2e.ts` runs one skill through its whole deletion on
disk. Before launch it creates a throwaway `HOME` with the `azure-ai` folder, its
row in `~/.agents/.skill-lock.json` and its Continue symlink. It deletes the skill
in the UI, clicks Undo, and waits past the undo window: folder, link and lock row
must all be back. It then deletes the skill again and lets the undo window end:
folder, link, app trash entry and lock row must all be gone. At each step the
displayed state must match the disk, and the other skills must be untouched.

```bash
env -u ELECTRON_RUN_AS_NODE pnpm test:e2e:real-fs
```

The test never skips, needs no setup or network, and deletes its `HOME`
afterwards. It takes about 40 seconds because it waits for two real undo windows.
`PATH` points at an empty directory, so a delete that needs `npx`, Node, git or gh
from `PATH` fails; this does not detect a subprocess started by absolute path. CI
runs it after `pnpm test:e2e` in shard 2.

## QA matrix lane (hermetic, ADR-0003 endgame gate)

`playwright.matrix.config.ts` runs the operation×state matrix: 434 unique
satisfiable patterns expanded to exactly **1000 executions**, asserting after
every operation that displayed state equals independently measured filesystem
truth. Every worker boots its own bare fixture HOME; nothing touches the real HOME
or the azure snapshot, and no operation needs the network.

```bash
# Full matrix (builds first):
pnpm test:e2e:matrix

# Warm iteration — skip the rebuild when only test code changed:
pnpm test:e2e:matrix:warm

# List every execution id without booting Electron:
MATRIX_LIST=1 pnpm test:e2e:matrix:warm

# Replay exactly one pattern (copy-paste from any failure line):
MATRIX_PATTERN="remove/single/universal/clean/seeded" pnpm test:e2e:matrix:warm

# Run one operation family:
MATRIX_FAMILY=remove pnpm test:e2e:matrix:warm

# Parallelism (default 4 — benchmarked: 1w 1.9m / 2w 1.1m / 4w 42.7s on a 125-execution shard):
MATRIX_WORKERS=4 pnpm test:e2e:matrix:warm

# CI/machine sharding uses playwright's own flag:
pnpm test:e2e:matrix:warm --shard=1/4
```

Failure output leads with the discrepancy in
`<execution-id> | <surface> | fs=<x> redux=<y>` form, then the replay command
and a per-pattern artifact directory (`e2e/matrix-artifacts/<id>/`) holding
the discrepancy list, the filesystem-truth measurement, and the Redux display
snapshot — all captured before teardown.

CI status: the lane is **not** wired into CI yet — it is a maintainer-machine
gate. Measured runtime data for the inclusion decision lives in the follow-up
issue linked from the matrix tracking issue (#430); a reduced `--shard` smoke
is the likely shape if included, since the full run measures minutes even on
fast hardware.

Counting semantics: the 1000 floor counts **executions** (ADR-0003's wording),
reported separately from unique satisfiable patterns. Skips and retries never
count toward the floor.

Seeded variants are honest fuzz diversity for **seeded** populations: a
deterministic PRNG keyed off the pattern seed varies auxiliary files and
background noise skills, so `#vN` executions measure genuinely different
filesystem states — never byte-identical re-runs. Empty-population coordinates
are the exception: `seedPopulation` creates no skills for them, so their
variants start from the same empty state and re-run the same transition. They
count toward the executions floor per the ADR's wording, but they measure
repeatability, not state diversity.

Intentionally-vacuous coordinates are excluded at enumeration, not
executed-then-skipped: `break-symlink`/`delete-canonical` on empty populations
(nothing exists to mutate), plus the redundancy rules documented in
`enumerate.ts`.
