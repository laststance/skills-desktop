import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import * as fs from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

import { match, P } from 'ts-pattern'

import type { FileDigest } from '@/main/services/protection/digests'
import { toRawSymlinkTarget } from '@/main/services/rawSymlinkTarget'
import { toSkillFolderName } from '@/main/services/skillManager/skillLayout'
import type { SkillFolderName } from '@/main/services/skillManager/skillLayout'
import { resolveRawSymlinkTarget } from '@/main/services/symlinkChecker'
import { errorCode, isMissingPathError } from '@/main/utils/errorCode'
import { extractErrorMessage } from '@/main/utils/errors'
import { fsyncPathOrThrow } from '@/main/utils/fsyncPath'
import {
  PROTECT_BACKUP_RETENTION_DAYS,
  PROTECT_MAX_FOLDER_BYTES,
  PROTECT_COPY_ATTEMPTS,
} from '@/shared/constants'
import {
  PROTECTED_ERROR_CODE,
  type BackupVersionId,
  type ProtectionCheckResult,
  type ProtectionRecordId,
  type ProtectionState,
  type ProtectionStatus,
  toBackupVersionId,
} from '@/shared/protection'
import type {
  IsoTimestamp,
  PosixRelativePath,
  AbsolutePath,
  SkillName,
} from '@/shared/types'
import {
  toPosixRelativePath,
  toAbsolutePath,
  toIsoTimestamp,
  toSkillName,
} from '@/shared/types'

import {
  pickLinksTo,
  readSkillsFolders,
  recreateAgentLinks,
  resolveParent,
  type SkillsFolders,
} from './agentLinks'
import {
  PRIVATE_FOLDER_MODE,
  applyVersionLimit,
  getVersionFilesPath,
  collectKeptDigests,
  hasUsableVersion,
  inspectVersion,
  keepVersion,
  listVersions,
  removeUnfinishedVersions,
  saveVersion,
} from './backupVersions'
import {
  collectFolderModes,
  copyTree,
  findChangeableFolder,
  flushTree,
  fingerprintTree,
  hasWritableFolder,
  deleteKeptTree,
  FINDER_METADATA_FILE,
  listFileDigests,
  removeEmptyFolder,
  makeReadable,
  moveIn,
  moveOut,
  narrowFolderModes,
  readTree,
  removeWriteBits,
  restoreFolderModes,
  type FolderModes,
  type TreeEntry,
} from './folderTree'
import {
  createRecord,
  isRecordNameOf,
  deleteRecord,
  isRecordedFolder,
  readFolderIdentity,
  readRecords,
  removeUnfinishedRecords,
  writeRecord,
  type FolderIdentity,
  type ProtectionRecord,
  type StoredRecords,
} from './protectionRecords'
import { ProtectRefusal } from './protectRefusal'

/**
 * Protect: takes the write bits from the folders of a skill, so that nothing can
 * delete it by accident, inside or outside the app, and keeps backups of its files.
 *
 * The disk decides the state. No action writes down an unfinished step: each one
 * can start again from the beginning, and a cut-off action leaves a state that
 * the check knows.
 *
 * Not an access control list and not the `uchg` flag of Finder: both would also
 * stop Claude Code's Edit, and Node sets neither without a child process.
 */

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000
/** Mode for a folder of a backup that has no recorded mode. */
const DEFAULT_FOLDER_MODE = 0o755
/** Folders inside the one in which Restore works. */
const NEW_CONTENT = 'new'
const OLD_CONTENT = 'old'
const CHECKED_CONTENT = 'checked'
const MIXED_CONTENT = 'mixed'
/** Folder in the record for files that no backup has, one folder for each time. */
const RESCUED_FOLDER = 'rescued'
/** As many links as macOS follows in one path. */
const MAX_LINK_HOPS = 32
const CHANGED_DURING_COPY =
  'The files changed while they were copied. Try again when nothing edits them.'

/** A delete or unlink that Protect refused. The code reaches the renderer. */
class ProtectedSkillError extends Error {
  readonly code = PROTECTED_ERROR_CODE
}

/** What keeps a path from being removed, as the sentence for the user. */
interface Guard {
  reason: string
}

/** Where the folder of a record is now. */
type FolderPlace =
  | { kind: 'found'; path: AbsolutePath; identity: FolderIdentity }
  | { kind: 'missing' }
  | { kind: 'unreadable' }

/** Tail of the queue, see {@link runInProtectionQueue}. */
let protectionQueue: Promise<unknown> = Promise.resolve()

/**
 * Run protection actions, checks and guarded deletes one at a time, so that a
 * delete never looks at a folder in the middle of a Restore.
 * Always enter this queue before `runLockWrite`, never the other way round, and
 * never enter it twice: each of the two would wait for itself.
 * @param operation - Work to run alone.
 * @returns Whatever `operation` resolves to.
 * @example await runInProtectionQueue(async () => moveToTrash(name, path, identity))
 */
export async function runInProtectionQueue<T>(
  operation: () => Promise<T>,
): Promise<T> {
  const run = protectionQueue.then(operation, operation)
  // A failed action must not stop the ones behind it.
  protectionQueue = run.catch(() => undefined)
  return run
}

/** Records whose folder is protected or should be, without the ones kept after Unprotect. */
async function readActiveRecords(): Promise<ProtectionRecord[]> {
  const { records } = await readRecords()
  return records.filter(({ unprotectedAt }) => unprotectedAt === null)
}

/**
 * Follow a path to the folder it means.
 * @returns The real folder with its identity, `unreachable` for a link that cannot
 *   be followed, or `absent` when nothing is at the path.
 */
async function followPath(
  path: AbsolutePath,
): Promise<
  | { kind: 'reached'; realPath: AbsolutePath; identity: FolderIdentity }
  | { kind: 'unreachable' | 'absent' }
> {
  let isLink: boolean
  try {
    isLink = (await fs.lstat(path)).isSymbolicLink()
  } catch (error) {
    // isMissingPathError(error) is boolean.
    return match(isMissingPathError(error))
      .returnType<
        | { kind: 'reached'; realPath: AbsolutePath; identity: FolderIdentity }
        | { kind: 'unreachable' | 'absent' }
      >()
      .with(true, () => ({ kind: 'absent' }))
      .with(false, () => {
        throw error
      })
      .exhaustive()
  }
  try {
    const realPath = toAbsolutePath(await fs.realpath(path))
    return {
      kind: 'reached',
      realPath,
      identity: await readFolderIdentity(realPath),
    }
  } catch (error) {
    // isLink is boolean.
    return match(isLink)
      .returnType<
        | { kind: 'reached'; realPath: AbsolutePath; identity: FolderIdentity }
        | { kind: 'unreachable' | 'absent' }
      >()
      .with(false, () => {
        throw error
      })
      .with(true, () => ({ kind: 'unreachable' }))
      .exhaustive()
  }
}

/**
 * Find the record that covers one path: a protected folder, a link that leads to
 * one, a link that waits for a missing folder, or the place of a missing folder.
 */
async function matchRecord(
  requestedPath: string,
  records: readonly ProtectionRecord[],
): Promise<ProtectionRecord | null> {
  const path = toAbsolutePath(resolve(requestedPath))
  const followed = await followPath(path)
  // followed.kind is 'reached' | 'unreachable' | 'absent'.
  return match(followed)
    .with({ kind: 'reached' }, async (followed) => {
      const { identity } = followed
      for (const record of records) {
        // It says how far a stopped Restore came, so it stays with its skill.
        const isWorkFolder = basename(path) === getWorkFolderName(record.id)
        if (isWorkFolder || isRecordedFolder(record, identity)) return record
        // The skills folder moved, and a link leads to it. The next check records that.
        const hasMoved =
          record.inode === identity.inode &&
          record.birthTimeNs === identity.birthTimeNs &&
          // react-doctor-disable-next-line react-doctor/async-await-in-loop -- asked for one record at most.
          (await readCurrentParent(record)) === identity.realParent
        if (hasMoved) return record
      }
      return null
    })
    .with({ kind: 'unreachable' }, { kind: 'absent' }, async () =>
      matchMissingFolder(path, records),
    )
    .exhaustive()
}

/** true when a path surely reaches nothing, also when its links go round in a circle. */
function leadsNowhere(error: unknown): boolean {
  return isMissingPathError(error) || errorCode(error) === 'ELOOP'
}

/**
 * Compare two paths as macOS does, where `Rex` and `rex` are one place. Where they are
 * not, a guard too many is the smaller mistake.
 */
function isSamePlace(one: AbsolutePath, other: AbsolutePath): boolean {
  return foldPath(one) === foldPath(other)
}

/** The spelling that all names of one place share, for {@link isSamePlace}. */
function foldPath(path: AbsolutePath): string {
  return path.normalize('NFC').toLowerCase()
}

/**
 * Find the record whose folder belongs to a place, also after the skills folder moved.
 * A place inside of the folder belongs to it only while the folder is missing: with the
 * folder there, Restore would not bring that place back.
 */
