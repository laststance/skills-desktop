import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { z } from 'zod'

import { errorCode, isMissingPathError } from '@/main/utils/errorCode'
import { fsyncPathOrThrow } from '@/main/utils/fsyncPath'
import {
  PROTECT_COPY_ATTEMPTS,
  PROTECT_NEWER_VERSION_LIMIT,
} from '@/shared/constants'
import {
  toBackupVersionId,
  type BackupVersion,
  type BackupVersionId,
} from '@/shared/protection'
import { toIsoTimestamp } from '@/shared/types'

import { copyTree, fingerprintTree, flushTree } from './folderTree'

/**
 * The saved copies of one protected folder:
 * `<record>/versions/<version id>/{files/, version.json}`. `version.json` is
 * written last and removed first, so a version folder without it is unfinished
 * and never offered. Only `protectionService` calls this module.
 */

const VERSIONS_FOLDER = 'versions'
const FILES_FOLDER = 'files'
const VERSION_FILE = 'version.json'
/** Backups are the user's own files, so no other account may read them. */
export const PRIVATE_FOLDER_MODE = 0o700

const versionFileSchema = z.object({
  savedAt: z.iso.datetime(),
  fingerprint: z.string().min(1),
  isFirst: z.boolean(),
})
type VersionFile = z.infer<typeof versionFileSchema>

/** A complete version with the fingerprint of its files. */
interface SavedVersion extends BackupVersion {
  fingerprint: string
}

/**
 * Write a small JSON file so that a crash or power cut leaves the old one or the
 * new one, never half of one. Records and versions both use it.
 * @param path - File to create or replace.
 * @param value - Content to serialize.
 * @returns Promise that resolves once the file is on the disk.
 * @example await writeJsonFile(join(recordFolder, 'record.json'), record)
 */
export async function writeJsonFile(
  path: string,
  value: unknown,
): Promise<void> {
  const temporaryPath = `${path}.${randomUUID()}.tmp`
  await fs.writeFile(temporaryPath, JSON.stringify(value, null, 2), {
    mode: 0o600,
  })
  await fsyncPathOrThrow(temporaryPath)
  await fs.rename(temporaryPath, path)
  await fsyncPathOrThrow(dirname(path))
}

/**
 * Folder that holds the files of one version. Restore copies from it.
 * @example getVersionFilesPath(recordFolder, version.id)
 */
export function getVersionFilesPath(
  recordFolder: string,
  id: BackupVersionId,
): string {
  return join(recordFolder, VERSIONS_FOLDER, id, FILES_FOLDER)
}

/**
 * List the names in the versions folder.
 * @returns No names when Protect has not saved anything yet.
 */
async function listVersionFolders(recordFolder: string): Promise<string[]> {
  try {
    return await fs.readdir(join(recordFolder, VERSIONS_FOLDER))
  } catch (error) {
    if (isMissingPathError(error)) return []
    throw error
  }
}

/**
 * Read one `version.json`.
 * @returns null when the version is unfinished or its file is damaged.
 */
async function readVersion(
  recordFolder: string,
  folderName: string,
): Promise<SavedVersion | null> {
  let text: string
  try {
    text = await fs.readFile(
      join(recordFolder, VERSIONS_FOLDER, folderName, VERSION_FILE),
      'utf8',
    )
  } catch (error) {
    if (isMissingPathError(error)) return null
    throw error
  }
  try {
    const { savedAt, ...version } = versionFileSchema.parse(JSON.parse(text))
    return {
      id: toBackupVersionId(folderName),
      savedAt: toIsoTimestamp(savedAt),
      ...version,
    }
  } catch {
    // A damaged version cannot be trusted, and its files stay on the disk.
    return null
  }
}

/**
 * List the complete versions of a record, newest first. The check shows them,
 * and `Protected` needs at least one.
 * @param recordFolder - Folder of one protected folder's record.
 * @returns Versions with the fingerprint of their files.
 * @example await listVersions(recordFolder) // => [{ id, savedAt, isFirst: true, fingerprint }]
 */
