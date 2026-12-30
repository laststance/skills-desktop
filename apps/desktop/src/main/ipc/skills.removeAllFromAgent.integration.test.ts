import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import type * as NodeFsPromises from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { filesystemIdentityFromStats } from '@/main/services/filesystemIdentity'
import {
  isRoot,
  removeTestHome,
} from '@/main/services/protection/protectionTestHome'
import type {
  FilesystemEntryIdentity,
  RemoveAllFromAgentResult,
} from '@/shared/types'
import { toUnixTimestampMs, toAbsolutePath, toSkillName } from '@/shared/types'

const handleMock = vi.fn()
const trashItemMock = vi.fn()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (...args: unknown[]) => handleMock(...args),
  },
  shell: {
    trashItem: (...args: unknown[]) => trashItemMock(...args),
  },
}))

/**
 * Look up a registered IPC handler by channel name.
 * @param channel - IPC invoke channel to find.
 * @returns Registered handler function.
 * @example
 * const handler = getRegisteredHandler('skills:removeAllFromAgent')
 */
function getRegisteredHandler(channel: string): (
  event: unknown,
  arg: {
    agentId: string
    agentPath: string
    filesystemIdentity?: FilesystemEntryIdentity
  },
) => Promise<RemoveAllFromAgentResult> {
  const registration = handleMock.mock.calls.find(([name]) => name === channel)
  if (!registration) {
    throw new Error(`No handler registered for ${channel}`)
  }
  return registration[1] as (
    event: unknown,
    arg: {
      agentId: string
      agentPath: string
      filesystemIdentity?: FilesystemEntryIdentity
    },
  ) => Promise<RemoveAllFromAgentResult>
}

/**
 * Capture the reviewed directory identity expected by removeAllFromAgent.
 * @param path - Agent skills directory reviewed by the user.
 * @returns Serializable filesystem identity for the IPC payload.
 * @example reviewedIdentity('/tmp/home/.cursor/skills')
 */
async function reviewedIdentity(
  path: string,
): Promise<FilesystemEntryIdentity> {
  return filesystemIdentityFromStats(await lstat(path))
}

/**
 * Protect a folder with the module instance the handler uses. Call it after the
 * `os` mocks of the test are in place.
 * @param home - Temporary HOME of the test.
 * @param folder - Skill folder; it gets a `SKILL.md`.
 * @example await protectInModule(tempHome, join(cursorDir, 'task'))
 */
async function protectInModule(home: string, folder: string): Promise<void> {
  const { openRecordStore } =
    await import('@/main/services/protection/protectionRecords')
  const { protectFolder } =
    await import('@/main/services/protection/protectionService')
  openRecordStore(toAbsolutePath(join(home, 'userData')))
  await writeFile(join(folder, 'SKILL.md'), '# Skill')
  await protectFolder({
    path: toAbsolutePath(folder),
    skillName: toSkillName('task'),
  })
}

