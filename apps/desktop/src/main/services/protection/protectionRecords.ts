import { randomUUID } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import { match, P } from 'ts-pattern'
import { z } from 'zod'

import { toRawSymlinkTarget } from '@/main/services/rawSymlinkTarget'
import { sanitizeName } from '@/main/services/skillManager'
import {
  toSkillFolderName,
  type SkillFolderName,
} from '@/main/services/skillManager/skillLayout'
import { isMissingPathError } from '@/main/utils/errorCode'
import {
  toProtectionRecordId,
  type ProtectionRecordId,
} from '@/shared/protection'
import type { AbsolutePath } from '@/shared/types'
import { toIsoTimestamp, toSkillName, toAbsolutePath } from '@/shared/types'

import { PRIVATE_FOLDER_MODE, writeJsonFile } from './backupVersions'
import { folderModesSchema } from './folderTree'

/**
 * One directory per protected folder: `<store>/<skill name>-<short id>/`. The
 * record says which folder it is and how to put it back; the state itself is
 * always read from the disk by `protectionService`.
 */

const RECORD_FILE = 'record.json'
const DELETED_PREFIX = '.deleted-'
/** Keeps the readable part of a record name far below the 255 byte limit. */
const RECORD_NAME_MAX_LENGTH = 60
/** Random hex digits at the end of a record id. */
const RECORD_SUFFIX_LENGTH = 8

/** A link in an agent folder that leads to a protected folder. */
const agentLinkSchema = z.object({
  /** Link path with its folder resolved. */
  linkPath: z.string().min(1).transform(toAbsolutePath),
  /** Text of the link, exactly as `readlink` returns it. */
  target: z.string().min(1).transform(toRawSymlinkTarget),
})
export type AgentLink = z.infer<typeof agentLinkSchema>

const recordSchema = z.object({
  schemaVersion: z.literal(1),
  skillName: z.string().min(1).transform(toSkillName),
  /** Skills folder with every link in its path resolved. */
  realParent: z.string().min(1).transform(toAbsolutePath),
  /** The same skills folder as the scan names it. */
  scannedParent: z.string().min(1).transform(toAbsolutePath),
  folderName: z.string().min(1).transform(toSkillFolderName),
  /** Decimal text, because inode numbers and nanoseconds can pass 2^53. */
  inode: z.string().regex(/^\d+$/),
  birthTimeNs: z.string().regex(/^\d+$/),
  folderModes: folderModesSchema,
  agentLinks: z.array(agentLinkSchema),
  /** Result of the last check that could read the folder. */
  lastState: z.enum(['protected', 'needs-repair']),
  checkedAt: z.iso.datetime().transform(toIsoTimestamp),
  /**
   * Version that Restore is putting back right now. After a stop it says that the
   * folder can hold half of the files, and Repair goes on from there.
   */
  unfinishedRestore: z.string().min(1).nullable(),
  /** Set by Unprotect; the backups are deleted some days later. */
  unprotectedAt: z.iso.datetime().transform(toIsoTimestamp).nullable(),
})
export type RecordFile = z.infer<typeof recordSchema>

/** A readable record and the directory it lives in. */
export interface ProtectionRecord extends RecordFile {
  id: ProtectionRecordId
  /** Directory with `record.json` and the versions. */
  recordFolder: AbsolutePath
}

/** Everything in the store: usable records, and folders whose record is damaged. */
export interface StoredRecords {
  records: ProtectionRecord[]
  unreadable: Array<{ id: ProtectionRecordId; path: AbsolutePath }>
}

/** What tells one folder from another, also after a rename or a reboot. */
export type FolderIdentity = Pick<
  RecordFile,
  'realParent' | 'inode' | 'birthTimeNs'
>

/**
 * `<userData>/protected-skills`, set once at launch by {@link openRecordStore}.
 * Without a store nothing is protected, which is what tests of other services need.
 */
let storeFolder: AbsolutePath | null = null

