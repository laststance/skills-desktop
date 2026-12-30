import * as fs from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { toAbsolutePath } from '@/shared/types'

import {
  createProtectionTestHome,
  isRoot,
  readSkill,
  removeTestHome,
  resetTestHome,
  writeSkill,
} from './protectionTestHome'

const testHome = createProtectionTestHome('skills-backups-')

// Every call still reaches the disk; single tests replace one function.
vi.mock('node:fs/promises', { spy: true })

vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof NodeOs>()),
  homedir: () => testHome.home,
}))

const {
  applyVersionLimit,
  getVersionFilesPath,
  inspectVersion,
  listVersions,
  removeUnfinishedVersions,
  saveVersion,
} = await import('./backupVersions')

const skill = toAbsolutePath(join(testHome.sourceDir, 'rex'))
const recordFolder = toAbsolutePath(join(testHome.storeDir, 'rex-00000000'))

/** Folder modes as the record of the skill has them. */
const MODES = { '': 0o755 }

/** Save the skill with this text in its SKILL.md. */
async function saveText(text: string): Promise<void> {
  await writeSkill(skill, { 'SKILL.md': text })
  await saveVersion(recordFolder, skill, { folderModes: MODES })
}

/** Text of SKILL.md in every saved version, newest first. */
async function readSavedTexts(): Promise<string[]> {
  const texts: string[] = []
  for (const { id } of await listVersions(recordFolder)) {
    const files = await readSkill(getVersionFilesPath(recordFolder, id))
    texts.push(files['SKILL.md'])
  }
  return texts
}

