import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, test, vi } from 'vitest'

import type * as SharedConstants from '@/shared/constants'

import {
  AGENTS,
  isSharedAgentPath,
  SHARED_AGENT_PATHS,
  SOURCE_DIR,
} from './constants'

describe('AGENTS path computation', () => {
  // Regression guard: prior to the scanDir divergence, Cline and Warp
  // had path === SOURCE_DIR because their installDir ('.agents')
  // mirrored the CLI's globalSkillsDir. The scanner then read every
  // directory under SOURCE_DIR as if it were a "valid local skill" of
  // those agents, and the per-skill Inspector marked all source skills
  // as Valid for Cline/Warp. The fix splits `installDir` (kept for CLI
  // sync) from `scanDir` (used by AGENTS.path).
  test('scans Cline from its own home dir so source skills are not mislabeled as Cline-local', () => {
    // Arrange
    const cline = AGENTS.find((a) => a.id === 'cline')!

    // Act
    const clinePath = cline.path

    // Assert
    expect(clinePath).toBe(join(homedir(), '.cline', 'skills'))
    expect(clinePath).not.toBe(SOURCE_DIR)
  })

  test('scans Warp from its own home dir so source skills are not mislabeled as Warp-local', () => {
    // Arrange
    const warp = AGENTS.find((a) => a.id === 'warp')!

    // Act
    const warpPath = warp.path

    // Assert
    expect(warpPath).toBe(join(homedir(), '.warp', 'skills'))
    expect(warpPath).not.toBe(SOURCE_DIR)
  })

  test('keeps every agent path off the universal source so the scanner never surfaces source content as agent-local skills', () => {
    // If any agent path equals SOURCE_DIR, the scanner will surface
    // source content as that agent's local skills — the exact bug the
    // scanDir divergence was added to prevent. Future Skills CLI syncs
    // that introduce new universal-style agents must diverge scanDir
    // from installDir.
    // Arrange
    const agentPaths = AGENTS.map((agent) => agent.path)

    // Act + Assert
    for (const agentPath of agentPaths) {
      expect(agentPath).not.toBe(SOURCE_DIR)
    }
  })
})

describe('SHARED_AGENT_PATHS', () => {
  test('protects the universal source dir so deleting an agent cannot wipe everyone’s shared skills', () => {
    // Arrange
    const universalSourceDir = SOURCE_DIR

    // Act
    const isGuarded = SHARED_AGENT_PATHS.has(universalSourceDir)

    // Assert
    expect(isGuarded).toBe(true)
  })

  test('guards ~/.agents/skills so the v0.13.0 delete-wipes-source regression cannot return', () => {
    // SOURCE_DIR resolves to this path and is unconditionally seeded into
    // SHARED_AGENT_PATHS. Post Cline/Warp scanDir divergence no other
    // agent aliases here, but SOURCE_DIR alone is enough to guard deletes.
    // Arrange
    const v0130RegressionPath = join(homedir(), '.agents', 'skills')

    // Act
    const isGuarded = SHARED_AGENT_PATHS.has(v0130RegressionPath)

    // Assert
    expect(isGuarded).toBe(true)
  })

  test('lets Amp delete ~/.config/agents/skills, which no other agent scans since Replit left the list', () => {
    // Arrange
    const amp = AGENTS.find((agent) => agent.id === 'amp')!

    // Act
    const ampIsGuarded = SHARED_AGENT_PATHS.has(amp.path)

    // Assert
    expect(amp.path).toBe(join(homedir(), '.config', 'agents', 'skills'))
    expect(ampIsGuarded).toBe(false)
  })

  test('lets an agent with its own dedicated dir be deleted without tripping the shared-path guard', () => {
    // Arrange
    const claude = AGENTS.find((a) => a.id === 'claude-code')!
    const cursor = AGENTS.find((a) => a.id === 'cursor')!
    const codex = AGENTS.find((a) => a.id === 'codex')!

    // Act
    const claudeIsGuarded = SHARED_AGENT_PATHS.has(claude.path)
    const cursorIsGuarded = SHARED_AGENT_PATHS.has(cursor.path)
    const codexIsGuarded = SHARED_AGENT_PATHS.has(codex.path)

    // Assert
    expect(claudeIsGuarded).toBe(false)
    expect(cursorIsGuarded).toBe(false)
    expect(codexIsGuarded).toBe(false)
  })

  test('guards a folder two agents scan so deleting one agent cannot wipe the other', async () => {
    // Arrange — no shipped pair shares a folder today, so pin one.
    vi.resetModules()
    vi.doMock('@/shared/constants', async (importOriginal) => {
      const actual = await importOriginal<typeof SharedConstants>()
      return {
        ...actual,
        AGENT_DEFINITIONS: actual.AGENT_DEFINITIONS.map((definition) =>
          definition.id === 'antigravity-cli'
            ? { ...definition, scanDir: '.gemini/config' }
            : definition,
        ),
      }
    })

    try {
      // Act
      const constants = await import('./constants')

      // Assert
      expect(
        constants.SHARED_AGENT_PATHS.has(
          join(homedir(), '.gemini', 'config', 'skills'),
        ),
      ).toBe(true)
    } finally {
      vi.doUnmock('@/shared/constants')
      vi.resetModules()
    }
  })

  test('lets Antigravity and Antigravity CLI folders be deleted separately', () => {
    // Arrange
    const antigravity = AGENTS.find((agent) => agent.id === 'antigravity')!
    const antigravityCli = AGENTS.find(
      (agent) => agent.id === 'antigravity-cli',
    )!

    // Act
    const guarded = [antigravity, antigravityCli].filter((agent) =>
      SHARED_AGENT_PATHS.has(agent.path),
    )

    // Assert
    expect(antigravity.path).toBe(
      join(homedir(), '.gemini', 'config', 'skills'),
    )
    expect(antigravityCli.path).toBe(
      join(homedir(), '.gemini', 'antigravity-cli', 'skills'),
    )
    expect(guarded).toEqual([])
  })

  test('lets Kimi (migrated to its own .kimi dir in CLI 1.5.10) be deleted without tripping the shared-path guard', () => {
    // Kimi moved off the shared ~/.config/agents/skills dir to its own
    // ~/.kimi/skills (scanDir '.kimi'), so its dedicated path is no longer
    // shared and a delete on Kimi cannot wipe another agent's skills.
    // Arrange
    const kimiCli = AGENTS.find((a) => a.id === 'kimi-cli')!

    // Act
    const kimiCliIsGuarded = SHARED_AGENT_PATHS.has(kimiCli.path)

    // Assert
    expect(kimiCliIsGuarded).toBe(false)
  })
})

