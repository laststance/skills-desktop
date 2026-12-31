import * as fs from 'node:fs/promises'
import { join } from 'node:path'

import { match } from 'ts-pattern'

import { SOURCE_DIR } from '@/main/constants'
import { extractErrorMessage } from '@/main/utils/errors'
import {
  type AbsolutePath,
  type SkillName,
  toAbsolutePath,
  toSkillName,
} from '@/shared/types'

import { agentInstallDirs, formerAgentSkillsDirs } from './agentSkillsDirs'
import { readSkillLockForMutation, removeSkillFromLock } from './lockFile'
import type { SkillLockText } from './lockTypes'
import {
  DisplacedEntryError,
  sanitizeName,
  type SkillFolderName,
  toSkillFolderName,
  unlinkLinkTo,
} from './skillLayout'

/**
 * Removal for the skill manager — a global-scope-only port of the skills
 * CLI's `remove` command (v1.7.4). Project scope, eve subagents, and the
 * interactive picker are dropped, because this app has none of them. The one
 * deliberate upgrade over the CLI: per-item failures are reported in the
 * result instead of being logged while the process exits 0.
 *
 * Like the CLI, removal deletes whatever occupies the agent-side slot —
 * symlink, real directory, or file. Callers that run unattended (the lock
 * prune flow) are responsible for the real-directory guard upstream; the
 * manager implements the CLI's semantics faithfully and does not second-guess
 * them. Folders the CLI no longer installs into are the exception: there only links
 * to the removed skill go, because a real folder may be the agent's own copy.
 *
 * Internal to `skillManager/` — the public seam is `index.ts`.
 */

/** Per-item removal outcome. */
export interface SkillRemoveItem {
  /** The requested name as passed in — not the resolved lock key. */
  name: SkillName
  success: boolean
  /** UI-safe failure reason; absent on success. */
  userMessage?: string
  /** Raw error message for logs. */
  error?: string
}

/** Whole-operation removal outcome. */
export interface SkillRemoveOutcome {
  /** true when every requested name resolved and was removed. */
  success: boolean
  results: SkillRemoveItem[]
}

/**
 * Resolve one requested name to the removal targets it refers to, porting
 * the CLI's `resolveSkillsToRemove`: exact-sanitized match against canonical
 * folder names and lock keys first, then a match against the entry's
 * `source` field (so `owner/repo` removes everything installed from that
 * repo). Names are matched through {@link sanitizeName} because the lock is
 * keyed raw while users type the directory form.
 * @returns The resolved keys — possibly several for a source match, or
 *   empty when nothing matches.
 */
function resolveRemovalTargets(
  requested: SkillName,
  lockKeys: readonly SkillName[],
  folderNames: readonly SkillFolderName[],
  sourceByKey: Readonly<Record<SkillName, string | undefined>>,
): SkillName[] {
  const identityBySanitized = new Map<SkillFolderName, SkillName>()
  // Folder names feed identity first — same precedence as the CLI — so a
  // skill that exists on disk but never made it into the lock still removes.
  // Colliding sanitized identities overwrite here, but removal stays safe:
  // the canonical tree survives while any sibling row still claims it.
  for (const folder of folderNames)
    identityBySanitized.set(sanitizeName(folder), toSkillName(folder))
  for (const key of lockKeys) identityBySanitized.set(sanitizeName(key), key)
  // An exact raw lock key always wins over sanitized identity: two rows can
  // share one canonical directory, and the prune flow must remove the record
  // it actually named rather than whichever key claimed the map slot last.
  if (lockKeys.includes(requested)) return [requested]
  const direct = identityBySanitized.get(sanitizeName(requested))
  if (direct) return [direct]
  return lockKeys.filter((key) => sourceByKey[key] === requested)
}

/**
 * List canonical skill folder names for removal resolution — the CLI's
 * scan of `~/.agents/skills`. Hidden entries and non-directories are skipped.
 */
