/**
 * Key used by `@laststance/redux-storage-middleware` to persist + rehydrate
 * Redux state in `localStorage`. Duplicated as a literal string in
 * `src/renderer/index.html` because the pre-hydration bootstrap script runs
 * before the bundle loads and cannot import modules.
 * `src/renderer/src/bootstrap.test.ts` guards `PERSIST_STORAGE_KEY` and
 * `COLOR_PRESET_CHROMA` against drift between this module and the inline
 * IIFE — rename or retune either and the test fails.
 * @example localStorage.getItem(PERSIST_STORAGE_KEY)
 */
export const PERSIST_STORAGE_KEY = 'skills-desktop-state'

/**
 * Current persisted-state schema version. Bumping this triggers
 * `migrateState` in `src/renderer/src/redux/migrations.ts` for users whose
 * stored payload carries an older version. Must stay in lockstep with the
 * `version` option passed to `createStorageMiddleware` in `store.ts`.
 *
 * History:
 *  - v0 → v1: theme `{presetType,chroma}` collapsed to a single `chroma` scalar.
 *  - v1 → v2: no change left. It clamped the size of the Quick Actions widget,
 *    which v8 removes.
 *  - v2 → v3: theme gained `modePreference: 'light' | 'dark' | 'system'`.
 *    Existing payloads only carry `mode`, so the migration seeds
 *    `modePreference` from it (e.g. mode='dark' → modePreference='dark').
 *    "system" is opt-in, never inherited from a pre-v3 user — they explicitly
 *    picked light or dark before, so we keep that pin.
 *  - v3 → v4: dashboard widget `{w,h}` clamped upward — the Symlink Health
 *    widget's `minSize.h` grew 2 → 3 so its action row ("Scan issues") no
 *    longer clips against the card's bottom edge. Without this clamp, persisted
 *    layouts violate the new minSize and react-grid-layout silently re-clamps
 *    them mid-render, jolting saved positions (see `clampPersistedWidgetSizes`).
 *  - v4 → v5: `protect.items` went from `SkillName[]` to `ProtectedSkill[]`,
 *    so a lock can remember the inode behind the name and survive a rename.
 *    The migration wraps each persisted name; it cannot invent an inode, so
 *    upgraded locks carry no identity until the first scan backfills them.
 *  - v5 → v6: introduce bookmark category definitions. Existing links retain their order and values.
 *  - v6 → v7: the Marketplace left the app. Drop the `trending` and `whats-new`
 *    dashboard widgets, remove a page only when that emptied it, and point
 *    bookmarks saved from skills.sh at their GitHub repository.
 *  - v7 → v8: drop the `welcome` and `quick-actions` dashboard widgets, and the
 *    Actions page when that emptied it. Also drop `dashboard.welcomeDismissed`.
 */
export const PERSIST_STATE_VERSION = 8

/**
 * Chroma value applied to OKLCH tokens for fully-saturated (color) presets.
 * `--theme-chroma: 0` collapses every surface to grayscale, reproducing the
 * shadcn "neutral" look without maintaining a parallel HSL block.
 *
 * Value chosen for sRGB safety: 0.16 at L=0.7 (the highest-L primary token)
 * keeps every hue in the 12-preset palette inside sRGB gamut on standard
 * monitors. Anything higher clips for amber/yellow/lime (~100°) and
 * cyan/sky/blue (~200-250°), forcing the browser to gamut-map and breaking
 * perceived hue fidelity. Display-P3 monitors (most Retina Macs) can handle
 * more, but we optimize for the lowest-common display.
 *
 * @example
 * oklch(0.7 var(--theme-chroma) var(--theme-hue)) // primary accent
 */
export const COLOR_PRESET_CHROMA = 0.16

/**
 * Chroma scalar for "tinted neutral" presets — the shadcn-baseColor
 * lookalikes (zinc / slate / stone / mauve). Sits between pure neutral
 * (chroma=0) and full color (chroma=COLOR_PRESET_CHROMA=0.16) so the tint
 * is perceptible on the saturated tokens (primary/accent/ring at L=0.7)
 * while backgrounds (L=0.12) collapse to a near-grey that lines up with
 * shadcn's published baseColor swatches.
 *
 * Value rationale: 0.05 × the smallest --chroma-N step (--chroma-5 = 0.111)
 * lands at ~0.0055 — within rounding distance of shadcn's official zinc
 * baseColor `oklch(0.141 0.005 285.823)`. At L=0.7 (primary), the same
 * 0.05 reads as "subtly tinted gray," not "saturated color," matching
 * shadcn's design contract for baseColor.
 *
 * Why not larger: any value above ~0.08 reintroduces the "is this teal or
 * zinc?" ambiguity that the tinted-vs-color distinction exists to prevent.
 * Why not smaller: below ~0.03 the four hue families collapse to visually
 * indistinguishable grayscale and the swatches become meaningless filler.
 *
 * Note for users picking the `red` color preset: the destructive token
 * still uses its own theme-invariant red (`oklch(0.55 0.2 25)`), so an
 * error button next to a red CTA loses some affordance. That's a deliberate
 * trade-off — keeping destructive theme-invariant matters more than
 * preventing this one collision.
 *
 * @example
 * oklch(0.7 var(--theme-chroma) var(--theme-hue)) // primary, with --theme-chroma=0.05
 */
export const TINTED_NEUTRAL_CHROMA = 0.05

/**
 * Theme preset definitions. Each entry drives a single row in the
 * ThemeSelector and provides the three values Redux needs to compute
 * `--theme-hue` / `--theme-chroma` on `<html>`:
 *  - `hue`     : OKLCH hue angle (0–360). Meaningless when `chroma === 0`.
 *  - `chroma`  : `0` (pure neutral), `TINTED_NEUTRAL_CHROMA` (shadcn-style
 *                baseColor tint), or `COLOR_PRESET_CHROMA` (full color).
 *  - `mode`    : Present only on neutral / tinted-neutral presets where
 *                dark/light is baked in; omitted for color presets so
 *                `toggleMode` can flip freely.
 *  - `label`   : UI title (sentence-cased).
 *
 * The color hues are a 12-hue ring plus the
 * shadcn extras (pink / red / emerald / fuchsia / magenta) that fill the
 * larger gaps in that ring. Tinted neutral entries are
 * explicit dark/light pairs because shadcn's baseColors have hand-tuned
 * chroma-per-mode in their published palette (we approximate with one
 * shared chroma + the L value baked into globals.css).
 *
 * Neutral entries keep their `neutral-dark` / `neutral-light` keys so
 * persisted state from older app versions migrates without renaming.
 */
