import { execFile } from 'node:child_process'
import * as fs from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest'

import {
  toBackupVersionId,
  toProtectionRecordId,
  type ProtectionStatus,
} from '@/shared/protection'
import { toAbsolutePath, toSkillName } from '@/shared/types'

import {
  createProtectionTestHome,
  deleteByForce,
  isRoot,
  openFolders,
  readMode,
  readSkill,
  removeTestHome,
  resetTestHome,
  writeSkill,
} from './protectionTestHome'

// Created at module load, because the agent folders are read from the home
// folder when the service is imported for the first time.
const testHome = createProtectionTestHome('skills-protect-')

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeOs>()),
  homedir: () => testHome.home,
}))
vi.mock('os', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeOs>()),
  homedir: () => testHome.home,
}))

// Waiting for the disk matters for a power cut, which no test here has. It takes most of
// the time, and it holds up every other test that writes files.
vi.mock('@/main/utils/fsyncPath', () => ({
  fsyncPathOrThrow: async () => undefined,
}))

const service = await import('./protectionService')
const { openRecordStore } = await import('./protectionRecords')

const rexPath = toAbsolutePath(join(testHome.sourceDir, 'rex'))
const REX_FILES = {
  'SKILL.md': '# Rex',
  'scripts/run.sh': 'echo rex',
  'docs/deep/notes.md': 'notes',
}

/** Create the skill `rex` in the shared folder and protect it. */
async function protectRex(files: Record<string, string> = REX_FILES) {
  const path = await writeSkill(rexPath, files)
  await service.protectFolder({ path, skillName: toSkillName('rex') })
  return path
}

/** Ask the guard about one path, as a delete does. */
async function isGuarded(path: string): Promise<boolean> {
  return (await service.findProtectedPaths([toAbsolutePath(path)])).has(
    toAbsolutePath(path),
  )
}

/** Run the check and return its only record. */
async function checkOne(): Promise<ProtectionStatus> {
  const { records } = await service.checkProtection()
  expect(records).toHaveLength(1)
  return records[0]
}

/**
 * Run a command the way a user or an AI agent would run it in Terminal.
 * @param command - Fixed text that names the paths `$1`, `$2` and so on.
 * @param paths - Paths for the command.
 * @returns true when it exited with 0.
 */
async function runShell(command: string, ...paths: string[]): Promise<boolean> {
  return promisify(execFile)('/bin/sh', ['-c', command, 'sh', ...paths]).then(
    () => true,
    () => false,
  )
}

