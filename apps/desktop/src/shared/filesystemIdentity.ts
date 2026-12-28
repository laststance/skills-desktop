import type { FilesystemEntryIdentity } from './types'

/**
 * Tell whether two scans saw the same file or folder, also after it was renamed
 * or edited (device and inode). The main process uses it after it moved a
 * reviewed folder, and the renderer to end a delete tick on a replaced one.
 * @param current - Current serialized filesystem identity.
 * @param reviewed - Reviewed serialized filesystem identity.
 * @returns True when both records describe the same filesystem entry.
 * @example isSameFilesystemEntryIdentity(currentIdentity, reviewedIdentity)
 */
export function isSameFilesystemEntryIdentity(
  currentIdentity: FilesystemEntryIdentity,
  reviewed: FilesystemEntryIdentity,
): boolean {
  if (currentIdentity.kind !== reviewed.kind) return false

  // Only trust the dev+ino fast path when BOTH sides carry a real inode. A
  // 0/0 sentinel means inode info was unavailable at capture; comparing it
  // would spuriously fail (or pass) so fall back to the stat heuristic below.
  if (
    currentIdentity.dev !== 0 &&
    currentIdentity.ino !== 0 &&
    reviewed.dev !== 0 &&
    reviewed.ino !== 0
  ) {
    return (
      currentIdentity.dev === reviewed.dev &&
      currentIdentity.ino === reviewed.ino
    )
  }

  return (
    currentIdentity.dev === reviewed.dev &&
    currentIdentity.size === reviewed.size &&
    currentIdentity.ctimeMs === reviewed.ctimeMs &&
    currentIdentity.mtimeMs === reviewed.mtimeMs
  )
}
