import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { match, P } from 'ts-pattern'
import { z } from 'zod'

import type { FileDigest } from '@/main/services/protection/digests'
import { toFolderFingerprint } from '@/main/services/protection/digests'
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
import type { AbsolutePath } from '@/shared/types'
import { toAbsolutePath, toIsoTimestamp } from '@/shared/types'

import {
  copyTree,
  fingerprintTree,
  flushTree,
  folderModesSchema,
  listFileDigests,
  narrowFolderModes,
  type FolderModes,
} from './folderTree'

/**
 * The saved copies of one protected folder:
 * `<record>/versions/<version id>/{files/, version.json}`. A version is built and
 * deleted under a name that starts with {@link UNFINISHED_PREFIX}, so only complete
 * ones have a plain name. Only `protectionService` calls this module.
 */

const VERSIONS_FOLDER = 'versions'
const FILES_FOLDER = 'files'
const VERSION_FILE = 'version.json'
const UNFINISHED_PREFIX = '.unfinished-'
/**
 * Versions a stopped Restore can have mixed: the content before it, the picked one,
 * and the one picked for the next try. They are always the newest.
 */
const RESTORE_VERSION_COUNT = 3
/** Backups are the user's own files, so no other account may read them. */
export const PRIVATE_FOLDER_MODE = 0o700

const versionFileSchema = z.object({
  savedAt: z.iso.datetime(),
  fingerprint: z.string().min(1).transform(toFolderFingerprint),
  isFirst: z.boolean(),
  /** Folder modes when this content was last saved, by path inside the skill. */
  folderModes: folderModesSchema,
})
type VersionFile = z.infer<typeof versionFileSchema>

/** A complete version with what is needed to compare and restore it. */
interface SavedVersion
  extends BackupVersion, Pick<VersionFile, 'fingerprint' | 'folderModes'> {}

/**
 * Write a small JSON file so that a crash or power cut leaves the old one or the
 * new one, never half of one. Records and versions both use it.
 * @param path - File to create or replace.
 * @param value - Content to serialize.
 * @returns Promise that resolves once the file is on the disk.
 * @example await writeJsonFile(join(recordFolder, 'record.json'), record)
 */
export async function writeJsonFile(
  path: AbsolutePath,
  value: unknown,
): Promise<void> {
  const temporaryPath = toAbsolutePath(`${path}.${randomUUID()}.tmp`)
  await fs.writeFile(temporaryPath, JSON.stringify(value, null, 2), {
    mode: 0o600,
  })
  await fsyncPathOrThrow(temporaryPath)
  await fs.rename(temporaryPath, path)
  await fsyncPathOrThrow(toAbsolutePath(dirname(path)))
}

/**
 * Folder that holds the files of one version. Restore copies from it.
 * @example getVersionFilesPath(recordFolder, version.id)
 */
export function getVersionFilesPath(
  recordFolder: AbsolutePath,
  id: BackupVersionId,
): AbsolutePath {
  return toAbsolutePath(join(recordFolder, VERSIONS_FOLDER, id, FILES_FOLDER))
}

/**
 * List the names in the versions folder.
 * @returns No names when Protect has not saved anything yet.
 */
