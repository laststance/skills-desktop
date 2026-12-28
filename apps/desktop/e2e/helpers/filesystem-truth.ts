import { constants as fsConstants } from 'node:fs'
import {
  access,
  lstat,
  readdir,
  readFile,
  readlink,
  stat,
} from 'node:fs/promises'
import { join } from 'node:path'

/** What `lstat` says one directory entry is, without following a link. */
type EntryKind = 'directory' | 'symlink' | 'file' | 'other'

interface ProtectedEntry {
  name: string
  kind: EntryKind
  target: string | null
}

export interface ProtectedDirectorySnapshot {
  status: 'missing' | 'present'
  entries: ProtectedEntry[]
}

/**
 * Classify one filesystem entry without following a symlink.
 * Exists because deletion and ownership checks must distinguish a real directory
 * from a link before deciding what the app is allowed to remove.
 * @param path - Absolute path to inspect.
 * @returns Entry kind or `null` when the directory entry itself is absent.
 * @example await entryKind('/tmp/skill') // => 'directory'
 */
export async function entryKind(path: string): Promise<EntryKind | null> {
  try {
    const stats = await lstat(path)
    if (stats.isSymbolicLink()) return 'symlink'
    if (stats.isDirectory()) return 'directory'
    if (stats.isFile()) return 'file'
    return 'other'
  } catch (error) {
    if (isMissingPathError(error)) return null
    throw error
  }
}

/**
 * Snapshot the visible top-level entries of a protected skill directory.
 * Exists to make accidental writes to live Claude/Cursor working sets observable
 * without copying user content or relying on production scanner code.
 * @param dir - Absolute skills directory to inspect.
 * @returns Sorted entry names, kinds, and symlink targets, or a missing marker.
 * @example await snapshotProtectedDirectory('/home/user/.claude/skills')
 */
export async function snapshotProtectedDirectory(
  dir: string,
): Promise<ProtectedDirectorySnapshot> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    const rows = await Promise.all(
      entries.map(async (entry) => {
        const path = join(dir, entry.name)
        let kind: EntryKind = 'other'
        if (entry.isSymbolicLink()) kind = 'symlink'
        else if (entry.isDirectory()) kind = 'directory'
        else if (entry.isFile()) kind = 'file'
        return {
          name: entry.name,
          kind,
          target: kind === 'symlink' ? await readlink(path) : null,
        }
      }),
    )
    rows.sort((a, b) => a.name.localeCompare(b.name))
    return { status: 'present', entries: rows }
  } catch (error) {
    if (isMissingPathError(error)) return { status: 'missing', entries: [] }
    throw error
  }
}

/**
 * Count source rows using the displayed-source contract, independently of the scanner.
 * Exists as the oracle for the real-filesystem lane: non-hidden directories and
 * symlinks count when their `SKILL.md` probe is valid or unreadable, while a
 * proven absence does not count.
 * @param sourceDir - Canonical `~/.agents/skills` directory.
 * @returns Number of rows the source card should report.
 * @example await countSourceSkillDirs('/home/user/.agents/skills')
 */
export async function countSourceSkillDirs(sourceDir: string): Promise<number> {
  const entries = await readdir(sourceDir, { withFileTypes: true })
  const probes = await Promise.all(
    entries
      .filter(
        (entry) =>
          !entry.name.startsWith('.') &&
          (entry.isDirectory() || entry.isSymbolicLink()),
      )
      .map(async (entry) => {
        try {
          const skillMd = await stat(join(sourceDir, entry.name, 'SKILL.md'))
          // A regular SKILL.md is a valid row.
          if (skillMd.isFile()) return true
          return false
        } catch (error) {
          // Missing means proven absent; every other error means the scanner
          // preserves an unreadable row, so the display count includes it.
          return !isMissingPathError(error)
        }
      }),
  )
  return probes.filter(Boolean).length
}

/**
 * Count valid symlinked skills in one agent directory.
 * Exists as the sidebar-count oracle; local directories are intentionally not
 * part of this linked count.
 * @param agentDir - Absolute agent skills directory.
 * @returns Number of symlinks whose target can currently be stat'ed.
 * @example await countValidSymlinks('/home/user/.config/goose/skills')
 */
export async function countValidSymlinks(agentDir: string): Promise<number> {
  const entries = await readdir(agentDir, { withFileTypes: true })
  const checks = await Promise.all(
    entries
      .filter((entry) => entry.isSymbolicLink())
      .map(async (entry) => {
        try {
          await access(join(agentDir, entry.name), fsConstants.F_OK)
          return true
        } catch {
          return false
        }
      }),
  )
  return checks.filter(Boolean).length
}

/**
 * Read and parse a skills lock file when present.
 * Exists so tests can compare semantic state rather than byte formatting.
 * @param lockPath - Absolute `.skill-lock.json` path.
 * @returns Parsed JSON, or `null` when the file does not exist.
 * @throws When the file exists but cannot be read or parsed.
 * @example await readSkillLock('/home/user/.agents/.skill-lock.json')
 */
export async function readSkillLock(lockPath: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(lockPath, 'utf8'))
  } catch (error) {
    if (isMissingPathError(error)) return null
    throw error
  }
}

/**
 * List app-trash entries belonging to one skill.
 * @param trashDir - Absolute `.agents/.trash` path.
 * @param skillName - Skill name embedded in tombstone directory names.
 * @returns Matching entry names sorted for deterministic assertions.
 * @example await trashEntriesForSkill('/home/user/.agents/.trash', 'azure-ai')
 */
export async function trashEntriesForSkill(
  trashDir: string,
  skillName: string,
): Promise<string[]> {
  try {
    return (await readdir(trashDir))
      .filter((entry) => entry.includes(`-${skillName}-`))
      .sort()
  } catch (error) {
    if (isMissingPathError(error)) return []
    throw error
  }
}

/**
 * Detect the two filesystem errors that prove a path cannot exist.
 * @param error - Unknown exception from a filesystem API.
 * @returns True for ENOENT or ENOTDIR only; permission and I/O errors remain failures.
 * @example isMissingPathError(error)
 */
function isMissingPathError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    ((error as { code?: string }).code === 'ENOENT' ||
      (error as { code?: string }).code === 'ENOTDIR')
  )
}
