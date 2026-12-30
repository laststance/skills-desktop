import { contextBridge } from 'electron'
import { match } from 'ts-pattern'

import type { ActivityEvent, ActivityListOptions } from '@/shared/activityLog'
import type {
  BackgroundDraftId,
  BackgroundUploadId,
  BackgroundApplyInput,
  BackgroundApplySource,
  BackgroundLayout,
  BackgroundSnapshot,
} from '@/shared/backgrounds'
import { IPC_CHANNELS } from '@/shared/ipc-channels'
import type {
  BackgroundsApi,
  IpcEventContract,
  ProtectionApi,
} from '@/shared/ipc-contract'
import type {
  AdoptSavedProtectionOptions,
  ProtectFoldersOptions,
  ProtectionRecordOptions,
  RestoreVersionOptions,
} from '@/shared/protection'
import { toSettingsRequestId } from '@/shared/settings'
import type {
  SettingsRequestId,
  Settings,
  SettingsPatch,
} from '@/shared/settings'
import type { SkillFilesRequest } from '@/shared/skillFiles'
import type { ThemeState } from '@/shared/theme'
import type {
  AbsolutePath,
  ClearOrphanSymlinksOptions,
  ClearBrokenSymlinkSlotsOptions,
  CliCommandOperationResult,
  CliCommandStatus,
  CopyToAgentsOptions,
  CreateSymlinksOptions,
  DeleteProgressPayload,
  DeleteSkillsOptions,
  DownloadProgress,
  HttpUrl,
  PruneLockEntriesOptions,
  RemoveAllFromAgentOptions,
  RemoveEmptyAgentFolderOptions,
  RestoreDeletedSkillsOptions,
  SyncExecuteOptions,
  SyncPreviewOptions,
  UnlinkFromAgentOptions,
  UnlinkManyFromAgentOptions,
  UpdateInfo,
} from '@/shared/types'

import { createIpcListener } from './ipcListener'
import { recordedIpcEvents } from './ipcRecorder'
import { typedInvoke } from './typedInvoke'

// Generated before IPC dispatch, so even an already-sent older reply can be discarded on receipt.
let latestSettingsRequestId: SettingsRequestId | undefined

