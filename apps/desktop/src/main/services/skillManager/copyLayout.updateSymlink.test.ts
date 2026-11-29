import { chmod, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { classifyUpdateSymlink, placeUpdateSymlink } from './copyLayout'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'copy-layout-'))
})
afterEach(async () => {
  await chmod(dir, 0o755).catch(() => {})
  await rm(dir, { recursive: true, force: true })
})

describe('classifyUpdateSymlink', () => {
  test('classifies a correct symlink as correct', async () => {
    // Arrange
    const target = join(dir, 'canonical')
    await mkdir(target)
    const linkPath = join(dir, 'link')
    await symlink(relative(dir, target), linkPath)

    // Act / Assert
    expect(await classifyUpdateSymlink(target, linkPath)).toBe('correct')
  })

  test('classifies a symlink whose target vanished as incorrect', async () => {
    // Arrange — lexically the link looks fine, but the agent cannot open the
    // skill through it because the canonical directory is gone.
    const target = join(dir, 'canonical')
    await mkdir(target)
    const linkPath = join(dir, 'link')
    await symlink(relative(dir, target), linkPath)
    await rm(target, { recursive: true })

    // Act / Assert
    expect(await classifyUpdateSymlink(target, linkPath)).toBe('incorrect')
  })

  test('classifies an absent link path as missing', async () => {
    // Arrange
    const target = join(dir, 'canonical')
    await mkdir(target)

    // Act / Assert
    expect(await classifyUpdateSymlink(target, join(dir, 'link'))).toBe(
      'missing',
    )
  })

  test('classifies a real directory occupying the link path as occupied', async () => {
    // Arrange — a real user directory is never a symlink to replace.
    const target = join(dir, 'canonical')
    await mkdir(target)
    const linkPath = join(dir, 'link')
    await mkdir(linkPath)

    // Act / Assert
    expect(await classifyUpdateSymlink(target, linkPath)).toBe('occupied')
  })
})

describe('placeUpdateSymlink', () => {
  test('links a vacant path and reports linked', async () => {
    // Arrange
    const target = join(dir, 'canonical')
    await mkdir(target)

    // Act / Assert
    expect(await placeUpdateSymlink(target, join(dir, 'link'))).toBe('linked')
  })

  test('leaves an incorrect symlink in place and reports occupied', async () => {
    // Arrange — even an incorrect symlink is not worth a removal race against
    // a user write appearing between inspection and unlink.
    const target = join(dir, 'canonical')
    await mkdir(target)
    const other = join(dir, 'other')
    await mkdir(other)
    const linkPath = join(dir, 'link')
    await symlink(relative(dir, other), linkPath)

    // Act / Assert
    expect(await placeUpdateSymlink(target, linkPath)).toBe('occupied')
  })

  test('resolves the link directory through its parent when the agent directory does not exist yet', async () => {
    // Arrange — the physical-dir resolution must degrade gracefully: the
    // final directory is absent, but its parent resolves, so placement can
    // still classify the slot instead of crashing on the first realpath.
    const target = join(dir, 'canonical')
    await mkdir(target)

    // Act — the containing agent directory is never created.
    const outcome = await placeUpdateSymlink(
      target,
      join(dir, 'agent-missing', 'link'),
    )

    // Assert — the resolution falls back to the parent's realpath rather than
    // crashing, and placement creates the missing directory chain: the link
    // lands exactly where the update intended.
    expect(outcome).toBe('linked')
  })

  test('reports failed when the symlink cannot be written', async () => {
    // Arrange — a read-only parent directory rejects the link creation.
    const target = join(dir, 'canonical')
    await mkdir(target)
    const sealed = join(dir, 'sealed')
    await mkdir(sealed)
    await chmod(sealed, 0o555)

    // Act / Assert
    expect(await placeUpdateSymlink(target, join(sealed, 'link'))).toBe(
      'failed',
    )
    await chmod(sealed, 0o755)
  })
})