async function findByPlace(
  place: AbsolutePath,
  records: readonly ProtectionRecord[],
): Promise<ProtectionRecord | undefined> {
  for (const record of records) {
    const { realParent, scannedParent, folderName } = record
    const parents = [realParent, scannedParent]
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- two lookups per record, and only for a path that leads nowhere.
    const isMissing = await isFree(toAbsolutePath(join(realParent, folderName)))
    // isMissing is boolean.
    await match(isMissing)
      .with(true, async () => {
        // Only then it can be the folder that moved along with its skills folder.
        parents.push(
          toAbsolutePath(
            await fs.realpath(scannedParent).catch((error: unknown) => {
              // leadsNowhere(error) is boolean.
              return match(leadsNowhere(error))
                .with(true, () => realParent)
                .with(false, () => {
                  throw error
                })
                .exhaustive()
            }),
          ),
        )
      })
      .with(false, async () => undefined)
      .exhaustive()
    const isPlace = parents.some((parent) => {
      const folder = toAbsolutePath(join(parent, folderName))
      return (
        isSamePlace(place, folder) ||
        (isMissing && foldPath(place).startsWith(`${foldPath(folder)}/`))
      )
    })
    if (isPlace) return record
  }
  return undefined
}

/**
 * Find the missing folder that a path waits for. It goes from link to link, because
 * one of them can be a recorded one, or the last can lead to the place of the folder.
 */
async function matchMissingFolder(
  path: AbsolutePath,
  records: readonly ProtectionRecord[],
  hopsLeft = MAX_LINK_HOPS,
): Promise<ProtectionRecord | null> {
  // The whole skills folder can be gone. Then the path itself has to do, without the
  // `..` that macOS can follow. One that it cannot follow stays, so nothing matches it.
  const place = await resolveParent(path).catch(async (error: unknown) => {
    // leadsNowhere(error) is boolean.
    return match(leadsNowhere(error))
      .with(true, async () =>
        resolveRawSymlinkTarget(path, toRawSymlinkTarget(path)),
      )
      .with(false, async () => {
        throw error
      })
      .exhaustive()
  })
  const target = await fs
    .readlink(path)
    .then(toRawSymlinkTarget)
    .catch((error: unknown) => {
      // EINVAL: something is there, and it is no link.
      if (leadsNowhere(error) || errorCode(error) === 'EINVAL') return null
      throw error
    })
  // target is RawSymlinkTarget | null.
  const record = await match(target)
    .with(null, async () => await findByPlace(place, records))
    .with(P.nonNullable, async (target) =>
      records.find(({ agentLinks }) =>
        agentLinks.some(
          (link) => link.linkPath === place && link.target === target,
        ),
      ),
    )
    .exhaustive()
  if (record || target === null || hopsLeft === 0) return record ?? null
  // Not `resolve`: it takes `..` off the text, and a folder on the way can be a link.
  const next = isAbsolute(target) ? target : `${dirname(place)}/${target}`
  // `link/.` means the folder behind the link, so the link itself is the next step.
  return matchMissingFolder(
    toAbsolutePath(next.replace(/(?:\/\.?)+$/, '')),
    records,
    hopsLeft - 1,
  )
}

/**
 * Judge a path that no record covers while another record is damaged. A folder
 * without write bits can be the one that record was about, and doubt never allows
 * a delete.
 */
async function isMaybeProtected(path: AbsolutePath): Promise<boolean> {
  const followed = await followPath(toAbsolutePath(resolve(path)))
  if (followed.kind !== 'reached') return false
  const stats = await fs.lstat(followed.realPath)
  return stats.isDirectory() && (stats.mode & 0o222) === 0
}

/** Ask everything the store knows about one path. */
async function findGuard(
  path: AbsolutePath,
  { records, unreadable }: StoredRecords,
): Promise<Guard | null> {
  const active = records.filter(({ unprotectedAt }) => unprotectedAt === null)
  // active is ProtectionRecord[].
  const record = await match(active)
    .with([P._, ...P.array()], async () => await matchRecord(path, active))
    .with([], async () => null)
    .exhaustive()
  // record is ProtectionRecord | null.
  return match(record)
    .with(P.nonNullable, async (record) => {
      const { kind } = await locateFolder(record)
      return {
        // kind is 'found' | 'missing' | 'unreadable'.
        reason: match(kind)
          .with(
            'missing',
            () =>
              `${record.skillName} is protected, but its folder is missing. Restore it, or delete its backups first.`,
          )
          .with(
            'found',
            'unreadable',
            () => `${record.skillName} is protected. Unprotect it first.`,
          )
          .exhaustive(),
      }
    })
    .with(null, async () => {
      if (unreadable.length > 0 && (await isMaybeProtected(path))) {
        return {
          reason: `${basename(path)} may be protected, but the backup record ${unreadable[0].id} is damaged. Delete those backups first.`,
        }
      }
      return null
    })
    .exhaustive()
}

/**
 * Pick the guarded paths out of many, reading the records only once. The agent
 * folder delete, the scan and the lock prune call it, the deletes inside
 * {@link runInProtectionQueue}.
 * @param paths - Paths that are about to be removed.
 * @returns The ones that must stay.
 * @throws When a path or the records cannot be read, so doubt never allows a delete.
 * @example await findProtectedPaths(['/Users/me/.cursor/skills/rex'])
 */
export async function findProtectedPaths<P extends AbsolutePath>(
  paths: readonly P[],
): Promise<Set<P>> {
  const stored = await readRecords()
  const guarded = new Set<P>()
  if (stored.records.length + stored.unreadable.length === 0) return guarded
  for (const path of paths) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- a screenful of local lookups; parallel ones would open many files at once for no gain.
    // await findGuard(path, stored) is Guard | null.
    match(await findGuard(path, stored))
      .with(P.nonNullable, () => {
        guarded.add(path)
      })
      .with(null, () => undefined)
      .exhaustive()
  }
  return guarded
}

/**
 * Stop a delete or unlink of a guarded path. Every destructive channel asks before
 * it changes anything, inside {@link runInProtectionQueue}.
 * @param path - Skill folder, agent link, or a place where one used to be.
 * @returns Promise that resolves when nothing guards the path.
 * @throws ProtectedSkillError with the reason when Protect guards it, and any error
 *   of reading the path or the records, so doubt never allows a delete.
 * @example await assertNotProtected(reviewedSkillPath)
 */
export async function assertNotProtected(path: AbsolutePath): Promise<void> {
  const guard = await findGuard(path, await readRecords())
  // guard is Guard | null.
  return match(guard)
    .with(P.nonNullable, (guard) => {
      throw new ProtectedSkillError(guard.reason)
    })
    .with(null, () => undefined)
    .exhaustive()
}

/** Look for a folder by identity in one skills folder, first under its recorded name. */
async function findInParent(
  parent: AbsolutePath,
  record: ProtectionRecord,
): Promise<FolderPlace> {
  let names: string[]
  try {
    names = await fs.readdir(parent)
  } catch (error) {
    return {
      // isMissingPathError(error) is boolean.
      kind: match(isMissingPathError(error))
        .with(true, () => 'missing' as const)
        .with(false, () => 'unreadable' as const)
        .exhaustive(),
    }
  }
  // The scan skips names with a dot, and Restore builds its copy under one. Only
  // listed names count: macOS also finds `Rex` under `rex`, which the scan never says.
  const candidates = names
    .filter((name) => !name.startsWith('.'))
    .sort(
      (a, b) =>
        Number(b === record.folderName) - Number(a === record.folderName),
    )
  for (const name of candidates) {
    const path = toAbsolutePath(join(parent, name))
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- stops at the first match, which is nearly always the recorded name.
      const { stats, ...identity } = await readFolderIdentity(path)
      // After the skills folder itself moved, only an exact match counts.
      const isSameFolder =
        identity.realParent === record.realParent
          ? isRecordedFolder(record, identity)
          : identity.inode === record.inode &&
            identity.birthTimeNs === record.birthTimeNs
      if (stats.isDirectory() && isSameFolder) {
        // The parent can be a link by now, and links are compared by the real path.
        const realPath = toAbsolutePath(join(identity.realParent, name))
        return { kind: 'found', path: realPath, identity }
      }
    } catch (error) {
      // An entry can vanish between the two calls. Any other error is doubt.
      if (!isMissingPathError(error)) return { kind: 'unreadable' }
    }
  }
  return { kind: 'missing' }
}

/**
 * Find the folder of a record, also after the user renamed it, moved the whole
 * skills folder and left a link behind, or brought it back as a copy.
 */
async function locateFolder(record: ProtectionRecord): Promise<FolderPlace> {
  const currentParent = await readCurrentParent(record)
  const place = await findInParent(currentParent, record)
  // place.kind is 'found' | 'missing' | 'unreadable'.
  return match(place)
    .with({ kind: 'found' }, async (place) => place)
    .with({ kind: 'missing' }, { kind: 'unreadable' }, async (place) => {
      const earlierPlace =
        currentParent === record.realParent
          ? place
          : await findInParent(record.realParent, record)
      // earlierPlace.kind is 'found' | 'missing' | 'unreadable'.
      return match(earlierPlace)
        .with({ kind: 'found' }, (earlierPlace) => earlierPlace)
        .with(
          { kind: 'missing' },
          { kind: 'unreadable' },
          async (earlierPlace) => {
            // Not being able to look in one of the two is no proof that the folder is gone.
            // place.kind is 'missing' | 'unreadable'.
            return match(place)
              .with({ kind: 'unreadable' }, (place) => place)
              .with({ kind: 'missing' }, async () => {
                if (earlierPlace.kind === 'unreadable') return earlierPlace
                return findCopy(
                  toAbsolutePath(join(currentParent, record.folderName)),
                  record,
                )
              })
              .exhaustive()
          },
        )
        .exhaustive()
    })
    .exhaustive()
}

