import { z } from 'zod'

import {
  BackgroundSettingsSchema,
  DEFAULT_BACKGROUND_SETTINGS,
} from './backgrounds'
import {
  AGENT_IDS,
  APP_ICON_IDS,
  CODE_THEME_IDS,
  DEFAULT_APP_ICON_ID,
  DEFAULT_CODE_THEME_ID,
  WINDOW_OPACITY_MAX_PERCENT,
  WINDOW_OPACITY_MIN_PERCENT,
  TERMINAL_APP_IDS,
  WINDOW_OPACITY_MODE_OPTIONS,
} from './constants'
import type { AgentId, Brand } from './types'
import { toPixelHeight, toPixelWidth } from './types'

/**
 * Defense-in-depth floor for a persisted startup window size. Set well
 * below the BrowserWindow runtime resize floor (`minWidth: 800` /
 * `minHeight: 600` in `src/main/index.ts`) — those constrain the
 * interactive resize and constructor sizing, which is the real UX
 * boundary. This 400px floor is intentionally distinct: it's a sanity
 * check that catches a corrupted or hand-edited `settings.json`
 * carrying a nonsense value (e.g. `{ width: 0 }`) before it ever
 * reaches the launch path. Exported so tests can pin to it instead of
 * duplicating the literal.
 */
export const WINDOW_SIZE_MIN_DIMENSION = 400

/**
 * Bounds for the Markdown reading-mode body font size (CSS px). The default
 * matches the preview's prior `text-sm` (14px) base so existing installs render
 * identically; the range keeps a hand-edited settings file from requesting an
 * unreadably small or oversized body. Markdown-embedded code fences scale with
 * this size (they are `react-markdown`, not the Shiki preview pane).
 */
export const MARKDOWN_FONT_SIZE_MIN_PX = 12
export const MARKDOWN_FONT_SIZE_MAX_PX = 22
export const MARKDOWN_FONT_SIZE_DEFAULT_PX = 14

/**
 * Bounds for the syntax-highlighted code preview font size (CSS px). The
 * default matches the preview pane's prior `text-[13px]` so existing installs
 * render identically. Governs the dedicated Shiki preview pane only.
 */
export const CODE_FONT_SIZE_MIN_PX = 11
export const CODE_FONT_SIZE_MAX_PX = 20
export const CODE_FONT_SIZE_DEFAULT_PX = 13

/** Non-defaulting opacity schemas keep unrelated IPC patches from resetting saved modes or sections. */
export const WINDOW_OPACITY_MODE_SCHEMA = z.enum(WINDOW_OPACITY_MODE_OPTIONS)
export const WINDOW_OPACITY_PERCENT_SCHEMA = z
  .number()
  .int()
  .min(WINDOW_OPACITY_MIN_PERCENT)
  .max(WINDOW_OPACITY_MAX_PERCENT)

/**
 * Non-defaulting preview font-size schemas shared by disk and IPC boundaries.
 * `SettingsSchema` adds the persisted default; the IPC schema keeps them
 * optional so an unrelated partial write does not reset the user's font size.
 */
export const MARKDOWN_FONT_SIZE_SCHEMA = z
  .number()
  .int()
  .min(MARKDOWN_FONT_SIZE_MIN_PX)
  .max(MARKDOWN_FONT_SIZE_MAX_PX)
export const CODE_FONT_SIZE_SCHEMA = z
  .number()
  .int()
  .min(CODE_FONT_SIZE_MIN_PX)
  .max(CODE_FONT_SIZE_MAX_PX)

/**
 * Persisted startup window size. `undefined` means "no preference —
 * use the app's launch default". Values are CSS pixels matching what
 * `BrowserWindow.getBounds()` returns (DPR is handled by Electron).
 *
 * Captured from the main window's current bounds when the user clicks
 * "Use current window size" in Settings → General. Cleared when the
 * user clicks "Reset to default".
 */
const windowSizeSchema = z
  .object({
    width: z
      .number()
      .int()
      .min(WINDOW_SIZE_MIN_DIMENSION)
      .transform(toPixelWidth),
    height: z
      .number()
      .int()
      .min(WINDOW_SIZE_MIN_DIMENSION)
      .transform(toPixelHeight),
  })
  .optional()

