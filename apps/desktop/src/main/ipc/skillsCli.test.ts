import { mkdtempSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'

import { IPC_CHANNELS } from '@/shared/ipc-channels'
import { toProgressPercent } from '@/shared/types'
import type {
  InstallProgress,
  SkillInstallOutcome,
  SkillUpdateOutcome,
} from '@/shared/types'

const harness = vi.hoisted(() => ({
  handlers: new Map<
    string,
    (event: unknown, ...args: unknown[]) => Promise<unknown> | unknown
  >(),
  senderSend: vi.fn(),
  search: vi.fn(),
  install: vi.fn(),
  update: vi.fn(),
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: never) => {
      harness.handlers.set(channel, handler)
    }),
  },
  BrowserWindow: {
    fromWebContents: vi.fn(() => ({ isDestroyed: () => false })),
  },
}))

vi.mock('@/main/services/skillManager', () => ({
  skillManager: {
    search: harness.search,
    install: harness.install,
    update: harness.update,
  },
}))

import { registerSkillsCliHandlers } from './skillsCli'

const installOutcome: SkillInstallOutcome = {
  success: true,
  results: [{ name: 'alpha-skill', success: true }],
}
const updateOutcome: SkillUpdateOutcome = {
  success: true,
  results: [{ name: 'alpha-skill', status: 'current' }],
}

let xdgStateHome: string
let previousXdgStateHome: string | undefined

beforeAll(() => {
  registerSkillsCliHandlers()
})

beforeEach(async () => {
  harness.senderSend.mockClear()
  harness.search.mockReset()
  harness.install.mockReset()
  harness.update.mockReset()
  previousXdgStateHome = process.env.XDG_STATE_HOME
  xdgStateHome = mkdtempSync(join(tmpdir(), 'skills-cli-ipc-'))
  process.env.XDG_STATE_HOME = xdgStateHome
  await mkdir(join(xdgStateHome, 'skills'), { recursive: true })
})

afterEach(async () => {
  if (previousXdgStateHome === undefined) {
    delete process.env.XDG_STATE_HOME
  } else {
    process.env.XDG_STATE_HOME = previousXdgStateHome
  }
  await rm(xdgStateHome, { recursive: true, force: true })
})

/**
 * Invoke a registered IPC handler through the same Zod boundary production uses.
 * @param channel - Channel whose handler was captured from `ipcMain.handle`.
 * @param args - Raw renderer arguments to validate and forward.
 * @returns The handler's terminal result.
 * @example await invokeIpc('skills:cli:cancelUpdate')
 */
async function invokeIpc(
  channel: string,
  ...args: unknown[]
): Promise<unknown> {
  const handler = harness.handlers.get(channel)
  expect(handler).toBeDefined()
  return handler?.({ sender: { send: harness.senderSend } }, ...args)
}

/** Path of the lock file inside the current isolated XDG state home. */
function lockPath(): string {
  return join(xdgStateHome, 'skills', '.skill-lock.json')
}

/** Write a valid v3 lock fixture for lock-recovery assertions. */
async function writeValidLock(): Promise<string> {
  const bytes = JSON.stringify({
    version: 3,
    skills: {
      'alpha-skill': {
        source: 'acme/skills',
        sourceType: 'github',
        canonicalCopyHash: 'a'.repeat(64),
      },
    },
  })
  await writeFile(lockPath(), bytes, 'utf-8')
  return bytes
}