/** Skills folder as the scan reaches it now. A link in its path can lead elsewhere since. */
async function readCurrentParent(
  record: ProtectionRecord,
): Promise<AbsolutePath> {
  return fs
    .realpath(record.scannedParent)
    .then(toAbsolutePath)
    .catch(() => record.realParent)
}

/**
 * Recognize a copy of the protected folder at its own place. A new Mac, Time
 * Machine or `ditto` gives every folder another inode, and the user must not have
 * to restore what is there. It is a copy when it holds a saved version. Anything
 * else could be another skill, and its edits would push the real backups out. The
 * user can press Protect on it to go on with them.
 */
async function findCopy(
  path: AbsolutePath,
  record: ProtectionRecord,
): Promise<FolderPlace> {
  try {
    const { stats, ...identity } = await readFolderIdentity(path)
    if (!stats.isDirectory()) return { kind: 'missing' }
    // A renamed skill can leave its place to another protected one.
    const { records } = await readRecords()
    const isTaken = records.some(
      (other) => other.id !== record.id && isRecordedFolder(other, identity),
    )
    // isTaken is boolean.
    return await match(isTaken)
      .returnType<Promise<FolderPlace>>()
      .with(true, async () => ({ kind: 'missing' }))
      .with(false, async () => {
        const fingerprint = await fingerprintTree(path)
        const versions = await listVersions(record.recordFolder)
        return versions.some((version) => version.fingerprint === fingerprint)
          ? { kind: 'found', path: toAbsolutePath(path), identity }
          : { kind: 'missing' }
      })
      .exhaustive()
  } catch {
    // Nothing there, or something that cannot be read: not provably the folder.
    return { kind: 'missing' }
  }
}

/** Take over the name and identity a folder has now. */
function withPlace(
  record: ProtectionRecord,
  place: Extract<FolderPlace, { kind: 'found' }>,
): ProtectionRecord {
  return {
    ...record,
    ...place.identity,
    folderName: toSkillFolderName(basename(place.path)),
  }
}

/** Say where a folder is in the words of the scan, so that its card finds it. */
async function describePlace(
  record: ProtectionRecord,
  state: ProtectionState,
  folders: SkillsFolders,
): Promise<Pick<ProtectionStatus, 'path' | 'scanPaths'>> {
  // The skills folder can lead elsewhere by now, while the skill is where it was.
  // Then the scanned path would name another skill.
  const isLeftBehind =
    state !== 'missing' &&
    (await readCurrentParent(record)) !== record.realParent
  const parents = folders.scannedByReal.get(record.realParent) ?? [
    // isLeftBehind is boolean.
    match(isLeftBehind)
      .with(true, () => record.realParent)
      .with(false, () => record.scannedParent)
      .exhaustive(),
  ]
  const scanPaths = parents.map((parent) =>
    toAbsolutePath(join(parent, record.folderName)),
  )
  return { path: scanPaths[0], scanPaths }
}

/** Build the answer for the renderer from a record and what is saved for it. */
async function toStatus(
  record: ProtectionRecord,
  state: ProtectionState,
  folders: SkillsFolders,
  saveError?: string,
): Promise<ProtectionStatus> {
  // A link that leads somewhere again belongs to another skill now.
  const waitingLinks = folders.links.filter(
    ({ linkPath, target, realTarget }) =>
      realTarget === null &&
      record.agentLinks.some(
        (link) => link.linkPath === linkPath && link.target === target,
      ),
  )
  const rescuedPath = toAbsolutePath(join(record.recordFolder, RESCUED_FOLDER))
  // (await listRescued(rescuedPath)) is string[].
  // saveError is string | undefined.
  return {
    id: record.id,
    skillName: toSkillName(record.skillName),
    ...(await describePlace(record, state, folders)),
    ...match(await listRescued(rescuedPath))
      .with([P._, ...P.array()], () => ({ rescuedPath }))
      .with([], () => ({}))
      .exhaustive(),
    state,
    checkedAt: toIsoTimestamp(record.checkedAt),
    versions: (await listVersions(record.recordFolder)).map(
      ({ id, savedAt, isFirst }) => ({ id, savedAt, isFirst }),
    ),
    // state is ProtectionState.
    waitingLinks: match(state)
      .with('missing', () =>
        waitingLinks.map(({ linkPath }) => toAbsolutePath(linkPath)),
      )
      .with('protected', 'needs-repair', () => [])
      .exhaustive(),
    ...match(saveError)
      .with(undefined, () => ({}))
      .with(P.nonNullable, (saveError) => ({ saveError }))
      .exhaustive(),
  }
}

/** `Protected` means both: nothing can delete the folder, and a backup exists. */
async function isFullyProtected(
  path: AbsolutePath,
  recordFolder: AbsolutePath,
): Promise<boolean> {
  try {
    const [entries, versions] = await Promise.all([
      readTree(path),
      listVersions(recordFolder),
    ])
    return (
      versions.length > 0 &&
      !hasWritableFolder(entries) &&
      (await findChangeableFolder(path, entries)) === null
    )
  } catch {
    // Someone changed the permissions so far that the folder cannot be read.
    return false
  }
}

/** Write a record only when more than the time of the check changed. */
async function saveIfChanged(
  before: ProtectionRecord,
  after: ProtectionRecord,
): Promise<void> {
  const isSame =
    JSON.stringify({ ...after, checkedAt: before.checkedAt }) ===
    JSON.stringify(before)
  // isSame is boolean.
  await match(isSame)
    .with(false, async () => {
      await writeRecord(after)
    })
    .with(true, async () => undefined)
    .exhaustive()
}

/** Check one record against the disk and save a new version when it is due. */
async function checkRecord(
  stored: ProtectionRecord,
  folders: SkillsFolders,
): Promise<ProtectionStatus> {
  const place = await locateFolder(stored)
  // Not being able to look is no proof that the folder is gone.
  // place.kind is 'found' | 'missing' | 'unreadable'.
  return match(place)
    .with({ kind: 'unreadable' }, async () =>
      toStatus(stored, stored.lastState, folders),
    )
    .with({ kind: 'found' }, { kind: 'missing' }, async (place) => {
      const record = {
        ...stored,
        checkedAt: toIsoTimestamp(new Date().toISOString()),
      }
      // place.kind is 'found' | 'missing'.
      return match(place)
        .with({ kind: 'missing' }, async () =>
          toStatus(record, 'missing', folders),
        )
        .with({ kind: 'found' }, async (place) => {
          const found = withPlace(record, place)
          const isProtected =
            stored.unfinishedRestore === null &&
            (await isFullyProtected(place.path, stored.recordFolder))
          const checked: ProtectionRecord = {
            ...found,
            // isProtected is boolean.
            folderModes: await match(isProtected)
              .with(true, async () =>
                collectFolderModes(
                  found.folderModes,
                  await readTree(place.path),
                ),
              )
              .with(false, async () => found.folderModes)
              .exhaustive(),
            // isProtected is boolean.
            lastState: match(isProtected)
              .returnType<'protected' | 'needs-repair'>()
              .with(true, () => 'protected')
              .with(false, () => 'needs-repair')
              .exhaustive(),
            // Links are only trusted while the folder is as Protect left it.
            // isProtected is boolean.
            agentLinks: await match(isProtected)
              .with(
                true,
                async () =>
                  await pickLinksTo(folders, place.path, stored.agentLinks),
              )
              .with(false, async () => stored.agentLinks)
              .exhaustive(),
          }
          // Two tries of their own: a version that cannot be saved must not keep a new
          // name or a new link out of the record.
          await reportFailure(stored, async () =>
            saveIfChanged(stored, checked),
          )
          let isSaved = false
          // isProtected is boolean.
          const saveError = await match(isProtected)
            .with(
              true,
              async () =>
                await reportFailure(stored, async () => {
                  // Every return to the window ends here, so a skill that grew far past the
                  // limit must not be read and copied each time.
                  assertSizeWithinLimit(await readTree(place.path))
                  // One try: a file that is being edited right now is saved next time.
                  isSaved = await saveVersion(stored.recordFolder, place.path, {
                    folderModes: checked.folderModes,
                    attempts: 1,
                  })
                  await applyVersionLimit(stored.recordFolder)
                }),
            )
            .with(false, async () => undefined)
            .exhaustive()
          const hasBackup =
            isSaved || (await hasUsableVersion(stored.recordFolder))
          return toStatus(
            checked,
            // hasBackup is boolean.
            match(hasBackup)
              .returnType<ProtectionState>()
              .with(true, () => checked.lastState)
              .with(false, () => 'needs-repair')
              .exhaustive(),
            folders,
            saveError,
          )
        })
        .exhaustive()
    })
    .exhaustive()
}

/**
 * Run a write of the check that may fail, for example on a full disk. The state is
 * known by then and must be shown anyway, and the next check tries again.
 * @returns The reason of the failure, or undefined.
 */
async function reportFailure(
  { id }: ProtectionRecord,
  write: () => Promise<unknown>,
): Promise<string | undefined> {
  try {
    await write()
    return undefined
  } catch (error) {
    const message = extractErrorMessage(error)
    console.error('protection: could not save after a check', {
      record: id,
      message,
    })
    return message
  }
}

/** Show a record whose own backups cannot be read, without hiding the others. */
async function checkRecordSafely(
  record: ProtectionRecord,
  folders: SkillsFolders,
): Promise<ProtectionStatus> {
  try {
    return await checkRecord(record, folders)
  } catch (error) {
    return {
      id: record.id,
      skillName: toSkillName(record.skillName),
      ...(await describePlace(record, record.lastState, folders)),
      state: record.lastState,
      checkedAt: toIsoTimestamp(record.checkedAt),
      waitingLinks: [],
      versions: [],
      saveError: extractErrorMessage(error),
    }
  }
}

