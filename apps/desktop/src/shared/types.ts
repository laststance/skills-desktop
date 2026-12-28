import type { AgentId, AgentName, TERMINAL_APP_IDS } from './constants'
import type { FilePreviewKind } from './fileTypes'
export type { AgentId, AgentName } from './constants'
export type { FilePreviewKind } from './fileTypes'

// ============================================================================
// Domain primitives — named aliases & branded types
// ----------------------------------------------------------------------------
// These types replace raw `string` / `number` at domain boundaries so signatures
// communicate WHAT a value represents, not just its runtime shape.
//
// Domain primitives are branded via the `Brand<T, B>` utility below, so
// structurally identical values like `PixelWidth` and `PixelHeight` (or
// `SymlinkCount` and `InstallCount`) cannot be swapped by mistake. Each brand
// ships a constructor beside it: build the branded value once at the trust
// boundary (an IPC payload, a scan result, a DOM measurement), then pass it down.
//
// Constructors are named `to<TypeName>` because the bare camelCase form collides
// with local bindings — `skillName` is a local in 35 files, `skillCount` in 22,
// `searchQuery` in 16. {@link repositoryId} and {@link semanticVersion} predate
// this rule and keep their names; every new brand uses the prefix.
//
// Every domain primitive here is now branded. A new one must ship its `to`
// constructor in the same commit — a plain alias silently accepts any string
// or number and hides exactly the contract bugs this section exists to catch.
// ============================================================================

/**
 * Brand helper for nominal typing.
 * Intersects a primitive with a phantom `__brand` property so structurally
 * identical primitives cannot be swapped by mistake at compile time.
 * @example
 * type OrderId = Brand<string, 'OrderId'>
 * const id: OrderId = 'abc' as OrderId // explicit construction
 */
export type Brand<T, B extends string> = T & { readonly __brand: B }

/**
 * Human-readable skill identifier matching the directory name.
 * @example "tdd-workflow"
 */
export type SkillName = Brand<string, 'SkillName'>

/**
 * Construct a {@link SkillName} from a raw string at a trust boundary
 * (a directory read, a scan result, or an IPC payload).
 * @example toSkillName('tdd-workflow')
 */
export const toSkillName = (value: string): SkillName => value as SkillName

/**
 * Absolute filesystem path (platform-native, not POSIX-normalized).
 * @example "/Users/me/.agents/skills/tdd-workflow"
 */
export type AbsolutePath = Brand<string, 'AbsolutePath'>

/**
 * Construct an {@link AbsolutePath} from a path this process produced itself —
 * a `path.join` / `realpath` result, a root constant, or a value read back
 * from state we already persisted.
 *
 * Brands, does NOT authorize: it asserts a contract, it never checks one. A
 * path arriving from the renderer over IPC must be built by
 * {@link validatePath} instead, which resolves it against the allowed bases
 * and IS the construction site for untrusted input. Branding such a path here
 * would claim it is trusted on the way *in*, which is the inversion
 * {@link validatePath} exists to prevent.
 * @example toAbsolutePath('/Users/me/.agents/skills/tdd-workflow')
 */
export const toAbsolutePath = (value: string): AbsolutePath =>
  value as AbsolutePath

/**
 * Filesystem object identity captured at scan/review time for destructive guards.
 * @example { kind: 'directory', dev: 16777233, ino: 12345, size: 96, ctimeMs: 1710000000000, mtimeMs: 1710000000000 }
 */
export interface FilesystemEntryIdentity {
  /** Filesystem entry kind observed by lstat. */
  kind: 'directory' | 'symlink' | 'file' | 'other'
  /** Device id from fs.Stats, paired with ino for stable same-object checks. */
  dev: number
  /** Inode/file id from fs.Stats, paired with dev for stable same-object checks. */
  ino: number
  /** Entry size from fs.Stats, used as fallback identity on filesystems without ino. */
  size: FileSizeBytes
  /** Metadata change timestamp from fs.Stats; strict gates also compare it to reject reused-inode same-path replacements. */
  ctimeMs: number
  /** Modification timestamp from fs.Stats, used as fallback identity. */
  mtimeMs: number
}

/**
 * Filesystem path written with forward slashes, used for display and tree keys
 * regardless of the host OS. Always relative to some known root.
 * @example "lib/helper.py"
 */
export type PosixRelativePath = Brand<string, 'PosixRelativePath'>

/**
 * Construct a {@link PosixRelativePath} from a raw string at a trust boundary
 * (a preview file-tree walk or IPC payload).
 * @example toPosixRelativePath('lib/helper.py')
 */
export const toPosixRelativePath = (value: string): PosixRelativePath =>
  value as PosixRelativePath

/**
 * File extension as surfaced by Node's `path.extname` (with leading dot, lowercase).
 * @example ".md"
 */
export type FileExtension = Brand<string, 'FileExtension'>

/**
 * Construct a {@link FileExtension} from a raw string at a trust boundary
 * (a path parse or IPC payload).
 * @example toFileExtension('.md')
 */
export const toFileExtension = (value: string): FileExtension =>
  value as FileExtension

/**
 * IANA MIME type string.
 * @example "image/png"
 */
export type MimeType = Brand<string, 'MimeType'>

/**
 * Construct a {@link MimeType} from a raw string at a trust boundary
 * (a file sniff or IPC payload).
 * @example toMimeType('image/png')
 */
export const toMimeType = (value: string): MimeType => value as MimeType

/**
 * HTTP(S) URL string.
 * @example "https://github.com/vercel-labs/skills.git"
 */
export type HttpUrl = Brand<string, 'HttpUrl'>

/**
 * Whether `value` parses as an http(s) URL. `new URL` normalizes the scheme
 * to lowercase, so `HTTPS://…` passes and `javascript:`/`file:`/`data:`/
 * protocol-relative/malformed strings all fail.
 */