describe('skillsCli IPC handlers', () => {
  test('leaves an externally torn lock untouched during a read-only update check', async () => {
    // Arrange — the dry-run is in flight when an external writer tears the lock.
    const originalBytes = await writeValidLock()
    let finishUpdate: ((outcome: SkillUpdateOutcome) => void) | undefined
    harness.update.mockImplementation(
      async () =>
        new Promise<SkillUpdateOutcome>((resolve) => {
          finishUpdate = resolve
        }),
    )
    const pending = invokeIpc(IPC_CHANNELS.SKILLS_CLI_UPDATE, {
      dryRun: true,
      operationId: 'check-lock-race',
    })
    await vi.waitFor(() => expect(harness.update).toHaveBeenCalledTimes(1))
    const externallyTornBytes = '{"version":3,"skills":'
    await writeFile(lockPath(), externallyTornBytes, 'utf-8')

    // Act
    finishUpdate?.(updateOutcome)
    await expect(pending).resolves.toEqual(updateOutcome)

    // Assert — no write mutex means no recovery write/delete, even when the
    // lock was valid before the check and torn during it.
    expect(await readFile(lockPath(), 'utf-8')).toBe(externallyTornBytes)
    expect(await readFile(lockPath(), 'utf-8')).not.toBe(originalBytes)
  })

  test('restores an externally torn lock after a mutating update', async () => {
    // Arrange — mutation keeps the write-recovery contract the check bypasses.
    const originalBytes = await writeValidLock()
    let finishUpdate: ((outcome: SkillUpdateOutcome) => void) | undefined
    harness.update.mockImplementation(
      async () =>
        new Promise<SkillUpdateOutcome>((resolve) => {
          finishUpdate = resolve
        }),
    )
    const pending = invokeIpc(IPC_CHANNELS.SKILLS_CLI_UPDATE, {
      operationId: 'apply-lock-recovery',
    })
    await vi.waitFor(() => expect(harness.update).toHaveBeenCalledTimes(1))
    await writeFile(lockPath(), '{"version":3,"skills":', 'utf-8')

    // Act
    finishUpdate?.(updateOutcome)
    await expect(pending).resolves.toEqual(updateOutcome)

    // Assert
    expect(await readFile(lockPath(), 'utf-8')).toBe(originalBytes)
  })

  test('advances update recovery to the row checkpoint the manager reports through IPC wiring', async () => {
    // Arrange — the first row commits a newer valid lock, then the live
    // pathname is torn before checkpointing. The IPC handler must thread the
    // writer's exact committed bytes into runLockWrite rather than rereading
    // the torn pathname or recovering stale pre-batch bytes.
    const preBatchBytes = await writeValidLock()
    const committedRowBytes = JSON.stringify({
      version: 3,
      skills: {
        'alpha-skill': {
          source: 'acme/skills',
          sourceType: 'github',
          canonicalCopyHash: 'b'.repeat(64),
        },
      },
    })
    expect(committedRowBytes).not.toBe(preBatchBytes)
    harness.update.mockImplementation(
      async ({
        onLockCommit,
      }: {
        onLockCommit?: (committedLockBytes: string) => Promise<void>
      }): Promise<SkillUpdateOutcome> => {
        await writeFile(lockPath(), committedRowBytes, 'utf-8')
        await writeFile(lockPath(), '{"version":3,"skills":', 'utf-8')
        await onLockCommit?.(committedRowBytes)
        return updateOutcome
      },
    )

    // Act
    await expect(
      invokeIpc(IPC_CHANNELS.SKILLS_CLI_UPDATE, {
        operationId: 'apply-checkpoint-recovery',
      }),
    ).resolves.toEqual(updateOutcome)

    // Assert — recovery uses the committed-row checkpoint, not pre-batch bytes.
    expect(await readFile(lockPath(), 'utf-8')).toBe(committedRowBytes)
  })

  test('cancels update work without aborting an unrelated install', async () => {
    // Arrange
    let installSignal: AbortSignal | undefined
    let updateSignal: AbortSignal | undefined
    let finishInstall: ((outcome: SkillInstallOutcome) => void) | undefined
    let finishUpdate: ((outcome: SkillUpdateOutcome) => void) | undefined
    harness.install.mockImplementation(
      async ({ signal }: { signal: AbortSignal }) =>
        new Promise<SkillInstallOutcome>((resolve) => {
          installSignal = signal
          finishInstall = resolve
        }),
    )
    harness.update.mockImplementation(
      async ({ signal }: { signal: AbortSignal }) =>
        new Promise<SkillUpdateOutcome>((resolve) => {
          updateSignal = signal
          finishUpdate = resolve
        }),
    )
    const installPending = invokeIpc(IPC_CHANNELS.SKILLS_CLI_INSTALL, {
      repo: 'acme/skills',
      global: true,
      agents: [],
      skills: ['alpha-skill'],
    })
    const updatePending = invokeIpc(IPC_CHANNELS.SKILLS_CLI_UPDATE, {
      dryRun: true,
      operationId: 'scoped-cancel-check',
    })
    await vi.waitFor(() => {
      expect(harness.install).toHaveBeenCalledTimes(1)
      expect(harness.update).toHaveBeenCalledTimes(1)
    })

    // Act
    await invokeIpc(
      IPC_CHANNELS.SKILLS_CLI_CANCEL_UPDATE,
      'scoped-cancel-check',
    )

    // Assert
    expect(updateSignal?.aborted).toBe(true)
    expect(installSignal?.aborted).toBe(false)
    finishInstall?.(installOutcome)
    finishUpdate?.(updateOutcome)
    await expect(installPending).resolves.toEqual(installOutcome)
    await expect(updatePending).resolves.toEqual(updateOutcome)
  })

  test('cancels only the update invocation matching its operation id', async () => {
    // Arrange
    const signals = new Map<string, AbortSignal>()
    const finishers = new Map<string, (outcome: SkillUpdateOutcome) => void>()
    harness.update.mockImplementation(
      async ({
        signal,
        skillNames,
      }: {
        signal: AbortSignal
        skillNames?: readonly string[]
      }) => {
        const operationId =
          skillNames?.[0] === 'alpha-skill' ? 'update-a' : 'update-b'
        signals.set(operationId, signal)
        return new Promise<SkillUpdateOutcome>((resolve) => {
          finishers.set(operationId, resolve)
        })
      },
    )
    const firstPending = invokeIpc(IPC_CHANNELS.SKILLS_CLI_UPDATE, {
      dryRun: true,
      operationId: 'update-a',
      skills: ['alpha-skill'],
    })
    const secondPending = invokeIpc(IPC_CHANNELS.SKILLS_CLI_UPDATE, {
      dryRun: true,
      operationId: 'update-b',
      skills: ['beta-skill'],
    })
    await vi.waitFor(() => expect(signals.size).toBe(2))

    // Act
    await invokeIpc(IPC_CHANNELS.SKILLS_CLI_CANCEL_UPDATE, 'update-a')

    // Assert
    expect(signals.get('update-a')?.aborted).toBe(true)
    expect(signals.get('update-b')?.aborted).toBe(false)
    finishers.get('update-a')?.(updateOutcome)
    finishers.get('update-b')?.(updateOutcome)
    await expect(firstPending).resolves.toEqual(updateOutcome)
    await expect(secondPending).resolves.toEqual(updateOutcome)
  })

  test('cancels install work without aborting an unrelated update check', async () => {
    // Arrange
    let installSignal: AbortSignal | undefined
    let updateSignal: AbortSignal | undefined
    let finishInstall: ((outcome: SkillInstallOutcome) => void) | undefined
    let finishUpdate: ((outcome: SkillUpdateOutcome) => void) | undefined
    harness.install.mockImplementation(
      async ({ signal }: { signal: AbortSignal }) =>
        new Promise<SkillInstallOutcome>((resolve) => {
          installSignal = signal
          finishInstall = resolve
        }),
    )
    harness.update.mockImplementation(
      async ({ signal }: { signal: AbortSignal }) =>
        new Promise<SkillUpdateOutcome>((resolve) => {
          updateSignal = signal
          finishUpdate = resolve
        }),
    )
    const installPending = invokeIpc(IPC_CHANNELS.SKILLS_CLI_INSTALL, {
      repo: 'acme/skills',
      global: true,
      agents: [],
      skills: ['alpha-skill'],
    })
    const updatePending = invokeIpc(IPC_CHANNELS.SKILLS_CLI_UPDATE, {
      dryRun: true,
      operationId: 'install-cancel-isolation',
    })
    await vi.waitFor(() => {
      expect(harness.install).toHaveBeenCalledTimes(1)
      expect(harness.update).toHaveBeenCalledTimes(1)
    })

    // Act
    await invokeIpc(IPC_CHANNELS.SKILLS_CLI_CANCEL)

    // Assert
    expect(installSignal?.aborted).toBe(true)
    expect(updateSignal?.aborted).toBe(false)
    finishInstall?.(installOutcome)
    finishUpdate?.(updateOutcome)
    await expect(installPending).resolves.toEqual(installOutcome)
    await expect(updatePending).resolves.toEqual(updateOutcome)
  })

  test('rejects an exact update without a selection before it can become update-all', async () => {
    // Arrange — this is the direct main-process invocation a compromised or
    // buggy renderer could make when bypassing the preload applyUpdates wrapper.

    // Act
    await expect(
      invokeIpc(IPC_CHANNELS.SKILLS_CLI_UPDATE, {
        operationId: 'missing-selection',
        exactSkills: true,
      }),
    ).rejects.toThrow(
      'Explicit apply updates require a non-empty skills selection',
    )

    // Assert
    expect(harness.update).not.toHaveBeenCalled()
  })

  test('rejects a misspelled selection key before exact update reaches the manager', async () => {
    // Arrange — `skill` is the typo this boundary exists to catch; strict
    // validation must not silently drop it and fall back to updating everything.

    // Act
    await expect(
      invokeIpc(IPC_CHANNELS.SKILLS_CLI_UPDATE, {
        operationId: 'misspelled-selection',
        exactSkills: true,
        skill: ['alpha-skill'],
      }),
    ).rejects.toThrow('IPC validation failed')

    // Assert
    expect(harness.update).not.toHaveBeenCalled()
  })

  test('correlates every update progress event with its operation id', async () => {
    // Arrange
    harness.update.mockImplementation(
      async ({
        onProgress,
      }: {
        onProgress: (progress: InstallProgress) => void
      }) => {
        onProgress({
          phase: 'checking',
          message: 'Checking alpha-skill',
          percent: toProgressPercent(25),
        })
        return Promise.resolve(updateOutcome)
      },
    )

    // Act
    await invokeIpc(IPC_CHANNELS.SKILLS_CLI_UPDATE, {
      dryRun: true,
      operationId: 'progress-correlation',
    })

    // Assert
    expect(harness.senderSend).toHaveBeenCalledWith(
      IPC_CHANNELS.SKILLS_CLI_UPDATE_PROGRESS,
      {
        phase: 'checking',
        message: 'Checking alpha-skill',
        percent: 25,
        operationId: 'progress-correlation',
      },
    )
  })
})
