import {
  chmod,
  link,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  type SkillLockText,
  toSkillLockText,
} from '@/main/services/skillManager/lockTypes'
import type { AbsolutePath } from '@/shared/types'
import { toAbsolutePath } from '@/shared/types'

import {
  durableLiveFileMatches,
  linkPreparedRecoveryCopy,
  mergeSkillLockBytesUnion,
  prepareIndependentRecoveryCopy,
  readTornLockRecoverySelection,
  reconcileTornLockRecoveryForWrite,
} from './skillLockRecovery'

const realLink = (await vi.importActual<typeof FsPromises>('node:fs/promises'))
  .link

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return { ...actual, link: vi.fn(actual.link) }
})

/**
 * Build minimal valid v3 lock bytes carrying the given row keys. Exists because
 * every union/reconcile fixture needs envelope-valid bytes: anything the
 * envelope predicate rejects is discarded as evidence before merging starts.
 * @param keys - Row keys to include in the skills map.
 * @param extra - Additional top-level envelope fields.
 * @returns Exact JSON bytes of a valid lock document.
 */
function lockBytes(
  keys: readonly string[],
  extra: Record<string, unknown> = {},
): SkillLockText {
  const skills: Record<string, unknown> = {}
  for (const key of keys) {
    skills[key] = {
      source: 'acme/skills',
      sourceType: 'github',
      canonicalCopyHash: 'a'.repeat(64),
    }
  }
  return toSkillLockText(
    JSON.stringify({ version: 3, skills, ...extra }, null, 2),
  )
}

let stateDir: string
let lockPath: AbsolutePath

beforeEach(async () => {
  stateDir = await mkdtemp(join(tmpdir(), 'lock-recovery-unit-'))
  lockPath = toAbsolutePath(join(stateDir, '.skill-lock.json'))
})

afterEach(async () => {
  vi.mocked(link).mockReset()
  vi.mocked(link).mockImplementation(realLink)
  await rm(stateDir, { recursive: true, force: true })
})

