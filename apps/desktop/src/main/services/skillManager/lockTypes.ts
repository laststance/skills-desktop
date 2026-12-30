import type { Brand } from '@/shared/types'

/**
 * Whole text of `.skill-lock.json`, or of a copy that recovery keeps beside it.
 * The lock code compares these texts byte for byte and passes them next to paths,
 * so a plain `string` would let the two swap places without an error.
 * @example '{\n  "version": 3,\n  "skills": {}\n}'
 */
export type SkillLockText = Brand<string, 'SkillLockText'>

/**
 * Names a text as lock text right after it was read from disk or serialized. It
 * does not check the content: a text can be cut off or no JSON at all, and
 * recovery needs exactly those.
 * @example toSkillLockText(JSON.stringify(lock, null, 2))
 */
export const toSkillLockText = (value: string): SkillLockText =>
  value as SkillLockText

/**
 * SHA-256 over every entry of a skill's shared folder, made by
 * `computeCanonicalCopyHash`. Only the app writes and compares it; the
 * `skillFolderHash` of a lock record comes from the skills CLI and never equals it.
 * @example '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'
 */
export type CanonicalCopyHash = Brand<string, 'CanonicalCopyHash'>

/**
 * Names a finished digest, or one read back from the publication journal.
 * @example toCanonicalCopyHash(createHash('sha256').update(tree).digest('hex'))
 */
export const toCanonicalCopyHash = (value: string): CanonicalCopyHash =>
  value as CanonicalCopyHash