export async function listVersions(
  recordFolder: string,
): Promise<SavedVersion[]> {
  const versions: SavedVersion[] = []
  for (const folderName of await listVersionFolders(recordFolder)) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- a record holds six versions or a few more.
    const version = await readVersion(recordFolder, folderName)
    if (version) versions.push(version)
  }
  // The id starts with the time too, and settles two saves in the same millisecond.
  return versions.sort((a, b) =>
    a.savedAt === b.savedAt
      ? b.id.localeCompare(a.id)
      : b.savedAt.localeCompare(a.savedAt),
  )
}

/** How {@link saveVersion} works for each caller. */
interface SaveVersionOptions {
  /** Tries when the folder changes during the copy. */
  attempts?: number
  /**
   * Make this the first version, in place of the one before. Set when the user
   * protects a skill again: what is there now is what they want to keep.
   */
  isNewFirst?: boolean
}

/**
 * Save the current content of a protected folder. Content that equals an older
 * version moves that version to the top, so undoing an edit adds nothing.
 * Protect, Repair, Restore and the check call it.
 * @param recordFolder - Folder of the record.
 * @param skillFolder - Protected folder to copy.
 * @param options - Number of tries, and whether this becomes the first version.
 * @returns true when the content is saved, false when it kept changing.
 * @throws When the folder cannot be read or the copy cannot be written.
 * @example await saveVersion(recordFolder, '/Users/me/.agents/skills/rex')
 */
export async function saveVersion(
  recordFolder: string,
  skillFolder: string,
  {
    attempts = PROTECT_COPY_ATTEMPTS,
    isNewFirst = false,
  }: SaveVersionOptions = {},
): Promise<boolean> {
  const versions = await listVersions(recordFolder)
  const fingerprint = await fingerprintTree(skillFolder)
  let isFirst = isNewFirst || versions.length === 0

  const known = versions.find((version) => version.fingerprint === fingerprint)
  if (known) {
    // Damaged files must not stand for this content, or the next Restore of
    // another version would replace the only good copy.
    if ((await inspectVersion(recordFolder, known.id)) === 'ok') {
      if (known !== versions[0] || (isNewFirst && !known.isFirst)) {
        await writeVersionFile(recordFolder, known.id, {
          savedAt: getNextSaveTime(versions),
          fingerprint,
          isFirst: known.isFirst || isNewFirst,
        })
      }
      if (isNewFirst) await unpinOthers(recordFolder, known.id)
      return true
    }
    isFirst ||= known.isFirst
    await removeVersion(recordFolder, known.id)
  }

  for (let attempt = 0; attempt < attempts; attempt++) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each try starts only after the one before it failed.
    const id = await copyVersion(recordFolder, skillFolder, {
      savedAt: getNextSaveTime(versions),
      isFirst,
    })
    if (id === null) continue
    if (isNewFirst) await unpinOthers(recordFolder, id)
    return true
  }
  return false
}

/**
 * Time for the next save. Always later than the newest one, also when the clock
 * was set back, because this time decides which versions the limit drops.
 */
function getNextSaveTime(versions: readonly SavedVersion[]): string {
  const newest = versions[0] ? Date.parse(versions[0].savedAt) + 1 : 0
  return new Date(Math.max(Date.now(), newest)).toISOString()
}

/**
 * Copy the folder once into a new version.
 * @returns Id of the complete version, or null when the folder changed meanwhile.
 */
async function copyVersion(
  recordFolder: string,
  skillFolder: string,
  version: Pick<VersionFile, 'savedAt' | 'isFirst'>,
): Promise<BackupVersionId | null> {
  const id = toBackupVersionId(`${Date.now()}-${randomUUID().slice(0, 8)}`)
  const filesFolder = getVersionFilesPath(recordFolder, id)
  await fs.mkdir(dirname(filesFolder), {
    recursive: true,
    mode: PRIVATE_FOLDER_MODE,
  })
  try {
    // The copy of a protected folder must stay deletable for the app, so its
    // folders get private modes; the record keeps the real ones.
    await copyTree(skillFolder, filesFolder, () => PRIVATE_FOLDER_MODE)
    await flushTree(filesFolder)
    const fingerprint = await fingerprintTree(filesFolder)
    // The user can save a file while it is copied. Then the copy can hold
    // half of an edit, so only a copy that equals the folder counts.
    if (fingerprint === (await fingerprintTree(skillFolder))) {
      await writeVersionFile(recordFolder, id, { ...version, fingerprint })
      return id
    }
  } catch (error) {
    // The first error is the one to report, also when the cleanup fails.
    await removeVersion(recordFolder, id).catch(() => undefined)
    // A file that vanished during the copy is a change like any other.
    if (errorCode(error) !== 'ENOENT') throw error
    return null
  }
  await removeVersion(recordFolder, id)
  return null
}