async function scanCanonicalFolderNames(): Promise<SkillFolderName[]> {
  let entries
  try {
    entries = await fs.readdir(SOURCE_DIR, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => toSkillFolderName(entry.name))
}

/**
 * Clear one skill out of every app-known agent folder. Called by
 * {@link removeSkills} before the shared source goes. A folder that refuses
 * cleanup is logged and skipped, matching the CLI: it never fails the removal.
 * @param sanitized - On-disk skill directory/link name.
 * @returns Promise that resolves once every folder was tried.
 * @throws DisplacedEntryError when a newer entry could not be put back.
 * @example await removeAgentSlots('old-skill')
 */
async function removeAgentSlots(sanitized: SkillFolderName): Promise<void> {
  const canonicalDir = toAbsolutePath(join(SOURCE_DIR, sanitized))
  const cleanups = [
    // Install folders: symlinks, copies, or files all go.
    ...agentInstallDirs().map((skillsDir) => ({
      path: toAbsolutePath(join(skillsDir, sanitized)),
      clean: async (path: AbsolutePath): Promise<void> =>
        fs.rm(path, { recursive: true, force: true }),
    })),
    // Folders the CLI no longer installs into: only a link an older install left,
    // which would dangle once the skill is gone.
    ...formerAgentSkillsDirs().map((skillsDir) => ({
      path: toAbsolutePath(join(skillsDir, sanitized)),
      clean: async (path: AbsolutePath): Promise<void> => {
        await unlinkLinkTo(canonicalDir, path)
      },
    })),
  ]
  for (const { path, clean } of cleanups) {
    try {
      await clean(path)
    } catch (error) {
      // The user's own file now has another name, so they must be told where.
      if (error instanceof DisplacedEntryError) throw error
      console.warn(
        `skillManager: could not remove ${path}: ${extractErrorMessage(error)}`,
      )
    }
  }
}

/**
 * Remove skills by name, cleaning every app-known agent directory, then the
 * canonical source, then the lock entry — in that order, so a failure mid-way
 * leaves the lock pointing at whatever still exists rather than the reverse.
 * Must run inside the caller's lock-write mutex: the lock update is a
 * read-modify-write.
 * @param names - Requested names: raw lock keys, sanitized directory names,
 *   or `owner/repo` source strings, matching the CLI's resolution rules.
 * @returns Per-item outcomes; never throws for expected filesystem failures.
 * @example await removeSkills(['old-skill'])
 */
/** Options threading the outer batch checkpoint into per-row lock commits. */
export interface SkillManagerRemoveOptions {
  onLockCommit?: (committedLockBytes: SkillLockText) => Promise<void>
}

export async function removeSkills(
  names: readonly SkillName[],
  options: SkillManagerRemoveOptions = {},
): Promise<SkillRemoveOutcome> {
  let lock
  try {
    // This read throws on a torn or corrupt lock, which the outer guard can still
    // repair. Reading it as empty would report every installed row as gone.
    lock = await readSkillLockForMutation()
  } catch (error) {
    const message = extractErrorMessage(error)
    return {
      success: false,
      results: names.map((requested) => ({
        name: requested,
        success: false,
        error: message,
        userMessage: `"${requested}" could not be removed because the skill lock could not be read: ${message}`,
      })),
    }
  }
  const lockKeys = Object.keys(lock.skills).map(toSkillName)
  let remainingLockKeys = lockKeys
  const sourceByKey: Record<SkillName, string | undefined> = {}
  for (const key of lockKeys) {
    const source = lock.skills[key]?.source
    sourceByKey[key] = typeof source === 'string' ? source : undefined
  }
  const folderNames = await scanCanonicalFolderNames()

  const results: SkillRemoveItem[] = []
  for (const requested of names) {
    try {
      const targets = resolveRemovalTargets(
        requested,
        lockKeys,
        folderNames,
        sourceByKey,
      )
      if (targets.length === 0) {
        results.push({
          name: requested,
          success: false,
          error: `No matching skill found for: ${requested}`,
          userMessage: `"${requested}" is not installed.`,
        })
        continue
      }
      const recordedAgain: SkillName[] = []
      for (const key of targets) {
        const sanitized = sanitizeName(key)
        const canonicalDir = join(SOURCE_DIR, sanitized)

        // Surviving owners resolve before any physical deletion: two rows can
        // sanitize onto one directory, and every shared path — agent slots as
        // much as the canonical tree — belongs to the sibling while it stays.
        // The owner set must already reflect every removal committed earlier in
        // this batch: `lockKeys` is the stale pre-batch snapshot, and trusting
        // it would strand the shared tree after the final owner is removed.
        const siblingClaimsTree = remainingLockKeys.some(
          (other) =>
            other !== key &&
            !targets.includes(other) &&
            sanitizeName(other) === sanitized,
        )

        // 1) Agent-side slots first, so a failure later never leaves them
        //    dangling behind a removed source.
        // siblingClaimsTree is boolean.
        await match(siblingClaimsTree)
          .with(false, async () => {
            await removeAgentSlots(sanitized)
          })
          .with(true, async () => undefined)
          .exhaustive()

        // 2) Canonical source. The CLI skips this when an agent outside the
        //    target set still uses the skill; this implementation targets
        //    every known agent, so nothing can still use it — unless another
        //        lock row sanitizes onto this same directory: then the tree stays
        //    because removal must never strand the sibling record.
        // siblingClaimsTree is boolean.
        await match(siblingClaimsTree)
          .with(false, async () => {
            await fs.rm(canonicalDir, { recursive: true, force: true })
          })
          .with(true, async () => undefined)
          .exhaustive()

        // 3) Lock entry last, so a crash before this point still leaves the
        //    record pointing at whatever cleanup did not finish. The exact
        //    committed document advances the batch checkpoint so a later tear
        //    cannot resurrect this removed row.
        const removal = await removeSkillFromLock(key, lock.skills[key])
        if (removal.committedBytes !== undefined) {
          await options.onLockCommit?.(removal.committedBytes)
        }
        // Only a row that is gone leaves the owner set: a failed removal, or a
        // skill installed again meanwhile, must keep claiming its share of any
        // sanitization-colliding directory.
        // removal.isRecordedAgain is true | undefined.
        match(removal.isRecordedAgain)
          .with(true, () => {
            recordedAgain.push(key)
          })
          .with(undefined, () => {
            remainingLockKeys = remainingLockKeys.filter(
              (other) => other !== key,
            )
          })
          .exhaustive()
      }
      if (recordedAgain.length > 0) {
        throw new Error(
          `another program recorded ${recordedAgain.join(', ')} again during the removal`,
        )
      }
      results.push({ name: requested, success: true })
    } catch (error) {
      const message = extractErrorMessage(error)
      results.push({
        name: requested,
        success: false,
        error: message,
        userMessage: `"${requested}" could not be removed: ${message}`,
      })
    }
  }
  return {
    success: results.every((result) => result.success),
    results,
  }
}