export const THEME_PRESETS = {
  // ── Color presets (light/dark agnostic, full chroma) ──
  // Hues are spaced ~15-30° apart to stay perceptually distinct in OKLCH.
  // Order = clockwise around the color wheel starting from rose.
  rose: { hue: 350, chroma: COLOR_PRESET_CHROMA, label: 'Rose' },
  pink: { hue: 15, chroma: COLOR_PRESET_CHROMA, label: 'Pink' },
  red: { hue: 25, chroma: COLOR_PRESET_CHROMA, label: 'Red' },
  orange: { hue: 45, chroma: COLOR_PRESET_CHROMA, label: 'Orange' },
  amber: { hue: 70, chroma: COLOR_PRESET_CHROMA, label: 'Amber' },
  yellow: { hue: 95, chroma: COLOR_PRESET_CHROMA, label: 'Yellow' },
  lime: { hue: 125, chroma: COLOR_PRESET_CHROMA, label: 'Lime' },
  green: { hue: 145, chroma: COLOR_PRESET_CHROMA, label: 'Green' },
  emerald: { hue: 160, chroma: COLOR_PRESET_CHROMA, label: 'Emerald' },
  teal: { hue: 175, chroma: COLOR_PRESET_CHROMA, label: 'Teal' },
  cyan: { hue: 195, chroma: COLOR_PRESET_CHROMA, label: 'Cyan' },
  sky: { hue: 220, chroma: COLOR_PRESET_CHROMA, label: 'Sky' },
  blue: { hue: 250, chroma: COLOR_PRESET_CHROMA, label: 'Blue' },
  indigo: { hue: 275, chroma: COLOR_PRESET_CHROMA, label: 'Indigo' },
  violet: { hue: 300, chroma: COLOR_PRESET_CHROMA, label: 'Violet' },
  fuchsia: { hue: 325, chroma: COLOR_PRESET_CHROMA, label: 'Fuchsia' },
  magenta: { hue: 340, chroma: COLOR_PRESET_CHROMA, label: 'Magenta' },

  // ── Pure neutral (shadcn default, no tint) ──
  'neutral-dark': {
    hue: 0,
    chroma: 0,
    mode: 'dark' as const,
    label: 'Neutral Dark',
  },
  'neutral-light': {
    hue: 0,
    chroma: 0,
    mode: 'light' as const,
    label: 'Neutral Light',
  },

  // ── Tinted neutral (shadcn baseColor lookalikes) ──
  // Hue values picked to match the published shadcn baseColor swatches and
  // to stay perceptually distinct from each other at the low
  // TINTED_NEUTRAL_CHROMA tint (min gap 25°, same spacing as slate↔zinc):
  //   stone → warm sand-gray         (60)
  //   olive → yellow-green gray      (105)
  //   sage  → green gray             (150)
  //   steel → cool cyan-blue gray    (200)
  //   slate → blue-gray              (240)
  //   zinc  → cool purple-gray       (265, ~`oklch(0.141 0.005 285.823)`)
  //   mauve → purple-pink gray       (320)
  //   plum  → pink-purple gray       (345)
  //   clay  → warm terracotta-gray   (20)
  // All nine families share TINTED_NEUTRAL_CHROMA so they form a coherent
  // tier between pure neutral and full color. Each surfaces as one family
  // swatch in the ThemeSelector (dark/light resolved from the active mode).
  'zinc-dark': {
    hue: 265,
    chroma: TINTED_NEUTRAL_CHROMA,
    mode: 'dark' as const,
    label: 'Zinc Dark',
  },
  'zinc-light': {
    hue: 265,
    chroma: TINTED_NEUTRAL_CHROMA,
    mode: 'light' as const,
    label: 'Zinc Light',
  },
  'slate-dark': {
    hue: 240,
    chroma: TINTED_NEUTRAL_CHROMA,
    mode: 'dark' as const,
    label: 'Slate Dark',
  },
  'slate-light': {
    hue: 240,
    chroma: TINTED_NEUTRAL_CHROMA,
    mode: 'light' as const,
    label: 'Slate Light',
  },
  'stone-dark': {
    hue: 60,
    chroma: TINTED_NEUTRAL_CHROMA,
    mode: 'dark' as const,
    label: 'Stone Dark',
  },
  'stone-light': {
    hue: 60,
    chroma: TINTED_NEUTRAL_CHROMA,
    mode: 'light' as const,
    label: 'Stone Light',
  },
  'mauve-dark': {
    hue: 320,
    chroma: TINTED_NEUTRAL_CHROMA,
    mode: 'dark' as const,
    label: 'Mauve Dark',
  },
  'mauve-light': {
    hue: 320,
    chroma: TINTED_NEUTRAL_CHROMA,
    mode: 'light' as const,
    label: 'Mauve Light',
  },
  'clay-dark': {
    hue: 20,
    chroma: TINTED_NEUTRAL_CHROMA,
    mode: 'dark' as const,
    label: 'Clay Dark',
  },
  'clay-light': {
    hue: 20,
    chroma: TINTED_NEUTRAL_CHROMA,
    mode: 'light' as const,
    label: 'Clay Light',
  },
  'olive-dark': {
    hue: 105,
    chroma: TINTED_NEUTRAL_CHROMA,
    mode: 'dark' as const,
    label: 'Olive Dark',
  },
  'olive-light': {
    hue: 105,
    chroma: TINTED_NEUTRAL_CHROMA,
    mode: 'light' as const,
    label: 'Olive Light',
  },
  'sage-dark': {
    hue: 150,
    chroma: TINTED_NEUTRAL_CHROMA,
    mode: 'dark' as const,
    label: 'Sage Dark',
  },
  'sage-light': {
    hue: 150,
    chroma: TINTED_NEUTRAL_CHROMA,
    mode: 'light' as const,
    label: 'Sage Light',
  },
  'steel-dark': {
    hue: 200,
    chroma: TINTED_NEUTRAL_CHROMA,
    mode: 'dark' as const,
    label: 'Steel Dark',
  },
  'steel-light': {
    hue: 200,
    chroma: TINTED_NEUTRAL_CHROMA,
    mode: 'light' as const,
    label: 'Steel Light',
  },
  'plum-dark': {
    hue: 345,
    chroma: TINTED_NEUTRAL_CHROMA,
    mode: 'dark' as const,
    label: 'Plum Dark',
  },
  'plum-light': {
    hue: 345,
    chroma: TINTED_NEUTRAL_CHROMA,
    mode: 'light' as const,
    label: 'Plum Light',
  },
} as const

/**
 * Agent definitions synced with vercel-labs/skills CLI v1.12.2
 * Source: https://github.com/vercel-labs/skills/blob/main/src/agents/definitions.ts
 *
 * - `id`: Internal ID used in this app (used for state, checkbox values)
 * - `cliId`: Skills CLI agent identifier (used for --agent flag)
 * - `name`: Display name shown in UI
 * - `installDir`: Home subdir where the CLI installs skills globally for
 *   this agent. Mirrors the parent of the CLI's `globalSkillsDir`. Used by
 *   a Skills CLI sync to detect upstream divergence.
 * - `scanDir`: Home subdir this app scans for the agent's OWN symlinks.
 *   Diverges from `installDir` for every agent whose `globalSkillsDir`
 *   resolves to the universal source `~/.agents/skills` (most agents since
 *   CLI 1.12.1): if `scanDir` aliased the source, the scanner would
 *   surface every source skill as a "valid local skill" of those agents
 *   (the v0.13.0 regression). Those agents keep their own former skills dir
 *   here, so links and copies already on disk stay visible. Required on every
 *   entry so a Skills CLI sync must consider it for new agents — no silent
 *   fallback.
 *
 * When id !== cliId, the internal id stays stable for persisted state while
 * cliId tracks the upstream CLI agent key (kept for Skills CLI syncs).
 */
