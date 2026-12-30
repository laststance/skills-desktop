import type { Brand } from '@/shared/types'

/**
 * What `readlink` returned, unresolved: absolute, or relative to the folder of the
 * link. It is no path to open. Undo writes it back unchanged, and
 * `resolveRawSymlinkTarget` turns it into an `AbsolutePath`.
 * @example '../../.agents/skills/task'
 */
export type RawSymlinkTarget = Brand<string, 'RawSymlinkTarget'>

/**
 * Names the text right after `readlink`, or after it was read back from a manifest.
 * @example toRawSymlinkTarget(await readlink(linkPath))
 */
export const toRawSymlinkTarget = (value: string): RawSymlinkTarget =>
  value as RawSymlinkTarget