/**
 * Forgiving disk-side schema for `hiddenAgentIds`.
 *
 * Pre-filters against `AGENT_IDS` via `transform` instead of validating
 * with `z.enum(AGENT_IDS)`: if an upstream Skills CLI sync removes an
 * agent that was previously hidden, the stale id silently falls out of
 * the array rather than rejecting the whole settings file. With strict
 * enum validation, ONE bad id makes `loadSettings()` fall back to
 * defaults — wiping every other field too (default tab, terminal,
 * window size). The `.includes` cast is needed because `.includes` on
 * a `readonly` tuple narrows to its literal members.
 *
 * Element type is `z.unknown()` (not `z.string()`) on purpose: a single
 * non-string element in a hand-edited settings.json (e.g. `[123]`)
 * would otherwise fail array-element validation BEFORE `.transform()`
 * ever runs, taking the entire `SettingsSchema.parse()` down with it
 * — the same blast-radius bug that strict-enum validation has. The
 * `typeof === 'string'` filter inside transform handles the bad
 * element while keeping the rest of the file intact.
 *
 * Also dedupes — `areSettingsEqual` uses length-then-membership for
 * set-equality, which would false-positive if one side had duplicates
 * (e.g. a hand-edited settings.json with `["cursor","cursor"]` would
 * compare equal to a different 2-element list sharing one member). The
 * Set drop is cheap and keeps the equality contract honest.
 *
 * NOTE: this is the DISK schema. The IPC boundary uses a strict
 * `z.array(z.enum(AGENT_IDS))` — renderers should only ever emit valid
 * ids, and an invalid id at that layer is a bug rather than a schema-
 * evolution event.
 */
const HIDDEN_AGENT_IDS_SCHEMA = z
  .array(z.unknown())
  .transform((arr): AgentId[] => {
    const valid = arr.filter(
      (id): id is AgentId =>
        typeof id === 'string' && (AGENT_IDS as readonly string[]).includes(id),
    )
    return Array.from(new Set(valid))
  })
  .default([])

/**
 * App-wide user settings schema.
 *
 * - `defaultSkillTab`: right-pane tab on initial render of a skill detail.
 *   Both the Settings window's General section and the SkillDetail tab
 *   buttons read and write this — last-used tab becomes the default next
 *   time the app opens.
 * - `preferredTerminal`: which macOS terminal app the "Open in Terminal"
 *   action launches. `'custom'` defers to `customTerminalAppName`.
 * - `customTerminalAppName`: free-form macOS app name forwarded to
 *   `open -a <name>`. Trimmed and length-capped (1..64) at the schema
 *   boundary so a malformed value cannot reach `spawn`. Only consulted
 *   when `preferredTerminal === 'custom'`.
 * - `windowSize`: persisted startup window size. `undefined` means
 *   "use the app's launch default" (and lets the main process keep its
 *   prior `maximize()` behavior). When set, the main window opens at
 *   the saved size — clamped to the current display work area so a
 *   saved size from a wider monitor never opens off-screen on a smaller
 *   one.
 * - `windowBackgroundOpacityPercent`: shared background opacity in Entire mode;
 *   0 reveals the desktop fully; 100 restores the opaque palette. Text never fades.
 * - `windowOpacityMode`: shares background opacity across the window (`entire`)
 *   or applies independent section values (`section`); both sets are preserved.
 * - `leftSectionOpacityPercent`, `centerSectionOpacityPercent`, `rightSectionOpacityPercent`:
 *   bounded opacity percentages for the sidebar, main content, and detail inspector.
 * - `markdownFontSizePx`: body font size (CSS px) for the file preview's
 *   Markdown reading mode. Heading/code sizes scale proportionally (em).
 * - `codeFontSizePx`: font size (CSS px) for the Shiki syntax-highlighted
 *   code preview pane.
 * - `codeThemeId`: which curated Shiki light/dark theme pair the code
 *   preview uses (see `CODE_THEME_DEFINITIONS`). The pane always picks the
 *   light or dark variant to match the app theme.
 * - `appIconId`: icon shown in the Dock, the app switcher and Finder
 *   (see `APP_ICON_DEFINITIONS`). An unknown id, for example of an icon that a
 *   later version removed, becomes `default` and leaves the other fields alone.
 * - `hiddenAgentIds`: agents the user has chosen to hide from the
 *   sidebar's installed list. Pure visibility toggle — the agent's
 *   skills folder and symlinks are unaffected.
 *   Validated against `AGENT_IDS` so a stale id from a prior version
 *   (e.g. an agent removed upstream by a Skills CLI sync) is silently
 *   dropped on parse rather than surfacing as a phantom hidden entry.
 * - `autoDownloadUpdates`: legacy value retained for settings compatibility.
 *   Updates always require explicit download and install actions, even when
 *   an older version persisted `true` before the Auto Updates pane was removed.
 *
 * Adding a field here requires widening `IPC_ARG_SCHEMAS['settings:set']`
 * in `src/main/ipc/ipc-schemas.ts` in lockstep — that schema is `.strict()`
 * so unknown keys are rejected at the IPC boundary (defense in depth).
 *
 * @example
 * SettingsSchema.parse({}).windowOpacityMode // 'entire'; legacy settings keep their existing appearance
 */
