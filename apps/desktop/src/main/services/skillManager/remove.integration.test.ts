import { mkdtempSync, realpathSync } from 'node:fs'
import type { PathLike } from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'

import { toSkillName } from '@/shared/types'

import { writeInstalledSkill } from './installedSkillFixture'
import type { SkillLockFile } from './lockFile'

/**
 * Real-filesystem tests for skill removal: the shared folder, the agent links,
 * and the lock JSON that `npx skills` must keep understanding. Each test writes
 * its installed skills to disk first, because the app cannot install any.
 *
 * Besides `homedir`, the only seam is a one-time callback before a link is
 * renamed aside: no healthy filesystem swaps an entry at that exact point.
 */

// Stamped synchronously at module load: `main/constants` computes SOURCE_DIR
// from homedir() at import time, so the mock has to exist before that import.
const sharedHome = realpathSync(
  mkdtempSync(join(tmpdir(), 'skill-manager-remove-it-')),
)
const sourceDir = join(sharedHome, '.agents', 'skills')
const claudeSkillsDir = join(sharedHome, '.claude', 'skills')
const lockPath = join(sharedHome, '.agents', '.skill-lock.json')

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: () => sharedHome }
})

// `main/constants` imports from the bare `'os'` specifier — both need mocking.
vi.mock('os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('os')
  return { ...actual, homedir: () => sharedHome }
})

const fsControl = vi.hoisted(() => ({
  /** Run once right before the next reviewed link is renamed aside. */
  beforeLinkCleanupOnce: null as null | (() => Promise<void>),
}))

vi.mock('node:fs/promises', async () => {
  const actual =
    await vi.importActual<typeof NodeFsPromises>('node:fs/promises')
  return {
    ...actual,
    rename: async (oldPath: PathLike, newPath: PathLike): Promise<void> => {
      if (String(newPath).includes('.cleanup-')) {
        const callback = fsControl.beforeLinkCleanupOnce
        fsControl.beforeLinkCleanupOnce = null
        await callback?.()
      }
      return actual.rename(oldPath, newPath)
    },
  }
})

const managerModule = import('./index')

