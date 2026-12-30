import * as fs from 'node:fs/promises'

import { errorCode } from '@/main/utils/errorCode'
import { extractErrorMessage } from '@/main/utils/errors'
import type { AbsolutePath } from '@/shared/types'

/**
 * Flush one file or directory to stable storage so a power cut cannot lose it.
 * Exists because `fs.writeFile` and `fs.rename` return once the change is in
 * the page cache; trash publishes call it between their write and their rename
 * so a torn manifest cannot outlive the tombstone that promises it.
 * Opened read-only — POSIX `fsync` needs a valid fd, not a writable one,
 * which is also what lets one helper cover directories. This strict variant
 * exists for transaction journals and roll-forward temp files whose recovery
 * promise is false unless the flush really landed; callers that merely tighten
 * durability after a successful commit should use {@link fsyncPath} instead.
 * ponytail: POSIX-only ceiling -- Windows refuses to open a directory. Upgrade
 * to a platform branch if the app ever ships beyond macOS.
 * @param path - Absolute file or directory path to flush.
 * @returns Promise that resolves only after the flush succeeds.
 * @throws The underlying filesystem open/sync error when durability cannot be proven.
 * @example await fsyncPathOrThrow(join(lockDir, '.skill-lock.json.publication-journal'))
 */
export async function fsyncPathOrThrow(path: AbsolutePath): Promise<void> {
  let handle: fs.FileHandle | undefined
  try {
    handle = await fs.open(path, 'r')
    await handle.sync()
  } finally {
    // Closing is its own failure mode: the flush may have landed even when the
    // handle cannot be released, and leaking an fd is worse than a warning.
    await handle?.close().catch(() => {
      // best-effort close
    })
  }
}

/**
 * Best-effort variant of {@link fsyncPathOrThrow} for callers whose operation
 * already committed and cannot be improved by throwing after the fact.
 * @param path - Absolute file or directory path to flush.
 * @returns Promise that resolves after the flush, or after logging its failure.
 * @example await fsyncPath(join(entryDir, 'manifest.json'))
 */
export async function fsyncPath(path: AbsolutePath): Promise<void> {
  try {
    await fsyncPathOrThrow(path)
  } catch (error) {
    console.warn('fsyncPath: flush failed', {
      path,
      code: errorCode(error),
      message: extractErrorMessage(error),
    })
  }
}
