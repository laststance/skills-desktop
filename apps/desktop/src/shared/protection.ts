import type {
  AbsolutePath,
  Brand,
  FilesystemEntryIdentity,
  IsoTimestamp,
  SkillName,
} from './types'

/**
 * Directory name of one protected folder's record inside
 * `<userData>/protected-skills/`.
 * @example "rex-1f2e3d4c"
 */
export type ProtectionRecordId = Brand<string, 'ProtectionRecordId'>

/**
 * Construct a {@link ProtectionRecordId} from a directory read or a checked IPC
 * payload.
 * @example toProtectionRecordId('rex-1f2e3d4c')
 */
export const toProtectionRecordId = (value: string): ProtectionRecordId =>
  value as ProtectionRecordId

/**
 * Directory name of one saved version inside a record.
 * @example "1798545898000-1f2e3d4c"
 */
export type BackupVersionId = Brand<string, 'BackupVersionId'>

/**
 * Construct a {@link BackupVersionId} from a directory read or a checked IPC
 * payload.
 * @example toBackupVersionId('1798545898000-1f2e3d4c')
 */
export const toBackupVersionId = (value: string): BackupVersionId =>
  value as BackupVersionId

/**
 * What the disk says about a protected folder.
 * - `protected`: no folder has write bits and a complete backup exists.
 * - `needs-repair`: the folder is there, but one of those two is not true.
 * - `missing`: the folder is gone from its skills folder.
 */
export type ProtectionState = 'protected' | 'needs-repair' | 'missing'

/** One saved copy of a protected folder. */
export interface BackupVersion {
  id: BackupVersionId
  /** When this content was last saved. */
  savedAt: IsoTimestamp
  /** The version saved when Protect was last pressed. The limit never drops it. */
  isFirst: boolean
}

/** One protected folder as the last check found it. */
export interface ProtectionStatus {
  id: ProtectionRecordId
  /** Name the skill had on its card when it was protected. */
  skillName: SkillName
  /** Folder path to show. @example "/Users/me/.agents/skills/rex" */
  path: AbsolutePath
  /**
   * Every path the scan can report for this folder. More than one when an agent
   * folder is a link to another skills folder.
   */
  scanPaths: AbsolutePath[]
  state: ProtectionState
  /** When the folder was last looked at. */
  checkedAt: IsoTimestamp
  /** Newest first. */
  versions: BackupVersion[]
  /**
   * Agent links that lead nowhere until Restore brings a missing folder back. They
   * have no row in the list, and deleting an agent folder leaves them behind.
   */
  waitingLinks: AbsolutePath[]
  /**
   * Folder with files that are in no backup, from a Restore that was cut off. It has one
   * folder for each time. They are only a part of the skill, so the app offers them in
   * Finder and not as a version.
   */
  rescuedPath?: AbsolutePath
  /** Why the last change could not be saved as a version; absent when all is saved. */
  saveError?: string
}

/** Answer of `protection:check`. */
export interface ProtectionCheckResult {
  records: ProtectionStatus[]
  /** Backup folders whose record cannot be read. The app deletes none of them by itself. */
  unreadableRecords: UnreadableProtectionRecord[]
}

/** A backup folder whose `record.json` is damaged. */
export interface UnreadableProtectionRecord {
  id: ProtectionRecordId
  /** Folder that still holds the backups. */
  path: AbsolutePath
}

/** Folders to protect, by the path the scan reported. */
export interface ProtectFoldersOptions {
  paths: AbsolutePath[]
}

/** Outcome per folder, in request order. */
export interface ProtectFoldersResult {
  items: Array<{
    path: AbsolutePath
    /** Reason to show next to the path; absent when the folder is protected. */
    error?: string
  }>
}

/** Names the record that Repair, Unprotect or Delete backups acts on. */
export interface ProtectionRecordOptions {
  id: ProtectionRecordId
}

/** Names the version that Restore brings back. */
export interface RestoreVersionOptions extends ProtectionRecordOptions {
  versionId: BackupVersionId
}

/** Outcome of an action on one record. */
export type ProtectionActionResult =
  { ok: true } | { ok: false; message: string }

/** A skill that an older app version kept as protected. */
export interface SavedProtectedSkill {
  name: SkillName
  /** Its folder. It finds a skill that was renamed since. */
  folder?: Pick<FilesystemEntryIdentity, 'dev' | 'ino'>
}

/** Skills that an older app version kept as protected. */
export interface AdoptSavedProtectionOptions {
  skills: SavedProtectedSkill[]
}

/**
 * What became of one saved name.
 * - `protected`: every folder it could protect is protected now.
 * - `downloaded`: it has a repository, so it can be downloaded again.
 * - `not-protectable`: it cannot be protected; `reason` says why.
 * - `not-found`: no skill has this name or this folder any more.
 * - `waiting`: a folder could not be read or copied, so ask again at the next launch.
 */
export type AdoptSavedProtectionItem = {
  /** The saved name. */
  name: SkillName
  /** Name on the card now, when the skill was renamed since. */
  currentName?: SkillName
} & (
  | { outcome: 'protected' | 'downloaded' | 'not-found' | 'waiting' }
  | { outcome: 'not-protectable'; reason: string }
)

/** One outcome per saved name, in request order. */
export interface AdoptSavedProtectionResult {
  items: AdoptSavedProtectionItem[]
}

/** Error code of a delete or unlink that Protect refused. */
export const PROTECTED_ERROR_CODE = 'EPROTECTED'