export const AGENT_DEFINITIONS = [
  // Agents supported by skills CLI (synced from agents.ts)
  {
    id: 'claude-code',
    cliId: 'claude-code',
    name: 'Claude Code',
    installDir: '.claude',
    scanDir: '.claude',
  },
  {
    id: 'cursor',
    cliId: 'cursor',
    name: 'Cursor',
    installDir: '.agents',
    scanDir: '.cursor',
  },
  {
    id: 'codex',
    cliId: 'codex',
    name: 'Codex',
    installDir: '.agents',
    scanDir: '.codex',
  },
  {
    id: 'gemini-cli',
    cliId: 'gemini-cli',
    name: 'Gemini CLI',
    installDir: '.agents',
    scanDir: '.gemini',
  },
  {
    id: 'opencode',
    cliId: 'opencode',
    name: 'OpenCode',
    installDir: '.agents',
    scanDir: '.config/opencode',
  },
  {
    id: 'github-copilot',
    cliId: 'github-copilot',
    name: 'GitHub Copilot',
    installDir: '.agents',
    scanDir: '.copilot',
  },
  {
    id: 'cline',
    cliId: 'cline',
    name: 'Cline',
    installDir: '.agents',
    scanDir: '.cline',
  },
  {
    id: 'roo',
    cliId: 'roo',
    name: 'Roo Code',
    installDir: '.agents',
    scanDir: '.roo',
  },
  {
    id: 'amp',
    cliId: 'amp',
    name: 'Amp',
    installDir: '.agents',
    scanDir: '.config/agents',
  },
  {
    id: 'goose',
    cliId: 'goose',
    name: 'Goose',
    installDir: '.agents',
    scanDir: '.config/goose',
  },
  {
    // Display renamed to Devin Desktop (Windsurf rebrand, Cognition 2026-06-02).
    // id/cliId/dirs stay 'windsurf': upstream CLI has NOT renamed the agent and
    // the ~/.codeium/windsurf path is still live during the transition (the app
    // observes both ~/.devin and ~/.windsurf coexisting on disk).
    id: 'windsurf',
    cliId: 'windsurf',
    name: 'Devin Desktop',
    installDir: '.agents',
    scanDir: '.codeium/windsurf',
  },
  {
    id: 'continue',
    cliId: 'continue',
    name: 'Continue',
    installDir: '.continue',
    scanDir: '.continue',
  },
  {
    id: 'trae',
    cliId: 'trae',
    name: 'Trae',
    installDir: '.trae',
    scanDir: '.trae',
  },
  {
    id: 'junie',
    cliId: 'junie',
    name: 'Junie',
    installDir: '.agents',
    scanDir: '.junie',
  },
  {
    id: 'kilo',
    cliId: 'kilo',
    name: 'Kilo Code',
    installDir: '.agents',
    scanDir: '.kilo',
  },
  {
    id: 'openhands',
    cliId: 'openhands',
    name: 'OpenHands',
    installDir: '.agents',
    scanDir: '.openhands',
  },
  {
    id: 'neovate',
    cliId: 'neovate',
    name: 'Neovate',
    installDir: '.neovate',
    scanDir: '.neovate',
  },
  {
    id: 'qoder',
    cliId: 'qoder',
    name: 'Qoder',
    installDir: '.agents',
    scanDir: '.qoder',
  },
  {
    id: 'zencoder',
    cliId: 'zencoder',
    name: 'Zencoder',
    installDir: '.agents',
    scanDir: '.zencoder',
  },
  {
    id: 'pochi',
    cliId: 'pochi',
    name: 'Pochi',
    installDir: '.agents',
    scanDir: '.pochi',
  },
  {
    id: 'adal',
    cliId: 'adal',
    name: 'AdaL',
    installDir: '.adal',
    scanDir: '.adal',
  },
  {
    // id≠cliId: upstream (CLI 1.5.10) renamed the --agent value to
    // 'kimi-code-cli' and moved its globalSkillsDir to the universal source
    // (~/.agents/skills). Internal `id` stays 'kimi-cli' to preserve persisted
    // Redux state; scanDir diverges to '.kimi' per the v0.13.0 universal guard.
    id: 'kimi-cli',
    cliId: 'kimi-code-cli',
    name: 'Kimi Code CLI',
    installDir: '.agents',
    scanDir: '.kimi',
  },
  {
    id: 'bob',
    cliId: 'bob',
    name: 'IBM Bob',
    installDir: '.bob',
    scanDir: '.bob',
  },
  {
    id: 'firebender',
    cliId: 'firebender',
    name: 'Firebender',
    installDir: '.agents',
    scanDir: '.firebender',
  },
  {
    id: 'antigravity',
    cliId: 'antigravity',
    name: 'Antigravity',
    // Reads global skills only from ~/.gemini/config/skills, never ~/.agents/skills.
    installDir: '.gemini/config',
    scanDir: '.gemini/config',
  },
  {
    id: 'augment',
    cliId: 'augment',
    name: 'Augment',
    installDir: '.agents',
    scanDir: '.augment',
  },
  {
    id: 'codebuddy',
    cliId: 'codebuddy',
    name: 'CodeBuddy',
    installDir: '.codebuddy',
    scanDir: '.codebuddy',
  },
  {
    id: 'command-code',
    cliId: 'command-code',
    name: 'Command Code',
    installDir: '.agents',
    scanDir: '.commandcode',
  },
  {
    id: 'cortex',
    cliId: 'cortex',
    name: 'Cortex Code',
    installDir: '.snowflake/cortex',
    scanDir: '.snowflake/cortex',
  },
  {
    id: 'crush',
    cliId: 'crush',
    name: 'Crush',
    installDir: '.agents',
    scanDir: '.config/crush',
  },
  {
    id: 'deepagents',
    cliId: 'deepagents',
    name: 'Deep Agents',
    installDir: '.agents',
    scanDir: '.deepagents/agent',
  },
  {
    id: 'droid',
    cliId: 'droid',
    name: 'Droid',
    installDir: '.agents',
    scanDir: '.factory',
  },
  {
    id: 'kiro-cli',
    cliId: 'kiro-cli',
    name: 'Kiro CLI',
    installDir: '.agents',
    scanDir: '.kiro',
  },
  {
    id: 'kode',
    cliId: 'kode',
    name: 'Kode',
    installDir: '.kode',
    scanDir: '.kode',
  },
  {
    id: 'mcpjam',
    cliId: 'mcpjam',
    name: 'MCPJam',
    installDir: '.agents',
    scanDir: '.mcpjam',
  },
  {
    id: 'mistral-vibe',
    cliId: 'mistral-vibe',
    name: 'Mistral Vibe',
    installDir: '.agents',
    scanDir: '.vibe',
  },
  {
    id: 'mux',
    cliId: 'mux',
    name: 'Mux',
    installDir: '.agents',
    scanDir: '.mux',
  },
  {
    id: 'openclaw',
    cliId: 'openclaw',
    name: 'OpenClaw',
    installDir: '.openclaw',
    scanDir: '.openclaw',
  },
  {
    id: 'pi',
    cliId: 'pi',
    name: 'Pi',
    installDir: '.agents',
    // Pi's own user skills live in ~/.pi/agent/skills (its agent directory), not ~/.pi/skills.
    scanDir: '.pi/agent',
  },
  {
    id: 'qwen-code',
    cliId: 'qwen-code',
    name: 'Qwen Code',
    installDir: '.agents',
    scanDir: '.qwen',
  },
  {
    id: 'trae-cn',
    cliId: 'trae-cn',
    name: 'Trae CN',
    installDir: '.trae-cn',
    scanDir: '.trae-cn',
  },
  {
    id: 'warp',
    cliId: 'warp',
    name: 'Warp',
    installDir: '.agents',
    scanDir: '.warp',
  },
  {
    id: 'aider-desk',
    cliId: 'aider-desk',
    name: 'AiderDesk',
    installDir: '.aider-desk',
    scanDir: '.aider-desk',
  },
  {
    id: 'codearts-agent',
    cliId: 'codearts-agent',
    name: 'CodeArts Agent',
    installDir: '.codeartsdoer',
    scanDir: '.codeartsdoer',
  },
  {
    id: 'codemaker',
    cliId: 'codemaker',
    name: 'Codemaker',
    installDir: '.codemaker',
    scanDir: '.codemaker',
  },
  {
    id: 'codestudio',
    cliId: 'codestudio',
    name: 'Code Studio',
    installDir: '.agents',
    scanDir: '.codestudio',
  },
  {
    id: 'devin',
    cliId: 'devin',
    name: 'Devin for Terminal',
    installDir: '.agents',
    scanDir: '.config/devin',
  },
  {
    id: 'dexto',
    cliId: 'dexto',
    name: 'Dexto',
    installDir: '.agents',
    scanDir: '.dexto',
  },
  {
    id: 'forgecode',
    cliId: 'forgecode',
    name: 'ForgeCode',
    installDir: '.agents',
    scanDir: '.forge',
  },
  {
    id: 'hermes-agent',
    cliId: 'hermes-agent',
    name: 'Hermes Agent',
    installDir: '.hermes',
    scanDir: '.hermes',
  },
  {
    id: 'rovodev',
    cliId: 'rovodev',
    name: 'Rovo Dev',
    installDir: '.agents',
    scanDir: '.rovodev',
  },
  {
    id: 'tabnine-cli',
    cliId: 'tabnine-cli',
    name: 'Tabnine CLI',
    installDir: '.agents',
    scanDir: '.tabnine/agent',
  },
  // Community agents added in skills CLI v1.5.10 (synced 2026-06-05).
  {
    id: 'antigravity-cli',
    cliId: 'antigravity-cli',
    name: 'Antigravity CLI',
    installDir: '.agents',
    // The CLI's own folder, which it reads ahead of every shared one, so a copy
    // here wins. SHARED_READ_DIRS holds the folder it shares with Antigravity.
    // Source: https://antigravity.google/docs/customization-discovery?tab=cli
    scanDir: '.gemini/antigravity-cli',
  },
  {
    id: 'astrbot',
    cliId: 'astrbot',
    name: 'AstrBot',
    installDir: '.astrbot/data',
    scanDir: '.astrbot/data',
  },
  {
    id: 'autohand-code',
    cliId: 'autohand-code',
    name: 'Autohand Code CLI',
    installDir: '.agents',
    scanDir: '.autohand',
  },
  {
    id: 'inference-sh',
    cliId: 'inference-sh',
    name: 'inference.sh',
    installDir: '.inferencesh',
    scanDir: '.inferencesh',
  },
  {
    id: 'jazz',
    cliId: 'jazz',
    name: 'Jazz',
    installDir: '.agents',
    scanDir: '.jazz',
  },
  {
    id: 'lingma',
    cliId: 'lingma',
    name: 'Lingma',
    installDir: '.lingma',
    scanDir: '.lingma',
  },
  {
    // Universal-source agent: installs to ~/.agents/skills; scanDir diverges
    // to '.loaf' per the v0.13.0 guard so the scanner reads its own home dir.
    id: 'loaf',
    cliId: 'loaf',
    name: 'Loaf',
    installDir: '.agents',
    scanDir: '.loaf',
  },
  {
    id: 'moxby',
    cliId: 'moxby',
    name: 'Moxby',
    installDir: '.moxby',
    scanDir: '.moxby',
  },
  {
    id: 'ona',
    cliId: 'ona',
    name: 'Ona',
    installDir: '.ona',
    scanDir: '.ona',
  },
  {
    id: 'qoder-cn',
    cliId: 'qoder-cn',
    name: 'Qoder CN',
    installDir: '.agents',
    scanDir: '.qoder-cn',
  },
  {
    id: 'reasonix',
    cliId: 'reasonix',
    name: 'Reasonix',
    installDir: '.agents',
    scanDir: '.reasonix',
  },
  {
    id: 'terramind',
    cliId: 'terramind',
    name: 'Terramind',
    installDir: '.terramind',
    scanDir: '.terramind',
  },
  {
    id: 'tinycloud',
    cliId: 'tinycloud',
    name: 'Tinycloud',
    installDir: '.tinycloud',
    scanDir: '.tinycloud',
  },
  {
    // Universal-source agent: installs to ~/.agents/skills; scanDir diverges
    // to '.zed' per the v0.13.0 guard so the scanner reads its own home dir.
    id: 'zed',
    cliId: 'zed',
    name: 'Zed',
    installDir: '.agents',
    scanDir: '.zed',
  },
  // Community agent added in skills CLI v1.5.16 (synced 2026-07-16).
  {
    id: 'zcode',
    cliId: 'zcode',
    name: 'ZCode',
    installDir: '.agents',
    scanDir: '.zcode',
  },
  // Community agents added in skills CLI v1.5.20 (synced 2026-08-26 JST).
  {
    id: 'grok',
    cliId: 'grok',
    name: 'Grok Build',
    installDir: '.agents',
    scanDir: '.grok',
  },
  {
    id: 'kimchi',
    cliId: 'kimchi',
    name: 'Kimchi',
    installDir: '.agents',
    scanDir: '.config/kimchi/harness',
  },
  // Community agent added in skills CLI v1.5.22 (synced 2026-08-26 JST).
  {
    id: 'minimax-code',
    cliId: 'minimax-code',
    name: 'MiniMax Code',
    installDir: '.agents',
    scanDir: '.minimax',
  },
  // Community agent added in skills CLI v1.5.23 (synced 2026-08-26 JST).
  {
    id: 'posit-assistant',
    cliId: 'posit-assistant',
    name: 'Posit Assistant',
    installDir: '.agents',
    scanDir: '.posit/assistant',
  },
  // Community agents synced with skills CLI v1.6.0 (2026-09-17 JST).
  {
    id: 'fx',
    cliId: 'fx',
    name: 'fx',
    installDir: '.agents',
    scanDir: '.fx',
  },
  {
    id: 'sarvam-code',
    cliId: 'sarvam-code',
    name: 'Sarvam Code',
    installDir: '.agents',
    // Keep the universal source out of this agent's local skill scan.
    scanDir: '.sarvam-code',
  },
] as const

