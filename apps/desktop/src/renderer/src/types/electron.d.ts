import type {
  SkillFileRead,
  SkillFilesListing,
  SkillFilesRequest,
} from '@/shared/skillFiles'

import type {
  ActivityEvent,
  ActivityListOptions,
} from '../../../shared/activityLog'
import type { BackgroundsApi } from '../../../shared/ipc-contract'
import type { Settings, SettingsPatch } from '../../../shared/settings'
import type { ThemeState } from '../../../shared/theme'
import type {
  AbsolutePath,
  Skill,
  Agent,
  SourceStats,
  SkillBinaryContent,
  SkillFile,
  SkillFileContent,
  UpdateInfo,
  UpdateErrorPayload,
  DeleteProgressPayload,
  DownloadProgress,
  FolderActionResult,
  CliCommandOperationResult,
  PixelHeight,
  PixelWidth,
  PruneLockEntriesOptions,
  PruneLockEntriesResult,
  StaleLockScanResult,
  RankingFilter,
  SkillInstallOutcome,
  ApplySkillUpdatesOptions,
  CheckSkillUpdatesOptions,
  SkillUpdateOutcome,
  SkillUpdateProgress,
  UpdateSkillsOptions,
  SkillSearchResult,
  InstallOptions,
  CliCommandStatus,
  InstallProgress,
  UnlinkFromAgentOptions,
  UnlinkResult,
  RemoveAllFromAgentOptions,
  RemoveAllFromAgentResult,
  RemoveEmptyAgentFolderOptions,
  RemoveEmptyAgentFolderResult,
  DeleteSkillOptions,
  DeleteSkillResult,
  DeleteSkillsOptions,
  BulkDeleteResult,
  ClearOrphanSymlinksOptions,
  ClearOrphanSymlinksResult,
  ClearBrokenSymlinkSlotsOptions,
  ClearBrokenSymlinkSlotsResult,
  UnlinkManyFromAgentOptions,
  BulkUnlinkResult,
  RestoreDeletedSkillOptions,
  RestoreDeletedSkillResult,
  CopyToAgentsOptions,
  CopyToAgentsResult,
  CreateSymlinksOptions,
  CreateSymlinksResult,
  SyncPreviewOptions,
  SyncPreviewResult,
  SyncExecuteOptions,
  SyncExecuteResult,
} from '../../../shared/types'