describe('isSharedAgentPath', () => {
  test('rejects a delete aimed straight at the universal source dir', () => {
    // Arrange
    const universalSourceDir = SOURCE_DIR

    // Act
    const isShared = isSharedAgentPath(universalSourceDir)

    // Assert
    expect(isShared).toBe(true)
  })

  test('allows a delete on an agent that owns its own private directory', () => {
    // Arrange
    const codex = AGENTS.find((agent) => agent.id === 'codex')!

    // Act
    const isShared = isSharedAgentPath(codex.path)

    // Assert
    expect(isShared).toBe(false)
  })

  test('allows a delete on a path that belongs to no known agent', () => {
    // Arrange
    const unknownPath = '/tmp/not-a-real-agent/skills'

    // Act
    const isShared = isSharedAgentPath(unknownPath)

    // Assert
    expect(isShared).toBe(false)
  })

  // Normalization guards — Set.has() does exact-string match, and
  // SHARED_AGENT_PATHS stores canonically-joined paths. Without a resolve()
  // normalization in isSharedAgentPath, these shapes would bypass the
  // check even though they point at the same on-disk target.
  test('still blocks a delete on the source dir when the path carries a trailing slash', () => {
    // Arrange
    const trailingSlashPath = SOURCE_DIR + '/'

    // Act
    const isShared = isSharedAgentPath(trailingSlashPath)

    // Assert
    expect(isShared).toBe(true)
  })

  test('still blocks a delete on the source dir when the path contains .. segments', () => {
    // e.g. /Users/me/.agents/skills/../skills → /Users/me/.agents/skills
    // Arrange
    const dotDotPath = join(SOURCE_DIR, '..', 'skills')

    // Act
    const isShared = isSharedAgentPath(dotDotPath)

    // Assert
    expect(isShared).toBe(true)
  })

  test('still blocks a delete on the source dir when the path contains a double slash', () => {
    // e.g. /Users/me/.agents//skills → /Users/me/.agents/skills
    // Arrange
    const doubleSlashPath = SOURCE_DIR.replace('/.agents/', '/.agents//')

    // Act
    const isShared = isSharedAgentPath(doubleSlashPath)

    // Assert
    expect(isShared).toBe(true)
  })

  // Symlink-alias detection (JSDoc stage 2): a path whose *string* form is
  // not a shared path but whose realpath follows a manually-created symlink
  // back onto the universal source must still be blocked, or a
  // `~/.cursor/skills → ~/.agents/skills` alias could be used to wipe the
  // shared source through a back door. This is the only branch that catches
  // a symlink whose target lands directly on a SHARED_AGENT_PATHS entry.
  const tempDirsToCleanUp: string[] = []
  // Removes every temp dir created by the symlink-alias test so a real
  // symlink left on disk can never leak into another test run.
  afterEach(() => {
    while (tempDirsToCleanUp.length > 0) {
      const dir = tempDirsToCleanUp.pop()!
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('blocks a delete on a symlink whose realpath resolves onto the universal source dir', () => {
    // Arrange
    const tempDir = mkdtempSync(join(tmpdir(), 'shared-agent-alias-'))
    tempDirsToCleanUp.push(tempDir)
    // The realpath stages only fire when the symlink target exists on disk: a
    // dangling link makes realpathSync.native throw ENOENT and
    // isSharedAgentPath returns false. Dev machines running skills-desktop
    // already have SOURCE_DIR, but a clean CI runner does not. Create it only
    // when absent and remove only what we created, so a real source dir is
    // never touched and the realpath branch is covered in every environment.
    const sourceDirCreatedForTest = !existsSync(SOURCE_DIR)
    if (sourceDirCreatedForTest) {
      mkdirSync(SOURCE_DIR, { recursive: true })
    }
    const aliasSymlinkPath = join(tempDir, 'aliased-skills')
    // Real on-disk symlink: aliased-skills → ~/.agents/skills (SOURCE_DIR).
    // The link's own string path is not in SHARED_AGENT_PATHS, so only the
    // realpath stage can catch it.
    symlinkSync(SOURCE_DIR, aliasSymlinkPath)

    try {
      // Act
      const isShared = isSharedAgentPath(aliasSymlinkPath)

      // Assert
      expect(isShared).toBe(true)
    } finally {
      // Remove only the empty SOURCE_DIR this test created — never a real one.
      if (sourceDirCreatedForTest) {
        rmSync(SOURCE_DIR, { recursive: true, force: true })
      }
    }
  })
})
