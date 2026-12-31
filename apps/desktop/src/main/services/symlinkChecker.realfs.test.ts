import {
  mkdir,
  mkdtemp,
  readlink,
  realpath as realpathFs,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import { toRawSymlinkTarget } from '@/main/services/rawSymlinkTarget'
import {
  checkSymlinkStatus,
  checkSymlinkTargetFromKnownLink,
  readSymlinkTargetIfPresent,
  resolveRawSymlinkTarget,
} from '@/main/services/symlinkChecker'
import { toAbsolutePath } from '@/shared/types'

describe('symlinkChecker real filesystem behavior', () => {
  test('keeps a valid relative symlink valid when the parent directory is symlinked', async () => {
    // Arrange
    const temporaryRoot = await mkdtemp(
      join(tmpdir(), 'skills-desktop-symlink-parent-'),
    )

    try {
      const homeDir = join(temporaryRoot, 'home')
      const physicalConfigDir = join(homeDir, 'dotfiles', '.config')
      const logicalConfigDir = join(homeDir, '.config')
      const physicalAgentSkillsDir = join(physicalConfigDir, 'devin', 'skills')
      const sourceSkillDir = join(homeDir, '.agents', 'skills', 'qa-skill')
      const relativeTarget = '../../../../.agents/skills/qa-skill'
      const linkPath = join(logicalConfigDir, 'devin', 'skills', 'qa-skill')

      await mkdir(physicalAgentSkillsDir, { recursive: true })
      await mkdir(sourceSkillDir, { recursive: true })
      await writeFile(join(sourceSkillDir, 'SKILL.md'), 'name: qa-skill\n')
      await symlink(physicalConfigDir, logicalConfigDir)
      await symlink(relativeTarget, linkPath)
      const physicalSourceSkillDir = await realpathFs(sourceSkillDir)

      // Act
      const slowStatus = await checkSymlinkStatus(toAbsolutePath(linkPath))
      const fastStatus = await checkSymlinkTargetFromKnownLink(
        toAbsolutePath(linkPath),
      )
      const displayedTarget = await readSymlinkTargetIfPresent(
        toAbsolutePath(linkPath),
      )

      // Assert
      expect(await readlink(linkPath)).toBe(relativeTarget)
      expect(slowStatus).toBe('valid')
      expect(fastStatus).toBe('valid')
      expect(displayedTarget).toBe(physicalSourceSkillDir)
      expect(displayedTarget).not.toBe(
        join(temporaryRoot, '.agents', 'skills', 'qa-skill'),
      )
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true })
    }
  })

  // protects=links in agent folders are judged as the OS follows them; fails_when=`..` is taken off the text before the linked folder in front of it is followed; no_claim=the cleanup, its own test covers that
  test('keeps a link valid that goes up from inside a linked folder', async () => {
    // Arrange
    const temporaryRoot = await mkdtemp(
      join(tmpdir(), 'skills-desktop-symlink-up-'),
    )

    try {
      const linkPath = join(temporaryRoot, 'skill')
      await mkdir(join(temporaryRoot, 'other', 'inner'), { recursive: true })
      await mkdir(join(temporaryRoot, 'other', 'skill'))
      await mkdir(join(temporaryRoot, 'base'))
      await symlink(
        join(temporaryRoot, 'other', 'inner'),
        join(temporaryRoot, 'base', 'alias'),
      )
      await symlink(`${temporaryRoot}/base/alias/../skill`, linkPath)

      // Act
      const slowStatus = await checkSymlinkStatus(toAbsolutePath(linkPath))
      const fastStatus = await checkSymlinkTargetFromKnownLink(
        toAbsolutePath(linkPath),
      )

      // Assert
      expect(slowStatus).toBe('valid')
      expect(fastStatus).toBe('valid')
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true })
    }
  })

  // protects=the target shown for a broken link is not a folder that exists; fails_when=`..` after a file is taken off the text, which macOS refuses to follow; no_claim=the status of the link, the OS decides that
  test.each([
    { title: 'a file', name: 'notes' },
    { title: 'a link to a file', name: 'alias' },
  ])('keeps `..` in the target when it follows $title', async ({ name }) => {
    // Arrange
    const temporaryRoot = await realpathFs(
      await mkdtemp(join(tmpdir(), 'skills-desktop-symlink-file-')),
    )

    try {
      const linkPath = join(temporaryRoot, 'link')
      const target = `${temporaryRoot}/${name}/../skill`
      await mkdir(join(temporaryRoot, 'skill'))
      await writeFile(join(temporaryRoot, 'notes'), 'notes')
      await symlink('notes', join(temporaryRoot, 'alias'))
      await symlink(target, linkPath)

      // Act
      const status = await checkSymlinkStatus(toAbsolutePath(linkPath))
      const resolvedTarget = await resolveRawSymlinkTarget(
        toAbsolutePath(linkPath),
        toRawSymlinkTarget(target),
      )

      // Assert
      expect(status).toBe('broken')
      expect(resolvedTarget).toBe(target)
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true })
    }
  })

  test('resolves absolute symlink targets without requiring the link parent to exist', async () => {
    // Arrange
    const temporaryRoot = await mkdtemp(
      join(tmpdir(), 'skills-desktop-absolute-target-'),
    )

    try {
      const removedParent = join(temporaryRoot, 'missing-agent', 'skills')
      const linkPath = join(removedParent, 'qa-skill')
      const target = join(temporaryRoot, '.agents', 'skills', 'qa-skill')

      // Act
      const resolvedTarget = await resolveRawSymlinkTarget(
        toAbsolutePath(linkPath),
        toRawSymlinkTarget(target),
      )

      // Assert
      expect(resolvedTarget).toBe(target)
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true })
    }
  })
})
