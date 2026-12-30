import type * as NodeFs from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest'

import type { ProtectionStatus } from '@/shared/protection'
import { toAbsolutePath, toSkillName } from '@/shared/types'

/**
 * Stops the app after a chosen number of disk changes. From then on every disk
 * call fails, because a killed process cannot tidy up either.
 */
const killSwitch = vi.hoisted(() => ({
  changesLeft: Number.POSITIVE_INFINITY,
  isKilled: false,
  /** Runs once, right before a chosen disk call. Acts as another program. */
  interlude: null as null | {
    isBefore: (name: string, path: unknown) => boolean
    run: () => Promise<void>
  },
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  const changing = new Set([
    'chmod',
    'copyFile',
    'link',
    'mkdir',
    'rename',
    'rm',
    'rmdir',
    'symlink',
    'unlink',
    'writeFile',
  ])
  return Object.fromEntries(
    Object.entries(actual).map(([name, value]) => {
      if (typeof value !== 'function') return [name, value]
      const call = async (...args: unknown[]): Promise<unknown> => {
        if (!killSwitch.isKilled && changing.has(name)) {
          if (killSwitch.changesLeft === 0) killSwitch.isKilled = true
          else killSwitch.changesLeft -= 1
        }
        if (killSwitch.isKilled) throw new Error('killed')
        if (killSwitch.interlude?.isBefore(name, args[0])) {
          const { run } = killSwitch.interlude
          killSwitch.interlude = null
          await run()
        }
        return Reflect.apply(value, actual, args)
      }
      return [name, call]
    }),
  )
})

// Waiting for the disk matters for a power cut, not for a killed process, and it takes
// nearly all the time of these tests.
vi.mock('@/main/utils/fsyncPath', () => ({
  fsyncPathOrThrow: async () => undefined,
}))

const {
  createProtectionTestHome,
  deleteByForce,
  isRoot,
  readMode,
  readSkill,
  removeTestHome,
  resetTestHome,
  writeSkill,
} = await import('./protectionTestHome')

const testHome = createProtectionTestHome('skills-protect-kill-')

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeOs>()),
  homedir: () => testHome.home,
}))
vi.mock('os', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeOs>()),
  homedir: () => testHome.home,
}))

const fs = await import('node:fs/promises')
const service = await import('./protectionService')
const { openRecordStore } = await import('./protectionRecords')
const { makeReadable, readTree } = await import('./folderTree')

const rexPath = toAbsolutePath(join(testHome.sourceDir, 'rex'))
const linkPath = join(testHome.cursorDir, 'rex')
const FIRST_FILES = { 'SKILL.md': '# First', 'docs/notes.md': 'first notes' }
/** Far above the longest action, so a loop that never ends fails the test. */
const MAX_CHANGES = 200
/** Write the new time to a temporary file, then rename it. */
const CHANGES_TO_NOTE_THE_PICK = 2

/** Protect `rex` with one agent link. */
async function protectRex(): Promise<void> {
  await service.protectFolder({ path: rexPath, skillName: toSkillName('rex') })
}

/** The only record, or undefined when there is none. */
async function readStatus(): Promise<ProtectionStatus | undefined> {
  return (await service.checkProtection()).records.at(0)
}

/**
 * Run an action again and again, killing it one disk change later each time,
 * until it gets through.
 * @returns How many different kill points were tried.
 */
async function killAtEveryStep(options: {
  arrange: () => Promise<void>
  act: () => Promise<unknown>
  /** @param finishedChanges - Disk changes the action made before it was killed. */
  assertAfterKill: (finishedChanges: number) => Promise<void>
}): Promise<number> {
  for (let changes = 0; changes < MAX_CHANGES; changes++) {
    await resetTestHome(testHome)
    await writeSkill(rexPath, FIRST_FILES)
    await fs.symlink(rexPath, linkPath)
    await options.arrange()
    killSwitch.changesLeft = changes
    const wasKilled = await options.act().then(
      () => false,
      () => true,
    )
    const didReachKillPoint = killSwitch.isKilled
    killSwitch.changesLeft = Number.POSITIVE_INFINITY
    killSwitch.isKilled = false
    if (!didReachKillPoint) {
      expect(wasKilled).toBe(false)
      return changes
    }
    // The next launch.
    await service.finishInterruptedWork()
    await options.assertAfterKill(changes)
  }
  throw new Error('The action never finished.')
}

/**
 * SKILL.md of everything the app keeps: each version, which has to be a whole skill,
 * and the files of a cut-off Restore that are in no version.
 */
async function readKeptTexts(id: ProtectionStatus['id']): Promise<string[]> {
  const recordFolder = join(testHome.storeDir, id)
  const versionsFolder = join(recordFolder, 'versions')
  const versions = await fs.readdir(versionsFolder)
  for (const version of versions) {
    expect(
      await readSkill(toAbsolutePath(join(versionsFolder, version, 'files'))),
    ).toHaveProperty(['docs/notes.md'])
  }
  const rescuedFolder = join(recordFolder, 'rescued')
  const rescued = await fs.readdir(rescuedFolder).catch(() => [])
  const files = [
    ...versions.map((version) =>
      join(versionsFolder, version, 'files/SKILL.md'),
    ),
    ...rescued.map((name) => join(rescuedFolder, name, 'SKILL.md')),
  ]
  const texts = await Promise.all(
    files.map(async (path) => fs.readFile(path, 'utf8').catch(() => null)),
  )
  return texts.filter((text) => text !== null).sort()
}

/** Prove that the folder, its link and its state are as a finished action leaves them. */
async function expectProtectedWith(
  files: Record<string, string>,
): Promise<void> {
  await expectProtectedWithoutLink(files)
  expect(await fs.readlink(linkPath)).toBe(rexPath)
}

/** The same for a skill that no agent has a link to. */
async function expectProtectedWithoutLink(
  files: Record<string, string>,
): Promise<void> {
  const status = await readStatus()
  expect(status?.state).toBe('protected')
  expect(await readSkill(rexPath)).toEqual(files)
  expect(readMode(join(rexPath, 'docs'))).toBe('555')
  // Nothing unfinished is left in the skills folder or in the store.
  expect(await fs.readdir(testHome.sourceDir)).toEqual(['rex'])
  expect(await fs.readdir(testHome.storeDir)).toHaveLength(1)
}

const FIRST_CONTENT = {
  'SKILL.md': '# First',
  'docs/': 'folder',
  'docs/notes.md': 'first notes',
}