/**
 * Any valid theme preset name — 17 OKLCH hues, 2 pure neutrals, and 18 tinted neutrals (9 families × dark/light).
 * Derived from `THEME_PRESETS` so new presets only need to be added in one
 * place; Redux reducers, selectors, and the ThemeSelector all pick up the
 * widened union automatically.
 * @example 'cyan', 'rose', 'neutral-dark'
 */
export type ThemePresetName = keyof typeof THEME_PRESETS

/** Named chromatic swatches in the display order of the theme and bookmark pickers. */
export const COLOR_PRESET_NAMES = (
  Object.keys(THEME_PRESETS) as ThemePresetName[]
).filter((key) => !('mode' in THEME_PRESETS[key]))

/**
 * Agent IDs used in app state and IPC.
 * Derived from AGENT_DEFINITIONS to stay in sync with skills CLI.
 * @example "claude-code"
 */
export type AgentId = (typeof AGENT_DEFINITIONS)[number]['id']

/**
 * Runtime tuple of every AgentId, derived from AGENT_DEFINITIONS so the
 * two stay in lockstep automatically. A single cast asserts the
 * non-empty tuple shape that `z.enum` requires — `.map()` returns
 * `AgentId[]` which the type system can't narrow further on its own.
 * AGENT_DEFINITIONS is hand-authored with 40+ entries, but the runtime
 * guard below catches the future case where a refactor empties it
 * before the cast can lie about a non-existent first element.
 *
 * Consumed by the IPC `settings:set` schema (strict `z.enum(AGENT_IDS)`)
 * and by the disk-side `HIDDEN_AGENT_IDS_SCHEMA` (forgiving filter that
 * drops stale ids without rejecting the rest of the settings file).
 * @example
 * z.enum(AGENT_IDS).safeParse('claude-code').success // => true
 * z.enum(AGENT_IDS).safeParse('removed-agent').success // => false
 */
