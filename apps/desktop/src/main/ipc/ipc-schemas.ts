import { z } from 'zod'

import {
  BackgroundApplyInputSchema,
  BackgroundApplySourceSchema,
  BackgroundLayoutSchema,
  BackgroundOwnedIdSchema,
} from '@/shared/backgrounds'
import {
  AGENT_IDS,
  CODE_THEME_IDS,
  TERMINAL_APP_IDS,
  THEME_PRESETS,
  type ThemePresetName,
} from '@/shared/constants'
import type { IpcInvokeChannel } from '@/shared/ipc-contract'
import {
  CODE_FONT_SIZE_SCHEMA,
  INSTALLED_SEARCH_COUNT_DISPLAY_OPTIONS,
  MARKDOWN_FONT_SIZE_SCHEMA,
  WINDOW_OPACITY_PERCENT_SCHEMA,
  SettingsSchema,
  WINDOW_OPACITY_MODE_SCHEMA,
} from '@/shared/settings'
import { MODE_PREFERENCES, THEME_MODES } from '@/shared/theme'

/**
 * Zod schemas for runtime validation of IPC invoke arguments.
 * Channels not listed here accept no args and skip validation.
 * Keyed by IpcInvokeChannel to auto-match in typedHandle.
 * @example
 * IPC_ARG_SCHEMAS['files:read'] // z.tuple([z.string().min(1)])
 */

const nonEmptyString = z.string().min(1)

/**
 * Absolute POSIX path validator for IPC channels that hand a path to
 * `shell.openPath` / `spawn('open', …)`. The leading-slash refine catches
 * relative paths early (a renderer bug or a tampered call) before they reach
 * the OS — `shell.openPath('relative/path')` resolves against the main
 * process's cwd, which is almost never what the user expects and may escape
 * the agent / source dir entirely.
 *
 * Symlink-loop protection (ELOOP) and not-found handling live in the
 * `folder.ts` handler — this is a syntactic guard only.
 *
 * @example
 * absolutePathArg.parse('/Users/me/.agents/skills') // ok
 * absolutePathArg.parse('relative/path')           // throws ZodError
 */
const absolutePathArg = z
  .string()
  .min(1)
  .refine((p) => p.startsWith('/'), {
    message: 'Path must be absolute (start with /)',
  })

/** Serializable lstat identity captured when a destructive row was reviewed. */
const filesystemEntryIdentitySchema = z.object({
  kind: z.enum(['directory', 'symlink', 'file', 'other']),
  dev: z.number().finite(),
  ino: z.number().finite(),
  size: z.number().finite(),
  ctimeMs: z.number().finite(),
  mtimeMs: z.number().finite(),
})
/**
 * Skill name must not contain path separators (prevents `../` traversal) or
 * null bytes (defense in depth: some libc wrappers truncate at `\0`, which
 * could let `evil\0.good` pass a later string check while opening `evil`).
 */
const skillNameString = z
  .string()
  .min(1)
  .regex(/^[^/\\]+$/, 'Skill name must not contain path separators')
  .refine((s) => !s.includes('\0'), 'Skill name must not contain null bytes')

/**
 * Tombstone id format: `<unix_ms>-<skillName>-<rand8hex>`.
 * Regex blocks path separators in both skillName and rand8 segments so a
 * crafted id cannot escape `TRASH_DIR` when joined.
 * The trailing 8-hex group prevents same-ms entry collisions.
 * @example "1729180800000-theme-generator-a1b2c3d4"
 */
export const tombstoneIdSchema = z
  .string()
  .regex(/^\d+-[^/\\]+-[a-f0-9]{8}$/, 'Invalid tombstone id format')

/** Recorded symlink entry that lived in an agent dir before delete. */
const symlinkRecordSchema = z.object({
  agentId: nonEmptyString,
  linkPath: nonEmptyString,
  target: nonEmptyString,
})

/** Recorded local-copy entry — a real (non-symlink) skill folder under an agent dir. */
const localCopyRecordSchema = z.object({
  agentId: nonEmptyString,
  linkPath: nonEmptyString,
})

