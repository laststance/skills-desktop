import type { SkillName } from '@/shared/types'

import {
  removeSkills,
  type SkillManagerRemoveOptions,
  type SkillRemoveOutcome,
} from './remove'

/**
 * Public interface of the skill manager — the module that removes a skill the
 * way the skills CLI's `remove` does (docs/adr/0003, docs/adr/0004). The app
 * never downloads skills, so removal is its only operation. Callers
 * remove skills only through this one seam.
 *
 * Concurrency contract: `remove` changes the global lock with a read-modify-write
 * cycle and MUST run inside the app's `runLockWrite` mutex, as the prune flow does.
 */

/** The manager's surface. */
export interface SkillManager {
  /**
   * Remove skills by raw lock key, directory name, or `owner/repo` source,
   * cleaning agent directories, the canonical source, and the lock entry.
   * Implements the CLI's destructive semantics faithfully — whatever occupies
   * an agent slot is deleted — so unattended callers must run their own
   * real-directory guard upstream.
   */
  remove(
    names: readonly SkillName[],
    options?: SkillManagerRemoveOptions,
  ): Promise<SkillRemoveOutcome>
}

/**
 * The one shared manager instance. Stateless apart from the filesystem it
 * operates on, so a plain object suffices.
 */
export const skillManager: SkillManager = {
  remove: removeSkills,
}

/**
 * Lock-key ↔ directory-name canonicalization, re-exported for the lock
 * service whose whole job is comparing those two forms. Byte-exact with the
 * CLI's `sanitizeName`.
 */
export { sanitizeName } from './skillLayout'