describe('backups of a protected skill', () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    // Puts the real disk calls back; a restore alone leaves replaced ones in place.
    vi.resetAllMocks()
    await resetTestHome(testHome)
    await fs.mkdir(recordFolder, { recursive: true })
  })
  afterAll(async () => {
    await removeTestHome(testHome)
  })

  test('keeps the first version and the 5 newest different ones', async () => {
    // Arrange
    for (const text of ['first', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) {
      await saveText(text)
    }

    // Act
    const kept = await applyVersionLimit(recordFolder)

    // Assert
    expect(await readSavedTexts()).toEqual(['h', 'g', 'f', 'e', 'd', 'first'])
    expect(kept.map(({ isFirst }) => isFirst)).toEqual([
      false,
      false,
      false,
      false,
      false,
      true,
    ])
  })

  test('drops nothing until the limit is applied, so a chosen old version stays during Restore', async () => {
    // Act
    for (const text of ['first', 'b', 'c', 'd', 'e', 'f', 'g']) {
      await saveText(text)
    }

    // Assert
    expect(await readSavedTexts()).toHaveLength(7)
  })

  test('saves nothing when nothing changed', async () => {
    // Act
    await saveText('first')
    await saveText('first')

    // Assert
    expect(await readSavedTexts()).toEqual(['first'])
  })

  test('moves an older version to the top when its content comes back', async () => {
    // Arrange
    await saveText('first')
    await saveText('b')

    // Act
    await saveText('first')

    // Assert
    expect(await readSavedTexts()).toEqual(['first', 'b'])
    expect((await listVersions(recordFolder))[0].isFirst).toBe(true)
  })

  test('keeps the order of the saves when the clock was set back', async () => {
    // Arrange
    await saveText('first')
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2020-01-01T00:00:00Z'))

    // Act
    await saveText('saved after the clock change')

    // Assert
    expect(await readSavedTexts()).toEqual([
      'saved after the clock change',
      'first',
    ])
  })

  test('sees a changed executable bit as a new version, but not a Finder file', async () => {
    // Arrange
    await writeSkill(skill, { 'SKILL.md': '# Rex', 'run.sh': 'echo' })
    await saveVersion(recordFolder, skill, { folderModes: MODES })

    // Act
    await fs.writeFile(join(skill, '.DS_Store'), 'Finder')
    await saveVersion(recordFolder, skill, { folderModes: MODES })
    const afterFinder = (await listVersions(recordFolder)).length
    await fs.chmod(join(skill, 'run.sh'), 0o755)
    await saveVersion(recordFolder, skill, { folderModes: MODES })

    // Assert
    expect(afterFinder).toBe(1)
    expect(await listVersions(recordFolder)).toHaveLength(2)
  })

  test('saves a skill that has its own version.json and a link', async () => {
    // Arrange
    await writeSkill(skill, { 'SKILL.md': '# Rex', 'version.json': '{"v":1}' })
    await fs.symlink('SKILL.md', join(skill, 'README.md'))

    // Act
    await saveVersion(recordFolder, skill, { folderModes: MODES })

    // Assert
    const [version] = await listVersions(recordFolder)
    expect(
      await readSkill(getVersionFilesPath(recordFolder, version.id)),
    ).toEqual({
      'README.md': '-> SKILL.md',
      'SKILL.md': '# Rex',
      'version.json': '{"v":1}',
    })
  })

  test('gives up and leaves nothing behind when the skill changes during every copy', async () => {
    // Arrange
    await writeSkill(skill, { 'SKILL.md': '# Rex' })
    let edits = 0
    vi.mocked(fs.copyFile).mockImplementation(async (from, to) => {
      await fs.writeFile(to, await fs.readFile(from))
      edits += 1
      await fs.writeFile(join(skill, 'SKILL.md'), `edit ${edits}`)
    })

    // Act
    const isSaved = await saveVersion(recordFolder, skill, {
      folderModes: MODES,
    })

    // Assert
    expect(isSaved).toBe(false)
    expect(edits).toBe(3)
    expect(await fs.readdir(join(recordFolder, 'versions'))).toEqual([])
  })

  test('tries again when a file vanished during the copy', async () => {
    // Arrange
    await writeSkill(skill, { 'SKILL.md': '# Rex', 'temp.md': 'temp' })
    vi.mocked(fs.copyFile).mockImplementationOnce(async (from, to) => {
      await fs.rm(join(skill, 'temp.md'))
      await fs.writeFile(to, await fs.readFile(from))
    })

    // Act
    const isSaved = await saveVersion(recordFolder, skill, {
      folderModes: MODES,
    })

    // Assert
    expect(isSaved).toBe(true)
    const [version] = await listVersions(recordFolder)
    expect(
      await readSkill(getVersionFilesPath(recordFolder, version.id)),
    ).toEqual({ 'SKILL.md': '# Rex' })
  })

  test('copies again when the saved files of the current content are damaged', async () => {
    // Arrange
    await saveText('first')
    const [damaged] = await listVersions(recordFolder)
    await fs.writeFile(
      join(getVersionFilesPath(recordFolder, damaged.id), 'SKILL.md'),
      'damaged',
    )

    // Act
    await saveText('first')

    // Assert
    const [version] = await listVersions(recordFolder)
    expect(await readSavedTexts()).toEqual(['first'])
    expect(version.id).not.toBe(damaged.id)
    expect(version.isFirst).toBe(true)
  })

  test.each([
    ['new content', 'good'],
    ['content that was saved before', 'b'],
  ])(
    'keeps what was there when the user protected the skill again: %s',
    async (_what, text) => {
      // Arrange
      for (const earlier of ['old', 'b']) await saveText(earlier)
      await writeSkill(skill, { 'SKILL.md': text })
      await saveVersion(recordFolder, skill, {
        folderModes: MODES,
        isNewFirst: true,
      })

      // Act
      for (const bad of ['bad1', 'bad2', 'bad3', 'bad4', 'bad5', 'bad6']) {
        await saveText(bad)
      }
      const kept = await applyVersionLimit(recordFolder)

      // Assert
      expect(await readSavedTexts()).toEqual([
        'bad6',
        'bad5',
        'bad4',
        'bad3',
        'bad2',
        text,
      ])
      expect(kept.at(-1)?.isFirst).toBe(true)
    },
  )

  test.skipIf(isRoot)(
    'keeps the saved files while they cannot be read, because that can pass',
    async () => {
      // Arrange
      await saveText('first')
      const [version] = await listVersions(recordFolder)
      const savedFile = join(
        getVersionFilesPath(recordFolder, version.id),
        'SKILL.md',
      )
      await fs.chmod(savedFile, 0o000)

      // Act
      const save = saveVersion(recordFolder, skill, { folderModes: MODES })

      // Assert
      await expect(save).rejects.toThrow('EACCES')
      await fs.chmod(savedFile, 0o600)
      expect(await readSavedTexts()).toEqual(['first'])
    },
  )

  test('keeps a damaged first version until its new copy is complete', async () => {
    // Arrange
    await saveText('first')
    const [damaged] = await listVersions(recordFolder)
    await fs.writeFile(
      join(getVersionFilesPath(recordFolder, damaged.id), 'SKILL.md'),
      'damaged',
    )
    vi.mocked(fs.copyFile).mockRejectedValueOnce(new Error('ENOSPC'))

    // Act
    const save = saveVersion(recordFolder, skill, { folderModes: MODES })

    // Assert
    await expect(save).rejects.toThrow('ENOSPC')
    expect((await listVersions(recordFolder)).map(({ id }) => id)).toEqual([
      damaged.id,
    ])
  })

  test('keeps 5 versions that Restore can use, and deletes no damaged one', async () => {
    // Arrange
    for (const text of ['first', 'b', 'c', 'd', 'e', 'f', 'g']) {
      await saveText(text)
    }
    const [newest] = await listVersions(recordFolder)
    await writeSkill(getVersionFilesPath(recordFolder, newest.id), {
      'SKILL.md': 'damaged',
    })

    // Act
    await applyVersionLimit(recordFolder)

    // Assert
    expect(await readSavedTexts()).toEqual([
      'damaged',
      'f',
      'e',
      'd',
      'c',
      'b',
      'first',
    ])
  })

  test.skipIf(isRoot)(
    'goes on dropping old versions while one of them cannot be read',
    async () => {
      // Arrange
      for (const text of ['first', 'b', 'c', 'd', 'e', 'f', 'g']) {
        await saveText(text)
      }
      const oldest = (await listVersions(recordFolder))[5]
      const lockedFile = join(
        getVersionFilesPath(recordFolder, oldest.id),
        'SKILL.md',
      )
      await fs.chmod(lockedFile, 0o000)
      await saveText('h')

      // Act
      await applyVersionLimit(recordFolder)

      // Assert
      await fs.chmod(lockedFile, 0o600)
      expect(await readSavedTexts()).toEqual([
        'h',
        'g',
        'f',
        'e',
        'd',
        'b',
        'first',
      ])
    },
  )

  test('saves no second copy when the content goes back to a saved one during the copy', async () => {
    // Arrange
    await saveText('first')
    await writeSkill(skill, { 'SKILL.md': 'edit' })
    vi.mocked(fs.copyFile).mockImplementationOnce(async () => {
      await writeSkill(skill, { 'SKILL.md': 'first' })
      const files = await fs.readdir(join(recordFolder, 'versions'))
      const unfinished =
        files.find((name) => name.startsWith('.unfinished-')) ?? ''
      await writeSkill(join(recordFolder, 'versions', unfinished, 'files'), {
        'SKILL.md': 'first',
      })
    })

    // Act
    const isSaved = await saveVersion(recordFolder, skill, {
      folderModes: MODES,
    })

    // Assert
    expect(isSaved).toBe(true)
    expect(await readSavedTexts()).toEqual(['first'])
  })

  test('deletes nothing through a versions folder that became a link', async () => {
    // Arrange
    const elsewhere = join(testHome.home, 'elsewhere')
    await writeSkill(join(elsewhere, 'photos'), { 'a.txt': 'mine' })
    await fs.symlink(elsewhere, join(recordFolder, 'versions'))

    // Act
    const cleanup = removeUnfinishedVersions(recordFolder)

    // Assert
    await expect(cleanup).rejects.toThrow('is not a real folder.')
    expect(await readSkill(toAbsolutePath(join(elsewhere, 'photos')))).toEqual({
      'a.txt': 'mine',
    })
  })

  test('ignores an unfinished copy and a cut-off delete, and removes both at launch, but no version that lost its version.json', async () => {
    // Arrange
    await saveText('first')
    const versions = join(recordFolder, 'versions')
    const [{ id: complete, savedAt, fingerprint }] =
      await listVersions(recordFolder)
    await writeSkill(join(versions, '.unfinished-1'), {
      'files/SKILL.md': 'x',
    })
    // Complete until a moment ago, so its version.json is still there.
    await writeSkill(join(versions, '.unfinished-2'), {
      'version.json': JSON.stringify({ savedAt, fingerprint, isFirst: false }),
    })
    await writeSkill(join(versions, '3-damaged'), {
      'files/SKILL.md': 'x',
      'version.json': '{',
    })
    await writeSkill(join(versions, '4-without-version-file'), {
      'files/SKILL.md': 'x',
    })

    // Act
    const listedBefore = await readSavedTexts()
    await removeUnfinishedVersions(recordFolder)

    // Assert
    expect(listedBefore).toEqual(['first'])
    expect((await fs.readdir(versions)).sort()).toEqual(
      [complete, '3-damaged', '4-without-version-file'].sort(),
    )
  })

  test('finds a version whose files were changed or lost', async () => {
    // Arrange
    await saveText('first')
    const [{ id }] = await listVersions(recordFolder)
    const before = await inspectVersion(recordFolder, id)

    // Act
    await fs.rm(getVersionFilesPath(recordFolder, id), { recursive: true })

    // Assert
    expect(before).toBe('ok')
    expect(await inspectVersion(recordFolder, id)).toBe('damaged')
  })

  test('reports a versions folder that cannot be read instead of an empty list', async () => {
    // Arrange
    await saveText('first')
    vi.mocked(fs.readdir).mockRejectedValueOnce(
      Object.assign(new Error('EACCES: no access'), { code: 'EACCES' }),
    )

    // Act & Assert
    await expect(listVersions(recordFolder)).rejects.toThrow('EACCES')
  })
})
