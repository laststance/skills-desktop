import * as fs from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { toAbsolutePath, toSkillName } from '@/shared/types'

import {
  createProtectionTestHome,
  deleteByForce,
  isRoot,
  readMode,
  removeTestHome,
  resetTestHome,
  writeSkill,
} from './protectionTestHome'

const testHome = createProtectionTestHome('skills-adopt-')

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeOs>()),
  homedir: () => testHome.home,
}))
vi.mock('os', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeOs>()),
  homedir: () => testHome.home,
}))

const { adoptSavedProtection, protectScannedFolders } =
  await import('./protectScannedSkills')
const { openRecordStore } = await import('./protectionRecords')
const { checkProtection, unprotectFolder } = await import('./protectionService')
const { scanSkills } = await import('@/main/services/skillScanner')

const lockFile = join(testHome.home, '.agents', '.skill-lock.json')

/** Write a skill with a title into one of the skills folders. */
async function installSkill(folder: string, name: string) {
  return writeSkill(join(folder, name), {
    'SKILL.md': `---\nname: ${name}\ndescription: A skill\n---\n`,
  })
}

/** Record a repository for a skill, as `npx skills add` does. */
async function recordRepository(name: string): Promise<void> {
  const row = { source: 'nanaism/yomiyasu', sourceType: 'github' }
  await fs.writeFile(
    lockFile,
    JSON.stringify({ version: 3, skills: { [name]: row } }),
  )
}

/** Paths of every protected folder. */
async function readProtectedPaths(): Promise<string[]> {
  const { records } = await checkProtection()
  return records
    .filter(({ state }) => state === 'protected')
    .map(({ path }) => path)
    .sort()
}