/**
 * Tell the protection service where its records are. App launch calls it before
 * any IPC handler can run, because `userData` is only known by then.
 * @param userDataFolder - `app.getPath('userData')`, or null to close the store in tests.
 * @example openRecordStore(toAbsolutePath(app.getPath('userData')))
 */
export function openRecordStore(userDataFolder: AbsolutePath | null): void {
  storeFolder =
    userDataFolder && toAbsolutePath(join(userDataFolder, 'protected-skills'))
}

/**
 * Folder with all backups, for `Show in Finder` on a damaged record.
 * @returns null before the store is open.
 * @example getRecordStoreFolder() // => '/Users/me/Library/Application Support/skills-desktop/protected-skills'
 */
export function getRecordStoreFolder(): AbsolutePath | null {
  return storeFolder
}

/**
 * Read the identity of a folder. `dev` is left out: macOS can give a volume
 * another number after a reboot.
 * @param path - Folder to read. Links in the path before it are resolved.
 * @returns Identity, and the stats it came from.
 * @throws When the path does not exist or cannot be read.
 * @example await readFolderIdentity('/Users/me/.agents/skills/rex')
 */
export async function readFolderIdentity(
  path: AbsolutePath,
): Promise<FolderIdentity & { stats: BigIntStats }> {
  const [realParent, stats] = await Promise.all([
    fs.realpath(dirname(path)).then(toAbsolutePath),
    fs.lstat(path, { bigint: true }),
  ])
  return {
    realParent,
    inode: stats.ino.toString(),
    birthTimeNs: stats.birthtimeNs.toString(),
    stats,
  }
}

/**
 * Tell whether a folder on the disk is the recorded one.
 * macOS moves the birth time back when a tool such as `rsync -t` sets an older
 * modification time, so an earlier birth time still counts. A new folder that got
 * the same inode is always younger.
 * @param record - Recorded identity.
 * @param current - Identity read just now.
 * @returns true for the same folder, under any name.
 * @example isRecordedFolder(record, await readFolderIdentity(path))
 */
export function isRecordedFolder(
  record: FolderIdentity,
  current: FolderIdentity,
): boolean {
  return (
    record.realParent === current.realParent &&
    record.inode === current.inode &&
    BigInt(current.birthTimeNs) <= BigInt(record.birthTimeNs)
  )
}

/**
 * Read every record. Guards, checks and actions each read the disk again, so the
 * app never acts on a list it remembers.
 * @returns Readable records, and the folders whose `record.json` is damaged or gone.
 * @throws When the store or a record exists but cannot be read right now.
 * @example const { records } = await readRecords()
 */
export async function readRecords(): Promise<StoredRecords> {
  const stored: StoredRecords = { records: [], unreadable: [] }
  if (!storeFolder) return stored
  for (const name of await listStoreFolders(storeFolder)) {
    if (name.startsWith('.')) continue
    const id = toProtectionRecordId(name)
    const recordFolder = toAbsolutePath(join(storeFolder, name))
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- a few small files; in order, so the list is stable.
    const file = await readRecordFile(recordFolder)
    // file can be null.
    match(file)
      .with(P.nonNullable, (file) => {
        stored.records.push({ ...file, id, recordFolder })
      })
      .with(null, () => {
        stored.unreadable.push({ id, path: recordFolder })
      })
      .exhaustive()
  }
  return stored
}

/**
 * Read one `record.json`.
 * @returns null when it is gone or damaged. Any other failure can pass, so it is thrown.
 */
async function readRecordFile(
  recordFolder: AbsolutePath,
): Promise<RecordFile | null> {
  let text: string
  try {
    text = await fs.readFile(join(recordFolder, RECORD_FILE), 'utf8')
  } catch (error) {
    if (isMissingPathError(error)) return null
    throw error
  }
  try {
    return recordSchema.parse(JSON.parse(text))
  } catch {
    return null
  }
}

/** Names in the store; empty before the first Protect. */
async function listStoreFolders(folder: AbsolutePath): Promise<string[]> {
  try {
    const entries = await fs.readdir(folder, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory())
      .map(({ name }) => name)
      .sort()
  } catch (error) {
    // isMissingPathError(error) is boolean.
    return match(isMissingPathError(error))
      .with(true, () => [])
      .with(false, () => {
        throw error
      })
      .exhaustive()
  }
}