/** Tell whether backups kept after Unprotect have reached their age limit. */
function isRetentionOver(unprotectedAt: IsoTimestamp): boolean {
  const age = Date.now() - Date.parse(unprotectedAt)
  return age > PROTECT_BACKUP_RETENTION_DAYS * MILLISECONDS_PER_DAY
}

/**
 * Compare every protected folder with the disk, save new versions, and drop
 * backups whose time is over. The renderer asks at launch, after each refresh and
 * when the window gets focus.
 * @returns One status per protected folder, plus damaged records.
 * @example await checkProtection() // => { records: [{ state: 'protected', … }], unreadableRecords: [] }
 */
export async function checkProtection(): Promise<ProtectionCheckResult> {
  return runInProtectionQueue(async () => {
    const { records, unreadable } = await readRecords()
    const result: ProtectionCheckResult = {
      records: [],
      unreadableRecords: unreadable,
    }
    // records is ProtectionRecord[].
    return match(records)
      .with([], async () => result)
      .with([P._, ...P.array()], async () => {
        const folders = await readSkillsFolders()
        for (const record of records) {
          if (record.unprotectedAt === null) {
            // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each check can copy a skill; one at a time keeps the disk quiet and the order stable.
            result.records.push(await checkRecordSafely(record, folders))
          } else if (isRetentionOver(record.unprotectedAt)) {
            await deleteRecord(record.recordFolder)
          }
        }
        return result
      })
      .exhaustive()
  })
}

/**
 * Refuse a folder that holds a Git repository: folders without write bits break
 * commits, and Restore would delete the history.
 * @throws With the reason that the dialog shows next to the path.
 */
function assertNoGitFolder(entries: readonly TreeEntry[]): void {
  if (entries.some(({ relativePath }) => basename(relativePath) === '.git')) {
    throw new ProtectRefusal(
      'This folder holds a .git folder. Git needs to write in it, and it already keeps the history.',
    )
  }
}

/**
 * Refuse folders that Protect would break, or that are too large to copy again
 * and again. Restore does not ask for the size: a file that grew too large can be
 * the very reason to restore.
 * @throws With the reason that the dialog shows next to the path.
 */
function assertSuitable(entries: readonly TreeEntry[]): void {
  assertNoGitFolder(entries)
  assertSizeWithinLimit(entries)
}

/** Refuse a folder whose backups would take too much time and space. */
function assertSizeWithinLimit(entries: readonly TreeEntry[]): void {
  const totalBytes = entries.reduce((total, { size }) => total + size, 0)
  if (totalBytes > PROTECT_MAX_FOLDER_BYTES) {
    throw new ProtectRefusal(
      `This folder is larger than ${PROTECT_MAX_FOLDER_BYTES / 1024 / 1024} MB, the limit for backups.`,
    )
  }
}

/**
 * Find the backups that belong to a folder about to be protected: the record of
 * this very folder, else the one of a folder that used to be at this path.
 */
async function findRecordToContinue(
  identity: FolderIdentity,
  folderName: SkillFolderName,
): Promise<ProtectionRecord | null> {
  const { records } = await readRecords()
  const own = records.find((record) => isRecordedFolder(record, identity))
  // own is ProtectionRecord | undefined.
  return match(own)
    .with(P.nonNullable, async (own) => own)
    .with(undefined, async () => {
      const path = join(identity.realParent, folderName)
      for (const record of records) {
        if (join(record.realParent, record.folderName) !== path) continue
        // A folder that was only renamed keeps its backups for itself.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- at most one or two records share a path.
        const place = await locateFolder(record)
        const isElsewhere = place.kind === 'found' && place.path !== path
        if (!isElsewhere) return record
      }
      return null
    })
    .exhaustive()
}

/**
 * Protect one skill folder: write its record, save a version, then take the
 * write bits. The IPC handler has checked that the skill is a Local one.
 * A stop before the last step shows as Needs repair, never as Protected without
 * a backup.
 * @param options - Folder as the scan named it, and the name on its card.
 * @returns Promise that resolves once the folder is protected.
 * @throws With a reason to show next to the path. The folder is as before then.
 * @example await protectFolder({ path: '/Users/me/.agents/skills/rex', skillName: 'rex' })
 */
export async function protectFolder(options: {
  path: AbsolutePath
  skillName: SkillName
}): Promise<void> {
  const { path, skillName } = options
  return runInProtectionQueue(async () => {
    const { stats, ...identity } = await readFolderIdentity(path)
    if (!stats.isDirectory()) {
      throw new ProtectRefusal('This is not a real folder.')
    }
    const manifest = await fs.lstat(join(path, 'SKILL.md'))
    if (!manifest.isFile()) {
      throw new ProtectRefusal('Its SKILL.md is not a real file.')
    }
    const entries = await readTree(path)
    assertSuitable(entries)

    const realPath = await resolveParent(path)
    const previous = await findRecordToContinue(
      identity,
      toSkillFolderName(basename(path)),
    )
    const wasActive = previous?.unprotectedAt === null
    const isProtectedNow = wasActive && isRecordedFolder(previous, identity)
    if (isProtectedNow && (await finishRestore(previous, path))) return
    const file = {
      schemaVersion: 1 as const,
      skillName,
      ...identity,
      scannedParent: toAbsolutePath(dirname(path)),
      folderName: toSkillFolderName(basename(path)),
      folderModes: collectFolderModes(previous?.folderModes ?? {}, entries),
      // After Unprotect the user could unlink agents on purpose.
      agentLinks: await pickLinksTo(
        await readSkillsFolders(),
        realPath,
        wasActive ? previous.agentLinks : [],
      ),
      lastState: 'needs-repair' as const,
      checkedAt: toIsoTimestamp(new Date().toISOString()),
      unfinishedRestore: null,
      unprotectedAt: null,
    }
    // previous is ProtectionRecord | null.
    const record = await match(previous)
      .with(P.nonNullable, async (previous) => ({ ...previous, ...file }))
      .with(null, async () => await createRecord(file))
      .exhaustive()
    try {
      // previous is ProtectionRecord | null.
      await match(previous)
        .with(P.nonNullable, async () => {
          await writeRecord(record)
        })
        .with(null, async () => undefined)
        .exhaustive()
      // Protected again after Unprotect: what is there now is the new start.
      await saveAndClose(record, path, previous !== null && !wasActive)
    } catch (error) {
      // An earlier Protect holds already. Opening the folder would end it.
      // isProtectedNow is boolean.
      return await match(isProtectedNow)
        .with(true, async () => {
          throw error
        })
        .with(false, async () => {
          // Put everything back. The first error is the one worth showing.
          await restoreFolderModes(path, record.folderModes).catch(
            () => undefined,
          )
          await (
            previous ? writeRecord(previous) : deleteRecord(record.recordFolder)
          ).catch(() => undefined)
          throw error
        })
        .exhaustive()
    }
  })
}

/** Save the current content, then take the write bits. */
async function saveAndClose(
  record: ProtectionRecord,
  path: AbsolutePath,
  isNewFirst = false,
): Promise<void> {
  const isSaved = await saveVersion(record.recordFolder, path, {
    folderModes: record.folderModes,
    isNewFirst,
  })
  // isSaved is boolean.
  return match(isSaved)
    .with(false, async () => {
      throw new Error(CHANGED_DURING_COPY)
    })
    .with(true, async () => {
      await removeWriteBits(path)
    })
    .exhaustive()
}

/** Read one record that is still protected, for an action on it. */
async function readActiveRecord(
  id: ProtectionRecordId,
): Promise<ProtectionRecord> {
  const record = (await readActiveRecords()).find(
    (candidate) => candidate.id === id,
  )
  // record is ProtectionRecord | undefined.
  return match(record)
    .with(undefined, () => {
      throw new Error('This skill is no longer protected.')
    })
    .with(P.nonNullable, (record) => record)
    .exhaustive()
}

/** Read a record together with its folder, for actions that need the folder. */
async function readRecordWithFolder(
  id: ProtectionRecordId,
): Promise<{ record: ProtectionRecord; path: AbsolutePath }> {
  const stored = await readActiveRecord(id)
  const place = await locateFolder(stored)
  // place.kind is 'found' | 'missing' | 'unreadable'.
  return match(place)
    .with({ kind: 'missing' }, () => {
      throw new Error('The folder is missing. Restore it from a backup.')
    })
    .with({ kind: 'unreadable' }, () => {
      throw unreadableParentError(stored)
    })
    .with({ kind: 'found' }, (place) => ({
      record: withPlace(stored, place),
      path: place.path,
    }))
    .exhaustive()
}

/** Say which skills folder cannot be read. */
function unreadableParentError(record: ProtectionRecord): Error {
  return new Error(`${record.scannedParent} cannot be read.`)
}

/**
 * Protect a folder again whose permissions changed or whose Protect did not finish.
 * The current content is saved as a version first. When a Restore did not finish,
 * Repair finishes it.
 * @param id - Record of the folder.
 * @returns Promise that resolves once the folder is protected.
 * @throws With a reason to show in the dialog. The folder still needs repair then.
 * @example await repairFolder(status.id)
 */
