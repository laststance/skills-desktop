import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import type * as NodeFsPromises from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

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
 * Returns a registered skills cleanup IPC handler from the Electron mock.
 * @param channel - IPC invoke channel to find.
 * @returns Registered handler callable with test event and options.
 * @example
 * const handler = getRegisteredHandler('skills:clearOrphanSymlinks')
 */
function getRegisteredHandler(channel: string): (
  event: unknown,
  arg: {
    items: Array<{
      skillName?: string
      linkName?: string
      links?: Array<{
        agentId: string | null
        linkPath: string
        targetPath: string
      }>
      agentId?: string | null
      linkPath?: string
      targetPath?: string
    }>
  },
) => Promise<unknown> {
  const registration = handleMock.mock.calls.find(([name]) => name === channel)
  if (!registration) {
    throw new Error(`No handler registered for ${channel}`)
  }
  return registration[1] as (
    event: unknown,
    arg: {
      items: Array<{
        skillName?: string
        linkName?: string
        links?: Array<{
          agentId: string | null
          linkPath: string
          targetPath: string
        }>
        agentId?: string | null
        linkPath?: string
        targetPath?: string
      }>
    },
  ) => Promise<unknown>
}

describe('skills:clearOrphanSymlinks handler', () => {
  let tempHome = ''

  beforeEach(async () => {
    vi.resetModules()
    handleMock.mockReset()
    trashItemMock.mockReset()
    tempHome = await mkdtemp(join(tmpdir(), 'skills-desktop-orphan-ipc-'))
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
    await rm(tempHome, { recursive: true, force: true })
  })

  test('unlinks a reviewed orphan symlink without creating a source-delete tombstone', async () => {
    // Arrange
    const skillName = 'abandoned'
    const codexSkillsDir = join(tempHome, '.codex', 'skills')
    const targetPath = join(tempHome, '.agents', 'skills', skillName)
    const linkPath = join(codexSkillsDir, skillName)
    await mkdir(codexSkillsDir, { recursive: true })
    await symlink(targetPath, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearOrphanSymlinks')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            skillName,
            links: [{ agentId: 'codex', linkPath, targetPath }],
          },
        ],
      },
    )

    // Assert
    expect(result).toEqual({
      items: [
        {
          skillName,
          outcome: 'orphan-cleared',
          removed: [{ path: linkPath, kind: 'symlink' }],
        },
      ],
    })
    await expect(lstat(linkPath)).rejects.toThrow(/ENOENT/)
    expect(trashItemMock).not.toHaveBeenCalled()
  })

  test('leaves an orphan link that is already gone out of the removed list', async () => {
    // Arrange: one agent link was deleted outside the app after the review.
    const skillName = 'half-gone'
    const codexSkillsDir = join(tempHome, '.codex', 'skills')
    const cursorSkillsDir = join(tempHome, '.cursor', 'skills')
    const targetPath = join(tempHome, '.agents', 'skills', skillName)
    const goneLinkPath = join(codexSkillsDir, skillName)
    const linkPath = join(cursorSkillsDir, skillName)
    await mkdir(codexSkillsDir, { recursive: true })
    await mkdir(cursorSkillsDir, { recursive: true })
    await symlink(targetPath, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearOrphanSymlinks')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            skillName,
            links: [
              { agentId: 'codex', linkPath: goneLinkPath, targetPath },
              { agentId: 'cursor', linkPath, targetPath },
            ],
          },
        ],
      },
    )

    // Assert
    expect(result).toEqual({
      items: [
        {
          skillName: 'half-gone',
          outcome: 'orphan-cleared',
          removed: [{ path: linkPath, kind: 'symlink' }],
        },
      ],
    })
  })

  test('preserves orphan links when a source symlink points to a restored skill', async () => {
    // Arrange
    const skillName = 'restored-source-alias'
    const sourceDir = join(tempHome, '.agents', 'skills')
    const sourcePath = join(sourceDir, skillName)
    const restoredSkillPath = join(tempHome, 'restored-skill')
    const codexSkillsDir = join(tempHome, '.codex', 'skills')
    const linkPath = join(codexSkillsDir, skillName)
    const targetPath = join(tempHome, 'missing-target')
    await mkdir(sourceDir, { recursive: true })
    await mkdir(restoredSkillPath)
    await writeFile(join(restoredSkillPath, 'SKILL.md'), '# Restored')
    await mkdir(codexSkillsDir, { recursive: true })
    await symlink(restoredSkillPath, sourcePath)
    await symlink(targetPath, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearOrphanSymlinks')

    // Act
    const result = await handler(
      {},
      {
        items: [
          { skillName, links: [{ agentId: 'codex', linkPath, targetPath }] },
        ],
      },
    )

    // Assert
    expect(result).toEqual({
      items: [
        {
          skillName,
          outcome: 'error',
          error: {
            message:
              '~/.agents/skills has a usable skill. Rescan before cleanup.',
            code: 'ESTALE',
          },
        },
      ],
    })
    expect(await readlink(sourcePath)).toBe(restoredSkillPath)
    expect((await lstat(restoredSkillPath)).isDirectory()).toBe(true)
    expect(await readlink(linkPath)).toBe(targetPath)
    expect(trashItemMock).not.toHaveBeenCalled()
  })

  test('preserves orphan links when a source symlink target cannot be verified', async () => {
    // Arrange
    const skillName = 'unverifiable-source-alias'
    const sourceDir = join(tempHome, '.agents', 'skills')
    const sourcePath = join(sourceDir, skillName)
    const codexSkillsDir = join(tempHome, '.codex', 'skills')
    const linkPath = join(codexSkillsDir, skillName)
    const targetPath = join(tempHome, 'missing-target')
    await mkdir(sourceDir, { recursive: true })
    await mkdir(codexSkillsDir, { recursive: true })
    // A real symlink loop must remain protected instead of being treated as missing.
    await symlink(sourcePath, sourcePath)
    await symlink(targetPath, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearOrphanSymlinks')

    // Act
    const result = await handler(
      {},
      {
        items: [
          { skillName, links: [{ agentId: 'codex', linkPath, targetPath }] },
        ],
      },
    )

    // Assert
    expect(result).toEqual({
      items: [
        {
          skillName,
          outcome: 'error',
          error: {
            message: expect.stringMatching(
              /^Cannot verify ~\/\.agents\/skills: /,
            ),
            code: 'ESTALE',
          },
        },
      ],
    })
    expect(await readlink(sourcePath)).toBe(sourcePath)
    expect(await readlink(linkPath)).toBe(targetPath)
    expect(trashItemMock).not.toHaveBeenCalled()
  })

  test('refuses orphan cleanup when a source skill was restored before mutation', async () => {
    // Arrange
    const skillName = 'restored-source'
    const sourceDir = join(tempHome, '.agents', 'skills', skillName)
    const codexSkillsDir = join(tempHome, '.codex', 'skills')
    const targetPath = sourceDir
    const linkPath = join(codexSkillsDir, skillName)
    await mkdir(sourceDir, { recursive: true })
    await writeFile(join(sourceDir, 'SKILL.md'), '# Restored')
    await mkdir(codexSkillsDir, { recursive: true })
    await symlink(sourceDir, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearOrphanSymlinks')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            skillName,
            links: [{ agentId: 'codex', linkPath, targetPath }],
          },
        ],
      },
    )

    // Assert
    expect(result).toEqual({
      items: [
        {
          skillName,
          outcome: 'error',
          error: {
            message:
              '~/.agents/skills has a usable skill. Rescan before cleanup.',
            code: 'ESTALE',
          },
        },
      ],
    })
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true)
  })

  test('cleans both orphan records when Claude skills aliases the source directory containing dangling links', async () => {
    // Arrange
    const sourceDir = join(tempHome, '.agents', 'skills')
    const claudeDir = join(tempHome, '.claude')
    const claudeSkillsDir = join(claudeDir, 'skills')
    await mkdir(sourceDir, { recursive: true })
    await mkdir(claudeDir, { recursive: true })
    await symlink('../.agents/skills', claudeSkillsDir)
    const items = await Promise.all(
      ['gstack-checkpoint', 'gstack-claude'].map(async (skillName) => {
        const targetPath = join(
          sourceDir,
          'gstack',
          '.agents',
          'skills',
          skillName,
        )
        const linkPath = join(claudeSkillsDir, skillName)
        await symlink(`${targetPath}/`, join(sourceDir, skillName))
        return {
          skillName,
          links: [{ agentId: 'claude-code', linkPath, targetPath }],
        }
      }),
    )
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearOrphanSymlinks')

    // Act
    const result = await handler({}, { items })

    // Assert
    expect(result).toEqual({
      items: [
        {
          skillName: 'gstack-checkpoint',
          outcome: 'orphan-cleared',
          removed: [
            {
              path: join(claudeSkillsDir, 'gstack-checkpoint'),
              kind: 'symlink',
            },
          ],
        },
        {
          skillName: 'gstack-claude',
          outcome: 'orphan-cleared',
          removed: [
            { path: join(claudeSkillsDir, 'gstack-claude'), kind: 'symlink' },
          ],
        },
      ],
    })
    await expect(lstat(join(sourceDir, 'gstack-checkpoint'))).rejects.toThrow(
      /ENOENT/,
    )
    await expect(lstat(join(sourceDir, 'gstack-claude'))).rejects.toThrow(
      /ENOENT/,
    )
    expect((await lstat(sourceDir)).isDirectory()).toBe(true)
    expect(await readlink(claudeSkillsDir)).toBe('../.agents/skills')
    expect(trashItemMock).not.toHaveBeenCalled()
  })

  // protects=Delete on an orphan clears the link in the source folder for good; fails_when=the link stays, a skill beside it goes, or it lands in the trash; no_claim=Electron is mocked, the disk is a real temporary home
  test('removes a dead link in the source folder and nothing beside it', async () => {
    // Arrange
    const sourceDir = join(tempHome, '.agents', 'skills')
    const linkPath = join(sourceDir, 'dead')
    const targetPath = join(tempHome, 'dev', 'dead')
    await mkdir(join(sourceDir, 'alive'), { recursive: true })
    await symlink(targetPath, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearOrphanSymlinks')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            skillName: 'dead',
            links: [{ agentId: null, linkPath, targetPath }],
          },
        ],
      },
    )

    // Assert
    expect(result).toEqual({
      items: [
        {
          skillName: 'dead',
          outcome: 'orphan-cleared',
          removed: [{ path: linkPath, kind: 'symlink' }],
        },
      ],
    })
    expect(await readdir(sourceDir)).toEqual(['alive'])
    expect(await readdir(join(tempHome, '.agents'))).toEqual(['skills'])
    expect(trashItemMock).not.toHaveBeenCalled()
  })

  // protects=one Delete leaves no link of that name behind; fails_when=the source link stays, as in issue 537; no_claim=the order of the two removals
  test('removes a dead source link together with the agent link that leads to it', async () => {
    // Arrange
    const sourceDir = join(tempHome, '.agents', 'skills')
    const codexSkillsDir = join(tempHome, '.codex', 'skills')
    const sourceLink = join(sourceDir, 'dead')
    const agentLink = join(codexSkillsDir, 'dead')
    const targetPath = join(tempHome, 'dev', 'dead')
    await mkdir(sourceDir, { recursive: true })
    await mkdir(codexSkillsDir, { recursive: true })
    await symlink(targetPath, sourceLink)
    await symlink(sourceLink, agentLink)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearOrphanSymlinks')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            skillName: 'dead',
            links: [
              { agentId: null, linkPath: sourceLink, targetPath },
              {
                agentId: 'codex',
                linkPath: agentLink,
                targetPath: sourceLink,
              },
            ],
          },
        ],
      },
    )

    // Assert
    expect(result).toEqual({
      items: [
        {
          skillName: 'dead',
          outcome: 'orphan-cleared',
          removed: [
            { path: sourceLink, kind: 'symlink' },
            { path: agentLink, kind: 'symlink' },
          ],
        },
      ],
    })
    expect(await readdir(sourceDir)).toEqual([])
    expect(await readdir(codexSkillsDir)).toEqual([])
  })

  // protects=every orphan the list shows can be cleaned; fails_when=something in an agent folder that is no skill blocks the cleanup with "Rescan", which changes nothing; no_claim=folders without read rights
  test('removes a dead source link although agent folders hold a folder without SKILL.md, a file and a skill in other case with that name', async () => {
    // Arrange
    const sourceDir = join(tempHome, '.agents', 'skills')
    const notes = join(tempHome, '.codex', 'skills', 'dead')
    const file = join(tempHome, '.cursor', 'skills', 'dead')
    const otherCase = join(tempHome, '.claude', 'skills', 'Dead')
    const linkPath = join(sourceDir, 'dead')
    const targetPath = join(tempHome, 'dev', 'dead')
    await mkdir(sourceDir, { recursive: true })
    await mkdir(notes, { recursive: true })
    await mkdir(join(tempHome, '.cursor', 'skills'), { recursive: true })
    await writeFile(file, 'notes')
    await mkdir(otherCase, { recursive: true })
    await writeFile(join(otherCase, 'SKILL.md'), '# Dead')
    await symlink(targetPath, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearOrphanSymlinks')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            skillName: 'dead',
            links: [{ agentId: null, linkPath, targetPath }],
          },
        ],
      },
    )

    // Assert
    expect(result).toMatchObject({ items: [{ outcome: 'orphan-cleared' }] })
    expect(await readdir(sourceDir)).toEqual([])
    expect((await lstat(notes)).isDirectory()).toBe(true)
    expect((await lstat(file)).isFile()).toBe(true)
    expect(await readdir(otherCase)).toEqual(['SKILL.md'])
  })

  // protects=every orphan in the list can be cleaned, also when ~/.agents/skills has something else with its name; fails_when=an entry that the scan does not list as a skill counts as one; no_claim=the entry itself, it stays as it is
  test.each([
    { entry: 'a file', path: 'dead' },
    { entry: 'a folder without SKILL.md', path: 'dead/notes.md' },
    { entry: 'a skill in other case', path: 'Dead/SKILL.md' },
  ])(
    'removes a dead agent link while the source folder has $entry with that name',
    async ({ path }) => {
      // Arrange
      const sourceEntry = join(tempHome, '.agents', 'skills', path)
      const agentDir = join(tempHome, '.codex', 'skills')
      const linkPath = join(agentDir, 'dead')
      const targetPath = join(tempHome, 'dev', 'dead')
      await mkdir(dirname(sourceEntry), { recursive: true })
      await writeFile(sourceEntry, 'text')
      await mkdir(agentDir, { recursive: true })
      await symlink(targetPath, linkPath)
      const { registerSkillsHandlers } = await import('./skills')
      registerSkillsHandlers()
      const handler = getRegisteredHandler('skills:clearOrphanSymlinks')

      // Act
      const result = await handler(
        {},
        {
          items: [
            {
              skillName: 'dead',
              links: [{ agentId: 'codex', linkPath, targetPath }],
            },
          ],
        },
      )

      // Assert
      expect(result).toMatchObject({ items: [{ outcome: 'orphan-cleared' }] })
      expect(await readdir(agentDir)).toEqual([])
      expect((await lstat(sourceEntry)).isFile()).toBe(true)
    },
  )

  // protects=an agent folder without rights does not stop the cleanup of a link in another folder; fails_when=every orphan cleanup answers "Cannot verify"; no_claim=a run as root, which can open every folder
  test.skipIf(process.getuid?.() === 0).each([
    { access: 'only be searched', mode: 0o111 },
    { access: 'only be listed', mode: 0o444 },
    { access: 'not be opened', mode: 0o000 },
  ])(
    'removes a dead source link while another agent folder can $access',
    async ({ mode }) => {
      // Arrange
      const sourceDir = join(tempHome, '.agents', 'skills')
      const closedFolder = join(tempHome, '.codex', 'skills')
      const linkPath = join(sourceDir, 'dead')
      const targetPath = join(tempHome, 'dev', 'dead')
      await mkdir(sourceDir, { recursive: true })
      await mkdir(closedFolder, { recursive: true })
      await symlink(targetPath, linkPath)
      const { registerSkillsHandlers } = await import('./skills')
      registerSkillsHandlers()
      const handler = getRegisteredHandler('skills:clearOrphanSymlinks')
      await chmod(closedFolder, mode)

      // Act
      const result = await handler(
        {},
        {
          items: [
            {
              skillName: 'dead',
              links: [{ agentId: null, linkPath, targetPath }],
            },
          ],
        },
      ).finally(async () => chmod(closedFolder, 0o755))

      // Assert
      expect(result).toMatchObject({ items: [{ outcome: 'orphan-cleared' }] })
      expect(await readdir(sourceDir)).toEqual([])
    },
  )

  // protects=the list after a cleanup says for each link why it stayed; fails_when=one reason stands for every link of the row; no_claim=a run as root, which can write in every folder
  test.skipIf(process.getuid?.() === 0)(
    'gives each link that stays its own reason',
    async () => {
      // Arrange
      const sourceDir = join(tempHome, '.agents', 'skills')
      const codexDir = join(tempHome, '.codex', 'skills')
      const cursorDir = join(tempHome, '.cursor', 'skills')
      const targetPath = join(tempHome, 'dev', 'dead')
      for (const folder of [sourceDir, codexDir, cursorDir]) {
        await mkdir(folder, { recursive: true })
        await symlink(targetPath, join(folder, 'dead'))
      }
      const { registerSkillsHandlers } = await import('./skills')
      registerSkillsHandlers()
      const handler = getRegisteredHandler('skills:clearOrphanSymlinks')
      await chmod(sourceDir, 0o555)
      await chmod(codexDir, 0o555)

      // Act
      const result = await handler(
        {},
        {
          items: [
            {
              skillName: 'dead',
              links: [
                { agentId: null, folder: sourceDir },
                { agentId: 'codex', folder: codexDir },
                { agentId: 'cursor', folder: cursorDir },
              ].map(({ agentId, folder }) => ({
                agentId,
                linkPath: join(folder, 'dead'),
                targetPath,
              })),
            },
          ],
        },
      ).finally(async () => {
        await chmod(sourceDir, 0o755)
        await chmod(codexDir, 0o755)
      })

      // Assert
      expect(result).toMatchObject({
        items: [
          {
            outcome: 'error',
            removed: [{ path: join(cursorDir, 'dead') }],
            failedLinks: [
              {
                linkPath: join(sourceDir, 'dead'),
                error: {
                  code: 'EACCES',
                  message: expect.stringContaining(join(sourceDir, 'dead')),
                },
              },
              {
                linkPath: join(codexDir, 'dead'),
                error: {
                  code: 'EACCES',
                  message: expect.stringContaining(join(codexDir, 'dead')),
                },
              },
            ],
          },
        ],
      })
    },
  )

  // protects=an agent's skill of that name that cannot be read stops the cleanup, because it may be usable; fails_when=a failed look counts as "no skill"; no_claim=a run as root, which can read it
  test.skipIf(process.getuid?.() === 0)(
    'keeps the links while the skill of that name in an agent folder cannot be read',
    async () => {
      // Arrange
      const sourceDir = join(tempHome, '.agents', 'skills')
      const localSkill = join(tempHome, '.codex', 'skills', 'dead')
      const linkPath = join(sourceDir, 'dead')
      const targetPath = join(tempHome, 'dev', 'dead')
      await mkdir(sourceDir, { recursive: true })
      await mkdir(localSkill, { recursive: true })
      await writeFile(join(localSkill, 'SKILL.md'), '# Dead')
      await symlink(targetPath, linkPath)
      const { registerSkillsHandlers } = await import('./skills')
      registerSkillsHandlers()
      const handler = getRegisteredHandler('skills:clearOrphanSymlinks')
      await chmod(localSkill, 0o000)

      // Act
      const result = await handler(
        {},
        {
          items: [
            {
              skillName: 'dead',
              links: [{ agentId: null, linkPath, targetPath }],
            },
          ],
        },
      ).finally(async () => chmod(localSkill, 0o755))

      // Assert
      expect(result).toMatchObject({
        items: [
          {
            outcome: 'error',
            error: { message: expect.stringMatching(/^Cannot verify Codex/) },
          },
        ],
      })
      expect(await readlink(linkPath)).toBe(targetPath)
    },
  )

  // protects=a row that is no orphan any more is not cleaned as one; fails_when=the links go although an agent has a usable skill with that name by now; no_claim=Symlink Health, it cleans such a link after a new scan
  test('keeps the links when an agent has a usable skill of that name by now', async () => {
    // Arrange
    const sourceDir = join(tempHome, '.agents', 'skills')
    const localSkill = join(tempHome, '.codex', 'skills', 'dead')
    const linkPath = join(sourceDir, 'dead')
    const targetPath = join(tempHome, 'dev', 'dead')
    await mkdir(sourceDir, { recursive: true })
    await mkdir(localSkill, { recursive: true })
    await writeFile(join(localSkill, 'SKILL.md'), '# Dead')
    await symlink(targetPath, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearOrphanSymlinks')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            skillName: 'dead',
            links: [{ agentId: null, linkPath, targetPath }],
          },
        ],
      },
    )

    // Assert
    expect(result).toMatchObject({
      items: [{ outcome: 'error', error: { code: 'ESTALE' } }],
    })
    expect(await readlink(linkPath)).toBe(targetPath)
  })

  // protects=a row that is no orphan any more is not cleaned as one, also when the usable skill is a link; fails_when=only a real folder of an agent counts as a usable skill; no_claim=Symlink Health, it cleans such a link after a new scan
  test('keeps the links when an agent has a working link to a skill of that name by now', async () => {
    // Arrange
    const sourceDir = join(tempHome, '.agents', 'skills')
    const checkout = join(tempHome, 'checkout')
    const linkPath = join(sourceDir, 'dead')
    const targetPath = join(tempHome, 'dev', 'dead')
    await mkdir(sourceDir, { recursive: true })
    await mkdir(checkout, { recursive: true })
    await writeFile(join(checkout, 'SKILL.md'), '# Dead')
    await mkdir(join(tempHome, '.codex', 'skills'), { recursive: true })
    await symlink(checkout, join(tempHome, '.codex', 'skills', 'dead'))
    await symlink(targetPath, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearOrphanSymlinks')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            skillName: 'dead',
            links: [{ agentId: null, linkPath, targetPath }],
          },
        ],
      },
    )

    // Assert
    expect(result).toMatchObject({
      items: [
        {
          outcome: 'error',
          error: {
            message: 'Codex has a usable skill. Rescan before cleanup.',
            code: 'ESTALE',
          },
        },
      ],
    })
    expect(await readlink(linkPath)).toBe(targetPath)
  })

  // protects=a cleanup removes links directly in a skills folder only; fails_when=the path from the window is checked as text and used as it is, so macOS follows the link before `..` out of the folder; no_claim=other channels, they build the path themselves
  test.each([
    { channel: 'skills:clearOrphanSymlinks', agentId: null },
    { channel: 'skills:clearOrphanSymlinks', agentId: 'cursor' },
    { channel: 'skills:clearBrokenSymlinkSlots', agentId: null },
    { channel: 'skills:clearBrokenSymlinkSlots', agentId: 'cursor' },
  ])(
    '$channel keeps a dead link outside of the folder of $agentId that the window reaches through a linked skill',
    async ({ channel, agentId }) => {
      // Arrange
      const skillsFolder = join(
        tempHome,
        agentId === null ? '.agents' : '.cursor',
        'skills',
      )
      const outsideLink = join(tempHome, 'work', 'dead')
      const targetPath = join(tempHome, 'gone')
      await mkdir(skillsFolder, { recursive: true })
      await mkdir(join(tempHome, 'work', 'inner'), { recursive: true })
      await symlink(
        join(tempHome, 'work', 'inner'),
        join(skillsFolder, 'pivot'),
      )
      await symlink(targetPath, outsideLink)
      const link = {
        agentId,
        linkPath: `${skillsFolder}/pivot/../dead`,
        targetPath,
      }
      const { registerSkillsHandlers } = await import('./skills')
      registerSkillsHandlers()
      const handler = getRegisteredHandler(channel)

      // Act
      await handler(
        {},
        {
          items: [
            channel === 'skills:clearOrphanSymlinks'
              ? { skillName: 'dead', links: [link] }
              : { linkName: 'dead', ...link },
          ],
        },
      )

      // Assert
      expect(await readlink(outsideLink)).toBe(targetPath)
    },
  )

  // protects=a skill that came back between review and Delete keeps its link; fails_when=the link to a live folder is removed; no_claim=a change during the last file operation, trashService tests cover that
  test('keeps a source link whose target is there again', async () => {
    // Arrange
    const sourceDir = join(tempHome, '.agents', 'skills')
    const linkPath = join(sourceDir, 'dead')
    const targetPath = join(tempHome, 'dev', 'dead')
    await mkdir(sourceDir, { recursive: true })
    await symlink(targetPath, linkPath)
    await mkdir(targetPath, { recursive: true })
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearOrphanSymlinks')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            skillName: 'dead',
            links: [{ agentId: null, linkPath, targetPath }],
          },
        ],
      },
    )

    // Assert
    expect(result).toMatchObject({
      items: [{ outcome: 'error', error: { code: 'ESTALE' } }],
    })
    expect(await readlink(linkPath)).toBe(targetPath)
  })

  // protects=a link that works is never removed, whatever the window sends; fails_when=the check looks at another path than the one macOS follows; no_claim=the scan, its own test covers that
  test('keeps a working link that goes up from inside a linked folder', async () => {
    // Arrange
    const sourceDir = join(tempHome, '.agents', 'skills')
    const linkPath = join(sourceDir, 'data')
    await mkdir(sourceDir, { recursive: true })
    await mkdir(join(tempHome, 'other', 'inner'), { recursive: true })
    await mkdir(join(tempHome, 'other', 'data'))
    await mkdir(join(tempHome, 'base'))
    await symlink(
      join(tempHome, 'other', 'inner'),
      join(tempHome, 'base', 'alias'),
    )
    await symlink(`${tempHome}/base/alias/../data`, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearBrokenSymlinkSlots')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            agentId: null,
            linkName: 'data',
            linkPath,
            targetPath: join(tempHome, 'base', 'data'),
          },
        ],
      },
    )

    // Assert
    expect(result).toMatchObject({
      items: [{ outcome: 'error', error: { code: 'ESTALE' } }],
    })
    expect(await readlink(linkPath)).toBe(`${tempHome}/base/alias/../data`)
  })

  // protects=a link that leads somewhere else than the reviewed one stays, also when the text of both ends at the same path; fails_when=the two targets are compared as text; no_claim=a change during the last file operation
  test('keeps a link that goes through a linked folder to another place than reviewed', async () => {
    // Arrange
    const sourceDir = join(tempHome, '.agents', 'skills')
    const linkPath = join(sourceDir, 'task')
    const reviewedTarget = join(tempHome, 'base', 'task')
    const replacement = `${tempHome}/base/alias/../task`
    await mkdir(sourceDir, { recursive: true })
    await mkdir(join(tempHome, 'other', 'inner'), { recursive: true })
    await mkdir(reviewedTarget, { recursive: true })
    await symlink(
      join(tempHome, 'other', 'inner'),
      join(tempHome, 'base', 'alias'),
    )
    await symlink(replacement, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearBrokenSymlinkSlots')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            agentId: null,
            linkName: 'task',
            linkPath,
            targetPath: reviewedTarget,
          },
        ],
      },
    )

    // Assert
    expect(result).toMatchObject({
      items: [{ outcome: 'error', error: { code: 'ESTALE' } }],
    })
    expect(await readlink(linkPath)).toBe(replacement)
  })

  // protects=a link over a folder that is not there now, such as a disk that is not connected, is not taken for the reviewed one; fails_when=the part that cannot be followed is taken off the text; no_claim=a disk that comes back during the cleanup
  test('keeps a link that goes through a folder nobody can follow now', async () => {
    // Arrange
    const sourceDir = join(tempHome, '.agents', 'skills')
    const linkPath = join(sourceDir, 'task')
    const replacement = `${tempHome}/base/offline/../task`
    await mkdir(sourceDir, { recursive: true })
    await mkdir(join(tempHome, 'base'))
    await symlink(join(tempHome, 'disk', 'dir'), join(tempHome, 'base/offline'))
    await symlink(replacement, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearBrokenSymlinkSlots')
    const clean = async (targetPath: string) =>
      handler(
        {},
        { items: [{ agentId: null, linkName: 'task', linkPath, targetPath }] },
      )

    // Act
    const asReviewedElsewhere = await clean(join(tempHome, 'base', 'task'))
    const linkAfterRefusal = await readlink(linkPath)
    const asScanned = await clean(replacement)

    // Assert
    expect(asReviewedElsewhere).toMatchObject({
      items: [{ outcome: 'error', error: { code: 'ESTALE' } }],
    })
    expect(linkAfterRefusal).toBe(replacement)
    expect(asScanned).toMatchObject({ items: [{ outcome: 'unlinked' }] })
  })

  // protects=only the link the user saw is removed; fails_when=another dead link that took its place goes; no_claim=nothing about the list in the window
  test('keeps a source link that leads somewhere else than reviewed', async () => {
    // Arrange
    const sourceDir = join(tempHome, '.agents', 'skills')
    const linkPath = join(sourceDir, 'dead')
    const otherTarget = join(tempHome, 'dev', 'other')
    await mkdir(sourceDir, { recursive: true })
    await symlink(otherTarget, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearOrphanSymlinks')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            skillName: 'dead',
            links: [
              {
                agentId: null,
                linkPath,
                targetPath: join(tempHome, 'dev', 'dead'),
              },
            ],
          },
        ],
      },
    )

    // Assert
    expect(result).toMatchObject({
      items: [{ outcome: 'error', error: { code: 'ESTALE' } }],
    })
    expect(await readlink(linkPath)).toBe(otherTarget)
  })

  // protects=the window cannot use "no agent" to remove a link anywhere else; fails_when=a dead link outside ~/.agents/skills goes; no_claim=relative paths, the schema test covers those
  test('refuses a link outside the source folder when no agent is named', async () => {
    // Arrange
    const codexSkillsDir = join(tempHome, '.codex', 'skills')
    const linkPath = join(codexSkillsDir, 'dead')
    const targetPath = join(tempHome, 'dev', 'dead')
    await mkdir(codexSkillsDir, { recursive: true })
    await symlink(targetPath, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const clearOrphans = getRegisteredHandler('skills:clearOrphanSymlinks')
    const clearSlots = getRegisteredHandler('skills:clearBrokenSymlinkSlots')

    // Act
    const orphanResult = await clearOrphans(
      {},
      {
        items: [
          {
            skillName: 'dead',
            links: [{ agentId: null, linkPath, targetPath }],
          },
        ],
      },
    )
    const slotResult = await clearSlots(
      {},
      { items: [{ agentId: null, linkName: 'dead', linkPath, targetPath }] },
    )

    // Assert
    expect(orphanResult).toMatchObject({
      items: [{ outcome: 'error', error: { code: 'ESTALE' } }],
    })
    expect(slotResult).toMatchObject({
      items: [{ outcome: 'error', error: { code: 'ESTALE' } }],
    })
    expect(await readlink(linkPath)).toBe(targetPath)
  })

  test('resolves broken targets through a symlinked Devin config parent before unlinking', async () => {
    // Arrange
    const skillName = 'devin-orphan'
    const physicalConfigDir = join(tempHome, 'dotfiles', '.config')
    const logicalConfigDir = join(tempHome, '.config')
    const devinSkillsDir = join(logicalConfigDir, 'devin', 'skills')
    const physicalDevinSkillsDir = join(physicalConfigDir, 'devin', 'skills')
    const linkPath = join(devinSkillsDir, skillName)
    await mkdir(physicalDevinSkillsDir, { recursive: true })
    await symlink(physicalConfigDir, logicalConfigDir)
    const relativeMissingTarget = relative(
      physicalDevinSkillsDir,
      join(tempHome, '.agents', 'skills', skillName),
    )
    const targetPath = join(
      await realpath(physicalDevinSkillsDir),
      relativeMissingTarget,
    )
    await symlink(relativeMissingTarget, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearOrphanSymlinks')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            skillName,
            links: [{ agentId: 'devin', linkPath, targetPath }],
          },
        ],
      },
    )

    // Assert
    expect(result).toEqual({
      items: [
        {
          skillName,
          outcome: 'orphan-cleared',
          removed: [{ path: linkPath, kind: 'symlink' }],
        },
      ],
    })
    await expect(lstat(linkPath)).rejects.toThrow(/ENOENT/)
    expect((await lstat(logicalConfigDir)).isSymbolicLink()).toBe(true)
  })

  test('refuses orphan cleanup when the reviewed target changed before unlink', async () => {
    // Arrange
    const skillName = 'orphan-target-swapped'
    const codexSkillsDir = join(tempHome, '.codex', 'skills')
    const reviewedTargetPath = join(tempHome, '.agents', 'skills', skillName)
    const currentTargetPath = join(
      tempHome,
      '.agents',
      'skills',
      'other-orphan-target',
    )
    const linkPath = join(codexSkillsDir, skillName)
    await mkdir(codexSkillsDir, { recursive: true })
    await symlink(currentTargetPath, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearOrphanSymlinks')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            skillName,
            links: [
              {
                agentId: 'codex',
                linkPath,
                targetPath: reviewedTargetPath,
              },
            ],
          },
        ],
      },
    )

    // Assert
    expect(result).toEqual({
      items: [
        {
          skillName,
          outcome: 'error',
          error: {
            message:
              'Reviewed orphan link target changed. Rescan before cleanup.',
            code: 'ESTALE',
          },
          failedLinks: [
            {
              linkPath,
              error: {
                message:
                  'Reviewed orphan link target changed. Rescan before cleanup.',
                code: 'ESTALE',
              },
            },
          ],
        },
      ],
    })
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true)
  })
})

