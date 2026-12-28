---
name: skills-cli-sync
description: Sync skills-desktop's AGENT_DEFINITIONS and UNIVERSAL_AGENT_IDS with the upstream vercel-labs/skills CLI, then update docs and validate. Use when mirroring a new upstream skills-CLI release, or when the agent list / universal set drifts from upstream src/agents/definitions.ts.
---

# Skills CLI sync (AGENT_DEFINITIONS)

This app mirrors the agent list of the upstream [`vercel-labs/skills`](https://github.com/vercel-labs/skills)
CLI. When upstream ships a release, `AGENT_DEFINITIONS` and
`UNIVERSAL_AGENT_IDS` in `apps/desktop/src/shared/constants.ts` must be
re-synced, the docs refreshed, and the gates re-run. This skill encodes that
procedure.

> The steps below are **invariant** — they hold for any version bump. Concrete
> counts and agent names belong only to the **"Latest run"** section at the
> bottom; never bake a count into a step.

## Source of truth

- **Upstream:** `src/agents/definitions.ts` (agent list, moved from
  `src/agents.ts` in v1.11.0) and `src/types.ts` (the `AgentConfig` shape) in
  `vercel-labs/skills`.
- **This app:** the JSDoc on `AGENT_DEFINITIONS` and `UNIVERSAL_AGENT_IDS` in
  `apps/desktop/src/shared/constants.ts` is authoritative — read it before
  editing. `AGENTS.md` → **Domain Concepts → Skills CLI** lists the same
  pointers. Don't duplicate those rules here; this skill is the _procedure_.

## Phase 1 — Fetch the upstream agent list (no local clone)

Tags are **`v`-prefixed** (`v1.12.2`; bare `1.12.2` 404s). Fetch the two source
files at the version you're syncing to — reproducible on any machine:

```bash
NEW=1.12.2   # the upstream version you are syncing to
BASE="https://raw.githubusercontent.com/vercel-labs/skills/v${NEW}"
curl -fsSL "$BASE/src/agents/definitions.ts" -o /tmp/agents.ts
curl -fsSL "$BASE/src/types.ts"              -o /tmp/types.ts
```

Use `…/main/…` instead of `v${NEW}` to preview the latest unreleased list.

## Phase 2 — Extraction rules (getting these wrong breaks the sync silently)

- **Join on the upstream `AGENT_SPECS` key** (materialized as `AgentConfig.name`
  at runtime) — it equals the `--agent` flag value and this app's `cliId`. **Not
  `displayName`.** Display names can match while ids diverge.
- Keys can be **quoted / hyphenated** (e.g. `'example-code-cli'`). A
  naive `^\s+\w+: {` regex misses them — parse `AGENT_SPECS` keys including
  single-quoted keys.
- `globalSkillsDir` is either a home-relative string (`'.example/skills'`) or a
  resolver callback receiving `{ home, configHome }` (e.g. `configHome=~/.config`,
  `envHome('<VENDOR_ENV>', '.example', home)`, plus per-vendor helpers).
  Resolve each to a concrete `~/…`-relative path before deriving anything.

For each upstream agent read: key (`cliId`), `displayName`, `globalSkillsDir`,
`skillsDir`, `showInUniversalList`, and `globalReadsCanonical`. Then diff the
upstream key set against the current `cliId` set in `AGENT_DEFINITIONS` to find
**additions, removals, and cliId renames**.

## Phase 3 — The two INDEPENDENT derivation rules (do not conflate)

**Rule A — `installDir` / `scanDir`** (from `globalSkillsDir`):

- `installDir` = the **parent** of `globalSkillsDir`, home-relative.
- `scanDir` = `installDir`, **except** when `globalSkillsDir` resolves to the
  universal source `~/.agents/skills` → `scanDir` diverges to the agent's own
  home, usually `.<name>`. Check the agent's docs when its own skills dir is
  nested (e.g. `.<name>/agent`, when `~/.<name>/agent/skills` is its user skills
  dir and `~/.<name>/skills` is not read). This is the **v0.13.0 guard**: if
  `scanDir` aliased the source, the scanner would surface every shared source
  skill as that agent's own "valid local skill".

**Rule B — `UNIVERSAL_AGENT_IDS`** (upstream `readsCanonicalGlobally()`):

- An id belongs iff `globalSkillsDir !== undefined && globalReadsCanonical !== false && showInUniversalList !== false`
  and **either** `skillsDir` **or** `globalSkillsDir` is `.agents/skills`. The
  `globalSkillsDir` half arrived in v1.12.1. Re-read `readsCanonicalGlobally()`
  on every sync: its body is the rule.
- Because this app manages **global** installs only, an agent that uses
  `.agents/skills` in projects but sets `globalReadsCanonical: false` (reads
  only its own `globalSkillsDir` outside a workspace) must **not** be in
  `UNIVERSAL_AGENT_IDS`, so `InstallModal` offers it as a symlink target.
- An agent can be universal through `skillsDir` alone yet keep its own
  `globalSkillsDir` (so **no** `scanDir` override). Don't assume "universal ⇒
  scanDir diverges". The reverse does hold: `installDir: '.agents'` ⇒ universal
  (`constants.test.ts` checks it).
- When `globalSkillsDir` moves to `~/.agents/skills`, keep the previous
  `installDir` as `scanDir`. Upstream lists it in `legacyGlobalSkillsDirs`, and
  users still have links and copies there. Exception: when that folder belongs to
  another agent's row, use the agent's own folder instead. Check its docs for the
  folders it reads and the order.
- When `scanDir` changes, or an agent has older folders it still reads, list the
  folder that no row scans any more in `FORMER_AGENT_DIRS`. The sidebar tooltip,
  Skill Updates and removal then still cover it.
- When an agent also uses another row's folder as its own, list it in
  `SHARED_READ_DIRS`, so deleting that folder stays blocked for both.

## Phase 4 — Exclusions

Skip an upstream agent when:

- `globalSkillsDir: undefined` — it can't be represented as an install path.
- It's a `showInUniversalList: false` pseudo-agent (a non-real aggregate entry).
- Its `globalSkillsDir` **collides** with another agent's dir → a `scanDir`
  clash that would double-count the shared directory.

`showInUniversalList: false` also excludes an otherwise-eligible agent from
`UNIVERSAL_AGENT_IDS`.

## Phase 5 — Edit `apps/desktop/src/shared/constants.ts`

- **Add / modify `AGENT_DEFINITIONS` entries** (`id`, `cliId`, `name`,
  `installDir`, `scanDir`). Every field is required — no silent fallback.
- **Keep the internal `id` stable when only `cliId` changes.** `id` is the
  Redux/checkbox state key; changing it drops persisted user state.
- **Display-name-only rebrand:** change `name` only; leave `id` / `cliId` /
  `installDir` / `scanDir`. Then grep the renderer for the **old** display name
  and update any UI example/doc that hard-codes it (e.g. a `StatusBadge` JSDoc
  `@example`).
- Update **`UNIVERSAL_AGENT_IDS`** per Phase 3 Rule B.
- Update **`AGENT_PROJECT_SKILL_DIRS`** in `skillManager/discover.ts` until
  `check-discovery-dirs.mjs` (Phase 7) is clean. It lists the folders searched in
  a repository, so it also needs the folders of agents Phase 4 excludes.
- **Do not hand-edit derived values.** `AgentId` / `AGENT_IDS` (z.enum) /
  `AgentName` / `SHARED_AGENT_PATHS` all derive from `AGENT_DEFINITIONS`
  automatically (`SHARED_AGENT_PATHS` guards any folder that several agents read,
  through `scanDir` or `SHARED_READ_DIRS`).
- The app installs/removes/updates/searches skills in-process via `skillManager`
  (no CLI subprocess since ADR-0003). New upstream commands (`run` / `prompt` /
  `sync` / …) need no app change.

## Phase 6 — Update the docs

- **AGENTS.md / CLAUDE.md** — synced version and universal count in the
  _Domain Concepts → Skills CLI_ table.
- **README.md** — the "N AI Agents Supported" count, any renamed display name,
  and the "…and X more" tail.
- **SPEC.md** — the agent table (add new rows, fix renames), every agent-count
  mention, then reflow: `npx prettier --write SPEC.md` (a wider new `cliId` can
  re-pad the whole table — that diff is expected, not churn).
- **Website** — the agent count in `apps/website/public/llms.txt`,
  `src/app/layout.tsx`, `src/components/Hero.tsx` and `Features.tsx`.

## Phase 7 — Validate (all must pass, in order)

```bash
node .claude/skills/skills-cli-sync/reconcile-agents.mjs   # constants ↔ SPEC drift gate
node .claude/skills/skills-cli-sync/check-discovery-dirs.mjs /tmp/agents.ts   # discover.ts ↔ upstream (Phase 1 file)
npx prettier --check README.md SPEC.md AGENTS.md
pnpm validate                                              # lint + test + typecheck + dead-code
pnpm test:e2e                                              # only after validate is green
```

`reconcile-agents.mjs` (shipped beside this file) asserts every
`AGENT_DEFINITIONS` entry has a matching SPEC row on `(cliId, detection-path)`
and that no SPEC row references a removed `cliId`. It exits non-zero on drift,
so it doubles as a CI / pre-PR gate. `check-discovery-dirs.mjs` needs the upstream
file from Phase 1, so it runs only during a sync.

Also confirm no stale references survive:

```bash
git grep -nE "<OLD_VERSION>" -- '*.md' '*.ts'   # e.g. 1\.5\.9 — should be only intentional history
git grep -n "<old display name>" -- '*.ts' '*.tsx'
```

## Phase 8 — Commit

One focused commit, e.g. `chore: sync skills CLI agent definitions to <NEW>`.
Summarize in the body: agents added/removed, any id/cliId migrations,
display-name rebrands, the `UNIVERSAL_AGENT_IDS` delta, and the version bump.
Do not bump `package.json` `version` — releases are owned solely by
`/electron-release`.

---

## Latest run (example — point-in-time, NOT part of the procedure)

**2026-12-28 · v1.11.0 → v1.12.2** (39 agents moved to the universal source, 2 agents left)

- **Agents removed, 75 → 73:** `iflow-cli` (deleted upstream) and `replit` (now
  `globalSkillsDir: undefined`, so Phase 4 excludes it). No additions, no
  id/cliId migrations, no display-name rebrands. `hiddenAgentIds` drops stale
  ids on read and trash restore skips links of unknown agents, so no state
  migration.
- **Install path moves (Rule A):** `globalSkillsDir` became `~/.agents/skills` for
  39 agents (Cursor, Gemini CLI, OpenCode, GitHub Copilot, Roo Code, Amp, Goose,
  Devin Desktop, …). `installDir` → `.agents`; every `scanDir` stays as it was.
- **`antigravity-cli`:** installs to the universal source and scans its own
  `.gemini/antigravity-cli`. The first pass kept `.gemini/config`, which hid the
  folder this CLI reads ahead of all others
  (<https://antigravity.google/docs/customization-discovery?tab=cli>); fixed with
  issue #442. It also reads Antigravity's `.gemini/config`, so that folder is in
  `SHARED_READ_DIRS` and stays guarded.
- **Discovery folders (issue #447):** `AGENT_PROJECT_SKILL_DIRS` had drifted to 30
  missing folders and 1 extra. Now 59, checked by `check-discovery-dirs.mjs`.
- **Universal delta (Rule B, 21 → 50):** upstream widened
  `readsCanonicalGlobally()` to accept `globalSkillsDir === '.agents/skills'`,
  which adds `forgecode` and `jazz`. Non-universal is down to 23 agents.
- **Excluded at this version:** `eve`, `promptscript`, `replit`
  (`globalSkillsDir: undefined`), `universal` (`showInUniversalList: false`),
  `zenflow` (would share zencoder's `~/.zencoder/skills` scan dir).
- **Test fixtures:** the non-universal stand-in is now Continue (Junie turned
  universal); shared-folder tests use Antigravity + Antigravity CLI instead of
  Amp + Replit.
- Gates: `reconcile-agents.mjs` clean (73/73), prettier clean, all 13
  `pnpm validate` gates green (244 files / 3658 desktop tests), e2e green
  (118 tests).

**2026-12-16 · v1.7.4 → v1.11.0** (Antigravity global path + `globalReadsCanonical`, Goose/Zencoder universal)

- **No agent-list change:** the upstream `AGENT_SPECS` key set (79, moved from
  `src/agents.ts` to `src/agents/definitions.ts`) minus the app `cliId` set (75)
  is still the same 4 standing exclusions. Zero app orphans, no id/cliId
  migrations, no display-name rebrands.
- **Install & scan path moves (Rule A):**
  - `antigravity` and `antigravity-cli`: upstream moved `globalSkillsDir` to
    `~/.gemini/config/skills` (`installDir` and `scanDir` → `.gemini/config`).
    Because both share `~/.gemini/config/skills`, `SHARED_AGENT_PATHS` guards it
    automatically, and `skillManager/install.ts` deduplicates `nonUniversalTargets`
    by `skillsDir`.
  - `zencoder`: upstream moved `globalSkillsDir` to `~/.agents/skills`, so
    `installDir` → `.agents` while `scanDir` stays `.zencoder` (v0.13.0 guard).
- **Universal delta (Rule B, net 21 → 21):**
  - Removed `antigravity`, `antigravity-cli` — upstream added
    `globalReadsCanonical: false` (they do not read `~/.agents/skills` globally),
    so `InstallModal` now offers them as global symlink targets.
  - Added `goose` (kept `installDir = scanDir = '.config/goose'`) and `zencoder`
    — both moved `skillsDir` to `.agents/skills` with `globalReadsCanonical !== false`.
- **Excluded at this version:** `eve` and `promptscript`
  (`globalSkillsDir: undefined`), `universal` (`showInUniversalList: false`),
  `zenflow` (`globalSkillsDir` `~/.zencoder/skills` still collides with
  zencoder's `scanDir`).
- **Edits:** updated `apps/desktop/src/shared/constants.ts`, deduplicated
  `nonUniversalTargets` in `apps/desktop/src/main/services/skillManager/install.ts`,
  updated `constants.test.ts` (shared + main), `install.test.ts`, switched
  non-universal test fixtures from Goose to Junie in
  `InstallModal.browser.test.tsx`, `marketplace-install-regression.e2e.ts`,
  `real-home.ts`, `real-filesystem.e2e.ts`, and `e2e/README.md`, updated
  `CLAUDE.md` (`AGENTS.md` symlink), `SPEC.md`, and this skill.
- Gates: `reconcile-agents.mjs` clean (75/75), prettier clean, `pnpm validate`
  green (244 files / 3652 desktop tests), `pnpm test:e2e` green (111 passed,
  7 skipped).

**2026-10-28 · v1.7.0 → v1.7.4** (3 agents moved to the universal source)

- **No agent-list change:** the upstream `name:` set (79) minus the app `cliId`
  set (75) is exactly the 4 standing exclusions. Zero app orphans, no id/cliId
  migrations, no display-name rebrands. `types.ts` is unchanged.
- **Install-path moves (Rule A):** upstream now sets `globalSkillsDir` to
  `~/.agents/skills` for `codex`, `fx` and `pi`. So `installDir` → `.agents`,
  and `scanDir` keeps each agent's own home: `.codex`, `.fx`, and `.pi/agent`
  (Pi's user skills dir).
- **Universal delta (Rule B):** `fx` and `pi` now use `skillsDir:
'.agents/skills'`, so `UNIVERSAL_AGENT_IDS` 19 → 21. `codex` was already
  universal.
- **Excluded at this version:** `eve` and `promptscript`
  (`globalSkillsDir: undefined`), `universal` (`showInUniversalList: false`),
  `zenflow` (dir collides with zencoder's `~/.zencoder/skills`).
- **Edits:** `SKILLS_CLI_VERSION` 1.7.0 → 1.7.4; the e2e pin
  (`marketplace-install-regression.e2e.ts`); AGENTS.md pinned-version cell and
  universal count; the SPEC directory diagram's Codex line. README/SPEC tables
  are unchanged because detection paths follow `scanDir`.
- Gates: `reconcile-agents.mjs` clean (75/75), prettier clean, `pnpm validate`
  green (228 files / 3256 tests), `pnpm test:e2e` green (116 tests).

**2026-08-26 JST · v1.5.18 → v1.5.23** (+4 community agents)

- **+4 agents:** `grok` (Grok Build) and `kimchi` (Kimchi) from v1.5.20,
  `minimax-code` (MiniMax Code) from v1.5.22, and `posit-assistant` (Posit
  Assistant) from v1.5.23. Each keeps its own global skills directory, so
  `installDir = scanDir`; `AGENT_DEFINITIONS` 69 → 73.
- **No migrations/rebrands:** zero app orphans; no id/cliId, path, or
  display-name changes to existing agents. `UNIVERSAL_AGENT_IDS` stays 16
  because all four additions use their own `skillsDir`.
- **Excluded at this version:** `eve` and `promptscript`
  (`globalSkillsDir: undefined`), `universal` (`showInUniversalList: false`),
  `zenflow` (dir collides with zencoder's `~/.zencoder/skills`).
- **Edits:** bumped `SKILLS_CLI_VERSION` 1.5.18 → 1.5.23; updated the e2e pin,
  CLAUDE.md pinned-version cell, README/SPEC agent counts and table, website
  metadata/copy, `llms.txt`, and the website's download links to the current
  v0.27.3 release assets.
- Gates: `reconcile-agents.mjs` clean (73/73), prettier clean, `pnpm validate`
  green (180 files / 2313 tests), `pnpm test:e2e` green (61 tests), website
  lint/build green.

**2026-07-16 · v1.5.13 → v1.5.18** (+1 community agent)

- **+1 agent:** `zcode` (ZCode, added upstream in v1.5.16) — own home dir
  `~/.zcode/skills`, so `installDir = scanDir = '.zcode'` (no universal-source
  divergence). `AGENT_DEFINITIONS` 68 → 69; `UNIVERSAL_AGENT_IDS` stays 16
  (zcode's `skillsDir` is `.zcode/skills`, not `.agents/skills`).
- **No migrations/rebrands:** zero app orphans; no id/cliId or display-name
  changes. Upstream `types.ts` only widened its own AgentName union.
- **Excluded at this version:** `eve` and `promptscript`
  (`globalSkillsDir: undefined`), `universal` (`showInUniversalList: false`),
  `zenflow` (dir collides with zencoder's `~/.zencoder/skills`).
- **Edits:** bumped `SKILLS_CLI_VERSION` 1.5.13 → 1.5.18; bumped the e2e pin
  (`marketplace-install-regression.e2e.ts` literal `skills@1.5.18 add …` +
  comment); bumped the CLAUDE.md Domain-Concepts pinned-version cell; agent
  count 68 → 69 in README/SPEC + website copy (Hero, Features, layout,
  llms.txt — llms.txt was still at a stale 54).
- Gates: `reconcile-agents.mjs` clean (69/69), prettier clean, `pnpm validate`
  green, `pnpm test:e2e` green.

**2026-06-24 · v1.5.11 → v1.5.13** (version pin + excluded upstream agent)

- **No app agent-list change:** upstream `name:` set is 72 and app `cliId` set
  stays 68. The only upstream addition since v1.5.11 that is not already
  mirrored is `eve`, which has `globalSkillsDir: undefined`, so Phase 4 excludes
  it. App orphans remained zero.
- **Unchanged derived sets:** `AGENT_DEFINITIONS` stayed 68,
  `UNIVERSAL_AGENT_IDS` stayed 16, with no `id`/`cliId` migrations and no
  display-name rebrands.
- **Excluded at this version:** `eve` and `promptscript`
  (`globalSkillsDir: undefined`), `universal` (`showInUniversalList: false`),
  `zenflow` (dir collides with zencoder's `~/.zencoder/skills`).
- **Edits:** bumped `SKILLS_CLI_VERSION` 1.5.11 → 1.5.13; bumped the e2e pin
  (`marketplace-install-regression.e2e.ts` literal `skills@1.5.13 add …` +
  comment); bumped the CLAUDE.md/AGENTS.md Domain-Concepts pinned-version cell;
  ignored local `.agents/**` in ESLint so repo-local skill copies do not break
  `pnpm validate`.
- Gates: `reconcile-agents.mjs` clean, prettier clean, `pnpm validate` green,
  `pnpm test:e2e` green (60 tests).

**2026-06-14 · v1.5.10 → v1.5.11** (version-only bump)

- **No agent-list change:** `src/agents.ts` is byte-identical between v1.5.10
  and v1.5.11 (`diff` clean), so `AGENT_DEFINITIONS`, `UNIVERSAL_AGENT_IDS`, and
  every doc agent-count stayed put. Drift gate confirmed: upstream `name:` set
  (71) minus app `cliId` set (68) = exactly the 3 standing exclusions below;
  zero app orphans.
- **Edits:** bumped `SKILLS_CLI_VERSION` 1.5.10 → 1.5.11; bumped the e2e pin
  (`marketplace-install-regression.e2e.ts` literal `skills@1.5.11 add …` +
  comment); bumped the CLAUDE.md Domain-Concepts pinned-version cell.
- **Unchanged history kept verbatim:** the "CLI 1.5.10" / "added in v1.5.10"
  comments in `constants.ts` and the `*.test.ts` files are accurate history of
  _when_ kimi migrated / agents landed — not bumped.
- **Excluded at this version** (still valid, agents.ts unchanged): `promptscript`
  (`globalSkillsDir: undefined`), `universal` (`showInUniversalList: false`),
  `zenflow` (dir collides with zencoder's `~/.zencoder/skills`).
- Gates: `reconcile-agents.mjs` clean, prettier clean, `pnpm validate` +
  `pnpm test:e2e` green.

**2026-06-05 · v1.5.5 → v1.5.10** (PR #204, commit `41b455e`)

- **+14 community agents:** antigravity-cli, astrbot, autohand-code,
  inference.sh, jazz, lingma, loaf, moxby, ona, qoder-cn, reasonix, terramind,
  tinycloud, zed.
- **kimi migration:** `cliId` kimi-cli → kimi-code-cli; `installDir`
  .config/agents → .agents; `scanDir` → .kimi. Internal `id` kept `kimi-cli`
  (state preservation).
- **Windsurf → Devin Desktop:** display name only; the `.codeium/windsurf`
  install/scan path is unchanged (upstream CLI was not renamed).
- **Counts:** `AGENT_DEFINITIONS` 54 → 68; `UNIVERSAL_AGENT_IDS` 13 → 16
  (+antigravity-cli, loaf, zed).
- **`scanDir`-divergent at this version** (Rule A exceptions): cline, dexto,
  kimi-code-cli, loaf, warp, zed.
- **Excluded at this version:** `promptscript` (`globalSkillsDir: undefined`),
  `universal` (`showInUniversalList: false`), `zenflow` (dir collides with
  zencoder's `~/.zencoder/skills`).
- Gates: `pnpm validate` (1376 tests) + `pnpm test:e2e` (55 tests) green.