describe('mergeSkillLockBytesUnion', () => {
  test('returns undefined when no generation is mergeable evidence', async () => {
    // Arrange — unparseable bytes and a non-envelope document carry no rows.
    const generations = ['not json at all', JSON.stringify([1, 2, 3])].map(
      toSkillLockText,
    )

    // Act / Assert
    expect(mergeSkillLockBytesUnion(generations)).toBeUndefined()
    expect(mergeSkillLockBytesUnion([])).toBeUndefined()
  })

  test('returns the exact bytes of a single valid generation without reserializing', async () => {
    // Arrange — downstream proofs compare bytes, so a lone source must survive
    // byte-for-byte rather than through a reserialization round trip.
    const only = lockBytes(['alpha'])

    // Act / Assert
    expect(mergeSkillLockBytesUnion([toSkillLockText(only)])).toBe(only)
  })

  test('unions rows newest-wins without letting absence delete earlier rows', async () => {
    // Arrange — the older generation carries beta; the newest rewrote alpha and
    // never mentions beta. Absence is not deletion in recovery semantics.
    const older = lockBytes(['alpha', 'beta'])
    const newerAlpha = lockBytes(['alpha']).replace('acme/skills', 'acme/newer')

    // Act
    const merged = mergeSkillLockBytesUnion([
      toSkillLockText(older),
      toSkillLockText(newerAlpha),
    ])

    // Assert — beta survives from the older generation; alpha is the newer row.
    expect(merged).toBeDefined()
    const parsed = JSON.parse(merged as string) as {
      skills: Record<string, { source: string }>
    }
    expect(Object.keys(parsed.skills).sort()).toEqual(['alpha', 'beta'])
    expect(parsed.skills.alpha?.source).toBe('acme/newer')
    expect(parsed.skills.beta?.source).toBe('acme/skills')
  })

  test('carries the newest schema version declared by any input generation', async () => {
    // Arrange — cloning the newest envelope wholesale could downgrade the
    // schema marker when an older generation already declared a higher one.
    const v4 = JSON.stringify({ version: 4, skills: {} })
    const v3 = lockBytes(['alpha'])

    // Act
    const merged = mergeSkillLockBytesUnion([
      toSkillLockText(v4),
      toSkillLockText(v3),
    ])

    // Assert
    expect((JSON.parse(merged as string) as { version: number }).version).toBe(
      4,
    )
  })

  test('merges preference fields from the newest generation that declares them', async () => {
    // Arrange — user preferences are envelope state, not rows: the newest
    // generation carrying each field wins independently of the row merge.
    const older = lockBytes(['alpha'], {
      dismissed: { beta: true },
      lastSelectedAgents: ['claude'],
    })
    const newer = lockBytes(['alpha'], { lastSelectedAgents: ['codex'] })

    // Act
    const merged = mergeSkillLockBytesUnion([
      toSkillLockText(older),
      toSkillLockText(newer),
    ])

    // Assert — lastSelectedAgents comes from newer; dismissed falls back older.
    const parsed = JSON.parse(merged as string) as {
      dismissed: Record<string, boolean>
      lastSelectedAgents: string[]
    }
    expect(parsed.dismissed).toEqual({ beta: true })
    expect(parsed.lastSelectedAgents).toEqual(['codex'])
  })

  test('rejects a merge that collides rows from different generations onto one directory', async () => {
    // Arrange — sanitized row keys are canonical directory names: merging rows
    // from different generations onto one directory makes ownership ambiguous
    // and a later removal could delete the wrong skill tree.
    const first = lockBytes(['foo-bar'])
    const second = lockBytes(['foo/bar'])

    // Act / Assert — both keys sanitize to the same directory name.
    expect(() =>
      mergeSkillLockBytesUnion([
        toSkillLockText(first),
        toSkillLockText(second),
      ]),
    ).toThrow('Skill lock recovery cannot merge colliding rows')
  })

  test('preserves colliding rows that already coexisted inside one input generation', async () => {
    // Arrange — foo-bar and foo/bar collide onto one directory, but generation
    // zero already carried both: every writer agreed the directory is shared.
    // The newest generation rewrote only foo-bar, so their origins differ and a
    // naive origin comparison would falsely reject the merge.
    const coexisting = lockBytes(['foo-bar', 'foo/bar'])
    const rewroteOne = lockBytes(['foo-bar']).replace(
      'acme/skills',
      'acme/newer',
    )

    // Act
    const merged = mergeSkillLockBytesUnion([
      toSkillLockText(coexisting),
      toSkillLockText(rewroteOne),
    ])

    // Assert — both rows survive; the newer foo-bar value wins.
    expect(merged).toBeDefined()
    const parsed = JSON.parse(merged as string) as {
      skills: Record<string, { source: string }>
    }
    expect(Object.keys(parsed.skills).sort()).toEqual(['foo-bar', 'foo/bar'])
    expect(parsed.skills['foo-bar']?.source).toBe('acme/newer')
  })

  test('rejects a collision chain whose endpoints never coexisted in one generation', async () => {
    // Arrange — foo-bar + foo/bar coexisted in generation zero and
    // foo/bar + "foo bar" coexisted in generation one, but foo-bar and
    // "foo bar" never shared a generation. Pairwise coexistence is not
    // transitive: admitting the chain would merge two rows onto one directory
    // that no writer ever treated as shared.
    const firstPair = lockBytes(['foo-bar', 'foo/bar'])
    const secondPair = lockBytes(['foo/bar', 'foo bar'])

    // Act / Assert — every colliding key must be checked against ALL accepted
    // keys in its bucket, not just the most recent one.
    expect(() =>
      mergeSkillLockBytesUnion([
        toSkillLockText(firstPair),
        toSkillLockText(secondPair),
      ]),
    ).toThrow('Skill lock recovery cannot merge colliding rows')
  })
})

describe('durableLiveFileMatches', () => {
  test('accepts a live file whose inode and bytes match the proof exactly', async () => {
    // Arrange
    const bytes = lockBytes(['alpha'])
    await writeFile(lockPath, bytes, 'utf-8')

    // Act / Assert
    expect(await durableLiveFileMatches(lockPath, bytes)).toBe(true)
  })

  test('reports a missing live file as unverified rather than throwing', async () => {
    // Arrange — the file simply does not exist.

    // Act / Assert
    expect(await durableLiveFileMatches(lockPath, lockBytes(['alpha']))).toBe(
      false,
    )
  })

  test('rejects a live file whose bytes diverge from the expected proof', async () => {
    // Arrange
    await writeFile(lockPath, lockBytes(['beta']), 'utf-8')

    // Act / Assert
    expect(await durableLiveFileMatches(lockPath, lockBytes(['alpha']))).toBe(
      false,
    )
  })

  test('rejects malformed UTF-8 even when the lossy decode would compare equal', async () => {
    // Arrange — lossy decoding would silently accept bytes a later restore
    // cannot reproduce, so malformed input is unverifiable evidence.
    const malformed = Buffer.from([0xff, 0xfe, 0x41])
    await writeFile(lockPath, malformed)

    // Act / Assert
    expect(await durableLiveFileMatches(lockPath, toSkillLockText('��A'))).toBe(
      false,
    )
  })
})