/** Let the limit drop earlier first versions, once the new one is on the disk. */
async function unpinOthers(
  recordFolder: string,
  firstId: BackupVersionId,
): Promise<void> {
  for (const { id, ...version } of await listVersions(recordFolder)) {
    if (id === firstId || !version.isFirst) continue
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- normally one version.
    await writeVersionFile(recordFolder, id, { ...version, isFirst: false })
  }
}

/** Mark a version as complete. */
async function writeVersionFile(
  recordFolder: string,
  id: BackupVersionId,
  version: VersionFile,
): Promise<void> {
  await writeJsonFile(
    join(recordFolder, VERSIONS_FOLDER, id, VERSION_FILE),
    version,
  )
}

/**
 * Delete one version. `version.json` goes first, so a delete that was cut off
 * leaves an unfinished version and never a complete one with missing files.
 */
async function removeVersion(
  recordFolder: string,
  id: BackupVersionId,
): Promise<void> {
  const versionFolder = join(recordFolder, VERSIONS_FOLDER, id)
  await fs.rm(join(versionFolder, VERSION_FILE), { force: true })
  await fs.rm(versionFolder, { recursive: true, force: true })
}

/**
 * Keep the first version and the newest different ones, and delete the rest.
 * Only a check that finds the folder `Protected` calls it: during a Restore the
 * chosen version can be the oldest one, and it must still be there for a second try.
 * @param recordFolder - Folder of the record.
 * @returns Versions that are left, newest first.
 * @example await applyVersionLimit(recordFolder)
 */
export async function applyVersionLimit(
  recordFolder: string,
): Promise<SavedVersion[]> {
  const versions = await listVersions(recordFolder)
  const dropped = new Set(
    versions
      .filter(({ isFirst }) => !isFirst)
      .slice(PROTECT_NEWER_VERSION_LIMIT)
      .map(({ id }) => id),
  )
  for (const id of dropped) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- normally one version at a time.
    await removeVersion(recordFolder, id)
  }
  return versions.filter(({ id }) => !dropped.has(id))
}

/**
 * Prove that a version still holds the files that were saved, before Restore
 * replaces anything with it.
 * @param recordFolder - Folder of the record.
 * @param id - Version the user picked.
 * @returns `ok`, `missing` for an unknown id, or `damaged` when files differ.
 * @example await inspectVersion(recordFolder, id) // => 'ok'
 */
export async function inspectVersion(
  recordFolder: string,
  id: BackupVersionId,
): Promise<'ok' | 'missing' | 'damaged'> {
  const version = (await listVersions(recordFolder)).find(
    (candidate) => candidate.id === id,
  )
  if (!version) return 'missing'
  const fingerprint = await fingerprintTree(
    getVersionFilesPath(recordFolder, id),
  ).catch(() => null)
  return fingerprint === version.fingerprint ? 'ok' : 'damaged'
}

/**
 * Delete what a crash left behind: a copy that was never finished, or a version
 * whose delete was cut off. Launch calls it for every record.
 * @param recordFolder - Folder of the record.
 * @returns Promise that resolves once only complete or damaged versions are left.
 * @example await removeUnfinishedVersions(recordFolder)
 */
export async function removeUnfinishedVersions(
  recordFolder: string,
): Promise<void> {
  for (const folderName of await listVersionFolders(recordFolder)) {
    const versionFolder = join(recordFolder, VERSIONS_FOLDER, folderName)
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- a handful of folders at launch.
      await fs.lstat(join(versionFolder, VERSION_FILE))
    } catch (error) {
      // Only a file that is surely absent proves an unfinished version.
      if (!isMissingPathError(error)) continue
      await fs.rm(versionFolder, { recursive: true, force: true })
    }
  }
}