export async function repairFolder(id: ProtectionRecordId): Promise<void> {
  return runInProtectionQueue(async () => {
    const { record, path } = await readRecordWithFolder(id)
    // await finishRestore(record, path) is boolean.
    return match(await finishRestore(record, path))
      .with(true, async () => undefined)
      .with(false, async () => {
        await makeReadable(path)
        const entries = await readTree(path)
        assertSuitable(entries)
        const repaired: ProtectionRecord = {
          ...record,
          folderModes: collectFolderModes(record.folderModes, entries),
          unfinishedRestore: null,
        }
        await writeRecord(repaired)
        await saveAndClose(repaired, path)
      })
      .exhaustive()
  })
}

/**
 * Give the folders their own modes back and keep the backups for a while. The
 * record is written last, so a stop in between shows as Needs repair and
 * Unprotect works again.
 * @param id - Record of the folder.
 * @returns Promise that resolves once the folder can be deleted again.
 * @throws When the folder is missing: its backups are the only copy, so only
 *   {@link deleteBackups} may end that protection.
 * @example await unprotectFolder(status.id)
 */
export async function unprotectFolder(id: ProtectionRecordId): Promise<void> {
  return runInProtectionQueue(async () => {
    const before = await readRecordWithFolder(id)
    // Unprotect hides the backups, so it must not leave half of the files behind.
    await refuseWhenFilesWereRescued(before.record, async () => {
      await finishRestore(before.record, before.path)
      await discardWorkFolder(
        before.record,
        getWorkFolder(toAbsolutePath(dirname(before.path)), before.record.id),
        before.path,
      )
    })
    // Read again: finishing a Restore notes the folder modes of today.
    const { record, path } = await readRecordWithFolder(id)
    await makeReadable(path)
    // A mode that the user chose since Protect wins over the recorded one.
    const folderModes = collectFolderModes(
      record.folderModes,
      await readTree(path),
    )
    await restoreFolderModes(path, folderModes)
    await writeRecord({
      ...record,
      folderModes,
      unfinishedRestore: null,
      unprotectedAt: toIsoTimestamp(new Date().toISOString()),
    })
  })
}

/**
 * Tell why the upgrade must leave a folder to the user.
 * @param path - Skill folder.
 * @returns Reason while the backups of an earlier protection are kept, or null.
 * @throws While nobody can tell, because a record that can be about it is damaged.
 * @example await findReasonToLeaveAlone('/Users/me/.agents/skills/rex') // => 'You unprotected it.'
 */
export async function findReasonToLeaveAlone(
  path: AbsolutePath,
): Promise<string | null> {
  const identity = await readFolderIdentity(path)
  const place = join(identity.realParent, basename(path))
  const { records, unreadable } = await readRecords()
  const damaged = unreadable.find(({ id }) =>
    isRecordNameOf(id, toSkillFolderName(basename(path))),
  )
  // damaged is { id: ProtectionRecordId; path: AbsolutePath; } | undefined.
  return match(damaged)
    .with(P.nonNullable, (damaged) => {
      // It can say that the user unprotected this very folder.
      throw new Error(`The backup record ${damaged.id} is damaged.`)
    })
    .with(undefined, () => {
      for (const record of records) {
        if (isRecordedFolder(record, identity)) {
          // record.unprotectedAt is IsoTimestamp | null.
          return match(record.unprotectedAt)
            .with(null, () => null)
            .with(P.nonNullable, () => 'You unprotected it.')
            .exhaustive()
        }
        if (join(record.realParent, record.folderName) === place) {
          return 'Another protected skill was at this place.'
        }
      }
      return null
    })
    .exhaustive()
}

/**
 * Delete a record with all its backups, after the user confirmed it. Used for a
 * missing skill and for a damaged record.
 * @param id - Record to delete.
 * @returns Promise that resolves once the backups are gone.
 * @throws When the folder is there or may be there: then Unprotect is the way.
 * @example await deleteBackups(status.id)
 */
export async function deleteBackups(id: ProtectionRecordId): Promise<void> {
  return runInProtectionQueue(async () => {
    const { unreadable } = await readRecords()
    const damaged = unreadable.find((candidate) => candidate.id === id)
    // damaged is { id: ProtectionRecordId; path: AbsolutePath; } | undefined.
    return match(damaged)
      .with(P.nonNullable, async (damaged) => deleteRecord(damaged.path))
      .with(undefined, async () => {
        const record = await readActiveRecord(id)
        const place = await locateFolder(record)
        // place.kind is 'found' | 'missing' | 'unreadable'.
        return match(place.kind)
          .with('unreadable', async () => {
            throw unreadableParentError(record)
          })
          .with('found', async () => {
            throw new Error('The folder is there again. Unprotect it instead.')
          })
          .with('missing', async () => {
            const parents = [record.realParent, await readCurrentParent(record)]
            const workFolders = [...new Set(parents)].map((parent) =>
              getWorkFolder(parent, record.id),
            )
            // Nothing goes before the user has seen it, because the skill can still come back.
            await refuseWhenFilesWereRescued(record, async () => {
              for (const workFolder of workFolders) {
                // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one folder, or two after the skills folder moved.
                await rescueWorkFolder(record, workFolder)
              }
            })
            for (const workFolder of workFolders) {
              // react-doctor-disable-next-line react-doctor/async-await-in-loop -- as above.
              if (!(await isRealFolder(workFolder))) continue
              // From here on nothing new is kept, because the user would not see it. Whatever
              // came in since stops this, and the next try starts with it.
              const kept = await collectKept(record)
              const content = listWorkContent(workFolder)
              await removeUnusedCopy(record, workFolder)
              await endWayBack(record, workFolder)
              const isDeleted = await deleteKeptFolders(record, content, kept)
              const late = (await listTaken(content)).filter(
                (path) => basename(path) !== CHECKED_CONTENT,
              )
              if (!isDeleted || late.length > 0)
                throw new Error(CHANGED_DURING_COPY)
            }
            await deleteRecord(record.recordFolder)
            // The mark was needed as long as there was a record. An empty folder is no harm.
            for (const workFolder of workFolders) {
              // react-doctor-disable-next-line react-doctor/async-await-in-loop -- as above.
              await removeWorkFolder(workFolder).catch(() => undefined)
            }
          })
          .exhaustive()
      })
      .exhaustive()
  })
}

/**
 * Bring back a saved version, over the current files or as a new folder when the
 * skill is missing. The write bits go last, so a stop before the end shows as
 * Needs repair or Missing, and one more Restore finishes the work.
 * @param id - Record of the folder.
 * @param versionId - Version the user picked.
 * @returns Promise that resolves once the folder holds the version and is protected.
 * @throws With a reason to show in the dialog.
 * @example await restoreVersion(status.id, status.versions[1].id)
 */
export async function restoreVersion(
  id: ProtectionRecordId,
  versionId: BackupVersionId,
): Promise<void> {
  return runInProtectionQueue(async () => {
    const record = await readActiveRecord(id)
    const inspection = await inspectVersion(record.recordFolder, versionId)
    // inspection is 'missing' | 'ok' | 'damaged'.
    return match(inspection)
      .with('missing', async () => {
        throw new Error('This version is no longer saved. Pick another one.')
      })
      .with('damaged', async () => {
        throw new Error('The files of this version changed. Pick another one.')
      })
      .with('ok', async () => {
        const place = await locateFolder(record)
        // place.kind is 'found' | 'missing' | 'unreadable'.
        return match(place)
          .with({ kind: 'unreadable' }, async () => {
            throw unreadableParentError(record)
          })
          .with({ kind: 'found' }, { kind: 'missing' }, async (place) => {
            await keepVersion(record.recordFolder, versionId)
            // place.kind is 'found' | 'missing'.
            await match(place)
              .with({ kind: 'found' }, async (place) => {
                await restoreInPlace(
                  withPlace(record, place),
                  place.path,
                  versionId,
                )
              })
              .with({ kind: 'missing' }, async () => {
                await restoreMissing(record, versionId)
              })
              .exhaustive()
          })
          .exhaustive()
      })
      .exhaustive()
  })
}

/** Mode a restored folder gets, always writable until Protect closes it. */
function restoredMode(modes: FolderModes) {
  return (relativePath: PosixRelativePath): number =>
    Object.hasOwn(modes, relativePath)
      ? modes[relativePath]
      : DEFAULT_FOLDER_MODE
}

/**
 * Restore into the existing folder. It keeps its inode, so agent links go on
 * working. The current content is saved first, so the user can go back.
 *
 * The work folder says how far a stopped Restore came. With `old` in it, the skill
 * goes back to what it was. With `checked`, all of the old content is in a backup and
 * the skill can hold a mix, so a Restore goes forward and never saves the mix as a
 * version. {@link finishRestore} goes on after a stop.
 */
