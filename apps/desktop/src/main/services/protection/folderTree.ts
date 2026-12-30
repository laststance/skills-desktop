import { createHash } from 'node:crypto'
import { constants, createReadStream, type Dirent, type Stats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { basename, join } from 'node:path'

import { match, P } from 'ts-pattern'
import { z } from 'zod'

import {
  toContentDigest,
  toFileDigest,
  toFolderFingerprint,
} from '@/main/services/protection/digests'
import type {
  FileDigest,
  ContentDigest,
  FolderFingerprint,
} from '@/main/services/protection/digests'
import { errorCode } from '@/main/utils/errorCode'
import { fsyncPathOrThrow } from '@/main/utils/fsyncPath'
import { toAbsolutePath, toPosixRelativePath } from '@/shared/types'
import type { AbsolutePath, PosixRelativePath } from '@/shared/types'

import { ProtectRefusal } from './protectRefusal'

/** Permission bits of a mode, without the file type. */
const PERMISSION_BITS = 0o7777
/** Write bits of owner, group and others. */
const WRITE_BITS = 0o222
/** Write bit of the owner. */
const OWNER_WRITE_BIT = 0o200
/** Owner bits a folder needs before its content can change. */
const OWNER_BITS = 0o700
const OWNER_READ_BITS = 0o500
/** Any of these makes a file executable. */
const EXECUTE_BITS = 0o111
/** Finder rewrites this file by itself, so a change in it is not an edit. */
export const FINDER_METADATA_FILE = '.DS_Store'

/** One entry of a skill folder, read without following links. */
export interface TreeEntry {
  /** Path inside the skill folder; `''` is the folder itself. */
  relativePath: PosixRelativePath
  kind: 'folder' | 'file' | 'link'
  /** Permission bits only. */
  mode: number
  /** File size in bytes; 0 for folders and links. */
  size: number
}

/** Folder modes to put back, by path inside the skill folder. */
export type FolderModes = Readonly<Record<string, number>>

/**
 * Schema for folder modes in `record.json` and `version.json`. `z.record` drops the
 * name `__proto__`, and then that folder would get wider rights back.
 */
export const folderModesSchema = z.custom<FolderModes>(
  (value) =>
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((mode) => Number.isInteger(mode) && mode >= 0),
  'Not a list of folder modes.',
)

/**
 * List a skill folder and everything in it, parents before their content.
 * Links are listed and never followed, so nothing outside the folder is read or
 * changed. Protect, the check, backups and Restore all start from this list.
 * @param root - Real folder to read.
 * @returns Entries in a fixed order, the folder itself first.
 * @throws When a folder cannot be read, or an entry is a socket, pipe or device.
 * @example await readTree('/Users/me/.agents/skills/rex')
 * // => [{ relativePath: '', kind: 'folder', mode: 0o755, size: 0 }, { relativePath: 'SKILL.md', kind: 'file', mode: 0o644, size: 812 }]
 */
export async function readTree(root: AbsolutePath): Promise<TreeEntry[]> {
  const rootStats = await assertFolder(root)
  const entries: TreeEntry[] = [
    {
      relativePath: toPosixRelativePath(''),
      kind: 'folder',
      mode: rootStats.mode & PERMISSION_BITS,
      size: 0,
    },
  ]
  // Grows while it is walked: each folder adds its own content behind itself.
  for (const entry of entries) {
    if (entry.kind !== 'folder') continue
    // A program can have put a link there since it was listed.
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- a skill holds few files; one folder at a time keeps the order fixed and the open files few.
    await assertFolder(toAbsolutePath(join(root, entry.relativePath)))
    const names = await fs.readdir(join(root, entry.relativePath))
    for (const name of names.sort()) {
      const relativePath = toPosixRelativePath(join(entry.relativePath, name))
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- same bounded walk as above.
      const stats = await fs.lstat(join(root, relativePath))
      const kind = getEntryKind(stats)
      if (kind === null) {
        throw new ProtectRefusal(
          `${relativePath} is not a file, folder or link.`,
        )
      }
      entries.push({
        relativePath,
        kind,
        mode: stats.mode & PERMISSION_BITS,
        // kind is 'folder' | 'file' | 'link'.
        size: match(kind)
          .with('file', () => stats.size)
          .with('folder', 'link', () => 0)
          .exhaustive(),
      })
    }
  }
  return entries
}

/**
 * Refuse a path that is no real folder, right before something reads or changes it.
 * @returns Its stats.
 */
async function assertFolder(path: AbsolutePath): Promise<Stats> {
  const stats = await fs.lstat(path)
  if (!stats.isDirectory()) throw new Error(`${path} is not a folder.`)
  return stats
}

/** Kind of one entry; null for a socket, pipe or device, which cannot be copied. */
function getEntryKind(stats: Stats): TreeEntry['kind'] | null {
  if (stats.isSymbolicLink()) return 'link'
  if (stats.isDirectory()) return 'folder'
  return stats.isFile() ? 'file' : null
}

/** Read what a fingerprint covers of one entry: file bytes, or where a link leads. */
async function digestEntry(
  path: AbsolutePath,
  kind: TreeEntry['kind'],
): Promise<ContentDigest> {
  // kind is 'folder' | 'file' | 'link'.
  return match(kind)
    .with('folder', async () => toContentDigest(''))
    .with('link', async () => toContentDigest(await fs.readlink(path)))
    .with('file', async () => {
      const hash = createHash('sha256')
      // In pieces, so a file that grew far past the limit needs no memory of its size.
      for await (const chunk of createReadStream(path)) hash.update(chunk)
      return toContentDigest(hash.digest('hex'))
    })
    .exhaustive()
}

/**
 * Fingerprint what the user wrote: paths, file bytes, link targets and whether a
 * file is executable. Folder modes are left out because Protect changes them.
 * Backups use it to tell versions apart and to prove that a copy is complete.
 * @param root - Real folder to read.
 * @returns SHA-256 in hex.
 * @example await fingerprintTree('/Users/me/.agents/skills/rex') // => 'a3f1…'
 */
export async function fingerprintTree(
  root: AbsolutePath,
): Promise<FolderFingerprint> {
  const hash = createHash('sha256')
  for (const { relativePath, kind, mode } of await readTree(root)) {
    if (basename(relativePath) === FINDER_METADATA_FILE) continue
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- the hash needs the entries in order, and one open file at a time is enough for a skill.
    const content = await digestEntry(
      toAbsolutePath(join(root, relativePath)),
      kind,
    )
    const isExecutable = kind === 'file' && (mode & EXECUTE_BITS) !== 0
    hash.update(JSON.stringify([relativePath, kind, isExecutable, content]))
  }
  return toFolderFingerprint(hash.digest('hex'))
}

/**
 * Copy a skill folder. Files are always created new, so a file that is linked
 * to another place by a hard link is never written through.
 * @param from - Folder to read.
 * @param to - Folder to fill. It may exist, but none of the files may.
 * @param folderMode - Mode for each copied folder. It must keep the owner's write bit.
 * @returns Promise that resolves once everything is copied.
 * @throws When a file is already there, or a read or write fails.
 * @example await copyTree(skillPath, versionFilesPath, () => 0o700)
 */
export async function copyTree(
  from: AbsolutePath,
  to: AbsolutePath,
  folderMode: (relativePath: PosixRelativePath) => number,
): Promise<void> {
  for (const { relativePath, kind } of await readTree(from)) {
    const source = join(from, relativePath)
    const target = join(to, relativePath)
    // kind is 'folder' | 'file' | 'link'.
    await match(kind)
      .with('folder', async () => {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- parents must exist before their content.
        await fs.mkdir(target, { recursive: true })
        // `mkdir` applies the umask and keeps an existing folder as it is.
        await fs.chmod(target, folderMode(relativePath))
      })
      .with('link', async () => {
        await fs.symlink(await fs.readlink(source), target)
      })
      .with('file', async () => {
        await fs.copyFile(source, target, constants.COPYFILE_EXCL)
      })
      .exhaustive()
  }
}

/**
 * Flush every file and folder of a copied tree. A version counts as complete once its
 * `version.json` is on the disk, so its files must be there before.
 * @param root - Copy to flush.
 * @returns Promise that resolves once the files survive a power cut.
 * @example await flushTree(versionFilesPath)
 */
export async function flushTree(root: AbsolutePath): Promise<void> {
  for (const { relativePath, kind } of await readTree(root)) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one open file at a time; it runs only for a new version.
    // A link has no content of its own: the folder around it holds it.
    // kind is 'folder' | 'file' | 'link'.
    await match(kind)
      .with('folder', 'file', async () => {
        await fsyncPathOrThrow(toAbsolutePath(join(root, relativePath)))
      })
      .with('link', async () => undefined)
      .exhaustive()
  }
}

