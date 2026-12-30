import type {
  BackgroundUploadId,
  BackgroundDraftId,
  BackgroundApplyAcceptance,
  BackgroundApplyInput,
  BackgroundApplySource,
  BackgroundCatalog,
  BackgroundLayout,
  BackgroundPreview,
  BackgroundSnapshot,
  BackgroundUploadDraft,
} from '@/shared/backgrounds'
import type {
  SettingsRequestId,
  Settings,
  SettingsPatch,
} from '@/shared/settings'

import type { ActivityEvent, ActivityListOptions } from './activityLog'
import type {
  AdoptSavedProtectionOptions,
  AdoptSavedProtectionResult,
  ProtectFoldersOptions,
  ProtectFoldersResult,
  ProtectionActionResult,
  ProtectionCheckResult,
  ProtectionRecordOptions,
  RestoreVersionOptions,
} from './protection'
import type {
  SkillFileRead,
  SkillFilesListing,
  SkillFilesRequest,
} from './skillFiles'
import type { ThemeState } from './theme'
import type {
  AbsolutePath,
  Agent,
  BulkDeleteResult,
  BulkUnlinkResult,
  ClearOrphanSymlinksOptions,
  ClearOrphanSymlinksResult,
  ClearBrokenSymlinkSlotsOptions,
  ClearBrokenSymlinkSlotsResult,
  CliCommandOperationResult,
  CliCommandStatus,
  CopyToAgentsOptions,
  CopyToAgentsResult,
  CreateSymlinksOptions,
  CreateSymlinksResult,
  DeleteProgressPayload,
  DeleteSkillsOptions,
  DownloadProgress,
  FolderActionResult,
  HttpUrl,
  PixelHeight,
  PixelWidth,
  PruneLockEntriesOptions,
  PruneLockEntriesResult,
  RemoveAllFromAgentOptions,
  RemoveAllFromAgentResult,
  RemoveEmptyAgentFolderOptions,
  RemoveEmptyAgentFolderResult,
  RestoreDeletedSkillsOptions,
  RestoreDeletedSkillsResult,
  Skill,
  SkillBinaryContent,
  SkillFile,
  SkillFileContent,
  SourceStats,
  StaleLockScanResult,
  SyncExecuteOptions,
  SyncExecuteResult,
  SyncPreviewOptions,
  SyncPreviewResult,
  UnlinkFromAgentOptions,
  UnlinkManyFromAgentOptions,
  UnlinkResult,
  UpdateErrorPayload,
  UpdateInfo,
} from './types'

/**
 * Contract mapping IPC invoke channels to their argument tuples and return types.
 * Both main-process handlers (typedHandle) and preload callers (typedInvoke)
 * are statically checked against this single source of truth.
 * @example
 * // Main process:
 * typedHandle('skills:getAll', async () => scanSkills())
 * // Preload:
 * typedInvoke('skills:getAll') // Promise<Skill[]>
 */
