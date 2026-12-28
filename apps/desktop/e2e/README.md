# e2e harness

Playwright drives the built Electron app against an isolated, throwaway `HOME`
so specs never touch the developer's real `~/.claude`, `~/.cursor`, etc.

## Snapshot fixture (hermetic global-setup)

`global-setup.ts` needs a `HOME` populated with the seven `microsoft/azure-skills`
skills before any spec runs. Installing them live (`npx skills add`) costs ~30s of
cold-cache network time per run and turns any registry/DNS hiccup into a failed
run. To stay fast and offline-proof, the install is captured **once** into a
committed tarball that setup untars instead of hitting the network.

| Artifact                                   | Purpose                                                                                                     |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `fixtures/azure-skills-snapshot.tar.gz`    | gzip tarball of the azure-\* install (symlinks normalized HOME-relative, mtimes pinned → byte-reproducible) |
| `fixtures/azure-skills-snapshot.meta.json` | provenance sidecar: `{cliVersion, repo, skillNames}`                                                        |
| `helpers/snapshot-fixture.ts`              | restore / capture / symlink-normalize logic                                                                 |

### Three setup paths (priority order)

1. `E2E_SKIP_INSTALL=1` — empty snapshot, no skills (smoke tests).
2. **Committed fixture matches the constants** → untar it. Fully hermetic: no
   DNS, no `npx`. This is the default on a clean checkout, so an air-gapped box
   still runs the azure-\* specs instead of skipping them.
3. **Otherwise** (fixture missing, or `meta.json` no longer matches the
   constants) → live-install via the skills CLI, then normalize symlinks so the
   live tree behaves identically to the fixture tree.

### Cache invalidation

`isCommittedFixtureUsable()` deep-equals `meta.json` against the **e2e**
constants (`SKILLS_CLI_VERSION`, `AZURE_SKILLS_REPO`, `AZURE_SKILL_NAMES` in
`e2e/constants.ts` — these are independent of the app's runtime
`src/shared/constants.ts` version). On any mismatch it returns `false` and setup
falls back to a live install — so a drifted fixture is never silently served.

> **Note:** the gate keys off _provenance_ (version + repo + skill list), not the
> tarball's _contents_. If `microsoft/azure-skills` changes upstream while the
> pinned version stays the same, regenerate manually (below).

### Regenerating the fixture

Run after bumping `SKILLS_CLI_VERSION` / changing `AZURE_SKILL_NAMES` in
`e2e/constants.ts`, or to pick up upstream skill content changes:

```bash
pnpm gen:e2e-snapshot   # = E2E_GEN_SNAPSHOT=1 pnpm test:e2e
```

This does a live install, normalizes symlinks + lock timestamps + file mtimes for
byte-reproducibility, drops the transient npm cache, writes the tarball + meta
sidecar, then runs the full suite against the freshly-captured fixture. Commit the
regenerated `fixtures/azure-skills-snapshot.*` pair.

## Running

```bash
pnpm test:e2e          # build + run (uses the committed fixture, hermetic)
pnpm test:e2e:headed   # same, headed
```

`spec/update-detection.e2e.ts` uses a loopback update feed and isolated updater
metadata. It seeds the legacy `autoDownloadUpdates: true` setting and verifies
that startup, repeated checks and live settings changes request no artifact until
Download is clicked. The fake ZIP then returns 404, so the spec observes Update
Error without staging or installing an update. The flow records video in the test output.

`spec/skills-tree.e2e.ts` adds two throwaway skills with three nested files under the isolated HOME. It verifies Tree-to-Inspector navigation, List/Tree continuity, temporary Files-tab intent and view preference persistence across a real Electron restart. New fixture files never overwrite hardlinked snapshot content. Manual visual QA additionally attaches `playwright-cli` to the isolated Electron CDP port and records the expand/preview/collapse flow; screenshots alone are not motion evidence.

## Real-filesystem lane

`spec-real/real-filesystem.e2e.ts` is intentionally outside the default
`spec/` tree. It verifies the production chain that the hermetic lane cannot:
real GitHub download, real global lock file, real Continue symlink, real
Marketplace UI, and displayed state equal to independently measured filesystem
truth.

```bash
env -u ELECTRON_RUN_AS_NODE pnpm test:e2e:real-fs
```

By default the test creates a throwaway `HOME`, runs there, and deletes it. It
never skips, needs no setup, and needs network access to GitHub. CI runs it after
`pnpm test:e2e`.

### Against your real HOME

To check the same chain next to your own skills, opt in. Do this only when you
allow the app to install and then delete the throwaway `azure-ai` skill on this
machine:

```bash
env -u ELECTRON_RUN_AS_NODE E2E_REAL_HOME=1 pnpm test:e2e:real-fs
```

This mode skips before any mutation when `azure-ai` already exists in the
canonical source/lock/any agent path/app trash, or when `~/.continue/skills` is
missing. A skip means nothing was tested. It
uses a temporary Electron `userData` directory, so app settings and Chromium
storage do not touch the real profile. `PATH` points at an empty test-created
directory as a tripwire for PATH-resolved `npx`/Node/git/gh delegation; that is
strong evidence for the intended dependency check, though not a proof against a
hypothetical absolute-path subprocess.

What may be mutated during a passing run:

- `~/.agents/skills/azure-ai` (installed, then deleted)
- `~/.continue/skills/azure-ai` (symlink installed, then removed)
- the real skills lock entry for `azure-ai` (added, then pruned after the app's
  15-second undo window)

What must not be mutated: `~/.claude/skills` and `~/.cursor/skills`. The test
snapshots their top-level entries before the run and compares them after
install, after delete, and at final cleanup. It never selects Claude Code and
never writes to Cursor. A transient protected write that is completely reverted
between two comparison checkpoints cannot be detected. If a failure leaves
`azure-ai` behind, inspect the test
output before removing anything manually; cleanup is identity-guarded and stops
when ownership is ambiguous.

## QA matrix lane (hermetic, ADR-0003 endgame gate)

`playwright.matrix.config.ts` runs the operation×state matrix: 614 unique
satisfiable patterns expanded to exactly **1000 executions**, asserting after
every operation that displayed state equals independently measured filesystem
truth. Every worker boots its own loopback GitHub fixture server — nothing
touches the real HOME, real GitHub, or the azure snapshot.

```bash
# Full matrix (builds first):
pnpm test:e2e:matrix

# Warm iteration — skip the rebuild when only test code changed:
pnpm test:e2e:matrix:warm

# List every execution id without booting Electron:
MATRIX_LIST=1 pnpm test:e2e:matrix:warm

# Replay exactly one pattern (copy-paste from any failure line):
MATRIX_PATTERN="update/single/universal/clean/seeded" pnpm test:e2e:matrix:warm

# Run one operation family:
MATRIX_FAMILY=update pnpm test:e2e:matrix:warm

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
`enumerate.ts`. The lane is hermetic; a live-GitHub smoke, if ever added, must
be a separately named opt-in command with zero credit toward the hermetic
count.
