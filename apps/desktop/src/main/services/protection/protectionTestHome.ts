import { lstatSync, mkdtempSync, realpathSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { toAbsolutePath, type AbsolutePath } from '@/shared/types'

import { readTree } from './folderTree'

/** root ignores write bits, so nothing here can be proven when tests run as root. */
export const isRoot = process.getuid?.() === 0

/** Temporary HOME with the folders that the protection tests use. */
export interface ProtectionTestHome {
  home: string
  sourceDir: string
  cursorDir: string
  claudeDir: string
  userData: AbsolutePath
  storeDir: string
}

/**
 * Create the temporary HOME of one test file. Call it at module load, before the
 * `os` mocks are used, because the agent folders are fixed on first import.
 * @param prefix - Readable start of the folder name.
 * @returns Paths inside the new HOME; only the HOME itself exists.
 * @example const testHome = createProtectionTestHome('skills-protect-')
 */
export function createProtectionTestHome(prefix: string): ProtectionTestHome {
  // The real path, because macOS reaches its temporary folder through a link.
  const home = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  const userData = toAbsolutePath(join(home, 'userData'))
  return {
    home,
    sourceDir: join(home, '.agents', 'skills'),
    cursorDir: join(home, '.cursor', 'skills'),
    claudeDir: join(home, '.claude', 'skills'),
    userData,
    storeDir: join(userData, 'protected-skills'),
  }
}

/**
 * Empty the temporary HOME, also when it holds protected folders.
 * @param testHome - HOME of this test file.
 * @returns Promise that resolves once the HOME holds only empty skills folders.
 * @example beforeEach(async () => resetTestHome(testHome))
 */
export async function resetTestHome(
  testHome: ProtectionTestHome,
): Promise<void> {
  await removeTestHome(testHome)
  for (const folder of [
    testHome.sourceDir,
    testHome.cursorDir,
    testHome.claudeDir,
    testHome.userData,
  ]) {
    await fs.mkdir(folder, { recursive: true })
  }
}

/**
 * Delete the temporary HOME with everything in it.
 * @param testHome - HOME of this test file.
 * @example afterAll(async () => removeTestHome(testHome))
 */
export async function removeTestHome(
  testHome: Pick<ProtectionTestHome, 'home'>,
): Promise<void> {
  await deleteByForce(testHome.home)
}

/**
 * Write a skill folder with the given files.
 * @param folder - Skill folder to create.
 * @param files - File content by path inside the folder.
 * @returns The folder as the app would name it.
 * @example await writeSkill(join(sourceDir, 'rex'), { 'SKILL.md': '# Rex' })
 */
export async function writeSkill(
  folder: string,
  files: Record<string, string>,
): Promise<AbsolutePath> {
  for (const [relativePath, content] of Object.entries(files)) {
    const path = join(folder, relativePath)
    await fs.mkdir(dirname(path), { recursive: true })
    await fs.writeFile(path, content)
  }
  return toAbsolutePath(folder)
}

/**
 * Read a folder back as plain data, to compare whole skills in one assertion.
 * @param folder - Folder to read.
 * @returns File content and link targets by path. Folders end with a slash.
 * @example await readSkill(rex) // => { 'SKILL.md': '# Rex', 'scripts/': 'folder' }
 */
export async function readSkill(
  folder: AbsolutePath,
): Promise<Record<string, string>> {
  const content: Record<string, string> = {}
  for (const { relativePath, kind } of await readTree(folder)) {
    if (relativePath === '') continue
    const path = join(folder, relativePath)
    if (kind === 'folder') content[`${relativePath}/`] = 'folder'
    else if (kind === 'link') {
      content[relativePath] = `-> ${await fs.readlink(path)}`
    } else content[relativePath] = await fs.readFile(path, 'utf8')
  }
  return content
}

/**
 * Read the permission bits of a path in octal.
 * @param path - File or folder.
 * @example readMode(rex) // => '555'
 */
export function readMode(path: string): string {
  return (lstatSync(path).mode & 0o777).toString(8)
}

/**
 * Delete a folder the way a program does that changes the permissions first.
 * Protect does not stop this one; it is how a protected skill goes missing.
 * @param folder - Folder to delete, protected or not.
 * @returns Promise that resolves once the folder is gone.
 * @example await deleteByForce(rexPath)
 */
export async function deleteByForce(folder: string): Promise<void> {
  await openFolders(folder)
  await fs.rm(folder, { recursive: true, force: true })
}

/**
 * Give every folder below a path its owner bits back, like `chmod -R u+rwx`.
 * @param folder - Folder to start from. A missing one is fine.
 * @example await openFolders(rexPath)
 */
export async function openFolders(folder: string): Promise<void> {
  const stats = await fs.lstat(folder).catch(() => null)
  if (!stats?.isDirectory()) return
  await fs.chmod(folder, (stats.mode & 0o777) | 0o700)
  for (const name of await fs.readdir(folder)) {
    await openFolders(join(folder, name))
  }
}