describe('skills:removeAllFromAgent handler', () => {
  let tempHome = ''

  beforeEach(async () => {
    vi.resetModules()
    handleMock.mockReset()
    trashItemMock.mockReset()
    trashItemMock.mockResolvedValue(undefined)
    tempHome = await mkdtemp(join(tmpdir(), 'skills-desktop-remove-'))
    vi.doMock('os', async () => {
      const actual = await vi.importActual<typeof NodeOs>('os')
      return {
        ...actual,
        homedir: () => tempHome,
      }
    })
    vi.doMock('node:os', async () => {
      const actual = await vi.importActual<typeof NodeOs>('node:os')
      return {
        ...actual,
        homedir: () => tempHome,
      }
    })
  })

  afterEach(async () => {
    vi.doUnmock('os')
    vi.doUnmock('node:os')
    vi.doUnmock('node:fs/promises')
    // Protected folders refuse a plain delete, also here.
    await removeTestHome({ home: tempHome })
  })

  // v0.13.0 regression lock: clicking "remove all from Cline" used to pass
  // SOURCE_DIR (=~/.agents/skills) through unchecked, cascading into every
  // universal agent. The guard must reject this before any trashItem call.
  //
  // Two layers can refuse: `validatePath` (since the homeDir fix, SOURCE_DIR
  // is no longer any agent's base path → caught here as path-traversal) or
  // `isSharedAgentPath` (the original shared-folder guard, still relevant
  // for paths like `~/.config/agents/skills` that DO match an agent base).
  // Either rejection satisfies the contract — what matters is a refusal and
  // trashItem never firing.
  test('refuses to trash the shared SOURCE_DIR so it cannot cascade into every universal agent (v0.13.0 regression)', async () => {
    // Arrange
    const sourceDir = join(tempHome, '.agents', 'skills')
    await mkdir(sourceDir, { recursive: true })

    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()

    // Act
    const handler = getRegisteredHandler('skills:removeAllFromAgent')
    const result = await handler(
      {},
      {
        agentId: 'cline',
        agentPath: sourceDir,
        filesystemIdentity: await reviewedIdentity(sourceDir),
      },
    )

    // Assert
    expect(result.removed).toEqual([])
    expect(result.failed[0].message).toMatch(
      /shared skills folder|path traversal|does not match the selected agent slot/i,
    )
    expect(trashItemMock).not.toHaveBeenCalled()
  })

  test('refuses to trash SOURCE_DIR even when a trailing slash is appended to dodge the guard', async () => {
    // Arrange
    // A raw string `~/.agents/skills/` would miss SHARED_AGENT_PATHS.has()
    // without the resolve() normalization in isSharedAgentPath. Post-fix
    // it's normally caught one layer earlier by validatePath, but the
    // outcome is the same: rejected, no trashItem.
    const sourceDir = join(tempHome, '.agents', 'skills')
    await mkdir(sourceDir, { recursive: true })

    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()

    // Act
    const handler = getRegisteredHandler('skills:removeAllFromAgent')
    const sourceIdentity = await reviewedIdentity(sourceDir)
    const result = await handler(
      {},
      {
        agentId: 'cline',
        agentPath: sourceDir + '/',
        filesystemIdentity: sourceIdentity,
      },
    )

    // Assert
    expect(result.removed).toEqual([])
    expect(result.failed[0].message).toMatch(
      /shared skills folder|path traversal|does not match the selected agent slot/i,
    )
    expect(trashItemMock).not.toHaveBeenCalled()
  })

  // Idempotency contract: shell.trashItem throws ENOENT (unlike the old
  // fs.rm({force:true}) this handler used to call). Pre-checking with
  // fs.access lets double-clicks and out-of-band deletes resolve cleanly.
  test('treats removing an already-gone agent dir as a no-op success (idempotent double-click)', async () => {
    // Arrange
    const cursorDir = join(tempHome, '.cursor', 'skills')
    await mkdir(cursorDir, { recursive: true })
    const staleIdentity = await reviewedIdentity(cursorDir)
    await rm(cursorDir, { recursive: true, force: true })

    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()

    // Act
    const handler = getRegisteredHandler('skills:removeAllFromAgent')
    const result = await handler(
      {},
      {
        agentId: 'cursor',
        agentPath: cursorDir,
        filesystemIdentity: staleIdentity,
      },
    )

    // Assert
    expect(result).toEqual({ removed: [], kept: [], failed: [] })
    expect(trashItemMock).not.toHaveBeenCalled()
  })

  test('rejects a renderer path for a different agent than the selected agentId', async () => {
    // Arrange
    const cursorDir = join(tempHome, '.cursor', 'skills')
    const claudeDir = join(tempHome, '.claude', 'skills')
    await mkdir(cursorDir, { recursive: true })
    await mkdir(claudeDir, { recursive: true })

    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()

    // Act
    const handler = getRegisteredHandler('skills:removeAllFromAgent')
    const result = await handler(
      {},
      {
        agentId: 'cursor',
        agentPath: claudeDir,
        filesystemIdentity: await reviewedIdentity(claudeDir),
      },
    )

    // Assert
    expect(result.removed).toEqual([])
    expect(result.failed[0].message).toMatch(
      /does not match the selected agent slot/i,
    )
    expect(trashItemMock).not.toHaveBeenCalled()
  })

  test('moves a real agent dir to the Trash and lists what it held', async () => {
    // Arrange
    const cursorDir = join(tempHome, '.cursor', 'skills')
    await mkdir(join(cursorDir, 'skill-a'), { recursive: true })
    await mkdir(join(cursorDir, 'skill-b'), { recursive: true })

    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()

    // Act
    const handler = getRegisteredHandler('skills:removeAllFromAgent')
    const result = await handler(
      {},
      {
        agentId: 'cursor',
        agentPath: cursorDir,
        filesystemIdentity: await reviewedIdentity(cursorDir),
      },
    )

    // Assert
    expect(result).toEqual({
      removed: [
        { path: join(cursorDir, 'skill-a'), kind: 'folder' },
        { path: join(cursorDir, 'skill-b'), kind: 'folder' },
      ],
      kept: [],
      failed: [],
      trashName: expect.stringMatching(/^skills\.trash-/),
    })
    expect(trashItemMock).toHaveBeenCalledExactlyOnceWith(
      join(tempHome, '.cursor', String(result.trashName)),
    )
  })

  test.skipIf(isRoot)(
    'keeps only protected skill entries when deleting an agent folder with protected skills',
    async () => {
      // Arrange
      trashItemMock.mockImplementation(async (path: string) => {
        await rm(path, { recursive: true, force: true })
      })
      const cursorDir = join(tempHome, '.cursor', 'skills')
      const sourceDir = join(tempHome, '.agents', 'skills')
      const protectedSource = join(sourceDir, 'protected-source')
      const unprotectedSource = join(sourceDir, 'unprotected-source')
      const protectedLink = join(cursorDir, 'protected-link')
      const protectedLocal = join(cursorDir, 'protected-local')
      await mkdir(protectedSource, { recursive: true })
      await mkdir(unprotectedSource, { recursive: true })
      await mkdir(protectedLocal, { recursive: true })
      await mkdir(join(cursorDir, 'unprotected-local'), { recursive: true })
      await symlink(protectedSource, protectedLink)
      await symlink(unprotectedSource, join(cursorDir, 'unprotected-link'))
      await protectInModule(tempHome, protectedSource)
      await protectInModule(tempHome, protectedLocal)

      const { registerSkillsHandlers } = await import('./skills')
      registerSkillsHandlers()

      // Act
      const handler = getRegisteredHandler('skills:removeAllFromAgent')
      const result = await handler(
        {},
        {
          agentId: 'cursor',
          agentPath: cursorDir,
          filesystemIdentity: await reviewedIdentity(cursorDir),
        },
      )

      // Assert
      expect(result).toEqual({
        removed: [
          { path: join(cursorDir, 'unprotected-link'), kind: 'symlink' },
          { path: join(cursorDir, 'unprotected-local'), kind: 'folder' },
        ],
        kept: [protectedLink, protectedLocal],
        failed: [],
      })
      await expect(
        readdir(cursorDir).then((entries) => entries.sort()),
      ).resolves.toEqual(['protected-link', 'protected-local'])
      await expect(lstat(protectedLink)).resolves.toBeDefined()
      await expect(lstat(protectedLocal)).resolves.toBeDefined()
      await expect(lstat(join(cursorDir, 'unprotected-link'))).rejects.toThrow(
        /ENOENT/,
      )
      await expect(lstat(join(cursorDir, 'unprotected-local'))).rejects.toThrow(
        /ENOENT/,
      )
      expect(trashItemMock).toHaveBeenCalledTimes(2)
    },
  )

  test.skipIf(isRoot)(
    'stops protected-folder deletion before a swapped parent symlink can redirect the next child delete',
    async () => {
      // Arrange
      const cursorDir = join(tempHome, '.cursor', 'skills')
      const evilDir = join(tempHome, 'evil-target')
      const protectedLocal = join(cursorDir, 'z-protected-local')
      trashItemMock.mockImplementationOnce(async (path: string) => {
        await rm(path, { recursive: true, force: true })
        // Moved, not deleted: a protected skill in it refuses the delete.
        await rename(cursorDir, join(tempHome, 'swapped-away'))
        await symlink(evilDir, cursorDir, 'dir')
      })
      await mkdir(join(cursorDir, 'a-unprotected-local'), { recursive: true })
      await mkdir(join(cursorDir, 'b-unprotected-local'), { recursive: true })
      await mkdir(protectedLocal, { recursive: true })
      await mkdir(join(evilDir, 'b-unprotected-local'), { recursive: true })
      await protectInModule(tempHome, protectedLocal)
      const cursorIdentity = await reviewedIdentity(cursorDir)

      const { registerSkillsHandlers } = await import('./skills')
      registerSkillsHandlers()

      // Act
      const handler = getRegisteredHandler('skills:removeAllFromAgent')
      const result = await handler(
        {},
        {
          agentId: 'cursor',
          agentPath: cursorDir,
          filesystemIdentity: cursorIdentity,
        },
      )

      // Assert
      // The first entry did reach the Trash, so the list must still name it.
      expect(result.removed).toEqual([
        { path: join(cursorDir, 'a-unprotected-local'), kind: 'folder' },
      ])
      expect(result.failed[0].message).toMatch(/changed since review/i)
      await expect(
        lstat(join(evilDir, 'b-unprotected-local')),
      ).resolves.toBeDefined()
      expect(trashItemMock).toHaveBeenCalledTimes(1)
    },
  )

  test('rejects a same-path replacement before moving the agent dir to OS Trash', async () => {
    // Arrange
    const cursorDir = join(tempHome, '.cursor', 'skills')
    await mkdir(join(cursorDir, 'reviewed-skill'), { recursive: true })
    await rm(cursorDir, { recursive: true, force: true })
    await mkdir(join(cursorDir, 'replacement-skill'), { recursive: true })
    // Synthesize the reviewed identity from the replacement dir but with a
    // distinct ctime. This deterministically simulates an in-place same-path
    // replacement (dev+ino reused as ext4 does, fresh ctime) without depending
    // on the host filesystem's ctime granularity, which can otherwise let the
    // recreated dir reuse the captured ctime and make the test flaky.
    const replacementIdentity = await reviewedIdentity(cursorDir)
    const staleIdentity: FilesystemEntryIdentity = {
      ...replacementIdentity,
      ctimeMs: toUnixTimestampMs(replacementIdentity.ctimeMs - 60_000),
    }

    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()

    // Act
    const handler = getRegisteredHandler('skills:removeAllFromAgent')
    const result = await handler(
      {},
      {
        agentId: 'cursor',
        agentPath: cursorDir,
        filesystemIdentity: staleIdentity,
      },
    )

    // Assert
    expect(result.removed).toEqual([])
    expect(result.failed[0].message).toMatch(/changed since review/i)
    await expect(
      lstat(join(cursorDir, 'replacement-skill')),
    ).resolves.toBeDefined()
    expect(trashItemMock).not.toHaveBeenCalled()
  })

  // Exercises the `realpathSync.native` fallback inside isSharedAgentPath.
  // The resolve() stage sees ~/.cursor/skills (not in SHARED_AGENT_PATHS);
  // the realpath stage follows the symlink to ~/.agents/skills and catches
  // it. Without the fallback, a user who manually symlinked their agent
  // dir to the universal source could still trip the v0.13.0 cascade.
  /**
   * Run the handler on the cursor folder with a fresh review of it.
   * @param cursorDir - Agent skills folder under the temporary home.
   * @returns The handler answer.
   * @example await deleteCursorFolder(cursorDir)
   */
  async function deleteCursorFolder(
    cursorDir: string,
  ): Promise<RemoveAllFromAgentResult> {
    const filesystemIdentity = await reviewedIdentity(cursorDir)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    return getRegisteredHandler('skills:removeAllFromAgent')(
      {},
      {
        agentId: 'cursor',
        agentPath: cursorDir,
        filesystemIdentity,
      },
    )
  }

  /**
   * Run `change` right before the app renames the cursor folder, as another
   * program could after the review.
   * @param cursorDir - Folder whose rename is intercepted.
   * @param change - What the other program does.
   * @returns Nothing; the next dynamic import of the handler sees it.
   * @example changeBeforeRename(cursorDir, async () => { await mkdir(join(cursorDir, 'late')) })
   */
  function changeBeforeRename(
    cursorDir: string,
    change: () => Promise<void>,
  ): void {
    vi.doMock('node:fs/promises', async () => {
      const actual =
        await vi.importActual<typeof NodeFsPromises>('node:fs/promises')
      return {
        ...actual,
        rename: async (oldPath: string, newPath: string): Promise<void> => {
          if (oldPath === cursorDir) await change()
          return actual.rename(oldPath, newPath)
        },
      }
    })
  }

  test('lists exactly the entries that left the disk, links, folders and files alike', async () => {
    // Arrange
    trashItemMock.mockImplementation(async (path: string) => {
      await rm(path, { recursive: true, force: true })
    })
    const cursorDir = join(tempHome, '.cursor', 'skills')
    const sourceSkill = join(tempHome, '.agents', 'skills', 'shared-skill')
    await mkdir(sourceSkill, { recursive: true })
    await mkdir(join(cursorDir, 'my-draft'), { recursive: true })
    await writeFile(join(cursorDir, '.DS_Store'), '')
    await symlink(sourceSkill, join(cursorDir, 'shared-skill'))
    const namesBefore = await readdir(cursorDir)

    // Act
    const result = await deleteCursorFolder(cursorDir)

    // Assert
    await expect(lstat(cursorDir)).rejects.toThrow(/ENOENT/)
    expect(result.removed.map((entry) => entry.path).sort()).toEqual(
      namesBefore.map((name) => join(cursorDir, name)).sort(),
    )
    expect(result.removed).toEqual(
      expect.arrayContaining([
        { path: join(cursorDir, '.DS_Store'), kind: 'file' },
        { path: join(cursorDir, 'my-draft'), kind: 'folder' },
        { path: join(cursorDir, 'shared-skill'), kind: 'symlink' },
      ]),
    )
    // The shared skill behind the link is not part of the delete.
    await expect(lstat(sourceSkill)).resolves.toBeDefined()
  })

  test('lists a skill that another program added after the review, because it went to the Trash too', async () => {
    // Arrange
    const cursorDir = join(tempHome, '.cursor', 'skills')
    await mkdir(join(cursorDir, 'reviewed'), { recursive: true })
    changeBeforeRename(cursorDir, async () => {
      await mkdir(join(cursorDir, 'late'))
    })

    // Act
    const result = await deleteCursorFolder(cursorDir)

    // Assert
    expect(result.removed).toEqual([
      { path: join(cursorDir, 'late'), kind: 'folder' },
      { path: join(cursorDir, 'reviewed'), kind: 'folder' },
    ])
  })

  test.skipIf(isRoot)(
    'deletes nothing when a link to a protected skill appears after the review',
    async () => {
      // Arrange
      const cursorDir = join(tempHome, '.cursor', 'skills')
      const lateProtected = join(cursorDir, 'late-protected')
      await mkdir(join(cursorDir, 'reviewed'), { recursive: true })
      const protectedSource = join(tempHome, '.agents', 'skills', 'mine')
      await mkdir(protectedSource, { recursive: true })
      await protectInModule(tempHome, protectedSource)
      vi.resetModules()
      changeBeforeRename(cursorDir, async () => {
        await symlink(protectedSource, lateProtected)
      })
      const { openRecordStore } =
        await import('@/main/services/protection/protectionRecords')
      openRecordStore(toAbsolutePath(join(tempHome, 'userData')))

      // Act
      const result = await deleteCursorFolder(cursorDir)

      // Assert
      expect(result).toEqual({
        removed: [],
        kept: [],
        failed: [
          {
            path: cursorDir,
            message:
              'late-protected is protected and appeared since review. Rescan before deleting.',
          },
        ],
      })
      expect(trashItemMock).not.toHaveBeenCalled()
      expect((await readdir(cursorDir)).sort()).toEqual([
        'late-protected',
        'reviewed',
      ])
    },
  )

  test('lists the folder itself when it was empty', async () => {
    // Arrange
    const cursorDir = join(tempHome, '.cursor', 'skills')
    await mkdir(cursorDir, { recursive: true })

    // Act
    const result = await deleteCursorFolder(cursorDir)

    // Assert
    expect(result.removed).toEqual([{ path: cursorDir, kind: 'folder' }])
  })

  // root can list every folder, so the permission below would not apply.
  test.skipIf(isRoot)(
    'keeps a folder whose contents cannot be listed and says why',
    async () => {
      // Arrange
      const cursorDir = join(tempHome, '.cursor', 'skills')
      await mkdir(join(cursorDir, 'unseen'), { recursive: true })
      await chmod(cursorDir, 0o300)

      try {
        // Act
        const result = await deleteCursorFolder(cursorDir)

        // Assert
        expect(result.removed).toEqual([])
        expect(result.failed).toEqual([
          { path: cursorDir, message: expect.stringContaining('EACCES') },
        ])
        expect(trashItemMock).not.toHaveBeenCalled()
        await expect(lstat(cursorDir)).resolves.toBeDefined()
      } finally {
        await chmod(cursorDir, 0o700)
      }
    },
  )

  test.skipIf(isRoot)(
    'names the removed, the failed and the untried entries when the third of five cannot reach the Trash',
    async () => {
      // Arrange
      const cursorDir = join(tempHome, '.cursor', 'skills')
      const lockedPath = join(cursorDir, 'z-locked')
      for (const name of ['a', 'b', 'c', 'd', 'e', 'z-locked']) {
        await mkdir(join(cursorDir, name), { recursive: true })
      }
      await protectInModule(tempHome, lockedPath)
      trashItemMock.mockImplementation(async (path: string) => {
        if (path.includes('/c.trash-')) throw new Error('Trash is full')
        await rm(path, { recursive: true, force: true })
      })

      // Act
      const result = await deleteCursorFolder(cursorDir)

      // Assert
      expect(result).toEqual({
        removed: [
          { path: join(cursorDir, 'a'), kind: 'folder' },
          { path: join(cursorDir, 'b'), kind: 'folder' },
        ],
        kept: [lockedPath],
        failed: [
          { path: join(cursorDir, 'c'), message: 'Trash is full' },
          {
            path: join(cursorDir, 'd'),
            message: 'Not tried, because an earlier item failed',
          },
          {
            path: join(cursorDir, 'e'),
            message: 'Not tried, because an earlier item failed',
          },
        ],
      })
      // Whatever the answer calls failed or kept is still on disk.
      expect((await readdir(cursorDir)).sort()).toEqual([
        'c',
        'd',
        'e',
        'z-locked',
      ])
    },
  )

  test('puts a folder that was replaced after the review back, without calling it lost', async () => {
    // Arrange
    const cursorDir = join(tempHome, '.cursor', 'skills')
    await mkdir(join(cursorDir, 'reviewed'), { recursive: true })
    changeBeforeRename(cursorDir, async () => {
      await rm(cursorDir, { recursive: true, force: true })
      await mkdir(join(tempHome, 'takes-the-freed-inode'))
      await mkdir(join(cursorDir, 'replacement'), { recursive: true })
    })

    // Act
    const result = await deleteCursorFolder(cursorDir)

    // Assert
    expect(result.failed).toEqual([
      {
        path: cursorDir,
        message: 'Reviewed agent skills folder changed since review.',
      },
    ])
    expect(trashItemMock).not.toHaveBeenCalled()
    expect(await readdir(cursorDir)).toEqual(['replacement'])
  })

  test('refuses to trash an agent dir that is a symlink resolving to the shared SOURCE_DIR', async () => {
    // Arrange
    const sourceDir = join(tempHome, '.agents', 'skills')
    const aliasDir = join(tempHome, '.cursor', 'skills')
    await mkdir(sourceDir, { recursive: true })
    await mkdir(join(tempHome, '.cursor'), { recursive: true })
    await symlink(sourceDir, aliasDir, 'dir')

    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()

    // Act
    const handler = getRegisteredHandler('skills:removeAllFromAgent')
    const result = await handler(
      {},
      {
        agentId: 'cursor',
        agentPath: aliasDir,
        filesystemIdentity: await reviewedIdentity(aliasDir),
      },
    )

    // Assert
    expect(result.removed).toEqual([])
    expect(result.failed[0].message).toMatch(/shared skills folder/)
    expect(trashItemMock).not.toHaveBeenCalled()
  })
})