// Expose protected methods to renderer process
contextBridge.exposeInMainWorld('electron', {
  // Shell API (external links).
  // Must go through IPC: the `shell` module is unavailable in sandboxed
  // preload scripts and is only callable from the main process.
  // URL shape (http/https only) is enforced by the Zod schema at the handler.
  shell: {
    openExternal: async (url: HttpUrl) =>
      typedInvoke('shell:openExternal', url),
  },
  // App CLI command API. Renderer asks main to inspect or mutate
  // ~/.local/bin/skills-desktop because Context Isolation forbids direct fs.
  cliCommand: {
    getStatus: async (): Promise<CliCommandStatus> =>
      typedInvoke('cliCommand:getStatus'),
    install: async (): Promise<CliCommandOperationResult> =>
      typedInvoke('cliCommand:install'),
    remove: async (): Promise<CliCommandOperationResult> =>
      typedInvoke('cliCommand:remove'),
  },
  // Skills API
  skills: {
    getAll: async () => typedInvoke('skills:getAll'),
    unlinkFromAgent: async (options: UnlinkFromAgentOptions) =>
      typedInvoke('skills:unlinkFromAgent', options),
    removeAllFromAgent: async (options: RemoveAllFromAgentOptions) =>
      typedInvoke('skills:removeAllFromAgent', options),
    createSymlinks: async (options: CreateSymlinksOptions) =>
      typedInvoke('skills:createSymlinks', options),
    copyToAgents: async (options: CopyToAgentsOptions) =>
      typedInvoke('skills:copyToAgents', options),
    // deleteSkills runs serially in main; batches of >=10 emit progress events.
    deleteSkills: async (options: DeleteSkillsOptions) =>
      typedInvoke('skills:deleteSkills', options),
    clearOrphanSymlinks: async (options: ClearOrphanSymlinksOptions) =>
      typedInvoke('skills:clearOrphanSymlinks', options),
    clearBrokenSymlinkSlots: async (options: ClearBrokenSymlinkSlotsOptions) =>
      typedInvoke('skills:clearBrokenSymlinkSlots', options),
    unlinkManyFromAgent: async (options: UnlinkManyFromAgentOptions) =>
      typedInvoke('skills:unlinkManyFromAgent', options),
    restoreDeletedSkills: async (options: RestoreDeletedSkillsOptions) =>
      typedInvoke('skills:restoreDeletedSkills', options),
    onDeleteProgress: createIpcListener<DeleteProgressPayload>(
      IPC_CHANNELS.SKILLS_DELETE_PROGRESS,
    ),
    // Skills CLI lock file: find records whose skill is gone, then remove them.
    scanStaleLockEntries: async () => typedInvoke('skills:lock:scanStale'),
    pruneLockEntries: async (options: PruneLockEntriesOptions) =>
      typedInvoke('skills:lock:prune', options),
    readSkillLock: async () => typedInvoke('skills:lock:read'),
  },
  // Protect API. Main owns the permissions, the records and the backups; the
  // renderer asks for the state again after every change.
  protection: {
    check: async () => typedInvoke('protection:check'),
    protect: async (options: ProtectFoldersOptions) =>
      typedInvoke('protection:protect', options),
    repair: async (options: ProtectionRecordOptions) =>
      typedInvoke('protection:repair', options),
    restore: async (options: RestoreVersionOptions) =>
      typedInvoke('protection:restore', options),
    unprotect: async (options: ProtectionRecordOptions) =>
      typedInvoke('protection:unprotect', options),
    deleteBackups: async (options: ProtectionRecordOptions) =>
      typedInvoke('protection:deleteBackups', options),
    adoptSaved: async (options: AdoptSavedProtectionOptions) =>
      typedInvoke('protection:adoptSaved', options),
  } satisfies ProtectionApi,
  // Agents API
  agents: {
    getAll: async () => typedInvoke('agents:getAll'),
    removeEmptyFolder: async (options: RemoveEmptyAgentFolderOptions) =>
      typedInvoke('agents:removeEmptyFolder', options),
  },
  // Source API
  source: {
    getStats: async () => typedInvoke('source:getStats'),
  },
  // Files API
  files: {
    listDetailed: async (request: SkillFilesRequest) =>
      typedInvoke('files:listDetailed', request),
    cancelList: async (request: SkillFilesRequest) =>
      typedInvoke('files:cancelList', request),
    readDetailed: async (root: AbsolutePath, path: AbsolutePath) =>
      typedInvoke('files:readDetailed', root, path),
    list: async (skillPath: AbsolutePath) =>
      typedInvoke('files:list', skillPath),
    read: async (filePath: AbsolutePath) => typedInvoke('files:read', filePath),
    readBinary: async (filePath: AbsolutePath) =>
      typedInvoke('files:readBinary', filePath),
  },
  // Update API
  update: {
    // Event listeners
    onChecking: createIpcListener<void>(IPC_CHANNELS.UPDATE_CHECKING),
    onAvailable: createIpcListener<UpdateInfo>(IPC_CHANNELS.UPDATE_AVAILABLE),
    onNotAvailable: createIpcListener<void>(IPC_CHANNELS.UPDATE_NOT_AVAILABLE),
    onProgress: createIpcListener<DownloadProgress>(
      IPC_CHANNELS.UPDATE_PROGRESS,
    ),
    onDownloaded: createIpcListener<UpdateInfo>(IPC_CHANNELS.UPDATE_DOWNLOADED),
    onError: createIpcListener<{ message: string }>(IPC_CHANNELS.UPDATE_ERROR),
    // Actions
    download: async () => typedInvoke('update:download'),
    install: async () => typedInvoke('update:install'),
    check: async () => typedInvoke('update:check'),
  },
  // Sync API
  sync: {
    preview: async (options: SyncPreviewOptions) =>
      typedInvoke('sync:preview', options),
    execute: async (options: SyncExecuteOptions) =>
      typedInvoke('sync:execute', options),
  },
  // Settings — main process holds the JSON source of truth at
  // userData/settings.json; renderers cache via Redux and converge via
  // the `settings:changed` broadcast event. `open` opens (or focuses)
  // the dedicated Settings BrowserWindow (App menu Cmd+, and sidebar
  // gear icon both route here).
  settings: {
    open: async () => typedInvoke('settings:open'),
    get: async () => typedInvoke('settings:get'),
    set: async (partial: SettingsPatch) => {
      latestSettingsRequestId = toSettingsRequestId(crypto.randomUUID())
      return typedInvoke('settings:set', partial, latestSettingsRequestId)
    },
    onChanged: (callback: (settings: Settings) => void) =>
      createIpcListener<IpcEventContract['settings:changed']>(
        IPC_CHANNELS.SETTINGS_CHANGED,
      )(({ settings, requestId }) => {
        // External updates always apply; only our latest save may reconcile this window.
        if (requestId === undefined || requestId === latestSettingsRequestId) {
          callback(settings)
        }
      }),
  },
  // Subscribe before fetching a snapshot; Main revisions order delayed replies and accepted work survives closure.
  backgrounds: {
    list: async () => typedInvoke(IPC_CHANNELS.BACKGROUNDS_LIST),
    importImage: async () => typedInvoke(IPC_CHANNELS.BACKGROUNDS_IMPORT_IMAGE),
    discardDraft: async (options: { draftId: BackgroundDraftId }) =>
      typedInvoke(IPC_CHANNELS.BACKGROUNDS_DISCARD_DRAFT, options),
    preview: async (source: BackgroundApplySource) =>
      typedInvoke(IPC_CHANNELS.BACKGROUNDS_PREVIEW, source),
    apply: async (input: BackgroundApplyInput) =>
      typedInvoke(IPC_CHANNELS.BACKGROUNDS_APPLY, input),
    clear: async () => typedInvoke(IPC_CHANNELS.BACKGROUNDS_CLEAR),
    removeUpload: async (options: { uploadId: BackgroundUploadId }) =>
      typedInvoke(IPC_CHANNELS.BACKGROUNDS_REMOVE_UPLOAD, options),
    setLayout: async (layout: BackgroundLayout) =>
      typedInvoke(IPC_CHANNELS.BACKGROUNDS_SET_LAYOUT, layout),
    getSnapshot: async () => typedInvoke(IPC_CHANNELS.BACKGROUNDS_GET_SNAPSHOT),
    retryDisplay: async () =>
      typedInvoke(IPC_CHANNELS.BACKGROUNDS_RETRY_DISPLAY),
    onChanged: createIpcListener<BackgroundSnapshot>(
      IPC_CHANNELS.BACKGROUNDS_CHANGED,
    ),
  } satisfies BackgroundsApi,
  // Theme — unlike settings, the source of truth is renderer Redux (persisted
  // to localStorage), so main only relays. `broadcast` publishes the window's
  // resolved theme; `onChanged` lets every other window adopt it, which is
  // what keeps an open Settings window from being stranded in the old palette
  // when the main window switches Dark <-> Light.
  theme: {
    broadcast: async (state: ThemeState) =>
      typedInvoke('theme:broadcast', state),
    onChanged: createIpcListener<ThemeState>(IPC_CHANNELS.THEME_CHANGED),
  },
  // View menu items that change the layout of the main window.
  view: {
    onToggleInspector: createIpcListener<void>(
      IPC_CHANNELS.VIEW_TOGGLE_INSPECTOR,
    ),
    onResetSidebarWidth: createIpcListener<void>(
      IPC_CHANNELS.VIEW_RESET_SIDEBAR_WIDTH,
    ),
  },
  // Activity timeline — append-only event log owned by main (userData/
  // activity-log.json). Renderer hydrates via `activity:list` and converges
  // via the `activity:changed` broadcast, mirroring the settings sync above.
  activity: {
    list: async (options?: ActivityListOptions) =>
      typedInvoke('activity:list', options),
    onChanged: createIpcListener<ActivityEvent[]>(
      IPC_CHANNELS.ACTIVITY_CHANGED,
    ),
  },
  // Folder actions — main-process-only because both `shell.openPath` and
  // `child_process.spawn('open', …)` are unavailable in sandboxed preload.
  // Both methods return `FolderActionResult` instead of throwing so the
  // renderer can render a toast without try/catch.
  folder: {
    revealInFinder: async (folderPath: AbsolutePath) =>
      typedInvoke('folder:revealInFinder', folderPath),
    openInTerminal: async (folderPath: AbsolutePath) =>
      typedInvoke('folder:openInTerminal', folderPath),
  },
  // Main window introspection. `getMainBounds` resolves with `null` when
  // the main window has been closed (Settings may still be open), letting
  // the renderer fall back gracefully instead of throwing.
  window: {
    getMainBounds: async () => typedInvoke('window:getMainBounds'),
  },
})

