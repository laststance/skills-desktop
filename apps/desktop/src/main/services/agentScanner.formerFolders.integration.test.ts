import { mkdtempSync } from 'node:fs'
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest'

// Stamped at module load: `main/constants` reads homedir() while importing.
const tempHome = mkdtempSync(join(tmpdir(), 'agent-former-folders-'))

vi.mock('electron', () => ({ shell: { trashItem: vi.fn() } }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: () => tempHome }
})

// `main/constants` imports from the bare `'os'` specifier, so both need mocking.
vi.mock('os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('os')
  return { ...actual, homedir: () => tempHome }
})

const scannerModule = import('./agentScanner')

beforeEach(async () => {
  await rm(join(tempHome, '.gemini'), { recursive: true, force: true })
  await rm(join(tempHome, '.kilocode'), { recursive: true, force: true })
  await rm(join(tempHome, '.agents'), { recursive: true, force: true })
})

afterAll(async () => {
  await rm(tempHome, { recursive: true, force: true })
})

describe('older agent folders', () => {
  test('reports how many skills are left in the folder Antigravity used before', async () => {
    // Arrange — one real skill, one working link, and three entries that no
    // agent can load as a skill.
    const { scanAgents } = await scannerModule
    const olderFolder = join(tempHome, '.gemini', 'antigravity', 'skills')
    await mkdir(join(olderFolder, 'own-skill'), { recursive: true })
    await writeFile(join(olderFolder, 'own-skill', 'SKILL.md'), '# Own\n')
    await symlink(
      join(olderFolder, 'own-skill'),
      join(olderFolder, 'linked-skill'),
    )
    await mkdir(join(olderFolder, 'not-a-skill'))
    await writeFile(join(olderFolder, 'notes.md'), 'notes\n')
    await symlink(join(tempHome, 'gone'), join(olderFolder, 'broken-link'))

    // Act
    const agents = await scanAgents()

    // Assert
    expect(
      agents.find((agent) => agent.id === 'antigravity')?.formerFolders,
    ).toEqual([{ path: olderFolder, skillCount: 2 }])
  })

  test('reports nothing for a missing older folder or one without skills', async () => {
    // Arrange
    const { scanAgents } = await scannerModule
    await mkdir(join(tempHome, '.kilocode', 'skills'), { recursive: true })

    // Act
    const agents = await scanAgents()

    // Assert
    expect(agents.filter((agent) => agent.formerFolders)).toEqual([])
  })

  test.each([
    ['the current folder', ['.gemini', 'config', 'skills']],
    ['the shared source', ['.agents', 'skills']],
  ])(
    'reports nothing when the older folder is only a link to %s',
    async (_target, segments) => {
      // Arrange
      const { scanAgents } = await scannerModule
      const linkedFolder = join(tempHome, ...segments)
      await mkdir(join(linkedFolder, 'own-skill'), { recursive: true })
      await writeFile(join(linkedFolder, 'own-skill', 'SKILL.md'), '# Own\n')
      await mkdir(join(tempHome, '.gemini', 'antigravity'), { recursive: true })
      await symlink(
        linkedFolder,
        join(tempHome, '.gemini', 'antigravity', 'skills'),
      )

      // Act
      const agents = await scanAgents()

      // Assert
      expect(
        agents.find((agent) => agent.id === 'antigravity')?.formerFolders,
      ).toBeUndefined()
    },
  )

  test('counts skills in the folder Antigravity CLI reads first as its own', async () => {
    // Arrange
    const { scanAgents } = await scannerModule
    const ownSkill = join(
      tempHome,
      '.gemini',
      'antigravity-cli',
      'skills',
      'own-skill',
    )
    await mkdir(ownSkill, { recursive: true })
    await writeFile(join(ownSkill, 'SKILL.md'), '# Own\n')

    // Act
    const agents = await scanAgents()

    // Assert
    const antigravityCli = agents.find(
      (agent) => agent.id === 'antigravity-cli',
    )
    expect(antigravityCli?.exists).toBe(true)
    expect(antigravityCli?.localSkillCount).toBe(1)
  })
})