const _AGENT_IDS = AGENT_DEFINITIONS.map((definition) => definition.id)
/* v8 ignore next 3 -- defensive: AGENT_DEFINITIONS is a non-empty const array literal, so no runtime input can empty it; only a future refactor would trip this */
if (_AGENT_IDS.length === 0) {
  throw new Error('AGENT_DEFINITIONS must not be empty')
}
export const AGENT_IDS = _AGENT_IDS as unknown as readonly [
  AgentId,
  ...AgentId[],
]

/**
 * Another agent's folder that an agent also uses as its own, as home subpaths.
 * Exists because a row scans one folder: without this, deleting that folder from
 * the other agent's row would silently take this agent's skills too. List only
 * folders the agent's docs name as a main user folder, not compatibility reads.
 * Read by the delete guards in the main process and the renderer.
 * @example
 * SHARED_READ_DIRS['antigravity-cli'] // => ['.gemini/config']
 */
export const SHARED_READ_DIRS: Partial<Record<AgentId, readonly string[]>> = {
  'antigravity-cli': ['.gemini/config'],
}

/**
 * Folders an agent used before its current `scanDir`, as home subpaths.
 * Exists because an agent row scans one folder, so skills left in an older one
 * would otherwise stay invisible while the agent can still load them. Read by the
 * agent scanner (sidebar tooltip) and by the skill manager (update note, removal).
 * Add an entry when a sync moves an agent and `scanDir` cannot keep the old folder.
 * @example
 * FORMER_AGENT_DIRS.kilo // => ['.kilocode']
 */
export const FORMER_AGENT_DIRS: Partial<Record<AgentId, readonly string[]>> = {
  antigravity: ['.gemini/antigravity'],
  kilo: ['.kilocode'],
}

/**
 * Agent display names shown in UI.
 * Derived from AGENT_DEFINITIONS to avoid manual union maintenance.
 * @example "Claude Code"
 */
export type AgentName = (typeof AGENT_DEFINITIONS)[number]['name']

/**
 * Name of the source folder wherever a list names the agents that hold a link.
 * A broken link can be in the source folder itself, and then no agent has it.
 */
export const SOURCE_FOLDER_LABEL = '~/.agents/skills'

/** Who holds a link, for texts: an agent or the source folder. */
export type LinkOwnerName = AgentName | typeof SOURCE_FOLDER_LABEL

/**
 * Agent IDs where G-Stack-managed skills may appear in card-level UI.
 * Currently the team operates G-Stack primarily through Claude Code, with
 * Codex/Cursor included for forward compatibility.
 */
export const GSTACK_BADGE_AGENT_IDS = [
  'claude-code',
  'codex',
  'cursor',
] as const satisfies readonly AgentId[]

/**
 * Canonical GitHub repository URL for G-Stack.
 * Used by the skill-card badge link so users can jump to upstream docs.
 */
export const GSTACK_REPOSITORY_URL = 'https://github.com/garrytan/gstack'

/**
 * Canonical GitHub repository URL for Skills Desktop itself.
 * Used by the sidebar version link and the post-update "What's new" toast
 * to deep-link into the matching `/releases/tag/v<version>` page.
 */
export const SKILLS_DESKTOP_REPOSITORY_URL =
  'https://github.com/laststance/skills-desktop'

/**
 * Legacy standalone key, read only when migrating release-note state into Redux.
 */
export const RELEASE_NOTES_LAST_SEEN_VERSION_KEY =
  'skills-desktop:last-seen-version'

/**
 * Legacy standalone key, retained for migration and rollback of Markdown preview choices.
 */
export const MARKDOWN_PREVIEW_MODE_KEY = 'skills-desktop:markdown-preview-mode'

/** Dedicated middleware envelope for renderer choices, isolated from shared app-state writes. */
export const RENDERER_PREFERENCES_STORAGE_KEY =
  'skills-desktop-renderer-preferences'

/**
 * Agent IDs that use ~/.agents/skills/ directly for global installs (no symlinks needed).
 * Mirrors the skills CLI's `readsCanonicalGlobally()`: agents with a
 * globalSkillsDir and globalReadsCanonical !== false where either skillsDir or
 * globalSkillsDir is '.agents/skills', minus showInUniversalList === false.
 * Source: https://github.com/vercel-labs/skills/blob/main/src/agents/definitions.ts
 *
 * @example
 * // Universal agents read ~/.agents/skills directly, so no per-agent symlink is made:
 * UNIVERSAL_AGENT_IDS.includes('zed') // => true
 */