describe('prepareIndependentRecoveryCopy', () => {
  test('writes a durable copy whose bytes survive byte-for-byte', async () => {
    // Arrange
    const bytes = lockBytes(['alpha'])

    // Act
    const copyPath = await prepareIndependentRecoveryCopy(bytes, lockPath)

    // Assert
    expect(await readFile(copyPath, 'utf-8')).toBe(bytes)
    expect(copyPath.startsWith(`${lockPath}.restore-`)).toBe(true)
  })
})

describe('linkPreparedRecoveryCopy', () => {
  test('claims a vacant live pathname and cleans up the prepared copy', async () => {
    // Arrange
    const bytes = lockBytes(['alpha'])
    const copyPath = await prepareIndependentRecoveryCopy(bytes, lockPath)

    // Act
    await linkPreparedRecoveryCopy(copyPath, lockPath)

    // Assert — the live pathname serves the copy bytes; the copy is gone.
    expect(await readFile(lockPath, 'utf-8')).toBe(bytes)
    await expect(readFile(copyPath, 'utf-8')).rejects.toThrow()
  })

  test('fails with EEXIST when another writer already claimed the vacancy', async () => {
    // Arrange — the vacancy is lost before the link syscall runs.
    const copyPath = await prepareIndependentRecoveryCopy(
      lockBytes(['alpha']),
      lockPath,
    )
    await writeFile(lockPath, lockBytes(['beta']), 'utf-8')

    // Act / Assert — the exclusive link refuses to overwrite the winner, and
    // the prepared copy is still cleaned up.
    await expect(linkPreparedRecoveryCopy(copyPath, lockPath)).rejects.toThrow()
    await expect(readFile(copyPath, 'utf-8')).rejects.toThrow()
    expect(await readFile(lockPath, 'utf-8')).toBe(lockBytes(['beta']))
  })
})

describe('readTornLockRecoverySelection', () => {
  test('returns null when no incident checkpoint exists', async () => {
    // Arrange — no `.recovering` file at all.

    // Act / Assert
    expect(await readTornLockRecoverySelection(lockPath)).toBeNull()
  })

  test('unions the checkpoint with recorded occupant generations', async () => {
    // Arrange — the checkpoint carries alpha; a recorded occupant carries beta.
    // Read-only exposure must select exactly what mutation would restore.
    await writeFile(`${lockPath}.recovering`, lockBytes(['alpha']), 'utf-8')
    const occupantPath = `${lockPath}.torn-occupant-test`
    await writeFile(occupantPath, lockBytes(['beta']), 'utf-8')
    const checkpointStats = await stat(`${lockPath}.recovering`)
    await writeFile(
      `${lockPath}.recovering.occupants`,
      JSON.stringify({
        version: 3,
        occupants: [
          {
            path: occupantPath,
            checkpointDev: checkpointStats.dev,
            checkpointIno: checkpointStats.ino,
            checkpointCtimeMs: checkpointStats.ctimeMs,
            checkpointBirthtimeMs: checkpointStats.birthtimeMs,
          },
        ],
      }),
      'utf-8',
    )

    // Act
    const selection = await readTornLockRecoverySelection(lockPath)

    // Assert — both rows survive in the union exposure.
    expect(selection).not.toBeNull()
    expect(selection?.hasRecordedOccupant).toBe(true)
    const parsed = JSON.parse(selection?.bytes ?? '{}') as {
      skills: Record<string, unknown>
    }
    expect(Object.keys(parsed.skills).sort()).toEqual(['alpha', 'beta'])
  })
})