/**
 * Legacy v1 manifest (no kind discriminator — always source-backed).
 * Read-only path: never written by current code. Normalized to v2 source-backed
 * via Zod transform so consumers see one shape regardless of on-disk version.
 * Removable in a future major once startupCleanup has swept all pre-upgrade
 * tombstones — it evicts every orphan on launch, so one run of the new build
 * is enough.
 */
const manifestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    deletedAt: z.number().int().positive(),
    skillName: skillNameString,
    sourcePath: nonEmptyString,
    symlinks: z.array(symlinkRecordSchema),
  })
  .transform((legacy) => ({
    schemaVersion: 2 as const,
    kind: 'source-backed' as const,
    deletedAt: legacy.deletedAt,
    skillName: legacy.skillName,
    sourcePath: legacy.sourcePath,
    symlinks: legacy.symlinks,
  }))

/**
 * v2 source-backed manifest — produced when `~/.agents/skills/<name>` is the
 * authoritative source dir and agent entries are symlinks pointing at it.
 */
const manifestV2SourceBackedSchema = z.object({
  schemaVersion: z.literal(2),
  kind: z.literal('source-backed'),
  deletedAt: z.number().int().positive(),
  skillName: skillNameString,
  sourcePath: nonEmptyString,
  symlinks: z.array(symlinkRecordSchema),
})

/**
 * v2 local-only manifest — produced when no source dir exists but one or more
 * agent dirs hold a real (non-symlink) folder for the skill. Each agent folder
 * is moved to `<entryDir>/local-copies/<agentId>/` and recorded here so
 * `restore()` can put each copy back exactly where it came from.
 */
const manifestV2LocalOnlySchema = z.object({
  schemaVersion: z.literal(2),
  kind: z.literal('local-only'),
  deletedAt: z.number().int().positive(),
  skillName: skillNameString,
  localCopies: z.array(localCopyRecordSchema).min(1),
})

/**
 * Trash manifest schema written on every moveToTrash.
 * Validated via Zod before `trashService.restore()` touches the filesystem
 * — bad JSON or injected fields fail at the boundary, not via `JSON.parse` alone.
 * Each `linkPath` is re-validated with `validatePath` against the agent's base
 * directory before any fs op, so an attacker-crafted manifest still cannot point
 * outside the agent's allowed base (defense in depth).
 *
 * Discriminated on `kind` after Zod parsing — v1 manifests are normalized to
 * `{kind: 'source-backed', schemaVersion: 2}` so consumers don't branch on
 * version separately from kind.
 * @example
 * // v2 source-backed
 * {
 *   schemaVersion: 2,
 *   kind: 'source-backed',
 *   deletedAt: 1729180800000,
 *   skillName: 'theme-generator',
 *   sourcePath: '/Users/me/.agents/skills/theme-generator',
 *   symlinks: [{ agentId: 'cursor', linkPath: '/Users/me/.cursor/skills/theme-generator', target: '/Users/me/.agents/skills/theme-generator' }]
 * }
 * @example
 * // v2 local-only
 * {
 *   schemaVersion: 2,
 *   kind: 'local-only',
 *   deletedAt: 1729180800000,
 *   skillName: 'architecture-decision-records',
 *   localCopies: [{ agentId: 'claude', linkPath: '/Users/me/.claude/skills/architecture-decision-records' }]
 * }
 */
export const manifestSchema = z.union([
  manifestV2SourceBackedSchema,
  manifestV2LocalOnlySchema,
  manifestV1Schema,
])

const skillFilesRequestSchema = z.strictObject({
  root: absolutePathArg,
  requestId: z.string().min(1).max(100),
  generation: z.number().int().nonnegative(),
})