export interface IpcInvokeContract {
  'skills:getAll': { args: []; result: Skill[] }
  'skills:lock:scanStale': { args: []; result: StaleLockScanResult }
  'skills:lock:prune': {
    args: [PruneLockEntriesOptions]
    result: PruneLockEntriesResult
  }
  /** Takes no path: only the main process decides which file is the skill lock. */
  'skills:lock:read': { args: []; result: SkillFileRead }
  'skills:unlinkFromAgent': {
    args: [UnlinkFromAgentOptions]
    result: UnlinkResult
  }
  'skills:removeAllFromAgent': {
    args: [RemoveAllFromAgentOptions]
    result: RemoveAllFromAgentResult
  }
  'skills:createSymlinks': {
    args: [CreateSymlinksOptions]
    result: CreateSymlinksResult
  }
  'skills:copyToAgents': {
    args: [CopyToAgentsOptions]
    result: CopyToAgentsResult
  }
  'skills:deleteSkills': {
    args: [DeleteSkillsOptions]
    result: BulkDeleteResult
  }
  'skills:clearOrphanSymlinks': {
    args: [ClearOrphanSymlinksOptions]
    result: ClearOrphanSymlinksResult
  }
  'skills:clearBrokenSymlinkSlots': {
    args: [ClearBrokenSymlinkSlotsOptions]
    result: ClearBrokenSymlinkSlotsResult
  }
  'skills:unlinkManyFromAgent': {
    args: [UnlinkManyFromAgentOptions]
    result: BulkUnlinkResult
  }
  'skills:restoreDeletedSkills': {
    args: [RestoreDeletedSkillsOptions]
    result: RestoreDeletedSkillsResult
  }
  'protection:check': { args: []; result: ProtectionCheckResult }
  'protection:protect': {
    args: [ProtectFoldersOptions]
    result: ProtectFoldersResult
  }
  'protection:repair': {
    args: [ProtectionRecordOptions]
    result: ProtectionActionResult
  }
  'protection:restore': {
    args: [RestoreVersionOptions]
    result: ProtectionActionResult
  }
  'protection:unprotect': {
    args: [ProtectionRecordOptions]
    result: ProtectionActionResult
  }
  'protection:deleteBackups': {
    args: [ProtectionRecordOptions]
    result: ProtectionActionResult
  }
  'protection:adoptSaved': {
    args: [AdoptSavedProtectionOptions]
    result: AdoptSavedProtectionResult
  }
  'agents:getAll': { args: []; result: Agent[] }
  'agents:removeEmptyFolder': {
    args: [RemoveEmptyAgentFolderOptions]
    result: RemoveEmptyAgentFolderResult
  }
  'source:getStats': { args: []; result: SourceStats }
  'files:listDetailed': { args: [SkillFilesRequest]; result: SkillFilesListing }
  'files:cancelList': { args: [SkillFilesRequest]; result: void }
  'files:readDetailed': {
    args: [AbsolutePath, AbsolutePath]
    result: SkillFileRead
  }
  'files:list': { args: [AbsolutePath]; result: SkillFile[] }
  'files:read': { args: [AbsolutePath]; result: SkillFileContent | null }
  'files:readBinary': {
    args: [AbsolutePath]
    result: SkillBinaryContent | null
  }
  'sync:preview': { args: [SyncPreviewOptions]; result: SyncPreviewResult }
  'sync:execute': { args: [SyncExecuteOptions]; result: SyncExecuteResult }
  'update:download': { args: []; result: void }
  'update:install': { args: []; result: void }
  'update:check': { args: []; result: void }
  'shell:openExternal': { args: [HttpUrl]; result: void }
  'cliCommand:getStatus': { args: []; result: CliCommandStatus }
  'cliCommand:install': { args: []; result: CliCommandOperationResult }
  'cliCommand:remove': { args: []; result: CliCommandOperationResult }
  'settings:open': { args: []; result: void }
  'settings:get': { args: []; result: Settings }
  'settings:set': {
    args: [SettingsPatch, requestId?: SettingsRequestId]
    result: Settings
  }
  'backgrounds:list': { args: []; result: BackgroundCatalog }
  'backgrounds:importImage': { args: []; result: BackgroundUploadDraft | null }
  'backgrounds:discardDraft': {
    args: [{ draftId: BackgroundDraftId }]
    result: void
  }
  'backgrounds:preview': {
    args: [BackgroundApplySource]
    result: BackgroundPreview
  }
  'backgrounds:apply': {
    args: [BackgroundApplyInput]
    result: BackgroundApplyAcceptance
  }
  'backgrounds:clear': { args: []; result: Settings }
  'backgrounds:removeUpload': {
    args: [{ uploadId: BackgroundUploadId }]
    result: Settings
  }
  'backgrounds:setLayout': { args: [BackgroundLayout]; result: Settings }
  'backgrounds:getSnapshot': { args: []; result: BackgroundSnapshot }
  'backgrounds:retryDisplay': { args: []; result: BackgroundSnapshot }
  'theme:broadcast': { args: [ThemeState]; result: void }
  'activity:list': {
    // Always 1-arg (possibly `undefined`) to match the Zod tuple schema.
    // Preload forwards the options arg even when it is
    // `undefined`, so this contract reflects reality.
    args: [ActivityListOptions | undefined]
    result: ActivityEvent[]
  }
  // Folder actions are intentionally typed as `Promise<FolderActionResult>`
  // (never throws) so the renderer can render a toast without try/catch.
  // Main-process exceptions get caught at the typedHandle boundary and
  // converted to `{ ok: false, reason: 'launch-failed', message }`.
  'folder:revealInFinder': { args: [AbsolutePath]; result: FolderActionResult }
  'folder:openInTerminal': { args: [AbsolutePath]; result: FolderActionResult }
  // Returns the *content* bounds of the live main window — `null` when the
  // window has been closed/destroyed. Settings → "Use current window size"
  // calls this and writes the result into `settings.windowSize`.
  'window:getMainBounds': {
    args: []
    result: { width: PixelWidth; height: PixelHeight } | null
  }
}

/**
 * Contract mapping IPC event channels (one-way, main -> renderer) to their payload types.
 * Used for push notifications like app-update and bulk-delete progress.
 * @example
 * // Main process sends:
 * win.webContents.send('update:available', { version: '1.2.0' })
 * // Renderer listens:
 * ipcRenderer.on('update:available', (_, info) => ...)
 */
export interface IpcEventContract {
  'skills:deleteProgress': DeleteProgressPayload
  'update:checking': void
  'update:available': UpdateInfo
  'update:not-available': void
  'update:progress': DownloadProgress
  'update:downloaded': UpdateInfo
  'update:error': UpdateErrorPayload
  'settings:changed': { settings: Settings; requestId?: SettingsRequestId }
  'backgrounds:changed': BackgroundSnapshot
  'theme:changed': ThemeState
  'view:toggleInspector': void
  'view:resetSidebarWidth': void
  'activity:changed': ActivityEvent[]
}

/** Union of every request/response IPC invoke channel name in {@link IpcInvokeContract}. */
export type IpcInvokeChannel = keyof IpcInvokeContract
/** Union of every one-way (main → renderer) IPC event channel name in {@link IpcEventContract}. */
export type IpcEventChannel = keyof IpcEventContract

/**
 * Bridge methods of one feature, taken from its `<feature>:<method>` channels.
 * @example InvokeApi<'protection'>['check'] // () => Promise<ProtectionCheckResult>
 */
type InvokeApi<Feature extends string> = {
  [
    Channel in Extract<
      IpcInvokeChannel,
      `${Feature}:${string}`
    > as Channel extends `${Feature}:${infer Method}` ? Method : never
  ]: (
    ...args: IpcInvokeContract[Channel]['args']
  ) => Promise<IpcInvokeContract[Channel]['result']>
}

/** Preload, renderer and E2E derive the Protect bridge from the contract together. */
export type ProtectionApi = InvokeApi<'protection'>

/** Preload, renderer and E2E derive the background bridge from the invoke/event contract together. */
export type BackgroundsApi = InvokeApi<'backgrounds'> & {
  onChanged: (callback: (snapshot: BackgroundSnapshot) => void) => () => void
}
