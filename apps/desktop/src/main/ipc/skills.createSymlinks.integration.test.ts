import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'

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
 * const handler = getRegisteredHandler('skills:createSymlinks')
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

/**
 * Put a skill on the disk.
 * @example await makeSkillFolder('/tmp/home/.agents/skills/task')
 */
async function makeSkillFolder(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'SKILL.md'), 'name: task\n')
}

describe('skills:createSymlinks handler', () => {
  let tempHome = ''

  beforeEach(async () => {
    vi.resetModules()
    handleMock.mockReset()
    tempHome = await mkdtemp(join(tmpdir(), 'skills-desktop-symlink-'))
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

  /**
   * Call the handler as the window does.
   * @example await createSymlinks({ skillName: 'task', skillPath, agentIds: ['codex'] })
   */
  async function createSymlinks(options: {
    skillName: string
    skillPath: string
    agentIds: string[]
  }): Promise<unknown> {
    const { registerSkillsHandlers } = await import('./skills')
    registerSkillsHandlers()
    return getRegisteredHandler('skills:createSymlinks')({}, options)
  }

  test('links an agent to the skill folder it was asked for', async () => {
    // Arrange
    const folder = join(tempHome, '.agents', 'skills', 'task')
    await makeSkillFolder(folder)

    // Act
    const result = await createSymlinks({
      skillName: 'task',
      skillPath: folder,
      agentIds: ['codex'],
    })

    // Assert
    expect(result).toEqual({ success: true, created: 1, failures: [] })
    await expect(
      readlink(join(tempHome, '.codex', 'skills', 'task')),
    ).resolves.toBe(folder)
  })

  test('repeats the link of an agent, also when it leaves the skills folders', async () => {
    // Arrange
    const folder = join(tempHome, 'dev', 'task')
    const agentLink = join(tempHome, '.cursor', 'skills', 'task')
    await makeSkillFolder(folder)
    await mkdir(join(tempHome, '.cursor', 'skills'), { recursive: true })
    await symlink(folder, agentLink)

    // Act
    const result = await createSymlinks({
      skillName: 'task',
      skillPath: agentLink,
      agentIds: ['codex'],
    })

    // Assert — the new link must not hang on the link of the other agent
    expect(result).toEqual({ success: true, created: 1, failures: [] })
    await expect(
      readlink(join(tempHome, '.codex', 'skills', 'task')),
    ).resolves.toBe(folder)
  })

  test('links to the folder itself when the link of the agent goes through the link of another one', async () => {
    // Arrange — Cursor -> Claude Code -> the folder
    const folder = join(tempHome, 'dev', 'task')
    const claudeLink = join(tempHome, '.claude', 'skills', 'task')
    const cursorLink = join(tempHome, '.cursor', 'skills', 'task')
    await makeSkillFolder(folder)
    await mkdir(join(tempHome, '.claude', 'skills'), { recursive: true })
    await mkdir(join(tempHome, '.cursor', 'skills'), { recursive: true })
    await symlink(folder, claudeLink)
    await symlink(claudeLink, cursorLink)

    // Act
    const result = await createSymlinks({
      skillName: 'task',
      skillPath: cursorLink,
      agentIds: ['codex'],
    })

    // Assert — Unlink in Claude Code must not break Codex
    expect(result).toEqual({ success: true, created: 1, failures: [] })
    await rm(claudeLink)
    await expect(
      readFile(join(tempHome, '.codex', 'skills', 'task', 'SKILL.md'), 'utf8'),
    ).resolves.toBe('name: task\n')
  })

  test('sees the link of another agent also by its real path, when .config is a link', async () => {
    // Arrange — Cursor -> the real place of the Devin link -> the folder
    const folder = join(tempHome, 'dev', 'task')
    const realDevinSkills = join(
      tempHome,
      'dotfiles',
      '.config',
      'devin',
      'skills',
    )
    const cursorLink = join(tempHome, '.cursor', 'skills', 'task')
    await makeSkillFolder(folder)
    await mkdir(realDevinSkills, { recursive: true })
    await mkdir(join(tempHome, '.cursor', 'skills'), { recursive: true })
    await symlink(
      join(tempHome, 'dotfiles', '.config'),
      join(tempHome, '.config'),
    )
    await symlink(folder, join(realDevinSkills, 'task'))
    await symlink(join(realDevinSkills, 'task'), cursorLink)

    // Act
    const result = await createSymlinks({
      skillName: 'task',
      skillPath: cursorLink,
      agentIds: ['codex'],
    })

    // Assert
    expect(result).toEqual({ success: true, created: 1, failures: [] })
    await expect(
      readlink(join(tempHome, '.codex', 'skills', 'task')),
    ).resolves.toBe(folder)
  })

  test('gives up on links that lead to each other', async () => {
    // Arrange
    const claudeLink = join(tempHome, '.claude', 'skills', 'task')
    const cursorLink = join(tempHome, '.cursor', 'skills', 'task')
    await mkdir(join(tempHome, '.claude', 'skills'), { recursive: true })
    await mkdir(join(tempHome, '.cursor', 'skills'), { recursive: true })
    await symlink(cursorLink, claudeLink)
    await symlink(claudeLink, cursorLink)

    // Act
    const result = await createSymlinks({
      skillName: 'task',
      skillPath: cursorLink,
      agentIds: ['codex'],
    })

    // Assert
    expect(result).toEqual({
      success: false,
      created: 0,
      failures: [{ agentId: 'codex', error: 'Skill folder not found' }],
    })
  })

  test('repeats a relative Devin link below a linked .config with its real target', async () => {
    // Arrange
    const folder = join(tempHome, '.agents', 'skills', 'task')
    const physicalConfig = join(tempHome, 'dotfiles', '.config')
    const physicalSkills = join(physicalConfig, 'devin', 'skills')
    await makeSkillFolder(folder)
    await mkdir(physicalSkills, { recursive: true })
    await symlink(physicalConfig, join(tempHome, '.config'))
    const agentLink = join(tempHome, '.config', 'devin', 'skills', 'task')
    await symlink(relative(physicalSkills, folder), agentLink)

    // Act
    const result = await createSymlinks({
      skillName: 'task',
      skillPath: agentLink,
      agentIds: ['cursor'],
    })

    // Assert
    expect(result).toEqual({ success: true, created: 1, failures: [] })
    await expect(
      readlink(join(tempHome, '.cursor', 'skills', 'task')),
    ).resolves.toBe(await realpath(folder))
  })

  test('refuses a folder outside the skills folders that no agent links to', async () => {
    // Arrange
    const folder = join(tempHome, '.ssh')
    await mkdir(folder, { recursive: true })

    // Act + Assert
    await expect(
      createSymlinks({
        skillName: 'task',
        skillPath: folder,
        agentIds: ['codex'],
      }),
    ).rejects.toThrow('Path traversal attempt detected')
    await expect(
      lstat(join(tempHome, '.codex', 'skills', 'task')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('refuses a link that lies deeper than the skills of an agent', async () => {
    // Arrange — a link a skill brought along is not a skill the user linked
    const skill = join(tempHome, '.cursor', 'skills', 'task')
    await mkdir(skill, { recursive: true })
    await mkdir(join(tempHome, '.ssh'))
    await symlink(join(tempHome, '.ssh'), join(skill, 'keys'))

    // Act + Assert
    await expect(
      createSymlinks({
        skillName: 'keys',
        skillPath: join(skill, 'keys'),
        agentIds: ['codex'],
      }),
    ).rejects.toThrow('Path traversal attempt detected')
  })

  test('leaves no broken link when the skill folder is gone', async () => {
    // Act
    const result = await createSymlinks({
      skillName: 'task',
      skillPath: join(tempHome, '.agents', 'skills', 'task'),
      agentIds: ['codex', 'cursor'],
    })

    // Assert
    expect(result).toEqual({
      success: false,
      created: 0,
      failures: [
        { agentId: 'codex', error: 'Skill folder not found' },
        { agentId: 'cursor', error: 'Skill folder not found' },
      ],
    })
    await expect(
      lstat(join(tempHome, '.codex', 'skills', 'task')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('names a working link in the place as the reason, as it does for a folder', async () => {
    // Arrange
    const folder = join(tempHome, '.agents', 'skills', 'task')
    const taken = join(tempHome, '.codex', 'skills', 'task')
    await makeSkillFolder(folder)
    await mkdir(join(tempHome, '.codex', 'skills'), { recursive: true })
    await symlink(folder, taken)

    // Act
    const result = await createSymlinks({
      skillName: 'task',
      skillPath: folder,
      agentIds: ['codex'],
    })

    // Assert
    expect(result).toEqual({
      success: false,
      created: 0,
      failures: [{ agentId: 'codex', error: 'Already exists' }],
    })
  })

  test('gives the link the name of the folder, where the scan looks for it, and not the title', async () => {
    // Arrange
    const folder = join(tempHome, '.agents', 'skills', 'theme-gen')
    await makeSkillFolder(folder)

    // Act
    const result = await createSymlinks({
      skillName: 'theme-generator',
      skillPath: folder,
      agentIds: ['codex'],
    })

    // Assert
    expect(result).toEqual({ success: true, created: 1, failures: [] })
    await expect(readdir(join(tempHome, '.codex', 'skills'))).resolves.toEqual([
      'theme-gen',
    ])
  })

  test('does not repeat a link that leads to something else than a skill', async () => {
    // Arrange — the name is a skill elsewhere, but this agent links a plain file
    const notes = join(tempHome, 'notes.txt')
    const agentLink = join(tempHome, '.cursor', 'skills', 'task')
    await writeFile(notes, 'private')
    await mkdir(join(tempHome, '.cursor', 'skills'), { recursive: true })
    await symlink(notes, agentLink)

    // Act
    const result = await createSymlinks({
      skillName: 'task',
      skillPath: agentLink,
      agentIds: ['codex'],
    })

    // Assert
    expect(result).toEqual({
      success: false,
      created: 0,
      failures: [{ agentId: 'codex', error: 'Skill folder not found' }],
    })
    await expect(
      lstat(join(tempHome, '.codex', 'skills', 'task')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('creates no broken link when the skill goes away while the request waits for its turn', async () => {
    // Arrange — a delete holds the queue
    const folder = join(tempHome, '.agents', 'skills', 'task')
    await makeSkillFolder(folder)
    const { runLockWrite } = await import('@/main/services/skillLockService')
    const runningDelete = runLockWrite(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
      await rm(folder, { recursive: true })
    })

    // Act
    const result = createSymlinks({
      skillName: 'task',
      skillPath: folder,
      agentIds: ['codex'],
    })
    await runningDelete

    // Assert
    await expect(result).resolves.toEqual({
      success: false,
      created: 0,
      failures: [{ agentId: 'codex', error: 'Skill folder not found' }],
    })
    await expect(
      lstat(join(tempHome, '.codex', 'skills', 'task')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('keeps what an agent already has and links the others', async () => {
    // Arrange
    const folder = join(tempHome, '.agents', 'skills', 'task')
    const taken = join(tempHome, '.codex', 'skills', 'task')
    await makeSkillFolder(folder)
    await mkdir(taken, { recursive: true })
    await writeFile(join(taken, 'notes.txt'), 'mine')

    // Act
    const result = await createSymlinks({
      skillName: 'task',
      skillPath: folder,
      agentIds: ['codex', 'cursor'],
    })

    // Assert
    expect(result).toEqual({
      success: false,
      created: 1,
      failures: [{ agentId: 'codex', error: 'Already exists' }],
    })
    expect((await lstat(taken)).isDirectory()).toBe(true)
    await expect(
      readlink(join(tempHome, '.cursor', 'skills', 'task')),
    ).resolves.toBe(folder)
  })
})
