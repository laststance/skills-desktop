import { randomUUID } from 'node:crypto'

import { BrowserWindow, type IpcMainInvokeEvent } from 'electron'

import { runLockWrite } from '@/main/services/skillLockService'
import { skillManager } from '@/main/services/skillManager'
import { IPC_CHANNELS } from '@/shared/ipc-channels'
import type {
  InstallProgress,
  SkillInstallOutcome,
  SkillUpdateOutcome,
  SkillUpdateProgress,
} from '@/shared/types'

import { typedHandle } from './typedHandle'

/**
 * AbortControllers of every in-flight install, including ones still queued
 * behind the lock-write mutex. `skills:cli:cancel` sweeps the whole set —
 * the semantic the CLI subprocess version implemented with a process sweep
 * plus a cancel generation counter. In-process, the same coverage falls out
 * of the signal itself: a queued install re-checks it the moment the mutex
 * opens, and the fetch layer is wired to it while the install runs.
 */
const activeInstallControllers = new Set<AbortController>()
const activeUpdateControllers = new Set<{
  operationId: string
  controller: AbortController
  senderId: number
}>()

/** Forward structured progress to the invoking renderer while it lives. */
function createProgressForwarder<T extends object>(
  event: IpcMainInvokeEvent,
  channel: string,
): (progress: T) => void {
  return (progress): void => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (window && !window.isDestroyed()) {
      event.sender.send(channel, progress)
    }
  }
}

/**
 * Register IPC handlers for skill marketplace operations. Channel names keep
 * their historical `skills:cli:*` shape so the preload and renderer surface
 * does not move, but everything behind them is the in-process skill manager —
 * no `npx skills` subprocess exists anymore (docs/adr/0003).
 */
export function registerSkillsCliHandlers(): void {
  typedHandle(IPC_CHANNELS.SKILLS_CLI_SEARCH, async (_, query) => {
    return skillManager.search(query)
  })

  typedHandle(IPC_CHANNELS.SKILLS_CLI_INSTALL, async (event, options) => {
    const controller = new AbortController()
    activeInstallControllers.add(controller)

    const onProgress = createProgressForwarder(
      event,
      IPC_CHANNELS.SKILLS_CLI_PROGRESS,
    )

    try {
      // Serialized against prune: both rewrite .skill-lock.json with
      // read-modify-write cycles that must never interleave.
      return await runLockWrite(
        async (advanceSnapshot): Promise<SkillInstallOutcome> => {
          // The user backed out while this install waited its turn behind the
          // mutex: the cancel sweep already aborted the controller, and without
          // this re-check the queue would drain into installing what they
          // cancelled.
          if (controller.signal.aborted) {
            return {
              success: false,
              results: [],
              userMessage: 'Installation cancelled.',
            }
          }
          return skillManager.install({
            source: options.repo,
            skillNames: options.skills,
            agents: options.agents,
            onProgress,
            signal: controller.signal,
            onLockCommit: advanceSnapshot,
          })
        },
      )
    } finally {
      activeInstallControllers.delete(controller)
    }
  })

  typedHandle(IPC_CHANNELS.SKILLS_CLI_UPDATE, async (event, options) => {
    const controller = new AbortController()
    const operationId = options.operationId ?? randomUUID()
    const registration = {
      operationId,
      controller,
      senderId: event.sender.id,
    }
    if (
      [...activeUpdateControllers].some(
        (active) =>
          active.senderId === registration.senderId &&
          active.operationId === operationId,
      )
    ) {
      throw new Error(
        'An update operation with this operationId is already active.',
      )
    }
    activeUpdateControllers.add(registration)
    const forwardProgress = createProgressForwarder<SkillUpdateProgress>(
      event,
      IPC_CHANNELS.SKILLS_CLI_UPDATE_PROGRESS,
    )
    const onProgress = (progress: InstallProgress): void => {
      forwardProgress({ ...progress, operationId })
    }

    try {
      const runUpdate = async (
        onLockCommit?: (committedLockBytes: string) => Promise<void>,
      ): Promise<SkillUpdateOutcome> =>
        skillManager.update({
          skillNames: options.skills,
          dryRun: options.dryRun,
          exactSkills: options.exactSkills,
          onProgress,
          signal: controller.signal,
          ...(onLockCommit ? { onLockCommit } : {}),
        })
      // Dry-run is contractually read-only: the write mutex's torn-lock
      // recovery may itself write/delete bytes, so checks must bypass it.
      if (options.dryRun === true) return await runUpdate()
      return await runLockWrite(async (advanceSnapshot) =>
        runUpdate(advanceSnapshot),
      )
    } finally {
      activeUpdateControllers.delete(registration)
    }
  })

  typedHandle(IPC_CHANNELS.SKILLS_CLI_CANCEL, () => {
    // Install cancellation is intentionally scoped: update checks/applies have
    // their own cancel channel and must not become collateral damage here.
    for (const controller of activeInstallControllers) controller.abort()
  })

  typedHandle(IPC_CHANNELS.SKILLS_CLI_CANCEL_UPDATE, (event, operationId) => {
    for (const registration of activeUpdateControllers) {
      if (
        registration.senderId === event.sender.id &&
        registration.operationId === operationId
      ) {
        registration.controller.abort()
      }
    }
  })
}
