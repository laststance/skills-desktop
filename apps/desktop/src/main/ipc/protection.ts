import {
  checkProtection,
  deleteBackups,
  repairFolder,
  restoreVersion,
  unprotectFolder,
} from '@/main/services/protection/protectionService'
import {
  adoptSavedProtection,
  protectScannedFolders,
} from '@/main/services/protection/protectScannedSkills'
import { extractErrorMessage } from '@/main/utils/errors'
import { IPC_CHANNELS } from '@/shared/ipc-channels'
import type { ProtectionActionResult } from '@/shared/protection'

import { typedHandle } from './typedHandle'

/**
 * Turn an action into a result, so the dialog can show the reason of a failure
 * without the prefix that Electron puts before a thrown IPC error.
 * @param action - Action on one record.
 * @returns `ok`, or the message to show.
 * @example await toActionResult(repairFolder(id))
 */
async function toActionResult(
  action: Promise<void>,
): Promise<ProtectionActionResult> {
  try {
    await action
    return { ok: true }
  } catch (error) {
    return { ok: false, message: extractErrorMessage(error) }
  }
}

/**
 * Register the channels of Protect. The renderer asks `protection:check` again
 * after every action, because the disk decides the state.
 */
export function registerProtectionHandlers(): void {
  typedHandle(IPC_CHANNELS.PROTECTION_CHECK, async () => checkProtection())
  typedHandle(IPC_CHANNELS.PROTECTION_PROTECT, async (_, { paths }) =>
    protectScannedFolders(paths),
  )
  typedHandle(IPC_CHANNELS.PROTECTION_REPAIR, async (_, { id }) =>
    toActionResult(repairFolder(id)),
  )
  typedHandle(IPC_CHANNELS.PROTECTION_RESTORE, async (_, { id, versionId }) =>
    toActionResult(restoreVersion(id, versionId)),
  )
  typedHandle(IPC_CHANNELS.PROTECTION_UNPROTECT, async (_, { id }) =>
    toActionResult(unprotectFolder(id)),
  )
  typedHandle(IPC_CHANNELS.PROTECTION_DELETE_BACKUPS, async (_, { id }) =>
    toActionResult(deleteBackups(id)),
  )
  typedHandle(IPC_CHANNELS.PROTECTION_ADOPT_SAVED, async (_, { skills }) =>
    adoptSavedProtection(skills),
  )
}