describe.skipIf(isRoot)('Protect on real folders', () => {
  beforeEach(async () => {
    await resetTestHome(testHome)
    openRecordStore(testHome.userData)
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  afterAll(async () => {
    openRecordStore(null)
    await removeTestHome(testHome)
  })

  describe('a protected skill outside the app', () => {
    test.each([
      ['rm -rf on the skill', 'rm -rf "$1/rex"'],
      ['rm -rf on the whole skills folder', 'rm -rf "$1"'],
      ['moving it to another folder', 'mv "$1/rex" "$2/rex-moved"'],
      ['deleting one file', 'rm -f "$1/rex/SKILL.md"'],
      ['adding a file', 'touch "$1/rex/new.md"'],
      ['deleting a file in a subfolder', 'rm -f "$1/rex/docs/deep/notes.md"'],
    ])('keeps every file after %s', async (_action, command) => {
      // Arrange
      await protectRex()

      // Act
      const didSucceed = await runShell(
        command,
        testHome.sourceDir,
        testHome.home,
      )

      // Assert
      expect(didSucceed).toBe(false)
      expect(await readSkill(rexPath)).toEqual({
        'SKILL.md': '# Rex',
        'docs/': 'folder',
        'docs/deep/': 'folder',
        'docs/deep/notes.md': 'notes',
        'scripts/': 'folder',
        'scripts/run.sh': 'echo rex',
      })
      expect((await checkOne()).state).toBe('protected')
    })

    test('keeps every file when npx skills remove deletes with Node fs.rm', async () => {
      // Arrange
      await protectRex()

      // Act
      const deletion = fs.rm(rexPath, { recursive: true, force: true })

      // Assert
      await expect(deletion).rejects.toThrow()
      expect(Object.keys(await readSkill(rexPath))).toHaveLength(6)
    })

    test('can still be edited, and the edit is saved as a new version', async () => {
      // Arrange
      await protectRex()

      // Act
      await fs.writeFile(join(rexPath, 'SKILL.md'), '# Rex 2')

      // Assert
      const status = await checkOne()
      expect(status.state).toBe('protected')
      expect(status.versions).toHaveLength(2)
      expect(status.versions.map(({ isFirst }) => isFirst)).toEqual([
        false,
        true,
      ])
    })

    test('stays protected under its new name after a rename', async () => {
      // Arrange
      await protectRex()
      await fs.rename(rexPath, join(testHome.sourceDir, 'rex-two'))

      // Act
      const status = await checkOne()

      // Assert
      expect(status.state).toBe('protected')
      expect(status.path).toBe(join(testHome.sourceDir, 'rex-two'))
      expect(await isGuarded(join(testHome.sourceDir, 'rex-two'))).toBe(true)
    })

    test('is found again after the skills folder moved and a link took its place', async () => {
      // Arrange
      await protectRex()
      const movedFolder = join(testHome.home, 'dotfiles-skills')
      await fs.rename(testHome.sourceDir, movedFolder)
      await fs.symlink(movedFolder, testHome.sourceDir)

      // Act
      const status = await checkOne()

      // Assert
      expect(status.state).toBe('protected')
      expect(status.path).toBe(rexPath)
    })

    test('is still recognized after a tool set an older modification time', async () => {
      // Arrange
      await protectRex()

      // Act: macOS moves the birth time back together with this time.
      await fs.utimes(rexPath, new Date('2020-01-01'), new Date('2020-01-01'))

      // Assert
      expect((await checkOne()).state).toBe('protected')
    })
  })

  describe('pressing Protect', () => {
    test('closes every folder and leaves file modes and link targets alone', async () => {
      // Arrange
      const outside = await writeSkill(join(testHome.home, 'outside'), {
        'shared.md': 'shared',
      })
      await writeSkill(rexPath, REX_FILES)
      await fs.symlink(outside, join(rexPath, 'shared'))
      await fs.chmod(join(rexPath, 'scripts/run.sh'), 0o755)
      const outsideMode = readMode(outside)

      // Act
      await service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })

      // Assert
      expect(readMode(rexPath)).toBe('555')
      expect(readMode(join(rexPath, 'docs/deep'))).toBe('555')
      expect(readMode(join(rexPath, 'scripts/run.sh'))).toBe('755')
      expect(readMode(outside)).toBe(outsideMode)
    })

    test('does not make a private folder readable to others, also after Unprotect', async () => {
      // Arrange
      await writeSkill(rexPath, REX_FILES)
      await fs.chmod(rexPath, 0o700)

      // Act
      await service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })
      const protectedMode = readMode(rexPath)
      await service.unprotectFolder((await checkOne()).id)

      // Assert
      expect(protectedMode).toBe('500')
      expect(readMode(rexPath)).toBe('700')
    })

    test.each([
      [
        'a Git repository',
        { 'SKILL.md': '# Rex', '.git/HEAD': 'ref' },
        'This folder holds a .git folder. Git needs to write in it, and it already keeps the history.',
      ],
      [
        'more than 10 MB',
        { 'SKILL.md': '# Rex', 'big.bin': 'x'.repeat(10 * 1024 * 1024) },
        'This folder is larger than 10 MB, the limit for backups.',
      ],
    ])(
      'refuses a folder with %s and says why',
      async (_what, files, reason) => {
        // Arrange
        const path = await writeSkill(rexPath, files)

        // Act
        const protection = service.protectFolder({
          path,
          skillName: toSkillName('rex'),
        })

        // Assert
        await expect(protection).rejects.toThrow(reason)
        expect(readMode(rexPath)).toBe('755')
        expect((await service.checkProtection()).records).toEqual([])
      },
    )

    test('refuses a skill whose SKILL.md is a link, such as a G-Stack skill', async () => {
      // Arrange
      const original = await writeSkill(join(testHome.home, 'gstack'), {
        'SKILL.md': '# Ship',
      })
      await fs.mkdir(rexPath)
      await fs.symlink(join(original, 'SKILL.md'), join(rexPath, 'SKILL.md'))

      // Act
      const protection = service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })

      // Assert
      await expect(protection).rejects.toThrow(
        'Its SKILL.md is not a real file.',
      )
    })

    test('refuses a linked skill folder', async () => {
      // Arrange
      const original = await writeSkill(join(testHome.home, 'rex'), REX_FILES)
      await fs.symlink(original, rexPath)

      // Act
      const protection = service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })

      // Assert
      await expect(protection).rejects.toThrow('This is not a real folder.')
    })

    test('leaves no record and an open folder when the skill holds something that cannot be copied', async () => {
      // Arrange
      await writeSkill(rexPath, REX_FILES)
      await runShell('mkfifo "$1/pipe"', rexPath)

      // Act
      const protection = service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })

      // Assert
      await expect(protection).rejects.toThrow(
        'pipe is not a file, folder or link.',
      )
      expect(readMode(rexPath)).toBe('755')
      expect((await service.checkProtection()).records).toEqual([])
    })

    test('leaves no record and an open folder when a file cannot be read', async () => {
      // Arrange
      await writeSkill(rexPath, REX_FILES)
      await fs.chmod(join(rexPath, 'scripts/run.sh'), 0o000)

      // Act
      const protection = service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })

      // Assert
      await expect(protection).rejects.toThrow('EACCES')
      expect(readMode(rexPath)).toBe('755')
      expect(await fs.readdir(testHome.storeDir)).toEqual([])
    })

    test('keeps an older protection in place when a second Protect fails', async () => {
      // Arrange
      await protectRex()
      await fs.chmod(join(rexPath, 'scripts/run.sh'), 0o000)

      // Act
      const protection = service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })

      // Assert
      await expect(protection).rejects.toThrow('EACCES')
      expect(readMode(rexPath)).toBe('555')
      expect((await checkOne()).state).toBe('protected')
    })

    test('reports one folder once when an agent folder is a link to the shared folder', async () => {
      // Arrange
      await fs.rm(testHome.cursorDir, { recursive: true })
      await fs.symlink(testHome.sourceDir, testHome.cursorDir)
      await writeSkill(rexPath, REX_FILES)

      // Act: the same folder through its second path.
      await service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })
      await service.protectFolder({
        path: toAbsolutePath(join(testHome.cursorDir, 'rex')),
        skillName: toSkillName('rex'),
      })

      // Assert
      const status = await checkOne()
      expect(status.scanPaths).toEqual([
        rexPath,
        join(testHome.cursorDir, 'rex'),
      ])
      expect(status.path).toBe(rexPath)
    })
  })

  describe('the check', () => {
    test('shows Needs repair after the write bits come back, and saves no version then', async () => {
      // Arrange
      await protectRex()
      await runShell('chmod u+w "$1/docs"', rexPath)
      await fs.writeFile(join(rexPath, 'SKILL.md'), '# Changed')

      // Act
      const status = await checkOne()

      // Assert
      expect(status.state).toBe('needs-repair')
      expect(status.versions).toHaveLength(1)
    })

    test('never shows Protected without a complete backup', async () => {
      // Arrange
      await protectRex()
      const { id } = await checkOne()
      await fs.rm(join(testHome.storeDir, id, 'versions'), { recursive: true })

      // Act
      const status = await checkOne()

      // Assert
      expect(status.state).toBe('needs-repair')
      expect(status.versions).toEqual([])
    })

    test('shows Needs repair when a folder can no longer be read', async () => {
      // Arrange
      await protectRex()
      await fs.chmod(join(rexPath, 'docs'), 0o000)

      // Act & Assert
      expect((await checkOne()).state).toBe('needs-repair')
    })

    test('shows Missing after an outside delete and keeps the recorded links', async () => {
      // Arrange
      await protectRex()
      await fs.symlink(rexPath, join(testHome.cursorDir, 'rex'))
      await service.checkProtection()

      // Act
      await deleteByForce(rexPath)

      // Assert
      const status = await checkOne()
      expect(status.state).toBe('missing')
      expect(status.path).toBe(rexPath)
      expect(await isGuarded(join(testHome.cursorDir, 'rex'))).toBe(true)
    })

    test('shows Missing when the whole skills folder is gone', async () => {
      // Arrange
      await protectRex()

      // Act
      await deleteByForce(testHome.sourceDir)

      // Assert
      expect((await checkOne()).state).toBe('missing')
    })

    test('keeps the last state when the skills folder cannot be read', async () => {
      // Arrange
      await protectRex()
      await service.checkProtection()

      // Act
      await fs.chmod(testHome.sourceDir, 0o000)

      // Assert
      const status = await checkOne()
      expect(status.state).toBe('protected')
      expect(status.path).toBe(rexPath)
    })

    test('keeps the last state when the entries of the skills folder cannot be opened', async () => {
      // Arrange
      await protectRex()
      await service.checkProtection()

      // Act: the names can be listed, but nothing about them can be read.
      await fs.chmod(testHome.sourceDir, 0o444)

      // Assert
      expect((await checkOne()).state).toBe('protected')
    })

    test('does not take a new folder at the old path for the protected one', async () => {
      // Arrange
      await protectRex()
      await deleteByForce(rexPath)

      // Act
      await writeSkill(rexPath, { 'SKILL.md': '# Another skill' })

      // Assert
      expect((await checkOne()).state).toBe('missing')
      expect(await isGuarded(rexPath)).toBe(false)
    })

    test('is not Protected when no backup works and a new one cannot be saved', async () => {
      // Arrange
      await protectRex()
      const { id, versions } = await checkOne()
      const versionsFolder = join(testHome.storeDir, id, 'versions')
      await fs.rm(join(versionsFolder, versions[0].id, 'files/SKILL.md'))
      const reported = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined)
      await fs.chmod(versionsFolder, 0o500)

      // Act
      const status = await checkOne()

      // Assert
      expect(status.state).toBe('needs-repair')
      expect(status.saveError).toContain('EACCES')
      reported.mockRestore()
    })

    test('a folder named __proto__ gets the rights back that it had', async () => {
      // Arrange
      const privateFolder = join(rexPath, '__proto__')
      await fs.mkdir(privateFolder, { recursive: true })
      await fs.writeFile(join(privateFolder, 'note.md'), 'private')
      await fs.chmod(privateFolder, 0o700)
      await protectRex()
      const { id, versions } = await checkOne()
      await deleteByForce(rexPath)

      // Act
      await service.restoreVersion(id, versions[0].id)

      // Assert
      expect(readMode(privateFolder)).toBe('500')
      await service.unprotectFolder(id)
      expect(readMode(privateFolder)).toBe('700')
    })

    test('keeps showing the state when a version cannot be saved', async () => {
      // Arrange
      await protectRex()
      const { id } = await checkOne()
      await fs.writeFile(join(rexPath, 'SKILL.md'), '# Rex 2')
      const reported = vi.spyOn(console, 'error').mockImplementation(() => {})
      await fs.chmod(join(testHome.storeDir, id, 'versions'), 0o500)

      // Act
      const status = await checkOne()

      // Assert
      expect(status.state).toBe('protected')
      expect(status.versions).toHaveLength(1)
      expect(status.saveError).toContain('EACCES')
      expect(reported).toHaveBeenCalledOnce()
      reported.mockRestore()
    })

    test('lists a damaged record without deleting its backups', async () => {
      // Arrange
      await protectRex()
      const { id } = await checkOne()
      await fs.writeFile(join(testHome.storeDir, id, 'record.json'), '{ "sche')

      // Act
      const result = await service.checkProtection()
      await service.finishInterruptedWork()

      // Assert
      expect(result).toEqual({
        records: [],
        unreadableRecords: [{ id, path: join(testHome.storeDir, id) }],
      })
      expect(
        await fs.readdir(join(testHome.storeDir, id, 'versions')),
      ).toHaveLength(1)
    })

    test('answers with nothing before the first Protect', async () => {
      // Act & Assert
      expect(await service.checkProtection()).toEqual({
        records: [],
        unreadableRecords: [],
      })
      expect(await isGuarded(rexPath)).toBe(false)
    })
  })

  describe('Repair', () => {
    test('closes the folder again, also a new subfolder, and saves the content', async () => {
      // Arrange
      await protectRex()
      await openFolders(rexPath)
      await writeSkill(rexPath, { 'extra/more.md': 'more' })
      const { id } = await checkOne()

      // Act
      await service.repairFolder(id)

      // Assert
      const status = await checkOne()
      expect(status.state).toBe('protected')
      expect(status.versions).toHaveLength(2)
      expect(readMode(join(rexPath, 'extra'))).toBe('555')
    })

    test('says that a missing skill needs Restore', async () => {
      // Arrange
      await protectRex()
      const { id } = await checkOne()
      await deleteByForce(rexPath)

      // Act & Assert
      await expect(service.repairFolder(id)).rejects.toThrow(
        'The folder is missing. Restore it from a backup.',
      )
    })

    test('says which folder cannot be read', async () => {
      // Arrange
      await protectRex()
      const { id } = await checkOne()
      await fs.chmod(testHome.sourceDir, 0o000)

      // Act & Assert
      await expect(service.repairFolder(id)).rejects.toThrow(
        `${testHome.sourceDir} cannot be read.`,
      )
    })
  })

  describe('Unprotect', () => {
    test('gives every folder its own mode back, so the skill can be deleted', async () => {
      // Arrange
      await writeSkill(rexPath, REX_FILES)
      await fs.chmod(join(rexPath, 'docs'), 0o750)
      await service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })

      // Act
      await service.unprotectFolder((await checkOne()).id)

      // Assert
      expect(readMode(rexPath)).toBe('755')
      expect(readMode(join(rexPath, 'docs'))).toBe('750')
      expect((await service.checkProtection()).records).toEqual([])
      expect(await isGuarded(rexPath)).toBe(false)
      expect(await runShell('rm -rf "$1"', rexPath)).toBe(true)
    })

    test('keeps the backups, and a new Protect shows them again', async () => {
      // Arrange
      await protectRex()
      await fs.writeFile(join(rexPath, 'SKILL.md'), '# Rex 2')
      await service.unprotectFolder((await checkOne()).id)

      // Act
      await service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })

      // Assert
      const status = await checkOne()
      expect(status.versions).toHaveLength(2)
      // The content at the last press of Protect is the first version now.
      expect(status.versions.map(({ isFirst }) => isFirst)).toEqual([
        true,
        false,
      ])
    })

    test('deletes the backups 30 days later, not before', async () => {
      // Arrange
      await protectRex()
      await service.unprotectFolder((await checkOne()).id)
      const day = 24 * 60 * 60 * 1000
      const now = Date.now()

      // Act
      vi.useFakeTimers({ toFake: ['Date'], now: now + 29 * day })
      await service.checkProtection()
      const foldersAfter29Days = await fs.readdir(testHome.storeDir)
      vi.setSystemTime(now + 31 * day)
      await service.checkProtection()

      // Assert
      expect(foldersAfter29Days).toHaveLength(1)
      expect(await fs.readdir(testHome.storeDir)).toEqual([])
    })

    test('never drops the backups of a missing skill; Delete backups does', async () => {
      // Arrange
      await protectRex()
      const { id } = await checkOne()
      await deleteByForce(rexPath)

      // Act
      const unprotection = service.unprotectFolder(id)

      // Assert
      await expect(unprotection).rejects.toThrow('The folder is missing.')
      expect(await fs.readdir(testHome.storeDir)).toEqual([id])
      await service.deleteBackups(id)
      expect(await fs.readdir(testHome.storeDir)).toEqual([])
    })
  })

  describe('Delete backups', () => {
    test('refuses while the skill is there', async () => {
      // Arrange
      await protectRex()
      const { id } = await checkOne()

      // Act & Assert
      await expect(service.deleteBackups(id)).rejects.toThrow(
        'The folder is there again. Unprotect it instead.',
      )
    })

    test('refuses while nobody can tell whether the skill is there', async () => {
      // Arrange
      await protectRex()
      const { id } = await checkOne()
      await fs.chmod(testHome.sourceDir, 0o000)

      // Act & Assert
      await expect(service.deleteBackups(id)).rejects.toThrow('cannot be read')
    })

    test('removes a damaged record after the user asked for it', async () => {
      // Arrange
      await protectRex()
      const { id } = await checkOne()
      await fs.writeFile(join(testHome.storeDir, id, 'record.json'), 'broken')

      // Act
      await service.deleteBackups(id)

      // Assert
      expect(await fs.readdir(testHome.storeDir)).toEqual([])
    })

    test('refuses an unknown record, so no other folder can be named', async () => {
      // Act & Assert
      await expect(
        service.deleteBackups(toProtectionRecordId('../../skills')),
      ).rejects.toThrow('This skill is no longer protected.')
    })
  })

  describe('Restore over the current files', () => {
    test('brings an overwritten skill back, and the user can return again', async () => {
      // Arrange
      await protectRex()
      await fs.writeFile(join(rexPath, 'SKILL.md'), '# Overwritten')
      const before = await checkOne()
      const inode = (await fs.stat(rexPath)).ino

      // Act
      await service.restoreVersion(before.id, before.versions[1].id)

      // Assert
      const restored = await checkOne()
      expect(restored.state).toBe('protected')
      expect((await readSkill(rexPath))['SKILL.md']).toBe('# Rex')
      expect((await fs.stat(rexPath)).ino).toBe(inode)
      await service.restoreVersion(restored.id, restored.versions[1].id)
      expect((await readSkill(rexPath))['SKILL.md']).toBe('# Overwritten')
    })

    test('makes the folder equal to the version when files, folders and links changed places', async () => {
      // Arrange
      await writeSkill(rexPath, REX_FILES)
      await fs.symlink('SKILL.md', join(rexPath, 'link.md'))
      await service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })
      const { id, versions } = await checkOne()
      await runShell(
        'cd "$1" && chmod -R u+w . && rm -rf docs link.md scripts/run.sh && echo x > docs && mkdir -p link.md scripts/run.sh/in extra/deep && touch extra/deep/a',
        rexPath,
      )

      // Act
      await service.restoreVersion(id, versions[0].id)

      // Assert
      expect(await readSkill(rexPath)).toEqual({
        'SKILL.md': '# Rex',
        'docs/': 'folder',
        'docs/deep/': 'folder',
        'docs/deep/notes.md': 'notes',
        'link.md': '-> SKILL.md',
        'scripts/': 'folder',
        'scripts/run.sh': 'echo rex',
      })
      expect((await checkOne()).state).toBe('protected')
    })

    test('does not write through a hard link to a file outside the skill', async () => {
      // Arrange
      await protectRex()
      const { id, versions } = await checkOne()
      const outside = join(testHome.home, 'outside.md')
      await fs.writeFile(outside, 'my other file')
      await runShell(
        'chmod u+w "$1" && rm "$1/SKILL.md" && ln "$2" "$1/SKILL.md"',
        rexPath,
        outside,
      )

      // Act
      await service.restoreVersion(id, versions[0].id)

      // Assert
      expect(await fs.readFile(outside, 'utf8')).toBe('my other file')
      expect((await readSkill(rexPath))['SKILL.md']).toBe('# Rex')
    })

    test('works for a skill that lost its SKILL.md and has no card any more', async () => {
      // Arrange
      await protectRex()
      const { id, versions } = await checkOne()
      await runShell('chmod u+w "$1" && rm "$1/SKILL.md"', rexPath)

      // Act
      await service.restoreVersion(id, versions[0].id)

      // Assert
      expect((await readSkill(rexPath))['SKILL.md']).toBe('# Rex')
    })

    test('refuses when the folder became a Git repository, so no history is lost', async () => {
      // Arrange
      await protectRex()
      const { id, versions } = await checkOne()
      await openFolders(rexPath)
      await writeSkill(rexPath, { '.git/HEAD': 'ref' })

      // Act & Assert
      await expect(service.restoreVersion(id, versions[0].id)).rejects.toThrow(
        'This folder holds a .git folder.',
      )
      expect(await fs.readFile(join(rexPath, '.git/HEAD'), 'utf8')).toBe('ref')
    })

    test('refuses a version whose files were changed, before it touches the skill', async () => {
      // Arrange
      await protectRex()
      const { id, versions } = await checkOne()
      await fs.writeFile(
        join(
          testHome.storeDir,
          id,
          'versions',
          versions[0].id,
          'files/SKILL.md',
        ),
        'tampered',
      )

      // Act & Assert
      await expect(service.restoreVersion(id, versions[0].id)).rejects.toThrow(
        'The files of this version changed. Pick another one.',
      )
      expect((await readSkill(rexPath))['SKILL.md']).toBe('# Rex')
    })

    test('refuses a version that is no longer saved', async () => {
      // Arrange
      await protectRex()
      const { id } = await checkOne()

      // Act & Assert
      await expect(
        service.restoreVersion(id, toBackupVersionId('../../elsewhere')),
      ).rejects.toThrow('This version is no longer saved. Pick another one.')
    })
  })

  describe('Restore of a missing skill', () => {
    test('brings back the same files, modes and agent links', async () => {
      // Arrange
      await writeSkill(rexPath, REX_FILES)
      await fs.chmod(join(rexPath, 'docs'), 0o750)
      await fs.symlink(rexPath, join(testHome.cursorDir, 'rex'))
      await fs.symlink(
        '../../.agents/skills/rex',
        join(testHome.claudeDir, 'rex'),
      )
      await service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })
      const { id, versions } = await checkOne()
      await deleteByForce(rexPath)
      await fs.rm(join(testHome.cursorDir, 'rex'))
      await fs.rm(testHome.claudeDir, { recursive: true })

      // Act
      await service.restoreVersion(id, versions[0].id)

      // Assert
      expect((await checkOne()).state).toBe('protected')
      expect(await readSkill(rexPath)).toEqual({
        'SKILL.md': '# Rex',
        'docs/': 'folder',
        'docs/deep/': 'folder',
        'docs/deep/notes.md': 'notes',
        'scripts/': 'folder',
        'scripts/run.sh': 'echo rex',
      })
      expect(readMode(join(rexPath, 'docs'))).toBe('550')
      expect(await fs.readlink(join(testHome.cursorDir, 'rex'))).toBe(rexPath)
      expect(await fs.readlink(join(testHome.claudeDir, 'rex'))).toBe(
        '../../.agents/skills/rex',
      )
    })

    test('creates the skills folder again when it is gone too', async () => {
      // Arrange
      await protectRex()
      const { id, versions } = await checkOne()
      await deleteByForce(join(testHome.home, '.agents'))

      // Act
      await service.restoreVersion(id, versions[0].id)

      // Assert
      expect((await readSkill(rexPath))['SKILL.md']).toBe('# Rex')
      expect((await checkOne()).state).toBe('protected')
    })

    test('does not bring back an agent that the user removed, and keeps what is at a link place now', async () => {
      // Arrange
      await writeSkill(rexPath, REX_FILES)
      await fs.symlink(rexPath, join(testHome.cursorDir, 'rex'))
      await fs.symlink(rexPath, join(testHome.claudeDir, 'rex'))
      await service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })
      const { id, versions } = await checkOne()
      await deleteByForce(rexPath)
      await fs.rm(join(testHome.home, '.cursor'), { recursive: true })
      await fs.rm(join(testHome.claudeDir, 'rex'))
      await writeSkill(join(testHome.claudeDir, 'rex'), {
        'SKILL.md': '# Mine',
      })

      // Act
      await service.restoreVersion(id, versions[0].id)

      // Assert
      await expect(fs.lstat(join(testHome.home, '.cursor'))).rejects.toThrow(
        'ENOENT',
      )
      expect(
        await readSkill(toAbsolutePath(join(testHome.claudeDir, 'rex'))),
      ).toEqual({
        'SKILL.md': '# Mine',
      })
    })

    test('stops when something else is at the path, and Protect continues the backups there', async () => {
      // Arrange
      await protectRex()
      const { id, versions } = await checkOne()
      await deleteByForce(rexPath)
      await writeSkill(rexPath, { 'SKILL.md': '# New Rex' })

      // Act
      const restore = service.restoreVersion(id, versions[0].id)

      // Assert
      await expect(restore).rejects.toThrow(
        `Another folder is at ${rexPath}. Protect that one to go on with these backups, or move it away and restore.`,
      )
      await service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })
      const continued = await checkOne()
      expect(continued.id).toBe(id)
      expect(continued.state).toBe('protected')
      expect(continued.versions).toHaveLength(2)
    })

    test('says when the skills folder cannot be read', async () => {
      // Arrange
      await protectRex()
      const { id, versions } = await checkOne()
      await fs.chmod(testHome.sourceDir, 0o000)

      // Act & Assert
      await expect(service.restoreVersion(id, versions[0].id)).rejects.toThrow(
        'cannot be read',
      )
    })
  })

  describe('a renamed skill', () => {
    test('keeps its backups when a new skill takes the old name', async () => {
      // Arrange
      await protectRex()
      await fs.rename(rexPath, join(testHome.sourceDir, 'rex-two'))
      await writeSkill(rexPath, { 'SKILL.md': '# New Rex' })

      // Act
      await service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })

      // Assert
      const { records } = await service.checkProtection()
      expect(
        records.map(({ path, versions }) => [path, versions.length]).sort(),
      ).toEqual([
        [rexPath, 1],
        [join(testHome.sourceDir, 'rex-two'), 1],
      ])
    })
  })

  describe('the guard of a path', () => {
    test('guards the folder, every link to it, and the place of a missing folder', async () => {
      // Arrange
      await protectRex()
      const linkPath = join(testHome.cursorDir, 'any-name')
      await fs.symlink(rexPath, linkPath)
      const other = await writeSkill(join(testHome.sourceDir, 'other'), {
        'SKILL.md': '# Other',
      })
      const paths = [
        rexPath,
        linkPath,
        other,
        join(testHome.claudeDir, 'gone'),
      ].map(toAbsolutePath)

      // Act
      const whileThere = await service.findProtectedPaths(paths)
      await service.checkProtection()
      await deleteByForce(rexPath)
      const whileMissing = await service.findProtectedPaths(paths)

      // Assert
      expect([...whileThere]).toEqual([rexPath, linkPath])
      expect([...whileMissing]).toEqual([rexPath, linkPath])
    })

    test('does not guard an unrelated link that leads nowhere or in a circle', async () => {
      // Arrange
      await protectRex()
      const dangling = join(testHome.cursorDir, 'dangling')
      const circle = join(testHome.cursorDir, 'circle')
      await fs.symlink('/nowhere/at/all', dangling)
      await fs.symlink(circle, circle)

      // Act & Assert
      expect(await isGuarded(dangling)).toBe(false)
      expect(await isGuarded(circle)).toBe(false)
      expect(await isGuarded(join(testHome.home, 'none/rex'))).toBe(false)
    })

    test('keeps the links of an agent folder that cannot be read right now', async () => {
      // Arrange
      await writeSkill(rexPath, REX_FILES)
      const linkPath = join(testHome.cursorDir, 'rex')
      await fs.symlink(rexPath, linkPath)
      await service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })
      await fs.chmod(testHome.cursorDir, 0o300)
      await service.checkProtection()
      await fs.chmod(testHome.cursorDir, 0o755)
      await deleteByForce(rexPath)

      // Act & Assert
      expect(await isGuarded(linkPath)).toBe(true)
    })

    test('does not allow a delete when the path cannot be read', async () => {
      // Arrange
      await protectRex()
      await fs.chmod(testHome.sourceDir, 0o000)

      // Act & Assert
      await expect(isGuarded(rexPath)).rejects.toThrow('EACCES')
    })

    test('names the skill and the way out when a delete is refused', async () => {
      // Arrange
      await protectRex()

      // Act & Assert
      await expect(service.assertNotProtected(rexPath)).rejects.toMatchObject({
        message: 'rex is protected. Unprotect it first.',
        code: 'EPROTECTED',
      })
      await expect(
        service.assertNotProtected(toAbsolutePath(testHome.cursorDir)),
      ).resolves.toBeUndefined()
    })
  })

  describe('a copy of a protected skill', () => {
    test('is a normal folder that can be changed and deleted', async () => {
      // Arrange
      await protectRex()
      const copy = toAbsolutePath(join(testHome.claudeDir, 'rex'))
      await fs.cp(rexPath, copy, { recursive: true })

      // Act
      await service.openCopiedFolder(rexPath, copy)

      // Assert
      expect(readMode(join(copy, 'docs/deep'))).toBe('755')
      expect(await runShell('rm -rf "$1"', copy)).toBe(true)
    })
  })

  describe('what other programs and moves leave behind', () => {
    test('Restore brings back a link that npx skills remove took before it failed on the folder', async () => {
      // Arrange: the CLI deletes the agent links first, then the folder.
      const linkPath = join(testHome.cursorDir, 'rex')
      await writeSkill(rexPath, REX_FILES)
      await fs.symlink(rexPath, linkPath)
      await service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })
      await fs.rm(linkPath)
      await expect(fs.rm(rexPath, { recursive: true })).rejects.toThrow()
      const { id, versions } = await checkOne()

      // Act
      await deleteByForce(rexPath)
      await service.checkProtection()
      await service.restoreVersion(id, versions[0].id)

      // Assert
      expect(await fs.readlink(linkPath)).toBe(rexPath)
    })

    test('a link the user replaced, or removed after Unprotect, does not come back', async () => {
      // Arrange
      const replaced = toAbsolutePath(join(testHome.cursorDir, 'rex'))
      const removed = join(testHome.claudeDir, 'rex')
      const path = await writeSkill(rexPath, REX_FILES)
      await fs.symlink(rexPath, replaced)
      await fs.symlink(rexPath, removed)
      await service.protectFolder({ path, skillName: toSkillName('rex') })
      await fs.rm(replaced)
      await writeSkill(replaced, { 'SKILL.md': '# Mine' })
      const { id } = await checkOne()
      await service.unprotectFolder(id)
      await fs.rm(removed)
      await service.protectFolder({ path, skillName: toSkillName('rex') })

      // Act
      const { versions } = await checkOne()
      await deleteByForce(rexPath)
      await service.restoreVersion(id, versions[0].id)

      // Assert
      await expect(fs.lstat(removed)).rejects.toThrow('ENOENT')
      expect(await readSkill(replaced)).toEqual({ 'SKILL.md': '# Mine' })
    })

    test('a copy with other inodes at the same place is the protected skill, as after moving to a new Mac', async () => {
      // Arrange
      await protectRex()
      const aside = join(testHome.home, 'aside')
      await fs.cp(testHome.sourceDir, aside, { recursive: true })
      await deleteByForce(testHome.sourceDir)
      await fs.rename(aside, testHome.sourceDir)

      // Act
      const status = await checkOne()

      // Assert
      expect(status.state).toBe('protected')
      expect(await isGuarded(rexPath)).toBe(true)
    })

    test('a link that leads to another skill by now does not wait for the missing one', async () => {
      // Arrange
      const linkPath = join(testHome.cursorDir, 'rex')
      await writeSkill(rexPath, REX_FILES)
      await fs.symlink(rexPath, linkPath)
      await service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })
      const other = await writeSkill(join(testHome.sourceDir, 'other'), {
        'SKILL.md': '# Other',
      })
      await fs.rm(linkPath)
      await fs.symlink(other, linkPath)
      await deleteByForce(rexPath)

      // Act & Assert
      expect((await checkOne()).waitingLinks).toEqual([])
    })

    test('Restore follows the real agent folder when it puts a relative link back', async () => {
      // Arrange: `.cursor/skills` moves deeper, and a link takes its place.
      const linkPath = join(testHome.cursorDir, 'rex')
      await writeSkill(rexPath, REX_FILES)
      await fs.symlink('../../.agents/skills/rex', linkPath)
      await service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })
      const deeper = join(testHome.home, 'dotfiles/cursor/skills')
      await fs.rm(linkPath)
      await fs.mkdir(join(deeper, '..'), { recursive: true })
      await fs.rename(testHome.cursorDir, deeper)
      await fs.symlink(deeper, testHome.cursorDir)
      const { id, versions } = await checkOne()

      // Act
      await service.restoreVersion(id, versions[0].id)

      // Assert
      expect(await fs.realpath(linkPath)).toBe(rexPath)
    })

    test('a copy that was edited since the last check goes on with its backups after Protect', async () => {
      // Arrange
      const path = await writeSkill(rexPath, REX_FILES)
      await service.protectFolder({ path, skillName: toSkillName('rex') })
      const { id } = await checkOne()
      await deleteByForce(rexPath)
      await writeSkill(rexPath, { ...REX_FILES, 'SKILL.md': '# Edited' })
      expect((await checkOne()).state).toBe('missing')

      // Act
      await service.protectFolder({ path, skillName: toSkillName('rex') })

      // Assert
      const status = await checkOne()
      expect(status.id).toBe(id)
      expect(status.state).toBe('protected')
      expect(status.versions).toHaveLength(2)
    })

    test('a link to a missing skill stays guarded when the whole skills folder is gone', async () => {
      // Arrange
      await protectRex()
      await deleteByForce(testHome.sourceDir)
      const linkPath = join(testHome.cursorDir, 'rex')
      await fs.symlink(rexPath, linkPath)

      // Act & Assert
      expect(await isGuarded(linkPath)).toBe(true)
    })

    test('another skill that happens to be read-only at the place of a missing one stays another skill', async () => {
      // Arrange: a copy from a read-only store has no write bits either.
      await protectRex()
      await deleteByForce(rexPath)
      await writeSkill(rexPath, { 'SKILL.md': '# Another skill' })
      await fs.chmod(rexPath, 0o555)

      // Act & Assert
      expect((await checkOne()).state).toBe('missing')
      expect((await checkOne()).versions).toHaveLength(1)
    })

    test('a link that was made after the last check waits for the missing skill too', async () => {
      // Arrange
      await protectRex()
      const linkPath = join(testHome.cursorDir, 'rex')
      const otherLink = join(testHome.cursorDir, 'other')
      await fs.symlink(rexPath, linkPath)
      await fs.symlink(join(testHome.sourceDir, 'other'), otherLink)
      await deleteByForce(rexPath)

      // Act & Assert
      const linkToLink = join(testHome.claudeDir, 'rex')
      await fs.symlink(linkPath, linkToLink)
      expect(await isGuarded(linkPath)).toBe(true)
      expect(await isGuarded(linkToLink)).toBe(true)
      expect(await isGuarded(otherLink)).toBe(false)
      // macOS finds `Rex` under `rex`, so a link to it waits as well.
      const otherCase = join(testHome.cursorDir, 'Upper')
      await fs.symlink(join(testHome.sourceDir, 'REX'), otherCase)
      expect(await isGuarded(otherCase)).toBe(true)
      // `alias/..` is the folder above the place that `alias` leads to.
      const deep = join(testHome.sourceDir, 'deep')
      const alias = join(testHome.cursorDir, 'alias')
      const throughAlias = join(testHome.cursorDir, 'through-alias')
      await fs.mkdir(deep)
      await fs.symlink(deep, alias)
      await fs.symlink('alias/../rex', throughAlias)
      expect(await isGuarded(throughAlias)).toBe(true)
      const toFolderBehindLink = join(testHome.cursorDir, 'behind')
      await fs.symlink(`${linkPath}/.`, toFolderBehindLink)
      expect(await isGuarded(toFolderBehindLink)).toBe(true)
    })

    // protects=no cleanup removes a link that Restore would make work again; fails_when=only links to the folder itself wait, so a link to a skill inside of it is offered; no_claim=links that were removed before, no record has them
    test('a link into a missing skill waits for it, and only while the skill is missing', async () => {
      // Arrange
      await protectRex()
      const intoSkill = join(testHome.cursorDir, 'nested')
      const intoNeighbour = join(testHome.cursorDir, 'neighbour')
      await fs.symlink(join(rexPath, 'skills', 'nested'), intoSkill)
      await fs.symlink(`${rexPath}-old/skills/nested`, intoNeighbour)

      // Act
      const whileThere = await isGuarded(intoSkill)
      await deleteByForce(rexPath)
      const whileMissing = await isGuarded(intoSkill)

      // Assert: the skill has no such folder, so its link is dead while rex is there.
      expect(whileThere).toBe(false)
      expect(whileMissing).toBe(true)
      expect(await isGuarded(intoNeighbour)).toBe(false)
    })

    test('a link waits for a missing skill also when it goes there through other links', async () => {
      // Arrange: `.claude/skills/rex` leads to rex, and `alias` to the folder of rex.
      await protectRex()
      const alias = join(testHome.home, 'alias')
      const throughSkillLink = join(testHome.claudeDir, 'nested')
      const throughAlias = join(testHome.cursorDir, 'nested')
      await fs.symlink(rexPath, join(testHome.claudeDir, 'rex'))
      await fs.symlink('rex/skills/nested', throughSkillLink)
      await fs.symlink(testHome.sourceDir, alias)
      await fs.symlink(join(alias, 'rex', 'skills', 'nested'), throughAlias)
      await deleteByForce(rexPath)

      // Act & Assert
      expect(await isGuarded(throughSkillLink)).toBe(true)
      expect(await isGuarded(throughAlias)).toBe(true)
    })

    // protects=a link that stays dead can be cleaned while nothing is missing; fails_when=the skill counts as missing because its skills folder has another path now; no_claim=links to the skill itself, the test about the moved folder has them
    test('a dead link into a skill whose skills folder moved does not wait', async () => {
      // Arrange
      const before = join(testHome.home, 'before')
      const after = join(testHome.home, 'after')
      await fs.rename(testHome.sourceDir, before)
      await fs.symlink(before, testHome.sourceDir)
      await protectRex()
      await fs.rename(before, after)
      await fs.rm(testHome.sourceDir)
      await fs.symlink(after, testHome.sourceDir)
      const linkPath = join(testHome.cursorDir, 'nested')
      await fs.symlink(join(rexPath, 'skills', 'nested'), linkPath)

      // Act & Assert
      expect(await isGuarded(linkPath)).toBe(false)
    })

    // protects=Restore brings back the skills folder too, so every way to write a link through it works again; fails_when=a `..` behind the missing folder makes the link look unrelated; no_claim=a link through a folder that never comes back, it waits too
    test.each([
      '../../.agents/skills/rex',
      '../../.agents/skills/../skills/rex',
      '../../.agents/skills/rex/../rex/docs',
    ])(
      'the link %s waits also when the whole skills folder is gone',
      async (target) => {
        // Arrange
        await protectRex()
        const linkPath = join(testHome.cursorDir, 'rex')
        await fs.symlink(target, linkPath)
        await deleteByForce(testHome.sourceDir)

        // Act & Assert
        expect(await isGuarded(linkPath)).toBe(true)
      },
    )

    test('links that go round in a circle never stop a clean-up', async () => {
      // Arrange
      await protectRex()
      const one = join(testHome.cursorDir, 'one')
      const two = join(testHome.cursorDir, 'two')
      const through = join(testHome.cursorDir, 'through')
      await fs.symlink(two, one)
      await fs.symlink(one, two)
      await fs.symlink(join(one, 'rex'), through)
      const deepThrough = join(testHome.cursorDir, 'deep-through')
      await fs.symlink(join(one, 'skills', 'nested'), deepThrough)

      // Act & Assert
      expect(await isGuarded(one)).toBe(false)
      expect(await isGuarded(through)).toBe(false)
      expect(await isGuarded(deepThrough)).toBe(false)
    })

    test('the guard follows a skills folder that moved, before any check has seen it', async () => {
      // Arrange
      await protectRex()
      const moved = join(testHome.home, 'dotfiles')
      await fs.rename(testHome.sourceDir, moved)
      await fs.symlink(moved, testHome.sourceDir)
      const linkPath = join(testHome.cursorDir, 'rex')
      await fs.symlink(rexPath, linkPath)

      // Act & Assert
      expect(await isGuarded(rexPath)).toBe(true)
      expect(await isGuarded(linkPath)).toBe(true)
      await deleteByForce(join(moved, 'rex'))
      expect(await isGuarded(linkPath)).toBe(true)
    })

    test('a broken link in another skills folder is not guarded while the skill is where it was', async () => {
      // Arrange: the shared folder leads to another one now, and the skill stayed behind.
      const oldFolder = join(testHome.home, 'dotfiles-old')
      const newFolder = join(testHome.home, 'dotfiles-new')
      await fs.rename(testHome.sourceDir, oldFolder)
      await fs.symlink(oldFolder, testHome.sourceDir)
      await protectRex()
      await fs.mkdir(newFolder)
      await fs.rm(testHome.sourceDir)
      await fs.symlink(newFolder, testHome.sourceDir)
      const linkPath = join(testHome.cursorDir, 'rex')
      await fs.symlink(join(newFolder, 'rex'), linkPath)

      // Act & Assert
      expect(await isGuarded(linkPath)).toBe(false)
    })

    test('a copy becomes a normal folder also when its source is gone by then', async () => {
      // Arrange
      await protectRex()
      const copy = toAbsolutePath(join(testHome.cursorDir, 'rex'))
      await fs.cp(rexPath, copy, { recursive: true })
      await deleteByForce(rexPath)

      // Act
      await service.openCopiedFolder(rexPath, copy)

      // Assert
      expect(readMode(join(copy, 'docs'))).toBe('755')
    })

    test('a copy for another agent keeps the rights that the user took away since', async () => {
      // Arrange
      await protectRex()
      await fs.chmod(join(rexPath, 'docs'), 0o700)
      const copy = toAbsolutePath(join(testHome.cursorDir, 'rex'))
      await fs.cp(rexPath, copy, { recursive: true })

      // Act
      await service.openCopiedFolder(rexPath, copy)

      // Assert
      expect(readMode(join(copy, 'docs'))).toBe('700')
      expect(readMode(copy)).toBe('755')
    })

    test('a link stops a delete while nobody can tell where it leads', async () => {
      // Arrange
      await protectRex()
      const locked = join(testHome.home, 'locked')
      await fs.mkdir(locked)
      await fs.symlink(rexPath, join(locked, 'rex'))
      const linkPath = toAbsolutePath(join(testHome.cursorDir, 'rex'))
      await fs.symlink(join(locked, 'rex'), linkPath)
      await deleteByForce(rexPath)
      await fs.chmod(locked, 0o000)

      // Act & Assert
      await expect(service.assertNotProtected(linkPath)).rejects.toThrow(
        'EACCES',
      )
    })

    test('Restore never links an agent to the skill that took the old name', async () => {
      // Arrange
      const linkPath = join(testHome.cursorDir, 'rex')
      await writeSkill(rexPath, REX_FILES)
      await fs.symlink(rexPath, linkPath)
      await service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })
      const renamed = join(testHome.sourceDir, 'rex-two')
      await fs.rm(linkPath)
      await fs.rename(rexPath, renamed)
      await writeSkill(rexPath, { 'SKILL.md': '# Another skill' })
      const { id, versions } = await checkOne()

      // Act
      await service.restoreVersion(id, versions[0].id)

      // Assert
      expect(await fs.realpath(linkPath)).toBe(renamed)
    })

    test('names the real place when the skills folder leads to another one now, so no other card looks protected', async () => {
      // Arrange
      const oldFolder = join(testHome.home, 'dotfiles-old')
      const newFolder = join(testHome.home, 'dotfiles-new')
      await fs.rename(testHome.sourceDir, oldFolder)
      await fs.symlink(oldFolder, testHome.sourceDir)
      await protectRex()
      await writeSkill(join(newFolder, 'rex'), {
        'SKILL.md': '# Another skill',
      })
      await fs.rm(testHome.sourceDir)
      await fs.symlink(newFolder, testHome.sourceDir)

      // Act
      const status = await checkOne()

      // Assert
      expect(status.state).toBe('protected')
      expect(status.scanPaths).toEqual([join(oldFolder, 'rex')])
      expect(await isGuarded(rexPath)).toBe(false)
      // Also when its backups cannot be read.
      const versionsFolder = join(testHome.storeDir, status.id, 'versions')
      await fs.chmod(versionsFolder, 0o000)
      expect((await checkOne()).scanPaths).toEqual([join(oldFolder, 'rex')])
    })

    test('a copy that can be changed again needs repair, and Protect goes on with its backups', async () => {
      // Arrange
      await protectRex()
      const { id } = await checkOne()
      await deleteByForce(rexPath)
      const path = await writeSkill(rexPath, REX_FILES)

      // Act
      const before = await checkOne()
      await deleteByForce(rexPath)
      await writeSkill(rexPath, REX_FILES)
      await service.protectFolder({ path, skillName: toSkillName('rex') })

      // Assert
      expect(before.state).toBe('needs-repair')
      const after = await checkOne()
      expect(after.id).toBe(id)
      expect(after.state).toBe('protected')
    })

    test('a renamed and then deleted skill does not take the protected one that got its old name', async () => {
      // Arrange
      await protectRex()
      const renamed = join(testHome.sourceDir, 'rex-two')
      await fs.rename(rexPath, renamed)
      const path = await writeSkill(rexPath, { 'SKILL.md': '# New Rex' })
      await service.protectFolder({ path, skillName: toSkillName('new-rex') })

      // Act: no check saw the new name before the folder went.
      await deleteByForce(renamed)

      // Assert
      const { records } = await service.checkProtection()
      expect(
        records.map(({ skillName, state }) => [skillName, state]).sort(),
      ).toEqual([
        ['new-rex', 'protected'],
        ['rex', 'missing'],
      ])
    })

    test('Restore goes to the folder that is scanned now, not to where a link used to lead', async () => {
      // Arrange
      const oldFolder = join(testHome.home, 'dotfiles-old')
      const newFolder = join(testHome.home, 'dotfiles-new')
      await fs.rename(testHome.sourceDir, oldFolder)
      await fs.symlink(oldFolder, testHome.sourceDir)
      await protectRex()
      const { id, versions } = await checkOne()
      await deleteByForce(oldFolder)
      await fs.mkdir(newFolder)
      await fs.rm(testHome.sourceDir)
      await fs.symlink(newFolder, testHome.sourceDir)

      // Act
      await service.restoreVersion(id, versions[0].id)

      // Assert
      expect((await readSkill(rexPath))['SKILL.md']).toBe('# Rex')
      await expect(fs.lstat(oldFolder)).rejects.toThrow('ENOENT')
      expect((await checkOne()).state).toBe('protected')
    })

    test('a name that only changed its case is followed', async () => {
      // Arrange
      await protectRex()
      const { id } = await checkOne()
      await service.unprotectFolder(id)
      await fs.rename(rexPath, join(testHome.sourceDir, 'step'))
      await fs.rename(
        join(testHome.sourceDir, 'step'),
        join(testHome.sourceDir, 'Rex'),
      )
      await service.protectFolder({
        path: toAbsolutePath(join(testHome.sourceDir, 'Rex')),
        skillName: toSkillName('rex'),
      })

      // Act & Assert
      expect((await checkOne()).path).toBe(join(testHome.sourceDir, 'Rex'))
    })
  })

  describe('a skill that changed far from what Protect left', () => {
    test.each([
      // What the user took from other accounts stays taken. The owner can read again.
      ['Repair', '500'],
      ['Restore', '500'],
      ['Unprotect', '700'],
    ])(
      '%s works after someone took every right from a folder in it',
      async (action, mode) => {
        // Arrange
        await protectRex()
        const { id, versions } = await checkOne()
        await fs.chmod(join(rexPath, 'docs'), 0o000)
        expect((await checkOne()).state).toBe('needs-repair')

        // Act
        if (action === 'Repair') await service.repairFolder(id)
        if (action === 'Restore') {
          await service.restoreVersion(id, versions[0].id)
        }
        if (action === 'Unprotect') await service.unprotectFolder(id)

        // Assert
        expect(readMode(join(rexPath, 'docs'))).toBe(mode)
        expect((await readSkill(rexPath))['SKILL.md']).toBe('# Rex')
      },
    )

    test('a file that grew past the limit is not copied at every check, and Restore still brings the skill back', async () => {
      // Arrange
      await protectRex()
      await fs.truncate(join(rexPath, 'SKILL.md'), 11 * 1024 * 1024)
      const reported = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined)

      // Act
      const { id, state, versions, saveError } = await checkOne()

      // Assert
      expect(state).toBe('protected')
      expect(versions).toHaveLength(1)
      expect(saveError).toBe(
        'This folder is larger than 10 MB, the limit for backups.',
      )
      reported.mockRestore()
      await service.restoreVersion(id, versions[0].id)
      expect((await readSkill(rexPath))['SKILL.md']).toBe('# Rex')
    })

    test('Unprotect keeps a folder mode that the user made stricter after a Restore was stopped', async () => {
      // Arrange
      await protectRex()
      const { id, versions } = await checkOne()
      const recordPath = join(testHome.storeDir, id, 'record.json')
      const record = JSON.parse(await fs.readFile(recordPath, 'utf8'))
      await fs.writeFile(
        recordPath,
        JSON.stringify({ ...record, unfinishedRestore: versions[0].id }),
      )
      await fs.chmod(join(rexPath, 'docs'), 0o700)

      // Act
      await service.unprotectFolder(id)

      // Assert
      expect(readMode(join(rexPath, 'docs'))).toBe('700')
    })

    test('Restore opens no folder wider than it was when the version was saved', async () => {
      // Arrange: a private folder, opened up after its secret was gone.
      await writeSkill(rexPath, {
        'SKILL.md': '# Rex',
        'private/token.txt': 'secret',
      })
      const path = toAbsolutePath(rexPath)
      const skillName = toSkillName('rex')
      await fs.chmod(join(rexPath, 'private'), 0o700)
      await service.protectFolder({ path, skillName })
      const { id, versions } = await checkOne()
      await service.unprotectFolder(id)
      await fs.writeFile(join(rexPath, 'private/token.txt'), '')
      await fs.chmod(join(rexPath, 'private'), 0o755)
      await service.protectFolder({ path, skillName })
      expect(readMode(join(rexPath, 'private'))).toBe('555')

      // Act
      await service.restoreVersion(id, versions[0].id)

      // Assert
      expect(readMode(join(rexPath, 'private'))).toBe('500')
      await service.unprotectFolder(id)
      expect(readMode(join(rexPath, 'private'))).toBe('700')
      expect(readMode(rexPath)).toBe('755')
    })

    test('a right that the user takes from other accounts stays taken after Restore', async () => {
      // Arrange
      await protectRex()
      await fs.chmod(join(rexPath, 'docs'), 0o500)
      await fs.writeFile(join(rexPath, 'docs/deep/notes.md'), 'private now')
      const { id, state, versions } = await checkOne()
      expect(state).toBe('protected')
      await deleteByForce(rexPath)

      // Act
      await service.restoreVersion(id, versions[0].id)

      // Assert
      expect(readMode(join(rexPath, 'docs'))).toBe('500')
      await service.unprotectFolder(id)
      expect(readMode(join(rexPath, 'docs'))).toBe('700')
    })

    test('Unprotect keeps the mode that the user gave a folder while it was protected', async () => {
      // Arrange
      await protectRex()
      const { id } = await checkOne()
      await fs.chmod(join(rexPath, 'docs'), 0o700)

      // Act
      await service.unprotectFolder(id)

      // Assert
      expect(readMode(join(rexPath, 'docs'))).toBe('700')
      expect(readMode(rexPath)).toBe('755')
    })

    test('a version keeps the narrowest folder mode it was saved with', async () => {
      // Arrange: the same content, first in a private folder and then in an open one.
      const path = await writeSkill(rexPath, REX_FILES)
      const skillName = toSkillName('rex')
      await fs.chmod(join(rexPath, 'docs'), 0o700)
      await service.protectFolder({ path, skillName })
      const { id } = await checkOne()
      await service.unprotectFolder(id)
      await fs.chmod(join(rexPath, 'docs'), 0o755)
      await service.protectFolder({ path, skillName })
      const { versions } = await checkOne()
      expect(versions).toHaveLength(1)

      // Act
      await service.restoreVersion(id, versions[0].id)

      // Assert
      expect(readMode(join(rexPath, 'docs'))).toBe('500')
    })

    test('asks for another version when the picked one was damaged after a Restore was stopped', async () => {
      // Arrange
      await protectRex()
      await fs.writeFile(join(rexPath, 'SKILL.md'), 'second')
      const { id, versions } = await checkOne()
      const [newest, picked] = versions
      const recordPath = join(testHome.storeDir, id, 'record.json')
      const record = JSON.parse(await fs.readFile(recordPath, 'utf8'))
      await fs.writeFile(
        recordPath,
        JSON.stringify({ ...record, unfinishedRestore: picked.id }),
      )
      await fs.writeFile(
        join(testHome.storeDir, id, 'versions', picked.id, 'files/SKILL.md'),
        'damaged',
      )

      // Act & Assert
      const reason =
        'The restore did not finish, and its version was damaged since. Pick another version and restore it first.'
      await expect(service.repairFolder(id)).rejects.toThrow(reason)
      await expect(service.unprotectFolder(id)).rejects.toThrow(reason)
      await service.restoreVersion(id, newest.id)
      expect((await checkOne()).state).toBe('protected')
      expect((await readSkill(rexPath))['SKILL.md']).toBe('second')
    })

    test('a missing skill names the links that wait for it, and no link that is gone', async () => {
      // Arrange
      const waiting = join(testHome.cursorDir, 'rex')
      const gone = join(testHome.claudeDir, 'rex')
      await writeSkill(rexPath, REX_FILES)
      await fs.symlink(rexPath, waiting)
      await fs.symlink(rexPath, gone)
      await service.protectFolder({
        path: toAbsolutePath(rexPath),
        skillName: toSkillName('rex'),
      })
      expect((await checkOne()).waitingLinks).toEqual([])
      await fs.rm(gone)
      await deleteByForce(rexPath)

      // Act & Assert
      expect((await checkOne()).waitingLinks).toEqual([waiting])
    })
  })

  describe('doubt about the records', () => {
    test('a damaged record keeps the skill it may be about, and says which backups to delete', async () => {
      // Arrange
      await protectRex()
      const { id } = await checkOne()
      const open = await writeSkill(join(testHome.sourceDir, 'open'), {
        'SKILL.md': '# Open',
      })
      const linkPath = toAbsolutePath(join(testHome.cursorDir, 'rex'))
      await fs.symlink(rexPath, linkPath)
      await fs.writeFile(join(testHome.storeDir, id, 'record.json'), 'broken')

      // Act
      const guarded = await service.findProtectedPaths([
        rexPath,
        linkPath,
        open,
      ])

      // Assert
      expect([...guarded]).toEqual([rexPath, linkPath])
      await expect(service.assertNotProtected(rexPath)).rejects.toThrow(
        `rex may be protected, but the backup record ${id} is damaged. Delete those backups first.`,
      )
    })

    test('a record that cannot be read right now stops a delete instead of looking damaged', async () => {
      // Arrange
      await protectRex()
      const { id } = await checkOne()
      await fs.chmod(join(testHome.storeDir, id, 'record.json'), 0o000)

      // Act & Assert
      await expect(service.assertNotProtected(rexPath)).rejects.toThrow(
        'EACCES',
      )
      await expect(service.checkProtection()).rejects.toThrow('EACCES')
    })

    test('backups that cannot be read do not hide the other skills', async () => {
      // Arrange
      await protectRex()
      const { id } = await checkOne()
      const other = await writeSkill(join(testHome.sourceDir, 'other'), {
        'SKILL.md': '# Other',
      })
      await service.protectFolder({
        path: other,
        skillName: toSkillName('other'),
      })
      await service.checkProtection()
      await fs.chmod(join(testHome.storeDir, id, 'versions'), 0o000)

      // Act
      const { records } = await service.checkProtection()

      // Assert
      const [otherStatus, rexStatus] = records
      expect(otherStatus.state).toBe('protected')
      expect(otherStatus.saveError).toBeUndefined()
      expect(rexStatus.path).toBe(rexPath)
      expect(rexStatus.saveError).toContain('EACCES')
    })

    test('a version that cannot be read right now is reported and not dropped', async () => {
      // Arrange
      await protectRex()
      const { id, versions } = await checkOne()
      await fs.chmod(
        join(testHome.storeDir, id, 'versions', versions[0].id, 'version.json'),
        0o000,
      )

      // Act
      const status = await checkOne()

      // Assert
      expect(status.state).toBe('protected')
      expect(status.saveError).toContain('EACCES')
    })

    test('the clean-up at launch goes on after a record that cannot be read, and never stops the launch', async () => {
      // Arrange
      const reported = vi
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined)
      await protectRex()
      const other = await writeSkill(join(testHome.sourceDir, 'zoo'), {
        'SKILL.md': '# Zoo',
      })
      await service.protectFolder({
        path: other,
        skillName: toSkillName('zoo'),
      })
      const { records } = await service.checkProtection()
      const [rexId, zooId] = ['rex', 'zoo'].map(
        (name) => records.find(({ skillName }) => skillName === name)?.id ?? '',
      )
      const leftover = join(
        testHome.storeDir,
        zooId,
        'versions/.unfinished-1-aaaaaaaa',
      )
      await fs.mkdir(leftover)
      await fs.chmod(join(testHome.storeDir, rexId, 'versions'), 0o000)

      // Act
      await service.finishInterruptedWork()

      // Assert
      await expect(fs.lstat(leftover)).rejects.toThrow('ENOENT')
      expect(reported).toHaveBeenCalledOnce()
      await fs.chmod(testHome.storeDir, 0o000)
      await expect(service.finishInterruptedWork()).resolves.toBeUndefined()
      expect(reported).toHaveBeenCalledTimes(2)
      reported.mockRestore()
    })

    test('Repair protects what is there when no backup works any more, and deletes none', async () => {
      // Arrange
      await protectRex()
      const { id, versions } = await checkOne()
      const versionFolder = join(
        testHome.storeDir,
        id,
        'versions',
        versions[0].id,
      )
      await fs.writeFile(join(versionFolder, 'files/SKILL.md'), 'damaged')
      const recordPath = join(testHome.storeDir, id, 'record.json')
      const record = JSON.parse(await fs.readFile(recordPath, 'utf8'))
      await fs.writeFile(
        recordPath,
        JSON.stringify({ ...record, unfinishedRestore: versions[0].id }),
      )
      await fs.writeFile(join(rexPath, 'SKILL.md'), 'what is left')

      // Act
      await service.repairFolder(id)

      // Assert
      const status = await checkOne()
      expect(status.state).toBe('protected')
      expect(status.versions).toHaveLength(2)
      expect((await readSkill(rexPath))['SKILL.md']).toBe('what is left')
      expect(
        await fs.readFile(join(versionFolder, 'files/SKILL.md'), 'utf8'),
      ).toBe('damaged')
    })

    test('names the way out for a missing skill, where Unprotect would delete the only copy', async () => {
      // Arrange
      await protectRex()
      await deleteByForce(rexPath)

      // Act & Assert
      await expect(service.assertNotProtected(rexPath)).rejects.toThrow(
        'rex is protected, but its folder is missing. Restore it, or delete its backups first.',
      )
    })

    test('a path with .. in it is guarded like the plain one', async () => {
      // Arrange
      await protectRex()

      // Act & Assert
      expect(await isGuarded(`${testHome.sourceDir}/gone/../rex`)).toBe(true)
    })
  })

  describe.runIf(process.platform === 'darwin')(
    'an access control list that lets the user write',
    () => {
      /** What `Read & Write` in Finder's Sharing & Permissions grants. */
      const READ_AND_WRITE = 'add_file,add_subdirectory,delete_child'

      test('is refused, because the folder could still be deleted, and never shown as Protected', async () => {
        // Arrange
        const path = await writeSkill(rexPath, REX_FILES)
        const allowWriting = `chmod +a "$(id -un) allow ${READ_AND_WRITE}" "$1"`
        await runShell(allowWriting, rexPath)

        // Act
        const protection = service.protectFolder({
          path,
          skillName: toSkillName('rex'),
        })

        // Assert
        await expect(protection).rejects.toThrow(
          'An access control list (ACL) still allows changes in this folder.',
        )
        expect((await service.checkProtection()).records).toEqual([])
        await runShell('chmod -N "$1"', rexPath)
        await service.protectFolder({ path, skillName: toSkillName('rex') })
        await runShell(allowWriting, rexPath)
        expect((await checkOne()).state).toBe('needs-repair')
      })
    },
  )

  describe('Protect without an open backup folder', () => {
    test('changes nothing', async () => {
      // Arrange
      openRecordStore(null)
      const path = await writeSkill(rexPath, REX_FILES)

      // Act
      const protection = service.protectFolder({
        path,
        skillName: toSkillName('rex'),
      })

      // Assert
      await expect(protection).rejects.toThrow(
        'The backup folder is not open yet.',
      )
      await service.finishInterruptedWork()
      expect(readMode(rexPath)).toBe('755')
    })
  })
})