export const UNIVERSAL_AGENT_IDS = [
  'amp',
  'antigravity-cli',
  'augment',
  'autohand-code',
  'cline',
  'codestudio',
  'codex',
  'command-code',
  'crush',
  'cursor',
  'deepagents',
  'devin',
  'dexto',
  'droid',
  'firebender',
  'forgecode',
  'fx',
  'gemini-cli',
  'github-copilot',
  'goose',
  'grok',
  'jazz',
  'junie',
  'kilo',
  'kimchi',
  'kimi-cli',
  'kiro-cli',
  'loaf',
  'mcpjam',
  'minimax-code',
  'mistral-vibe',
  'mux',
  'opencode',
  'openhands',
  'pi',
  'pochi',
  'posit-assistant',
  'qoder',
  'qoder-cn',
  'qwen-code',
  'reasonix',
  'roo',
  'rovodev',
  'sarvam-code',
  'tabnine-cli',
  'warp',
  'windsurf',
  'zcode',
  'zed',
  'zencoder',
] as const satisfies readonly AgentId[]

/**
 * Curated terminal app identifiers used by the "Open in Terminal" feature.
 * Single source of truth for the `TerminalAppId` type (derived in
 * `src/shared/types.ts` via indexed-access on this tuple) AND the Zod enum
 * in `src/shared/settings.ts` (`z.enum(TERMINAL_APP_IDS)`). Adding a new
 * terminal here automatically widens both — drift is mechanically impossible.
 *
 * Order is the order shown in the Settings → Preferred Terminal `<Select>`.
 * `'custom'` MUST stay last so the "Custom…" option appears at the bottom.
 */
export const TERMINAL_APP_IDS = [
  'terminal',
  'iterm',
  'warp',
  'ghostty',
  'alacritty',
  'kitty',
  'wezterm',
  'custom',
] as const

/**
 * Display names for the curated terminal apps, exactly as macOS LaunchServices
 * registers them under `/Applications`. Used by the main-process IPC handler
 * `folder:openInTerminal` as the argument to `open -a <name>`. We deliberately
 * use display names instead of bundle IDs (`-b com.apple.Terminal`) because
 * vendor bundle IDs drift across Stable / Preview / Insiders rebrands (e.g.,
 * Warp), while LaunchServices keeps the human-facing names stable.
 *
 * The `'custom'` entry is intentionally excluded — when the user picks Custom
 * in Settings, the handler reads `settings.customTerminalAppName` instead.
 *
 * @example
 * spawn('open', ['-a', TERMINAL_APP_DISPLAY_NAMES.iterm, '/Users/me/.agents/skills'])
 */
export const TERMINAL_APP_DISPLAY_NAMES: Record<
  Exclude<(typeof TERMINAL_APP_IDS)[number], 'custom'>,
  string
> = {
  terminal: 'Terminal',
  iterm: 'iTerm',
  warp: 'Warp',
  ghostty: 'Ghostty',
  alacritty: 'Alacritty',
  kitty: 'kitty',
  wezterm: 'WezTerm',
}

/**
 * Human-facing labels for the Settings → General → Preferred Terminal `<Select>`.
 * Diverges from `TERMINAL_APP_DISPLAY_NAMES` in two cases:
 * - `'terminal'` becomes "Terminal (Apple)" because the bare word "Terminal"
 *   is ambiguous next to other vendors in a dropdown.
 * - `'custom'` exists here because it is a UI-only sentinel.
 *
 * The launch-time string MUST come from `TERMINAL_APP_DISPLAY_NAMES`; this
 * record is for rendering only.
 *
 * @example
 * <SelectItem value="terminal">{TERMINAL_APP_UI_LABELS.terminal}</SelectItem>
 * // renders "Terminal (Apple)"
 */
export const TERMINAL_APP_UI_LABELS: Record<
  (typeof TERMINAL_APP_IDS)[number],
  string
> = {
  terminal: 'Terminal (Apple)',
  iterm: 'iTerm',
  warp: 'Warp',
  ghostty: 'Ghostty',
  alacritty: 'Alacritty',
  kitty: 'kitty',
  wezterm: 'WezTerm',
  custom: 'Custom…',
}

/**
 * Native macOS traffic-light inset for hidden-inset BrowserWindows (px).
 * Shared by main and Settings windows so their chrome alignment cannot drift.
 */
export const MACOS_TRAFFIC_LIGHT_POSITION_PX = { x: 16, y: 16 } as const

/**
 * Undo window for bulk skill deletes (ms). The trashService tombstone TTL and
 * the renderer undo-toast duration must stay in lockstep — if the on-disk
 * tombstone expires before the toast, a user's "undo" click races an empty
 * trash directory. Keep both sides importing from this single constant.
 */
export const UNDO_WINDOW_MS = 15_000

/**
 * Extra wait before the post-delete skill-lock rescan (ms), on top of
 * {@link UNDO_WINDOW_MS}. Covers the gap between the toast expiring in the renderer
 * and the main-process evict timer firing for the same tombstone; the scan
 * itself then drains any queued prune, so this only has to absorb clock jitter
 * between two timers, not the CLI call.
 */
export const LOCK_RESCAN_GRACE_MS = 1_000

/**
 * How long a "Copied" affordance stays lit after a successful clipboard write
 * (ms). Shared by every copy-to-clipboard surface (skill Location-path rows)
 * so the confirmation flash has one duration and a new copy button can grep for the contract instead of re-picking a timeout.
 * @example
 * window.setTimeout(() => setCopied(false), COPIED_FEEDBACK_DURATION_MS)
 */
export const COPIED_FEEDBACK_DURATION_MS = 1600

/**
 * Quiet period (ms) a Settings range slider waits after the last drag tick
 * before persisting via the `settings:set` IPC. Collapses a drag's burst of
 * input events into one disk write while the local draft updates instantly.
 * Consumed by `useDraftRangeSetting` for the appearance sliders (opacity,
 * markdown/code font size).
 * @example
 * useDraftRangeSetting(value, def, commit, SETTINGS_RANGE_DEBOUNCE_MS)
 */
export const SETTINGS_RANGE_DEBOUNCE_MS = 120

/** Appearance modes share background-only transparency, either across the window or per section. */
export const WINDOW_OPACITY_MODE_OPTIONS = ['entire', 'section'] as const
/** Background-only opacity spans clear to solid; foreground content never fades. */
export const WINDOW_OPACITY_MIN_PERCENT = 0
export const WINDOW_OPACITY_MAX_PERCENT = 100
/** Frozen legacy bounds used only when {@link loadSettings} migrates old opacity preferences. */
export const LEGACY_WINDOW_OPACITY_MIN_PERCENT = 45
export const LEGACY_WINDOW_BLUR_MAX_RADIUS_PX = 48