// E2E-only escape hatch from the typed `electron.*` IPC contract above.
//
// Why this lives outside the contract: E2E specs need to assert on raw
// IPC traffic (e.g. "SKILLS_DELETE_PROGRESS fired exactly 10 times for the
// bulk-delete batch at the threshold"). Routing those assertions through the
// typed surface would force every channel to ship an `events()` accessor in
// production code purely to support tests — leaking test concerns into the
// production preload API.
//
// Why this is safe:
//   1. `__E2E_BUILD__` is a Vite `define` build-time constant. In production
//      builds the constant resolves to `false`, so this `if` block becomes
//      `if (false) { ... }` and the `contextBridge.exposeInMainWorld` call —
//      including the entire `recordedIpcEvents` import chain — is removed by
//      tree-shaking. Verify with `pnpm build && grep -r __ipcEvents__ out/`
//      (expected: zero matches).
//   2. The recorder only mirrors channels we already invoke from the renderer;
//      it cannot be used to invoke new channels or escalate privilege.
//
// If you find yourself reaching for this bridge from production code paths,
// stop and add the channel to the typed `electron.*` surface instead.
// __E2E_BUILD__ is boolean.
match(__E2E_BUILD__)
  .with(true, () => {
    contextBridge.exposeInMainWorld('__ipcEvents__', {
      list: () => recordedIpcEvents.slice(),
      clear: () => {
        recordedIpcEvents.length = 0
      },
      count: (channel: string) =>
        recordedIpcEvents.filter((event) => event.channel === channel).length,
    })
  })
  .with(false, () => undefined)
  .exhaustive()
