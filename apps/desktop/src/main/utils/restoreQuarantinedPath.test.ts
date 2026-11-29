import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { toAbsolutePath, type AbsolutePath } from '@/shared/types'

import { restoreQuarantinedPath } from './restoreQuarantinedPath'

let dir: AbsolutePath
beforeEach(async () => {
  dir = toAbsolutePath(await mkdtemp(join(tmpdir(), 'restore-quarantine-')))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('restoreQuarantinedPath', () => {
  test('refuses to restore when the original path already exists again', async () => {
    // Arrange — another process recreated the original before the restore
    // ran; clobbering it would destroy data the quarantine never held.
    const original = toAbsolutePath(join(dir, 'skill'))
    const quarantine = toAbsolutePath(join(dir, '.skill.unlink-test'))
    await writeFile(quarantine, 'quarantined')
    await writeFile(original, 'recreated')

    // Act / Assert
    expect(await restoreQuarantinedPath(quarantine, original)).toBe(false)
  })

  test('reports success when the quarantine itself is already gone', async () => {
    // Arrange — a previous restore or cleanup removed the quarantine; there is
    // nothing left to do, which is the desired end state.
    const original = toAbsolutePath(join(dir, 'skill'))
    const quarantine = toAbsolutePath(join(dir, '.skill.unlink-test'))

    // Act / Assert
    expect(await restoreQuarantinedPath(quarantine, original)).toBe(true)
  })

  test('restores a quarantined symlink by recreating its exact target', async () => {
    // Arrange
    const original = toAbsolutePath(join(dir, 'link'))
    const quarantine = toAbsolutePath(join(dir, '.link.unlink-test'))
    await writeFile(join(dir, 'target'), 'data')
    await symlink(join(dir, 'target'), quarantine)

    // Act / Assert
    expect(await restoreQuarantinedPath(quarantine, original)).toBe(true)
  })

  test('restores a quarantined directory through an atomic rename', async () => {
    // Arrange
    const original = toAbsolutePath(join(dir, 'tree'))
    const quarantine = toAbsolutePath(join(dir, '.tree.unlink-test'))
    await mkdir(quarantine)

    // Act / Assert
    expect(await restoreQuarantinedPath(quarantine, original)).toBe(true)
  })

  test('restores a quarantined file by copying it back exclusively', async () => {
    // Arrange
    const original = toAbsolutePath(join(dir, 'note'))
    const quarantine = toAbsolutePath(join(dir, '.note.unlink-test'))
    await writeFile(quarantine, 'payload')

    // Act / Assert
    expect(await restoreQuarantinedPath(quarantine, original)).toBe(true)
  })

  test('refuses to restore a quarantine entry that is neither file, directory, nor symlink', async () => {
    // Arrange — a FIFO has no restore semantics the copy/rename paths cover;
    // guessing one would silently corrupt the entry type.
    const original = toAbsolutePath(join(dir, 'pipe'))
    const quarantine = toAbsolutePath(join(dir, '.pipe.unlink-test'))
    execFileSync('mkfifo', [quarantine])

    // Act / Assert
    expect(await restoreQuarantinedPath(quarantine, original)).toBe(false)
  })
})
