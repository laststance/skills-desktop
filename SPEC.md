# Skills Desktop - Specification

> Electron app for visualizing installed Skills and symlink status across AI agents

## Overview

Skills Desktop provides a GUI to manage and monitor the skills already on the Mac. It never searches for, downloads or updates skills. It displays the central skill repository (`~/.agents/skills/`) and shows symlink status for each supported AI agent.

## Platform Support

| Platform | Status        |
| -------- | ------------- |
| macOS    | Supported     |
| Windows  | Not supported |
| Linux    | Not supported |

## Language Support

| Language | Status        |
| -------- | ------------- |
| English  | Supported     |
| Japanese | Not supported |
| Others   | Not supported |

## Architecture

### Directory Structure

```
~/.agents/skills/           # Source: Central skill storage (canonical copies)
    ├── skill-a/
    ├── skill-b/
    └── ...

~/.claude/skills/           # Target: Claude Code symlinks
~/.continue/skills/         # Target: Continue symlinks
~/.cursor/skills/           # Cursor's own skills (reads ~/.agents/skills directly, no symlink needed)
~/.codex/skills/            # OpenAI Codex's own skills (reads ~/.agents/skills directly, no symlink needed)
...                         # Other AI agents
```

### Agent Detection

Agents are **auto-detected** by scanning for skills directories at standard paths.
Agent definitions are synced with [vercel-labs/skills CLI](https://github.com/vercel-labs/skills/blob/main/src/agents/definitions.ts).

> **Source of truth**: `AGENT_DEFINITIONS` in `apps/desktop/src/shared/constants.ts`. `cliId`
> is the `--agent` flag passed to the Skills CLI. `Detection Path` mirrors
> the `scanDir` field — i.e. the directory the app scans for that agent's
> own symlinks. Universal agents (Cursor, Cline, etc.) install to
> `~/.agents/skills` but scan their own folder, which avoids surfacing every
> source skill as a "local" skill of those agents (v0.13.0 regression guard).

| Agent              | CLI ID            | Detection Path                      |
| ------------------ | ----------------- | ----------------------------------- |
| Claude Code        | `claude-code`     | `~/.claude/skills/`                 |
| Cursor             | `cursor`          | `~/.cursor/skills/`                 |
| Codex              | `codex`           | `~/.codex/skills/`                  |
| Gemini CLI         | `gemini-cli`      | `~/.gemini/skills/`                 |
| OpenCode           | `opencode`        | `~/.config/opencode/skills/`        |
| GitHub Copilot     | `github-copilot`  | `~/.copilot/skills/`                |
| Cline              | `cline`           | `~/.cline/skills/`                  |
| Roo Code           | `roo`             | `~/.roo/skills/`                    |
| Amp                | `amp`             | `~/.config/agents/skills/`          |
| Goose              | `goose`           | `~/.config/goose/skills/`           |
| Devin Desktop      | `windsurf`        | `~/.codeium/windsurf/skills/`       |
| Continue           | `continue`        | `~/.continue/skills/`               |
| Trae               | `trae`            | `~/.trae/skills/`                   |
| Junie              | `junie`           | `~/.junie/skills/`                  |
| Kilo Code          | `kilo`            | `~/.kilo/skills/`                   |
| OpenHands          | `openhands`       | `~/.openhands/skills/`              |
| Neovate            | `neovate`         | `~/.neovate/skills/`                |
| Qoder              | `qoder`           | `~/.qoder/skills/`                  |
| Zencoder           | `zencoder`        | `~/.zencoder/skills/`               |
| Pochi              | `pochi`           | `~/.pochi/skills/`                  |
| AdaL               | `adal`            | `~/.adal/skills/`                   |
| Kimi Code CLI      | `kimi-code-cli`   | `~/.kimi/skills/`                   |
| IBM Bob            | `bob`             | `~/.bob/skills/`                    |
| Firebender         | `firebender`      | `~/.firebender/skills/`             |
| Antigravity        | `antigravity`     | `~/.gemini/config/skills/`          |
| Augment            | `augment`         | `~/.augment/skills/`                |
| CodeBuddy          | `codebuddy`       | `~/.codebuddy/skills/`              |
| Command Code       | `command-code`    | `~/.commandcode/skills/`            |
| Cortex Code        | `cortex`          | `~/.snowflake/cortex/skills/`       |
| Crush              | `crush`           | `~/.config/crush/skills/`           |
| Deep Agents        | `deepagents`      | `~/.deepagents/agent/skills/`       |
| Droid              | `droid`           | `~/.factory/skills/`                |
| Kiro CLI           | `kiro-cli`        | `~/.kiro/skills/`                   |
| Kode               | `kode`            | `~/.kode/skills/`                   |
| MCPJam             | `mcpjam`          | `~/.mcpjam/skills/`                 |
| Mistral Vibe       | `mistral-vibe`    | `~/.vibe/skills/`                   |
| Mux                | `mux`             | `~/.mux/skills/`                    |
| OpenClaw           | `openclaw`        | `~/.openclaw/skills/`               |
| Pi                 | `pi`              | `~/.pi/agent/skills/`               |
| Qwen Code          | `qwen-code`       | `~/.qwen/skills/`                   |
| Trae CN            | `trae-cn`         | `~/.trae-cn/skills/`                |
| Warp               | `warp`            | `~/.warp/skills/`                   |
| AiderDesk          | `aider-desk`      | `~/.aider-desk/skills/`             |
| CodeArts Agent     | `codearts-agent`  | `~/.codeartsdoer/skills/`           |
| Codemaker          | `codemaker`       | `~/.codemaker/skills/`              |
| Code Studio        | `codestudio`      | `~/.codestudio/skills/`             |
| Devin for Terminal | `devin`           | `~/.config/devin/skills/`           |
| Dexto              | `dexto`           | `~/.dexto/skills/`                  |
| ForgeCode          | `forgecode`       | `~/.forge/skills/`                  |
| Hermes Agent       | `hermes-agent`    | `~/.hermes/skills/`                 |
| Rovo Dev           | `rovodev`         | `~/.rovodev/skills/`                |
| Tabnine CLI        | `tabnine-cli`     | `~/.tabnine/agent/skills/`          |
| Antigravity CLI    | `antigravity-cli` | `~/.gemini/antigravity-cli/skills/` |
| AstrBot            | `astrbot`         | `~/.astrbot/data/skills/`           |
| Autohand Code CLI  | `autohand-code`   | `~/.autohand/skills/`               |
| inference.sh       | `inference-sh`    | `~/.inferencesh/skills/`            |
| Jazz               | `jazz`            | `~/.jazz/skills/`                   |
| Lingma             | `lingma`          | `~/.lingma/skills/`                 |
| Loaf               | `loaf`            | `~/.loaf/skills/`                   |
| Moxby              | `moxby`           | `~/.moxby/skills/`                  |
| Ona                | `ona`             | `~/.ona/skills/`                    |
| Qoder CN           | `qoder-cn`        | `~/.qoder-cn/skills/`               |
| Reasonix           | `reasonix`        | `~/.reasonix/skills/`               |
| Terramind          | `terramind`       | `~/.terramind/skills/`              |
| Tinycloud          | `tinycloud`       | `~/.tinycloud/skills/`              |
| Zed                | `zed`             | `~/.zed/skills/`                    |
| ZCode              | `zcode`           | `~/.zcode/skills/`                  |
| Grok Build         | `grok`            | `~/.grok/skills/`                   |
| Kimchi             | `kimchi`          | `~/.config/kimchi/harness/skills/`  |
| MiniMax Code       | `minimax-code`    | `~/.minimax/skills/`                |
| Posit Assistant    | `posit-assistant` | `~/.posit/assistant/skills/`        |
| fx                 | `fx`              | `~/.fx/skills/`                     |
| Sarvam Code        | `sarvam-code`     | `~/.sarvam-code/skills/`            |

**Detection Logic:**

1. On startup, scan each standard path
2. If directory exists, add agent to sidebar
3. Count symlinks and display in agent row
4. Only show agents that have skills directory present

## Features

### Core Features

- [x] Display source directory (`~/.agents/skills/`)
- [x] Auto-detect installed AI agents (73 agents)
- [x] List all installed skills with metadata
- [x] Show symlink status per skill per agent
- [x] Validate symlink integrity (valid/broken/inaccessible/missing)
- [x] Local skills support with visual distinction

### Dashboard

When no skill is selected, the detail panel renders a customizable, widget-based dashboard (`DashboardCanvas`) as the home view. The skill list stays in the center panel, and the window has no tab bar. The user can hide the panel; a skill opened meanwhile shows in a modal. Layout is a draggable, resizable grid persisted across launches via the Redux `dashboard` slice.

- [x] Widget grid with drag-to-move and resize (edit mode via `DashboardEditToolbar`)
- [x] Widgets keep their width when the Inspector changes: 64px columns, and 6 columns are as wide as the Inspector. What does not fit side by side is stacked, and the saved layout stays (`utils/widgetLayout.ts`)
- [x] Multiple dashboard pages with tab navigation (`DashboardPageTabs`)
- [x] Widget picker with live preview before adding (`WidgetPicker`)
- [x] Keyboard shortcuts for edit-mode actions (`useDashboardKeyboardShortcuts`)
- [x] Layout and page state persisted between sessions

**Built-in widgets:**

| Widget         | Shows                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Skill Stats    | Totals for skills without orphans, linked skills, and agents at a glance                                                       |
| Symlink Health | Valid vs. broken symlinks across all agents, and broken ones in `~/.agents/skills/`; "Scan issues" opens orphan/broken cleanup |
| Agent Coverage | Which agents have which skills — quick matrix view                                                                             |
| Bookmarks      | Saved skills, their optional category and known repository                                                                     |

**Experimental widgets** — hidden from the picker unless `FEATURE_FLAGS.ENABLE_DASHBOARD_EXPERIMENTAL` is enabled:

| Widget            | Shows                                                         |
| ----------------- | ------------------------------------------------------------- |
| Agent Heatmap     | Symlink density per agent visualized as a heatmap             |
| Activity Timeline | Recent add/remove/agent-cleanup events in chronological order |

### Bookmarks

A bookmark keeps a skill's name and repository. When a dead symlink has the name of a usable skill, the list shows the folder name of the skill, and the bookmark still finds it by the name in its `SKILL.md`. Its details compare both with the local skill of the same name:

| Label                         | Meaning                                                                       |
| ----------------------------- | ----------------------------------------------------------------------------- |
| Installed                     | A local skill has this name and the same repository, or the bookmark has none |
| Installed from another source | A local skill has this name, but the lock records another repository          |
| Installed, source unknown     | A local skill has this name, and the lock records no repository               |
| Not installed                 | No local skill has this name                                                  |

The repository link opens in the browser. The app has no install action.

### Symlink Status

| Status       | Symbol | Color           | Description                               |
| ------------ | ------ | --------------- | ----------------------------------------- |
| Valid        | `✓`    | Cyan (#22D3EE)  | Symlink exists and points to valid target |
| Broken       | `◐`    | Amber (#F59E0B) | Symlink exists but target is missing      |
| Inaccessible | `!`    | Amber (#F59E0B) | Symlink target needs manual review        |
| Missing      | `○`    | Gray (#475569)  | No symlink for this agent                 |

**Orphan skill** is a separate concept layered on top of these states: a
skill record whose folder is gone while one or more symlinks to it still
dangle, in agent folders or in `~/.agents/skills/` itself. Surfaced by
`scanOrphanSymlinks` and represented as the per-skill `isOrphan: boolean`
flag — see the [Orphan Skill Cleanup](#orphan-skill-cleanup) section.

### Local Skills Support

Skills can exist in two forms:

| Type   | Location                        | Indicator | Description                          |
| ------ | ------------------------------- | --------- | ------------------------------------ |
| Linked | `~/.agents/skills/` (symlinked) | 🔗        | Skill from central source, symlinked |
| Local  | Agent's own skills dir          | (none)    | Skill created directly in agent dir  |

**Visual Distinction:**

- Agent sidebar shows counts: "3 linked, 1 local"
- Skill list shows 🔗 prefix for symlinked skills (when agent selected)
- Local skills appear without link indicator
- In the Info tab, `Location` shows what the selected agent has beside the source files: `Symlink` or `Local folder`

**Implementation:**

```typescript
// SymlinkInfo now includes isLocal flag
interface SymlinkInfo {
  // ... existing fields
  isLocal: boolean // true = real folder with SKILL.md, false = symlink or nothing
}

// Agent tracks both counts
interface Agent {
  skillCount: number // symlinked skills
  localSkillCount: number // local skills (real folders with SKILL.md)
}
```

### Skill Types

Skills fall into two categories based on their installation path. Both in-app delete paths require reviewed filesystem identity and move the selected source/local folder to the app trash with a 15-second undo window:

| Type        | Installation                   | Lock file tracked                  | In-app delete path                  |
| ----------- | ------------------------------ | ---------------------------------- | ----------------------------------- |
| CLI-managed | `npx skills add <owner/repo>`  | Yes (`~/.agents/.skill-lock.json`) | Move to app trash (undo within 15s) |
| Plain       | Created directly in skills dir | No                                 | Move to app trash (undo within 15s) |

The app detects CLI-managed skills by the `source` field on the Skill record (populated during scan from the lock file). The in-app delete button and bulk-delete flow route both CLI-managed and plain skills through reviewed app-trash deletion.

### Protect

Protect blocks deletion of a Local skill inside and outside the app and keeps backups of it. It works on the disk, in the main process.

**Which skills** — a row offers Protect when the scan sets `Skill.protectableFolders`: no recorded repository, `isSourceUnreadable` not set, a real folder, and a real `SKILL.md`. The main process scans again before it changes anything, and refuses a folder that holds a `.git` or is over 10 MB. A skill that is already protected keeps its control, also when it gets a repository later.

**States** — read from the disk at launch, after every refresh and when the window gets focus:

| State          | Condition                                                                        | Shown as                                                |
| -------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Not protected  | No record                                                                        | `Shield` icon                                           |
| `Protected`    | No folder of the skill has a write bit, and a complete backup exists             | `ShieldCheck` icon and a `Protected` badge              |
| `Needs repair` | The folder is there, but one of the two is not true, or a Restore did not finish | Amber `ShieldAlert` icon and badge                      |
| `Missing`      | The folder is not in its skills folder                                           | A notice above the list with `Restore…` and `Unprotect` |

A skill with a folder in two places has a record for each. While only some are protected, the badge says `Protected 1 of 2`. A protected folder whose `SKILL.md` is gone has no card, so it gets a notice too.

**Backups** — `<userData>/protected-skills/<skill name>-<short id>/` holds `record.json` and `versions/`. The app keeps the first version and the 5 newest different ones, and applies the limit only when a check finds the skill `Protected`. After Unprotect they stay for 30 days. Restore saves the current files as a version first. The record names the restored version until the end, so Repair, Unprotect and a second Protect finish a Restore that was stopped.

**In the app** — Delete, Unlink, the bulk actions, the agent folder delete, both symlink cleanups and the lock prune keep protected skills, links to them, and links that wait for a missing one. A link that leads into a missing skill, for example to a skill in one of its folders, waits for it too. A refused delete has the code `EPROTECTED`.

### Orphan Skill Cleanup

When a skill source directory is deleted (e.g. `rm -rf ~/.agents/skills/foo`) but agent-side symlinks remain, those symlinks dangle as **orphans**. The same happens to a symlink in `~/.agents/skills/` itself when its target goes away. The scanner surfaces both via `scanOrphanSymlinks` and flags the skill record with `isOrphan: true`.

**Detection rules** — `isOrphan` is set when ALL hold:

1. `~/.agents/skills/` has no usable skill with that name
2. No agent folder has a usable skill with that name
3. At least one agent folder, or `~/.agents/skills/` itself, has a dangling symlink with that name

The symlink in `~/.agents/skills/` is not a slot of an agent. It is in `Skill.brokenSourceLink`, and the cleanup channels name its folder with `agentId: null`. When an agent folder still has a usable skill with that name, the row is no orphan, but it keeps `brokenSourceLink`: Symlink Health counts and cleans the link. An agent folder that resolves to `~/.agents/skills/` lists the link in its own slot, and then `brokenSourceLink` stays empty. A symlink loop or a target without read rights is no orphan: the row is `unreadable`.

A symlink is broken when macOS cannot follow it. For a symlink such as `alias/../data` the app goes up from where `alias` leads, as macOS does. Read as text, the target would be another place, and a working symlink would look broken.

The scan leaves out every symlink of an orphan that waits for a missing [protected](#protect) skill, and the record too when no other symlink is left. The one in `~/.agents/skills/` is left out of any row. A usable skill with that name keeps its other such symlinks and marks them with `waitsForRestore`: their slots are taken, so Copy and Create symlink do not offer the agent, but Symlink Health neither counts nor offers them. A notice stands for that skill, and no cleanup may take the symlinks Restore needs. A dead symlink in the place of that skill is another thing: it blocks Restore, so it stays in the list and can be cleaned.

Cleanup checks each symlink by itself, right before it removes it. One that has to stay does not keep the others, and the message says what was removed and why the rest stayed. A folder without `SKILL.md`, a file, or a skill whose name differs in upper and lower case does not stop the cleanup.

A target on a disk that is not connected looks like a deleted one, and a removed symlink does not come back. So the Info tab names the missing target of the symlink in `~/.agents/skills/`, Symlink Health lists every target, and both Symlink Health and Delete say to connect the disk first.

**Visual treatment:**

- Amber border on the orphan skill row (same hue as the `broken` symlink color)
- `orphan` badge after the skill name (`role="img"` + `aria-label` so VoiceOver/NVDA announce the state — bare `<span>` defaults to `role="generic"` which silently drops `aria-label` per ARIA 1.2)

**Cleanup paths:**

| Path                   | Trigger                                                | Scope                                                      |
| ---------------------- | ------------------------------------------------------ | ---------------------------------------------------------- |
| Delete                 | Card or list header, after `Orphan` in the source view | Removes every dangling symlink of the picked orphans       |
| Symlink Health cleanup | Dashboard widget → "Scan issues"                       | Reviews and removes orphan records plus other broken links |

Missing-link recovery is separate from orphan cleanup. The agent menu's "Cleanup missing skills…", also offered in the empty list of an agent, uses `sync:preview` / `sync:execute` with a required `agentId` to recreate only that agent's missing source-skill links. Existing symlinks and real folders are preserved. Global Sync and conflict replacement are unavailable; malformed or legacy requests are rejected before execution.

### Skill Lock

`View .skill-lock.json` on the source folder card opens the skill lock of the skills CLI in a read-only dialog: its path, the text with line numbers in the code theme from Settings, and `Copy`. The button is there only while the file is; launch and Refresh look for it.

- `SourceStats.skillLockPath` holds the path, or `null`. The path is `$XDG_STATE_HOME/skills/.skill-lock.json` when that variable is set, else `~/.agents/.skill-lock.json`, as in the skills CLI.
- `skills:lock:read` takes no argument, so the renderer cannot choose the file. It follows a symlink, reads text up to 512 KB, and never parses, repairs or writes.

### Skill Metadata

Each skill displays:

- **name**: Skill identifier from `SKILL.md` frontmatter
- **description**: Brief description from `SKILL.md` frontmatter. Several YAML lines become one line, and text that is not valid YAML is shown as written
- **path**: Full path to skill directory
- **symlink count**: Number of active symlinks across agents

### Actions

| Action                  | Status  | Notes                                                                                                                      |
| ----------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------- |
| View skill details      | ✅ Done | -                                                                                                                          |
| View symlink status     | ✅ Done | -                                                                                                                          |
| Search installed skills | ✅ Done | Name, repository or description                                                                                            |
| Create symlink          | ✅ Done | Menu of a card or Tree row. Links to the folder, or to the target of the agent's own link, also outside the skills folders |
| Copy                    | ✅ Done | Same menu, and the list header for several skills. Real folders only; a copy appears whole or not at all                   |
| Delete skill            | ✅ Done | Delete button and bulk-delete move reviewed CLI-managed/plain skills to app trash with undo                                |
| Repair broken symlinks  | ✅ Done | Dashboard Symlink Health cleanup reviews and removes safe orphan/broken symlink issues without deleting live source skills |

## Tech Stack

| Component         | Technology                           |
| ----------------- | ------------------------------------ |
| Framework         | Electron                             |
| Frontend          | React + TypeScript                   |
| State Management  | Redux Toolkit                        |
| State Persistence | @laststance/redux-storage-middleware |
| Styling           | Tailwind CSS                         |
| UI Components     | shadcn/ui                            |
| Build             | Vite                                 |
| Package Manager   | pnpm                                 |

## Design System

Based on Terminal Minimal style with OKLCH dynamic theming.

| Token                   | Value                                               |
| ----------------------- | --------------------------------------------------- |
| Font Mono               | JetBrains Mono, falling back to Menlo (not bundled) |
| Font Sans               | `system-ui` (SF Pro on macOS)                       |
| Settings secondary text | `text-settings-description` (14/20px)               |
| Border Radius           | 0.5rem (--radius)                                   |

See [DESIGN.md](DESIGN.md#typography) for the full typography rules, including
the Settings typography roles.

### Theme System

54 visual themes total (37 presets): 34 OKLCH color themes + 2 pure neutral themes + 18 shadcn-baseColor-style tinted neutral themes.

**Theme Types:**

| Type           | Description                                                  | Count                     |
| -------------- | ------------------------------------------------------------ | ------------------------- |
| Color          | OKLCH hue-based dynamic colors (all UI elements tinted)      | 34 (17 hues × 2 modes)    |
| Pure Neutral   | shadcn/ui default gray palette (chroma = 0)                  | 2 (Dark + Light)          |
| Tinted Neutral | shadcn baseColor lookalikes (subtle hue tint, chroma = 0.05) | 18 (9 families × 2 modes) |

**Color Theme Hues (17):**

| Name    | Hue | Example               |
| ------- | --- | --------------------- |
| Rose    | 350 | `oklch(0.7 0.16 350)` |
| Pink    | 15  | `oklch(0.7 0.16 15)`  |
| Red     | 25  | `oklch(0.7 0.16 25)`  |
| Orange  | 45  | `oklch(0.7 0.16 45)`  |
| Amber   | 70  | `oklch(0.7 0.16 70)`  |
| Yellow  | 95  | `oklch(0.7 0.16 95)`  |
| Lime    | 125 | `oklch(0.7 0.16 125)` |
| Green   | 145 | `oklch(0.7 0.16 145)` |
| Emerald | 160 | `oklch(0.7 0.16 160)` |
| Teal    | 175 | `oklch(0.7 0.16 175)` |
| Cyan    | 195 | `oklch(0.7 0.16 195)` |
| Sky     | 220 | `oklch(0.7 0.16 220)` |
| Blue    | 250 | `oklch(0.7 0.16 250)` |
| Indigo  | 275 | `oklch(0.7 0.16 275)` |
| Violet  | 300 | `oklch(0.7 0.16 300)` |
| Fuchsia | 325 | `oklch(0.7 0.16 325)` |
| Magenta | 340 | `oklch(0.7 0.16 340)` |

**Tinted Neutral Families (9):**

shadcn-baseColor lookalikes — subtle hue tint at `chroma = 0.05` puts the
background at ~`chroma 0.0055` (matches shadcn's `oklch(0.141 0.005 285.823)`
zinc value) while accents at L=0.7 read as "subtly tinted gray." Useful
when you want the shadcn baseColor look without committing to a fully
saturated theme.

| Family | Hue | Character            |
| ------ | --- | -------------------- |
| Clay   | 20  | Warm terracotta-gray |
| Stone  | 60  | Warm sand-gray       |
| Olive  | 105 | Yellow-green gray    |
| Sage   | 150 | Green gray           |
| Steel  | 200 | Cool cyan-blue gray  |
| Slate  | 240 | Blue-gray            |
| Zinc   | 265 | Cool purple-gray     |
| Mauve  | 320 | Purple-pink-gray     |
| Plum   | 345 | Pink-purple gray     |

Each family ships with a `-dark` and `-light` preset (e.g. `zinc-dark`,
`zinc-light`) that bakes in the mode, mirroring the shape of the existing
`neutral-dark` / `neutral-light` entries.

### CSS Variables

**Color Theme (OKLCH with `var(--theme-hue)`):**

All colors dynamically tinted based on hue. Backgrounds use low chroma (0.02) for subtle tint, accents use high chroma (0.18) for vibrant color.

```css
/* .theme-color.dark */
--background: oklch(0.12 0.02 var(--theme-hue)); /* Deep, subtly tinted */
--foreground: oklch(0.98 0.01 var(--theme-hue)); /* Near white */
--card: oklch(0.18 0.025 var(--theme-hue)); /* Elevated surface */
--primary: oklch(0.7 0.18 var(--theme-hue)); /* Vibrant accent */
--secondary: oklch(0.25 0.03 var(--theme-hue)); /* Subtle accent */
--muted: oklch(0.25 0.03 var(--theme-hue)); /* Muted surface */
--muted-foreground: oklch(0.65 0.02 var(--theme-hue));
--border: oklch(0.3 0.025 var(--theme-hue));
--destructive: oklch(0.55 0.2 25); /* Fixed red hue */
```

**Neutral Theme (HSL, shadcn/ui defaults):**

Classic gray-based palette with no hue tinting.

```css
/* .theme-neutral.dark */
--background: hsl(222.2 84% 4.9%);
--foreground: hsl(210 40% 98%);
--card: hsl(222.2 84% 4.9%);
--primary: hsl(210 40% 98%);
--secondary: hsl(217.2 32.6% 17.5%);
--muted: hsl(217.2 32.6% 17.5%);
--muted-foreground: hsl(215 20.2% 65.1%);
--border: hsl(217.2 32.6% 17.5%);
--destructive: hsl(0 62.8% 30.6%);
```

### Pencil ↔ CSS Variable Mapping

| Pencil Token   | CSS Variable       | Notes                 |
| -------------- | ------------------ | --------------------- |
| bg-primary     | --background       | App background        |
| bg-surface     | --card             | Card/elevated surface |
| bg-elevated    | --secondary        | Secondary surface     |
| bg-inset       | --muted            | Inset/recessed area   |
| accent         | --primary          | Primary accent color  |
| accent-hover   | --ring             | Focus ring            |
| text-primary   | --foreground       | Primary text          |
| text-secondary | --muted-foreground | Secondary text        |
| border-default | --border           | Default border        |

**State Management:**

| Aspect       | Technology                           |
| ------------ | ------------------------------------ |
| State        | Redux Toolkit                        |
| Persistence  | @laststance/redux-storage-middleware |
| Side Effects | Redux Toolkit Listener Middleware    |
| Storage Key  | `skills-desktop-state`               |

**Theme State Shape:**

```typescript
type ThemePresetType = 'color' | 'neutral'

interface ThemeState {
  hue: number // 0-360 (OKLCH hue, only for 'color' type)
  mode: 'light' | 'dark'
  preset: string // e.g., "cyan", "neutral-dark"
  presetType: ThemePresetType
}

// Default theme: neutral-dark
const initialState: ThemeState = {
  hue: 195,
  mode: 'dark',
  preset: 'neutral-dark',
  presetType: 'neutral',
}
```

**CSS Class Structure:**

```css
/* Color themes: OKLCH with dynamic --theme-hue */
.theme-color.dark {
  /* All vars use oklch() with var(--theme-hue) */
}
.theme-color.light {
  /* Light mode OKLCH values */
}

/* Neutral themes: shadcn/ui default HSL values */
.theme-neutral.dark {
  /* All vars use hsl() static values */
}
.theme-neutral.light {
  /* Light mode HSL values */
}
```

**Theme Switching Logic:**

Theme switching is implemented via Redux Toolkit's `listenerMiddleware`:

```typescript
// apps/desktop/src/renderer/src/redux/listener.ts
listenerMiddleware.startListening({
  matcher: isAnyOf(setTheme, setColorTheme, setNeutralTheme, toggleMode),
  effect: async (_action, listenerApi) => {
    const { hue, mode, presetType } = listenerApi.getState().theme
    const root = document.documentElement

    // Apply theme type class
    root.classList.toggle('theme-color', presetType === 'color')
    root.classList.toggle('theme-neutral', presetType === 'neutral')

    // Apply hue for color themes
    if (presetType === 'color') {
      root.style.setProperty('--theme-hue', String(hue))
    }

    // Apply mode
    root.classList.toggle('dark', mode === 'dark')
    root.classList.toggle('light', mode === 'light')
  },
})
```

**Theme Selector UI:**

- Location: Sidebar header (right side of "Skills Desktop" title)
- Features:
  - Light/Dark toggle (for color themes)
  - 17 color palette buttons
  - Neutral Dark/Light buttons (shadcn/ui defaults)

## IPC Communication

### Channels (Renderer → Main)

```typescript
// Invoke pattern (async request/response)
'skills:getAll'       → Promise<Skill[]>
'agents:getAll'       → Promise<Agent[]>
'source:getStats'     → Promise<SourceStats>
'files:list'          → Promise<SkillFile[]>
'files:read'          → Promise<SkillFileContent>

// Agent-scoped missing-link recovery (agentId required)
'sync:preview'        → (options: { agentId: AgentId }) => Promise<SyncPreviewResult>
'sync:execute'        → (options: { agentId: AgentId }) => Promise<SyncExecuteResult>

// Protect (permissions, records and backups are Main-owned)
'protection:check'         → Promise<ProtectionCheckResult>
'protection:protect'       → (options: { paths: string[] }) => Promise<ProtectFoldersResult>
'protection:repair'        → (options: { id }) => Promise<ProtectionActionResult>
'protection:restore'       → (options: { id, versionId }) => Promise<ProtectionActionResult>
'protection:unprotect'     → (options: { id }) => Promise<ProtectionActionResult>
'protection:deleteBackups' → (options: { id }) => Promise<ProtectionActionResult>
'protection:adoptSaved'    → (options: { skills: { name, folder? }[] }) => Promise<AdoptSavedProtectionResult>

// Settings (atomic-write JSON at userData/settings.json)
'settings:open'       → void
'settings:get'        → Promise<Settings>
'settings:set'        → (patch: Partial<Settings>) => Promise<Settings>
'settings:changed'    → (Main → Renderer event, canonical snapshots with superseded self-notifications filtered)
```

### Type Definitions

```typescript
interface Skill {
  name: string
  /** The name in `SKILL.md`, when `name` is the folder name only because a dead symlink has that name. */
  title?: string
  description: string
  path: string
  filesystemIdentity?: FilesystemEntryIdentity
  symlinkCount: number
  symlinks: SymlinkInfo[]
  /** The symlink of this name in `~/.agents/skills/` itself, when its target is gone. No agent slot holds it. */
  brokenSourceLink?: { linkPath: string; targetPath: string }
  /** True when the skill lives under SOURCE_DIR (`~/.agents/skills/`); false for agent-local-only skills. */
  isSource: boolean
  /** True when every entry in `symlinks` is broken AND no real local folder exists — i.e. the skill is gone but symlinks to it still dangle, in agent folders or in `~/.agents/skills/`. Set by `scanOrphanSymlinks`; gates delete/unlink buttons in the renderer. */
  isOrphan: boolean
  /** Short source identifier in `owner/repo` format. @example "vercel-labs/skills" */
  source?: string
  /** Full URL to the source repository. */
  sourceUrl?: string
  /** Real folders Protect can cover. Only for a skill with no recorded repository. */
  protectableFolders?: string[]
}

interface Agent {
  id: string
  name: string
  path: string
  exists: boolean
  skillCount: number
  localSkillCount: number
  filesystemIdentity?: FilesystemEntryIdentity
}

interface FilesystemEntryIdentity {
  kind: 'directory' | 'symlink' | 'file' | 'other'
  dev: number
  ino: number
  size: number
  ctimeMs: number
  mtimeMs: number
}

/** An agent without an entry in `symlinks` does not have the skill. The Info tab shows it as `missing`. */
interface SymlinkInfo {
  agentId: string
  agentName: string
  status: Exclude<SymlinkStatus, 'missing'>
  targetPath?: string
  linkPath: string
  isLocal: boolean
  filesystemIdentity?: FilesystemEntryIdentity
  skillMdSymlinkTarget?: string
  /** The symlink is broken only until Restore brings a missing protected skill back. No cleanup offers it. */
  waitsForRestore?: true
}

type SymlinkStatus = 'valid' | 'broken' | 'inaccessible' | 'missing'

interface SourceStats {
  path: string
  skillCount: number
  totalSize: string
  lastModified: string
}

interface SkillFile {
  name: string
  path: string
  extension: string
  size: number
}

interface SkillFileContent {
  name: string
  content: string
  extension: string
  lineCount: number
}
```

## Redux State

```typescript
interface RootState {
  theme: ThemeState
  skills: SkillsState
  agents: AgentsState
  ui: UIState
  update: UpdateState
  settings: Settings // Main-owned snapshot; renderer applies local edits optimistically.
}

interface SkillsState {
  items: Skill[]
  selected: string | null
  loading: boolean
  error: string | null
  searchQuery: string
}

interface AgentsState {
  items: Agent[]
  selected: string | null
  loading: boolean
}

interface UIState {
  searchQuery: string
  sourceStats: SourceStats | null
  isRefreshing: boolean
}
```

## Project Structure

```
skills-desktop/               # pnpm workspace root (private, no version)
├── package.json              # Delegating scripts + flat `validate`
├── pnpm-workspace.yaml       # packages, catalog (shared dependency versions)
├── pnpm-lock.yaml            # The only lockfile
├── apps/
│   ├── desktop/              # package `skills-desktop` (owns the app version)
│   │   ├── electron.vite.config.ts
│   │   ├── electron-builder.yml
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── tailwind.config.ts
│   │   ├── components.json   # shadcn/ui config
│   │   ├── e2e/              # Playwright Electron suite
│   │   ├── src/
│   │   │   ├── main/                 # Electron main process
│   │   │   │   ├── index.ts
│   │   │   │   ├── ipc/
│   │   │   │   │   ├── handlers.ts
│   │   │   │   │   ├── skills.ts
│   │   │   │   │   ├── agents.ts
│   │   │   │   │   ├── source.ts
│   │   │   │   │   ├── files.ts
│   │   │   │   │   ├── sync.ts           # Sync handlers (agent-scoped via `agentId`)
│   │   │   │   │   ├── settings.ts       # settings:get / set / open IPC
│   │   │   │   │   ├── protection.ts     # Protect: check, protect, repair, restore, unprotect
│   │   │   │   │   └── skillLock.ts      # Stale lock entry scan / prune, and the lock as text
│   │   │   │   ├── updater.ts
│   │   │   │   ├── constants.ts
│   │   │   │   └── services/
│   │   │   │       ├── skillScanner.ts
│   │   │   │       ├── agentScanner.ts
│   │   │   │       ├── symlinkChecker.ts
│   │   │   │       ├── metadataParser.ts
│   │   │   │       ├── fileReader.ts
│   │   │   │       ├── appIcon.ts           # Icon in the Dock, the app switcher and Finder
│   │   │   │       ├── settings.ts          # Atomic-write settings.json + load/parse
│   │   │   │       ├── settingsWindow.ts    # Settings BrowserWindow lifecycle
│   │   │   │       ├── syncService.ts       # Preview/execute per-agent missing-link recovery
│   │   │   │       ├── protection/          # Protect: folder permissions, records, backups
│   │   │   │       ├── skillLockService.ts  # Reads ~/.agents/.skill-lock.json, finds stale entries
│   │   │   │       └── skillManager/        # Skill removal, lock writes and lock recovery
│   │   │   ├── preload/
│   │   │   │   ├── index.ts          # Context bridge
│   │   │   │   └── index.d.ts
│   │   │   ├── renderer/
│   │   │   │   ├── index.html
│   │   │   │   ├── settings/             # Separately-rendered Settings window
│   │   │   │   │   ├── index.html
│   │   │   │   │   ├── main.tsx
│   │   │   │   │   ├── SettingsApp.tsx
│   │   │   │   │   ├── appIcons/         # App icon picker and its thumbnails
│   │   │   │   │   └── sections/
│   │   │   │   │       ├── About.tsx
│   │   │   │   │       ├── Appearance.tsx
│   │   │   │   │       ├── AutoUpdates.tsx
│   │   │   │   │       ├── General.tsx
│   │   │   │   │       ├── Keybindings.tsx
│   │   │   │   │       └── SectionFrame.tsx
│   │   │   │   └── src/
│   │   │   │       ├── main.tsx
│   │   │   │       ├── App.tsx
│   │   │   │       ├── redux/
│   │   │   │       │   └── slices/
│   │   │   │       │       ├── skillsSlice.ts
│   │   │   │       │       ├── agentsSlice.ts
│   │   │   │       │       ├── themeSlice.ts
│   │   │   │       │       ├── uiSlice.ts
│   │   │   │       │       ├── updateSlice.ts
│   │   │   │       │       └── settingsSlice.ts
│   │   │   │       ├── components/
│   │   │   │       │   ├── layout/
│   │   │   │       │   └── ui/             # shadcn/ui components
│   │   │   │       ├── views/
│   │   │   │       ├── hooks/
│   │   │   │       └── styles/
│   │   │   └── shared/
│   │   │       ├── types.ts
│   │   │       ├── constants.ts            # AGENT_DEFINITIONS, THEME_PRESETS, KEYBINDINGS
│   │   │       ├── settings.ts             # SettingsSchema (Zod) + DEFAULT_SETTINGS
│   │   │       ├── ipc-contract.ts         # Typed IPC contract (zod schemas)
│   │   │       └── ipc-channels.ts
│   │   ├── native/
│   │   │   ├── app-icon-dock-tile/         # Dock plug-in: keeps the app icon after quit
│   │   │   └── app-icon-finder/            # Addon: gives Finder the app icon
│   │   └── resources/
│   │       ├── app-icons/                  # Images of the app icon choices, for the Dock and Finder
│   │       ├── backgrounds/
│   │       └── icon.icns
│   └── website/              # Landing page + Unsplash oRPC proxy (Next.js)
└── packages/
    └── unsplash-contract/    # @skills-desktop/unsplash-contract (shared oRPC contract)
```

## Window Configuration

| Property         | Value                                  |
| ---------------- | -------------------------------------- |
| Default Size     | 1200×800                               |
| Minimum Size     | 800×600                                |
| Title Bar Style  | `hiddenInset` (macOS)                  |
| Background Color | `#00000000` (clear native canvas)      |
| Native Opacity   | `1`, including live preference changes |
| Transparency     | Enabled; no macOS vibrancy             |

Pane backgrounds supply the selected alpha through CSS; text, icons, and solid
action fills retain their opacity. See [Window opacity](DESIGN.md#window-opacity)
for opaque boundaries, color correction, and motion requirements.

## Settings Window

A dedicated, separately-rendered Settings window (Inkdrop-style) — not a modal — opened from:

- Sidebar gear icon
- App menu **Settings…** (⌘,)

Both routes converge on the same `BrowserWindow` instance owned by `apps/desktop/src/main/services/settingsWindow.ts`.

**Sections:**

| Section     | Purpose                                                                                |
| ----------- | -------------------------------------------------------------------------------------- |
| About       | App version, updater status, links                                                     |
| Agents      | Hide/show installed agents from the sidebar (visibility-only toggle)                   |
| Appearance  | 0–100% background opacity, background image, preview typography, app icon              |
| AutoUpdates | Update channel and check cadence                                                       |
| General     | Default skill detail tab, preferred terminal, startup window size                      |
| Keybindings | Read-only display sourced from `KEYBINDINGS` in `apps/desktop/src/shared/constants.ts` |

**Persistence:**

User-editable values are stored in `app.getPath('userData')/settings.json` by
`apps/desktop/src/main/services/settings.ts`. Startup {@link loadSettings} and subsequent
{@link saveSettings} calls share one queue. Each edit reads the latest cache,
merges and validates the patch, writes a temporary file, renames it, then replaces the cache.
An individual write failure leaves the previous file and cache available and
does not block later queued saves. {@link DEFAULT_SETTINGS} is the fallback
when the source cannot be read or validated.

Legacy files without `windowBackgroundOpacityPercent` are validated before
migration. Old `windowBackgroundBlurRadius` values 0 / 24 / 48 become 100% /
72% / 45%; existing Section percentages, mode, and other preferences survive.
A present modern opacity field takes precedence. The legacy field is migration
input only and is removed from saved JSON and rejected by the current IPC schema.
Migration writes even when the result equals the defaults. If that write fails,
the original file and validated session values are retained, the failure is
logged, and the next save or launch retries; a migrated file is not rewritten
on every launch.

**Cross-window sync:**

Renderers cache the complete {@link Settings} object in Redux and never write
the file directly. This slice is excluded from localStorage persistence.

1. {@link useSettingsSync} reads `settings:get`, which returns the validated
   cache from {@link getSettings}, and subscribes to `settings:changed`.
2. {@link useUpdateSettings} merges each patch into the latest store snapshot
   immediately, then sends `settings:set` through the preload bridge.
3. {@link registerSettingsHandlers} marks the latest request per sender before
   awaiting the save. Successful changes reach every live window, except the
   sender of a superseded request. The sender still receives its latest saved
   snapshot, so overlapping edits from different windows converge.
   Preload generates a UUID before each `settings:set` call. The optional second
   IPC argument is validated separately from the settings patch and never saved.
   `settings:changed` transports `{ settings, requestId? }`; only the sender's
   notification carries its request ID. Preload discards obsolete self-notifications
   on receipt and passes the plain settings snapshot to renderer subscribers.
   This also covers messages already in transit when a newer local save begins.
4. If the latest request fails, main sends the current canonical cache to its
   live sender before rejecting. A superseded failure sends no self-notification.
5. The renderer adopts a direct save reply only while that request's optimistic
   snapshot is still current. Failures display a themed toast through
   {@link AppToaster}, mounted in both windows. Fallback `settings:get` recovery
   checks snapshot identity before starting and after completion; if recovery
   also fails while still current, the toast offers Reload.
6. The Settings opener remains `window.electron.settings.open()` → `settings:open`.

Appearance ranges keep a local draft and save after 120ms without another
change, or immediately on pointerup, keyup, and blur. Reset saves immediately.
An external source-value update cancels an obsolete pending draft; later blur
cannot revive it. Superseded self-notifications must not cancel a newer draft.
Switching Entire / Section preserves the hidden mode's values.

**Schema:**

{@link SettingsSchema} in `apps/desktop/src/shared/settings.ts` defines the complete contract.
The opacity fields below also share validation with the strict `settings:set`
IPC schema; unrelated patches do not inject defaults for absent fields.

| Field                            | Allowed values      | Default / Reset          | Applies to                             |
| -------------------------------- | ------------------- | ------------------------ | -------------------------------------- |
| `windowOpacityMode`              | `entire`, `section` | `entire` on first launch | Selects which stored values are active |
| `windowBackgroundOpacityPercent` | Integer 0–100       | 100                      | All three panes in Entire mode         |
| `leftSectionOpacityPercent`      | Integer 0–100       | 100                      | Sidebar in Section mode                |
| `centerSectionOpacityPercent`    | Integer 0–100       | 100                      | Main content in Section mode           |
| `rightSectionOpacityPercent`     | Integer 0–100       | 100                      | Inspector in Section mode              |

The `KEYBINDINGS` constant is the single source of truth for the read-only Keybindings section, ensuring the Settings UI never drifts from the actual menu accelerators.

## Menu Bar (Minimal)

- **Edit**: Undo, Redo, Cut, Copy, Paste, Select All
- **Window**: Minimize, Close

## Empty State

### No Skills Installed

When no skills are installed and the Installed filter is set to **All categories**:

- Show "No skills installed" message
- Name the folder to use: "Add a skill folder here, then refresh the list." with `~/.agents/skills`

### Search Miss

Installed search matches the name, repository, or frontmatter description, ignoring case and surrounding whitespace. An exact skill name leads the results in either sort direction. The repository filter further narrows these results in both List and Tree: **Include** shows only the ticked sources, **Exclude** hides them, and `Local` stands for the skills with no recorded repository. The filter lasts until the app closes. Option-click on a repository name excludes that repository. The search field in the repository menu narrows its rows by any part of the name and never changes a tick.

When the list is empty and turning the repository filter off would bring rows back, it says so before any other cause:

- With a search query: `No skills match "{searchQuery}"`, then `1 match is hidden by the repository filter`, with **Show it** and **Clear search**
- Without one: `23 skills are hidden by the repository filter`, with **Show them**

**Show it** / **Show them** turns the repository filter off and keeps the search, agent, type and category.

Otherwise, when the Installed list has an active category filter and no matches, it offers **Clear category filter**. Clearing the category keeps the search and other filters in place.

When **All categories** is selected and a nonblank search query yields no results:

- Show a `SearchX` icon (`h-8 w-8 text-muted-foreground/40`, decorative — `aria-hidden`)
- Echo the query: `No skills match "{searchQuery}"` (`text-sm text-muted-foreground`)
- Offer a ghost "Clear search" button that dispatches `setSearchQuery('')`

The message must recede (never `font-medium` or `text-foreground`) so it doesn't compete with the empty result area. Implemented in `SkillsList.tsx`.

## Auto Update

| Setting           | Value                              |
| ----------------- | ---------------------------------- |
| Provider          | GitHub Releases                    |
| Check on startup  | Yes                                |
| User notification | In-app toast (bottom-right corner) |
| Download timing   | After the user clicks Download     |
| Install timing    | On user-initiated restart          |

The legacy `autoDownloadUpdates` boolean remains readable and writable for settings
compatibility, but its value does not enable automatic downloads. Startup checks,
repeated checks and live changes to that setting still wait for Download. A downloaded
update is not installed on ordinary app quit; Restart now initiates installation.

### Update Toast States

| State       | Icon        | Actions               |
| ----------- | ----------- | --------------------- |
| Available   | Download    | Later, Download       |
| Downloading | Download    | Progress bar (0-100%) |
| Ready       | RefreshCw   | Later, Restart now    |
| Error       | AlertCircle | Dismiss               |

### IPC Events (Main → Renderer)

```typescript
'update:checking' // Update check started
'update:available' // { version, releaseNotes }
'update:not-available' // Already on latest
'update:progress' // { percent }
'update:downloaded' // { version, releaseNotes }
'update:error' // { message }
```

### Redux State

```typescript
interface UpdateState {
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error'
  version: string | null
  releaseNotes: string | null
  progress: number
  error: string | null
  dismissed: boolean
}
```

## Build & Distribution

| Setting      | Value                                        |
| ------------ | -------------------------------------------- |
| Bundle ID    | `io.laststance.skills-desktop`               |
| Notarization | electron-builder built-in (`notarize: true`) |
| Code Signing | Hardened Runtime enabled                     |
| Targets      | macOS arm64 (DMG + ZIP)                      |
| Publish      | GitHub Releases                              |

**Build Command:**

```bash
# Production build with notarization
APPLE_KEYCHAIN_PROFILE=skills-desktop pnpm build:mac
```

## Landing Page

| Setting   | Value                     |
| --------- | ------------------------- |
| Framework | Next.js 16 + Tailwind CSS |
| Directory | `apps/website/`           |
| Deploy    | Vercel (laststance team)  |
| URL       | skills-desktop.vercel.app |

**Sections:**

- Hero with app screenshot
- Feature grid (73 agents, symlink status, 37 theme presets)
- Download CTA linking to GitHub Release
- OG image for social sharing

## Skills CLI Agent List

The app does not run or bundle the skills CLI. It mirrors the CLI's agent list so that it scans the folders the CLI installs into.

**Agent ID Mapping:**

Internal IDs map to CLI identifiers via `AGENT_DEFINITIONS`:

```typescript
// apps/desktop/src/shared/constants.ts
// Agents with their own global folder: installDir === scanDir
{
  id: 'claude-code',
  cliId: 'claude-code',
  name: 'Claude Code',
  installDir: '.claude',
  scanDir: '.claude',
}

// Universal agents (most agents): CLI installs into the universal source,
// but the app scans the agent's own home dir to avoid surfacing every
// source skill as that agent's "local skill" (v0.13.0 regression guard).
{
  id: 'cline',
  cliId: 'cline',
  name: 'Cline',
  installDir: '.agents',
  scanDir: '.cline',
}
```

## File References

- **Design**: `design/skills-desktop.pen` (Pencil MCP)
- **Skills Spec**: https://agentskills.io
- **Skills CLI**: https://github.com/vercel-labs/skills

## Resizable Sidebar

- Dragging the edge of the sidebar changes its width between 240px and 480px. The default is 272px.
- The list and the open Inspector keep at least 264px each, so an 800px window with the Inspector open allows 272px and a 900px window 372px. A saved width that does not fit is shown smaller and comes back when there is room.
- A double-click on the edge and `View > Reset Sidebar Width` go back to the default. The menu command has no shortcut and acts on the main window only.
- `sidebarWidthPx` in renderer preferences holds the width, or `null` for the default. Older versions ignore it.

## Optional Installed Tree

- List and Tree show 1 to 4 columns, the same number in both, chosen by the width of the list: a column is added only while every card keeps 336px. List reads left to right, Tree top to bottom.
- List remains the default. The separate 36px view strip retains its position in either mode; the existing filters and bulk header keep their semantics.
- List and Tree show the same skills, one row each. The source view lists the skills of the source folder; an agent view also lists links that only this agent has, and two such links to one folder are two rows in both modes. The inspected row and file are marked under the skill they were opened from.
- Tree hierarchy is skill → relative directory → previewable file. Search remains skill-metadata search: children never bypass a hidden root. Filename/content search and repository grouping are deferred.
- Root label/Enter inspects the skill. Disclosure/Right expands; Left collapses or moves to the parent. Up/Down/Home/End move keyboard focus only. Directories toggle with Enter/Space; files open in the temporary Files tab of the Inspector or, while it is hidden, of the details modal.
- Root Space, checkbox and Command-click toggle eligible bulk selection; Shift extends the range across filtered eligible roots. Command-A/Escape retain the existing Installed shortcuts. Descendants are never bulk mutation targets. Shift-F10 opens the root actions menu; Tab leaves the tree.
- List/Tree switching preserves search, filters, inspected file and bulk selection. First Tree entry reveals the current visible file without moving keyboard focus. Collapse all appears in Tree only, cancels a pending reveal and performs no filesystem work.
- Loading, empty, partial, missing, denied, size/depth limits and transient failure states are distinct. Retry is manual and keeps a readable subset. Missing roots require Rescan; fixed limits do not invite ineffective retries.
- The view choice persists in renderer preferences with per-field cross-window merge and failed-write retry. Tree rendering failures offer Try again or Use List while leaving the Inspector usable.