/**
 * Describe every file and link of a tree by its path and content, so that two trees
 * can be compared file by file. {@link fingerprintTree} only compares whole trees.
 * @param root - Real folder to read.
 * @returns One text for each file or link; equal texts mean equal files.
 * @example const kept = new Set(await listFileDigests(versionFilesPath))
 */
export async function listFileDigests(
  root: AbsolutePath,
): Promise<FileDigest[]> {
  const digests: FileDigest[] = []
  for (const entry of await readTree(root)) {
    if (entry.kind === 'folder' || isFinderMetadata(entry)) continue
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one open file at a time is enough for a skill.
    digests.push(await describeFile(root, entry))
  }
  return digests
}

/** Finder writes this file by itself, so it is nothing the user can lose. */
function isFinderMetadata({ relativePath }: TreeEntry): boolean {
  return basename(relativePath) === FINDER_METADATA_FILE
}

/** Path, kind, content and executable bit of one file or link as a text. */
async function describeFile(
  root: AbsolutePath,
  { relativePath, kind, mode }: TreeEntry,
): Promise<FileDigest> {
  const content = await digestEntry(
    toAbsolutePath(join(root, relativePath)),
    kind,
  )
  const isExecutable = kind === 'file' && (mode & EXECUTE_BITS) !== 0
  return toFileDigest(
    JSON.stringify([relativePath, kind, isExecutable, content]),
  )
}