/** Background ingestion and crop boundaries are shared by Main validation and gallery feedback. */
export const BACKGROUND_MIN_LONG_EDGE_PX = 1920
export const BACKGROUND_MIN_SHORT_EDGE_PX = 1080
export const BACKGROUND_MAX_UPLOAD_BYTES = 20 * 1024 * 1024
export const BACKGROUND_MAX_UPLOAD_PIXELS = 80_000_000
export const BACKGROUND_PREVIEW_LONG_EDGE_PX = 1920
export const BACKGROUND_THUMBNAIL_LONG_EDGE_PX = 480
export const BACKGROUND_DISPLAY_LONG_EDGE_PX = 3840
export const BACKGROUND_FULL_CROP_PERCENT = 100
export const BACKGROUND_FIRST_APPLY_OPACITY_PERCENT = 60
export const BACKGROUND_TITLE_MAX_LENGTH = 256
export const BACKGROUND_LAYOUTS = ['fill', 'fit', 'tile'] as const
export const BACKGROUND_CROP_ASPECTS = ['original', '16:9', '16:10'] as const
export const BUILTIN_BACKGROUND_IDS = [
  'alpine-lake',
  'misty-forest',
  'pacific-coast',
  'quiet-dunes',
] as const

/**
 * Batch size at which bulk ops surface a live per-item progress counter in the
 * list header. Below this, the final `.fulfilled` toast is a better UX than a
 * flashing "k of n". Main-process `emitProgress` and renderer-side display
 * gate must read the same threshold.
 */
export const BULK_PROGRESS_THRESHOLD = 10

/**
 * Largest skill folder that Protect accepts, because every version is a full
 * copy. The largest Local skill measured for the design was 267 KB.
 */
export const PROTECT_MAX_FOLDER_BYTES = 10 * 1024 * 1024

/** Different versions kept next to the first one. */
export const PROTECT_NEWER_VERSION_LIMIT = 5

/** Days that backups stay after Unprotect. */
export const PROTECT_BACKUP_RETENTION_DAYS = 30

/** Tries to copy a folder that changes during the copy, before an action gives up. */
export const PROTECT_COPY_ATTEMPTS = 3

/**
 * Hard cap on persisted activity-log entries. The main-process store keeps a
 * newest-first ring buffer trimmed to this length so `activity-log.json` cannot
 * grow unbounded; older events fall off the tail. 200 covers weeks of typical
 * add / remove / sync activity while staying small enough to rewrite the whole
 * file atomically on every append.
 */
export const MAX_ACTIVITY_EVENTS = 200

/**
 * Max number of source repositories enumerated individually before the
 * source-repo filter collapses to a count summary. Drives BOTH the toolbar
 * pills (≤ cap → one chip per repo; > cap → a single "from N repos" chip) and
 * the trigger's spelled aria-label (names up to the cap, then ", and M more").
 * One constant keeps the two surfaces' "too many to list" threshold in sync,
 * honouring DESIGN.md's "avoid pill overload" guidance.
 * @example
 * selectedSources.length > SOURCE_FILTER_MAX_VISIBLE_REPOS // collapse pills
 */
export const SOURCE_FILTER_MAX_VISIBLE_REPOS = 3

/**
 * Length above which a repository slug is middle-ellipsised for the COMPACT
 * source-repo filter trigger label only. Space-constrained surfaces (the
 * toolbar trigger) truncate; precision-first surfaces (dropdown rows, filter
 * pills, aria-labels, the bulk-delete confirm dialog) always show the full
 * value. The truncated form is exactly this many chars (12-char head + "..." +
 * 13-char tail = 28), so the label width stays bounded.
 * @example
 * 'very-long-owner-name/extremely-long-repository'.length > REPOSITORY_FACET_LABEL_MAX_CHARS // true → ellipsise
 */
export const REPOSITORY_FACET_LABEL_MAX_CHARS = 28

/**
 * Label for a skill with no `source` repository, shared by the row/bookmark
 * "Local" labels, repo-scope search matching, and the search suggestion list
 * so picking the Local suggestion returns exactly the rows that display it.
 * @example
 * <span>{LOCAL_SOURCE_LABEL}</span> // => "Local"
 */
export const LOCAL_SOURCE_LABEL = 'Local'

/**
 * Curated Shiki light/dark theme pairs offered in Settings → Appearance for the
 * file/code preview pane. `light` / `dark` are the exact Shiki bundled-theme
 * module names (`shiki/themes/<name>.mjs`) — they MUST stay in lockstep with
 * the static imports in `shikiPreview.ts` (a renderer-only drift-guard test
 * asserts every name here is bundled). `id` is the value persisted in
 * `settings.json` (`codeThemeId`); `label` is the picker display string.
 *
 * Each pair is symmetrical (one light + one dark) so the preview recolors
 * correctly whether the app is in light or dark mode — the same `themes:
 * { light, dark }` object Shiki's `codeToHtml` consumes.
 * @example
 * CODE_THEME_DEFINITIONS.find((t) => t.id === 'one') // => { id:'one', label:'One', light:'one-light', dark:'one-dark-pro' }
 */
export const CODE_THEME_DEFINITIONS = [
  { id: 'github', label: 'GitHub', light: 'github-light', dark: 'github-dark' },
  {
    id: 'vs',
    label: 'Visual Studio',
    light: 'light-plus',
    dark: 'dark-plus',
  },
  {
    id: 'vitesse',
    label: 'Vitesse',
    light: 'vitesse-light',
    dark: 'vitesse-dark',
  },
  { id: 'one', label: 'One', light: 'one-light', dark: 'one-dark-pro' },
  {
    id: 'catppuccin',
    label: 'Catppuccin',
    light: 'catppuccin-latte',
    dark: 'catppuccin-mocha',
  },
] as const satisfies readonly {
  id: string
  label: string
  light: string
  dark: string
}[]

/**
 * Persisted code-theme identifier. Derived from CODE_THEME_DEFINITIONS so the
 * Settings schema enum, the picker, and the resolver share one source of truth.
 * @example "github"
 */
export type CodeThemeId = (typeof CODE_THEME_DEFINITIONS)[number]['id']

/**
 * Default code-theme id. GitHub matches the preview pane's prior hard-coded
 * `github-light` / `github-dark` pair, so existing installs render unchanged.
 */
export const DEFAULT_CODE_THEME_ID: CodeThemeId = 'github'

/**
 * Runtime non-empty tuple of every CodeThemeId for `z.enum`, derived from
 * CODE_THEME_DEFINITIONS so the two stay in lockstep automatically. Mirrors the
 * `AGENT_IDS` cast pattern — `.map()` returns `CodeThemeId[]`, which the type
 * system cannot narrow to the non-empty tuple `z.enum` requires.
 * @example
 * z.enum(CODE_THEME_IDS).safeParse('vitesse').success // => true
 */