describe('skills:clearBrokenSymlinkSlots handler', () => {
  let tempHome = ''

  beforeEach(async () => {
    vi.resetModules()
    handleMock.mockReset()
    trashItemMock.mockReset()
    tempHome = await mkdtemp(join(tmpdir(), 'skills-desktop-broken-ipc-'))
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
    await rm(tempHome, { recursive: true, force: true })
  })

  test('unlinks a reviewed broken slot only when the exact target is still missing', async () => {
    // Arrange
    const skillName = 'stale-source-slot'
    const codexSkillsDir = join(tempHome, '.codex', 'skills')
    const targetPath = join(tempHome, '.agents', 'skills', skillName)
    const linkPath = join(codexSkillsDir, skillName)
    await mkdir(codexSkillsDir, { recursive: true })
    await symlink(targetPath, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearBrokenSymlinkSlots')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            agentId: 'codex',
            linkName: skillName,
            linkPath,
            targetPath,
          },
        ],
      },
    )

    // Assert
    expect(result).toEqual({
      items: [{ agentId: 'codex', skillName, linkPath, outcome: 'unlinked' }],
    })
    await expect(lstat(linkPath)).rejects.toThrow(/ENOENT/)
  })

  // protects=Symlink Health removes the dead source link and leaves the usable skill of the same name; fails_when=the link stays or the folder goes; no_claim=Electron is mocked
  test('removes a dead source link and keeps the real agent folder of the same name', async () => {
    // Arrange
    const sourceDir = join(tempHome, '.agents', 'skills')
    const localSkill = join(tempHome, '.codex', 'skills', 'dead')
    const linkPath = join(sourceDir, 'dead')
    const targetPath = join(tempHome, 'dev', 'dead')
    await mkdir(sourceDir, { recursive: true })
    await mkdir(localSkill, { recursive: true })
    await writeFile(join(localSkill, 'SKILL.md'), '# Dead')
    await symlink(targetPath, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearBrokenSymlinkSlots')

    // Act
    const result = await handler(
      {},
      { items: [{ agentId: null, linkName: 'dead', linkPath, targetPath }] },
    )

    // Assert
    expect(result).toEqual({
      items: [
        { agentId: null, skillName: 'dead', linkPath, outcome: 'unlinked' },
      ],
    })
    expect(await readdir(sourceDir)).toEqual([])
    expect(await readdir(localSkill)).toEqual(['SKILL.md'])
  })

  test('refuses to unlink a reviewed broken slot when its target was restored', async () => {
    // Arrange
    const skillName = 'restored-target-slot'
    const codexSkillsDir = join(tempHome, '.codex', 'skills')
    const targetPath = join(tempHome, '.agents', 'skills', skillName)
    const linkPath = join(codexSkillsDir, skillName)
    await mkdir(codexSkillsDir, { recursive: true })
    await mkdir(targetPath, { recursive: true })
    await symlink(targetPath, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearBrokenSymlinkSlots')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            agentId: 'codex',
            linkName: skillName,
            linkPath,
            targetPath,
          },
        ],
      },
    )

    // Assert
    expect(result).toEqual({
      items: [
        {
          skillName,
          agentId: 'codex',
          linkPath,
          outcome: 'error',
          error: {
            message:
              'Reviewed broken link target now exists. Rescan before cleanup.',
            code: 'ESTALE',
          },
        },
      ],
    })
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true)
  })

  test('refuses to unlink when the reviewed link path no longer matches the agent slot', async () => {
    // Arrange
    const skillName = 'path-swapped-slot'
    const codexSkillsDir = join(tempHome, '.codex', 'skills')
    const targetPath = join(tempHome, '.agents', 'skills', skillName)
    const linkPath = join(codexSkillsDir, skillName)
    const reviewedLinkPath = join(codexSkillsDir, 'other-slot')
    await mkdir(codexSkillsDir, { recursive: true })
    await symlink(targetPath, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearBrokenSymlinkSlots')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            agentId: 'codex',
            linkName: skillName,
            linkPath: reviewedLinkPath,
            targetPath,
          },
        ],
      },
    )

    // Assert
    expect(result).toEqual({
      items: [
        {
          agentId: 'codex',
          skillName,
          linkPath: reviewedLinkPath,
          outcome: 'error',
          error: {
            message: 'Reviewed broken link path no longer matches agent slot',
            code: 'ESTALE',
          },
        },
      ],
    })
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true)
  })

  test('refuses to unlink when the reviewed broken slot target changed', async () => {
    // Arrange
    const skillName = 'target-swapped-slot'
    const codexSkillsDir = join(tempHome, '.codex', 'skills')
    const reviewedTargetPath = join(tempHome, '.agents', 'skills', skillName)
    const currentTargetPath = join(
      tempHome,
      '.agents',
      'skills',
      'other-target',
    )
    const linkPath = join(codexSkillsDir, skillName)
    await mkdir(codexSkillsDir, { recursive: true })
    await symlink(currentTargetPath, linkPath)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearBrokenSymlinkSlots')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            agentId: 'codex',
            linkName: skillName,
            linkPath,
            targetPath: reviewedTargetPath,
          },
        ],
      },
    )

    // Assert
    expect(result).toEqual({
      items: [
        {
          agentId: 'codex',
          skillName,
          linkPath,
          outcome: 'error',
          error: {
            message:
              'Reviewed broken link target changed. Rescan before cleanup.',
            code: 'ESTALE',
          },
        },
      ],
    })
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true)
  })

  test('keeps a local replacement when a reviewed link becomes a folder before guarded commit', async () => {
    // Arrange
    const skillName = 'replacement-race-slot'
    const codexSkillsDir = join(tempHome, '.codex', 'skills')
    const targetPath = join(tempHome, '.agents', 'skills', skillName)
    const linkPath = join(codexSkillsDir, skillName)
    await mkdir(codexSkillsDir, { recursive: true })
    await symlink(targetPath, linkPath)
    vi.doMock('node:fs/promises', async () => {
      const actual =
        await vi.importActual<typeof NodeFsPromises>('node:fs/promises')
      return {
        ...actual,
        rename: async (oldPath: string, newPath: string): Promise<void> => {
          if (String(oldPath) === linkPath) {
            await actual.rm(linkPath, { recursive: true, force: true })
            await actual.mkdir(linkPath, { recursive: true })
          }
          return actual.rename(oldPath, newPath)
        },
      }
    })
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearBrokenSymlinkSlots')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            agentId: 'codex',
            linkName: skillName,
            linkPath,
            targetPath,
          },
        ],
      },
    )

    // Assert
    expect(result).toEqual({
      items: [
        {
          agentId: 'codex',
          skillName,
          linkPath,
          outcome: 'error',
          error: {
            message: 'Reviewed cleanup slot is no longer a symlink',
            code: 'ESTALE',
          },
        },
      ],
    })
    expect((await lstat(linkPath)).isDirectory()).toBe(true)
  })

  test('keeps a symlink replacement that appears during guarded commit rename', async () => {
    // Arrange
    const skillName = 'replacement-during-rename'
    const codexSkillsDir = join(tempHome, '.codex', 'skills')
    const targetPath = join(tempHome, '.agents', 'skills', skillName)
    const replacementTargetPath = join(
      tempHome,
      '.agents',
      'skills',
      'rename-replacement-target',
    )
    const linkPath = join(codexSkillsDir, skillName)
    await mkdir(codexSkillsDir, { recursive: true })
    await symlink(targetPath, linkPath)
    vi.doMock('node:fs/promises', async () => {
      const actual =
        await vi.importActual<typeof NodeFsPromises>('node:fs/promises')
      return {
        ...actual,
        rename: async (oldPath: string, newPath: string): Promise<void> => {
          if (String(oldPath) === linkPath) {
            await actual.rm(linkPath, { force: true })
            await actual.symlink(replacementTargetPath, linkPath)
          }
          return actual.rename(oldPath, newPath)
        },
      }
    })
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearBrokenSymlinkSlots')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            agentId: 'codex',
            linkName: skillName,
            linkPath,
            targetPath,
          },
        ],
      },
    )

    // Assert
    expect(result).toEqual({
      items: [
        {
          agentId: 'codex',
          skillName,
          linkPath,
          outcome: 'error',
          error: {
            message:
              'Reviewed broken link target changed. Rescan before cleanup.',
            code: 'ESTALE',
          },
        },
      ],
    })
    expect(await readlink(linkPath)).toBe(replacementTargetPath)
  })

  test('restores the reviewed symlink when its target reappears during guarded commit rename', async () => {
    // Arrange
    const skillName = 'target-restore-during-rename'
    const codexSkillsDir = join(tempHome, '.codex', 'skills')
    const targetPath = join(tempHome, '.agents', 'skills', skillName)
    const linkPath = join(codexSkillsDir, skillName)
    await mkdir(codexSkillsDir, { recursive: true })
    await symlink(targetPath, linkPath)
    vi.doMock('node:fs/promises', async () => {
      const actual =
        await vi.importActual<typeof NodeFsPromises>('node:fs/promises')
      return {
        ...actual,
        rename: async (oldPath: string, newPath: string): Promise<void> => {
          if (String(oldPath) === linkPath) {
            await actual.mkdir(targetPath, { recursive: true })
          }
          return actual.rename(oldPath, newPath)
        },
      }
    })
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearBrokenSymlinkSlots')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            agentId: 'codex',
            linkName: skillName,
            linkPath,
            targetPath,
          },
        ],
      },
    )

    // Assert
    expect(result).toEqual({
      items: [
        {
          agentId: 'codex',
          skillName,
          linkPath,
          outcome: 'error',
          error: {
            message:
              'Reviewed broken link target now exists. Rescan before cleanup.',
            code: 'ESTALE',
          },
        },
      ],
    })
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true)
    expect((await lstat(targetPath)).isDirectory()).toBe(true)
  })

  test('refuses when a reviewed link becomes a different symlink before final unlink', async () => {
    // Arrange
    const skillName = 'replacement-symlink-race'
    const codexSkillsDir = join(tempHome, '.codex', 'skills')
    const targetPath = join(tempHome, '.agents', 'skills', skillName)
    const replacementTargetPath = join(
      tempHome,
      '.agents',
      'skills',
      'other-target',
    )
    const linkPath = join(codexSkillsDir, skillName)
    await mkdir(codexSkillsDir, { recursive: true })
    await symlink(targetPath, linkPath)
    let targetProbeCount = 0
    vi.doMock('node:fs/promises', async () => {
      const actual =
        await vi.importActual<typeof NodeFsPromises>('node:fs/promises')
      return {
        ...actual,
        access: async (path: string): Promise<void> => {
          if (String(path) === linkPath) {
            targetProbeCount += 1
            if (targetProbeCount === 1) {
              await actual.rm(linkPath, { force: true })
              await actual.symlink(replacementTargetPath, linkPath)
            }
            throw Object.assign(new Error('missing target'), { code: 'ENOENT' })
          }
          return actual.access(path)
        },
      }
    })
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearBrokenSymlinkSlots')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            agentId: 'codex',
            linkName: skillName,
            linkPath,
            targetPath,
          },
        ],
      },
    )

    // Assert
    expect(result).toEqual({
      items: [
        {
          agentId: 'codex',
          skillName,
          linkPath,
          outcome: 'error',
          error: {
            message:
              'Reviewed broken link target changed. Rescan before cleanup.',
            code: 'ESTALE',
          },
        },
      ],
    })
    expect(await readlink(linkPath)).toBe(replacementTargetPath)
  })

  test('refuses when the reviewed target is restored before final unlink', async () => {
    // Arrange
    const skillName = 'restored-target-race'
    const codexSkillsDir = join(tempHome, '.codex', 'skills')
    const targetPath = join(tempHome, '.agents', 'skills', skillName)
    const linkPath = join(codexSkillsDir, skillName)
    await mkdir(codexSkillsDir, { recursive: true })
    await symlink(targetPath, linkPath)
    let targetProbeCount = 0
    vi.doMock('node:fs/promises', async () => {
      const actual =
        await vi.importActual<typeof NodeFsPromises>('node:fs/promises')
      return {
        ...actual,
        access: async (path: string): Promise<void> => {
          if (String(path) === linkPath && targetProbeCount === 0) {
            targetProbeCount += 1
            await actual.mkdir(targetPath, { recursive: true })
            throw Object.assign(new Error('missing target'), { code: 'ENOENT' })
          }
          return actual.access(path)
        },
      }
    })
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const handler = getRegisteredHandler('skills:clearBrokenSymlinkSlots')

    // Act
    const result = await handler(
      {},
      {
        items: [
          {
            agentId: 'codex',
            linkName: skillName,
            linkPath,
            targetPath,
          },
        ],
      },
    )

    // Assert
    expect(result).toEqual({
      items: [
        {
          agentId: 'codex',
          skillName,
          linkPath,
          outcome: 'error',
          error: {
            message:
              'Reviewed broken link target now exists. Rescan before cleanup.',
            code: 'ESTALE',
          },
        },
      ],
    })
    expect((await lstat(linkPath)).isSymbolicLink()).toBe(true)
    expect((await lstat(targetPath)).isDirectory()).toBe(true)
  })
})