beforeEach(async () => {
  await rm(join(sharedHome, '.agents'), { recursive: true, force: true })
  await rm(join(sharedHome, '.claude'), { recursive: true, force: true })
  await rm(join(sharedHome, '.cursor'), { recursive: true, force: true })
  await rm(join(sharedHome, '.gemini'), { recursive: true, force: true })
  await rm(join(sharedHome, 'local-source'), { recursive: true, force: true })
  await mkdir(sourceDir, { recursive: true })
  delete process.env.XDG_STATE_HOME
  // `.claude` resolution honors CLAUDE_CONFIG_DIR; pin it inside the sandbox
  // so a developer machine's own setting can never leak into the assertions.
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(sharedHome, '.claude'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  fsControl.beforeLinkCleanupOnce = null
})

afterAll(async () => {
  await rm(sharedHome, { recursive: true, force: true })
})

/** Read and parse the global lock straight off disk. */
async function readLock(): Promise<SkillLockFile> {
  return JSON.parse(await readFile(lockPath, 'utf-8'))
}

describe('remove', () => {
  test('removes the canonical copy, the agent symlinks, and the lock entry', async () => {
    // Arrange
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, {
      name: 'alpha-skill',
      agentSkillsDirs: ['.claude/skills'],
    })

    // Act
    const outcome = await skillManager.remove([toSkillName('alpha-skill')])

    // Assert
    expect(outcome.success).toBe(true)
    await expect(stat(join(sourceDir, 'alpha-skill'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await expect(
      lstat(join(claudeSkillsDir, 'alpha-skill')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
    const lock = await readLock()
    expect(lock.skills['alpha-skill']).toBeUndefined()
  })

  test('resolves a raw lock key that differs from its sanitized directory name', async () => {
    // Arrange — 'Beta Skill' keys the lock while 'beta-skill' names the dir.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, {
      name: 'Beta Skill',
      folder: 'beta-skill',
      agentSkillsDirs: ['.claude/skills'],
    })

    // Act — the prune flow hands raw lock keys; resolution must not require
    // the caller to know the sanitized form.
    const outcome = await skillManager.remove([toSkillName('Beta Skill')])

    // Assert
    expect(outcome.success).toBe(true)
    await expect(stat(join(sourceDir, 'beta-skill'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    const lock = await readLock()
    expect(lock.skills['Beta Skill']).toBeUndefined()
  })

  test('reports a skill that another program recorded again during its removal', async () => {
    // Arrange — `npx skills` saves a new record while the app clears the links
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, {
      name: 'beta',
      agentSkillsDirs: ['.cursor/skills'],
    })
    fsControl.beforeLinkCleanupOnce = async (): Promise<void> => {
      const lock = await readLock()
      lock.skills.beta.source = 'other/repository'
      await writeFile(lockPath, JSON.stringify(lock, null, 2), 'utf-8')
    }

    // Act
    const outcome = await skillManager.remove([toSkillName('beta')])

    // Assert
    expect(outcome).toEqual({
      success: false,
      results: [
        {
          name: 'beta',
          success: false,
          error: 'another program recorded beta again during the removal',
          userMessage:
            '"beta" could not be removed: another program recorded beta again during the removal',
        },
      ],
    })
    expect((await readLock()).skills.beta.source).toBe('other/repository')
  })

  test('preserves the canonical tree a sibling row still claims when removal collides', async () => {
    // Arrange — 'Foo Bar' and 'foo-bar' sanitize onto one canonical directory:
    // removing either row must not strand the sibling's record and tree.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, {
      name: 'Foo Bar',
      folder: 'foo-bar',
      agentSkillsDirs: ['.claude/skills'],
    })
    await writeInstalledSkill(sharedHome, {
      name: 'foo-bar',
      source: 'external/repo',
    })

    // Act
    const outcome = await skillManager.remove([toSkillName('Foo Bar')])

    // Assert — the row goes but the shared canonical tree and sibling survive.
    expect(outcome.success).toBe(true)
    const after = await readLock()
    expect(Object.keys(after.skills)).toEqual(['foo-bar'])
    await stat(join(sourceDir, 'foo-bar', 'SKILL.md'))
    await lstat(join(claudeSkillsDir, 'foo-bar'))
  })

  test('removes the shared canonical tree once the final colliding owner is removed', async () => {
    // Arrange — same sanitization collision as the sibling-preservation test,
    // but the batch removes BOTH rows: once the last owner is gone, nothing may
    // keep the shared tree or the agent slots alive.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, {
      name: 'Foo Bar',
      folder: 'foo-bar',
      agentSkillsDirs: ['.claude/skills'],
    })
    await writeInstalledSkill(sharedHome, {
      name: 'foo-bar',
      source: 'external/repo',
    })

    // Act
    const outcome = await skillManager.remove([
      toSkillName('Foo Bar'),
      toSkillName('foo-bar'),
    ])

    // Assert — both rows, the shared canonical tree, and the agent slot all go.
    expect(outcome.success).toBe(true)
    const after = await readLock()
    expect(Object.keys(after.skills)).toEqual([])
    await expect(stat(join(sourceDir, 'foo-bar'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await expect(lstat(join(claudeSkillsDir, 'foo-bar'))).rejects.toMatchObject(
      { code: 'ENOENT' },
    )
  })

  test('removes real copies in agent directories, not just symlinks', async () => {
    // Arrange — older installs fell back to a copy when a symlink failed.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, { name: 'alpha-skill' })
    const agentPath = join(claudeSkillsDir, 'alpha-skill')
    await mkdir(agentPath, { recursive: true })
    await writeFile(join(agentPath, 'COPIED.md'), 'copied\n', 'utf-8')

    // Act
    const outcome = await skillManager.remove([toSkillName('alpha-skill')])

    // Assert — matches the CLI: whatever occupies the agent slot is deleted.
    // (Unattended callers guard real directories upstream; remove itself is faithful.)
    expect(outcome.success).toBe(true)
    await expect(lstat(agentPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('removes the Antigravity link from ~/.gemini/config/skills', async () => {
    // Arrange — v0.37.0 and the skills CLI link Antigravity in this folder. A
    // link left here would point at a folder that no longer exists.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, {
      name: 'alpha-skill',
      agentSkillsDirs: ['.gemini/config/skills'],
    })

    // Act
    const outcome = await skillManager.remove([toSkillName('alpha-skill')])

    // Assert
    expect(outcome.success).toBe(true)
    expect(
      await readdir(join(sharedHome, '.gemini', 'config', 'skills')),
    ).toEqual([])
  })

  test('removes links an older install left in folders installs no longer use', async () => {
    // Arrange — Cursor reads the shared source now, and Antigravity moved to
    // another folder, but links from older installs are still in both.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, { name: 'alpha-skill' })
    const cursorSkills = join(sharedHome, '.cursor', 'skills')
    const oldAntigravitySkills = join(
      sharedHome,
      '.gemini',
      'antigravity',
      'skills',
    )
    await mkdir(cursorSkills, { recursive: true })
    await mkdir(oldAntigravitySkills, { recursive: true })
    await symlink(
      join('..', '..', '.agents', 'skills', 'alpha-skill'),
      join(cursorSkills, 'alpha-skill'),
    )
    await symlink(
      join(sourceDir, 'alpha-skill'),
      join(oldAntigravitySkills, 'alpha-skill'),
    )

    // Act
    const outcome = await skillManager.remove([toSkillName('alpha-skill')])

    // Assert
    expect(outcome.success).toBe(true)
    expect(await readdir(cursorSkills)).toEqual([])
    expect(await readdir(oldAntigravitySkills)).toEqual([])
  })

  test('removes a leftover link even when the skill folder is already gone', async () => {
    // Arrange — pruning a stale lock entry starts from exactly this state.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, { name: 'alpha-skill' })
    const leftoverLink = join(sharedHome, '.cursor', 'skills', 'alpha-skill')
    await mkdir(join(sharedHome, '.cursor', 'skills'), { recursive: true })
    await symlink(
      join('..', '..', '.agents', 'skills', 'alpha-skill'),
      leftoverLink,
    )
    await rm(join(sourceDir, 'alpha-skill'), { recursive: true })

    // Act
    const outcome = await skillManager.remove([toSkillName('alpha-skill')])

    // Assert
    expect(outcome.success).toBe(true)
    await expect(lstat(leftoverLink)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('keeps real folders and links to other places in folders installs no longer use', async () => {
    // Arrange — neither entry is a link to the removed skill, so both belong to
    // the user.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, { name: 'alpha-skill' })
    const cursorCopy = join(sharedHome, '.cursor', 'skills', 'alpha-skill')
    await mkdir(cursorCopy, { recursive: true })
    await writeFile(join(cursorCopy, 'SKILL.md'), 'my copy\n', 'utf-8')
    const ownProject = join(sharedHome, 'local-source', 'alpha-skill')
    await mkdir(ownProject, { recursive: true })
    const geminiLink = join(sharedHome, '.gemini', 'skills', 'alpha-skill')
    await mkdir(join(sharedHome, '.gemini', 'skills'), { recursive: true })
    await symlink(ownProject, geminiLink)

    // Act
    const outcome = await skillManager.remove([toSkillName('alpha-skill')])

    // Assert
    expect(outcome.success).toBe(true)
    expect(await readFile(join(cursorCopy, 'SKILL.md'), 'utf-8')).toBe(
      'my copy\n',
    )
    expect(await readlink(geminiLink)).toBe(ownProject)
  })

  test('keeps a link into a folder that is gone, such as an unmounted drive', async () => {
    // Arrange — same skill name, but the link never named the shared folder.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, { name: 'alpha-skill' })
    const driveSkill = join(sharedHome, 'unmounted-drive', 'alpha-skill')
    const cursorLink = join(sharedHome, '.cursor', 'skills', 'alpha-skill')
    await mkdir(join(sharedHome, '.cursor', 'skills'), { recursive: true })
    await symlink(driveSkill, cursorLink)

    // Act
    const outcome = await skillManager.remove([toSkillName('alpha-skill')])

    // Assert
    expect(outcome.success).toBe(true)
    expect(await readlink(cursorLink)).toBe(driveSkill)
  })

  test('still removes the skill when a folder installs no longer use cannot be opened', async () => {
    // Arrange — without permission to open the folder, its link cannot be read.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, { name: 'alpha-skill' })
    const cursorSkills = join(sharedHome, '.cursor', 'skills')
    await mkdir(cursorSkills, { recursive: true })
    await symlink(
      join(sourceDir, 'alpha-skill'),
      join(cursorSkills, 'alpha-skill'),
    )
    await chmod(cursorSkills, 0o000)

    try {
      // Act
      const outcome = await skillManager.remove([toSkillName('alpha-skill')])

      // Assert
      expect(outcome).toEqual({
        success: true,
        results: [{ name: 'alpha-skill', success: true }],
      })
      await expect(stat(join(sourceDir, 'alpha-skill'))).rejects.toMatchObject({
        code: 'ENOENT',
      })
      expect((await readLock()).skills['alpha-skill']).toBeUndefined()
    } finally {
      await chmod(cursorSkills, 0o755)
    }
  })

  test('keeps a link whose text passes through another link to a different folder', async () => {
    // Arrange — read as plain text, `<shared>/jump/../alpha-skill` looks like
    // the removed skill. On disk, `jump` leads into the user's project, so the
    // link opens the project's own alpha-skill.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, { name: 'alpha-skill' })
    const project = join(sharedHome, 'local-source')
    await mkdir(join(project, 'sub'), { recursive: true })
    await mkdir(join(project, 'alpha-skill'), { recursive: true })
    await symlink(join(project, 'sub'), join(sourceDir, 'jump'))
    const cursorLink = join(sharedHome, '.cursor', 'skills', 'alpha-skill')
    await mkdir(join(sharedHome, '.cursor', 'skills'), { recursive: true })
    await symlink(`${sourceDir}/jump/../alpha-skill`, cursorLink)

    // Act
    const outcome = await skillManager.remove([toSkillName('alpha-skill')])

    // Assert
    expect(outcome.success).toBe(true)
    // `.native` asks the OS; the plain version folds `jump/..` as text.
    expect(realpathSync.native(cursorLink)).toBe(join(project, 'alpha-skill'))
  })

  test('keeps a link that reaches the same files without going through the removed skill', async () => {
    // Arrange — the shared entry is itself a link to the user's project, and
    // Cursor links to that project directly. Removing the shared entry leaves
    // the Cursor link working, so it must stay.
    const { skillManager } = await managerModule
    const ownProject = join(sharedHome, 'local-source', 'linked-skill')
    await mkdir(ownProject, { recursive: true })
    await symlink(ownProject, join(sourceDir, 'linked-skill'))
    await writeFile(
      lockPath,
      JSON.stringify({
        version: 3,
        skills: {
          'linked-skill': { source: 'acme/skills', sourceType: 'github' },
        },
      }),
      'utf-8',
    )
    const cursorLink = join(sharedHome, '.cursor', 'skills', 'linked-skill')
    await mkdir(join(sharedHome, '.cursor', 'skills'), { recursive: true })
    await symlink(ownProject, cursorLink)

    // Act
    const outcome = await skillManager.remove([toSkillName('linked-skill')])

    // Assert
    expect(outcome.success).toBe(true)
    expect((await stat(cursorLink)).isDirectory()).toBe(true)
  })

  test('puts a file back when it took the place of the reviewed link', async () => {
    // Arrange — Cursor's old link becomes a file of the user's right before
    // removal renames it.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, {
      name: 'swapped-removal',
      agentSkillsDirs: ['.cursor/skills'],
    })
    const slot = join(sharedHome, '.cursor', 'skills', 'swapped-removal')
    fsControl.beforeLinkCleanupOnce = async (): Promise<void> => {
      await rm(slot)
      await writeFile(slot, 'my own file\n')
    }

    // Act
    const outcome = await skillManager.remove([toSkillName('swapped-removal')])

    // Assert — the skill is gone and the user's file is where they put it.
    expect(outcome).toEqual({
      success: true,
      results: [{ name: 'swapped-removal', success: true }],
    })
    expect(await readdir(join(sharedHome, '.cursor', 'skills'))).toEqual([
      'swapped-removal',
    ])
    expect(await readFile(slot, 'utf-8')).toBe('my own file\n')
    expect(await readdir(sourceDir)).toEqual([])
  })

  test('stops and names the place when a swapped-in file cannot be moved back', async () => {
    // Arrange — Cursor's old link becomes an unreadable file of the user's
    // right before removal renames it, so it cannot be copied back.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, {
      name: 'unreadable-removal',
      agentSkillsDirs: ['.cursor/skills'],
    })
    const cursorSkillsDir = join(sharedHome, '.cursor', 'skills')
    const slot = join(cursorSkillsDir, 'unreadable-removal')
    fsControl.beforeLinkCleanupOnce = async (): Promise<void> => {
      await rm(slot)
      await writeFile(slot, 'my own file\n', { mode: 0o000 })
    }

    // Act
    const outcome = await skillManager.remove([
      toSkillName('unreadable-removal'),
    ])

    // Assert — the message leads to the file, and the skill is still installed.
    const [keptName] = await readdir(cursorSkillsDir)
    expect(keptName).toMatch(/^\.cleanup-/)
    expect(outcome.success).toBe(false)
    expect(outcome.results[0].userMessage).toBe(
      `"unreadable-removal" could not be removed: ${slot} could not be moved back. It is kept at ${join(cursorSkillsDir, keptName)}.`,
    )
    expect(
      (await readdir(join(sourceDir, 'unreadable-removal'))).sort(),
    ).toEqual(['SKILL.md', 'scripts'])
    const lock = await readLock()
    expect(lock.skills['unreadable-removal']).toBeDefined()
  })

  test('reports an unknown name as a per-item failure', async () => {
    // Arrange
    const { skillManager } = await managerModule

    // Act
    const outcome = await skillManager.remove([toSkillName('never-installed')])

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.results).toEqual([
      {
        name: 'never-installed',
        success: false,
        error: 'No matching skill found for: never-installed',
        userMessage: '"never-installed" is not installed.',
      },
    ])
  })
})

describe('remove edge paths', () => {
  test('removes a lock-only skill even when the canonical root is missing entirely', async () => {
    // Arrange — a lock record survives, but the whole skills root is gone.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, { name: 'ghost-skill' })
    await rm(sourceDir, { recursive: true, force: true })

    // Act
    const outcome = await skillManager.remove([toSkillName('ghost-skill')])

    // Assert — resolution falls back to lock keys alone and still succeeds.
    expect(outcome).toEqual({
      success: true,
      results: [{ name: 'ghost-skill', success: true }],
    })
    const lock = await readLock()
    expect(lock.skills['ghost-skill']).toBeUndefined()
  })

  test('still removes the skill when one agent directory refuses cleanup', async () => {
    // Arrange — the agent directory is read-only, so unlinking the agent
    // symlink fails with EACCES while the rest proceeds.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, {
      name: 'alpha-skill',
      agentSkillsDirs: ['.claude/skills'],
    })
    await chmod(claudeSkillsDir, 0o555)

    try {
      // Act
      const outcome = await skillManager.remove([toSkillName('alpha-skill')])

      // Assert — the CLI semantics: a stubborn agent warns but never fails
      // the removal; canonical copy and lock entry are gone.
      expect(outcome).toEqual({
        success: true,
        results: [{ name: 'alpha-skill', success: true }],
      })
      expect(
        await stat(join(sourceDir, 'alpha-skill')).catch(() => null),
      ).toBeNull()
      const lock = await readLock()
      expect(lock.skills['alpha-skill']).toBeUndefined()
    } finally {
      await chmod(claudeSkillsDir, 0o755)
    }
  })

  test('reports a per-item failure when the canonical directory cannot be removed', async () => {
    // Arrange — the skills root turns read-only, so deleting the canonical
    // copy inside it fails even though resolution and agent cleanup worked.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, { name: 'alpha-skill' })
    await chmod(sourceDir, 0o555)

    try {
      // Act
      const outcome = await skillManager.remove([toSkillName('alpha-skill')])

      // Assert
      expect(outcome.success).toBe(false)
      expect(outcome.results[0].success).toBe(false)
      expect(outcome.results[0].userMessage).toContain(
        '"alpha-skill" could not be removed:',
      )
      // The canonical copy survived the failed removal.
      expect((await stat(join(sourceDir, 'alpha-skill'))).isDirectory()).toBe(
        true,
      )
    } finally {
      await chmod(sourceDir, 0o755)
    }
  })
})

describe('the skill lock during removal', () => {
  test('preserves unknown lock fields the CLI or a newer tool wrote', async () => {
    // Arrange — the lock carries prompt-dismissal state, agent memory, and an
    // entry with a field this build does not know.
    const { skillManager } = await managerModule
    await writeFile(
      lockPath,
      JSON.stringify({
        version: 3,
        skills: {
          'other-skill': {
            source: 'acme/other',
            sourceType: 'github',
            futureField: { nested: true },
          },
        },
        dismissed: { 'find-skills': true },
        lastSelectedAgents: ['claude-code'],
      }),
      'utf-8',
    )
    await writeInstalledSkill(sharedHome, { name: 'alpha-skill' })

    // Act
    const outcome = await skillManager.remove([toSkillName('alpha-skill')])

    // Assert
    expect(outcome.success).toBe(true)
    expect(await readLock()).toEqual({
      version: 3,
      skills: {
        'other-skill': {
          source: 'acme/other',
          sourceType: 'github',
          futureField: { nested: true },
        },
      },
      dismissed: { 'find-skills': true },
      lastSelectedAgents: ['claude-code'],
    })
  })

  test('writes the lock byte-compatibly: two-space JSON with no trailing newline', async () => {
    // Arrange
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, { name: 'alpha-skill' })

    // Act
    await skillManager.remove([toSkillName('alpha-skill')])

    // Assert — the CLI's writer is `JSON.stringify(lock, null, 2)` and nothing else.
    expect(await readFile(lockPath, 'utf-8')).toBe(
      '{\n  "version": 3,\n  "skills": {},\n  "dismissed": {}\n}',
    )
  })

  test('reads a pre-v3 lock as empty and leaves it for the CLI to migrate', async () => {
    // Arrange — the CLI wipes a v2 lock on its next read. Its rows count for
    // nothing, so removal works from the folder name alone.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, { name: 'alpha-skill' })
    const legacyBytes =
      '{"version":2,"skills":{"alpha-skill":{"source":"acme/skills"}}}'
    await writeFile(lockPath, legacyBytes, 'utf-8')

    // Act
    const outcome = await skillManager.remove([toSkillName('alpha-skill')])

    // Assert
    expect(outcome.success).toBe(true)
    await expect(stat(join(sourceDir, 'alpha-skill'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    expect(await readFile(lockPath, 'utf-8')).toBe(legacyBytes)
  })

  test('reports a failed removal and keeps the row when the lock file cannot be written', async () => {
    // Arrange — `.agents` turns read-only while `.agents/skills` stays
    // writable, so only the lock write itself can fail.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, { name: 'alpha-skill' })
    const agentsDir = join(sharedHome, '.agents')
    await chmod(agentsDir, 0o555)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    try {
      // Act
      const outcome = await skillManager.remove([toSkillName('alpha-skill')])

      // Assert — the user learns about it, and the row stays for a retry.
      expect(outcome.success).toBe(false)
      expect(outcome.results[0].userMessage).toContain(
        '"alpha-skill" could not be removed:',
      )
      const lock = await readLock()
      expect(lock.skills['alpha-skill']).toBeDefined()
    } finally {
      // Restore writability so later tests can use the sandbox again.
      await chmod(agentsDir, 0o755)
      consoleError.mockRestore()
    }
  })

  test('reports a per-item failure and deletes nothing when the skill lock cannot be read', async () => {
    // Arrange — a directory at the lock path makes readFile fail with EISDIR,
    // standing in for a hard I/O failure rather than a missing lock.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, { name: 'alpha-skill' })
    await rm(lockPath, { force: true })
    await mkdir(lockPath)

    // Act
    const outcome = await skillManager.remove([toSkillName('alpha-skill')])

    // Assert
    expect(outcome.success).toBe(false)
    expect(outcome.results).toHaveLength(1)
    expect(outcome.results[0]).toMatchObject({
      name: 'alpha-skill',
      success: false,
    })
    expect(outcome.results[0].userMessage).toContain(
      '"alpha-skill" could not be removed because the skill lock could not be read:',
    )
    expect((await stat(join(sourceDir, 'alpha-skill'))).isDirectory()).toBe(
      true,
    )
  })

  test('removal refuses a wrong-shaped lock and preserves its bytes for repair', async () => {
    // Arrange — valid JSON that is not a lock shape. Removal must fail closed:
    // forgiving this read would rename the only bytes aside and delete the
    // canonical tree on apparent authorization.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, { name: 'alpha-skill' })
    const wrongShape = '{ "version": 3, "skills": null }'
    await writeFile(lockPath, wrongShape, 'utf-8')

    // Act
    const outcome = await skillManager.remove([toSkillName('alpha-skill')])

    // Assert — the item fails, the bytes stay in place for the guard's repair,
    // and nothing is renamed aside.
    expect(outcome.results).toHaveLength(1)
    expect(outcome.results[0].success).toBe(false)
    expect(await readFile(lockPath, 'utf-8')).toBe(wrongShape)
    expect((await readdir(join(sharedHome, '.agents'))).sort()).toEqual([
      '.skill-lock.json',
      'skills',
    ])
    expect(await readdir(sourceDir)).toEqual(['alpha-skill'])
  })

  test('removal refuses torn lock bytes and preserves both bytes and canonical tree', async () => {
    // Arrange — a real installed skill, then tear the lock. Removal must not
    // turn that damage into authorization to delete the canonical tree.
    const { skillManager } = await managerModule
    await writeInstalledSkill(sharedHome, { name: 'alpha-skill' })
    const tornBytes = '{ "version": 3, "skills": { '
    await writeFile(lockPath, tornBytes, 'utf-8')

    // Act
    const outcome = await skillManager.remove([toSkillName('alpha-skill')])

    // Assert — the item fails, torn bytes stay in place for repair, and the
    // canonical installation survives untouched.
    expect(outcome.results).toHaveLength(1)
    expect(outcome.results[0].success).toBe(false)
    expect(await readFile(lockPath, 'utf-8')).toBe(tornBytes)
    expect(await readdir(sourceDir)).toEqual(['alpha-skill'])
  })

  test('does not bring back a removed skill when the lock tears later in the same batch', async () => {
    // Arrange — alpha is removed and recorded first. Then a killed CLI write
    // tears the lock, so beta cannot be recorded and the lock gets repaired.
    // Repairing from the lock as it was before the batch would restore alpha's
    // row, and `skills update -g` would reinstall the deleted skill.
    const { skillManager } = await managerModule
    const { runLockWrite } = await import('../skillLockService')
    await writeInstalledSkill(sharedHome, { name: 'alpha-skill' })
    await writeInstalledSkill(sharedHome, { name: 'beta-skill' })
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    // Act — the prune flow runs removal the same way.
    const outcome = await runLockWrite(async (advanceSnapshot) =>
      skillManager.remove(
        [toSkillName('alpha-skill'), toSkillName('beta-skill')],
        {
          onLockCommit: async (committedLockBytes) => {
            await advanceSnapshot(committedLockBytes)
            await writeFile(lockPath, '{"version":', 'utf-8')
          },
        },
      ),
    )

    // Assert
    expect(outcome.results).toEqual([
      { name: 'alpha-skill', success: true },
      expect.objectContaining({ name: 'beta-skill', success: false }),
    ])
    const lock = await readLock()
    expect(Object.keys(lock.skills)).toEqual(['beta-skill'])
    consoleWarn.mockRestore()
  })
})
