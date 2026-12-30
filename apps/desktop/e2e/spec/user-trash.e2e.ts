import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { test, expect } from '@playwright/test'

import { findTrashEntriesByRunId } from '../helpers/user-trash'

/**
 * The clean-up of other specs deletes what this helper returns from the real
 * `~/.Trash`, so a wrong match is lost data. No app starts here.
 */

test('the Trash clean-up takes only entries of this run and survives entries that vanish or cannot be read', () => {
  // Arrange
  const runId = '3f0c2f5e-run'
  const trashDir = mkdtempSync(join(tmpdir(), 'user-trash-'))
  const ownByName = join(trashDir, `list-local-${runId}.txt`)
  const ownByChild = join(trashDir, 'skills.trash-1')
  const foreignFolder = join(trashDir, 'holiday-photos')
  const foreignFile = join(trashDir, 'notes.txt')
  const foreignLink = join(trashDir, 'link-to-own-folder')
  const unreadableFolder = join(trashDir, 'locked')
  const vanishedEntry = join(trashDir, 'vanished')
  writeFileSync(ownByName, 'notes\n')
  mkdirSync(join(ownByChild, `list-linked-${runId}`), { recursive: true })
  mkdirSync(join(foreignFolder, 'beach'), { recursive: true })
  writeFileSync(foreignFile, 'notes\n')
  symlinkSync(ownByChild, foreignLink)
  mkdirSync(unreadableFolder)
  chmodSync(unreadableFolder, 0o000)
  const newPaths = [
    vanishedEntry,
    unreadableFolder,
    foreignFolder,
    foreignFile,
    foreignLink,
    ownByName,
    ownByChild,
  ]

  try {
    // Act
    const matches = findTrashEntriesByRunId(newPaths, runId)
    const matchesWithoutRunId = findTrashEntriesByRunId(newPaths, '')

    // Assert
    expect(matches).toEqual([ownByName, ownByChild])
    expect(matchesWithoutRunId).toEqual([])
  } finally {
    chmodSync(unreadableFolder, 0o700)
    rmSync(trashDir, { recursive: true, force: true })
  }
})