/**
 * Delete a folder of old content file by file, each one right after it was compared.
 * Restore calls it instead of a recursive delete, which also takes what came in since
 * the last look.
 * @param root - Folder to delete.
 * @param kept - Result of {@link listFileDigests} for all copies.
 * @param options - `keepsRoot` empties the folder and leaves it there.
 * @returns false when it stopped at a file that is in no copy, which stays.
 * @throws When there is no folder at the path, or it cannot be read.
 * @example await deleteKeptTree(oldContent, new Set(await listFileDigests(copy)))
 */
export async function deleteKeptTree(
  root: AbsolutePath,
  kept: ReadonlySet<FileDigest>,
  options: { keepsRoot: boolean } = { keepsRoot: false },
): Promise<boolean> {
  // Backwards, so that the content comes before the folder around it.
  for (const entry of (await readTree(root)).reverse()) {
    const path = toAbsolutePath(join(root, entry.relativePath))
    if (entry.relativePath === '' && options.keepsRoot) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- the last entry.
      return (await fs.readdir(root)).length === 0
    }
    if (entry.kind === 'folder') {
      if (!(await removeEmptyFolder(path))) return false
      continue
    }
    const isKept =
      isFinderMetadata(entry) || kept.has(await describeFile(root, entry))
    if (!isKept) return false
    await fs.unlink(path)
  }
  return true
}

/**
 * Remove a folder only when nothing is in it.
 * @param path - Folder to remove.
 * @returns false when it holds something, and then it stays.
 * @example await removeEmptyFolder(workFolder)
 */
export async function removeEmptyFolder(path: AbsolutePath): Promise<boolean> {
  try {
    await fs.rmdir(path)
    return true
  } catch (error) {
    if (errorCode(error) === 'ENOTEMPTY') return false
    throw error
  }
}

/**
 * Tell whether a folder can still be deleted, because it or a folder inside it
 * has a write bit. The check calls it to choose between Protected and Needs repair.
 * @param entries - Result of {@link readTree}.
 * @returns true when at least one folder has a write bit.
 * @example hasWritableFolder(await readTree(skillPath))
 */
export function hasWritableFolder(entries: readonly TreeEntry[]): boolean {
  return entries.some(
    ({ kind, mode }) => kind === 'folder' && (mode & WRITE_BITS) !== 0,
  )
}

/**
 * Record the mode every folder gets back from Unprotect. A folder that can be
 * written has the mode its owner chose, so that one wins. A folder without write
 * bits was closed by Protect, so its recorded mode stays, minus the rights that the
 * user took from other accounts since.
 * @param known - Modes recorded so far. Folders that are gone keep theirs, because a backup can bring them back.
 * @param entries - Result of {@link readTree}.
 * @returns Modes for all folders, always with the owner's bits.
 * @example collectFolderModes({}, await readTree(skillPath)) // => { '': 0o755, scripts: 0o755 }
 */