describe.skipIf(isRoot)('which skills can be protected', () => {
  beforeEach(async () => {
    await resetTestHome(testHome)
    openRecordStore(testHome.userData)
  })
  afterAll(async () => {
    openRecordStore(null)
    await removeTestHome(testHome)
  })

  test('the scan lists folders only for Local skills with their own SKILL.md', async () => {
    // Arrange
    const shared = await installSkill(testHome.sourceDir, 'mine')
    const copy = await installSkill(testHome.claudeDir, 'mine')
    await installSkill(testHome.sourceDir, 'yomiyasu')
    await recordRepository('yomiyasu')
    const outside = await installSkill(testHome.home, 'elsewhere')
    await fs.symlink(outside, join(testHome.cursorDir, 'linked'))
    const gstack = join(testHome.claudeDir, 'ship')
    await fs.mkdir(gstack)
    await fs.symlink(join(outside, 'SKILL.md'), join(gstack, 'SKILL.md'))

    // Act
    const skills = await scanSkills()

    // Assert
    expect(
      skills
        .filter(({ protectableFolders }) => protectableFolders)
        .map(({ name, protectableFolders }) => [name, protectableFolders]),
    ).toEqual([['mine', [shared, copy]]])
  })

  test('the scan lists one folder when an agent folder is a link to the shared folder', async () => {
    // Arrange
    const mine = await installSkill(testHome.sourceDir, 'mine')
    await fs.rm(testHome.cursorDir, { recursive: true })
    await fs.symlink(testHome.sourceDir, testHome.cursorDir)

    // Act
    const [skill] = await scanSkills()

    // Assert
    expect(skill.protectableFolders).toEqual([mine])
  })

  test('the scan offers nothing while the source of a skill cannot be read', async () => {
    // Arrange
    await installSkill(testHome.sourceDir, 'mine')
    await fs.writeFile(lockFile, '{ "version": 3, "skills": {')

    // Act
    const [skill] = await scanSkills()

    // Assert
    expect(skill.isSourceUnreadable).toBe(true)
    expect(skill.protectableFolders).toBeUndefined()
  })

  test('Protect answers per folder and refuses one the scan does not offer', async () => {
    // Arrange
    const mine = await installSkill(testHome.sourceDir, 'mine')
    const repository = await writeSkill(join(testHome.sourceDir, 'with-git'), {
      'SKILL.md': '# With git',
      '.git/HEAD': 'ref',
    })
    const downloaded = await installSkill(testHome.sourceDir, 'yomiyasu')
    await recordRepository('yomiyasu')

    // Act
    const { items } = await protectScannedFolders([
      mine,
      repository,
      downloaded,
      toAbsolutePath('/etc'),
    ])

    // Assert
    const refusal =
      'Only a Local skill with its own folder and SKILL.md can be protected.'
    expect(items).toEqual([
      { path: mine },
      {
        path: repository,
        error:
          'This folder holds a .git folder. Git needs to write in it, and it already keeps the history.',
      },
      { path: downloaded, error: refusal },
      { path: '/etc', error: refusal },
    ])
    expect(await readProtectedPaths()).toEqual([mine])
    expect(readMode(downloaded)).toBe('755')
  })

  test('the upgrade protects Local skills and tells what became of every other name', async () => {
    // Arrange
    const shared = await installSkill(testHome.sourceDir, 'mine')
    const copy = await installSkill(testHome.claudeDir, 'mine')
    await installSkill(testHome.sourceDir, 'yomiyasu')
    await recordRepository('yomiyasu')
    await writeSkill(join(testHome.sourceDir, 'with-git'), {
      'SKILL.md': '# With git',
      '.git/HEAD': 'ref',
    })
    await fs.symlink(
      await installSkill(testHome.home, 'elsewhere'),
      join(testHome.cursorDir, 'linked'),
    )

    // Act
    const { items } = await adoptSavedProtection(
      ['mine', 'yomiyasu', 'with-git', 'linked', 'docs'].map((name) => ({
        name: toSkillName(name),
      })),
    )

    // Assert
    expect(items).toEqual([
      { name: 'mine', outcome: 'protected' },
      { name: 'yomiyasu', outcome: 'downloaded' },
      {
        name: 'with-git',
        outcome: 'not-protectable',
        reason:
          'This folder holds a .git folder. Git needs to write in it, and it already keeps the history.',
      },
      {
        name: 'linked',
        outcome: 'not-protectable',
        reason: 'It has no folder with its own SKILL.md.',
      },
      { name: 'docs', outcome: 'not-found' },
    ])
    expect(await readProtectedPaths()).toEqual([shared, copy].sort())
  })

  test('the upgrade can run again after a crash and adds nothing twice', async () => {
    // Arrange
    const mine = await installSkill(testHome.sourceDir, 'mine')
    await adoptSavedProtection([{ name: toSkillName('mine') }])

    // Act
    const { items } = await adoptSavedProtection([
      { name: toSkillName('mine') },
    ])

    // Assert
    expect(items).toEqual([{ name: 'mine', outcome: 'protected' }])
    const { records } = await checkProtection()
    expect(records.map(({ path }) => path)).toEqual([mine])
    expect(records[0].versions).toHaveLength(1)
  })

  test('the upgrade keeps Protect for a skill whose source cannot be read', async () => {
    // Arrange
    const mine = await installSkill(testHome.sourceDir, 'mine')
    await fs.writeFile(lockFile, '{ "version": 3, "skills": {')

    // Act
    const { items } = await adoptSavedProtection([
      { name: toSkillName('mine') },
    ])

    // Assert
    expect(items).toEqual([{ name: 'mine', outcome: 'protected' }])
    expect(await readProtectedPaths()).toEqual([mine])
  })

  test('the upgrade tries a skill again at the next launch when a file could not be read', async () => {
    // Arrange
    const mine = await installSkill(testHome.sourceDir, 'mine')
    await writeSkill(mine, { 'notes.md': 'notes' })
    await fs.chmod(join(mine, 'notes.md'), 0o000)

    // Act
    const { items } = await adoptSavedProtection([
      { name: toSkillName('mine') },
    ])

    // Assert
    expect(items).toEqual([{ name: 'mine', outcome: 'waiting' }])
    expect(await readProtectedPaths()).toEqual([])
  })

  test('the upgrade asks again when only one of two folders could be protected', async () => {
    // Arrange
    await installSkill(testHome.sourceDir, 'mine')
    const copy = await installSkill(testHome.claudeDir, 'mine')
    await writeSkill(copy, { 'notes.md': 'notes' })
    await fs.chmod(join(copy, 'notes.md'), 0o000)

    // Act
    const first = await adoptSavedProtection([{ name: toSkillName('mine') }])
    await fs.chmod(join(copy, 'notes.md'), 0o644)
    const second = await adoptSavedProtection([{ name: toSkillName('mine') }])

    // Assert
    expect(first.items).toEqual([{ name: 'mine', outcome: 'waiting' }])
    expect(second.items).toEqual([{ name: 'mine', outcome: 'protected' }])
    expect(await readProtectedPaths()).toHaveLength(2)
  })

  test('a second try of the upgrade leaves a folder alone that the user unprotected meanwhile', async () => {
    // Arrange
    const mine = await installSkill(testHome.sourceDir, 'mine')
    const copy = await installSkill(testHome.claudeDir, 'mine')
    await writeSkill(copy, { 'notes.md': 'notes' })
    await fs.chmod(join(copy, 'notes.md'), 0o000)
    await adoptSavedProtection([{ name: toSkillName('mine') }])
    const { records } = await checkProtection()
    await unprotectFolder(records[0].id)
    await fs.chmod(join(copy, 'notes.md'), 0o644)

    // Act
    const { items } = await adoptSavedProtection([
      { name: toSkillName('mine') },
    ])

    // Assert
    expect(items).toEqual([{ name: 'mine', outcome: 'protected' }])
    expect(await readProtectedPaths()).toEqual([copy])
    expect(readMode(mine)).toBe('755')
  })

  test('a second try of the upgrade leaves another skill alone that took the place of a missing one', async () => {
    // Arrange
    const mine = await installSkill(testHome.sourceDir, 'mine')
    await fs.chmod(testHome.cursorDir, 0o000)
    await adoptSavedProtection([{ name: toSkillName('mine') }])
    await deleteByForce(mine)
    await writeSkill(mine, {
      'SKILL.md': '---\nname: mine\n---\n# Another skill',
    })

    await fs.chmod(testHome.cursorDir, 0o755)

    // Act
    const { items } = await adoptSavedProtection([
      { name: toSkillName('mine') },
    ])

    // Assert
    expect(items).toEqual([
      {
        name: 'mine',
        outcome: 'not-protectable',
        reason: 'Another protected skill was at this place.',
      },
    ])
    const { records } = await checkProtection()
    expect(
      records.map(({ state, versions }) => [state, versions.length]),
    ).toEqual([['missing', 1]])
    expect(readMode(mine)).toBe('755')
  })

  test('the upgrade asks again while a skills folder cannot be read, because it can hold one more copy', async () => {
    // Arrange
    const mine = await installSkill(testHome.sourceDir, 'mine')
    await fs.chmod(testHome.cursorDir, 0o000)

    // Act
    const { items } = await adoptSavedProtection([
      { name: toSkillName('mine') },
    ])

    // Assert
    expect(items).toEqual([{ name: 'mine', outcome: 'waiting' }])
    expect(await readProtectedPaths()).toEqual([mine])
  })

  test.each([
    {
      what: 'and another skill has its old name',
      isReplaced: true,
      reboots: 0,
    },
    {
      what: 'and the volume has another number',
      isReplaced: false,
      reboots: 1,
    },
  ])(
    'the upgrade follows a skill that was renamed while the app was closed, $what',
    async ({ isReplaced, reboots }) => {
      // Arrange
      const old = await installSkill(testHome.sourceDir, 'mine')
      const { dev, ino } = await fs.stat(old)
      const renamed = join(testHome.sourceDir, 'renamed')
      await fs.rename(old, renamed)
      await writeSkill(renamed, { 'SKILL.md': '---\nname: renamed\n---\n' })
      if (isReplaced) await installSkill(testHome.sourceDir, 'mine')

      // Act
      const { items } = await adoptSavedProtection([
        { name: toSkillName('mine'), folder: { dev: dev + reboots, ino } },
      ])

      // Assert
      expect(items).toEqual([
        { name: 'mine', currentName: 'renamed', outcome: 'protected' },
      ])
      expect(await readProtectedPaths()).toEqual([renamed])
    },
  )

  test('the upgrade protects both when it cannot tell the renamed skill from the one with its old name', async () => {
    // Arrange: another device number, as after a reboot.
    const old = await installSkill(testHome.sourceDir, 'mine')
    const { dev, ino } = await fs.stat(old)
    const renamed = join(testHome.sourceDir, 'renamed')
    await fs.rename(old, renamed)
    await writeSkill(renamed, { 'SKILL.md': '---\nname: renamed\n---\n' })
    const replacement = await installSkill(testHome.sourceDir, 'mine')

    // Act
    const { items } = await adoptSavedProtection([
      { name: toSkillName('mine'), folder: { dev: dev + 1, ino } },
    ])

    // Assert
    expect(items).toEqual([
      { name: 'mine', outcome: 'protected' },
      { name: 'mine', currentName: 'renamed', outcome: 'protected' },
    ])
    expect(await readProtectedPaths()).toEqual([replacement, renamed].sort())
  })

  test('the upgrade asks again while a backup record cannot be read, because it can say that the user unprotected the skill', async () => {
    // Arrange
    await installSkill(testHome.sourceDir, 'mine')
    const other = await installSkill(testHome.sourceDir, 'other')
    await protectScannedFolders([other])
    const [record] = await fs.readdir(testHome.storeDir)
    await fs.chmod(join(testHome.storeDir, record, 'record.json'), 0o000)

    // Act
    const { items } = await adoptSavedProtection([
      { name: toSkillName('mine') },
    ])

    // Assert
    expect(items).toEqual([{ name: 'mine', outcome: 'waiting' }])
  })

  test('the upgrade asks again while one copy of a skill cannot be read', async () => {
    // Arrange
    const mine = await installSkill(testHome.sourceDir, 'mine')
    const copy = await installSkill(testHome.claudeDir, 'mine')
    await fs.chmod(copy, 0o000)

    // Act
    const { items } = await adoptSavedProtection([
      { name: toSkillName('mine') },
    ])

    // Assert
    expect(items).toEqual([{ name: 'mine', outcome: 'waiting' }])
    expect(await readProtectedPaths()).toEqual([mine])
  })

  test('the upgrade asks again while the only folder of a skill cannot be read', async () => {
    // Arrange
    await fs.chmod(await installSkill(testHome.claudeDir, 'mine'), 0o000)

    // Act
    const { items } = await adoptSavedProtection([
      { name: toSkillName('mine') },
    ])

    // Assert
    expect(items).toEqual([{ name: 'mine', outcome: 'waiting' }])
    expect(await readProtectedPaths()).toEqual([])
  })

  test('the upgrade leaves a skill alone while its damaged backup record can say that the user unprotected it', async () => {
    // Arrange
    const mine = await installSkill(testHome.sourceDir, 'mine')
    const other = await installSkill(testHome.sourceDir, 'other')
    await protectScannedFolders([mine])
    const { records } = await checkProtection()
    await unprotectFolder(records[0].id)
    await fs.writeFile(
      join(testHome.storeDir, records[0].id, 'record.json'),
      '{',
    )

    // Act
    const { items } = await adoptSavedProtection([
      { name: toSkillName('mine') },
      { name: toSkillName('other') },
    ])

    // Assert
    expect(items).toEqual([
      { name: 'mine', outcome: 'waiting' },
      { name: 'other', outcome: 'protected' },
    ])
    expect(await readProtectedPaths()).toEqual([other])
  })

  test('the list still loads when the backup records cannot be read', async () => {
    // Arrange
    const mine = await installSkill(testHome.sourceDir, 'mine')
    await fs.symlink('/nowhere', join(testHome.cursorDir, 'gone'))
    await protectScannedFolders([mine])
    await fs.chmod(testHome.storeDir, 0o000)

    // Act
    const skills = await scanSkills()

    // Assert
    expect(skills.map(({ name }) => name)).toEqual(['gone', 'mine'])
  })

  test.each([
    ['the agent folder', '.cursor/skills'],
    ['the folder above it', '.cursor'],
  ])(
    'the upgrade lets a missing name wait while %s cannot be read',
    async (_what, folder) => {
      // Arrange
      await fs.chmod(join(testHome.home, folder), 0o000)

      // Act
      const { items } = await adoptSavedProtection([
        { name: toSkillName('mine') },
      ])

      // Assert
      expect(items).toEqual([{ name: 'mine', outcome: 'waiting' }])
    },
  )
})
