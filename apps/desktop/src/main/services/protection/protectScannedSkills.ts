import * as fs from 'node:fs/promises'
import { join } from 'node:path'

import { match, P } from 'ts-pattern'

import { scanSkills } from '@/main/services/skillScanner'
import { isMissingPathError } from '@/main/utils/errorCode'
import { extractErrorMessage } from '@/main/utils/errors'
import type {
  AdoptSavedProtectionItem,
  AdoptSavedProtectionResult,
  SavedProtectedSkill,
  ProtectFoldersResult,
} from '@/shared/protection'
import type { AbsolutePath, Skill, SkillName } from '@/shared/types'

import { readSkillsFolders } from './agentLinks'
import { collectSkillFolders } from './protectableFolders'
import { findReasonToLeaveAlone, protectFolder } from './protectionService'
import { ProtectRefusal } from './protectRefusal'

/**
 * Protect folders the user picked in the dialog. Scans again first, because only
 * the scan can tell a Local skill from a downloaded one, and the window's list can
 * be old.
 * @param paths - Folders as the scan reported them.
 * @returns One result per path, in the same order.
 * @example await protectScannedFolders(['/Users/me/.agents/skills/rex'])
 */
export async function protectScannedFolders(
  paths: readonly AbsolutePath[],
): Promise<ProtectFoldersResult> {
  const nameByFolder = new Map<AbsolutePath, SkillName>()
  for (const { name, protectableFolders = [] } of await scanSkills()) {
    for (const folder of protectableFolders) nameByFolder.set(folder, name)
  }
  const items: ProtectFoldersResult['items'] = []
  for (const path of paths) {
    const skillName = nameByFolder.get(path)
    const failure = skillName
      ? // react-doctor-disable-next-line react-doctor/async-await-in-loop -- the protection queue runs them one by one anyway.
        await tryToProtect(path, skillName)
      : {
          reason:
            'Only a Local skill with its own folder and SKILL.md can be protected.',
        }
    items.push(
      // failure is ProtectFailure | null.
      match(failure)
        .with(P.nonNullable, (failure) => ({ path, error: failure.reason }))
        .with(null, () => ({ path }))
        .exhaustive(),
    )
  }
  return { items }
}

/** Why a folder could not be protected. */
interface ProtectFailure {
  reason: string
  /** true for an error that can pass, such as a full disk. */
  canPass?: boolean
}

/** Protect one folder and turn an error into its reason. */
async function tryToProtect(
  path: AbsolutePath,
  skillName: SkillName,
): Promise<ProtectFailure | null> {
  try {
    await protectFolder({ path, skillName })
    return null
  } catch (error) {
    return {
      reason: extractErrorMessage(error),
      canPass: !(error instanceof ProtectRefusal),
    }
  }
}

/**
 * Take over the names that older versions kept as protected. Those versions only
 * blocked buttons, so nothing on the disk was protected yet. Can run again after a
 * crash: a folder that is protected already stays protected.
 * @param saved - Saved skills.
 * @returns What became of each one. The renderer forgets every name but `waiting`.
 * @example await adoptSavedProtection([{ name: 'rex', folder: { dev: 1, ino: 12345 } }, { name: 'yomiyasu' }])
 * // => { items: [{ name: 'rex', outcome: 'protected' }, { name: 'yomiyasu', outcome: 'downloaded' }] }
 */