export function collectFolderModes(
  known: FolderModes,
  entries: readonly TreeEntry[],
): Record<PosixRelativePath, number> {
  // A Map, because an object drops an assignment to the name `__proto__`.
  const modes = new Map(Object.entries(known))
  for (const { relativePath, kind, mode } of entries) {
    if (kind !== 'folder') continue
    const isWritable = (mode & OWNER_WRITE_BIT) !== 0
    const recorded = modes.get(relativePath)
    modes.set(
      relativePath,
      // isWritable is boolean, recorded is number | undefined.
      match([isWritable, recorded])
        .with([true, P._], [false, undefined], () => mode | OWNER_BITS)
        .with(
          [false, P.nonNullable],
          ([, recorded]) => (recorded & (mode | WRITE_BITS)) | OWNER_BITS,
        )
        .exhaustive(),
    )
  }
  return Object.fromEntries(modes)
}

/**
 * Find a folder that macOS still lets the user change. Write bits are not all: an
 * access control list, as Finder writes one for `Read & Write`, can allow what the
 * mode forbids. The check uses it for `Protected`, and Protect to prove its own
 * work. A list that allows deletion and nothing else goes unseen: Node cannot read
 * access control lists.
 * @param root - Skill folder.
 * @param entries - Result of {@link readTree}.
 * @returns Path inside the skill (`''` for the skill folder), or null when nothing can change.
 * @example await findChangeableFolder(skillPath, await readTree(skillPath)) // => null
 */
export async function findChangeableFolder(
  root: AbsolutePath,
  entries: readonly TreeEntry[],
): Promise<PosixRelativePath | null> {
  for (const { relativePath, kind } of entries) {
    if (kind !== 'folder') continue
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- stops at the first folder that can change.
      await fs.access(join(root, relativePath), constants.W_OK)
      return relativePath
    } catch {
      // Refused, as it should be.
    }
  }
  return null
}

/**
 * Take the write bits from a skill folder and every folder in it. Then nothing
 * in it can be deleted, added or renamed, and the files can still be edited.
 * @param root - Real folder to protect.
 * @returns Promise that resolves once no folder can change.
 * @throws ProtectRefusal when an access control list still allows changes.
 * @example await removeWriteBits('/Users/me/.agents/skills/rex')
 */
export async function removeWriteBits(root: AbsolutePath): Promise<void> {
  for (const { relativePath, kind, mode } of await readTree(root)) {
    if (kind !== 'folder') continue
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- a handful of folders; in order, so an error names the first one that failed.
    await fs.chmod(join(root, relativePath), mode & ~WRITE_BITS)
  }
  // findChangeableFolder() is PosixRelativePath | null.
  return match(await findChangeableFolder(root, await readTree(root)))
    .with(P.nonNullable, () => {
      throw new ProtectRefusal(
        'An access control list (ACL) still allows changes in this folder. Remove it, then try again.',
      )
    })
    .with(null, () => undefined)
    .exhaustive()
}

/**
 * Combine the folder modes of today with those of a saved version. Restore uses it:
 * files that were in a private folder must not become readable for other accounts,
 * because the folder was opened up after they were gone.
 * @param now - Recorded modes of the folder.
 * @param then - Modes when the version was saved.
 * @returns For each folder what both allow; the owner keeps every right.
 * @example narrowFolderModes({ '': 0o755 }, { '': 0o700, docs: 0o755 }) // => { '': 0o700, docs: 0o755 }
 */
export function narrowFolderModes(
  now: FolderModes,
  then: FolderModes,
): Record<PosixRelativePath, number> {
  const narrowed = new Map(Object.entries(now))
  for (const [relativePath, mode] of Object.entries(then)) {
    const current = narrowed.get(relativePath) ?? mode
    narrowed.set(relativePath, (current & mode) | OWNER_BITS)
  }
  return Object.fromEntries(narrowed)
}

/**
 * Give the owner the right to read every folder of a skill. Someone can take it away
 * with `chmod 000`, and then nothing could list the folders to put their modes
 * back. Repair, Restore and Unprotect call it. It adds no write bit.
 * @param root - Real folder.
 * @returns Promise that resolves once {@link readTree} can read the folder.
 * @example await makeReadable('/Users/me/.agents/skills/rex')
 */