async function restoreInPlace(
  record: ProtectionRecord,
  path: AbsolutePath,
  versionId: BackupVersionId,
): Promise<void> {
  const workFolder = getWorkFolder(toAbsolutePath(dirname(path)), record.id)
  // await holdsMix(record, workFolder) is boolean.
  await match(await holdsMix(record, workFolder))
    .with(false, async () => {
      await discardWorkFolder(record, workFolder, path)
    })
    .with(true, async () => undefined)
    .exhaustive()
  // Asked again: not everything finds its place when the skill changed meanwhile.
  const isMixed = await holdsMix(record, workFolder)
  await makeReadable(path)
  const entries = await readTree(path)
  assertNoGitFolder(entries)
  const current: ProtectionRecord = {
    ...record,
    folderModes: collectFolderModes(record.folderModes, entries),
  }
  await writeRecord(current)
  // isMixed is boolean.
  await match(isMixed)
    .with(false, async () => {
      const { folderModes } = current
      const isSaved = await saveVersion(record.recordFolder, path, {
        folderModes,
      })
      if (!isSaved) throw new Error(CHANGED_DURING_COPY)
    })
    .with(true, async () => undefined)
    .exhaustive()
  // Built next to the skill first, so a full disk stops Restore before it changes
  // anything, and what follows only moves whole files.
  const restored: ProtectionRecord = {
    ...current,
    folderModes: await getRestoredModes(current, versionId),
  }
  const newContent = await buildNewContent(restored, versionId, workFolder)

  // The modes of the version already count: its files can be private.
  await writeRecord({ ...restored, unfinishedRestore: versionId })
  await restoreFolderModes(path, restored.folderModes)
  // isMixed is boolean.
  await match(isMixed)
    .with(true, async () => {
      await moveMixOut(record, path, workFolder)
    })
    .with(false, async () => {
      await moveOldContentOut(record, current, path, workFolder)
    })
    .exhaustive()
  await moveIntoSkill(restored, newContent, path)
  // Closed first, so that nothing can be added between the proof and the end.
  await removeWriteBits(path)
  await assertHoldsVersion(record, path, versionId)
  await recreateAgentLinks(restored.agentLinks, path)
  await writeRecord({ ...restored, unfinishedRestore: null })
  // The skill is whole by now, and the next launch deletes what is left here.
  await discardWorkFolder(record, workFolder, path).catch(() => undefined)
}

/**
 * Move the old content out of the way of every editor, and only then compare it with
 * the backups. What was edited since the save is in none, so then all of it goes back.
 */
async function moveOldContentOut(
  record: ProtectionRecord,
  current: ProtectionRecord,
  path: AbsolutePath,
  workFolder: AbsolutePath,
): Promise<void> {
  const oldContent = toAbsolutePath(join(workFolder, OLD_CONTENT))
  await fs.mkdir(oldContent)
  await moveOut(path, oldContent)
  const kept = await collectKeptDigests(record.recordFolder, [])
  // await holdsOnly(oldContent, kept) is boolean.
  return match(await holdsOnly(oldContent, kept))
    .with(false, async () => {
      await moveIntoSkill(current, oldContent, path)
      await discardWorkFolder(record, workFolder, null)
      await removeWriteBits(path)
      await writeRecord(current)
      throw new Error(CHANGED_DURING_COPY)
    })
    .with(true, async () => {
      await fs.rename(oldContent, join(workFolder, CHECKED_CONTENT))
    })
    .exhaustive()
}

/** Clear a skill that a stopped Restore left with files of two versions. */
async function moveMixOut(
  record: ProtectionRecord,
  path: AbsolutePath,
  workFolder: AbsolutePath,
): Promise<void> {
  const mix = toAbsolutePath(join(workFolder, MIXED_CONTENT))
  await deleteOldContent(record, [mix])
  await fs.mkdir(mix)
  // Fails on a file that cannot be read, while everything is still in its place.
  await listFileDigests(path)
  await moveOut(path, mix)
  await deleteOldContent(record, [mix])
}

/** Change the mode of a folder by its open handle, so a swapped path cannot redirect it. */
async function changeFolderMode(
  path: AbsolutePath,
  inode: bigint,
  mode: number,
): Promise<void> {
  const folder = await fs.open(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  )
  try {
    const { ino } = await folder.stat({ bigint: true })
    if (ino !== inode) throw new Error(CHANGED_DURING_COPY)
    await folder.chmod(mode)
  } finally {
    await folder.close()
  }
}

/**
 * Move content into the emptied skill folder, if that is still the same folder and
 * nobody made a file again. Otherwise the Restore stays unfinished, and the next try
 * keeps what is there first.
 */
async function moveIntoSkill(
  record: ProtectionRecord,
  content: AbsolutePath,
  path: AbsolutePath,
): Promise<void> {
  const { stats, ...identity } = await readFolderIdentity(path)
  if (!stats.isDirectory() || !isRecordedFolder(record, identity)) {
    throw new Error(CHANGED_DURING_COPY)
  }
  // Someone can have opened the folder up meanwhile, and the files can be private.
  // A right that the user took away since stays away.
  const recordedMode = restoredMode(record.folderModes)(toPosixRelativePath(''))
  const mode = (Number(stats.mode) & recordedMode) | 0o700
  await changeFolderMode(path, BigInt(record.inode), mode)
  try {
    await moveIn(content, path)
  } catch (error) {
    const isTaken = ['EEXIST', 'ENOTEMPTY'].includes(errorCode(error) ?? '')
    // isTaken is boolean.
    throw match(isTaken)
      .with(true, () => new Error(CHANGED_DURING_COPY))
      .with(false, () => error)
      .exhaustive()
  }
}

/** Prove that the skill holds just the files of a version, and nothing more. */
async function assertHoldsVersion(
  record: ProtectionRecord,
  path: AbsolutePath,
  versionId: BackupVersionId,
): Promise<void> {
  const versions = await listVersions(record.recordFolder)
  const version = versions.find(({ id }) => id === versionId)
  if ((await fingerprintTree(path)) !== version?.fingerprint) {
    throw new Error(CHANGED_DURING_COPY)
  }
}

/**
 * Build the files of a version in the work folder of Restore.
 * @returns Folder with the finished copy.
 */
async function buildNewContent(
  record: ProtectionRecord,
  versionId: BackupVersionId,
  workFolder: AbsolutePath,
): Promise<AbsolutePath> {
  const newContent = toAbsolutePath(join(workFolder, NEW_CONTENT))
  await fs.mkdir(workFolder, { recursive: true })
  // await isRealFolder(workFolder) is boolean.
  return match(await isRealFolder(workFolder))
    .with(false, async () => {
      throw new Error(`${workFolder} is not a real folder.`)
    })
    .with(true, async () => {
      // The skill can be private while the folder around it is not.
      await fs.chmod(workFolder, PRIVATE_FOLDER_MODE)
      await deleteOldContent(record, [newContent])
      await copyTree(
        getVersionFilesPath(record.recordFolder, versionId),
        newContent,
        restoredMode(record.folderModes),
      )
      return newContent
    })
    .exhaustive()
}

/** Folder modes after a Restore, never wider than when the version was saved. */
async function getRestoredModes(
  { recordFolder, folderModes }: ProtectionRecord,
  versionId: BackupVersionId,
): Promise<Record<string, number>> {
  const versions = await listVersions(recordFolder)
  const version = versions.find(({ id }) => id === versionId)
  return narrowFolderModes(folderModes, version?.folderModes ?? {})
}

/**
 * Tell whether a stopped Restore left files of two versions in the skill.
 * @throws When something else took the place of the work folder, because then nobody knows.
 */
async function holdsMix(
  { unfinishedRestore }: ProtectionRecord,
  workFolder: AbsolutePath,
): Promise<boolean> {
  // unfinishedRestore is string | null.
  return match(unfinishedRestore)
    .with(null, async () => false)
    .with(P.nonNullable, async () => {
      // await isRealFolder(workFolder) is boolean.
      return match(await isRealFolder(workFolder))
        .with(true, async () => {
          // Whatever has the name counts: a mix that is taken for a whole skill is worse.
          return !(await isFree(
            toAbsolutePath(join(workFolder, CHECKED_CONTENT)),
          ))
        })
        .with(false, async () => {
          // await isFree(workFolder) is boolean.
          return match(await isFree(workFolder))
            .with(true, () => false)
            .with(false, () => {
              throw new Error(`${workFolder} is not a real folder.`)
            })
            .exhaustive()
        })
        .exhaustive()
    })
    .exhaustive()
}

/**
 * Run the end of a protection, and stop when it brought up files that no backup has.
 * The record and its backups are deleted soon after, so the user has to see them first.
 * @throws With the way to go on. A second press finds nothing new and goes through.
 */
async function refuseWhenFilesWereRescued(
  { recordFolder }: ProtectionRecord,
  finish: () => Promise<void>,
): Promise<void> {
  const rescuedFolder = toAbsolutePath(join(recordFolder, RESCUED_FOLDER))
  const { length: countBefore } = await listRescued(rescuedFolder)
  await finish()
  if ((await listRescued(rescuedFolder)).length > countBefore) {
    throw new Error(
      'Files that are in no backup were kept from a restore that was cut off. Look at them first, then press again.',
    )
  }
}

/** Names of the finished copies in the folder of rescued files. */
async function listRescued(rescuedFolder: AbsolutePath): Promise<string[]> {
  // await isRealFolder(rescuedFolder) is boolean.
  return match(await isRealFolder(rescuedFolder))
    .with(false, async () => [])
    .with(true, async () => {
      const names = await fs.readdir(rescuedFolder)
      return names.filter((name) => !name.startsWith('.'))
    })
    .exhaustive()
}

/**
 * Tell whether nothing is at a path.
 * @throws When nobody can look, because that is no proof.
 */
async function isFree(path: AbsolutePath): Promise<boolean> {
  try {
    await fs.lstat(path)
    return false
  } catch (error) {
    // isMissingPathError(error) is boolean.
    return match(isMissingPathError(error))
      .with(true, () => true)
      .with(false, () => {
        throw error
      })
      .exhaustive()
  }
}

/** true for a folder that is there and is no link to another one. */
async function isRealFolder(path: AbsolutePath): Promise<boolean> {
  try {
    return (await fs.lstat(path)).isDirectory()
  } catch (error) {
    // isMissingPathError(error) is boolean.
    return match(isMissingPathError(error))
      .with(true, () => false)
      .with(false, () => {
        throw error
      })
      .exhaustive()
  }
}