async function listVersionFolders(
  recordFolder: AbsolutePath,
): Promise<string[]> {
  const versionsFolder = join(recordFolder, VERSIONS_FOLDER)
  try {
    // Unfinished versions get deleted, and never through a link to somewhere else.
    if (!(await fs.lstat(versionsFolder)).isDirectory()) {
      throw new Error(`${versionsFolder} is not a real folder.`)
    }
    return await fs.readdir(versionsFolder)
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

/**
 * Read one `version.json`.
 * @returns null when the file is gone or damaged.
 */
async function readVersion(
  recordFolder: AbsolutePath,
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
  recordFolder: AbsolutePath,
): Promise<SavedVersion[]> {
  const versions: SavedVersion[] = []
  for (const folderName of await listVersionFolders(recordFolder)) {
    if (folderName.startsWith(UNFINISHED_PREFIX)) continue
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- a record holds six versions or a few more.
    const version = await readVersion(recordFolder, folderName)
    // version is SavedVersion | null.
    match(version)
      .with(P.nonNullable, (version) => {
        versions.push(version)
      })
      .with(null, () => undefined)
      .exhaustive()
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
  /** Recorded folder modes, because a protected folder shows them without write bits. */
  folderModes: FolderModes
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
 * @example await saveVersion(recordFolder, '/Users/me/.agents/skills/rex', { folderModes: record.folderModes })
 */
export async function saveVersion(
  recordFolder: AbsolutePath,
  skillFolder: AbsolutePath,
  {
    folderModes,
    attempts = PROTECT_COPY_ATTEMPTS,
    isNewFirst = false,
  }: SaveVersionOptions,
): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each try starts only after the one before it failed, and looks at the folder again.
    const versions = await listVersions(recordFolder)
    const fingerprint = await fingerprintTree(skillFolder)
    const known = versions.find(
      (version) => version.fingerprint === fingerprint,
    )
    // Rights that the user took from other accounts stay taken for this content.
    const modes = narrowFolderModes(folderModes, known?.folderModes ?? {})
    // Damaged files must not stand for this content, or the next Restore of
    // another version would replace the only good copy.
    if (known && (await inspectVersion(recordFolder, known.id)) === 'ok') {
      if (
        known !== versions[0] ||
        (isNewFirst && !known.isFirst) ||
        !isDeepStrictEqual(known.folderModes, modes)
      ) {
        await writeVersionFile(recordFolder, known.id, {
          savedAt: getNextSaveTime(versions),
          fingerprint,
          isFirst: known.isFirst || isNewFirst,
          folderModes: modes,
        })
      }
      // isNewFirst is boolean.
      await match(isNewFirst)
        .with(true, async () => {
          await unpinOthers(recordFolder, known.id)
        })
        .with(false, async () => undefined)
        .exhaustive()
      return true
    }

    const id = await copyVersion(recordFolder, skillFolder, {
      savedAt: getNextSaveTime(versions),
      fingerprint,
      isFirst: isNewFirst || versions.length === 0 || known?.isFirst === true,
      folderModes: modes,
    })
    if (id === null) continue
    // The damaged version goes only now that a good one holds the same content.
    // known is SavedVersion | undefined.
    await match(known)
      .with(P.nonNullable, async (known) => {
        await removeVersion(recordFolder, known.id)
      })
      .with(undefined, async () => undefined)
      .exhaustive()
    // isNewFirst is boolean.
    await match(isNewFirst)
      .with(true, async () => {
        await unpinOthers(recordFolder, id)
      })
      .with(false, async () => undefined)
      .exhaustive()
    return true
  }
  return false
}

/**
 * Move a version to the top of the list. Restore calls it for the version the user
 * picked, before anything else: the pick can be the next one the limit drops, and
 * after a stop the next check would drop it before its files reached the skill.
 * @param recordFolder - Folder of the record.
 * @param id - Version to keep.
 * @returns Promise that resolves once the new time is on the disk.
 * @example await keepVersion(recordFolder, versionId)
 */
export async function keepVersion(
  recordFolder: AbsolutePath,
  id: BackupVersionId,
): Promise<void> {
  const versions = await listVersions(recordFolder)
  const version = versions.find((candidate) => candidate.id === id)
  if (!version || version === versions[0]) return
  const { fingerprint, isFirst, folderModes } = version
  await writeVersionFile(recordFolder, id, {
    savedAt: getNextSaveTime(versions),
    fingerprint,
    isFirst,
    folderModes,
  })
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
  recordFolder: AbsolutePath,
  skillFolder: AbsolutePath,
  version: VersionFile,
): Promise<BackupVersionId | null> {
  const id = toBackupVersionId(`${Date.now()}-${randomUUID().slice(0, 8)}`)
  const versionsFolder = toAbsolutePath(join(recordFolder, VERSIONS_FOLDER))
  const unfinished = join(versionsFolder, UNFINISHED_PREFIX + id)
  const filesFolder = toAbsolutePath(join(unfinished, FILES_FOLDER))
  await fs.mkdir(unfinished, { recursive: true, mode: PRIVATE_FOLDER_MODE })
  try {
    // The copy of a protected folder must stay deletable for the app, so its
    // folders get private modes; the record keeps the real ones.
    await copyTree(skillFolder, filesFolder, () => PRIVATE_FOLDER_MODE)
    await flushTree(filesFolder)
    // The user can save a file while it is copied. Then the copy can hold half
    // of an edit, or content that another version has. So the copy and the
    // folder must both still be what the fingerprint was taken from.
    if (
      (await fingerprintTree(filesFolder)) === version.fingerprint &&
      (await fingerprintTree(skillFolder)) === version.fingerprint
    ) {
      await writeJsonFile(
        toAbsolutePath(join(unfinished, VERSION_FILE)),
        version,
      )
      await fs.rename(unfinished, join(versionsFolder, id))
      await fsyncPathOrThrow(versionsFolder)
      return id
    }
  } catch (error) {
    // The first error is the one to report, also when the cleanup fails.
    await fs
      .rm(unfinished, { recursive: true, force: true })
      .catch(() => undefined)
    // A file that vanished during the copy is a change like any other.
    if (errorCode(error) !== 'ENOENT') throw error
    return null
  }
  await fs.rm(unfinished, { recursive: true, force: true })
  return null
}

/** Let the limit drop earlier first versions, once the new one is on the disk. */
async function unpinOthers(
  recordFolder: AbsolutePath,
  firstId: BackupVersionId,
): Promise<void> {
  for (const { id, ...version } of await listVersions(recordFolder)) {
    if (id === firstId || !version.isFirst) continue
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- normally one version.
    await writeVersionFile(recordFolder, id, { ...version, isFirst: false })
  }
}

/** Replace the `version.json` of a complete version. */
async function writeVersionFile(
  recordFolder: AbsolutePath,
  id: BackupVersionId,
  version: VersionFile,
): Promise<void> {
  await writeJsonFile(
    toAbsolutePath(join(recordFolder, VERSIONS_FOLDER, id, VERSION_FILE)),
    version,
  )
}

/**
 * Delete one version. It gets the name of an unfinished one first, so a delete that
 * was cut off never leaves a version with missing files in the list.
 */
async function removeVersion(
  recordFolder: AbsolutePath,
  id: BackupVersionId,
): Promise<void> {
  const versionsFolder = join(recordFolder, VERSIONS_FOLDER)
  const unfinished = join(versionsFolder, UNFINISHED_PREFIX + id)
  await fs.rename(join(versionsFolder, id), unfinished)
  await fs.rm(unfinished, { recursive: true, force: true })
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
  recordFolder: AbsolutePath,
): Promise<SavedVersion[]> {
  const versions = await listVersions(recordFolder)
  const newer = versions.filter(({ isFirst }) => !isFirst)
  if (newer.length <= PROTECT_NEWER_VERSION_LIMIT) return versions
  // A version that is damaged or cannot be read must not push out one that works. It
  // stays too, because the user can still take single files from it.
  const usable: BackupVersionId[] = []
  for (const { id } of newer) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one small version at a time, and only while there are too many.
    const inspection = await inspectVersion(recordFolder, id).catch(() => null)
    // inspection is 'ok' | 'missing' | 'damaged' | null.
    match(inspection)
      .with('ok', () => {
        usable.push(id)
      })
      .with(null, 'missing', 'damaged', () => undefined)
      .exhaustive()
  }
  const dropped = new Set(usable.slice(PROTECT_NEWER_VERSION_LIMIT))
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
 * @returns `ok`, `missing` for an unknown id, or `damaged` when files differ or are gone.
 * @throws When the files cannot be read right now.
 * @example await inspectVersion(recordFolder, id) // => 'ok'
 */
export async function inspectVersion(
  recordFolder: AbsolutePath,
  id: BackupVersionId,
): Promise<'ok' | 'missing' | 'damaged'> {
  const version = (await listVersions(recordFolder)).find(
    (candidate) => candidate.id === id,
  )
  // version is SavedVersion | undefined.
  return match(version)
    .with(undefined, async () => 'missing' as const)
    .with(P.nonNullable, async (version) => {
      try {
        const fingerprint = await fingerprintTree(
          getVersionFilesPath(recordFolder, id),
        )
        return fingerprint === version.fingerprint ? 'ok' : 'damaged'
      } catch (error) {
        // Any other error can pass, and damaged versions get deleted.
        // isMissingPathError(error) is boolean.
        return match(isMissingPathError(error))
          .returnType<'ok' | 'missing' | 'damaged'>()
          .with(true, () => 'damaged')
          .with(false, () => {
            throw error
          })
          .exhaustive()
      }
    })
    .exhaustive()
}

/**
 * Tell whether at least one version can be restored. The check asks it after a save
 * failed, because `Protected` promises a backup and not only its `version.json`.
 * @param recordFolder - Folder of the record.
 * @returns false when every version is damaged or cannot be read.
 * @example await hasUsableVersion(recordFolder)
 */
export async function hasUsableVersion(
  recordFolder: AbsolutePath,
): Promise<boolean> {
  for (const { id } of await listVersions(recordFolder)) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- normally the first one answers it.
    const inspection = await inspectVersion(recordFolder, id).catch(() => null)
    if (inspection === 'ok') return true
  }
  return false
}

/**
 * Collect what the backups hold, so that Restore can tell which old files are kept.
 * Only the versions that Restore works with count, because the limit drops them last.
 * @param recordFolder - Folder of the record.
 * @param otherCopies - Further folders with copies that count, such as rescued files.
 * @returns Digests as {@link listFileDigests} gives them.
 * @example await collectKeptDigests(recordFolder, [])
 */
export async function collectKeptDigests(
  recordFolder: AbsolutePath,
  otherCopies: readonly AbsolutePath[],
): Promise<Set<FileDigest>> {
  const kept = new Set<FileDigest>()
  const versions = await listVersions(recordFolder)
  const copies = [
    ...versions
      .slice(0, RESTORE_VERSION_COUNT)
      .map(({ id }) => getVersionFilesPath(recordFolder, id)),
    ...otherCopies,
  ]
  for (const copy of copies) {
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- a few small versions, and only around a Restore.
      for (const digest of await listFileDigests(copy)) kept.add(digest)
    } catch {
      // A version that cannot be read proves nothing, and the others still can.
    }
  }
  return kept
}

/**
 * Delete what a crash left behind: a copy that was never finished, or a version
 * whose delete was cut off. Launch calls it for every record. A version that lost
 * its `version.json` in another way stays on the disk, with its files.
 * @param recordFolder - Folder of the record.
 * @returns Promise that resolves once no unfinished version is left.
 * @example await removeUnfinishedVersions(recordFolder)
 */
export async function removeUnfinishedVersions(
  recordFolder: AbsolutePath,
): Promise<void> {
  for (const folderName of await listVersionFolders(recordFolder)) {
    if (!folderName.startsWith(UNFINISHED_PREFIX)) continue
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- a handful of folders at launch.
    await fs.rm(join(recordFolder, VERSIONS_FOLDER, folderName), {
      recursive: true,
      force: true,
    })
  }
}