declare global {
  interface Window {
    electron: {
      backgrounds: BackgroundsApi
      shell: {
        openExternal: (url: string) => Promise<void>
      }
      cliCommand: {
        getStatus: () => Promise<CliCommandStatus>
        install: () => Promise<CliCommandOperationResult>
        remove: () => Promise<CliCommandOperationResult>
      }
      skills: {
        getAll: () => Promise<Skill[]>
        unlinkFromAgent: (
          options: UnlinkFromAgentOptions,
        ) => Promise<UnlinkResult>
        removeAllFromAgent: (
          options: RemoveAllFromAgentOptions,
        ) => Promise<RemoveAllFromAgentResult>
        deleteSkill: (options: DeleteSkillOptions) => Promise<DeleteSkillResult>
        createSymlinks: (
          options: CreateSymlinksOptions,
        ) => Promise<CreateSymlinksResult>
        copyToAgents: (
          options: CopyToAgentsOptions,
        ) => Promise<CopyToAgentsResult>
        // Bulk delete + undo.
        deleteSkills: (
          options: DeleteSkillsOptions,
        ) => Promise<BulkDeleteResult>
        clearOrphanSymlinks: (
          options: ClearOrphanSymlinksOptions,
        ) => Promise<ClearOrphanSymlinksResult>
        clearBrokenSymlinkSlots: (
          options: ClearBrokenSymlinkSlotsOptions,
        ) => Promise<ClearBrokenSymlinkSlotsResult>
        unlinkManyFromAgent: (
          options: UnlinkManyFromAgentOptions,
        ) => Promise<BulkUnlinkResult>
        restoreDeletedSkill: (
          options: RestoreDeletedSkillOptions,
        ) => Promise<RestoreDeletedSkillResult>
        // One-way push — fires after each item of a batch delete with at
        // least {@link BULK_PROGRESS_THRESHOLD} items, so the list header can
        // render a live counter.
        onDeleteProgress: (
          callback: (payload: DeleteProgressPayload) => void,
        ) => () => void
        // Skills CLI lock: records whose skill is gone, and their removal.
        scanStaleLockEntries: () => Promise<StaleLockScanResult>
        pruneLockEntries: (
          options: PruneLockEntriesOptions,
        ) => Promise<PruneLockEntriesResult>
      }
      agents: {
        getAll: () => Promise<Agent[]>
        removeEmptyFolder: (
          options: RemoveEmptyAgentFolderOptions,
        ) => Promise<RemoveEmptyAgentFolderResult>
      }
      source: {
        getStats: () => Promise<SourceStats>
      }
      files: {
        listDetailed: (request: SkillFilesRequest) => Promise<SkillFilesListing>
        cancelList: (request: SkillFilesRequest) => Promise<void>
        readDetailed: (
          root: AbsolutePath,
          path: AbsolutePath,
        ) => Promise<SkillFileRead>
        list: (skillPath: string) => Promise<SkillFile[]>
        read: (filePath: string) => Promise<SkillFileContent | null>
        readBinary: (filePath: string) => Promise<SkillBinaryContent | null>
      }
      update: {
        // Event listeners - return cleanup function
        onChecking: (callback: () => void) => () => void
        onAvailable: (callback: (info: UpdateInfo) => void) => () => void
        onNotAvailable: (callback: () => void) => () => void
        onProgress: (
          callback: (progress: DownloadProgress) => void,
        ) => () => void
        onDownloaded: (callback: (info: UpdateInfo) => void) => () => void
        onError: (callback: (error: UpdateErrorPayload) => void) => () => void
        // Actions
        download: () => Promise<void>
        install: () => Promise<void>
        check: () => Promise<void>
      }
      skillsCli: {
        search: (query: string) => Promise<SkillSearchResult[]>
        install: (options: InstallOptions) => Promise<SkillInstallOutcome>
        update: (options?: UpdateSkillsOptions) => Promise<SkillUpdateOutcome>
        checkUpdates: (
          options: CheckSkillUpdatesOptions,
        ) => Promise<SkillUpdateOutcome>
        applyUpdates: (
          options: ApplySkillUpdatesOptions,
        ) => Promise<SkillUpdateOutcome>
        cancel: () => Promise<void>
        cancelUpdate: (operationId: string) => Promise<void>
        onProgress: (
          callback: (progress: InstallProgress) => void,
        ) => () => void
        onUpdateProgress: (
          callback: (progress: SkillUpdateProgress) => void,
        ) => () => void
      }
      marketplace: {
        leaderboard: (options: {
          filter: RankingFilter
        }) => Promise<SkillSearchResult[]>
      }
      sync: {
        preview: (options: SyncPreviewOptions) => Promise<SyncPreviewResult>
        execute: (options: SyncExecuteOptions) => Promise<SyncExecuteResult>
      }
      settings: {
        open: () => Promise<void>
        get: () => Promise<Settings>
        set: (partial: SettingsPatch) => Promise<Settings>
        onChanged: (callback: (settings: Settings) => void) => () => void
      }
      theme: {
        broadcast: (state: ThemeState) => Promise<void>
        onChanged: (callback: (state: ThemeState) => void) => () => void
      }
      activity: {
        list: (options?: ActivityListOptions) => Promise<ActivityEvent[]>
        onChanged: (callback: (events: ActivityEvent[]) => void) => () => void
      }
      folder: {
        revealInFinder: (
          folderPath: AbsolutePath,
        ) => Promise<FolderActionResult>
        openInTerminal: (
          folderPath: AbsolutePath,
        ) => Promise<FolderActionResult>
      }
      window: {
        getMainBounds: () => Promise<{
          width: PixelWidth
          height: PixelHeight
        } | null>
      }
    }
  }
}

export {}

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      webview: React.DetailedHTMLProps<
        React.HTMLAttributes<HTMLElement> & {
          src?: string
          partition?: string
          preload?: string
          allowpopups?: boolean
          httpreferrer?: string
          useragent?: string
        },
        HTMLElement
      >
    }
  }
}