/**
 * Clear the folder in which Restore worked. When Restore stopped before it had
 * compared the old content with the backups, that content goes back into the skill.
 * Whatever is in no backup is kept beside the versions.
 *
 * When not all of it finds its place again, the skill holds a part of its files. Then
 * the folder stays with `checked` in it, which sends the next Restore forward.
 */
async function discardWorkFolder(
  record: ProtectionRecord,
  workFolder: AbsolutePath,
  skillPath: AbsolutePath | null,
): Promise<void> {
  // Nothing there, or a link to a folder that Restore never made.
  // await isRealFolder(workFolder) is boolean.
  return match(await isRealFolder(workFolder))
    .with(false, async () => undefined)
    .with(true, async () => {
      const oldContent = toAbsolutePath(join(workFolder, OLD_CONTENT))
      const checkedContent = toAbsolutePath(join(workFolder, CHECKED_CONTENT))
      // Both are there when a stop came between the two. Then the way back is over, as it
      // is after a finished Restore.
      const canGoBack =
        skillPath !== null &&
        record.unfinishedRestore !== null &&
        (await isRealFolder(oldContent)) &&
        (await isFree(checkedContent))
      if (canGoBack) {
        const isAllBack = await putBack(record, oldContent, skillPath)
        if (!isAllBack) {
          await fs.mkdir(checkedContent)
          await deleteOldContent(record, [oldContent])
          return
        }
      }
      await clearWorkFolder(record, workFolder)
      await removeWorkFolder(workFolder)
    })
    .exhaustive()
}

/**
 * Delete what a stopped Restore left in its work folder. The mark that the skill can
 * hold a mix stays until the record says something else: the skill can come back.
 */
async function clearWorkFolder(
  record: ProtectionRecord,
  workFolder: AbsolutePath,
): Promise<void> {
  // await isRealFolder(workFolder) is boolean.
  return match(await isRealFolder(workFolder))
    .with(false, async () => undefined)
    .with(true, async () => {
      await removeUnusedCopy(record, workFolder)
      await endWayBack(record, workFolder)
      await deleteOldContent(record, listWorkContent(workFolder))
    })
    .exhaustive()
}

/**
 * Remove new content that never moved in. It is only a copy of a backup, and it can be
 * half finished, so it is not compared.
 */
async function removeUnusedCopy(
  record: ProtectionRecord,
  workFolder: AbsolutePath,
): Promise<void> {
  // Asked right before the delete, which must never follow a link out of here.
  if (!(await isRealFolder(workFolder))) return
  // await hasStartedToMoveIn(record, workFolder) is boolean.
  return match(await hasStartedToMoveIn(record, workFolder))
    .with(true, async () => undefined)
    .with(false, async () => {
      const unusedCopy = toAbsolutePath(join(workFolder, NEW_CONTENT))
      // await isRealFolder(unusedCopy) is boolean.
      await match(await isRealFolder(unusedCopy))
        .with(true, async () => {
          await fs.rm(unusedCopy, { recursive: true, force: true })
        })
        .with(false, async () => undefined)
        .exhaustive()
    })
    .exhaustive()
}

/**
 * Note that a part of the old content can be gone from here on. A stop while it is
 * deleted then goes forward, and what is left of it never returns to the skill.
 */
async function endWayBack(
  { unfinishedRestore }: ProtectionRecord,
  workFolder: AbsolutePath,
): Promise<void> {
  // unfinishedRestore is string | null.
  return match(unfinishedRestore)
    .with(null, async () => undefined)
    .with(P.nonNullable, async () => {
      const oldContent = toAbsolutePath(join(workFolder, OLD_CONTENT))
      // await isRealFolder(oldContent) is boolean.
      return match(await isRealFolder(oldContent))
        .with(false, async () => undefined)
        .with(true, async () => {
          // Everything went back, so the skill is whole and nothing of it can be missing.
          // (await fs.readdir(oldContent)) is string[].
          return match(await fs.readdir(oldContent))
            .with([], async () => undefined)
            .with([P._, ...P.array()], async () => {
              await fs.mkdir(join(workFolder, CHECKED_CONTENT), {
                recursive: true,
              })
            })
            .exhaustive()
        })
        .exhaustive()
    })
    .exhaustive()
}

/** Remove an emptied work folder. What Restore did not put there stays with it. */
async function removeWorkFolder(workFolder: AbsolutePath): Promise<void> {
  // await isRealFolder(workFolder) is boolean.
  return match(await isRealFolder(workFolder))
    .with(false, async () => undefined)
    .with(true, async () => {
      const mark = toAbsolutePath(join(workFolder, CHECKED_CONTENT))
      // await isRealFolder(mark) is boolean.
      await match(await isRealFolder(mark))
        .with(true, async () => {
          await removeEmptyFolder(mark)
        })
        .with(false, async () => undefined)
        .exhaustive()
      await fs.rm(join(workFolder, FINDER_METADATA_FILE), { force: true })
      await removeEmptyFolder(workFolder)
    })
    .exhaustive()
}

/** Folders in a work folder. The last one says that a skill can hold a mix. */
function listWorkContent(workFolder: AbsolutePath): AbsolutePath[] {
  return [NEW_CONTENT, MIXED_CONTENT, OLD_CONTENT, CHECKED_CONTENT].map(
    (name) => toAbsolutePath(join(workFolder, name)),
  )
}

/**
 * Tell whether files of the new content can be in the skill already. A stop can leave
 * one under two names, here and there. Then an edit in the skill is in this one too,
 * and can be only here.
 */
async function hasStartedToMoveIn(
  { unfinishedRestore }: ProtectionRecord,
  workFolder: AbsolutePath,
): Promise<boolean> {
  return (
    unfinishedRestore !== null ||
    !(await isFree(toAbsolutePath(join(workFolder, CHECKED_CONTENT))))
  )
}

/** Keep what a work folder holds and no backup has. It deletes nothing. */
async function rescueWorkFolder(
  record: ProtectionRecord,
  workFolder: AbsolutePath,
): Promise<void> {
  // await isRealFolder(workFolder) is boolean.
  return match(await isRealFolder(workFolder))
    .with(false, async () => undefined)
    .with(true, async () => {
      const [newContent, ...oldContent] = listWorkContent(workFolder)
      const isNewUsed = await hasStartedToMoveIn(record, workFolder)
      await rescueFiles(
        record,
        isNewUsed ? [newContent, ...oldContent] : oldContent,
      )
    })
    .exhaustive()
}

/**
 * Move the old content back into a skill after a stop.
 * @returns false when something stayed out, for example because a file was made again.
 */
async function putBack(
  record: ProtectionRecord,
  oldContent: AbsolutePath,
  skillPath: AbsolutePath,
): Promise<boolean> {
  // After a Restore that ended by itself nothing is left here, and the skill is closed.
  // (await fs.readdir(oldContent)) is string[].
  return match(await fs.readdir(oldContent))
    .with([], async () => true)
    .with([P._, ...P.array()], async () => {
      try {
        await moveIntoSkill(record, oldContent, skillPath)
        return true
      } catch (error) {
        console.warn('protection: could not put everything back', {
          record: record.id,
          message: extractErrorMessage(error),
        })
        return false
      }
    })
    .exhaustive()
}

/**
 * Copy folders of old content beside the versions when a file in them is kept nowhere
 * else. It is a part of a skill, so it is no version: it would push a whole one out.
 * An editor can hold an old file open and save while it is copied, so it looks again
 * after every copy.
 * @returns What is kept by now, for {@link deleteKeptTree}.
 * @throws When someone does not stop saving, so that the caller deletes nothing.
 */
async function rescueFiles(
  record: ProtectionRecord,
  candidates: readonly AbsolutePath[],
): Promise<ReadonlySet<FileDigest>> {
  for (let attempt = 0; attempt <= PROTECT_COPY_ATTEMPTS; attempt++) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- the second round only looks, unless someone saved.
    const folders = await listTaken(candidates)
    // Nothing to compare, so a backup that cannot be read is no reason to stop.
    if (folders.length === 0) return new Set()
    const kept = await collectKept(record)
    const unsaved: AbsolutePath[] = []
    for (const folder of folders) {
      // await holdsOnly(folder, kept) is boolean.
      match(await holdsOnly(folder, kept))
        .with(false, () => {
          unsaved.push(folder)
        })
        .with(true, () => undefined)
        .exhaustive()
    }
    if (unsaved.length === 0) return kept
    if (attempt === PROTECT_COPY_ATTEMPTS) break
    for (const folder of unsaved) await copyToRescued(record, folder)
  }
  throw new Error(CHANGED_DURING_COPY)
}

/** Digests of everything that the backups and the rescued copies hold. */
async function collectKept({
  recordFolder,
}: ProtectionRecord): Promise<ReadonlySet<FileDigest>> {
  const rescuedFolder = toAbsolutePath(join(recordFolder, RESCUED_FOLDER))
  const rescued = (await listRescued(rescuedFolder)).map((name) =>
    toAbsolutePath(join(rescuedFolder, name)),
  )
  // They count from here on, so they have to survive a power cut.
  // rescued is AbsolutePath[].
  await match(rescued)
    .with([P._, ...P.array()], async () => {
      await fsyncPathOrThrow(rescuedFolder)
      await fsyncPathOrThrow(recordFolder)
    })
    .with([], async () => undefined)
    .exhaustive()
  return collectKeptDigests(recordFolder, rescued)
}