describe('reconcileTornLockRecoveryForWrite vacancy winner', () => {
  /**
   * Arrange the standard incident shape for vacancy tests: a durable checkpoint
   * plus a torn invalid live occupant that reconcile will move aside before it
   * tries to claim the vacancy.
   */
  const arrangeIncident = async (): Promise<void> => {
    await writeFile(`${lockPath}.recovering`, lockBytes(['alpha']), 'utf-8')
    await writeFile(lockPath, '{"version":3,"skills":', 'utf-8')
  }

  /**
   * Inject the exact interleaving a concurrent writer produces: by the time
   * the exclusive link syscall runs, the winner bytes already occupy the live
   * pathname and the syscall fails with EEXIST.
   * @param winnerBytes - Bytes the simulated winner published, or null to
   *   leave a torn winner that never completed.
   */
  const injectVacancyWinner = (winnerBytes: string | null): void => {
    vi.mocked(link).mockImplementationOnce(async (_src, dest) => {
      if (winnerBytes !== null) {
        await writeFile(dest, winnerBytes, 'utf-8')
      } else {
        await writeFile(dest, '{"version":3,"skills":', 'utf-8')
      }
      throw Object.assign(new Error('file already exists'), {
        code: 'EEXIST',
      })
    })
  }

  test('accepts a vacancy winner whose document carries the whole incident union', async () => {
    // Arrange — the winner independently converged on the exact incident union:
    // its bytes satisfy the merge, so retirement against them loses no rows.
    await arrangeIncident()
    injectVacancyWinner(lockBytes(['alpha']))

    // Act
    const result = await reconcileTornLockRecoveryForWrite(lockPath)

    // Assert — the winner generation becomes the incident authority.
    expect(result).toBe(lockBytes(['alpha']))
  })

  test('rejects a vacancy winner whose document misses incident rows', async () => {
    // Arrange — winning the pathname proves nothing about content: a winner
    // that lacks the checkpoint rows cannot retire the incident.
    await arrangeIncident()
    injectVacancyWinner(lockBytes(['beta']))

    // Act / Assert
    await expect(reconcileTornLockRecoveryForWrite(lockPath)).rejects.toThrow(
      'Skill lock recovery vacancy winner does not satisfy the incident merge',
    )
  })

  test('rethrows the link failure when the winner never completed valid bytes', async () => {
    // Arrange — a torn winner carries no authority at all; the checkpoint must
    // remain for the retry, so the original failure propagates.
    await arrangeIncident()
    injectVacancyWinner(null)

    // Act / Assert
    await expect(reconcileTornLockRecoveryForWrite(lockPath)).rejects.toThrow(
      'file already exists',
    )
  })
})

describe('reconcileTornLockRecoveryForWrite post-link replacement', () => {
  test('accepts an external post-link replacement that satisfies the incident merge', async () => {
    // Arrange — the link succeeds, yet the bytes re-read afterwards differ:
    // an external writer replaced the restore copy with a document that still
    // carries every incident row.
    await writeFile(`${lockPath}.recovering`, lockBytes(['alpha']), 'utf-8')
    await writeFile(lockPath, '{"version":3,"skills":', 'utf-8')
    vi.mocked(link).mockImplementationOnce(async (_src, dest) => {
      // The replacement rows are a superset document of the incident union.
      await writeFile(dest, lockBytes(['alpha', 'beta']), 'utf-8')
    })

    // Act
    const result = await reconcileTornLockRecoveryForWrite(lockPath)

    // Assert — the replacement survives because it preserves the union.
    expect(result).toBe(lockBytes(['alpha', 'beta']))
  })

  test('rejects an external post-link replacement that drops incident rows', async () => {
    // Arrange — a downgrade rewrite must never become the restart authority:
    // the replacement fails the merge proof and the incident stays unresolved.
    await writeFile(`${lockPath}.recovering`, lockBytes(['alpha']), 'utf-8')
    await writeFile(lockPath, '{"version":3,"skills":', 'utf-8')
    vi.mocked(link).mockImplementationOnce(async (_src, dest) => {
      await writeFile(dest, lockBytes(['beta']), 'utf-8')
    })

    // Act / Assert
    await expect(reconcileTornLockRecoveryForWrite(lockPath)).rejects.toThrow(
      'Skill lock recovery post-link replacement does not satisfy the incident merge',
    )
  })
})

