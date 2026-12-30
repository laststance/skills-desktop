import { chmod, mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

import { type AbsolutePath, toAbsolutePath } from '@/shared/types'

import type { SkillLockEntry, SkillLockFile } from './lockFile'

/**
 * Test-only writer for the disk state a finished install leaves. The app no
 * longer installs skills, so the removal and lock recovery tests write that
 * state themselves instead of downloading it.
 *
 * Every path derives from an explicit home, and the lock module loads lazily:
 * the tests replace `homedir()` after their imports, and a static import would
 * read the real home first.
 */

/** What one installed skill looks like on disk. */
export interface InstalledSkillFixture {
  /** Raw lock key. @example 'Beta Skill' */
  name: string
  /** Folder name in the shared source; the lock key when omitted. @example 'beta-skill' */
  folder?: string
  /** Repository recorded in the lock row; `acme/skills` when omitted. */
  source?: string
  /** Agent skills folders, relative to home, that get a link. @example ['.claude/skills'] */
  agentSkillsDirs?: readonly string[]
}

/**
 * Write one installed skill: the shared folder, its lock row with the folder's
 * real `canonicalCopyHash`, and any agent links. Rows already in the lock stay.
 * Called by the Arrange step of removal and lock recovery tests.
 * @param home - Sandbox home that the test also returns from `homedir()`.
 * @param fixture - Name, folder, source, and agent folders of the skill.
 * @returns The lock row exactly as written.
 * @example await writeInstalledSkill(sharedHome, { name: 'alpha-skill', agentSkillsDirs: ['.claude/skills'] })
 */
export async function writeInstalledSkill(
  home: string,
  {
    name,
    folder = name,
    source = 'acme/skills',
    agentSkillsDirs = [],
  }: InstalledSkillFixture,
): Promise<SkillLockEntry> {
  const canonicalDir = toAbsolutePath(join(home, '.agents', 'skills', folder))
  await mkdir(join(canonicalDir, 'scripts'), { recursive: true })
  await writeFile(
    join(canonicalDir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Installed fixture\n---\n`,
    'utf-8',
  )
  await writeFile(
    join(canonicalDir, 'scripts', 'run.sh'),
    'echo hello\n',
    'utf-8',
  )
  await chmod(join(canonicalDir, 'scripts', 'run.sh'), 0o755)

  const { computeCanonicalCopyHash } = await import('./lockFile')
  const row: SkillLockEntry = {
    source,
    sourceType: 'github',
    sourceUrl: `https://github.com/${source}.git`,
    skillPath: `skills/${folder}/SKILL.md`,
    skillFolderHash: 'b'.repeat(64),
    canonicalCopyHash: await computeCanonicalCopyHash(canonicalDir),
    installedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
  const lockPath = toAbsolutePath(join(home, '.agents', '.skill-lock.json'))
  const lock = await readFixtureLock(lockPath)
  lock.skills[name] = row
  await writeFile(lockPath, JSON.stringify(lock, null, 2), 'utf-8')

  for (const agentSkillsDir of agentSkillsDirs) {
    const skillsDir = join(home, agentSkillsDir)
    await mkdir(skillsDir, { recursive: true })
    // Relative text, as v0.37.0 and the skills CLI write it.
    await symlink(relative(skillsDir, canonicalDir), join(skillsDir, folder))
  }
  return row
}

/**
 * Read the lock a test already wrote, or start the CLI's empty v3 lock.
 * @param lockPath - Lock path inside the sandbox home.
 * @returns The lock to add a row to.
 * @example await readFixtureLock('/tmp/home/.agents/.skill-lock.json')
 */
async function readFixtureLock(lockPath: AbsolutePath): Promise<SkillLockFile> {
  const bytes = await readFile(lockPath, 'utf-8').catch(() => null)
  return bytes === null
    ? { version: 3, skills: {}, dismissed: {} }
    : JSON.parse(bytes)
}