export async function makeReadable(root: AbsolutePath): Promise<void> {
  const folders = [root]
  // Grows while it is walked: a folder has to be readable before its content is.
  for (const folder of folders) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- parents first, so the order matters.
    const mode = (await assertFolder(folder)).mode & PERMISSION_BITS
    if ((mode & OWNER_READ_BITS) !== OWNER_READ_BITS) {
      await fs.chmod(folder, mode | OWNER_READ_BITS)
    }
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      if (entry.isDirectory())
        folders.push(toAbsolutePath(join(folder, entry.name)))
    }
  }
}

/**
 * Give every folder of a skill its recorded mode back.
 * @param root - Real folder to open up.
 * @param modes - Recorded modes. A folder without one gets the owner's write bit.
 * @returns Promise that resolves once every folder can change again.
 * @example await restoreFolderModes(skillPath, record.folderModes)
 */
export async function restoreFolderModes(
  root: AbsolutePath,
  modes: FolderModes,
): Promise<void> {
  await makeReadable(root)
  for (const { relativePath, kind, mode } of await readTree(root)) {
    if (kind !== 'folder') continue
    const recorded = Object.hasOwn(modes, relativePath)
      ? modes[relativePath]
      : mode
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- same bounded, ordered walk as in removeWriteBits.
    await fs.chmod(join(root, relativePath), recorded | OWNER_BITS)
  }
}

/**
 * Move everything out of a folder into an empty one on the same volume. Restore uses
 * it for the old content of a skill. A move never follows a link in the folder, and a
 * stop leaves only whole files.
 * @param from - Folder to empty.
 * @param to - Empty folder that no other program knows.
 * @returns Promise that resolves once everything was moved.
 * @example await moveOut(skillPath, join(workFolder, 'old'))
 */
export async function moveOut(
  from: AbsolutePath,
  to: AbsolutePath,
): Promise<void> {
  for (const name of await fs.readdir(from)) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- a handful of names; one at a time, so an error leaves a known state.
    await fs.rename(join(from, name), join(to, name))
  }
}

/**
 * Move everything into a folder in which another program can make a file at any
 * moment. A name that is taken stays as it is, and macOS checks that in the same step.
 * @param from - Folder to empty.
 * @param to - Skill folder.
 * @returns Promise that resolves once everything was moved.
 * @throws The first error, after all other names were tried. What failed is still in `from`.
 * @example await moveIn(join(workFolder, 'new'), skillPath)
 */
export async function moveIn(
  from: AbsolutePath,
  to: AbsolutePath,
): Promise<void> {
  const errors: unknown[] = []
  for (const entry of await fs.readdir(from, { withFileTypes: true })) {
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- as in moveOut.
      await moveEntryIn(
        entry,
        toAbsolutePath(join(from, entry.name)),
        toAbsolutePath(join(to, entry.name)),
      )
    } catch (error) {
      errors.push(error)
    }
  }
  // errors is unknown[].
  return match(errors)
    .with([P._, ...P.array()], () => {
      throw errors[0]
    })
    .with([], () => undefined)
    .exhaustive()
}

/** Answers of a volume that has no hard links. */
const NO_HARD_LINK_CODES = new Set(['ENOTSUP', 'EOPNOTSUPP', 'EPERM'])

/** Move one entry to a free name. `rename` would replace a file, `link` never does. */
async function moveEntryIn(
  entry: Dirent,
  source: AbsolutePath,
  target: AbsolutePath,
): Promise<void> {
  // Refuses a folder that has content. An empty one holds nothing to lose.
  if (entry.isDirectory()) return fs.rename(source, target)
  if (entry.isSymbolicLink()) {
    await fs.symlink(await fs.readlink(source), target)
    return fs.unlink(source)
  }
  try {
    await fs.link(source, target)
  } catch (error) {
    // Some volumes know no hard links. Then an empty file takes the name first, which
    // fails when it is taken, and the whole file replaces only that one.
    if (!NO_HARD_LINK_CODES.has(errorCode(error) ?? '')) throw error
    // Private, because the file that belongs there can be.
    await fs.writeFile(target, '', { flag: 'wx', mode: 0o600 })
    return fs.rename(source, target)
  }
  await fs.unlink(source)
}