// Each test runs one action up to 80 times, with hundreds of disk calls each time. That
// takes seconds, but minutes while the disk of the Mac is busy with something else. A
// loop that never ends fails at MAX_CHANGES.
describe.skipIf(isRoot)(
  'Protect when the app is killed',
  { timeout: 240_000 },
  () => {
    beforeEach(() => {
      openRecordStore(testHome.userData)
    })
    afterAll(async () => {
      openRecordStore(null)
      await removeTestHome(testHome)
    })

    test('Protect can be pressed again after a stop at any step', async () => {
      // Act
      const killPoints = await killAtEveryStep({
        arrange: async () => undefined,
        act: protectRex,
        assertAfterKill: async () => {
          // Assert: the files are whole, and Protected is never claimed too early.
          expect(await readSkill(rexPath)).toEqual(FIRST_CONTENT)
          const status = await readStatus()
          if (status?.state === 'protected') {
            expect(status.versions).toHaveLength(1)
            await expect(fs.rm(rexPath, { recursive: true })).rejects.toThrow()
          }
          if (status?.state === 'needs-repair') {
            await service.repairFolder(status.id)
          } else await protectRex()
          await expectProtectedWith(FIRST_CONTENT)
        },
      })

      // Assert
      expect(killPoints).toBeGreaterThan(10)
    })

    test('Restore over the current files can be pressed again after a stop at any step', async () => {
      // Arrange
      let chosen: ProtectionStatus['versions'][number]['id']
      let id: ProtectionStatus['id']

      // Act
      const killPoints = await killAtEveryStep({
        arrange: async () => {
          await protectRex()
          // A full list, with the chosen version next in line to be dropped.
          for (const text of ['b', 'c', 'd', 'e', 'f']) {
            await fs.writeFile(join(rexPath, 'SKILL.md'), text)
            await service.checkProtection()
          }
          await fs.writeFile(join(rexPath, 'SKILL.md'), 'unsaved')
          const status = await readStatus()
          if (!status) throw new Error('rex is not protected')
          id = status.id
          chosen = status.versions[4].id
          await fs.writeFile(join(rexPath, 'SKILL.md'), 'newest')
        },
        act: async () => service.restoreVersion(id, chosen),
        assertAfterKill: async (finishedChanges) => {
          // Assert: a finished-looking folder is either untouched or restored.
          const status = await readStatus()
          if (status?.state === 'protected') {
            expect(['newest', 'c']).toContain(
              (await readSkill(rexPath))['SKILL.md'],
            )
          }
          // The picked version was the next one to be dropped. Restore notes the
          // pick first, with two changes. From then on it stays.
          if (finishedChanges >= CHANGES_TO_NOTE_THE_PICK) {
            expect(status?.versions.map((version) => version.id)).toContain(
              chosen,
            )
            await service.restoreVersion(id, chosen)
            await expectProtectedWith({ ...FIRST_CONTENT, 'SKILL.md': 'c' })
          }
          // The edit made just before Restore is never lost, and a folder that was
          // half emptied never becomes a version.
          const texts = await Promise.all(
            ((await readStatus())?.versions ?? []).map(async (version) =>
              fs.readFile(
                join(
                  testHome.storeDir,
                  id,
                  'versions',
                  version.id,
                  'files/SKILL.md',
                ),
                'utf8',
              ),
            ),
          )
          expect(texts).toContain('newest')
          expect(texts).toContain('# First')
        },
      })

      // Assert
      expect(killPoints).toBeGreaterThan(15)
    })

    test.each([
      {
        action: 'Repair',
        finish: async (id: ProtectionStatus['id']): Promise<void> =>
          service.repairFolder(id),
        folderMode: '555',
      },
      {
        action: 'Unprotect',
        finish: async (id: ProtectionStatus['id']): Promise<void> =>
          service.unprotectFolder(id),
        folderMode: '755',
      },
    ])(
      '$action finishes a Restore that was stopped at any step, and never keeps half of the files',
      async ({ finish, folderMode }) => {
        // Arrange
        let status: ProtectionStatus | undefined

        // Act
        const killPoints = await killAtEveryStep({
          arrange: async () => {
            await protectRex()
            await fs.writeFile(join(rexPath, 'SKILL.md'), 'second')
            status = await readStatus()
          },
          act: async () => {
            if (!status) throw new Error('rex is not protected')
            await service.restoreVersion(status.id, status.versions[1].id)
          },
          assertAfterKill: async () => {
            const after = await readStatus()
            if (!after) throw new Error('The record is gone')
            const { 'SKILL.md': found } = await readSkill(rexPath)
            const isWhole = after.state === 'protected'
            if (isWhole) expect(['second', '# First']).toContain(found)
            await finish(after.id)

            // Assert: all files of one version, and no version of its own for the mix.
            expect(await readSkill(rexPath)).toEqual({
              ...FIRST_CONTENT,
              'SKILL.md': isWhole ? found : '# First',
            })
            expect(readMode(join(rexPath, 'docs'))).toBe(folderMode)
            expect(
              await fs.readdir(join(testHome.storeDir, after.id, 'versions')),
            ).toHaveLength(2)
          },
        })

        // Assert
        expect(killPoints).toBeGreaterThan(15)
      },
    )

    test('Repair keeps an edit that was made after a Restore was stopped at any step', async () => {
      // Arrange
      let status: ProtectionStatus | undefined
      let stops = 0

      // Act
      await killAtEveryStep({
        arrange: async () => {
          await protectRex()
          await fs.writeFile(join(rexPath, 'SKILL.md'), 'second')
          status = await readStatus()
        },
        act: async () => {
          if (!status) throw new Error('rex is not protected')
          await service.restoreVersion(status.id, status.versions[1].id)
        },
        assertAfterKill: async () => {
          const after = await readStatus()
          if (after?.state !== 'needs-repair') return
          stops += 1
          await fs.writeFile(join(rexPath, 'SKILL.md'), 'written later')
          await service.repairFolder(after.id)

          // Assert
          expect(await readSkill(rexPath)).toEqual(FIRST_CONTENT)
          expect(await readKeptTexts(after.id)).toEqual([
            '# First',
            'second',
            'written later',
          ])
        },
      })

      // Assert
      expect(stops).toBeGreaterThan(3)
    })

    test('nobody else can look into the folder in which Restore works', async () => {
      // Arrange
      await resetTestHome(testHome)
      await writeSkill(rexPath, FIRST_FILES)
      await protectRex()
      const status = await readStatus()
      if (!status) throw new Error('rex is not protected')
      const workFolder = join(testHome.sourceDir, `.restore-${status.id}`)
      let mode = ''
      killSwitch.interlude = {
        isBefore: (name, path) =>
          name === 'rename' && path === join(rexPath, 'SKILL.md'),
        run: async (): Promise<void> => {
          mode = readMode(workFolder)
        },
      }

      // Act
      await service.restoreVersion(status.id, status.versions[0].id)

      // Assert
      expect(mode).toBe('700')
      expect(await fs.readdir(testHome.sourceDir)).toEqual(['rex'])
    })

    test('a stopped Restore of a missing skill does not take its folder `old` for something else', async () => {
      // Arrange
      await resetTestHome(testHome)
      await writeSkill(rexPath, { 'SKILL.md': '# Rex', 'old/notes.md': 'old' })
      await protectRex()
      const status = await readStatus()
      if (!status) throw new Error('rex is not protected')
      await deleteByForce(rexPath)
      killSwitch.interlude = {
        isBefore: (name, path) =>
          name === 'rename' && String(path).includes('.restore-'),
        run: async () => {
          killSwitch.isKilled = true
          throw new Error('killed')
        },
      }
      await expect(
        service.restoreVersion(status.id, status.versions[0].id),
      ).rejects.toThrow('killed')
      killSwitch.isKilled = false

      // Act
      await service.finishInterruptedWork()

      // Assert
      const after = await readStatus()
      expect(after?.state).toBe('missing')
      expect(after?.versions).toHaveLength(1)
    })

    test('an edit after a finished Restore becomes a version, also when the clean-up was cut off', async () => {
      // Arrange
      await resetTestHome(testHome)
      await writeSkill(rexPath, FIRST_FILES)
      await protectRex()
      await fs.writeFile(join(rexPath, 'SKILL.md'), 'second')
      const status = await readStatus()
      if (!status) throw new Error('rex is not protected')
      const first = status.versions[1].id
      const checked = join(
        testHome.sourceDir,
        `.restore-${status.id}`,
        'checked',
      )
      killSwitch.interlude = {
        isBefore: (name, path) =>
          name === 'unlink' && String(path).startsWith(checked),
        run: async (): Promise<void> => {
          killSwitch.isKilled = true
          throw new Error('killed')
        },
      }
      await service.restoreVersion(status.id, first)
      killSwitch.isKilled = false
      expect((await fs.lstat(checked)).isDirectory()).toBe(true)
      await fs.writeFile(join(rexPath, 'SKILL.md'), 'third')

      // Act
      await service.restoreVersion(status.id, first)

      // Assert
      const after = await readStatus()
      expect(after?.versions).toHaveLength(3)
      expect(after?.rescuedPath).toBeUndefined()
      expect(await readKeptTexts(status.id)).toEqual([
        '# First',
        'second',
        'third',
      ])
    })

    describe('an editor that saves during a Restore', () => {
      let id: ProtectionStatus['id']
      let first: ProtectionStatus['versions'][number]['id']

      beforeEach(async () => {
        await resetTestHome(testHome)
        await writeSkill(rexPath, FIRST_FILES)
        await protectRex()
        await fs.writeFile(join(rexPath, 'SKILL.md'), 'second')
        const status = await readStatus()
        if (!status) throw new Error('rex is not protected')
        id = status.id
        first = status.versions[1].id
      })

      test('stops it when the edit came after the backup, and keeps the edit', async () => {
        // Arrange
        killSwitch.interlude = {
          isBefore: (name, path) =>
            name === 'rename' && path === join(rexPath, 'SKILL.md'),
          run: async (): Promise<void> =>
            fs.writeFile(join(rexPath, 'SKILL.md'), 'last edit'),
        }

        // Act
        const restore = service.restoreVersion(id, first)

        // Assert
        await expect(restore).rejects.toThrow(
          'The files changed while they were copied.',
        )
        expect((await readSkill(rexPath))['SKILL.md']).toBe('last edit')
        expect((await readStatus())?.state).toBe('protected')
      })

      test('keeps the edit in the skill and then in the backups when the app died right after it', async () => {
        // Arrange: the edited file is moved out, and nothing after that happens.
        killSwitch.interlude = {
          isBefore: (name, path) =>
            name === 'rename' && path === join(rexPath, 'SKILL.md'),
          run: async (): Promise<void> => {
            await fs.writeFile(join(rexPath, 'SKILL.md'), 'last edit')
            killSwitch.changesLeft = 0
          },
        }
        await expect(service.restoreVersion(id, first)).rejects.toThrow(
          'killed',
        )
        killSwitch.changesLeft = Number.POSITIVE_INFINITY
        killSwitch.isKilled = false

        // Act
        await service.finishInterruptedWork()

        // Assert: the skill is as before the Restore, and Repair saves it first.
        expect(await readSkill(rexPath)).toEqual({
          ...FIRST_CONTENT,
          'SKILL.md': 'last edit',
        })
        await service.repairFolder(id)
        expect(await readKeptTexts(id)).toEqual([
          '# First',
          'last edit',
          'second',
        ])
        await expectProtectedWithoutLink(FIRST_CONTENT)
      })

      test('puts the skill back whole when the app died with half of it moved out', async () => {
        // Arrange: SKILL.md is out, and an edited file is still in the skill.
        killSwitch.interlude = {
          isBefore: (name, path) =>
            name === 'rename' && path === join(rexPath, 'SKILL.md'),
          run: async (): Promise<void> => {
            await fs.writeFile(join(rexPath, 'docs/notes.md'), 'last edit')
            killSwitch.changesLeft = 0
          },
        }
        await expect(service.restoreVersion(id, first)).rejects.toThrow(
          'killed',
        )
        killSwitch.changesLeft = Number.POSITIVE_INFINITY
        killSwitch.isKilled = false
        await fs.chmod(rexPath, 0o777)

        // Act
        await service.finishInterruptedWork()

        // Assert
        expect(await readSkill(rexPath)).toEqual({
          ...FIRST_CONTENT,
          'SKILL.md': 'second',
          'docs/notes.md': 'last edit',
        })
        expect(readMode(rexPath)).toBe('755')
      })

      test('keeps the edit beside the backups when its file was made again after the app died', async () => {
        // Arrange
        killSwitch.interlude = {
          isBefore: (name, path) =>
            name === 'rename' && path === join(rexPath, 'SKILL.md'),
          run: async (): Promise<void> => {
            await fs.writeFile(join(rexPath, 'SKILL.md'), 'last edit')
            killSwitch.changesLeft = 0
          },
        }
        await expect(service.restoreVersion(id, first)).rejects.toThrow(
          'killed',
        )
        killSwitch.changesLeft = Number.POSITIVE_INFINITY
        killSwitch.isKilled = false
        await fs.writeFile(join(rexPath, 'SKILL.md'), 'made again')

        // Act
        await service.finishInterruptedWork()

        // Assert: a part of a skill is no version.
        const recordFolder = join(testHome.storeDir, id)
        const [rescued] = await fs.readdir(join(recordFolder, 'rescued'))
        expect(
          await readSkill(
            toAbsolutePath(join(recordFolder, 'rescued', rescued)),
          ),
        ).toEqual({
          'SKILL.md': 'last edit',
        })
        expect(await fs.readdir(join(recordFolder, 'versions'))).toHaveLength(2)
        expect((await readSkill(rexPath))['SKILL.md']).toBe('made again')
        // Repair goes forward, and the file that was made again is kept too.
        await service.repairFolder(id)
        await expectProtectedWithoutLink(FIRST_CONTENT)
        expect(await readKeptTexts(id)).toEqual([
          '# First',
          'last edit',
          'made again',
          'second',
        ])
      })

      test('Unprotect first shows the files that no backup has', async () => {
        // Arrange: stopped in the middle of the new content, and then edited.
        const newContent = join(testHome.sourceDir, `.restore-${id}`, 'new')
        killSwitch.interlude = {
          isBefore: (name, path) => name === 'readdir' && path === newContent,
          run: async (): Promise<void> => {
            killSwitch.interlude = {
              isBefore: (name, path) =>
                name === 'link' && path === join(newContent, 'SKILL.md'),
              run: async () => {
                killSwitch.isKilled = true
                throw new Error('killed')
              },
            }
          },
        }
        await expect(service.restoreVersion(id, first)).rejects.toThrow(
          'killed',
        )
        killSwitch.isKilled = false
        await fs.writeFile(join(rexPath, 'SKILL.md'), 'written later')

        // Act
        const unprotect = service.unprotectFolder(id)

        // Assert
        await expect(unprotect).rejects.toThrow(
          'Files that are in no backup were kept',
        )
        expect((await readStatus())?.rescuedPath).toBeDefined()
        await service.unprotectFolder(id)
        expect(await readSkill(rexPath)).toEqual(FIRST_CONTENT)
        expect(await readStatus()).toBeUndefined()
      })

      /** Stop a Restore right after SKILL.md, with an edit in it, was moved out. */
      async function stopWithEditMovedOut(): Promise<void> {
        killSwitch.interlude = {
          isBefore: (name, path) =>
            name === 'rename' && path === join(rexPath, 'SKILL.md'),
          run: async (): Promise<void> => {
            await fs.writeFile(join(rexPath, 'SKILL.md'), 'last edit')
            killSwitch.changesLeft = 0
          },
        }
        await expect(service.restoreVersion(id, first)).rejects.toThrow(
          'killed',
        )
        killSwitch.changesLeft = Number.POSITIVE_INFINITY
        killSwitch.isKilled = false
      }

      test('puts the content back later when the skill is away at the next launch', async () => {
        // Arrange
        await stopWithEditMovedOut()
        const away = join(testHome.home, 'away')
        await fs.rename(rexPath, away)
        await service.finishInterruptedWork()
        await fs.rename(away, rexPath)

        // Act
        await service.finishInterruptedWork()

        // Assert
        expect(await readSkill(rexPath)).toEqual({
          ...FIRST_CONTENT,
          'SKILL.md': 'last edit',
        })
      })

      test('goes forward when the app died between the two ways out of a stopped Restore', async () => {
        // Arrange: a file was made again, so not everything can go back.
        await stopWithEditMovedOut()
        await fs.writeFile(join(rexPath, 'SKILL.md'), 'made again')
        killSwitch.interlude = {
          isBefore: (name, path) =>
            name === 'copyFile' && String(path).includes('/old/'),
          run: async () => {
            killSwitch.isKilled = true
            throw new Error('killed')
          },
        }
        await service.finishInterruptedWork()
        killSwitch.isKilled = false
        expect(
          await fs.readdir(join(testHome.sourceDir, `.restore-${id}`)),
        ).toEqual(expect.arrayContaining(['checked', 'new', 'old']))

        // Act
        await service.repairFolder(id)

        // Assert
        await expectProtectedWithoutLink(FIRST_CONTENT)
        expect(await readKeptTexts(id)).toEqual([
          '# First',
          'last edit',
          'made again',
          'second',
        ])
      })

      test('keeps an edit of a file that was just put into place, also when the file is gone again', async () => {
        // Arrange: the app dies between the two names of the file.
        killSwitch.interlude = {
          isBefore: (name, path) =>
            name === 'unlink' && String(path).endsWith('/new/SKILL.md'),
          run: async () => {
            killSwitch.isKilled = true
            throw new Error('killed')
          },
        }
        await expect(service.restoreVersion(id, first)).rejects.toThrow(
          'killed',
        )
        killSwitch.isKilled = false
        await fs.writeFile(join(rexPath, 'SKILL.md'), 'last edit')
        await fs.unlink(join(rexPath, 'SKILL.md'))

        // Act
        await service.repairFolder(id)

        // Assert
        await expectProtectedWithoutLink(FIRST_CONTENT)
        expect(await readKeptTexts(id)).toEqual([
          '# First',
          'last edit',
          'second',
        ])
      })

      test('puts nothing back into a skill whose Restore was finished', async () => {
        // Arrange: a clean-up that was cut off left old content behind.
        await service.restoreVersion(id, first)
        const workFolder = join(testHome.sourceDir, `.restore-${id}`)
        await writeSkill(join(workFolder, 'old'), { 'extra.md': 'second' })

        // Act
        await service.finishInterruptedWork()

        // Assert
        await expectProtectedWithoutLink(FIRST_CONTENT)
      })

      test('Delete backups leaves a file alone that has the name of its work folder', async () => {
        // Arrange
        const stranger = join(testHome.sourceDir, `.restore-${id}`)
        await fs.writeFile(stranger, 'mine')
        await deleteByForce(rexPath)

        // Act
        await service.deleteBackups(id)

        // Assert
        expect(await fs.readFile(stranger, 'utf8')).toBe('mine')
      })

      test('keeps a save that an editor makes while its old file is being kept', async () => {
        // Arrange
        await stopWithEditMovedOut()
        await deleteByForce(rexPath)
        const oldFile = join(
          testHome.sourceDir,
          `.restore-${id}`,
          'old/SKILL.md',
        )
        killSwitch.interlude = {
          isBefore: (name, path) =>
            name === 'rename' && String(path).includes('/rescued/.'),
          run: async (): Promise<void> =>
            fs.writeFile(oldFile, 'saved once more'),
        }

        // Act
        await service.restoreVersion(id, first)

        // Assert
        await expectProtectedWithoutLink(FIRST_CONTENT)
        expect(await readKeptTexts(id)).toEqual([
          '# First',
          'last edit',
          'saved once more',
          'second',
        ])
      })

      test('keeps the last save also when an editor went back to it while its old file was being kept', async () => {
        // Arrange
        await stopWithEditMovedOut()
        await deleteByForce(rexPath)
        const oldFile = join(
          testHome.sourceDir,
          `.restore-${id}`,
          'old/SKILL.md',
        )
        killSwitch.interlude = {
          isBefore: (name, path) =>
            name === 'copyFile' && String(path) === oldFile,
          run: async (): Promise<void> => {
            await fs.writeFile(oldFile, 'tried out')
            killSwitch.interlude = {
              isBefore: (name, path) =>
                name === 'rename' && String(path).includes('/rescued/.'),
              run: async (): Promise<void> =>
                fs.writeFile(oldFile, 'last edit'),
            }
          },
        }

        // Act
        await service.restoreVersion(id, first)

        // Assert
        expect(await readKeptTexts(id)).toEqual([
          '# First',
          'last edit',
          'second',
          'tried out',
        ])
      })

      test('keeps a file that another program adds while the old files are being kept', async () => {
        // Arrange
        await stopWithEditMovedOut()
        await deleteByForce(rexPath)
        const mixed = join(testHome.sourceDir, `.restore-${id}`, 'mixed')
        await fs.mkdir(mixed)
        killSwitch.interlude = {
          isBefore: (name, path) =>
            name === 'rename' && String(path).includes('/rescued/.'),
          run: async (): Promise<void> =>
            fs.writeFile(join(mixed, 'SKILL.md'), 'came late'),
        }

        // Act
        await service.restoreVersion(id, first)

        // Assert
        expect(await readKeptTexts(id)).toEqual([
          '# First',
          'came late',
          'last edit',
          'second',
        ])
      })

      test('keeps a save that an editor makes while the old files are being deleted', async () => {
        // Arrange
        const checked = join(testHome.sourceDir, `.restore-${id}`, 'checked')
        killSwitch.interlude = {
          isBefore: (name, path) =>
            name === 'unlink' && path === join(checked, 'docs/notes.md'),
          run: async (): Promise<void> =>
            fs.writeFile(join(checked, 'SKILL.md'), 'at the last moment'),
        }

        // Act
        await service.restoreVersion(id, first)

        // Assert
        await expectProtectedWithoutLink(FIRST_CONTENT)
        expect(await readKeptTexts(id)).toEqual([
          '# First',
          'at the last moment',
          'second',
        ])
      })

      test('keeps a new file that comes in while the old files are being deleted', async () => {
        // Arrange
        const lateFolder = join(
          testHome.sourceDir,
          `.restore-${id}`,
          'checked/docs',
        )
        killSwitch.interlude = {
          isBefore: (name, path) => name === 'rmdir' && path === lateFolder,
          run: async (): Promise<void> =>
            fs.writeFile(join(lateFolder, 'late.md'), 'late'),
        }

        // Act
        await service.restoreVersion(id, first)

        // Assert
        await expectProtectedWithoutLink(FIRST_CONTENT)
        const rescuedFolder = join(testHome.storeDir, id, 'rescued')
        const [rescued] = await fs.readdir(rescuedFolder)
        expect(
          await readSkill(toAbsolutePath(join(rescuedFolder, rescued))),
        ).toHaveProperty(['docs/late.md'], 'late')
      })

      test('deletes nothing that Restore did not put into its work folder', async () => {
        // Arrange
        const workFolder = toAbsolutePath(
          join(testHome.sourceDir, `.restore-${id}`),
        )
        await fs.mkdir(workFolder)
        await fs.writeFile(join(workFolder, 'mine.txt'), 'mine')

        // Act
        await service.restoreVersion(id, first)

        // Assert
        expect(await readSkill(rexPath)).toEqual(FIRST_CONTENT)
        expect((await readStatus())?.state).toBe('protected')
        expect(await readSkill(workFolder)).toEqual({ 'mine.txt': 'mine' })
      })

      test('Restore of a missing skill leaves alone what it did not put into its work folder', async () => {
        // Arrange
        const workFolder = toAbsolutePath(
          join(testHome.sourceDir, `.restore-${id}`),
        )
        await fs.mkdir(workFolder)
        await fs.writeFile(join(workFolder, 'mine.txt'), 'mine')
        await deleteByForce(rexPath)

        // Act
        await service.restoreVersion(id, first)

        // Assert
        expect(await readSkill(rexPath)).toEqual(FIRST_CONTENT)
        expect(await readSkill(workFolder)).toEqual({ 'mine.txt': 'mine' })
      })

      test('Delete backups stops at a file that comes in while it deletes, and shows it at the next try', async () => {
        // Arrange
        await stopWithEditMovedOut()
        await deleteByForce(rexPath)
        await expect(service.deleteBackups(id)).rejects.toThrow(
          'Files that are in no backup were kept',
        )
        const oldFolder = toAbsolutePath(
          join(testHome.sourceDir, `.restore-${id}`, 'old'),
        )
        killSwitch.interlude = {
          isBefore: (name, path) => name === 'rmdir' && path === oldFolder,
          run: async (): Promise<void> =>
            fs.writeFile(join(oldFolder, 'late.md'), 'late'),
        }

        // Act
        const deletion = service.deleteBackups(id)

        // Assert
        await expect(deletion).rejects.toThrow(
          'The files changed while they were copied.',
        )
        expect(await readSkill(oldFolder)).toEqual({ 'late.md': 'late' })
        await expect(service.deleteBackups(id)).rejects.toThrow(
          'Files that are in no backup were kept',
        )
        await service.deleteBackups(id)
        expect(await readStatus()).toBeUndefined()
      })

      test('a skill that comes back after a cut-off Delete backups gets whole again, and no part of it becomes a version', async () => {
        // Arrange: the skill is away, and Delete backups stops half way.
        await stopWithEditMovedOut()
        const away = join(testHome.home, 'away')
        await fs.rename(rexPath, away)
        await expect(service.deleteBackups(id)).rejects.toThrow(
          'Files that are in no backup were kept',
        )
        const oldFolder = join(testHome.sourceDir, `.restore-${id}`, 'old')
        killSwitch.interlude = {
          isBefore: (name, path) => name === 'rmdir' && path === oldFolder,
          run: async (): Promise<void> =>
            fs.writeFile(join(oldFolder, 'late.md'), 'late'),
        }
        await expect(service.deleteBackups(id)).rejects.toThrow(
          'The files changed while they were copied.',
        )
        await fs.rename(away, rexPath)

        // Act
        await service.repairFolder(id)

        // Assert
        await expectProtectedWithoutLink(FIRST_CONTENT)
        const versionsFolder = join(testHome.storeDir, id, 'versions')
        for (const version of await fs.readdir(versionsFolder)) {
          expect(
            await readSkill(
              toAbsolutePath(join(versionsFolder, version, 'files')),
            ),
          ).toHaveProperty(['SKILL.md'])
        }
      })

      test('Delete backups stops at a folder that comes in while it deletes another one', async () => {
        // Arrange
        await stopWithEditMovedOut()
        await deleteByForce(rexPath)
        await expect(service.deleteBackups(id)).rejects.toThrow(
          'Files that are in no backup were kept',
        )
        const workFolder = join(testHome.sourceDir, `.restore-${id}`)
        const lateFile = join(workFolder, 'mixed/late.md')
        killSwitch.interlude = {
          isBefore: (name, path) =>
            name === 'rmdir' && path === join(workFolder, 'new'),
          run: async (): Promise<void> => {
            await fs.mkdir(join(workFolder, 'mixed'))
            await fs.writeFile(lateFile, 'late')
          },
        }

        // Act
        const deletion = service.deleteBackups(id)

        // Assert
        await expect(deletion).rejects.toThrow(
          'The files changed while they were copied.',
        )
        expect(await fs.readFile(lateFile, 'utf8')).toBe('late')
        expect(await readStatus()).toBeDefined()
      })

      test('Delete backups stops at a folder that comes back after it was deleted', async () => {
        // Arrange
        await stopWithEditMovedOut()
        await deleteByForce(rexPath)
        await expect(service.deleteBackups(id)).rejects.toThrow(
          'Files that are in no backup were kept',
        )
        const workFolder = join(testHome.sourceDir, `.restore-${id}`)
        const lateFile = join(workFolder, 'mixed/late.md')
        killSwitch.interlude = {
          isBefore: (name, path) =>
            name === 'rmdir' && path === join(workFolder, 'old'),
          run: async (): Promise<void> => {
            await fs.mkdir(join(workFolder, 'mixed'))
            await fs.writeFile(lateFile, 'late')
          },
        }

        // Act
        const deletion = service.deleteBackups(id)

        // Assert
        await expect(deletion).rejects.toThrow(
          'The files changed while they were copied.',
        )
        expect(await fs.readFile(lateFile, 'utf8')).toBe('late')
      })

      test('a skill that got everything back is saved as a whole version when the app dies while it tidies up', async () => {
        // Arrange
        await stopWithEditMovedOut()
        const workFolder = join(testHome.sourceDir, `.restore-${id}`)
        killSwitch.interlude = {
          isBefore: (name, path) =>
            name === 'rmdir' && String(path).startsWith(workFolder),
          run: async () => {
            killSwitch.isKilled = true
            throw new Error('killed')
          },
        }
        await service.finishInterruptedWork()
        killSwitch.isKilled = false

        // Act
        await service.repairFolder(id)

        // Assert
        await expectProtectedWithoutLink(FIRST_CONTENT)
        expect((await readStatus())?.rescuedPath).toBeUndefined()
        expect(await readKeptTexts(id)).toEqual([
          '# First',
          'last edit',
          'second',
        ])
      })

      /** Stop a Restore when the old files are out and the first new one goes in. */
      async function stopWhileMovingIn(): Promise<void> {
        killSwitch.interlude = {
          isBefore: (name) => name === 'link',
          run: async () => {
            killSwitch.isKilled = true
            throw new Error('killed')
          },
        }
        await expect(service.restoreVersion(id, first)).rejects.toThrow(
          'killed',
        )
        killSwitch.isKilled = false
      }

      test('a half restored skill that comes back from the Trash never becomes a version, also after a full disk', async () => {
        // Arrange
        await stopWhileMovingIn()
        const trashed = join(testHome.home, 'trashed')
        await fs.rename(rexPath, trashed)
        killSwitch.interlude = {
          isBefore: (name, path) =>
            name === 'copyFile' && String(path).includes('/versions/'),
          run: async () => {
            throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
          },
        }
        await expect(service.restoreVersion(id, first)).rejects.toThrow(
          'disk full',
        )
        await fs.rename(trashed, rexPath)

        // Act
        await service.repairFolder(id)

        // Assert
        await expectProtectedWithoutLink(FIRST_CONTENT)
        expect(await readKeptTexts(id)).toEqual(['# First', 'second'])
      })

      test('a half restored skill that comes back after a cut-off Delete backups never becomes a version', async () => {
        // Arrange
        await stopWhileMovingIn()
        const trashed = join(testHome.home, 'trashed')
        await fs.rename(rexPath, trashed)
        killSwitch.interlude = {
          isBefore: (name, path) =>
            ['rename', 'rm'].includes(name) &&
            path === join(testHome.storeDir, id),
          run: async () => {
            killSwitch.isKilled = true
            throw new Error('killed')
          },
        }
        await expect(service.deleteBackups(id)).rejects.toThrow('killed')
        killSwitch.isKilled = false
        await fs.rename(trashed, rexPath)

        // Act
        await service.repairFolder(id)

        // Assert
        await expectProtectedWithoutLink(FIRST_CONTENT)
        expect(await readKeptTexts(id)).toEqual(['# First', 'second'])
      })

      test('Delete backups works while a backup cannot be read, when no Restore was cut off', async () => {
        // Arrange
        await deleteByForce(rexPath)
        await fs.chmod(
          join(testHome.storeDir, id, 'versions', first, 'version.json'),
          0o000,
        )

        // Act
        await service.deleteBackups(id)

        // Assert
        expect(await readStatus()).toBeUndefined()
      })

      test('Unprotect needs no backup when the work folder is empty', async () => {
        // Arrange
        await fs.mkdir(join(testHome.sourceDir, `.restore-${id}`))
        await fs.chmod(
          join(testHome.storeDir, id, 'versions', first, 'version.json'),
          0o000,
        )

        // Act
        await service.unprotectFolder(id)

        // Assert
        expect(readMode(rexPath)).toBe('755')
        expect(await fs.readdir(testHome.sourceDir)).toEqual(['rex'])
      })

      test('deletes no file that has the name of a folder with old content', async () => {
        // Arrange
        const workFolder = join(testHome.sourceDir, `.restore-${id}`)
        await fs.mkdir(workFolder)
        await fs.writeFile(join(workFolder, 'old'), 'mine')

        // Act
        const restore = service.restoreVersion(id, first)

        // Assert
        await expect(restore).rejects.toThrow('is not a folder.')
        expect(await fs.readFile(join(workFolder, 'old'), 'utf8')).toBe('mine')
        expect((await readSkill(rexPath))['SKILL.md']).toBe('second')
      })

      test('deletes nothing while an editor does not stop saving', async () => {
        // Arrange
        await stopWithEditMovedOut()
        await deleteByForce(rexPath)
        const oldFile = join(
          testHome.sourceDir,
          `.restore-${id}`,
          'old/SKILL.md',
        )
        let saveCount = 0
        const saveAgain = (): void => {
          killSwitch.interlude = {
            isBefore: (name, path) =>
              name === 'rename' && String(path).includes('/rescued/.'),
            run: async (): Promise<void> => {
              saveCount += 1
              await fs.writeFile(oldFile, `save ${saveCount}`)
              saveAgain()
            },
          }
        }
        saveAgain()

        // Act
        const restore = service.restoreVersion(id, first)

        // Assert
        await expect(restore).rejects.toThrow(
          'The files changed while they were copied.',
        )
        killSwitch.interlude = null
        expect(await fs.readFile(oldFile, 'utf8')).toBe('save 3')
      })

      test('Delete backups first shows the files that no backup has', async () => {
        // Arrange
        await stopWithEditMovedOut()
        await deleteByForce(rexPath)

        // Act
        const deletion = service.deleteBackups(id)

        // Assert
        await expect(deletion).rejects.toThrow(
          'Files that are in no backup were kept',
        )
        expect((await readStatus())?.rescuedPath).toBeDefined()
        // Nothing is gone yet, because the skill can still come back.
        expect(
          await readSkill(
            toAbsolutePath(join(testHome.sourceDir, `.restore-${id}`, 'old')),
          ),
        ).toEqual({ 'SKILL.md': 'last edit' })
        await service.deleteBackups(id)
        expect(await readStatus()).toBeUndefined()
        expect(await fs.readdir(testHome.sourceDir)).toEqual([])
      })

      test('never touches a folder that a link in the place of its work folder leads to', async () => {
        // Arrange
        const photos = toAbsolutePath(join(testHome.home, 'photos'))
        await writeSkill(join(photos, 'checked'), { 'a.jpg': 'mine' })
        await writeSkill(join(photos, 'old'), { 'b.jpg': 'mine' })
        await fs.symlink(photos, join(testHome.sourceDir, `.restore-${id}`))

        // Act
        await service.finishInterruptedWork()
        const restore = service.restoreVersion(id, first)

        // Assert
        await expect(restore).rejects.toThrow('is not a real folder.')
        expect(await readSkill(photos)).toEqual({
          'checked/': 'folder',
          'checked/a.jpg': 'mine',
          'old/': 'folder',
          'old/b.jpg': 'mine',
        })
        expect((await readSkill(rexPath))['SKILL.md']).toBe('second')
      })

      test('repairs nothing while a link hides how far a stopped Restore came', async () => {
        // Arrange
        await stopWithEditMovedOut()
        const workFolder = join(testHome.sourceDir, `.restore-${id}`)
        const away = join(testHome.home, 'work-folder')
        await fs.rename(workFolder, away)
        await fs.symlink(away, workFolder)

        // Act
        const repair = service.repairFolder(id)

        // Assert
        await expect(repair).rejects.toThrow('is not a real folder.')
        await fs.unlink(workFolder)
        await fs.rename(away, workFolder)
        await service.repairFolder(id)
        expect(await readKeptTexts(id)).toEqual([
          '# First',
          'last edit',
          'second',
        ])
      })

      test('keeps its work folder when the agent folder around the skill is deleted', async () => {
        // Arrange
        await stopWithEditMovedOut()
        const workFolder = toAbsolutePath(
          join(testHome.sourceDir, `.restore-${id}`),
        )

        // Act & Assert
        expect(await service.findProtectedPaths([rexPath, workFolder])).toEqual(
          new Set([rexPath, workFolder]),
        )
      })

      test('leaves the skill protected when the Restore was refused and the app starts again', async () => {
        // Arrange
        killSwitch.interlude = {
          isBefore: (name, path) =>
            name === 'rename' && path === join(rexPath, 'SKILL.md'),
          run: async (): Promise<void> =>
            fs.writeFile(join(rexPath, 'SKILL.md'), 'last edit'),
        }
        await expect(service.restoreVersion(id, first)).rejects.toThrow()

        // Act
        await service.finishInterruptedWork()

        // Assert
        expect((await readStatus())?.state).toBe('protected')
        expect(await fs.readdir(testHome.sourceDir)).toEqual(['rex'])
      })

      test('stops it when a new file appears, so the restored skill holds nothing else', async () => {
        // Arrange
        const newContent = join(testHome.sourceDir, `.restore-${id}`, 'new')
        killSwitch.interlude = {
          isBefore: (name, path) => name === 'readdir' && path === newContent,
          run: async (): Promise<void> => {
            killSwitch.interlude = {
              isBefore: (name, path) =>
                name === 'link' && path === join(newContent, 'SKILL.md'),
              run: async (): Promise<void> =>
                fs.writeFile(join(rexPath, 'extra.md'), 'extra'),
            }
          },
        }

        // Act
        const restore = service.restoreVersion(id, first)

        // Assert
        await expect(restore).rejects.toThrow(
          'The files changed while they were copied.',
        )
        await service.repairFolder(id)
        await expectProtectedWithoutLink(FIRST_CONTENT)
        const rescuedPath = (await readStatus())?.rescuedPath ?? 'none'
        const [rescued] = await fs.readdir(rescuedPath)
        expect(
          (await readSkill(toAbsolutePath(join(rescuedPath, rescued))))[
            'extra.md'
          ],
        ).toBe('extra')
      })

      test('overwrites no file that was made again on a volume without hard links', async () => {
        // Arrange
        killSwitch.interlude = {
          isBefore: (name) => name === 'link',
          run: async () => {
            await fs.writeFile(join(rexPath, 'SKILL.md'), 'made again')
            throw Object.assign(new Error('no links'), { code: 'ENOTSUP' })
          },
        }

        // Act
        const restore = service.restoreVersion(id, first)

        // Assert
        await expect(restore).rejects.toThrow(
          'The files changed while they were copied.',
        )
        expect((await readSkill(rexPath))['SKILL.md']).toBe('made again')
      })

      test('overwrites no file that comes in right before the move on a volume without hard links', async () => {
        // Arrange
        const target = join(rexPath, 'SKILL.md')
        killSwitch.interlude = {
          isBefore: (name) => name === 'link',
          run: async () => {
            killSwitch.interlude = {
              isBefore: (name, path) => name === 'writeFile' && path === target,
              run: async (): Promise<void> =>
                fs.writeFile(target, 'made again'),
            }
            throw Object.assign(new Error('no links'), { code: 'ENOTSUP' })
          },
        }

        // Act
        const restore = service.restoreVersion(id, first)

        // Assert
        await expect(restore).rejects.toThrow(
          'The files changed while they were copied.',
        )
        expect((await readSkill(rexPath))['SKILL.md']).toBe('made again')
      })

      test.each([
        { reader: 'readTree', read: readTree, lookups: 2 },
        { reader: 'makeReadable', read: makeReadable, lookups: 1 },
      ])(
        '$reader never follows a link that took the place of a folder',
        async ({ read, lookups }) => {
          // Arrange
          const skill = toAbsolutePath(join(testHome.home, 'plain'))
          await writeSkill(skill, FIRST_FILES)
          const outside = join(testHome.home, 'outside')
          await fs.mkdir(outside)
          await fs.chmod(outside, 0o300)
          const docs = join(skill, 'docs')
          let seen = 0
          killSwitch.interlude = {
            isBefore: (name, path) => {
              if (name === 'lstat' && path === docs) seen += 1
              return seen === lookups
            },
            run: async (): Promise<void> => {
              await fs.rename(docs, join(testHome.home, 'docs-away'))
              await fs.symlink(outside, docs)
            },
          }

          // Act
          const reading = read(skill)

          // Assert
          await expect(reading).rejects.toThrow('is not a folder.')
          expect(readMode(outside)).toBe('300')
        },
      )

      test('Restore of a missing skill does not end well when a file comes in before the folder is closed', async () => {
        // Arrange
        await deleteByForce(rexPath)
        const lateFile = join(rexPath, 'late.md')
        killSwitch.interlude = {
          isBefore: (name, path) => name === 'chmod' && path === rexPath,
          run: async (): Promise<void> => fs.writeFile(lateFile, 'late'),
        }

        // Act
        const restore = service.restoreVersion(id, first)

        // Assert
        await expect(restore).rejects.toThrow(
          'The files changed while they were copied.',
        )
        expect(await fs.readFile(lateFile, 'utf8')).toBe('late')
      })

      test('is not Protected while the only backup is damaged and the files change during a new one', async () => {
        // Arrange
        const versionsFolder = join(testHome.storeDir, id, 'versions')
        for (const version of await fs.readdir(versionsFolder)) {
          await fs.unlink(join(versionsFolder, version, 'files/SKILL.md'))
        }
        killSwitch.interlude = {
          isBefore: (name) => name === 'copyFile',
          run: async (): Promise<void> =>
            fs.writeFile(join(rexPath, 'SKILL.md'), 'third'),
        }

        // Act
        const status = await readStatus()

        // Assert
        expect(status?.state).toBe('needs-repair')
      })

      test('puts nothing into another folder that took the place of the skill meanwhile', async () => {
        // Arrange
        const oldContent = join(testHome.sourceDir, `.restore-${id}`, 'old')
        killSwitch.interlude = {
          isBefore: (name, path) => name === 'readdir' && path === oldContent,
          run: async (): Promise<void> => {
            await fs.rename(rexPath, join(testHome.home, 'away'))
            await fs.mkdir(rexPath)
          },
        }

        // Act
        const restore = service.restoreVersion(id, first)

        // Assert
        await expect(restore).rejects.toThrow(
          'The files changed while they were copied.',
        )
        expect(await fs.readdir(rexPath)).toEqual([])
      })

      test('changes nothing while its work folder cannot be read', async () => {
        // Arrange
        await stopWithEditMovedOut()
        const workFolder = join(testHome.sourceDir, `.restore-${id}`)
        await fs.chmod(workFolder, 0o000)

        // Act
        const repair = service.repairFolder(id)

        // Assert
        await expect(repair).rejects.toThrow('EACCES')
        await fs.chmod(workFolder, 0o700)
        await service.repairFolder(id)
        expect(await readKeptTexts(id)).toEqual([
          '# First',
          'last edit',
          'second',
        ])
      })

      test('an app that dies on a volume without hard links leaves no file that others can write into or read', async () => {
        // Arrange
        killSwitch.interlude = {
          isBefore: (name) => name === 'link',
          run: async () => {
            killSwitch.interlude = {
              isBefore: (name, path) =>
                name === 'rename' && String(path).includes('/new/SKILL.md'),
              run: async () => {
                killSwitch.isKilled = true
                throw new Error('killed')
              },
            }
            throw Object.assign(new Error('no links'), { code: 'ENOTSUP' })
          },
        }

        // Act
        await expect(service.restoreVersion(id, first)).rejects.toThrow()
        killSwitch.isKilled = false

        // Assert
        expect(readMode(join(rexPath, 'SKILL.md'))).toBe('600')
        await service.repairFolder(id)
        expect(await readSkill(rexPath)).toEqual(FIRST_CONTENT)
      })

      test('works on a volume without hard links', async () => {
        // Arrange
        killSwitch.interlude = {
          isBefore: (name) => name === 'link',
          run: async () => {
            throw Object.assign(new Error('no links'), { code: 'ENOTSUP' })
          },
        }

        // Act
        await service.restoreVersion(id, first)

        // Assert
        await expectProtectedWithoutLink(FIRST_CONTENT)
      })

      test('stops it when a file was made again, and the next try saves that file', async () => {
        // Arrange: everything is moved out, and Restore looks at what it moved.
        const oldContent = join(testHome.sourceDir, `.restore-${id}`, 'old')
        killSwitch.interlude = {
          isBefore: (name, path) => name === 'readdir' && path === oldContent,
          run: async (): Promise<void> =>
            fs.writeFile(join(rexPath, 'SKILL.md'), 'made again'),
        }

        // Act
        const restore = service.restoreVersion(id, first)

        // Assert
        await expect(restore).rejects.toThrow(
          'The files changed while they were copied.',
        )
        await service.repairFolder(id)
        expect(await readKeptTexts(id)).toContain('made again')
        await expectProtectedWithoutLink(FIRST_CONTENT)
      })
    })

    test('Restore of a missing skill can be pressed again after a stop at any step', async () => {
      // Arrange
      let status: ProtectionStatus | undefined

      // Act
      const killPoints = await killAtEveryStep({
        arrange: async () => {
          await protectRex()
          status = await readStatus()
          await deleteByForce(rexPath)
          await fs.rm(linkPath)
        },
        act: async () => {
          if (!status) throw new Error('rex is not protected')
          await service.restoreVersion(status.id, status.versions[0].id)
        },
        assertAfterKill: async () => {
          // Assert: no half copy is ever offered as the skill.
          const after = await readStatus()
          if (!after) throw new Error('The record is gone')
          if (after.state === 'protected') {
            // Only the clean-up was cut off, so the agents have the skill too.
            expect(await readSkill(rexPath)).toEqual(FIRST_CONTENT)
            expect(await fs.readlink(linkPath)).toBe(rexPath)
          } else expect(['missing', 'needs-repair']).toContain(after.state)
          expect(
            (await fs.readdir(testHome.sourceDir)).filter((name) =>
              name.startsWith('.'),
            ),
          ).toEqual([])
          await service.restoreVersion(after.id, after.versions[0].id)
          await expectProtectedWith(FIRST_CONTENT)
        },
      })

      // Assert
      expect(killPoints).toBeGreaterThan(10)
    })

    test('Unprotect can be pressed again after a stop at any step', async () => {
      // Arrange
      let id: ProtectionStatus['id']

      // Act
      const killPoints = await killAtEveryStep({
        arrange: async () => {
          await protectRex()
          const status = await readStatus()
          if (!status) throw new Error('rex is not protected')
          id = status.id
        },
        act: async () => service.unprotectFolder(id),
        assertAfterKill: async () => {
          // Assert: until the end the app still knows about the folder.
          expect(await readStatus()).toBeDefined()
          await service.unprotectFolder(id)
          expect(await readStatus()).toBeUndefined()
          await expect(
            fs.rm(rexPath, { recursive: true }),
          ).resolves.toBeUndefined()
        },
      })

      // Assert
      expect(killPoints).toBeGreaterThan(2)
    })

    test('Delete backups leaves all backups or none after a stop at any step', async () => {
      // Arrange
      let id: ProtectionStatus['id']

      // Act
      const killPoints = await killAtEveryStep({
        arrange: async () => {
          await protectRex()
          const status = await readStatus()
          if (!status) throw new Error('rex is not protected')
          id = status.id
          await deleteByForce(rexPath)
        },
        act: async () => service.deleteBackups(id),
        assertAfterKill: async () => {
          // Assert
          const names = await fs.readdir(testHome.storeDir)
          expect(names.length === 0 || names[0] === id).toBe(true)
          if (names.length > 0) {
            expect((await readStatus())?.versions).toHaveLength(1)
          }
        },
      })

      // Assert
      expect(killPoints).toBe(2)
    })
  },
)