describe('reconcileTornLockRecoveryForWrite evidence-only mode', () => {
  test('exposes valid live bytes without publishing or retiring anything', async () => {
    // Arrange — a publication journal owns every live-path claim, so evidence
    // mode must report what exists and leave the pathname exactly as found.
    const live = lockBytes(['alpha'])
    await writeFile(lockPath, live, 'utf-8')
    await writeFile(`${lockPath}.recovering`, lockBytes(['alpha']), 'utf-8')

    // Act
    const result = await reconcileTornLockRecoveryForWrite(lockPath, {
      evidenceOnly: true,
    })

    // Assert — bytes are exposed, and both files remain untouched.
    expect(result).toBe(live)
    expect(await readFile(lockPath, 'utf-8')).toBe(live)
  })

  test('moves an invalid live occupant aside without merging generations', async () => {
    // Arrange — the torn occupant must not survive in place for a publication
    // merge to misread, yet evidence mode performs no repair of its own.
    await writeFile(lockPath, '{"version":3,"skills":', 'utf-8')
    await writeFile(`${lockPath}.recovering`, lockBytes(['alpha']), 'utf-8')

    // Act
    const result = await reconcileTornLockRecoveryForWrite(lockPath, {
      evidenceOnly: true,
    })

    // Assert — no live evidence is claimable; the incident checkpoint remains.
    expect(result).toBeUndefined()
    await expect(readFile(lockPath, 'utf-8')).rejects.toThrow()
  })

  test('returns undefined when no incident checkpoint exists at all', async () => {
    // Arrange — nothing interrupted, nothing to expose.

    // Act / Assert
    expect(
      await reconcileTornLockRecoveryForWrite(lockPath, {
        evidenceOnly: true,
      }),
    ).toBeUndefined()
  })
})

describe('torn checkpoint read failures', () => {
  test('propagates a non-ENOENT read error instead of treating it as absence', async () => {
    // Arrange — an unreadable checkpoint is uncertainty, not a clean slate:
    // recovery must fail closed rather than retire rows it cannot inspect.
    await writeFile(`${lockPath}.recovering`, lockBytes(['alpha']), 'utf-8')
    await chmod(`${lockPath}.recovering`, 0o000)

    // Act / Assert
    await expect(readTornLockRecoverySelection(lockPath)).rejects.toThrow()
  })
})

describe('reconcile retirement with diverging preference fields', () => {
  test('refuses retirement when the accepted document carries different preference values than the checkpoint evidence', async () => {
    // Arrange — preferences are user state that cannot be ordered across
    // generations: the checkpoint dismissed one set of entries, the newer live
    // document carries a different value, so retiring the incident would
    // silently pick a winner the evidence cannot prove.
    const checkpoint = lockBytes(['alpha'], { dismissed: { beta: true } })
    const live = lockBytes(['alpha'], { dismissed: { beta: false } })
    await writeFile(`${lockPath}.recovering`, checkpoint, 'utf-8')
    await writeFile(lockPath, live, 'utf-8')

    // Act
    const result = await reconcileTornLockRecoveryForWrite(lockPath)

    // Assert — the diverging preference makes the verbatim-live shortcut
    // unsafe, so recovery merges and republishes the newest generation; the
    // incident then retires against its own lineage bytes.
    expect(result).toBeDefined()
    expect(JSON.parse(result as string)).toMatchObject({
      dismissed: { beta: false },
    })
  })
})

describe('vacancy winner against recorded occupant evidence', () => {
  test('rejects a vacancy winner that contradicts the recorded occupant generation', async () => {
    // Arrange — a recorded occupant carries generation beta. Winning the
    // vacancy proves nothing about content: a winner whose bytes differ from
    // that recorded generation cannot retire evidence it never saw.
    const checkpoint = lockBytes(['alpha'])
    await writeFile(`${lockPath}.recovering`, checkpoint, 'utf-8')
    const occupantPath = `${lockPath}.torn-occupant-beta`
    await writeFile(occupantPath, lockBytes(['beta']), 'utf-8')
    const checkpointStats = await stat(`${lockPath}.recovering`)
    await writeFile(
      `${lockPath}.recovering.occupants`,
      JSON.stringify({
        version: 3,
        occupants: [
          {
            path: occupantPath,
            checkpointDev: checkpointStats.dev,
            checkpointIno: checkpointStats.ino,
            checkpointCtimeMs: checkpointStats.ctimeMs,
            checkpointBirthtimeMs: checkpointStats.birthtimeMs,
          },
        ],
      }),
      'utf-8',
    )
    await writeFile(lockPath, '{"version":3,"skills":', 'utf-8')
    vi.mocked(link).mockImplementationOnce(async (_src, dest) => {
      // The winner carries rows, yet they are not the recorded generation.
      await writeFile(dest, lockBytes(['alpha', 'beta']), 'utf-8')
      throw Object.assign(new Error('file already exists'), {
        code: 'EEXIST',
      })
    })

    // Act / Assert
    await expect(reconcileTornLockRecoveryForWrite(lockPath)).rejects.toThrow(
      'Skill lock recovery has unresolved recorded occupant evidence',
    )
  })
})
