import * as fs from 'node:fs/promises'
import { join } from 'node:path'

import { match } from 'ts-pattern'

import { isMissingPathError } from '@/main/utils/errorCode'
import type { AbsolutePath, Skill } from '@/shared/types'

import { resolveParent } from './agentLinks'

/**
 * List the real folders of one row that have their own `SKILL.md`. The scan uses
 * it to decide which rows offer Protect, and the upgrade for saved names. Linked
 * folders and G-Stack skills, whose `SKILL.md` leads into another tree, are left out.
 * @param skill - Scanned row.
 * @param failures - Gets every error that can pass, such as a folder without read rights.
 * @returns Paths as the scan names them, one per real folder, the shared one first.
 * @example await collectSkillFolders(skill) // => ['/Users/me/.agents/skills/rex']
 */
export async function collectSkillFolders(
  skill: Pick<Skill, 'isSource' | 'path' | 'symlinks'>,
  failures: unknown[] = [],
): Promise<AbsolutePath[]> {
  const candidates = [
    // skill.isSource is boolean.
    ...match(skill.isSource)
      .with(true, () => [skill.path])
      .with(false, () => [])
      .exhaustive(),
    ...skill.symlinks
      .filter(({ isLocal }) => isLocal)
      .map(({ linkPath }) => linkPath),
  ]
  const folderByRealPath = new Map<string, AbsolutePath>()
  for (const path of candidates) {
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one or two folders per skill; in order, so the shared folder wins over its alias.
      const [realPath, folder, manifest] = await Promise.all([
        resolveParent(path),
        fs.lstat(path),
        fs.lstat(join(path, 'SKILL.md')),
      ])
      if (!folder.isDirectory() || !manifest.isFile()) continue
      if (!folderByRealPath.has(realPath)) folderByRealPath.set(realPath, path)
    } catch (error) {
      // Gone since the scan listed it, or unreadable: nothing to protect here.
      if (!isMissingPathError(error)) failures.push(error)
    }
  }
  return [...folderByRealPath.values()]
}