export async function adoptSavedProtection(
  saved: readonly SavedProtectedSkill[],
): Promise<AdoptSavedProtectionResult> {
  const skills = await scanSkills()
  const { unreadable, scannedByReal } = await readSkillsFolders()
  const items: AdoptSavedProtectionItem[] = []
  for (const { name, folder } of saved) {
    const candidates = findSavedSkills(skills, { name, folder })
    // The scan leaves out a folder that cannot be read, and that may be this very skill.
    const isListIncomplete =
      unreadable.size > 0 ||
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- a handful of names, once per upgrade.
      (await hasUnreadableFolder([...scannedByReal.keys()], name))
    // candidates is Skill[].
    match(candidates)
      .with([], () => {
        items.push({
          name,
          // isListIncomplete is boolean.
          outcome: match(isListIncomplete)
            .with(true, () => 'waiting' as const)
            .with(false, () => 'not-found' as const)
            .exhaustive(),
        })
      })
      .with([P._, ...P.array()], () => undefined)
      .exhaustive()
    for (const skill of candidates) {
      const item = await adoptSkill(skill, isListIncomplete)
      items.push(
        skill.name === name ? item : { ...item, name, currentName: skill.name },
      )
    }
  }
  return { items }
}

/** true when a skills folder holds an entry with this name that cannot be read. */
async function hasUnreadableFolder(
  skillsFolders: readonly AbsolutePath[],
  name: SkillName,
): Promise<boolean> {
  for (const skillsFolder of skillsFolders) {
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one cheap lookup per agent.
      await fs.access(join(skillsFolder, name, 'SKILL.md'))
    } catch (error) {
      if (!isMissingPathError(error)) return true
    }
  }
  return false
}

/**
 * Find the rows a saved skill can be. Its folder counts first, because a renamed skill
 * can have left its name to another one. macOS can give a volume another device number
 * after a reboot. Then the name and a single folder with that inode number both count:
 * one skill too many is protected rather than one too few.
 */
function findSavedSkills(
  skills: readonly Skill[],
  { name, folder }: SavedProtectedSkill,
): Skill[] {
  const sameInode = skills.filter(
    ({ filesystemIdentity }) =>
      folder !== undefined && filesystemIdentity?.ino === folder.ino,
  )
  const exact = sameInode.find(
    ({ filesystemIdentity }) => filesystemIdentity?.dev === folder?.dev,
  )
  // exact is Skill | undefined.
  return match(exact)
    .with(P.nonNullable, (exact) => [exact])
    .with(undefined, () => {
      const byName = skills.filter((candidate) => candidate.name === name)
      return [
        ...new Set([...byName, ...(sameInode.length === 1 ? sameInode : [])]),
      ]
    })
    .exhaustive()
}

/** Protect one folder, unless a second try would take back a choice of the user. */
async function tryToAdopt(
  folder: AbsolutePath,
  name: SkillName,
): Promise<ProtectFailure | null> {
  try {
    const reason = await findReasonToLeaveAlone(folder)
    if (reason) return { reason }
  } catch (error) {
    return { reason: extractErrorMessage(error), canPass: true }
  }
  return tryToProtect(folder, name)
}

/**
 * Protect every folder of a saved skill, unless it can be downloaded again.
 * @param skill - Scanned row of the skill.
 * @param isListIncomplete - A skills folder could not be read, so the skill can have
 *   one more folder than the row says.
 */
async function adoptSkill(
  skill: Skill,
  isListIncomplete: boolean,
): Promise<AdoptSavedProtectionItem> {
  const { name } = skill
  if (skill.source) return { name, outcome: 'downloaded' }
  // Not `protectableFolders`: a skill whose source cannot be read has none, and
  // losing its protection would be the worse mistake.
  const outcomes: Array<ProtectFailure | null> = []
  const unreadableFolders: unknown[] = []
  for (const folder of await collectSkillFolders(skill, unreadableFolders)) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- the protection queue runs them one by one anyway.
    outcomes.push(await tryToAdopt(folder, name))
  }
  // Also when another folder is protected already: the name must stay until all are.
  if (
    isListIncomplete ||
    unreadableFolders.length > 0 ||
    outcomes.some((failure) => failure?.canPass)
  ) {
    return { name, outcome: 'waiting' }
  }
  if (outcomes.includes(null)) return { name, outcome: 'protected' }
  return {
    name,
    outcome: 'not-protectable',
    reason: outcomes.at(0)?.reason ?? 'It has no folder with its own SKILL.md.',
  }
}