const _CODE_THEME_IDS = CODE_THEME_DEFINITIONS.map((theme) => theme.id)
/* v8 ignore next 3 -- defensive: CODE_THEME_DEFINITIONS is a non-empty const array literal, so no runtime input can empty it; only a future refactor would trip this */
if (_CODE_THEME_IDS.length === 0) {
  throw new Error('CODE_THEME_DEFINITIONS must not be empty')
}
export const CODE_THEME_IDS = _CODE_THEME_IDS as unknown as readonly [
  CodeThemeId,
  ...CodeThemeId[],
]

/**
 * App icons the user can choose in Settings → Appearance, in the order of the
 * picker. The `id` is saved in `settings.json` (`appIconId`) and is also the
 * file name of the image (`resources/app-icons/<id>.png`) and of the
 * thumbnail (`settings/appIcons/thumbnails/<id>.webp`). Never change an id: the
 * saved choice would fall back to `default`. The numbers have gaps on purpose.
 * @example
 * APP_ICON_DEFINITIONS[1] // => { id: 'icon_03_liquid_glass', label: 'Liquid Glass' }
 */
export const APP_ICON_DEFINITIONS = [
  { id: 'default', label: 'Default' },
  { id: 'icon_03_liquid_glass', label: 'Liquid Glass' },
  { id: 'icon_15_halftone_rocket', label: 'Halftone Rocket' },
  { id: 'icon_16_layered_papercut', label: 'Layered Papercut' },
  { id: 'icon_18_isometric_workshop', label: 'Isometric Workshop' },
  { id: 'icon_19_negative_space_cat', label: 'Negative Space Cat' },
  { id: 'icon_21_pixel_chest', label: 'Pixel Chest' },
  { id: 'icon_32_crayon_robot', label: 'Crayon Robot' },
  { id: 'icon_33_chalk_whale', label: 'Chalk Whale' },
  { id: 'icon_34_neon_infinity', label: 'Neon Infinity' },
  { id: 'icon_35_synthwave_pyramid', label: 'Synthwave Pyramid' },
  { id: 'icon_36_vaporwave_column', label: 'Vaporwave Column' },
  { id: 'icon_37_hologram_jellyfish', label: 'Hologram Jellyfish' },
  { id: 'icon_39_wireframe_torus', label: 'Wireframe Torus' },
  { id: 'icon_40_aurora_gradient', label: 'Aurora Gradient' },
  { id: 'icon_44_crt_prompt', label: 'CRT Prompt' },
  { id: 'icon_52_anime_sky_island', label: 'Anime Sky Island' },
  { id: 'icon_54_tarot_hand', label: 'Tarot Hand' },
  { id: 'icon_55_neumorphic_hub', label: 'Neumorphic Hub' },
  { id: 'icon_59_macro_dewdrop', label: 'Macro Dewdrop' },
  { id: 'icon_63_macaron_stack', label: 'Macaron Stack' },
] as const satisfies readonly { id: string; label: string }[]

/**
 * Persisted app icon identifier.
 * @example "icon_19_negative_space_cat"
 */
export type AppIconId = (typeof APP_ICON_DEFINITIONS)[number]['id']

/** The icon of the app bundle. New profiles and unknown saved ids use it. */
export const DEFAULT_APP_ICON_ID: AppIconId = 'default'

/**
 * Non-empty tuple of every {@link AppIconId} for `z.enum`; same cast as
 * {@link CODE_THEME_IDS}.
 * @example
 * z.enum(APP_ICON_IDS).safeParse('icon_21_pixel_chest').success // => true
 */
export const APP_ICON_IDS = APP_ICON_DEFINITIONS.map(
  (icon) => icon.id,
) as unknown as readonly [AppIconId, ...AppIconId[]]

/**
 * Keyboard shortcuts surfaced read-only in the Settings window's
 * `Keybindings` section. Anything that is actually wired in
 * `src/main/index.ts` (menu accelerators) or via Electron defaults belongs
 * here so the section reflects truth — adding a shortcut to the menu but
 * forgetting to update this list is the failure mode to avoid.
 *
 * `display` is the visual representation (with macOS modifier glyphs); a
 * future custom-keybindings editor would key off `id`.
 */
export const KEYBINDINGS = [
  { id: 'settings:open', action: 'Open settings', display: '⌘,' },
  { id: 'window:close', action: 'Close window', display: '⌘W' },
  { id: 'window:minimize', action: 'Minimize window', display: '⌘M' },
  { id: 'app:quit', action: 'Quit Skills Desktop', display: '⌘Q' },
  { id: 'view:reload', action: 'Reload', display: '⌘R' },
  {
    id: 'view:toggle-inspector',
    action: 'Show or hide the Inspector',
    display: '⌃⌘I',
  },
  {
    id: 'view:toggle-fullscreen',
    action: 'Toggle full screen',
    display: '⌃⌘F',
  },
] as const satisfies readonly {
  id: string
  action: string
  display: string
}[]

/**
 * Pixel floor for the list pane and the Inspector — equals the default 50/50
 * split at the 800px minimum window: (800 content − 272px sidebar) / 2 = 264. A pixel
 * floor (not a percent) so the list header's compact tier and the detail
 * panel's metrics are never squeezed below their designed width; percent
 * floors shrink with the window.
 *
 * At exactly 800px the two floors fill the whole 528px Group, so the
 * Separator can't move — that's intended; there is no spare room to give. If
 * a future change pushes the sum past the group width, the library degrades
 * silently to proportional below-floor sizing (no error is thrown), so keep
 * `2 × PANEL_MIN_WIDTH_PX ≤ minWidth − SIDEBAR_DEFAULT_WIDTH_PX`. A wider
 * sidebar gives way first, see {@link SIDEBAR_MAX_WIDTH_PX}. The floor is in CSS
 * pixels, so the app's zoomIn/zoomOut menu roles shrink the CSS viewport and
 * panels degrade proportionally under zoom — accepted for a desktop utility.
 */
export const PANEL_MIN_WIDTH_PX = 264

/** Smallest sidebar: an agent name keeps about 40px next to its counts. */
export const SIDEBAR_MIN_WIDTH_PX = 240

/** Sidebar width until the user drags its edge, and after a reset. */
export const SIDEBAR_DEFAULT_WIDTH_PX = 272

/**
 * Largest sidebar. The longest agent name fits at about 330px. A narrow window
 * allows less, because the other panes keep {@link PANEL_MIN_WIDTH_PX} each.
 */
export const SIDEBAR_MAX_WIDTH_PX = 480

/**
 * Width every skill card keeps before List and Tree add one more column. It
 * decides only when to add a column: a single column still shrinks to the
 * {@link PANEL_MIN_WIDTH_PX} pane.
 */
export const SKILL_COLUMN_MIN_WIDTH_PX = 336

/** Space between two skill columns, the same as between two card rows. */
export const SKILL_COLUMN_GAP_PX = 12

/** Most skill columns on a wide display; past it the cards grow instead. */
export const SKILL_COLUMN_MAX_COUNT = 4

/**
 * Space between the skill columns and the reserved scrollbar gutter, so the
 * cards end where the list header ends.
 */
export const SKILL_COLUMN_END_INSET_PX = 5
