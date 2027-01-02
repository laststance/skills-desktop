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
import type * as NodeFs from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const handleMock = vi.fn()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (...args: unknown[]) => handleMock(...args),
  },
}))

/**
 * Look up a registered IPC handler by channel name.
 * @param channel - IPC invoke channel to find.
 * @returns Registered handler function.
 * @example
 * const handler = getRegisteredHandler('skills:copyToAgents')
 */
function getRegisteredHandler(
  channel: string,
): (...args: unknown[]) => unknown {
  const registration = handleMock.mock.calls.find(([name]) => name === channel)
  if (!registration) {
    throw new Error(`No handler registered for ${channel}`)
  }
  return registration[1] as (...args: unknown[]) => unknown
}

describe('skills:copyToAgents handler', () => {
  let tempHome = ''

  beforeEach(async () => {
    vi.resetModules()
    handleMock.mockReset()
    tempHome = await mkdtemp(join(tmpdir(), 'skills-desktop-copy-'))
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

  test('copies a source skill into the chosen agent so its files land in the agent dir', async () => {
    // Arrange
    const sourcePath = join(tempHome, '.agents', 'skills', 'task')
    await mkdir(sourcePath, { recursive: true })
    await writeFile(
      join(sourcePath, 'SKILL.md'),
      '---\nname: task\ndescription: Task\n---\n',
    )
    await writeFile(join(sourcePath, 'notes.md'), 'copied payload')

    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const copyToAgentsHandler = getRegisteredHandler('skills:copyToAgents')

    // Act
    const result = (await copyToAgentsHandler(
      {},
      {
        skillName: 'task',
        sourcePath,
        targetAgentIds: ['cursor'],
      },
    )) as {
      success: boolean
      copied: number
      failures: unknown[]
    }

    // Assert
    expect(result).toEqual({
      success: true,
      copied: 1,
      failures: [],
    })

    const copiedSkillPath = join(tempHome, '.cursor', 'skills', 'task')
    await expect(
      readFile(join(copiedSkillPath, 'SKILL.md'), 'utf-8'),
    ).resolves.toContain('name: task')
    await expect(
      readFile(join(copiedSkillPath, 'notes.md'), 'utf-8'),
    ).resolves.toBe('copied payload')
  })

  test('keeps nested symlinks as symlinks when copying a source skill into an agent', async () => {
    // Arrange
    const sourcePath = join(tempHome, '.agents', 'skills', 'task')
    await mkdir(join(sourcePath, 'docs'), { recursive: true })
    await writeFile(join(sourcePath, 'SKILL.md'), '# Task\n')
    await writeFile(
      join(sourcePath, 'docs', 'guide.md'),
      'nested guide',
      'utf-8',
    )
    await symlink('./docs/guide.md', join(sourcePath, 'linked-guide.md'))

    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const copyToAgentsHandler = getRegisteredHandler('skills:copyToAgents')

    // Act
    const result = (await copyToAgentsHandler(
      {},
      {
        skillName: 'task',
        sourcePath,
        targetAgentIds: ['cursor'],
      },
    )) as {
      success: boolean
      copied: number
      failures: unknown[]
    }

    // Assert
    expect(result).toEqual({
      success: true,
      copied: 1,
      failures: [],
    })

    const copiedLinkPath = join(
      tempHome,
      '.cursor',
      'skills',
      'task',
      'linked-guide.md',
    )
    const copiedLinkStats = await lstat(copiedLinkPath)
    expect(copiedLinkStats.isSymbolicLink()).toBe(true)
    await expect(readlink(copiedLinkPath)).resolves.toBe('./docs/guide.md')
    await expect(
      readFile(
        join(tempHome, '.cursor', 'skills', 'task', 'docs', 'guide.md'),
        'utf-8',
      ),
    ).resolves.toBe('nested guide')
  })

  test('copies nothing when the source is a symlink, and says why', async () => {
    // Arrange
    const folder = join(tempHome, '.agents', 'skills', 'task')
    const agentLink = join(tempHome, '.cursor', 'skills', 'task')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'SKILL.md'), '# Task\n')
    await mkdir(join(tempHome, '.cursor', 'skills'), { recursive: true })
    await symlink(folder, agentLink)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const copyToAgentsHandler = getRegisteredHandler('skills:copyToAgents')

    // Act
    const result = await copyToAgentsHandler(
      {},
      {
        skillName: 'task',
        sourcePath: agentLink,
        targetAgentIds: ['codex'],
      },
    )

    // Assert
    expect(result).toEqual({
      success: false,
      copied: 0,
      failures: [{ agentId: 'codex', error: 'Source is not a folder' }],
    })
    await expect(
      lstat(join(tempHome, '.codex', 'skills', 'task')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('gives the copy the name of the folder, where the scan looks for it, and not the title', async () => {
    // Arrange
    const sourcePath = join(tempHome, '.agents', 'skills', 'theme-gen')
    await mkdir(sourcePath, { recursive: true })
    await writeFile(join(sourcePath, 'SKILL.md'), 'name: theme-generator\n')
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()

    // Act
    const result = await getRegisteredHandler('skills:copyToAgents')(
      {},
      { skillName: 'theme-generator', sourcePath, targetAgentIds: ['codex'] },
    )

    // Assert
    expect(result).toEqual({ success: true, copied: 1, failures: [] })
    await expect(readdir(join(tempHome, '.codex', 'skills'))).resolves.toEqual([
      'theme-gen',
    ])
  })

  test('copies nothing when another folder has taken the place of the skill', async () => {
    // Arrange
    const sourcePath = join(tempHome, '.agents', 'skills', 'task')
    await mkdir(sourcePath, { recursive: true })
    await writeFile(join(sourcePath, 'private.txt'), 'private')
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()

    // Act
    const result = await getRegisteredHandler('skills:copyToAgents')(
      {},
      { skillName: 'task', sourcePath, targetAgentIds: ['codex'] },
    )

    // Assert
    expect(result).toEqual({
      success: false,
      copied: 0,
      failures: [{ agentId: 'codex', error: 'Skill folder not found' }],
    })
  })

  test('copies a skill whose folder name is as long as the disk allows', async () => {
    // Arrange
    const longName = 'a'.repeat(255)
    const sourcePath = join(tempHome, '.agents', 'skills', longName)
    await mkdir(sourcePath, { recursive: true })
    await writeFile(join(sourcePath, 'SKILL.md'), '# Long\n')
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()

    // Act
    const result = await getRegisteredHandler('skills:copyToAgents')(
      {},
      { skillName: 'long', sourcePath, targetAgentIds: ['codex'] },
    )

    // Assert
    expect(result).toEqual({ success: true, copied: 1, failures: [] })
  })

  test('keeps an empty folder that another program created while the files were copied', async () => {
    // Arrange
    const sourcePath = join(tempHome, '.agents', 'skills', 'task')
    await mkdir(sourcePath, { recursive: true })
    await writeFile(join(sourcePath, 'SKILL.md'), '# Task\n')
    const agentFolder = join(tempHome, '.codex', 'skills')
    vi.doMock('node:fs/promises', async () => {
      const actual = await vi.importActual<typeof NodeFs>('node:fs/promises')
      return {
        ...actual,
        cp: async (...args: Parameters<typeof actual.cp>): Promise<void> => {
          await actual.cp(...args)
          await actual.mkdir(join(agentFolder, 'task'))
        },
      }
    })
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()

    // Act
    const result = await getRegisteredHandler('skills:copyToAgents')(
      {},
      { skillName: 'task', sourcePath, targetAgentIds: ['codex'] },
    )

    // Assert
    expect(result).toEqual({
      success: false,
      copied: 0,
      failures: [{ agentId: 'codex', error: 'Already exists' }],
    })
    await expect(readdir(agentFolder)).resolves.toEqual(['task'])
    await expect(readdir(join(agentFolder, 'task'))).resolves.toEqual([])
  })

  test('copies a skill whose SKILL.md is a link that names the folder of the skill', async () => {
    // Arrange — it leads back into the skill, also under its place in the agent
    const sourcePath = join(tempHome, '.agents', 'skills', 'task')
    await mkdir(sourcePath, { recursive: true })
    await writeFile(join(sourcePath, 'manifest.md'), '# Task\n')
    await symlink('../task/manifest.md', join(sourcePath, 'SKILL.md'))
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()

    // Act
    const result = await getRegisteredHandler('skills:copyToAgents')(
      {},
      { skillName: 'task', sourcePath, targetAgentIds: ['codex'] },
    )

    // Assert
    expect(result).toEqual({ success: true, copied: 1, failures: [] })
    await expect(
      readFile(join(tempHome, '.codex', 'skills', 'task', 'SKILL.md'), 'utf8'),
    ).resolves.toBe('# Task\n')
  })

  test('refuses a copy whose SKILL.md would be lost, because it is a link to a file beside the skill', async () => {
    // Arrange
    const sourceFolder = join(tempHome, '.agents', 'skills')
    const sourcePath = join(sourceFolder, 'task')
    await mkdir(sourcePath, { recursive: true })
    await mkdir(join(sourceFolder, '.manifests'))
    await writeFile(join(sourceFolder, '.manifests', 'task.md'), '# Task\n')
    await symlink('../.manifests/task.md', join(sourcePath, 'SKILL.md'))
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()

    // Act
    const result = await getRegisteredHandler('skills:copyToAgents')(
      {},
      { skillName: 'task', sourcePath, targetAgentIds: ['codex'] },
    )

    // Assert
    expect(result).toEqual({
      success: false,
      copied: 0,
      failures: [
        {
          agentId: 'codex',
          error: 'SKILL.md is a link that leads nowhere from there',
        },
      ],
    })
    await expect(readdir(join(tempHome, '.codex', 'skills'))).resolves.toEqual(
      [],
    )
  })

  test('refuses a copy whose SKILL.md cannot be read at its new place', async () => {
    // Arrange — beside the copy, the folder that SKILL.md names is a link to itself
    const sourceFolder = join(tempHome, '.agents', 'skills')
    const sourcePath = join(sourceFolder, 'task')
    const agentFolder = join(tempHome, '.codex', 'skills')
    await mkdir(sourcePath, { recursive: true })
    await mkdir(join(sourceFolder, 'manifests'))
    await writeFile(join(sourceFolder, 'manifests', 'task.md'), '# Task\n')
    await symlink('../manifests/task.md', join(sourcePath, 'SKILL.md'))
    await mkdir(agentFolder, { recursive: true })
    await symlink('manifests', join(agentFolder, 'manifests'))
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()

    // Act
    const result = await getRegisteredHandler('skills:copyToAgents')(
      {},
      { skillName: 'task', sourcePath, targetAgentIds: ['codex'] },
    )

    // Assert
    expect(result).toMatchObject({ success: false, copied: 0 })
    await expect(readdir(agentFolder)).resolves.toEqual(['manifests'])
  })

  test('never shows a scan an unfinished copy as a skill', async () => {
    // Arrange — look into the agent's folder at the moment the files are in
    const sourcePath = join(tempHome, '.agents', 'skills', 'task')
    await mkdir(sourcePath, { recursive: true })
    await writeFile(join(sourcePath, 'SKILL.md'), '# Task\n')
    const agentFolder = join(tempHome, '.codex', 'skills')
    let namesWhileCopying: string[] = []
    vi.doMock('node:fs/promises', async () => {
      const actual = await vi.importActual<typeof NodeFs>('node:fs/promises')
      return {
        ...actual,
        cp: async (...args: Parameters<typeof actual.cp>): Promise<void> => {
          await actual.cp(...args)
          namesWhileCopying = await actual.readdir(agentFolder)
        },
      }
    })
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()

    // Act
    await getRegisteredHandler('skills:copyToAgents')(
      {},
      { skillName: 'task', sourcePath, targetAgentIds: ['codex'] },
    )

    // Assert — the scanner leaves out names that start with a dot
    expect(namesWhileCopying).toHaveLength(1)
    expect(namesWhileCopying[0]).toMatch(/^\./)
    await expect(readdir(agentFolder)).resolves.toEqual(['task'])
  })

  test('leaves nothing in the agent when the copy breaks off, so a second try works', async () => {
    // Arrange — one file cannot be read, and the folder is read-only as Protect leaves it
    const sourcePath = join(tempHome, '.agents', 'skills', 'task')
    const secret = join(sourcePath, 'docs', 'secret.md')
    await mkdir(join(sourcePath, 'docs'), { recursive: true })
    await writeFile(join(sourcePath, 'SKILL.md'), '# Task\n')
    await writeFile(secret, 'secret')
    await chmod(secret, 0o000)
    await chmod(join(sourcePath, 'docs'), 0o555)
    await chmod(sourcePath, 0o555)
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const copyToAgents = getRegisteredHandler('skills:copyToAgents')
    const options = { skillName: 'task', sourcePath, targetAgentIds: ['codex'] }

    // Act
    const broken = await copyToAgents({}, options)

    // Assert
    expect(broken).toMatchObject({ success: false, copied: 0 })
    await expect(readdir(join(tempHome, '.codex', 'skills'))).resolves.toEqual(
      [],
    )

    // Act
    await chmod(secret, 0o644)
    const second = await copyToAgents({}, options)

    // Assert
    expect(second).toEqual({ success: true, copied: 1, failures: [] })
    await expect(
      readFile(
        join(tempHome, '.codex', 'skills', 'task', 'docs', 'secret.md'),
        'utf8',
      ),
    ).resolves.toBe('secret')
    await chmod(sourcePath, 0o755)
    await chmod(join(sourcePath, 'docs'), 0o755)
  })

  test('reports destination inspection errors without copying to that agent', async () => {
    // Arrange
    const skillName = 'task'
    const sourcePath = join(tempHome, '.agents', 'skills', skillName)
    const blockedDestPath = join(tempHome, '.cursor', 'skills', skillName)
    await mkdir(sourcePath, { recursive: true })
    await writeFile(join(sourcePath, 'SKILL.md'), '# Task\n')
    vi.doMock('node:fs/promises', async () => {
      const actual = await vi.importActual<typeof NodeFs>('node:fs/promises')
      return {
        ...actual,
        lstat: async (path: string) => {
          if (path === blockedDestPath) {
            throw Object.assign(new Error('permission denied'), {
              code: 'EACCES',
            })
          }
          return actual.lstat(path)
        },
      }
    })
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    const copyToAgentsHandler = getRegisteredHandler('skills:copyToAgents')

    // Act
    const result = (await copyToAgentsHandler(
      {},
      {
        skillName,
        sourcePath,
        targetAgentIds: ['cursor'],
      },
    )) as {
      success: boolean
      copied: number
      failures: unknown[]
    }

    // Assert
    expect(result).toEqual({
      success: false,
      copied: 0,
      failures: [{ agentId: 'cursor', error: 'permission denied' }],
    })
    await expect(lstat(blockedDestPath)).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })
})
