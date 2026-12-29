import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import type * as NodeFsPromises from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  toAbsolutePath,
  toSkillName,
  tombstoneId as toTombstoneId,
} from '@/shared/types'
import type { TombstoneId } from '@/shared/types'

import { filesystemIdentityFromStats } from './filesystemIdentity'
import type * as SkillLockService from './skillLockService'

/**
 * Undo of a bulk delete, on real folders and with the real skill lock service.
 * `trashService.lockPrune.test.ts` replaces that service with a mock, so it
 * cannot see a prune and an undo working on one skill at the same time.
 */
describe('undo of a bulk delete', () => {
  let tempHome = ''
  let sourceDir = ''
  let cursorDir = ''
  let trashDir = ''

  beforeEach(async () => {
    vi.resetModules()
    tempHome = await mkdtemp(join(tmpdir(), 'skills-undo-'))
    sourceDir = join(tempHome, '.agents', 'skills')
    cursorDir = join(tempHome, '.cursor', 'skills')
    trashDir = join(tempHome, '.agents', '.trash')
    await mkdir(sourceDir, { recursive: true })
    await mkdir(cursorDir, { recursive: true })
    vi.doMock('os', async () => ({
      ...(await vi.importActual<typeof NodeOs>('os')),
      homedir: () => tempHome,
    }))
    vi.doMock('node:os', async () => ({
      ...(await vi.importActual<typeof NodeOs>('node:os')),
      homedir: () => tempHome,
    }))
    vi.stubEnv('XDG_STATE_HOME', '')
  })

  afterEach(async () => {
    vi.useRealTimers()
    const { __clearEvictTimersForTests } = await import('./trashService')
    __clearEvictTimersForTests()
    vi.unstubAllEnvs()
    vi.doUnmock('os')
    vi.doUnmock('node:os')
    vi.doUnmock('node:fs/promises')
    vi.doUnmock('./skillLockService')
    await rm(tempHome, { recursive: true, force: true })
  })

  /**
   * Create a shared skill with one Cursor symlink, as the skills CLI does.
   * @param name - Skill and folder name.
   * @example await createSkill('alpha')
   */
  async function createSkill(name: string): Promise<void> {
    await mkdir(join(sourceDir, name))
    await writeFile(join(sourceDir, name, 'SKILL.md'), `# ${name}\n`)
    await symlink(join(sourceDir, name), join(cursorDir, name))
  }

  /**
   * Delete one reviewed skill the way the batch handler does.
   * @param name - Skill created by {@link createSkill}.
   * @returns Its tombstone. No undo window runs yet.
   * @example const id = await deleteSkill('alpha')
   */
  async function deleteSkill(name: string): Promise<TombstoneId> {
    const { moveToTrash } = await import('./trashService')
    const skillPath = join(sourceDir, name)
    const { tombstoneId } = await moveToTrash(
      toSkillName(name),
      toAbsolutePath(skillPath),
      filesystemIdentityFromStats(await lstat(skillPath)),
    )
    return tombstoneId
  }

  /**
   * Replace single `node:fs/promises` functions for the next module load.
   * @param override - Receives the real module and returns the replacements.
   * @example mockFs((actual) => ({ rm: async () => { throw new Error('busy') } }))
   */
  function mockFs(
    override: (actual: typeof NodeFsPromises) => Partial<typeof NodeFsPromises>,
  ): void {
    vi.doMock('node:fs/promises', async () => {
      const actual =
        await vi.importActual<typeof NodeFsPromises>('node:fs/promises')
      return { ...actual, ...override(actual) }
    })
  }

  describe('time', () => {
    test('the first skill of a slow batch can still come back just before the countdown ends', async () => {
      // Arrange: 14 seconds pass between the first and the last delete.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      await createSkill('first')
      await createSkill('last')
      const { restoreDeletedSkills, startUndoWindow } =
        await import('./trashService')
      const firstId = await deleteSkill('first')
      await vi.advanceTimersByTimeAsync(14_000)
      const lastId = await deleteSkill('last')
      const expiresAt = startUndoWindow([firstId, lastId])

      // Act: one moment before the deadline the toast counts down to.
      await vi.advanceTimersByTimeAsync(
        new Date(expiresAt).getTime() - Date.now() - 1,
      )
      const answer = await restoreDeletedSkills([firstId, lastId])

      // Assert
      expect(answer.items).toEqual([
        {
          tombstoneId: firstId,
          result: { outcome: 'restored', notRestored: [] },
        },
        {
          tombstoneId: lastId,
          result: { outcome: 'restored', notRestored: [] },
        },
      ])
      expect((await readdir(sourceDir)).sort()).toEqual(['first', 'last'])
      await expect(readlink(join(cursorDir, 'first'))).resolves.toBe(
        join(sourceDir, 'first'),
      )
    })

    test('an undo after the window answers that the time is over instead of restoring half-erased files', async () => {
      // Arrange
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      await createSkill('late')
      const { restoreDeletedSkills, startUndoWindow } =
        await import('./trashService')
      const id = await deleteSkill('late')
      startUndoWindow([id])

      // Act: the erase starts 500 ms after the 15 second countdown.
      await vi.advanceTimersByTimeAsync(15_500)
      const answer = await restoreDeletedSkills([id])

      // Assert
      expect(answer.items).toEqual([
        {
          tombstoneId: id,
          result: {
            outcome: 'error',
            error: { message: 'The undo time is over', code: 'EEXPIRED' },
          },
        },
      ])
      await expect(lstat(join(sourceDir, 'late'))).rejects.toThrow(/ENOENT/)
    })
  })

  describe('nothing gets lost', () => {
    test('a prune of the skill lock that runs during the undo leaves the restored skill and its record alone', async () => {
      // Arrange: a prune removes the skill folder too, not only its record.
      const lockPath = join(tempHome, '.agents', '.skill-lock.json')
      await createSkill('raced')
      await writeFile(
        lockPath,
        JSON.stringify({
          version: 3,
          skills: {
            raced: {
              source: 'owner/repo',
              sourceType: 'github',
              sourceUrl: 'https://github.com/owner/repo',
              skillFolderHash: 'hash',
              installedAt: '2026-12-29T00:00:00.000Z',
              updatedAt: '2026-12-29T00:00:00.000Z',
            },
          },
        }),
      )
      const { restoreDeletedSkills, startUndoWindow } =
        await import('./trashService')
      const { pruneLockEntries } = await import('./skillLockService')
      const id = await deleteSkill('raced')
      startUndoWindow([id])

      // Act: both start in the same moment.
      const [answer, prune] = await Promise.all([
        restoreDeletedSkills([id]),
        pruneLockEntries([toSkillName('raced')]),
      ])

      // Assert
      expect(answer.items[0].result).toEqual({
        outcome: 'restored',
        notRestored: [],
      })
      expect(prune.pruned).toEqual([])
      await expect(
        readFile(join(sourceDir, 'raced', 'SKILL.md'), 'utf-8'),
      ).resolves.toBe('# raced\n')
      const lock = JSON.parse(await readFile(lockPath, 'utf-8')) as {
        skills: Record<string, unknown>
      }
      expect(Object.keys(lock.skills)).toEqual(['raced'])
    })

    test('skills that are not back yet survive a quit in the middle of the undo and the next launch', async () => {
      // Arrange: the app dies while the second skill is on its way back.
      await createSkill('back')
      await createSkill('waiting')
      const waitingPath = join(sourceDir, 'waiting')
      let isQuitting = false
      mockFs((actual) => ({
        cp: async (source, destination, options): Promise<void> => {
          if (isQuitting && String(destination) === waitingPath) {
            return new Promise<void>(() => {})
          }
          return actual.cp(source, destination, options)
        },
        rename: async (oldPath, newPath): Promise<void> => {
          if (isQuitting && String(newPath) === waitingPath) {
            return new Promise<void>(() => {})
          }
          return actual.rename(oldPath, newPath)
        },
      }))
      const { restoreDeletedSkills, startUndoWindow } =
        await import('./trashService')
      const backId = await deleteSkill('back')
      const waitingId = await deleteSkill('waiting')
      startUndoWindow([backId, waitingId])
      isQuitting = true
      void restoreDeletedSkills([backId, waitingId])
      await vi.waitFor(async () => {
        await expect(lstat(join(trashDir, backId))).rejects.toThrow(/ENOENT/)
      })

      // Act: a new launch sweeps the trash folder.
      vi.doUnmock('node:fs/promises')
      vi.resetModules()
      const { startupCleanup } = await import('./trashService')
      await startupCleanup()

      // Assert
      await expect(lstat(join(sourceDir, 'back'))).resolves.toBeDefined()
      await expect(
        readFile(join(trashDir, waitingId, 'source', 'SKILL.md'), 'utf-8'),
      ).resolves.toBe('# waiting\n')
    })

    test('a skill whose place was taken keeps its files after the window and a restart, and the reason says where', async () => {
      // Arrange
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      await createSkill('taken')
      const { restoreDeletedSkills, startUndoWindow, startupCleanup } =
        await import('./trashService')
      const id = await deleteSkill('taken')
      startUndoWindow([id])
      await mkdir(join(sourceDir, 'taken'))

      // Act
      const answer = await restoreDeletedSkills([id])
      await vi.advanceTimersByTimeAsync(60_000)
      await startupCleanup()

      // Assert
      expect(answer.items[0].result).toEqual({
        outcome: 'error',
        error: {
          message: `A skill already exists at the original path. The files are in ${join(trashDir, id)}`,
          code: 'EEXIST',
        },
      })
      await expect(
        readFile(join(trashDir, id, 'source', 'SKILL.md'), 'utf-8'),
      ).resolves.toBe('# taken\n')
    })

    test('skills that are back stay reported as restored when the lock check after them fails', async () => {
      // Arrange
      vi.spyOn(console, 'error').mockImplementation(() => {})
      await createSkill('checked')
      let failsAfterwards = false
      vi.doMock('./skillLockService', async () => {
        const actual =
          await vi.importActual<typeof SkillLockService>('./skillLockService')
        return {
          ...actual,
          runLockWrite: async (
            operation: Parameters<typeof actual.runLockWrite>[0],
          ): Promise<unknown> => {
            const result = await actual.runLockWrite(operation)
            if (failsAfterwards) throw new Error('The skill lock is damaged')
            return result
          },
        }
      })
      const { restoreDeletedSkills, startUndoWindow } =
        await import('./trashService')
      const id = await deleteSkill('checked')
      startUndoWindow([id])
      failsAfterwards = true

      // Act
      const answer = await restoreDeletedSkills([id])

      // Assert
      expect(answer.items).toEqual([
        { tombstoneId: id, result: { outcome: 'restored', notRestored: [] } },
      ])
      await expect(readdir(sourceDir)).resolves.toEqual(['checked'])
    })

    test('an undo that cannot start leaves the files in place and gives them a new window', async () => {
      // Arrange
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      await createSkill('blocked')
      let isLockBroken = false
      vi.doMock('./skillLockService', async () => {
        const actual =
          await vi.importActual<typeof SkillLockService>('./skillLockService')
        return {
          ...actual,
          runLockWrite: async (
            operation: Parameters<typeof actual.runLockWrite>[0],
          ) => {
            if (isLockBroken) throw new Error('The skill lock is damaged')
            return actual.runLockWrite(operation)
          },
        }
      })
      const { restoreDeletedSkills, startUndoWindow } =
        await import('./trashService')
      const id = await deleteSkill('blocked')
      startUndoWindow([id])
      isLockBroken = true

      // Act
      const firstTry = restoreDeletedSkills([id])
      await expect(firstTry).rejects.toThrow('The skill lock is damaged')
      isLockBroken = false
      const secondTry = await restoreDeletedSkills([id])

      // Assert
      expect(secondTry.items[0].result).toEqual({
        outcome: 'restored',
        notRestored: [],
      })
    })
  })

  describe('answers', () => {
    test('one skill that cannot come back does not stop the others, and the order stays', async () => {
      // Arrange
      await createSkill('taken')
      await createSkill('free')
      const { restoreDeletedSkills, startUndoWindow } =
        await import('./trashService')
      const takenId = await deleteSkill('taken')
      const freeId = await deleteSkill('free')
      const unknownId = toTombstoneId('1729180800000-unknown-deadbeef')
      startUndoWindow([takenId, freeId])
      await mkdir(join(sourceDir, 'taken'))

      // Act
      const answer = await restoreDeletedSkills([takenId, unknownId, freeId])

      // Assert
      expect(
        answer.items.map(({ tombstoneId, result }) => [
          tombstoneId,
          result.outcome,
        ]),
      ).toEqual([
        [takenId, 'error'],
        [unknownId, 'error'],
        [freeId, 'restored'],
      ])
      await expect(lstat(join(sourceDir, 'free'))).resolves.toBeDefined()
    })

    test('a skill is restored when only one of its links cannot come back, and that link has a reason', async () => {
      // Arrange
      await createSkill('linked')
      const { restoreDeletedSkills, startUndoWindow } =
        await import('./trashService')
      const id = await deleteSkill('linked')
      startUndoWindow([id])
      await writeFile(join(cursorDir, 'linked'), 'a file took the place')

      // Act
      const answer = await restoreDeletedSkills([id])

      // Assert
      expect(answer.items[0].result).toEqual({
        outcome: 'restored',
        notRestored: [
          {
            path: join(cursorDir, 'linked'),
            message: 'Something else is at this path now',
          },
        ],
      })
      await expect(lstat(join(sourceDir, 'linked'))).resolves.toBeDefined()
    })

    test('a skill with a read-only folder inside comes back whole, with its link', async () => {
      // Arrange: the staged files of such a skill cannot be deleted one by one.
      await createSkill('vendored')
      const vendorPath = join(sourceDir, 'vendored', 'vendor')
      await mkdir(vendorPath)
      await writeFile(join(vendorPath, 'x.txt'), 'x\n')
      await chmod(vendorPath, 0o555)
      const { restoreDeletedSkills, startUndoWindow } =
        await import('./trashService')
      const id = await deleteSkill('vendored')
      startUndoWindow([id])

      // Act
      const answer = await restoreDeletedSkills([id])

      // Assert
      expect(answer.items[0].result).toEqual({
        outcome: 'restored',
        notRestored: [],
      })
      await expect(readFile(join(vendorPath, 'x.txt'), 'utf8')).resolves.toBe(
        'x\n',
      )
      await expect(readlink(join(cursorDir, 'vendored'))).resolves.toBe(
        join(sourceDir, 'vendored'),
      )
      await chmod(vendorPath, 0o755)
    })

    test.each([
      { scenario: 'the copy works', isCopyBroken: false },
      { scenario: 'the copy stops halfway', isCopyBroken: true },
    ])(
      'never leaves half a skill behind when the trash is on another volume and $scenario',
      async ({ isCopyBroken }) => {
        // Arrange: a rename out of the trash folder reports another volume.
        mockFs((actual) => ({
          rename: async (from, to): Promise<void> => {
            const isLeavingTrash =
              String(from).startsWith(join(trashDir, '')) &&
              !String(to).startsWith(trashDir)
            if (isLeavingTrash) {
              throw Object.assign(new Error('other volume'), { code: 'EXDEV' })
            }
            return actual.rename(from, to)
          },
          cp: async (from, to, options): Promise<void> => {
            if (!isCopyBroken) return actual.cp(from, to, options)
            await actual.mkdir(to)
            await actual.writeFile(join(String(to), 'SKILL.md'), '# half\n')
            throw Object.assign(new Error('No space left on device'), {
              code: 'ENOSPC',
            })
          },
        }))
        await createSkill('moved')
        const { restoreDeletedSkills, startUndoWindow } =
          await import('./trashService')
        const id = await deleteSkill('moved')
        startUndoWindow([id])

        // Act
        const answer = await restoreDeletedSkills([id])

        // Assert: all of it, or nothing plus the place of the files.
        if (isCopyBroken) {
          expect(answer.items[0].result).toEqual({
            outcome: 'error',
            error: {
              message: `No space left on device. The files are in ${join(trashDir, id)}`,
              code: 'ENOSPC',
            },
          })
          await expect(readdir(sourceDir)).resolves.toEqual([])
          await expect(
            readFile(join(trashDir, id, 'source', 'SKILL.md'), 'utf8'),
          ).resolves.toBe('# moved\n')
        } else {
          expect(answer.items[0].result).toEqual({
            outcome: 'restored',
            notRestored: [],
          })
          await expect(readdir(sourceDir)).resolves.toEqual(['moved'])
          await expect(readdir(trashDir)).resolves.toEqual([])
        }
      },
    )

    test('a link that is already back counts as restored, and a link to another skill is named', async () => {
      // Arrange: during the countdown one tool recreates the right link, and
      // another one puts a different skill into the slot.
      await createSkill('relinked')
      await createSkill('replaced')
      await createSkill('other')
      const { restoreDeletedSkills, startUndoWindow } =
        await import('./trashService')
      const relinkedId = await deleteSkill('relinked')
      const replacedId = await deleteSkill('replaced')
      startUndoWindow([relinkedId, replacedId])
      await symlink(join(sourceDir, 'relinked'), join(cursorDir, 'relinked'))
      await symlink(join(sourceDir, 'other'), join(cursorDir, 'replaced'))

      // Act
      const answer = await restoreDeletedSkills([relinkedId, replacedId])

      // Assert
      expect(answer.items.map(({ result }) => result)).toEqual([
        { outcome: 'restored', notRestored: [] },
        {
          outcome: 'restored',
          notRestored: [
            {
              path: join(cursorDir, 'replaced'),
              message: 'Something else is at this path now',
            },
          ],
        },
      ])
    })

    test('says that the files are kept when the undo record is damaged, and that they are gone when the entry is', async () => {
      // Arrange
      await createSkill('damaged')
      await createSkill('missing')
      const { restoreDeletedSkills, startUndoWindow } =
        await import('./trashService')
      const damagedId = await deleteSkill('damaged')
      const missingId = await deleteSkill('missing')
      startUndoWindow([damagedId, missingId])
      await writeFile(join(trashDir, damagedId, 'manifest.json'), '{ broken')
      await rm(join(trashDir, missingId), { recursive: true })

      // Act
      const answer = await restoreDeletedSkills([damagedId, missingId])

      // Assert
      expect(answer.items.map(({ result }) => result)).toEqual([
        {
          outcome: 'error',
          error: {
            message: `Trash manifest corrupted. The files are in ${join(trashDir, damagedId)}`,
            code: 'EMANIFEST_CORRUPT',
          },
        },
        {
          outcome: 'error',
          error: {
            message: 'Trash entry missing. The files are gone',
            code: 'ENOENT',
          },
        },
      ])
    })

    test('a skill that is back stays restored when only the cleanup of its trash entry fails', async () => {
      // Arrange
      await createSkill('cleaned')
      mockFs((actual) => ({
        rm: async (path, options): Promise<void> => {
          // Only the entry itself, once its skill has moved out of it.
          if (/\.trash\/\d+-cleaned-\w+$/.test(String(path))) {
            throw new Error('busy')
          }
          return actual.rm(path, options)
        },
      }))
      const { restoreDeletedSkills, startUndoWindow } =
        await import('./trashService')
      const id = await deleteSkill('cleaned')
      startUndoWindow([id])

      // Act
      const answer = await restoreDeletedSkills([id])

      // Assert
      expect(answer.items[0].result).toEqual({
        outcome: 'restored',
        notRestored: [],
      })
    })

    test('warns to copy the files when neither the undo nor the marker that protects them worked', async () => {
      // Arrange
      await createSkill('unprotected')
      let isDiskFull = false
      mockFs((actual) => ({
        writeFile: async (path, data, options): Promise<void> => {
          if (isDiskFull) throw new Error('no space left')
          return actual.writeFile(path, data, options)
        },
      }))
      const { restoreDeletedSkills, startUndoWindow } =
        await import('./trashService')
      const id = await deleteSkill('unprotected')
      startUndoWindow([id])
      await mkdir(join(sourceDir, 'unprotected'))
      isDiskFull = true

      // Act
      const answer = await restoreDeletedSkills([id])

      // Assert
      expect(answer.items[0].result).toEqual({
        outcome: 'error',
        error: {
          message: `A skill already exists at the original path. The files are in ${join(trashDir, id)}. Copy the files before you quit the app`,
          code: 'EEXIST',
        },
      })
    })
  })

  describe('a delete that stops halfway', () => {
    test('puts earlier links back when a later agent folder cannot be read', async () => {
      // Arrange: Windsurf comes after Cursor in the agent order.
      await createSkill('unreadable')
      const windsurfLink = join(
        tempHome,
        '.codeium',
        'windsurf',
        'skills',
        'unreadable',
      )
      mockFs((actual) => ({
        lstat: (async (path: string, options?: object) => {
          if (String(path) === windsurfLink) {
            throw Object.assign(new Error('permission denied'), {
              code: 'EACCES',
            })
          }
          return actual.lstat(path, options)
        }) as typeof actual.lstat,
      }))

      // Act
      const attempt = deleteSkill('unreadable')

      // Assert
      await expect(attempt).rejects.toThrow(
        'Failed to inspect symlink: permission denied',
      )
      await expect(readlink(join(cursorDir, 'unreadable'))).resolves.toBe(
        join(sourceDir, 'unreadable'),
      )
      await expect(lstat(join(sourceDir, 'unreadable'))).resolves.toBeDefined()
      await expect(readdir(trashDir)).resolves.toEqual([])
    })

    test('keeps every link when the trash folder cannot be created', async () => {
      // Arrange
      await createSkill('no-trash')
      mockFs((actual) => ({
        mkdir: (async (path: string, options?: object) => {
          if (String(path).includes('/.trash/')) throw new Error('disk is full')
          return actual.mkdir(path, options)
        }) as typeof actual.mkdir,
      }))

      // Act
      const attempt = deleteSkill('no-trash')

      // Assert
      await expect(attempt).rejects.toThrow('disk is full')
      await expect(readlink(join(cursorDir, 'no-trash'))).resolves.toBe(
        join(sourceDir, 'no-trash'),
      )
    })

    test('names the links it could not put back', async () => {
      // Arrange: the source cannot move, and the link cannot be created again.
      await createSkill('stuck')
      const linkPath = join(cursorDir, 'stuck')
      mockFs((actual) => ({
        rename: async (oldPath, newPath): Promise<void> => {
          if (String(oldPath) === join(sourceDir, 'stuck')) {
            throw Object.assign(new Error('permission denied'), {
              code: 'EACCES',
            })
          }
          return actual.rename(oldPath, newPath)
        },
        symlink: async (target, path, type): Promise<void> => {
          if (String(path) === linkPath) throw new Error('permission denied')
          return actual.symlink(target, path, type)
        },
      }))

      // Act
      const attempt = deleteSkill('stuck')

      // Assert
      await expect(attempt).rejects.toThrow(
        `1 symlink could not be put back: ${linkPath}`,
      )
    })
  })
})