/** First part of a record id: the name of the folder, made safe for a path. */
function toReadableName(folderName: SkillFolderName): string {
  return sanitizeName(folderName).slice(0, RECORD_NAME_MAX_LENGTH)
}

/**
 * Tell whether a record can be about a folder with this name. The id is all that is
 * left of a damaged record.
 * @param id - Id of the record.
 * @param folderName - Name of the skill folder.
 * @returns true when the record was made for a folder with this name.
 * @example isRecordNameOf(toProtectionRecordId('rex-1f2e3d4c'), 'rex') // => true
 */
export function isRecordNameOf(
  id: ProtectionRecordId,
  folderName: SkillFolderName,
): boolean {
  // Without the hyphen and the random digits at its end.
  return id.slice(0, -(RECORD_SUFFIX_LENGTH + 1)) === toReadableName(folderName)
}

/**
 * Create the directory of a new record and write its first `record.json`.
 * @param file - Content of the record.
 * @returns The stored record.
 * @throws When no store is open or the disk refuses the write.
 * @example await createRecord({ schemaVersion: 1, skillName: 'rex', … })
 */
export async function createRecord(
  file: RecordFile,
): Promise<ProtectionRecord> {
  if (!storeFolder) throw new Error('The backup folder is not open yet.')
  const id = toProtectionRecordId(
    `${toReadableName(file.folderName)}-${randomUUID().slice(0, RECORD_SUFFIX_LENGTH)}`,
  )
  const recordFolder = toAbsolutePath(join(storeFolder, id))
  await fs.mkdir(recordFolder, { recursive: true, mode: PRIVATE_FOLDER_MODE })
  const record = { ...file, id, recordFolder }
  await writeRecord(record)
  return record
}

/**
 * Replace the `record.json` of a record.
 * @param record - Record with its new content.
 * @returns Promise that resolves once the file is on the disk.
 * @example await writeRecord({ ...record, unprotectedAt: null })
 */
export async function writeRecord(record: ProtectionRecord): Promise<void> {
  // `parse` drops the two fields that only exist in memory.
  await writeJsonFile(
    toAbsolutePath(join(record.recordFolder, RECORD_FILE)),
    recordSchema.parse(record),
  )
}

/**
 * Delete a record and all its backups. The directory gets a hidden name first,
 * so a delete that is cut off never leaves a record with half of its versions.
 * @param recordFolder - Directory of the record.
 * @returns Promise that resolves once the directory is gone.
 * @example await deleteRecord(record.recordFolder)
 */
export async function deleteRecord(recordFolder: AbsolutePath): Promise<void> {
  const deletedFolder = join(
    dirname(recordFolder),
    `${DELETED_PREFIX}${basename(recordFolder)}`,
  )
  await fs.rename(recordFolder, deletedFolder)
  await fs.rm(deletedFolder, { recursive: true, force: true })
}

/**
 * Finish what a crash cut off: deletes of whole records, and new records that
 * never got their `record.json`. Launch calls it once.
 * @returns Promise that resolves once only real records are left.
 * @example await removeUnfinishedRecords()
 */
export async function removeUnfinishedRecords(): Promise<void> {
  if (!storeFolder) return
  for (const name of await listStoreFolders(storeFolder)) {
    const folder = join(storeFolder, name)
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- launch-only sweep over a few folders.
    const names = name.startsWith(DELETED_PREFIX)
      ? []
      : await fs.readdir(folder)
    // Backups without a record are the user's only copy, so they stay and the
    // app shows them as unreadable.
    const holdsNothing = names.every((entry) => entry.endsWith('.tmp'))
    // holdsNothing is boolean.
    await match(holdsNothing)
      .with(true, async () => {
        await fs.rm(folder, { recursive: true, force: true })
      })
      .with(false, async () => undefined)
      .exhaustive()
  }
}
