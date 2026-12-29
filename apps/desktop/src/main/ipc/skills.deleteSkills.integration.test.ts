import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { filesystemIdentityFromStats } from '@/main/services/filesystemIdentity'
import type { BulkDeleteResult, DeleteSkillsOptions } from '@/shared/types'
import { toAbsolutePath, toSkillName } from '@/shared/types'

const handleMock = vi.fn()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (...args: unknown[]) => handleMock(...args),
  },
  shell: { trashItem: vi.fn() },
}))

describe('skills:deleteSkills handler', () => {
  let tempHome = ''

  beforeEach(async () => {
    vi.resetModules()
    handleMock.mockReset()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    tempHome = await mkdtemp(join(tmpdir(), 'skills-desktop-delete-'))
    vi.doMock('os', async () => ({
      ...(await vi.importActual<typeof NodeOs>('os')),
      homedir: () => tempHome,
    }))
    vi.doMock('node:os', async () => ({
      ...(await vi.importActual<typeof NodeOs>('node:os')),
      homedir: () => tempHome,
    }))
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.doUnmock('os')
    vi.doUnmock('node:os')
    await rm(tempHome, { recursive: true, force: true })
  })

  /**
   * Create shared skills and the reviewed payload that deletes them.
   * @param names - Skill and folder names.
   * @returns IPC argument for the handler.
   * @example await createReviewedSkills(['task'])
   */
  async function createReviewedSkills(
    names: string[],
  ): Promise<DeleteSkillsOptions> {
    const items: DeleteSkillsOptions['items'] = []
    for (const name of names) {
      const skillPath = join(tempHome, '.agents', 'skills', name)
      await mkdir(skillPath, { recursive: true })
      await writeFile(join(skillPath, 'SKILL.md'), `# ${name}\n`)
      items.push({
        skillName: toSkillName(name),
        skillPath: toAbsolutePath(skillPath),
        filesystemIdentity: filesystemIdentityFromStats(await lstat(skillPath)),
      })
    }
    return { items }
  }

  /**
   * Call the registered handler as the renderer would.
   * @param options - Reviewed payload.
   * @param send - Receives the progress events of the window.
   * @returns The handler answer.
   * @example await callHandler(options, vi.fn())
   */
  async function callHandler(
    options: DeleteSkillsOptions,
    send: (...args: unknown[]) => void,
  ): Promise<BulkDeleteResult> {
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = handleMock.mock.calls.find(
      ([name]) => name === 'skills:deleteSkills',
    )?.[1] as (
      event: unknown,
      arg: DeleteSkillsOptions,
    ) => Promise<BulkDeleteResult>
    return handler({ sender: { send, isDestroyed: () => false } }, options)
  }

  test('answers with every path that left the disk and one deadline for the whole batch', async () => {
    // Arrange
    vi.setSystemTime(new Date('2026-12-29T12:00:00.000Z'))
    const options = await createReviewedSkills(['alpha', 'beta'])
    const cursorDir = join(tempHome, '.cursor', 'skills')
    await mkdir(cursorDir, { recursive: true })
    await symlink(
      join(tempHome, '.agents', 'skills', 'alpha'),
      join(cursorDir, 'alpha'),
    )

    // Act
    const result = await callHandler(options, vi.fn())

    // Assert
    expect(result).toEqual({
      items: [
        {
          skillName: 'alpha',
          outcome: 'deleted',
          tombstoneId: expect.stringContaining('-alpha-'),
          removed: [
            {
              path: join(tempHome, '.agents', 'skills', 'alpha'),
              kind: 'folder',
            },
            { path: join(cursorDir, 'alpha'), kind: 'symlink' },
          ],
        },
        {
          skillName: 'beta',
          outcome: 'deleted',
          tombstoneId: expect.stringContaining('-beta-'),
          removed: [
            {
              path: join(tempHome, '.agents', 'skills', 'beta'),
              kind: 'folder',
            },
          ],
        },
      ],
      undoExpiresAt: '2026-12-29T12:00:15.000Z',
    })
  })

  test('offers no undo when nothing was deleted', async () => {
    // Arrange: the skill is gone before the delete starts.
    const options = await createReviewedSkills(['gone'])
    await rm(join(tempHome, '.agents', 'skills', 'gone'), { recursive: true })

    // Act
    const result = await callHandler(options, vi.fn())

    // Assert
    expect(result.items[0].outcome).toBe('error')
    expect(result.undoExpiresAt).toBeUndefined()
  })

  test('still erases deleted skills after the window when the batch stops halfway', async () => {
    // Arrange: ten skills send progress, and the window closes after the first.
    const options = await createReviewedSkills([
      'a',
      'b',
      'c',
      'd',
      'e',
      'f',
      'g',
      'h',
      'i',
      'j',
    ])
    const trashDir = join(tempHome, '.agents', '.trash')

    // Act
    await expect(
      callHandler(options, () => {
        throw new Error('Object has been destroyed')
      }),
    ).rejects.toThrow('Object has been destroyed')
    expect(await readdir(trashDir)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(15_500)

    // Assert
    await vi.waitFor(async () => {
      expect(await readdir(trashDir)).toEqual([])
    })
  })
})