export const SettingsSchema = z.object({
  defaultSkillTab: z.enum(['files', 'info']).default('files'),
  preferredTerminal: z.enum(TERMINAL_APP_IDS).default('terminal'),
  customTerminalAppName: z.string().trim().min(1).max(64).optional(),
  windowSize: windowSizeSchema,
  windowBackgroundOpacityPercent: WINDOW_OPACITY_PERCENT_SCHEMA.default(
    WINDOW_OPACITY_MAX_PERCENT,
  ),
  windowOpacityMode: WINDOW_OPACITY_MODE_SCHEMA.default('entire'),
  leftSectionOpacityPercent: WINDOW_OPACITY_PERCENT_SCHEMA.default(
    WINDOW_OPACITY_MAX_PERCENT,
  ),
  centerSectionOpacityPercent: WINDOW_OPACITY_PERCENT_SCHEMA.default(
    WINDOW_OPACITY_MAX_PERCENT,
  ),
  rightSectionOpacityPercent: WINDOW_OPACITY_PERCENT_SCHEMA.default(
    WINDOW_OPACITY_MAX_PERCENT,
  ),
  markdownFontSizePx: MARKDOWN_FONT_SIZE_SCHEMA.default(
    MARKDOWN_FONT_SIZE_DEFAULT_PX,
  ),
  codeFontSizePx: CODE_FONT_SIZE_SCHEMA.default(CODE_FONT_SIZE_DEFAULT_PX),
  codeThemeId: z.enum(CODE_THEME_IDS).default(DEFAULT_CODE_THEME_ID),
  // `.catch`, not `.default`: one unknown id would reset the whole file.
  appIconId: z.enum(APP_ICON_IDS).catch(DEFAULT_APP_ICON_ID),
  hiddenAgentIds: HIDDEN_AGENT_IDS_SCHEMA,
  // Preserve legacy data without letting it enable automatic downloads.
  autoDownloadUpdates: z.boolean().default(false),
  // Old installations start without an image; each parse receives a fresh owned-library array.
  background: BackgroundSettingsSchema.default(() => ({
    ...DEFAULT_BACKGROUND_SETTINGS,
    uploads: [],
  })),
})

/**
 * App-wide user settings persisted by the main process at
 * `app.getPath('userData')/settings.json`. Renderers cache this in
 * Redux but never write directly — see `src/main/services/settings.ts`
 * and the `settings:get` / `settings:set` IPC handlers.
 * @example
 * {
 *   defaultSkillTab: 'files',
 *   preferredTerminal: 'iterm',
 *   windowSize: { width: 1280, height: 800 },
 *   windowBackgroundOpacityPercent: 90,
 *   windowOpacityMode: 'section',
 *   leftSectionOpacityPercent: 85,
 *   centerSectionOpacityPercent: 90,
 *   rightSectionOpacityPercent: 95,
 *   markdownFontSizePx: 14,
 *   codeFontSizePx: 13,
 *   codeThemeId: 'github',
 *   appIconId: 'default',
 *   hiddenAgentIds: ['claude-code'],
 *   autoDownloadUpdates: false,
 * }
 */
export type Settings = z.infer<typeof SettingsSchema>

/**
 * One settings change of a window. Main sends it back with the result, so the
 * window knows its own change from one that another window made.
 * @example '9b2e4a5c-1f7d-4c3b-8e6a-0d5f2b7c9e11'
 */
export type SettingsRequestId = Brand<string, 'SettingsRequestId'>

/** @example toSettingsRequestId(crypto.randomUUID()) */
export const toSettingsRequestId = (value: string): SettingsRequestId =>
  value as SettingsRequestId

/**
 * @description Generic preferences accepted by `settings:set`; Main-owned background mutations use dedicated IPC.
 * @example { defaultSkillTab: 'info' }
 */
export type SettingsPatch = Partial<Omit<Settings, 'background'>>

/**
 * Default settings used when `settings.json` is missing or fails
 * Zod validation. Kept here (not derived from `.parse({})`) so the
 * defaults are visible to both main and renderer without instantiating
 * Zod at module-load time.
 */
export const DEFAULT_SETTINGS: Settings = {
  defaultSkillTab: 'files',
  preferredTerminal: 'terminal',
  windowBackgroundOpacityPercent: WINDOW_OPACITY_MAX_PERCENT,
  windowOpacityMode: 'entire',
  leftSectionOpacityPercent: WINDOW_OPACITY_MAX_PERCENT,
  centerSectionOpacityPercent: WINDOW_OPACITY_MAX_PERCENT,
  rightSectionOpacityPercent: WINDOW_OPACITY_MAX_PERCENT,
  markdownFontSizePx: MARKDOWN_FONT_SIZE_DEFAULT_PX,
  codeFontSizePx: CODE_FONT_SIZE_DEFAULT_PX,
  codeThemeId: DEFAULT_CODE_THEME_ID,
  appIconId: DEFAULT_APP_ICON_ID,
  hiddenAgentIds: [],
  autoDownloadUpdates: false,
  background: DEFAULT_BACKGROUND_SETTINGS,
}