export const IPC_ARG_SCHEMAS: Partial<Record<IpcInvokeChannel, z.ZodTuple>> = {
  // File operations — require non-empty path strings
  'files:listDetailed': z.tuple([skillFilesRequestSchema]),
  'files:cancelList': z.tuple([skillFilesRequestSchema]),
  'files:readDetailed': z.tuple([absolutePathArg, absolutePathArg]),
  'files:list': z.tuple([nonEmptyString]),
  'files:read': z.tuple([nonEmptyString]),

  // CLI operations
  'skills:cli:search': z.tuple([z.string()]),
  'skills:cli:install': z.tuple([
    z.object({
      repo: nonEmptyString,
      global: z.boolean(),
      agents: z.array(z.string()),
      skills: z.array(z.string()).optional(),
    }),
  ]),
  'skills:cli:update': z.tuple([
    z
      .object({
        skills: z.array(z.string()).optional(),
        operationId: z.string().min(1).max(100).optional(),
        dryRun: z.boolean().optional(),
        exactSkills: z.boolean().optional(),
      })
      .strict()
      .superRefine((value, context) => {
        if (
          (value.dryRun === false || value.exactSkills === true) &&
          value.dryRun !== true &&
          (!value.skills || value.skills.length === 0)
        ) {
          context.addIssue({
            code: 'custom',
            message:
              'Explicit apply updates require a non-empty skills selection',
            path: ['skills'],
          })
        }
      }),
  ]),
  'skills:cli:cancel': z.tuple([]),
  'skills:cli:cancelUpdate': z.tuple([z.string().min(1).max(100)]),

  // Skill lock prune — names are raw lock keys, never joined into a path here,
  // but the traversal guard stays as defense in depth for the CLI child args.
  'skills:lock:prune': z.tuple([z.object({ names: z.array(skillNameString) })]),

  // Skills operations
  'agents:removeEmptyFolder': z.tuple([
    z.object({
      agentId: z.enum(AGENT_IDS),
      path: absolutePathArg,
      filesystemIdentity: filesystemEntryIdentitySchema,
    }),
  ]),
  'skills:unlinkFromAgent': z.tuple([
    z.union([
      z.object({
        skillName: skillNameString,
        agentId: nonEmptyString,
        linkPath: absolutePathArg,
        targetPath: absolutePathArg,
        confirmedLocalDirectoryDelete: z.literal(false).optional(),
        reviewedDirectoryIdentity: z.undefined().optional(),
      }),
      z.object({
        skillName: skillNameString,
        agentId: nonEmptyString,
        linkPath: absolutePathArg,
        confirmedLocalDirectoryDelete: z.literal(true),
        reviewedDirectoryIdentity: filesystemEntryIdentitySchema,
        targetPath: z.undefined().optional(),
      }),
    ]),
  ]),
  'skills:removeAllFromAgent': z.tuple([
    z.object({
      agentId: nonEmptyString,
      agentPath: absolutePathArg,
      filesystemIdentity: filesystemEntryIdentitySchema,
      protectedSkillPaths: z.array(absolutePathArg).optional(),
    }),
  ]),
  'skills:deleteSkill': z.tuple([
    z.object({
      skillName: skillNameString,
      skillPath: absolutePathArg,
      filesystemIdentity: filesystemEntryIdentitySchema,
    }),
  ]),
  'skills:createSymlinks': z.tuple([
    z.object({
      skillName: skillNameString,
      skillPath: nonEmptyString,
      agentIds: z.array(nonEmptyString).min(1),
    }),
  ]),
  'skills:copyToAgents': z.tuple([
    z.object({
      skillName: skillNameString,
      sourcePath: nonEmptyString,
      targetAgentIds: z.array(nonEmptyString).min(1),
    }),
  ]),

  // Bulk delete + undo
  'skills:deleteSkills': z.tuple([
    z.object({
      items: z
        .array(
          z.object({
            skillName: skillNameString,
            skillPath: absolutePathArg,
            filesystemIdentity: filesystemEntryIdentitySchema,
          }),
        )
        .min(1, 'At least one skill required for batch delete'),
    }),
  ]),
  'skills:clearOrphanSymlinks': z.tuple([
    z.object({
      items: z
        .array(
          z.object({
            skillName: skillNameString,
            agents: z
              .array(
                z.object({
                  agentId: nonEmptyString,
                  linkPath: absolutePathArg,
                  targetPath: absolutePathArg,
                }),
              )
              .min(1, 'At least one orphan symlink required'),
          }),
        )
        .min(1, 'At least one orphan record required'),
    }),
  ]),
  'skills:clearBrokenSymlinkSlots': z.tuple([
    z.object({
      items: z
        .array(
          z.object({
            agentId: nonEmptyString,
            linkName: skillNameString,
            linkPath: absolutePathArg,
            targetPath: absolutePathArg,
          }),
        )
        .min(1, 'At least one broken symlink slot required'),
    }),
  ]),
  'skills:unlinkManyFromAgent': z.tuple([
    z.object({
      agentId: nonEmptyString,
      items: z
        .array(
          z.object({
            skillName: skillNameString,
            linkPath: absolutePathArg,
            targetPath: absolutePathArg,
          }),
        )
        .min(1, 'At least one skill required for batch unlink'),
    }),
  ]),
  'skills:restoreDeletedSkill': z.tuple([
    z.object({
      tombstoneId: tombstoneIdSchema,
    }),
  ]),

  // Marketplace Leaderboard
  'marketplace:leaderboard': z.tuple([
    z.object({
      filter: z.enum(['all-time', 'trending', 'hot']),
    }),
  ]),

  // Missing-link recovery always targets one known agent; legacy replacement is rejected.
  'sync:preview': z.tuple([z.object({ agentId: z.enum(AGENT_IDS) }).strict()]),
  'sync:execute': z.tuple([z.object({ agentId: z.enum(AGENT_IDS) }).strict()]),

  // Activity timeline — optional paging options retain their
  // 1-arg-possibly-undefined shape so typedInvoke can always forward the arg.
  'activity:list': z.tuple([
    z
      .object({
        limit: z.number().int().positive().optional(),
        offset: z.number().int().nonnegative().optional(),
      })
      .optional(),
  ]),

  // Shell — restrict to http/https to prevent opening arbitrary URI schemes
  'shell:openExternal': z.tuple([
    z.url().refine((u) => /^https?:\/\//i.test(u), {
      message: 'Only http(s) URLs are allowed',
    }),
  ]),

  // Background mutations use opaque IDs and validated metadata; no arbitrary path or library write is accepted.
  'backgrounds:list': z.tuple([]),
  'backgrounds:importImage': z.tuple([]),
  'backgrounds:discardDraft': z.tuple([
    z.strictObject({ draftId: BackgroundOwnedIdSchema }),
  ]),
  'backgrounds:preview': z.tuple([BackgroundApplySourceSchema]),
  'backgrounds:apply': z.tuple([BackgroundApplyInputSchema]),
  'backgrounds:clear': z.tuple([]),
  'backgrounds:removeUpload': z.tuple([
    z.strictObject({ uploadId: BackgroundOwnedIdSchema }),
  ]),
  'backgrounds:setLayout': z.tuple([BackgroundLayoutSchema]),
  'backgrounds:getSnapshot': z.tuple([]),
  // Retry addresses Main's current display only; renderer cannot supply a path, URL or revision.
  'backgrounds:retryDisplay': z.tuple([]),

  // Settings — partial<Settings> with explicit allowed keys/values.
  // Matches src/shared/settings.ts; widening that schema must widen
  // this one too. Defense-in-depth so a compromised renderer cannot write
  // arbitrary JSON into settings.json.
  'settings:set': z.tuple([
    z.strictObject({
      defaultSkillTab: z.enum(['files', 'info']).optional(),
      preferredTerminal: z.enum(TERMINAL_APP_IDS).optional(),
      // Direct re-export from SettingsSchema — drift between the two
      // constraint sets is mechanically impossible. `.shape` access yields
      // the field's ZodOptional<ZodString> exactly as defined in settings.ts.
      customTerminalAppName: SettingsSchema.shape.customTerminalAppName,
      // Same source-of-truth pattern: re-use the schema's own field so
      // the {min,int} constraints can never drift. `undefined` is how
      // the Settings UI clears the persisted size back to "use default".
      windowSize: SettingsSchema.shape.windowSize,
      // Reuse the non-defaulting range so unrelated patches never reset opacity.
      windowBackgroundOpacityPercent: WINDOW_OPACITY_PERCENT_SCHEMA.optional(),
      windowOpacityMode: WINDOW_OPACITY_MODE_SCHEMA.optional(),
      leftSectionOpacityPercent: WINDOW_OPACITY_PERCENT_SCHEMA.optional(),
      centerSectionOpacityPercent: WINDOW_OPACITY_PERCENT_SCHEMA.optional(),
      rightSectionOpacityPercent: WINDOW_OPACITY_PERCENT_SCHEMA.optional(),
      // Preview font sizes + code theme. Shared non-defaulting schemas, kept
      // `.optional()` (not chained off a defaulted SettingsSchema field) so an
      // unrelated partial settings:set never materializes a default and
      // clobbers the user's persisted font size / theme.
      markdownFontSizePx: MARKDOWN_FONT_SIZE_SCHEMA.optional(),
      codeFontSizePx: CODE_FONT_SIZE_SCHEMA.optional(),
      codeThemeId: z.enum(CODE_THEME_IDS).optional(),
      // Search-count display preference. Keep this as a non-defaulting enum
      // so unrelated partial settings writes do not reset the user's choice.
      installedSearchCountDisplay: z
        .enum(INSTALLED_SEARCH_COUNT_DISPLAY_OPTIONS)
        .optional(),
      // Strict z.enum here — renderers should only ever emit valid ids.
      // Intentionally NOT chained off `SettingsSchema.shape.hiddenAgentIds`:
      // that field carries a `.default([])` for forgiving disk reads, and
      // wrapping it with `.optional()` materializes the default whenever
      // the key is omitted from a partial update — which then clobbers
      // the persisted hidden-agent set on every unrelated `settings:set`
      // call. Independent declaration keeps the IPC and disk concerns
      // separate; both still reference the same `AGENT_IDS` constant so
      // the enum cannot drift. `.max(AGENT_IDS.length)` caps payload size
      // so a misbehaving renderer cannot send an arbitrarily long list
      // (every entry past `AGENT_IDS.length` would have to be a duplicate
      // anyway, since the enum constrains values).
      hiddenAgentIds: z
        .array(z.enum(AGENT_IDS))
        .max(AGENT_IDS.length)
        .optional(),
      // Auto-download preference. Declared as plain `z.boolean().optional()`
      // rather than chaining `.optional()` off `SettingsSchema.shape.*`
      // (which carries `.default(false)`): the same default-materialization
      // footgun as hiddenAgentIds above — an omitted key would parse to
      // `false` and clobber the persisted value on every unrelated
      // settings:set. A bare boolean has no constraint that can drift, so
      // there's nothing to keep in lockstep beyond the type itself.
      autoDownloadUpdates: z.boolean().optional(),
    }),
    // Preload correlates self-notifications; this transport token is never saved as a preference.
    z.uuid().optional(),
  ]),

  // Cross-window theme relay. Main re-broadcasts this payload to every open
  // window, where it is dispatched straight into Redux and projected onto
  // `<html>` as CSS custom properties — so it must be validated here rather
  // than trusted because it came from "our own" renderer. `preset` is pinned
  // to the THEME_PRESETS keys so an unknown name cannot reach the reducer's
  // stale-key fallback, and hue/chroma are bounded to the OKLCH ranges
  // globals.css actually consumes: an out-of-range number would otherwise be
  // written verbatim into a style property.
  'theme:broadcast': z.tuple([
    // Strict, like `settings:set`: an unknown key means the sender and this
    // schema have drifted, and failing the relay is louder than silently
    // stripping the field on its way to the reducer.
    z.strictObject({
      hue: z.number().min(0).max(360),
      chroma: z.number().min(0).max(1),
      mode: z.enum(THEME_MODES),
      modePreference: z.enum(MODE_PREFERENCES),
      // `Object.keys` widens to `string[]`; `z.enum` needs a non-empty tuple.
      // Same cast the two renderer call sites already use for this table.
      preset: z.enum(
        Object.keys(THEME_PRESETS) as [ThemePresetName, ...ThemePresetName[]],
      ),
    }),
  ]),

  // Folder actions — `open -a` / `shell.openPath`. Path must be absolute;
  // see `absolutePathArg` for rationale.
  'folder:revealInFinder': z.tuple([absolutePathArg]),
  'folder:openInTerminal': z.tuple([absolutePathArg]),
}