const isHttpOrHttpsUrl = (value: string): boolean => {
  try {
    const { protocol } = new URL(value)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Construct a {@link HttpUrl} from a raw string, verifying the http(s)
 * scheme so the brand actually guarantees it. Use for program-built or
 * already-trusted URLs — a throw there means a real bug. For untrusted
 * input boundaries (`.skill-lock.json`, IPC payloads) use
 * {@link tryHttpUrl} instead so one bad entry degrades instead of throwing.
 *
 * @param value - Candidate URL string.
 * @returns The same string branded as {@link HttpUrl}.
 * @throws {TypeError} When `value` is not an http(s) URL.
 * @example toHttpUrl('https://github.com/vercel-labs/skills.git')
 */
export const toHttpUrl = (value: string): HttpUrl => {
  if (!isHttpOrHttpsUrl(value)) {
    throw new TypeError(
      `Expected an http(s) URL, got: ${JSON.stringify(value)}`,
    )
  }
  return value as HttpUrl
}

/**
 * Non-throwing {@link toHttpUrl} for untrusted-input boundaries.
 *
 * @param value - Candidate URL string from a file, IPC payload, or CLI output.
 * @returns The branded {@link HttpUrl}, or `undefined` when the value is not
 *   an http(s) URL — callers degrade (e.g. render source text without a link)
 *   rather than abort the enclosing operation.
 * @example tryHttpUrl('javascript:alert(1)') // => undefined
 */
export const tryHttpUrl = (value: string): HttpUrl | undefined =>
  isHttpOrHttpsUrl(value) ? (value as HttpUrl) : undefined

/**
 * ISO 8601 timestamp string (UTC with milliseconds).
 * @example "2026-04-01T08:00:00.000Z"
 */
export type IsoTimestamp = Brand<string, 'IsoTimestamp'>

/**
 * Construct a {@link IsoTimestamp} from a raw string at a trust boundary
 * (`Date#toISOString`, stored state, or IPC).
 * @example toIsoTimestamp('2026-04-01T08:00:00.000Z')
 */
export const toIsoTimestamp = (value: string): IsoTimestamp =>
  value as IsoTimestamp

/**
 * Unix timestamp in milliseconds since epoch (Date.now() output).
 * @example 1713045600000
 */
export type UnixTimestampMs = Brand<number, 'UnixTimestampMs'>

/**
 * Construct a {@link UnixTimestampMs} from a raw number at a trust boundary
 * (`Date#getTime`, `fs.Stats`, or IPC).
 * @example toUnixTimestampMs(1713045600000)
 */
export const toUnixTimestampMs = (value: number): UnixTimestampMs =>
  value as UnixTimestampMs

/**
 * Human-readable byte-size string (from `humanFileSize()` in main).
 * @example "2.4 MB"
 */
export type HumanFileSize = Brand<string, 'HumanFileSize'>

/**
 * Construct a {@link HumanFileSize} from a raw string at a trust boundary
 * (a byte formatter).
 * @example toHumanFileSize('2.4 MB')
 */
export const toHumanFileSize = (value: string): HumanFileSize =>
  value as HumanFileSize

/**
 * CSS-pixel width. Matches what `BrowserWindow.getContentBounds()` returns
 * and what `window.innerWidth` reports — Electron handles DPR scaling so
 * callers do not multiply by `devicePixelRatio`.
 * @example 1280
 */
export type PixelWidth = Brand<number, 'PixelWidth'>

/**
 * Construct a {@link PixelWidth} from a raw number at a trust boundary
 * (an image decode or a layout measurement).
 * @example toPixelWidth(1280)
 */
export const toPixelWidth = (value: number): PixelWidth => value as PixelWidth

/**
 * CSS-pixel height. Matches what `BrowserWindow.getContentBounds()` returns
 * and what `window.innerHeight` reports — Electron handles DPR scaling so
 * callers do not multiply by `devicePixelRatio`.
 * @example 800
 */
export type PixelHeight = Brand<number, 'PixelHeight'>

/**
 * Construct a {@link PixelHeight} from a raw number at a trust boundary
 * (an image decode or a layout measurement).
 * @example toPixelHeight(800)
 */
export const toPixelHeight = (value: number): PixelHeight =>
  value as PixelHeight

/**
 * @description File basename or display name including its extension when one exists.
 * @example "SKILL.md"
 */
export type FileName = Brand<string, 'FileName'>

/**
 * Construct a {@link FileName} from a raw string at a trust boundary
 * (`path.basename` or a directory read).
 * @example toFileName('SKILL.md')
 */
export const toFileName = (value: string): FileName => value as FileName

/**
 * @description Base64 data URL that can be assigned directly to media `src` attributes.
 * @example "data:image/png;base64,iVBORw0KGgo..."
 */
export type DataUrl = Brand<string, 'DataUrl'>

/**
 * Construct a {@link DataUrl} from a raw string at a trust boundary
 * (a base64 encode of file bytes).
 * @example toDataUrl('data:image/png;base64,iVBORw0KGgo...')
 */
export const toDataUrl = (value: string): DataUrl => value as DataUrl

/**
 * @description Raw file size in bytes as reported by filesystem readers.
 * @example 48201
 */
export type FileSizeBytes = Brand<number, 'FileSizeBytes'>

/**
 * Construct a {@link FileSizeBytes} from a raw number at a trust boundary
 * (`fs.Stats#size` or IPC).
 * @example toFileSizeBytes(48201)
 */
export const toFileSizeBytes = (value: number): FileSizeBytes =>
  value as FileSizeBytes

/**
 * @description Number of text lines in a previewed file.
 * @example 42
 */
export type LineCount = Brand<number, 'LineCount'>

/**
 * Construct a {@link LineCount} from a raw number at a trust boundary
 * (a newline split of file contents).
 * @example toLineCount(42)
 */
export const toLineCount = (value: number): LineCount => value as LineCount

/**
 * @description Count of skill records, directories, or skill-like entries.
 * @example 15
 */
export type SkillCount = Brand<number, 'SkillCount'>

/**
 * Construct a {@link SkillCount} from a raw number at a trust boundary
 * (a scan result or IPC payload).
 * @example toSkillCount(15)
 */
export const toSkillCount = (value: number): SkillCount => value as SkillCount

/**
 * @description Count of agents included in a scan, sync, or dashboard operation.
 * @example 3
 */
export type AgentCount = Brand<number, 'AgentCount'>

/**
 * Construct a {@link AgentCount} from a raw number at a trust boundary
 * (a scan result or IPC payload).
 * @example toAgentCount(3)
 */
export const toAgentCount = (value: number): AgentCount => value as AgentCount

/**
 * @description Raw byte count transferred or expected by a download operation.
 * @example 10485760
 */
export type ByteCount = Brand<number, 'ByteCount'>

/**
 * Construct a {@link ByteCount} from a raw number at a trust boundary
 * (a download progress event).
 * @example toByteCount(10485760)
 */
export const toByteCount = (value: number): ByteCount => value as ByteCount

/**
 * @description Download throughput measured in bytes per second.
 * @example 524288
 */
export type BytesPerSecond = Brand<number, 'BytesPerSecond'>

/**
 * Construct a {@link BytesPerSecond} from a raw number at a trust boundary
 * (a download progress event).
 * @example toBytesPerSecond(524288)
 */
export const toBytesPerSecond = (value: number): BytesPerSecond =>
  value as BytesPerSecond

/**
 * @description Completion percentage in the inclusive 0..100 range.
 * @example 45.2
 */
export type ProgressPercent = Brand<number, 'ProgressPercent'>

/**
 * Construct a {@link ProgressPercent} from a raw number at a trust boundary
 * (a download progress event).
 * @example toProgressPercent(45.2)
 */
export const toProgressPercent = (value: number): ProgressPercent =>
  value as ProgressPercent

/**
 * @description 1-based index of the item currently processed in a batch operation.
 * @example 3
 */
export type BatchItemIndex = Brand<number, 'BatchItemIndex'>

/**
 * Construct a {@link BatchItemIndex} from a raw number at a trust boundary
 * (a bulk-operation loop counter).
 * @example toBatchItemIndex(3)
 */
export const toBatchItemIndex = (value: number): BatchItemIndex =>
  value as BatchItemIndex

/**
 * @description Total item count in a batch operation.
 * @example 12
 */
export type BatchItemCount = Brand<number, 'BatchItemCount'>

/**
 * Construct a {@link BatchItemCount} from a raw number at a trust boundary
 * (a bulk-operation input length).
 * @example toBatchItemCount(12)
 */
export const toBatchItemCount = (value: number): BatchItemCount =>
  value as BatchItemCount

/**
 * A non-negative count of agent symlink records. Used in three senses:
 * - Sync operation outcomes — `SyncExecuteResult.{created,skipped}`
 *   and `SyncPreviewResult.{toCreate,alreadySynced}` — count valid symlinks
 *   only (broken/missing excluded by those callers).
 * - "Agents linked to this skill" — `Skill.symlinkCount` — valid links only.
 * - Health tallies — the Symlink Health widget counts symlink records by
 *   status, so every status bucket (valid/broken/inaccessible/missing) is a
 *   `SymlinkCount`.
 * Distinguishes "number of symlinks" from other counts (skill counts,
 * install counts) at sync IPC boundaries and skill-list rendering.
 * @example 12
 */
export type SymlinkCount = Brand<number, 'SymlinkCount'>

/**
 * Construct a {@link SymlinkCount} from a raw number at a trust boundary
 * (a symlink slot tally).
 * @example toSymlinkCount(12)
 */
export const toSymlinkCount = (value: number): SymlinkCount =>
  value as SymlinkCount

/**
 * 1-indexed rank of a skill in a leaderboard listing. `1` is the top result.
 * @example 1
 */
export type SkillRank = Brand<number, 'SkillRank'>

/**
 * Construct a {@link SkillRank} from a raw number at a trust boundary
 * (marketplace registry ordering).
 * @example toSkillRank(1)
 */
export const toSkillRank = (value: number): SkillRank => value as SkillRank

/**
 * Total install count for a skill, scraped from skills.sh and surfaced in
 * the marketplace right-pane stats. Absent on CLI-search results that
 * lack telemetry data.
 * @example 2480
 */
export type InstallCount = Brand<number, 'InstallCount'>

/**
 * Construct a {@link InstallCount} from a raw number at a trust boundary
 * (marketplace registry JSON).
 * @example toInstallCount(2480)
 */
export const toInstallCount = (value: number): InstallCount =>
  value as InstallCount

/**
 * Free-form marketplace search text typed by the user.
 * Not branded because the value is user input with no nominal safety payoff —
 * the alias exists so signatures read "search text" rather than "any string".
 * @example "react hooks"
 */
export type SearchQuery = Brand<string, 'SearchQuery'>

/**
 * Construct a {@link SearchQuery} from a raw string at a trust boundary
 * (a search input's onChange).
 * @example toSearchQuery('react hooks')
 */
export const toSearchQuery = (value: string): SearchQuery =>
  value as SearchQuery

/**
 * Sonner toast id returned by `toast.custom(...)` and passed to `toast.dismiss(...)`.
 * Sonner treats this identifier as opaque (`string | number`); mirroring that
 * union here keeps imperative dismiss calls honest without widening to `any`.
 * @example "abc-123"
 * @example 42
 */
export type ToastId = string | number

/**
 * Repository identifier in GitHub `owner/repo` format.
 * Branded because structurally-identical strings (skill names, file names)
 * could otherwise be passed where a repo slug is required.
 * @example "vercel-labs/skills"
 */
export type RepositoryId = Brand<string, 'RepositoryId'>

/**
 * Construct a RepositoryId from a raw string at a trust boundary
 * (CLI output parser, IPC input, stored bookmark).
 * @example repositoryId('vercel-labs/skills')
 */
export const repositoryId = (value: string): RepositoryId =>
  value as RepositoryId

/**
 * Semantic version string following semver (major.minor.patch, optional suffix).
 * Branded to distinguish from arbitrary strings returned by electron-updater.
 * @example "0.8.0"
 */
export type SemanticVersion = Brand<string, 'SemanticVersion'>

/**
 * Construct a SemanticVersion from a raw string at a trust boundary
 * (electron-updater payload, package.json read, IPC event).
 * @example semanticVersion('0.11.0')
 */
export const semanticVersion = (value: string): SemanticVersion =>
  value as SemanticVersion

/**
 * A reusable AI agent capability package containing a SKILL.md manifest.
 * Installed in ~/.agents/skills/ and symlinked into agent skill directories.
 * @example
 * {
 *   name: 'tdd-workflow',
 *   description: 'Test-driven development workflow for TypeScript projects',
 *   path: '/Users/me/.agents/skills/tdd-workflow',
 *   symlinkCount: 3,
 *   symlinks: [...],
 *   source: 'vercel-labs/skills',
 *   sourceUrl: 'https://github.com/vercel-labs/skills.git',
 * }
 */
export interface Skill {
  /** Human-readable identifier matching the directory name. @example "tdd-workflow" */
  name: SkillName
  /** Summary from SKILL.md frontmatter. @example "Test-driven development workflow" */
  description: string
  /** Absolute filesystem path to the skill directory. @example "/Users/me/.agents/skills/tdd-workflow" */
  path: AbsolutePath
  /** Scan-time filesystem identity for `path`, required before source/local delete. */
  filesystemIdentity?: FilesystemEntryIdentity
  /** Number of agents this skill is symlinked to (valid symlinks only). @example 3 */
  symlinkCount: SymlinkCount
  /** Per-agent symlink status entries */
  symlinks: SymlinkInfo[]
  /**
   * `true` when the skill lives under SOURCE_DIR (`~/.agents/skills/`); `false`
   * when it is an agent-local-only directory under `~/.<agent>/skills/`.
   * Used by the renderer to filter the SourceCard view to source-dir skills only.
   */
  isSource: boolean
  /**
   * `true` when every entry in `symlinks` is broken/missing AND no real local
   * folder exists for the skill — i.e. the source skill was deleted but agent
   * symlinks still dangle. Set by `scanOrphanSymlinks`; the renderer reads it
   * to gate delete/unlink buttons (see issue #127, cleanup flow #71).
   */
  isOrphan: boolean
  /**
   * `true` when the skill's `SKILL.md` could not be probed (`EACCES`, `EIO`,
   * `ELOOP` — anything but `ENOENT`/`ENOTDIR`), so the app cannot confirm the
   * directory is a real skill. The row is rendered anyway: dropping it made a
   * permissions problem look exactly like the user deleting the skill.
   * Set by `scanSourceSkills()` in `src/main/services/skillScanner.ts`.
   */
  isUnreadable?: boolean
  /** Short source identifier in owner/repo format. @example "vercel-labs/skills" */
  source?: RepositoryId
  /** Full URL to the source repository. @example "https://github.com/vercel-labs/skills.git" */
  sourceUrl?: HttpUrl
}

/**
 * Identify a shared source entry owned through a symlink. Installed lists it,
 * while directory operations require a real folder owned by the scanned root.
 * @example isLinkedSourceSkill(skill)
 */
export function isLinkedSourceSkill(
  skill: Pick<Skill, 'filesystemIdentity'>,
): boolean {
  return skill.filesystemIdentity?.kind === 'symlink'
}

/**
 * An AI coding agent that can use skills via symlinks.
 * Each agent has a home directory (e.g. ~/.claude) containing a skills/ subdirectory.
 * @example
 * {
 *   id: 'claude-code',
 *   name: 'Claude Code',
 *   path: '/Users/me/.claude/skills',
 *   exists: true,
 *   skillCount: 12,
 *   localSkillCount: 2,
 * }
 */
export interface Agent {
  /** Internal identifier matching skills CLI agent ID. @example "claude-code" */
  id: AgentId
  /** Display name shown in the UI. @example "Claude Code" */
  name: AgentName
  /** Absolute path to the agent's skills directory. @example "/Users/me/.claude/skills" */
  path: AbsolutePath
  /** Whether the agent's skills directory exists on disk */
  exists: boolean
  /** Empty, independently owned parent folder offered for not-installed agent cleanup. */
  emptyParentFolder?: EmptyAgentFolder
  /** Number of valid symlinked skills. @example 12 */
  skillCount: SkillCount
  /** Number of local skills (real folders, not symlinks). @example 2 */
  localSkillCount: SkillCount
  /** Directory identity for destructive "remove all" confirmation guards. */
  filesystemIdentity?: FilesystemEntryIdentity
  /** Older folders of this agent that still hold skills; absent when none do. */
  formerFolders?: FormerAgentFolder[]
}

/**
 * An agent's older skills folder that still holds skills. Shown in the sidebar
 * tooltip because the agent row only scans the current folder.
 * @example { path: '/Users/me/.kilocode/skills', skillCount: 3 }
 */
export interface FormerAgentFolder {
  /** Absolute path of the older skills folder. */
  path: AbsolutePath
  /** Working links plus real skill folders found in it. */
  skillCount: SkillCount
}

/** Reviewed empty parent directory that can be moved to Trash without removing agent data. */
export interface EmptyAgentFolder {
  /** Absolute parent folder path, such as /Users/me/.cline. */
  path: AbsolutePath
  /** Identity captured while the parent folder was empty. */
  filesystemIdentity: FilesystemEntryIdentity
}

/** Confirmed empty-folder review sent from the sidebar to the main process. */
export type RemoveEmptyAgentFolderOptions = EmptyAgentFolder & {
  agentId: AgentId
}

/** Distinguishes an actual folder removal from an already-missing folder or a rejected review. */
export type RemoveEmptyAgentFolderResult =
  { success: true; deleted: boolean } | { success: false; error: string }

/**
 * Symlink status between a skill source and an agent's skills directory.
 * Each skill has one SymlinkInfo per agent, describing the link state.
 * @example
 * {
 *   agentId: 'cursor',
 *   agentName: 'Cursor',
 *   status: 'valid',
 *   targetPath: '/Users/me/.agents/skills/tdd-workflow',
 *   linkPath: '/Users/me/.cursor/skills/tdd-workflow',
 *   isLocal: false,
 * }
 */
export interface SymlinkInfo {
  /** Agent this symlink belongs to. @example "cursor" */
  agentId: AgentId
  /** Agent display name. @example "Cursor" */
  agentName: AgentName
  /** Current symlink state: valid, broken, inaccessible, or missing. */
  status: SymlinkStatus
  /**
   * Where the symlink points to (skill source directory). Omitted when no
   * symlink exists for this agent (`status === 'missing'`) or the entry is a
   * real local folder (`isLocal === true`) — both have no target to record.
   * Inaccessible symlinks still record their target when `readlink` succeeds.
   * @example "/Users/me/.agents/skills/tdd-workflow"
   */
  targetPath?: AbsolutePath
  /** Where the symlink lives (in agent's skills dir). @example "/Users/me/.cursor/skills/tdd-workflow" */
  linkPath: AbsolutePath
  /** true = real folder in agent dir (local skill), false = symlink */
  isLocal: boolean
  /** Scan-time identity for real local folder slots, required before local-folder delete. */
  filesystemIdentity?: FilesystemEntryIdentity
  /**
   * Resolved absolute path of THIS agent slot's `SKILL.md` symlink target,
   * when the slot is a real local folder whose `SKILL.md` is a symlink (e.g.
   * gstack-managed sibling skills whose `SKILL.md` points into
   * `~/.<agent>/skills/gstack/<name>/SKILL.md`). Per-agent so the badge does
   * not bleed across agents that share a skill name (cross-agent spoofing).
   * `undefined` when the slot is a symlink, missing, or its `SKILL.md` is a
   * regular file.
   * @example "/Users/me/.claude/skills/gstack/ship/SKILL.md"
   */
  skillMdSymlinkTarget?: AbsolutePath
}

/**
 * Symlink state between a skill source and an agent's skills directory.
 * Surfaced in `SymlinkInfo.status` and color-coded in the UI:
 * `--success` (green) for valid, amber for broken/inaccessible,
 * `--muted-foreground` for missing — the status drives every
 * status-at-a-glance affordance.
 *
 * - `valid`: symlink exists and points to a present source skill.
 * - `broken`: symlink exists but the target is missing (orphan).
 * - `inaccessible`: symlink exists but the target cannot be probed safely.
 * - `missing`: no symlink for this agent (the skill is not linked here).
 *
 * @example 'valid'
 * @example 'broken'
 * @example 'inaccessible'
 * @example 'missing'
 */
export type SymlinkStatus = 'valid' | 'broken' | 'inaccessible' | 'missing'

/**
 * Identifier for the macOS terminal application launched by
 * "Open in Terminal" actions on agent / source folders.
 *
 * `'custom'` is a sentinel meaning "consult `Settings.customTerminalAppName`
 * for a freeform app name forwarded to `open -a <name>`". The seven curated
 * IDs map to stable display names in `TERMINAL_APP_DISPLAY_NAMES` (see
 * `src/shared/constants.ts`); they are display names rather than bundle IDs
 * because vendor-side bundle IDs drift across rebrands (Warp Stable/Preview).
 *
 * @example 'terminal' // Apple's first-party Terminal.app
 * @example 'iterm'    // iTerm2
 * @example 'custom'   // user-supplied name from settings
 */
export type TerminalAppId = (typeof TERMINAL_APP_IDS)[number]

/**
 * Discriminator for the failure cases of `FolderActionResult`.
 * Extracted so renderer toast handlers and unit tests can switch on
 * the same finite set instead of redeclaring it inline.
 *
 * - `not-found`: the requested folder no longer exists (deleted between
 *   scan and click, or stat raised ENOENT/ELOOP/ENOTDIR).
 * - `launch-failed`: `open -a` exited non-zero or `shell.openPath`
 *   returned an error string (most often: chosen terminal app missing).
 * - `invalid-path`: the request was refused before any launcher ran. Either
 *   the renderer asked for a folder outside the allowed base directories
 *   (see {@link validatePath}), or settings are in `'custom'` mode with a
 *   blank/missing custom app name — the latter must surface a Settings hint.
 *
 * @example
 * const reason: FolderActionErrorReason = 'not-found'
 */
export type FolderActionErrorReason =
  'not-found' | 'launch-failed' | 'invalid-path'

/**
 * Discriminated result of a folder-launch IPC call (Reveal in Finder /
 * Open in Terminal). The `ok: false` branch carries a user-safe message
 * already formatted for `toast.error` — renderer code never touches the
 * raw OS error.
 *
 * @example // success
 * { ok: true }
 * @example // folder deleted between scan and click
 * { ok: false, reason: 'not-found', message: 'Folder not found: /Users/me/.cline/skills' }
 * @example // chosen terminal app not installed
 * { ok: false, reason: 'launch-failed', message: 'Could not launch terminal. Is the chosen app installed?' }
 */
export type FolderActionResult =
  | { ok: true }
  | {
      ok: false
      reason: FolderActionErrorReason
      message: string
    }

/**
 * Statistics for the ~/.agents/skills/ source directory.
 * Shown in the sidebar SourceCard.
 * @example
 * { path: '/Users/me/.agents/skills', skillCount: 15, totalSize: '2.4 MB', lastModified: '2026-04-10' }
 */
export interface SourceStats {
  /** Absolute path to the source directory. @example "/Users/me/.agents/skills" */
  path: AbsolutePath
  /** Total number of skill directories. @example 15 */
  skillCount: SkillCount
  /** Human-readable total size. @example "2.4 MB" */
  totalSize: HumanFileSize
  /** ISO 8601 last-modified timestamp. @example "2026-04-10T08:00:00.000Z" */
  lastModified: IsoTimestamp
  /**
   * `true` when `~/.agents/skills/` itself could not be read, which makes the
   * `skillCount: 0` above a placeholder rather than a fact. The sidebar shows
   * the failure instead of the count so an unreadable folder is never
   * presented as an empty one.
   */
  isUnreadable?: boolean
}

/**
 * Skill metadata parsed from SKILL.md frontmatter.
 * @example { name: 'tdd-workflow', description: 'Test-driven development workflow' }
 */
export interface SkillMetadata {
  /** Skill name from frontmatter `name` field. @example "tdd-workflow" */
  name: SkillName
  /** Skill description from frontmatter `description` field. @example "Test-driven development workflow" */
  description: string
}

/**
 * File entry within a skill directory (for the code preview panel).
 * `relativePath` is POSIX-style (forward slashes) relative to the skill root,
 * used by the UI to build a folder tree without re-deriving paths.
 * @example
 * {
 *   name: 'SKILL.md',
 *   path: '/Users/me/.agents/skills/tdd/SKILL.md',
 *   relativePath: 'SKILL.md',
 *   extension: '.md',
 *   size: 1024,
 *   previewable: 'text',
 * }
 * @example
 * {
 *   name: 'helper.py',
 *   path: '/Users/me/.agents/skills/tdd/lib/helper.py',
 *   relativePath: 'lib/helper.py',
 *   extension: '.py',
 *   size: 2048,
 *   previewable: 'text',
 * }
 */
export interface SkillFile {
  /** File name with extension. @example "SKILL.md" */
  name: FileName
  /** Absolute path to the file. @example "/Users/me/.agents/skills/tdd/SKILL.md" */
  path: AbsolutePath
  /** POSIX-style path relative to the skill root. @example "lib/helper.py" */
  relativePath: PosixRelativePath
  /** File extension with leading dot (lowercase). @example ".md" */
  extension: FileExtension
  /** File size in bytes. @example 1024 */
  size: FileSizeBytes
  /** How the renderer should display this file. */
  previewable: FilePreviewKind
}

/**
 * File content loaded for the code preview panel.
 * @example { name: 'SKILL.md', content: '---\nname: tdd\n---', extension: 'md', lineCount: 42 }
 */
export interface SkillFileContent {
  /** File name with extension. @example "SKILL.md" */
  name: FileName
  /** Full text content of the file */
  content: string
  /** File extension without dot. @example "md" */
  extension: FileExtension
  /** Number of lines in the file. @example 42 */
  lineCount: LineCount
}

/**
 * Binary file content (images) loaded as a base64 data URL so the renderer
 * can drop it directly into an `<img src>` without a custom protocol handler.
 * @example
 * {
 *   name: 'preview.png',
 *   dataUrl: 'data:image/png;base64,iVBORw0KGgo...',
 *   mimeType: 'image/png',
 *   size: 48201,
 * }
 */
export interface SkillBinaryContent {
  /** File name with extension. @example "preview.png" */
  name: FileName
  /** base64-encoded data URL ready to use in `<img src>`. */
  dataUrl: DataUrl
  /** MIME type derived from the file extension. @example "image/png" */
  mimeType: MimeType
  /** File size in bytes. @example 48201 */
  size: FileSizeBytes
}

/**
 * Payload for the `update:error` IPC event. Just the user-safe error message —
 * electron-updater's `Error` object is intentionally NOT forwarded over IPC
 * (it's not structured-cloneable and may carry stack frames the renderer has
 * no use for).
 * @example { message: 'Could not connect to update server' }
 */
export interface UpdateErrorPayload {
  /** Human-readable error message surfaced in the update toast. */
  message: string
}

/**
 * Update information from electron-updater.
 * Emitted on `update:available` and `update:downloaded` events.
 * @example { version: '0.8.0', releaseNotes: 'Added marketplace search' }
 */
export interface UpdateInfo {
  /** Semantic version string of the available update. @example "0.8.0" */
  version: SemanticVersion
  /** Markdown release notes (absent for releases published without notes) */
  releaseNotes?: string
}

/**
 * Event payload for the `skills:deleteProgress` channel — emitted by main
 * during serial batch delete when `total >= BULK_PROGRESS_THRESHOLD` so the
 * renderer list header can show a live counter.
 * @example { current: 3, total: 12 }
 */
export interface DeleteProgressPayload {
  /** 1-based index of the item just processed. @example 3 */
  current: BatchItemIndex
  /** Total items in this batch. @example 12 */
  total: BatchItemCount
}

/**
 * Download progress during auto-update.
 * @example { percent: 45.2, bytesPerSecond: 524288, total: 10485760, transferred: 4739174 }
 */
export interface DownloadProgress {
  /** Download completion percentage (0–100). @example 45.2 */
  percent: ProgressPercent
  /** Current download speed in bytes per second. @example 524288 */
  bytesPerSecond: BytesPerSecond
  /** Total download size in bytes. @example 10485760 */
  total: ByteCount
  /** Bytes transferred so far. @example 4739174 */
  transferred: ByteCount
}

/**
 * Auto-update flow state surfaced in the renderer's update toast / banner.
 * Drives which CTA renders (Check / Download / Install) and which
 * electron-updater event is awaited next.
 *
 * - `idle`: no update activity (initial state, or after dismiss).
 * - `checking`: `update:checking` received; awaiting `update:available`
 *   or `update:not-available`.
 * - `available`: a newer version exists; user can choose to download.
 * - `downloading`: `update:progress` events stream; user sees % bar.
 * - `ready`: download finished; "Install and restart" CTA shown.
 * - `error`: most recent step failed; the toast carries
 *   `UpdateErrorPayload.message`.
 *
 * @example 'idle'
 * @example 'downloading'
 */
export type UpdateStatus =
  'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error'

/**
 * A skill surfaced by the marketplace — either from a `skills find` CLI search
 * or scraped from the skills.sh leaderboard HTML.
 * @example
 * {
 *   rank: 1,
 *   name: 'task',
 *   repo: 'vercel-labs/skills',
 *   url: 'https://skills.sh/task',
 *   installCount: 2480,
 * }
 */
export interface SkillSearchResult {
  /** 1-indexed rank in the source listing (CLI output order or leaderboard). @example 1 */
  rank: SkillRank
  /** Skill name (directory-style identifier). @example "task" */
  name: SkillName
  /** Source repository in GitHub owner/repo format. @example "vercel-labs/skills" */
  repo: RepositoryId
  /** Canonical URL to the skill on skills.sh or its GitHub source. @example "https://skills.sh/task" */
  url: HttpUrl
  /** Install count from skills.sh when available (absent for CLI search results). @example 2480 */
  installCount?: InstallCount
}

/**
 * Minimal identity the install modal needs to drive an install: just the skill
 * name and its source repo. Exists so every install entry point (marketplace
 * rows AND sidebar bookmarks) can open the one shared `InstallModal` without
 * fabricating the leaderboard-only fields (`rank`, `url`, `installCount`) that
 * a bookmark has no business inventing. Set as `marketplace.selectedSkill` via
 * `selectSkillForInstall`; read by `InstallModal`.
 * @example { name: 'task', repo: 'vercel-labs/skills' }
 */
export type InstallIntent = Pick<SkillSearchResult, 'name' | 'repo'>

/**
 * A skill bookmarked for later reinstall.
 * Stored in Redux and persisted to localStorage.
 * @example
 * const bookmark: BookmarkedSkill = {
 *   name: 'task',
 *   repo: 'vercel-labs/skills',
 *   url: 'https://skills.sh/task',
 *   bookmarkedAt: '2026-04-01T08:00:00.000Z',
 * }
 */
export interface BookmarkedSkill {
  /** Optional category owned by the user's bookmark collection. */
  categoryId?: string
  /** Skill name (used as unique key within the bookmark list). @example "task" */
  name: SkillName
  /** Source repository in owner/repo format — passed to InstallOptions.repo on reinstall. Empty string for local skills without a remote source. @example "vercel-labs/skills" */
  repo: RepositoryId | ''
  /** Canonical URL to the skill source (skills.sh or GitHub). @example "https://skills.sh/task" */
  url: HttpUrl
  /** ISO 8601 timestamp of when this entry was bookmarked. @example "2026-04-01T08:00:00.000Z" */
  bookmarkedAt: IsoTimestamp
}

/**
 * Arguments passed to the `skills install` CLI through the IPC bridge.
 * @example
 * { repo: 'vercel-labs/skills', global: true, agents: ['claude-code'], skills: ['task'] }
 */
export interface InstallOptions {
  /** Source repository in owner/repo format. @example "vercel-labs/skills" */
  repo: RepositoryId
  /** When true, installs into ~/.agents/skills/ (equivalent to `--global`). */
  global: boolean
  /** Target agent IDs (translated to `--agent` flags per entry). */
  agents: AgentId[]
  /** Specific skill names to install (translated to `--skill` flags). Omit to install every skill in the repo. @example ["task", "theme-generator"] */
  skills?: SkillName[]
}

/**
 * Installation state of the app-level `skills-desktop` command in ~/.local/bin.
 * @example 'not-installed'
 * @example 'installed'
 * @example 'blocked'
 */
export type CliCommandStatusKind = 'not-installed' | 'installed' | 'blocked'

/**
 * Status payload for the app-level command line shim.
 * @example { status: 'installed', commandName: 'skills-desktop', commandPath: '/Users/me/.local/bin/skills-desktop', message: 'Command is installed.' }
 */
export interface CliCommandStatus {
  /** Whether the command is absent, safely managed, or blocked by another entry. */
  status: CliCommandStatusKind
  /** Command users type in a terminal. @example "skills-desktop" */
  commandName: string
  /** Absolute path where the shim is expected. @example "/Users/me/.local/bin/skills-desktop" */
  commandPath: AbsolutePath
  /** User-safe explanation for status text in Settings. */
  message: string
}

/**
 * Result returned after installing or removing the app-level CLI command.
 * @example { ok: true, status: { status: 'installed', commandName: 'skills-desktop', commandPath: '/Users/me/.local/bin/skills-desktop', message: 'Command is installed.' }, message: 'Command installed.' }
 */
export interface CliCommandOperationResult {
  /** true only when the requested install/remove completed or was already satisfied. */
  ok: boolean
  /** Fresh command status after the operation attempt. */
  status: CliCommandStatus
  /** User-safe operation outcome. */
  message: string
}

/**
 * Streamed progress event emitted while the in-process skill manager runs an
 * install. Pushed over IPC on the `skills:cli:progress` channel.
 * @example { phase: 'fetching', message: 'Fetching vercel-labs/skills...' }
 * @example { phase: 'complete', message: '2 skills installed', percent: 100 }
 */
export interface InstallProgress {
  /** Current pipeline stage. */
  phase:
    | 'checking'
    | 'fetching'
    | 'extracting'
    | 'copying'
    | 'linking'
    | 'writing-lock'
    | 'complete'
    | 'error'
  /** Human-readable status line surfaced in the UI. */
  message: string
  /** Overall completion percentage (0–100) when the stage can report one. */
  percent?: ProgressPercent
}

/**
 * Per-skill outcome entry of one in-process install run.
 * @example { name: 'azure-ai', success: true }
 */
export interface SkillInstallItemResult {
  /** Raw frontmatter name — the key the lock entry is written under. */
  name: string
  /** true only when the canonical copy, the lock entry, and every selected agent link were verified on disk. */
  success: boolean
  /** UI-safe failure reason; absent on success. */
  userMessage?: string
  /** Internal machine-readable failure class used by update orchestration. */
  failureKind?: 'update-refusal' | 'rollback-incomplete'
}

/**
 * Whole-operation outcome of one in-process install run, returned over the
 * `skills:cli:install` IPC channel. Replaces the CLI's exit-code semantics:
 * `success` is true only when every selected skill was installed AND verified,
 * and `userMessage` is safe to render in the install dialog verbatim.
 * @example { success: false, results: [], userMessage: 'Repository "a/b" was not found on GitHub.' }
 */
export interface SkillInstallOutcome {
  /** true only when every selected skill installed and verified. */
  success: boolean
  /** Per-skill outcomes; empty when the operation failed before any skill work started. */
  results: SkillInstallItemResult[]
  /** UI-safe message for an operation-level failure or the first per-skill failure. Absent on success. */
  userMessage?: string
}

/** One per-skill outcome state of an update run. */
export type SkillUpdateItemStatus =
  | 'updated'
  | 'update-available'
  | 'current'
  | 'skipped'
  | 'missing-upstream'
  | 'failed'

/**
 * Per-skill outcome entry of one in-process update run.
 * @example { name: 'azure-ai', status: 'updated' }
 */
export interface SkillUpdateItemResult {
  /** Raw lock key the update was checked under. */
  name: string
  /** Terminal state for this skill. */
  status: SkillUpdateItemStatus
  /**
   * UI-safe explanation for skipped, missing-upstream, and failed states. On
   * `updated` and `update-available` it names old copies the update leaves alone.
   */
  userMessage?: string
}

/**
 * Whole-operation outcome of one in-process update run, returned over the
 * `skills:cli:update` IPC channel. `success` is false when at least one
 * selected skill failed to check or reinstall, or when cancellation/a
 * lock-read problem failed the whole operation; skipped/current/missing
 * states are informational outcomes a future UI can render without treating
 * the whole run as broken.
 */
export interface SkillUpdateOutcome {
  /** true only when no selected skill ended in `failed`. */
  success: boolean
  /** Per-skill outcomes; empty when no lock entries matched the filter. */
  results: SkillUpdateItemResult[]
  /** UI-safe message for an operation-level failure or the first per-skill failure. */
  userMessage?: string
}

/** Arguments accepted by the `skills:cli:update` IPC channel. */
export interface UpdateSkillsOptions {
  /** Optional exact skill-name filters; omitted means every updateable lock entry. */
  skills?: string[]
  /**
   * When true, check upstream and report `update-available` without writing
   * canonical files, agent entries, or the lock. Omitted/false is the mutating update.
   */
  dryRun?: boolean
  /**
   * Renderer-generated correlation id for this exact check/apply invocation.
   * Main echoes it on every update-progress event so concurrent runs cannot
   * repaint each other's UI. Optional for backward compatibility with older
   * preload callers; main generates one when absent.
   */
  operationId?: string
  /** Exact lock-key matching for Marketplace apply; legacy callers stay case-insensitive. */
  exactSkills?: boolean
}

/** Arguments for the preload's explicitly read-only update check. */
export interface CheckSkillUpdatesOptions {
  /** Correlation id generated by the caller for progress and cancellation. */
  operationId: string
}

/** Arguments for the preload's explicitly mutating update apply. */
export interface ApplySkillUpdatesOptions {
  /** Exact lock keys selected by the user after inspecting the check. */
  skills: string[]
  /** Correlation id generated by the caller for progress and cancellation. */
  operationId: string
}

/**
 * Progress event emitted by one update check/apply invocation.
 * `operationId` is required on the wire: main always fills it, even when an
 * older caller omitted {@link UpdateSkillsOptions.operationId}.
 */
export interface SkillUpdateProgress extends InstallProgress {
  /** Correlation id of the exact update invocation that emitted this event. */
  operationId: string
}

/**
 * Marketplace installation state. The install dialog and row buttons use it
 * independently of any in-flight search.
 * @example 'installing'
 */
export type MarketplaceStatus = 'idle' | 'installing' | 'error'

/**
 * Ranking tab in the marketplace leaderboard. Each value maps 1:1 to a
 * skills.sh page used as the scrape target by `fetchLeaderboard()`.
 *
 * - `all-time`: `https://skills.sh/`
 * - `trending`: `https://skills.sh/trending`
 * - `hot`: `https://skills.sh/hot`
 *
 * @example 'all-time'
 * @example 'trending'
 */
export type RankingFilter = 'all-time' | 'trending' | 'hot'

/**
 * Per-filter leaderboard fetch status. Stored alongside cached results
 * so each ranking tab tracks its own loading state independently.
 *
 * - `idle`: cache is fresh or has never been loaded.
 * - `loading`: a fetch is in flight for this filter.
 * - `error`: the last fetch failed; `LeaderboardData.error` carries the message.
 *
 * @example 'idle'
 * @example 'loading'
 */
export type LeaderboardStatus = 'idle' | 'loading' | 'error'

/**
 * Cached leaderboard data for a single ranking filter.
 * Each filter key tracks its own fetch state and TTL independently.
 * @example
 * {
 *   skills: [...],
 *   lastFetched: 1713045600000,
 *   filter: 'trending',
 *   status: 'idle',
 * }
 */
export interface LeaderboardData {
  /** Ranked skills parsed from skills.sh HTML */
  skills: SkillSearchResult[]
  /** Timestamp of last successful fetch, used for the 30-minute cache TTL. */
  lastFetched: UnixTimestampMs
  /** Which ranking filter this data belongs to */
  filter: RankingFilter
  /** Current loading state for this filter */
  status: LeaderboardStatus
  /** Error message if status is 'error' */
  error?: string
}

/**
 * IPC argument for `skills:unlinkFromAgent` — removes one reviewed agent path.
 * Symlink unlink requires the reviewed resolved target; local folder delete
 * requires explicit confirmation plus reviewed directory identity.
 * @example
 * { skillName: 'tdd-workflow', agentId: 'cursor', linkPath: '/Users/me/.cursor/skills/tdd-workflow', targetPath: '/Users/me/.agents/skills/tdd-workflow' }
 * @example
 * { skillName: 'local-task', agentId: 'cursor', linkPath: '/Users/me/.cursor/skills/local-task', confirmedLocalDirectoryDelete: true, reviewedDirectoryIdentity }
 */
export type UnlinkFromAgentOptions =
  | {
      /** Skill whose symlink will be removed. @example "tdd-workflow" */
      skillName: SkillName
      /** Agent the symlink belongs to. */
      agentId: AgentId
      /** Absolute path to the symlink itself (inside the agent's skills directory). */
      linkPath: AbsolutePath
      /** Reviewed resolved target for symlink unlink. */
      targetPath: AbsolutePath
      /** Must be false/omitted for symlink unlink. */
      confirmedLocalDirectoryDelete?: false
      /** Local-folder identity is invalid for symlink unlink. */
      reviewedDirectoryIdentity?: never
    }
  | {
      /** Skill whose local folder will be moved to OS Trash. @example "local-task" */
      skillName: SkillName
      /** Agent the local folder belongs to. */
      agentId: AgentId
      /** Absolute path to the local folder inside the agent's skills directory. */
      linkPath: AbsolutePath
      /** True only after the local-folder destructive confirmation dialog submits. */
      confirmedLocalDirectoryDelete: true
      /** Required when deleting a local folder; proves main still sees the reviewed directory. */
      reviewedDirectoryIdentity: FilesystemEntryIdentity
      /** Symlink target is invalid for local folder delete. */
      targetPath?: never
    }

/**
 * Result from unlinking a single symlink.
 * @example { success: true }
 * @example { success: false, error: "EACCES: permission denied" }
 */
export interface UnlinkResult {
  /** true if the symlink was removed (or did not exist). */
  success: boolean
  /** Failure reason when `success` is false. */
  error?: string
}

/**
 * IPC argument for `skills:removeAllFromAgent` — wipes one agent skills folder, unless protected slot paths are supplied so those direct children are left behind.
 * @example { agentId: 'claude-code', agentPath: '/Users/me/.claude/skills', protectedSkillPaths: ['/Users/me/.claude/skills/locked'] }
 */
export interface RemoveAllFromAgentOptions {
  /** Agent whose skills directory will be cleared. */
  agentId: AgentId
  /** Absolute path to the agent's skills directory. @example "/Users/me/.claude/skills" */
  agentPath: AbsolutePath
  /** Review-time directory identity for the agent skills folder. */
  filesystemIdentity: FilesystemEntryIdentity
  /** Protected direct-child slots to preserve when deleting the agent folder. */
  protectedSkillPaths?: AbsolutePath[]
}

/**
 * Result from clearing an agent's skills folder.
 * @example { success: true, removedCount: 5, preservedCount: 1 }
 */
export interface RemoveAllFromAgentResult {
  /** true if the folder was emptied successfully. */
  success: boolean
  /** Number of entries (symlinks and local folders) removed. @example 5 */
  removedCount: SkillCount
  /** Number of protected entries intentionally left in the folder. @example 1 */
  preservedCount?: SkillCount
  /** Failure reason when `success` is false. */
  error?: string
}

/**
 * IPC argument for `skills:deleteSkill` — removes the reviewed source/local path
 * and every agent symlink pointing at it. `skillPath` preserves filesystem
 * identity when the SKILL.md metadata name differs from the folder basename.
 * @example { skillName: 'theme-generator', skillPath: '/Users/me/.agents/skills/theme-generator', filesystemIdentity: { kind: 'directory', dev: 1, ino: 2, size: 96, ctimeMs: 1, mtimeMs: 1 } }
 */
export interface DeleteSkillOptions {
  /** Skill to delete. @example "theme-generator" */
  skillName: SkillName
  /** Reviewed source/local folder path from the selected row. */
  skillPath: AbsolutePath
  /** Scan-time identity for the reviewed source/local folder path. */
  filesystemIdentity: FilesystemEntryIdentity
}

/**
 * Result from deleting a skill.
 * @example { success: true, symlinksRemoved: 3, cascadeAgents: ['cursor', 'codex'] }
 */
export interface DeleteSkillResult {
  /** true if both the source and all symlinks were removed. */
  success: boolean
  /** Count of agent symlinks that pointed at the skill before deletion. @example 3 */
  symlinksRemoved: SymlinkCount
  /** Agent IDs whose symlinks were removed during the delete. Empty if the skill had no symlinks. @example ["cursor", "codex"] */
  cascadeAgents: AgentId[]
  /** Failure reason when `success` is false. */
  error?: string
}

/**
 * Trash entry identifier — basename of the trash directory.
 * Format: `<unix_ms>-<skillName>-<rand8hex>` (e.g. `1729180800000-my-skill-a1b2c3d4`).
 * Branded so raw strings cannot be passed where a tombstone id is required.
 * @example "1729180800000-theme-generator-a1b2c3d4"
 */
export type TombstoneId = Brand<string, 'TombstoneId'>

/**
 * Construct a TombstoneId from a raw string at a trust boundary
 * (main-process trashService output, IPC input validated by Zod).
 * @example tombstoneId('1729180800000-theme-generator-a1b2c3d4')
 */
export const tombstoneId = (value: string): TombstoneId => value as TombstoneId

/**
 * IPC argument for `skills:deleteSkills` — batch delete N reviewed skills atomically with trash/undo.
 * `skillPath` is mandatory so main deletes the reviewed folder even when metadata name and basename differ.
 * @example { items: [{ skillName: 'task', skillPath: '/Users/me/.agents/skills/task', filesystemIdentity: { kind: 'directory', dev: 1, ino: 2, size: 96, ctimeMs: 1, mtimeMs: 1 } }] }
 */
export interface DeleteSkillsOptions {
  /** Skills to delete in the order the user selected them; batch runs serially. */
  items: Array<{
    skillName: SkillName
    skillPath: AbsolutePath
    filesystemIdentity: FilesystemEntryIdentity
  }>
}

/**
 * Per-item result from a batch delete. Discriminated on `outcome` so error items
 * never carry a phantom `tombstoneId`.
 *
 * Three success-or-failure shapes:
 * - `deleted`: tombstoned (source-backed or local-only). Carries a `tombstoneId`
 *   the renderer wires into the Undo toast.
 * - `orphan-cleared`: every record was a broken symlink whose source no longer
 *   exists. Cleanup is just `unlink()` calls — no tombstone, no undo, because
 *   resurrecting the broken links is meaningless.
 * - `error`: the operation failed mid-flight; the renderer flashes the row.
 *   When a multi-agent cleanup fails partway, `cascadeAgents`/`symlinksRemoved`
 *   carry the unlinks already committed to disk before the throw, so the
 *   summary mirrors disk state instead of undercounting.
 *
 * @example { skillName: 'task', outcome: 'deleted', tombstoneId: '1729180800000-task-a1b2c3d4', symlinksRemoved: 3, cascadeAgents: ['cursor'] }
 * @example { skillName: 'abandoned', outcome: 'orphan-cleared', symlinksRemoved: 2, cascadeAgents: ['cursor', 'codex'] }
 * @example { skillName: 'task', outcome: 'error', error: { message: 'Permission denied', code: 'EACCES' } }
 * @example { skillName: 'abandoned', outcome: 'error', error: { message: 'Source skill exists', code: 'ESTALE' }, symlinksRemoved: 2, cascadeAgents: ['codex', 'cursor'] }
 */
export type BulkDeleteItemResult =
  | {
      skillName: SkillName
      outcome: 'deleted'
      tombstoneId: TombstoneId
      symlinksRemoved: SymlinkCount
      cascadeAgents: AgentId[]
    }
  | {
      skillName: SkillName
      outcome: 'orphan-cleared'
      symlinksRemoved: SymlinkCount
      cascadeAgents: AgentId[]
    }
  | {
      skillName: SkillName
      outcome: 'error'
      error: { message: string; code?: string }
      /** Unlinks committed to disk before the failing iteration threw, if any. */
      symlinksRemoved?: SymlinkCount
      /** Agents whose links were removed before the throw, for partial-cleanup reporting. */
      cascadeAgents?: AgentId[]
    }

/**
 * Batch delete result. Renderer derives the list of tombstone ids for the undo
 * toast via `items.filter(i => i.outcome === 'deleted').map(i => i.tombstoneId)`.
 * @example { items: [{ skillName: 'task', outcome: 'deleted', tombstoneId: '...', symlinksRemoved: 2, cascadeAgents: ['cursor'] }] }
 */
export interface BulkDeleteResult {
  /** Per-item outcome, index-aligned with the input `items` array (serial execution). */
  items: BulkDeleteItemResult[]
}

/**
 * IPC argument for `skills:clearOrphanSymlinks` — remove reviewed dangling agent links without touching source skills.
 * @example { items: [{ skillName: 'abandoned', agents: [{ agentId: 'codex', linkPath: '/Users/me/.codex/skills/abandoned', targetPath: '/Users/me/.agents/skills/abandoned' }] }] }
 */
export interface ClearOrphanSymlinksOptions {
  /** Orphan records selected in the Symlink Health cleanup dialog. */
  items: Array<{
    skillName: SkillName
    agents: Array<{
      agentId: AgentId
      linkPath: AbsolutePath
      targetPath: AbsolutePath
    }>
  }>
}

/**
 * Per-item result from orphan-only symlink cleanup.
 * @example { skillName: 'abandoned', outcome: 'orphan-cleared', symlinksRemoved: 1, cascadeAgents: ['codex'] }
 * @example { skillName: 'abandoned', outcome: 'error', error: { message: 'Plan changed' } }
 * @example { skillName: 'abandoned', outcome: 'error', error: { message: 'Source skill exists', code: 'ESTALE' }, symlinksRemoved: 2, cascadeAgents: ['codex', 'cursor'] }
 */
export type ClearOrphanSymlinkItemResult =
  | {
      skillName: SkillName
      outcome: 'orphan-cleared'
      symlinksRemoved: SymlinkCount
      cascadeAgents: AgentId[]
    }
  | {
      skillName: SkillName
      outcome: 'error'
      error: { message: string; code?: string }
      /** Unlinks committed to disk before the failing iteration threw, if any. */
      symlinksRemoved?: SymlinkCount
      /** Agents whose links were removed before the throw, for partial-cleanup reporting. */
      cascadeAgents?: AgentId[]
    }

/**
 * Orphan-only cleanup result. Same row shape as bulk delete for dialog summary reuse, but it never returns tombstones.
 * @example { items: [{ skillName: 'abandoned', outcome: 'orphan-cleared', symlinksRemoved: 1, cascadeAgents: ['codex'] }] }
 */
export interface ClearOrphanSymlinksResult {
  /** Per-orphan-record outcome, index-aligned with the selected orphan records. */
  items: ClearOrphanSymlinkItemResult[]
}

/**
 * IPC argument for `skills:clearBrokenSymlinkSlots` — remove reviewed broken agent links after exact target revalidation.
 * @example { items: [{ agentId: 'codex', linkName: 'task', linkPath: '/Users/me/.codex/skills/task', targetPath: '/Users/me/.agents/skills/task' }] }
 */
export interface ClearBrokenSymlinkSlotsOptions {
  /** Broken slots selected in the Symlink Health cleanup dialog. */
  items: Array<{
    agentId: AgentId
    linkName: SkillName
    linkPath: AbsolutePath
    targetPath: AbsolutePath
  }>
}

/**
 * Per-slot result from broken-symlink cleanup, echoing the reviewed row identity.
 * @example { agentId: 'codex', skillName: 'task', linkPath: '/Users/me/.codex/skills/task', outcome: 'unlinked' }
 * @example { agentId: 'codex', skillName: 'task', linkPath: '/Users/me/.codex/skills/task', outcome: 'error', error: { message: 'Plan changed' } }
 */
export type ClearBrokenSymlinkSlotItemResult =
  | {
      agentId: AgentId
      skillName: SkillName
      linkPath: AbsolutePath
      outcome: 'unlinked'
    }
  | {
      agentId: AgentId
      skillName: SkillName
      linkPath: AbsolutePath
      outcome: 'error'
      error: { message: string; code?: string }
    }

/**
 * Broken-slot cleanup result; item order matches the requested slot list.
 * @example { items: [{ agentId: 'codex', skillName: 'task', linkPath: '/Users/me/.codex/skills/task', outcome: 'unlinked' }] }
 */
export interface ClearBrokenSymlinkSlotsResult {
  /** Per-slot outcome, index-aligned with the input `items` array. */
  items: ClearBrokenSymlinkSlotItemResult[]
}

/**
 * IPC argument for `skills:unlinkManyFromAgent` — batch unlink N reviewed slots from a single agent.
 * Main verifies each `linkPath` is a direct child of the selected agent path and still points at `targetPath`.
 * @example { agentId: 'cursor', items: [{ skillName: 'task', linkPath: '/Users/me/.cursor/skills/task', targetPath: '/Users/me/.agents/skills/task' }] }
 */
export interface UnlinkManyFromAgentOptions {
  /** Agent the symlinks belong to. */
  agentId: AgentId
  /** Skills whose symlinks should be removed (serial processing, no tombstone — unlink is benign). */
  items: Array<{
    skillName: SkillName
    linkPath: AbsolutePath
    targetPath: AbsolutePath
  }>
}

/**
 * Per-item result from a batch unlink. Discriminated on `outcome`.
 * @example { skillName: 'task', outcome: 'unlinked' }
 * @example { skillName: 'task', outcome: 'error', error: { message: 'EACCES', code: 'EACCES' } }
 */
export type BulkUnlinkItemResult =
  | { skillName: SkillName; outcome: 'unlinked' }
  | {
      skillName: SkillName
      outcome: 'error'
      error: { message: string; code?: string }
    }

/**
 * Batch unlink result.
 * @example { items: [{ skillName: 'task', outcome: 'unlinked' }] }
 */
export interface BulkUnlinkResult {
  /** Per-item outcome, index-aligned with the input `items` array. */
  items: BulkUnlinkItemResult[]
}

/**
 * IPC argument for `skills:restoreDeletedSkill` — undo a single tombstoned delete.
 * Main validates the `tombstoneId` against `tombstoneIdSchema` before touching the filesystem.
 * @example { tombstoneId: '1729180800000-theme-generator-a1b2c3d4' }
 */
export interface RestoreDeletedSkillOptions {
  /** Trash entry id returned in the original BulkDeleteResult. */
  tombstoneId: TombstoneId
}

/**
 * Result from restoring a tombstoned skill. Discriminated on `outcome`.
 * Partial restores surface via `symlinksSkipped` (target unreachable or linkPath occupied).
 * @example { outcome: 'restored', symlinksRestored: 3, symlinksSkipped: 0 }
 * @example { outcome: 'restored', symlinksRestored: 2, symlinksSkipped: 1 }
 * @example { outcome: 'error', error: { message: 'Trash entry missing' } }
 */
export type RestoreDeletedSkillResult =
  | {
      outcome: 'restored'
      symlinksRestored: SymlinkCount
      symlinksSkipped: SymlinkCount
    }
  | { outcome: 'error'; error: { message: string; code?: string } }

/**
 * IPC argument for `skills:createSymlinks` — points every target agent's
 * skills directory at a single shared skill source.
 * @example
 * { skillName: 'theme-generator', skillPath: '/Users/me/.agents/skills/theme-generator', agentIds: ['claude-code', 'cursor'] }
 */
export interface CreateSymlinksOptions {
  /** Skill being shared out. @example "theme-generator" */
  skillName: SkillName
  /** Absolute path to the skill source directory (the symlink target). @example "/Users/me/.agents/skills/theme-generator" */
  skillPath: AbsolutePath
  /** Agents that should receive the symlink. */
  agentIds: AgentId[]
}

/**
 * Result from `skills:createSymlinks`.
 * @example { success: true, created: 2, failures: [] }
 * @example { success: false, created: 1, failures: [{ agentId: 'codex', error: 'EEXIST' }] }
 */
export interface CreateSymlinksResult {
  /** true if every requested agent now has a valid symlink. */
  success: boolean
  /** Number of agents for which a symlink was newly created. @example 2 */
  created: SymlinkCount
  /** Per-agent failure list (empty on full success). */
  failures: Array<{ agentId: AgentId; error: string }>
}

/**
 * IPC argument for `skills:copyToAgents` — copies a skill that lives inside
 * one agent's directory into other agents (for the "copy for agent
 * collaboration" flow, where symlinks are intentionally NOT used).
 * @example
 * { skillName: 'my-skill', sourcePath: '/Users/me/.claude/skills/my-skill', targetAgentIds: ['cursor', 'windsurf'] }
 */
export interface CopyToAgentsOptions {
  /** Skill name, used as the destination folder name in each target agent. @example "my-skill" */
  skillName: SkillName
  /** Absolute path to the source entry to replicate. May be a source-directory path or an agent-local symlink/directory path. @example "/Users/me/.claude/skills/my-skill" */
  sourcePath: AbsolutePath
  /** Agents that should receive a full copy (not a symlink). */
  targetAgentIds: AgentId[]
}

/**
 * Result from `skills:copyToAgents`.
 * @example { success: true, copied: 2, failures: [] }
 * @example { success: false, copied: 1, failures: [{ agentId: 'codex', error: 'Already exists' }] }
 */
export interface CopyToAgentsResult {
  /** true if every target agent received a copy. */
  success: boolean
  /** Number of agents successfully copied to. @example 2 */
  copied: AgentCount
  /** Per-agent failure list (empty on full success). */
  failures: Array<{ agentId: AgentId; error: string }>
}

/**
 * One selected skill's outcome inside a {@link BulkCopyToAgentsResult}.
 * Mirrors a single `copyToAgents` IPC result, tagged with the skill it came from.
 * @example { skillName: 'my-skill', copied: 2, failures: [] }
 */
export interface PerSkillCopyOutcome {
  /** The skill that was copied. */
  skillName: SkillName
  /** Number of target agents this skill was successfully copied to. @example 2 */
  copied: AgentCount
  /** Per-agent failures for THIS skill (e.g. destination already exists). */
  failures: CopyToAgentsResult['failures']
}

/**
 * Aggregate result of a bulk copy-to-agents run. The renderer fans the
 * `copyToAgents` IPC out once per selected skill and collects every outcome —
 * even when some skills or targets fail — so the batch never aborts on a single
 * bad skill. Summarised for the user by `summarizeBulkCopyResult`.
 * @example { perSkill: [{ skillName: 'a', copied: 1, failures: [] }] }
 */
export interface BulkCopyToAgentsResult {
  /** One outcome per selected skill, in dispatch order. */
  perSkill: PerSkillCopyOutcome[]
}

/**
 * A sync conflict: a real folder already exists at the path where the skill
 * symlink would be created. Surfaced to the user for create-vs-replace choice.
 * @example
 * {
 *   skillName: 'my-skill',
 *   agentId: 'claude-code',
 *   agentName: 'Claude Code',
 *   agentSkillPath: '/Users/me/.claude/skills/my-skill',
 * }
 */
export interface SyncConflict {
  /** Skill whose symlink would collide. @example "my-skill" */
  skillName: SkillName
  /** Agent where the collision was found. */
  agentId: AgentId
  /** Agent display name (same row in AGENT_DEFINITIONS as agentId). */
  agentName: AgentName
  /** Absolute path of the existing folder that blocks symlink creation. @example "/Users/me/.claude/skills/my-skill" */
  agentSkillPath: AbsolutePath
}

/**
 * Scope for the missing-link preview opened by {@link CleanupAgentDialog}.
 * A target is mandatory so recovery cannot distribute skills across all agents.
 * @example { agentId: 'cursor' }
 */
export interface SyncPreviewOptions {
  agentId: AgentId
}

/**
 * Result from sync preview (dry run).
 * @example { forAgent: 'cursor', totalSkills: 5, totalAgents: 1, toCreate: 3, alreadySynced: 2, conflicts: [] }
 */
export interface SyncPreviewResult {
  /** Number of source skills considered. @example 5 */
  totalSkills: SkillCount
  /** Number of available target agents (0 or 1). @example 1 */
  totalAgents: AgentCount
  /** Symlinks that would be created on execute (excludes conflicts). @example 10 */
  toCreate: SymlinkCount
  /** Symlinks already in place — nothing to do for these. @example 5 */
  alreadySynced: SymlinkCount
  /** Per-agent folders that block creation that recovery leaves untouched. */
  conflicts: SyncConflict[]
  /**
   * Echoes the target `agentId` the preview was computed with.
   * Lets the renderer keep dialog state in sync with the preview that
   * actually returned (defends against stale dialog after agent switch).
   */
  forAgent: AgentId
}

/**
 * Scope for missing-link recovery confirmed by {@link CleanupAgentDialog}.
 * Existing links and real folders are preserved; conflicts are never replaced.
 * @example { agentId: 'cursor' }
 */
export interface SyncExecuteOptions {
  agentId: AgentId
}

/**
 * Outcome of a single (skill × agent) row processed during sync execution.
 * Each row in `SyncExecuteResult.details` carries one of these — the
 * renderer uses the value to render a per-row icon and color in the
 * post-sync result dialog.
 *
 * - `created`: new symlink was created at this slot.
 * - `skipped`: slot was already in the desired state (already-synced
 *   symlink or real-folder conflict) — no filesystem change.
 * - `error`: operation failed; the row carries a `error: string` message.
 *
 * @example 'created'
 * @example 'skipped'
 */
export type SyncResultAction = 'created' | 'skipped' | 'error'

/** Shared fields for every sync result row. */
type SyncResultBase = {
  /** Skill involved in this row. @example "my-skill" */
  skillName: SkillName
  /** Agent display name this row refers to. @example "Claude Code" */
  agentName: AgentName
}

/**
 * Per-item detail from sync execution, used to render a diff of what happened.
 * Discriminated on `action` so error rows always carry a message.
 * @example { skillName: 'my-skill', agentName: 'Claude Code', action: 'created' }
 * @example { skillName: 's', agentName: 'Cursor', action: 'error', error: 'EACCES' }
 */
export type SyncResultItem =
  | (SyncResultBase & { action: 'created' | 'skipped' })
  | (SyncResultBase & { action: 'error'; error: string })

/**
 * Result from executing sync.
 * @example { success: true, created: 10, skipped: 5, errors: [], details: [...] }
 */
export interface SyncExecuteResult {
  /** true if every planned operation succeeded (errors.length === 0). */
  success: boolean
  /** Number of newly-created symlinks. @example 10 */
  created: SymlinkCount
  /** Number of already-synced items that were skipped. @example 5 */
  skipped: SymlinkCount
  /** Per-path errors encountered during execution (empty on full success). */
  errors: Array<{ path: AbsolutePath; error: string }>
  /** Per-item action details for displaying a sync diff in the UI. */
  details: SyncResultItem[]
}

/**
 * Why a stale lock record cannot be pruned, even though its skill is gone.
 *
 * Both values name a state the user can act on themselves, which is the whole
 * point of separating them from a plain failure: a record that merely `failed`
 * is worth retrying, one that is `unprunable` is not.
 * - `name-collision`: another lock key sanitizes to the same source directory,
 *   so "does this skill still exist" no longer answers anything about either
 *   record, and upstream `removeSkillFromLock` is last-write-wins over the
 *   sanitized name — delegating would delete the wrong one.
 * - `agent-copy`: some agent holds a REAL directory (not a symlink) under this
 *   name, and `skills remove --global` would recursively delete it out of every
 *   agent directory, including `~/.claude/skills` and `~/.cursor/skills`.
 */
export type UnprunableReason = 'name-collision' | 'agent-copy'

/**
 * A lock record that is stale but blocked from pruning, with the reason.
 * @example { name: 'old-skill', reason: 'agent-copy' }
 */
export interface UnprunableLockEntry {
  /** Raw lock key, exactly as the CLI stores it. */
  name: SkillName
  /** What blocks the prune. */
  reason: UnprunableReason
}

/**
 * Result of scanning the skills CLI lock for records whose skill is gone.
 * `unavailable` means one side of the comparison could not be read (the lock,
 * or `~/.agents/skills` itself). It is deliberately NOT "0 stale": with half
 * the picture missing, every surviving record would look deletable.
 *
 * `unprunable` deliberately exists only on the `ok` arm. An unavailable scan
 * read nothing, so it has no more standing to name a blocked record than it has
 * to name a stale one — do NOT add the field to the failure arm.
 * @example { status: 'ok', names: ['old-skill'], unprunable: [] }
 * @example { status: 'unavailable' }
 */
export type StaleLockScanResult =
  | {
      status: 'ok'
      /** Records safe to delegate to `skills remove` right now. */
      names: SkillName[]
      /** Records that are stale but blocked, each with why. */
      unprunable: UnprunableLockEntry[]
    }
  | { status: 'unavailable' }

/**
 * IPC argument for `skills:lock:prune` — the exact stale lock records the user
 * confirmed in the dialog. Main revalidates every name before acting on it.
 * @example { names: ['old-skill', 'another-gone-skill'] }
 */
export interface PruneLockEntriesOptions {
  /** Raw lock keys to remove (never sanitized — the CLI looks them up by raw name). */
  names: SkillName[]
}

/**
 * Outcome of a prune, decided by re-reading the lock rather than by the CLI's
 * exit code (`skills remove` logs per-item failures and still exits 0).
 * @example { pruned: ['old-skill'], skipped: [], failed: [] }
 */
export interface PruneLockEntriesResult {
  /** Records that are gone from the lock after the run. */
  pruned: SkillName[]
  /** Names dropped before the call: already untracked, or the skill came back. */
  skipped: SkillName[]
  /** Records that survived the removal, or that could not be verified. */
  failed: SkillName[]
}