/** The paths of a list at which something is. */
async function listTaken(
  paths: readonly AbsolutePath[],
): Promise<AbsolutePath[]> {
  const taken: AbsolutePath[] = []
  for (const path of paths) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- four names at most.
    // await isFree(path) is boolean.
    match(await isFree(path))
      .with(false, () => {
        taken.push(path)
      })
      .with(true, () => undefined)
      .exhaustive()
  }
  return taken
}

/** true when every file of a folder is in a copy. */
async function holdsOnly(
  folder: AbsolutePath,
  kept: ReadonlySet<FileDigest>,
): Promise<boolean> {
  return (await listFileDigests(folder)).every((digest) => kept.has(digest))
}

/** Copy one folder of old content to the rescued files, under a name of its own. */
async function copyToRescued(
  { recordFolder }: ProtectionRecord,
  folder: AbsolutePath,
): Promise<void> {
  const rescuedFolder = join(recordFolder, RESCUED_FOLDER)
  const name = `${Date.now()}-${randomUUID().slice(0, 8)}`
  // The name starts with a dot until the copy is proven, so no part of one counts.
  const unproven = toAbsolutePath(join(rescuedFolder, `.${name}`))
  await fs.mkdir(rescuedFolder, { recursive: true, mode: PRIVATE_FOLDER_MODE })
  try {
    await copyTree(folder, unproven, () => PRIVATE_FOLDER_MODE)
    await flushTree(unproven)
    if ((await fingerprintTree(unproven)) !== (await fingerprintTree(folder))) {
      throw new Error(CHANGED_DURING_COPY)
    }
    await fs.rename(unproven, join(rescuedFolder, name))
  } catch (error) {
    // The first error is the one to report, also when the clean-up fails.
    await fs
      .rm(unproven, { recursive: true, force: true })
      .catch(() => undefined)
    throw error
  }
}

/**
 * Delete folders one after the other. The order counts, so it stops at the first one
 * that holds a file which is in no copy.
 * @returns false when it stopped.
 */
async function deleteKeptFolders(
  { unfinishedRestore }: ProtectionRecord,
  folders: readonly AbsolutePath[],
  kept: ReadonlySet<FileDigest>,
): Promise<boolean> {
  for (const folder of folders) {
    // Asked one by one, because a folder can come in while another one is deleted.
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- in this order only.
    if (await isFree(folder)) continue
    const isMark =
      unfinishedRestore !== null && basename(folder) === CHECKED_CONTENT
    const isGone = await deleteKeptTree(folder, kept, { keepsRoot: isMark })
    if (!isGone) return false
  }
  return true
}

/**
 * Delete folders of old content, after a copy of what is kept nowhere else. It deletes
 * only files that it compared right before, so whatever comes in meanwhile stays, and
 * the next round keeps it.
 * @throws When someone does not stop saving. Then the rest is still there.
 */
async function deleteOldContent(
  record: ProtectionRecord,
  folders: readonly AbsolutePath[],
): Promise<void> {
  for (let attempt = 0; attempt < PROTECT_COPY_ATTEMPTS; attempt++) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one round, unless something came in.
    const kept = await rescueFiles(record, folders)
    if (await deleteKeptFolders(record, folders, kept)) return
  }
  throw new Error(CHANGED_DURING_COPY)
}

/**
 * Go on with a Restore that was stopped halfway. Repair, Unprotect and a second
 * Protect call it, so none of them takes half of the files for the skill.
 * @returns false when there is nothing to finish, or no version is usable any more.
 * @throws When only the picked version is damaged, so the user can pick another one.
 */
async function finishRestore(
  record: ProtectionRecord,
  path: AbsolutePath,
): Promise<boolean> {
  if (record.unfinishedRestore === null) return false
  const versionId = toBackupVersionId(record.unfinishedRestore)
  // inspectVersion() is 'missing' | 'ok' | 'damaged'.
  return match(await inspectVersion(record.recordFolder, versionId))
    .with('missing', 'damaged', async () => {
      for (const { id } of await listVersions(record.recordFolder)) {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- stops at the first version that works.
        if ((await inspectVersion(record.recordFolder, id)) === 'ok') {
          throw new Error(
            'The restore did not finish, and its version was damaged since. Pick another version and restore it first.',
          )
        }
      }
      return false
    })
    .with('ok', async () => {
      await restoreInPlace(record, path, versionId)
      return true
    })
    .exhaustive()
}

/** Name of the folder in which Restore works. The scan skips names with a dot. */
function getWorkFolderName(id: ProtectionRecordId): string {
  return `.restore-${id}`
}

/** Path of the folder in which Restore works, beside the skill. */
function getWorkFolder(
  parent: AbsolutePath,
  id: ProtectionRecordId,
): AbsolutePath {
  return toAbsolutePath(join(parent, getWorkFolderName(id)))
}

/**
 * Restore a missing folder. The copy is built under a hidden name, and its
 * identity is recorded before it gets the real name, so the app recognizes it
 * from the first moment on.
 */
async function restoreMissing(
  record: ProtectionRecord,
  versionId: BackupVersionId,
): Promise<void> {
  const parent = await readCurrentParent(record)
  const path = toAbsolutePath(join(parent, record.folderName))
  const occupant = await fs.lstat(path).catch((error: unknown) => {
    if (errorCode(error) === 'ENOENT' || errorCode(error) === 'ENOTDIR') {
      return null
    }
    throw error
  })
  // occupant is Stats | null.
  return match(occupant)
    .with(P.nonNullable, async () => {
      throw new Error(
        `Another folder is at ${join(record.scannedParent, record.folderName)}. Protect that one to go on with these backups, or move it away and restore.`,
      )
    })
    .with(null, async () => {
      const workFolder = getWorkFolder(parent, record.id)
      await fs.mkdir(parent, { recursive: true })
      await clearWorkFolder(record, workFolder)
      const restored: ProtectionRecord = {
        ...record,
        folderModes: await getRestoredModes(record, versionId),
      }
      const newContent = await buildNewContent(restored, versionId, workFolder)
      const { stats, ...identity } = await readFolderIdentity(newContent)
      await writeRecord({
        ...restored,
        ...identity,
        realParent: parent,
        unfinishedRestore: null,
      })
      await fs.rename(newContent, path)
      // Links before the lock: a stop in between has to show Needs repair, not Protected.
      await recreateAgentLinks(restored.agentLinks, path)
      await removeWriteBits(path)
      await assertHoldsVersion(record, path, versionId)
      // The skill is whole by now, and the next launch deletes what is left here.
      await removeWorkFolder(workFolder).catch(() => undefined)
    })
    .exhaustive()
}

/**
 * Finish at launch what a crash cut off: record and version deletes, half copies,
 * and folders that a Restore was still building. No state depends on it.
 * @returns Promise that resolves once the leftovers are gone.
 * @example void finishInterruptedWork()
 */
export async function finishInterruptedWork(): Promise<void> {
  return runInProtectionQueue(async () => {
    try {
      await removeUnfinishedRecords()
      for (const record of (await readRecords()).records) {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- launch-only sweep over a few records.
        await removeLeftovers(record)
      }
    } catch (error) {
      console.warn('protection: could not clean up', extractErrorMessage(error))
    }
  })
}

/** Delete what a stop left for one record. An error must not keep the others. */
async function removeLeftovers(record: ProtectionRecord): Promise<void> {
  try {
    await removeUnfinishedVersions(record.recordFolder)
    const place = await locateFolder(record)
    const parents = [record.realParent, await readCurrentParent(record)]
    for (const parent of new Set(parents)) {
      const workFolder = getWorkFolder(parent, record.id)
      // It tells Repair that the skill holds a mix, also when the skill cannot be
      // seen right now.
      if (await holdsMix(record, workFolder)) continue
      // The skill can come back, and then the content goes back into it.
      if (record.unfinishedRestore !== null && place.kind !== 'found') continue
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one parent, or two after the skills folder moved.
      await discardWorkFolder(
        record,
        workFolder,
        // place.kind is 'found' | 'missing' | 'unreadable'.
        match(place)
          .with({ kind: 'found' }, (place) => place.path)
          .with({ kind: 'missing' }, { kind: 'unreadable' }, () => null)
          .exhaustive(),
      )
    }
  } catch (error) {
    // Leftovers cost space and nothing else, so launch goes on.
    console.warn('protection: could not clean up', {
      record: record.id,
      message: extractErrorMessage(error),
    })
  }
}

/**
 * Give a copied skill folders that can change. A copy keeps the modes of its
 * source, so the copy of a protected skill could not be changed or deleted. Copy
 * to Agents calls it for every folder it created.
 * @param source - Folder that was copied.
 * @param copy - New folder.
 * @returns Promise that resolves once the copy is a normal folder.
 * @example await openCopiedFolder(sourcePath, destPath)
 */
export async function openCopiedFolder(
  source: AbsolutePath,
  copy: AbsolutePath,
): Promise<void> {
  // The copy is done by now. A record that cannot be read must not turn it into a
  // failure, and then the modes of the copy alone decide.
  const record = await readActiveRecords()
    .then(async (records) => matchRecord(source, records))
    .catch(() => null)
  // The copy has the modes that the source had while it was read. A right that the
  // user took from other accounts since Protect stays taken.
  const folderModes = collectFolderModes(
    record?.folderModes ?? {},
    await readTree(copy),
  )
  await restoreFolderModes(copy, folderModes)
}
