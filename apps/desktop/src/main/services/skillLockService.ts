import * as fs from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

import { match, P } from 'ts-pattern'
import { z } from 'zod'

import {
  MANUAL_RECOVERY_MARKER,
  resolveAgentSkillsPath,
  SOURCE_DIR,
  TRASH_DIR,
} from '@/main/constants'
import { manifestSchema, tombstoneIdSchema } from '@/main/ipc/ipc-schemas'
import { errorCode, isMissingPathError } from '@/main/utils/errorCode'
import { extractErrorMessage } from '@/main/utils/errors'
import { AGENT_DEFINITIONS } from '@/shared/constants'
import type { SkillFileRead } from '@/shared/skillFiles'
import type {
  AbsolutePath,
  PruneLockEntriesResult,
  SkillName,
  StaleLockScanResult,
  UnprunableLockEntry,
} from '@/shared/types'
import { toAbsolutePath, toSkillName } from '@/shared/types'

import {
  findProtectedPaths,
  runInProtectionQueue,
} from './protection/protectionService'
import { readSkillFileDetailed, skillFilesErrorCode } from './skillFiles'
import {
  decodeUtf8Lossless,
  isSkillLockEnvelopeBytes,
} from './skillLockEnvelope'
import {
  advanceTornLockRecoveryCheckpoint,
  reconcileTornLockRecoveryForWrite,
  setTornRecoveryCommitListener,
  readTornLockRecoverySnapshot,
} from './skillLockRecovery'
import {
  skillManager,
  sanitizeName as managerSanitizeName,
} from './skillManager'
import {
  readJournalFallback,
  readSkillLock,
  reconcileSkillLockForMutation,
  setPublicationRecoveryCommitListener,
  setSkillLockCommitListener,
} from './skillManager/lockFile'
import { type SkillLockText, toSkillLockText } from './skillManager/lockTypes'
import {
  type SkillFolderName,
  toSkillFolderName,
} from './skillManager/skillLayout'

let recoveryCommittedWithinMutation: SkillLockText | undefined

setPublicationRecoveryCommitListener((bytes) => {
  recoveryCommittedWithinMutation = bytes
})

// Every successful lock commit auto-advances the serialized checkpoint. The
// explicit per-call handoff cannot be relied on: a direct removal caller can
// omit it, and without this the finalizer would restore pre-delete bytes.
setSkillLockCommitListener((bytes) => {
  recoveryCommittedWithinMutation = bytes
})

// Torn-only repair commits through a separate path from publication recovery:
// its verified bytes must reach the guard before fallible retirement starts.
setTornRecoveryCommitListener((bytes) => {
  recoveryCommittedWithinMutation = bytes
})

/**
 * Lock schema version the CLI understands. Anything lower is wiped by the CLI
 * on its next read (`skill-lock.ts` `readSkillLock`), so entries in an older
 * file can never trigger a reinstall and are not stale in any harmful sense.
 */
const SUPPORTED_LOCK_VERSION = 3

/**
 * The slice of the CLI's global lock this app depends on. Values are unknown on
 * purpose: only the keys matter here, and pinning the record's value shape would
 * make us reject locks the CLI itself is happy to read.
 */
const skillLockSchema = z.object({
  version: z.number(),
  skills: z.record(z.string(), z.unknown()),
})

/** Filename the CLI uses for the global lock, under both path layouts. */
const LOCK_FILE = '.skill-lock.json'

/**
 * How long evicted names sit in the queue before one batched removal.
 * A trailing debounce: a bulk delete evicts N tombstones within a few ms of
 * each other, and one batch rewrites the lock file once instead of N times.
 */
const PRUNE_FLUSH_DELAY_MS = 500

/** Names waiting for the next batched prune. Raw lock keys, never sanitized. */
const pruneQueue = new Set<SkillName>()

/** Handle for the pending debounce, so each new name pushes the flush back. */
let pruneFlushTimer: NodeJS.Timeout | null = null

/**
 * Tail of the serialized lock-write chain. Every operation that rewrites
 * `.skill-lock.json` (removal, prune) links onto this so two of them never
 * interleave a read-modify-write on the same file.
 */
let lockWriteChain: Promise<unknown> = Promise.resolve()

/**
 * Serialize everything this app does that rewrites the global lock, and undo the
 * write when it leaves the file torn.
 * The manager's own lock writes are atomic (temp + fsync + rename), but the
 * user can still run `npx skills` by hand — the CLI's `writeSkillLock` is a
 * plain `writeFile` with no temp+rename, and a half-written lock parses as
 * an EMPTY lock, silently dropping every skill the user installed. The chain
 * serializes the app's writers against each other; {@link restoreLockIfTorn}
 * is what repairs an external tear before it can spread.
 * @param operation - Work to run once no other lock write is in flight. It
 * receives a checkpoint callback; batch writers invoke it after each committed
 * row so recovery restores the latest known-good lock rather than the pre-batch one.
 * @returns Whatever `operation` resolves to.
 * @example await runLockWrite((checkpoint) => skillManager.remove(names, { onLockCommit: checkpoint }))
 */
export async function runLockWrite<T>(
  operation: (
    advanceSnapshot: (committedLockBytes?: SkillLockText) => Promise<void>,
  ) => Promise<T>,
): Promise<T> {
  /** Snapshots INSIDE the chain: at queue time it would predate the write ahead of us. */
  const guarded = async (): Promise<T> => {
    // Start untrusted: entry reconciliation runs INSIDE the guard because it can
    // commit accepted bytes through the recovery listener and still throw during
    // fallible retirement. Only this finalizer can preserve that commit, so it
    // must run even when the operation callback never starts.
    let snapshot: LockSnapshot = { status: 'untrusted' }
    recoveryCommittedWithinMutation = undefined
    const advanceSnapshot = async (
      committedLockBytes?: SkillLockText,
    ): Promise<void> => {
      // A later row commit supersedes recovery bytes committed before it. Clear
      // the pending recovery checkpoint or the finalizer would rewind this row.
      recoveryCommittedWithinMutation = undefined
      // Bytes returned by the atomic writer describe the commit even when an
      // external writer tears the live pathname before this checkpoint runs.
      // committedLockBytes is SkillLockText | undefined.
      return match(committedLockBytes)
        .with(P.nonNullable, async (committedLockBytes) => {
          snapshot = { status: 'intact', bytes: committedLockBytes }
          return
        })
        .with(undefined, async () => {
          snapshot = await snapshotLock()
        })
        .exhaustive()
    }
    try {
      // Recovery belongs before the checkpoint. Otherwise a mutation that starts
      // by completing a previous roll-forward can later restore the stale
      // pre-recovery bytes over the transaction it just committed.
      const recoveredBytes = await reconcileSkillLockForMutation()
      snapshot =
        recoveredBytes !== undefined
          ? { status: 'intact', bytes: recoveredBytes }
          : await snapshotLock()
      recoveryCommittedWithinMutation = undefined
      return await operation(advanceSnapshot)
    } finally {
      if (recoveryCommittedWithinMutation !== undefined) {
        snapshot = { status: 'intact', bytes: recoveryCommittedWithinMutation }
      }
      // `finally`, not the success path: the user's own `npx skills` can tear the
      // file while the operation runs, whether that operation resolves or rejects.
      await restoreLockIfTorn(snapshot)
    }
  }
  const run = lockWriteChain.then(guarded, guarded)
  // Swallow rejections on the CHAIN only; `run` still rejects for the caller.
  lockWriteChain = run.catch(() => undefined)
  return run
}

/**
 * Resolve the global lock path exactly as the skills CLI does.
 * Read at call time, not cached, because `XDG_STATE_HOME` is an environment
 * input that can differ between processes.
 * @returns Absolute path to the lock file the CLI would read.
 * @example getSkillLockPath() // => '/Users/me/.agents/.skill-lock.json'
 */
export function getSkillLockPath(): AbsolutePath {
  const xdgStateHome = process.env.XDG_STATE_HOME
  // xdgStateHome is string | undefined.
  return match(xdgStateHome)
    .with(undefined, '', () =>
      toAbsolutePath(join(homedir(), '.agents', LOCK_FILE)),
    )
    .with(P.string, (xdgStateHome) =>
      toAbsolutePath(join(xdgStateHome, 'skills', LOCK_FILE)),
    )
    .exhaustive()
}

/**
 * Tell whether there is a skill lock to show. `getSourceStats` asks at launch
 * and on every Refresh, so the sidebar button follows the file.
 * @returns The path that {@link getSkillLockPath} gives, or null when no file is
 *   there or its folder cannot be read.
 * @example await findSkillLockPath() // => '/Users/me/.agents/.skill-lock.json'
 */
export async function findSkillLockPath(): Promise<AbsolutePath | null> {
  const lockPath = getSkillLockPath()
  try {
    return (await fs.stat(lockPath)).isFile() ? lockPath : null
  } catch {
    return null
  }
}

/**
 * Read the skill lock as text, for the dialog that shows it. It never parses,
 * repairs or writes the file, so broken JSON appears as it is.
 * @returns The text, or an error code; it never rejects.
 * @example await readSkillLockText() // => { status: 'ready', kind: 'text', data: { ... } }
 */
export async function readSkillLockText(): Promise<SkillFileRead> {
  try {
    // The reader refuses symlinks, and people do link this file into a dotfiles folder.
    const target = toAbsolutePath(await fs.realpath(getSkillLockPath()))
    const read = await readSkillFileDetailed(
      toAbsolutePath(dirname(target)),
      target,
    )
    // A link to an image is no skill lock, and there is no text to show.
    // read is SkillFileRead.
    return match(read)
      .returnType<SkillFileRead>()
      .with({ status: 'ready', kind: 'image' }, () => ({
        status: 'error',
        code: 'denied',
      }))
      .with(
        { status: 'error' },
        { status: 'ready', kind: 'text' },
        (read) => read,
      )
      .exhaustive()
  } catch (error) {
    return { status: 'error', code: skillFilesErrorCode(error) }
  }
}

/**
 * Pre-operation state of the lock, held so a killed CLI cannot leave it torn.
 * `untrusted` covers both "already unparseable" and "could not be read at all":
 * in neither case do we hold bytes worth putting back.
 */
type LockSnapshot =
  | { status: 'intact'; bytes: SkillLockText }
  | { status: 'absent' }
  | { status: 'untrusted' }

/**
 * Capture the lock exactly as it stands before an operation that may be killed.
 * Never throws: a snapshot we cannot take only costs the restore. An operation
 * that needs the lock reads it itself and refuses when it cannot.
 * @returns The bytes to put back, `absent` when no lock exists yet, or `untrusted`.
 * @example await snapshotLock() // => { status: 'absent' }
 */
async function snapshotLock(): Promise<LockSnapshot> {
  let bytes: SkillLockText
  try {
    // A snapshot that cannot decode exactly cannot be put back byte-for-byte,
    // so it must never become the restore source for a torn batch.
    const decoded = decodeUtf8Lossless(await fs.readFile(getSkillLockPath()))
    if (decoded === undefined) return { status: 'untrusted' }
    bytes = decoded
  } catch (error) {
    // No lock yet is the normal state of a fresh install, not a failed read.
    // isMissingPathError(error) is boolean.
    return match(isMissingPathError(error))
      .returnType<LockSnapshot>()
      .with(true, () => ({ status: 'absent' }))
      .with(false, () => {
        console.warn('skillLockService: lock snapshot failed', {
          code: errorCode(error),
          message: extractErrorMessage(error),
        })
        return { status: 'untrusted' }
      })
      .exhaustive()
  }
  // Raw envelope validation, deliberately NOT {@link readSkillLockKeys}: that
  // reports a lock written by a NEWER CLI as unavailable, and treating that as
  // damage here would clobber a legitimate write with our stale copy. Bare `{}`
  // is not a legitimate empty lock; the real empty state is `{version,skills:{}}`.
  // isSkillLockEnvelopeBytes(bytes) is boolean.
  return match(isSkillLockEnvelopeBytes(bytes))
    .returnType<LockSnapshot>()
    .with(false, () => ({ status: 'untrusted' }))
    .with(true, () => ({ status: 'intact', bytes }))
    .exhaustive()
}

/**
 * Put the pre-operation lock back when the operation left the file unparseable.
 * The user can still run `npx skills` side-by-side with this app, and the
 * CLI writes the lock with no temp+rename, so a crash or signal landing
 * between its `O_TRUNC` open and the write loses every install
 * record — a truncated lock reads as an EMPTY one. Repairs damage only: a
 * legitimately emptied lock is still valid JSON (`{version, skills:{}}`), so
 * this can never undo a real write. Never throws, because it is awaited from a
 * `finally` where a rejection would mask the operation's own error.
 * @param snapshot - What {@link snapshotLock} saw before the operation ran.
 * @returns Promise that resolves once the lock is repaired, or left alone.
 * @example await restoreLockIfTorn({ status: 'absent' })
 */
async function restoreLockIfTorn(snapshot: LockSnapshot): Promise<void> {
  if (snapshot.status === 'untrusted') return
  const lockPath = getSkillLockPath()
  try {
    await fs.lstat(`${lockPath}.publication-journal`)
    // A publication journal that v0.37.0 left behind owns reconciliation. Restoring even a newer
    // row-checkpoint snapshot here could hide the tree-consistent roll-forward
    // state that the journal is preserving.
    return
  } catch (error) {
    if (!isMissingPathError(error)) {
      // Unknown journal state is not proof that snapshot restoration is safe.
      // Defer fail-closed; this finalizer must never mask the operation's error.
      /* v8 ignore start -- kernel-fault rethrow guard: only an unusual fs error (EIO/EMFILE/EPERM) reaches this branch; real-fs tests cannot fail the syscall deterministically on demand */
      console.warn('skillLockService: publication journal probe failed', {
        code: errorCode(error),
        message: extractErrorMessage(error),
      })
      return
      /* v8 ignore stop */
    }
  }
  let current: SkillLockText
  try {
    // Decode strictly: lossy replacement would certify malformed bytes as an
    // intact envelope and skip the repair that damage actually needs.
    const decoded = decodeUtf8Lossless(await fs.readFile(lockPath))
    if (decoded === undefined) {
      current = toSkillLockText('')
    } else {
      current = decoded
    }
  } catch {
    // Missing is the state a fresh install starts from, and a lock we cannot
    // read is not something a blind overwrite can improve.
    return
  }
  if (isSkillLockEnvelopeBytes(current)) return
  // Anything syntactically valid but not a lock envelope (`{}` being the common
  // case) is damage for recovery purposes, not a legitimate emptied lock.

  try {
    if (snapshot.status === 'absent') {
      await repairTornLockToAbsent(lockPath)
      return
    }
    await repairTornLockFromSnapshot(lockPath, snapshot.bytes)
  } catch (error) {
    console.error('skillLockService: torn lock could not be repaired', {
      code: errorCode(error),
      message: extractErrorMessage(error),
    })
  }
}

/** Repair the special first-install case whose authoritative state is an absent lock. */
async function repairTornLockToAbsent(lockPath: AbsolutePath): Promise<void> {
  // Missing and an empty v3 lock are semantically equivalent to the CLI, but
  // only the latter can act as a durable checkpoint for incident-scoped
  // occupant metadata. Defer to an existing incident checkpoint: inside this
  // batch it is strictly newer than absence, and rewriting it would invalidate
  // every occupant binding recorded against the incident.
  const emptyCheckpoint = toSkillLockText(
    JSON.stringify({ version: 3, skills: {} }, null, 2),
  )
  const incidentBytes = await readTornLockRecoverySnapshot(lockPath)
  if (incidentBytes === null) {
    await advanceTornLockRecoveryCheckpoint(lockPath, emptyCheckpoint)
  }
  // Every repair decision — completing writers, evidence conflicts, union
  // precedence, and retirement preservation — lives in the shared incident
  // reconciliation. Duplicating any of it here diverged and lost rows.
  await reconcileTornLockRecoveryForWrite(lockPath)
  console.warn('skillLockService: removed a torn lock a killed write left')
}

/** Repair a confirmed non-envelope occupant from the durable pre-operation bytes. */
async function repairTornLockFromSnapshot(
  lockPath: AbsolutePath,
  snapshotBytes: SkillLockText,
): Promise<void> {
  // An existing `.recovering` inside this batch is newer than the batch
  // snapshot: entry reconciliation already ran, so any surviving checkpoint was
  // advanced during this operation and may carry external rows the snapshot
  // never saw. Defer to that incident authority instead of rewinding it — and
  // never rewrite its inode, or every recorded occupant binding invalidates.
  const incidentBytes = await readTornLockRecoverySnapshot(lockPath)
  if (incidentBytes === null) {
    await advanceTornLockRecoveryCheckpoint(lockPath, snapshotBytes)
  }
  // Shared incident reconciliation owns every decision from here: late-valid
  // documents, writers completing inside moved inodes, union precedence over
  // the checkpoint rows, and retirement only once preservation is proven.
  await reconcileTornLockRecoveryForWrite(lockPath)
  console.warn('skillLockService: restored a torn lock from its snapshot')
}

function sanitizeName(name: string): SkillFolderName {
  return managerSanitizeName(name)
}

/** Outcome of reading the lock: keys, or an honest "we could not tell". */
type LockReadResult =
  { status: 'ok'; keys: SkillName[] } | { status: 'unavailable' }

/**
 * Read the raw skill keys out of the global lock.
 * A missing file is `ok` with no keys (fresh install). Anything we cannot
 * parse is `unavailable` rather than an empty list — an empty list would be
 * diffed against the disk and reported as "nothing installed", and callers
 * would offer to delete records that may all still be valid.
 * @returns Lock keys, or `unavailable` when the file cannot be trusted.
 * @example await readSkillLockKeys() // => { status: 'ok', keys: ['tdd-workflow'] }
 */
async function readSkillLockKeys(): Promise<LockReadResult> {
  const lockPath = getSkillLockPath()
  let content: string
  try {
    content = await fs.readFile(lockPath, 'utf-8')
  } catch (error) {
    // No lock yet is a normal state, but a torn-recovery checkpoint may be the
    // only visible copy during its deliberate vacancy. Anything else (EACCES,
    // EIO) is not empty-lock evidence.
    if (isMissingPathError(error)) {
      try {
        // A v0.37.0 update that quit between moving the live lock aside and
        // publishing the new one leaves no lock file: treating that as an empty
        // lock would report every row mid-commit as uninstalled. The fallback
        // is journal-aware and throws when a journal exists but cannot be
        // trusted — uncertainty must surface as unavailable, never as empty.
        const fallback = await readJournalFallback(lockPath)
        if (fallback === null) return { status: 'ok', keys: [] }
        content = fallback
      } catch (recoveryError) {
        /* v8 ignore start -- kernel-fault rethrow guard: only an unusual fs error (EIO/EMFILE/EPERM) reaches this branch; real-fs tests cannot fail the syscall deterministically on demand */
        console.error('skillLockService: lock recovery unreadable', {
          code: errorCode(recoveryError),
          message: extractErrorMessage(recoveryError),
        })
        return { status: 'unavailable' }
        /* v8 ignore stop */
      }
    } else {
      console.error('skillLockService: lock unreadable', {
        code: errorCode(error),
        message: extractErrorMessage(error),
      })
      return { status: 'unavailable' }
    }
  }

  try {
    const parsed = skillLockSchema.safeParse(JSON.parse(content))
    // parsed.success is boolean.
    return match(parsed)
      .returnType<LockReadResult>()
      .with({ success: false }, () => ({ status: 'unavailable' }))
      .with({ success: true }, (parsed) => {
        // The CLI wipes any lock below its current version, so those entries can
        // never be reinstalled — nothing to prune, and nothing is wrong.
        if (parsed.data.version < SUPPORTED_LOCK_VERSION) {
          return { status: 'ok', keys: [] }
        }
        // A newer CLI wrote a format this build has never seen. Its keys may not
        // map onto directories the way `sanitizeName` assumes here, so this is the
        // same "one side of the comparison is missing" case as an unreadable file:
        // report nothing rather than prune against a guess.
        if (parsed.data.version > SUPPORTED_LOCK_VERSION) {
          return { status: 'unavailable' }
        }
        return {
          status: 'ok',
          keys: Object.keys(parsed.data.skills).map(toSkillName),
        }
      })
      .exhaustive()
  } catch (error) {
    console.error('skillLockService: lock is not valid JSON', {
      message: extractErrorMessage(error),
    })
    return { status: 'unavailable' }
  }
}

/** Whether a skill's source directory is gone, still there, or unknowable. */
type SourcePresence = 'absent' | 'present' | 'unknown'

/**
 * Probes a skill's source directory; both the scan and the prune revalidation
 * call it before treating a lock record as stale. Three-valued on purpose — a
 * permission or I/O failure must never read as "deleted", and must not read as
 * "still installed" either, because that is a benign no-op the UI hides.
 * @param path - Absolute path to probe.
 * @returns
 * - `'absent'`: ENOENT/ENOTDIR, the path provably cannot exist
 * - `'present'`: the stat succeeded
 * - `'unknown'`: any other error (EACCES, EIO, ELOOP) — we could not find out
 * @example await probeSourcePresence('/Users/me/.agents/skills/gone') // => 'absent'
 */
async function probeSourcePresence(
  path: AbsolutePath,
): Promise<SourcePresence> {
  try {
    await fs.stat(path)
    return 'present'
  } catch (error) {
    // isMissingPathError(error) is boolean.
    return match(isMissingPathError(error))
      .returnType<SourcePresence>()
      .with(true, () => 'absent')
      .with(false, () => 'unknown')
      .exhaustive()
  }
}

/** Outcome of reading the trash: staged directory names, or "we could not tell". */
type TrashReadResult =
  { status: 'ok'; dirNames: Set<SkillFolderName> } | { status: 'unavailable' }

/**
 * True when a trash entry carries the terminal manual-recovery marker.
 * Read by {@link readTrashedSourceDirNames} before the manifest, because a
 * marked entry can legitimately have none — both source-backed writers of the
 * marker fire on paths where the manifest was never written.
 * @param entryDir - Trash entry directory under `TRASH_DIR`.
 * @returns true only on proof the marker is there.
 * @example await isManualRecoveryEntry('/Users/me/.agents/.trash/2026-...') // => false
 */
async function isManualRecoveryEntry(entryDir: AbsolutePath): Promise<boolean> {
  try {
    await fs.access(join(entryDir, MANUAL_RECOVERY_MARKER))
    return true
  } catch {
    // Absent, or unreadable. Neither is proof of a terminal entry, so fall
    // through to the caller's manifest read — that path already fails closed.
    return false
  }
}

/**
 * Directory names currently staged in the trash, from each entry's manifest.
 * A skill waiting out its undo window still has a lock record doing its job, so
 * it must be excluded from detection. Local-only tombstones never had a source
 * directory and so never had a lock record.
 * @returns
 * - `ok` with the staged source-directory basenames when the trash was readable
 * - `ok` with an empty set when there is no trash directory at all (fresh install)
 * - `unavailable` when the trash exists but cannot be read — reporting an empty
 *   set there would flag every skill mid-undo as stale, and Undo would then
 *   restore it with its lock record already pruned
 * @example await readTrashedSourceDirNames() // => { status: 'ok', dirNames: Set { 'theme-generator' } }
 */
async function readTrashedSourceDirNames(): Promise<TrashReadResult> {
  const dirNames = new Set<SkillFolderName>()
  let entries: string[]
  try {
    entries = await fs.readdir(TRASH_DIR)
  } catch (error) {
    // No trash directory is the normal state: nothing is staged for undo.
    // isMissingPathError(error) is boolean.
    return match(isMissingPathError(error))
      .returnType<TrashReadResult>()
      .with(true, () => ({ status: 'ok', dirNames }))
      .with(false, () => {
        console.error('skillLockService: trash unreadable', {
          code: errorCode(error),
          message: extractErrorMessage(error),
        })
        return { status: 'unavailable' }
      })
      .exhaustive()
  }

  // Set by the reads below rather than returned, because one blind entry
  // invalidates the whole set, not just its own name.
  let hasUnreadableEntry = false
  const manifests = await Promise.all(
    entries.map(async (entryName) => {
      const entryDir = toAbsolutePath(join(TRASH_DIR, entryName))
      // Checked BEFORE the manifest, and it is load-bearing. Both source-backed
      // writers of this marker (`trashService` at the source-move failure and
      // at the entry-publish rollback) fire on paths where the manifest was
      // never written, so without this the ENOENT below reads as "one of our
      // own entries with a lost manifest" and takes the whole scan to
      // `unavailable` — permanently, since `startupCleanup` deliberately never
      // sweeps a marked entry.
      //
      // Returning null also stops the entry counting as "still restorable":
      // its automatic restore already failed for good, so holding the lock
      // record alive just lets `skills -g update` reinstall a deleted skill.
      // Where the source is still at its original path (the EXDEV arm), the
      // per-key presence probe already keeps that record out of the stale list.
      // await isManualRecoveryEntry(entryDir) is boolean.
      return match(await isManualRecoveryEntry(entryDir))
        .with(true, async () => null)
        .with(false, async () => {
          let raw: string
          try {
            raw = await fs.readFile(join(entryDir, 'manifest.json'), 'utf-8')
          } catch (error) {
            // A foreign file in the trash simply has no manifest. Any other read
            // failure is an entry we cannot see into, and it may be the one holding
            // the lock record for a skill still inside its undo window.
            //
            // A MISSING manifest is only benign when the entry is not ours.
            // `moveToTrash` now builds each entry under a staged name and publishes
            // it with one rename, so a published entry always carries its manifest.
            // Two cases still reach here: an entry written by the pre-staging build
            // that was killed mid-move, and one whose manifest was deleted or
            // truncated after the fact. Both may still hold a skill whose undo is
            // live, and treating them as foreign would drop it.
            // Only our entries carry a parseable tombstone id as their name; a
            // half-built `.staging-` entry deliberately does not, because a leaked
            // one would otherwise take this scan to `unavailable` for good.
            if (
              isMissingPathError(error) &&
              tombstoneIdSchema.safeParse(entryName).success
            ) {
              hasUnreadableEntry = true
              return null
            }
            if (!isMissingPathError(error)) {
              console.error('skillLockService: trash entry unreadable', {
                entryName,
                code: errorCode(error),
                message: extractErrorMessage(error),
              })
              hasUnreadableEntry = true
            }
            return null
          }
          try {
            return manifestSchema.parse(JSON.parse(raw))
          } catch {
            // Unparseable manifest: Undo reads the same file, so it could not
            // restore this entry either. It is holding nothing back.
            return null
          }
        })
        .exhaustive()
    }),
  )
  if (hasUnreadableEntry) return { status: 'unavailable' }

  for (const manifest of manifests) {
    // manifest?.kind is 'source-backed' | 'local-only' | undefined.
    match(manifest)
      .with({ kind: 'source-backed' }, (manifest) => {
        dirNames.add(toSkillFolderName(basename(manifest.sourcePath)))
      })
      .with(null, { kind: 'local-only' }, () => undefined)
      .exhaustive()
  }
  return { status: 'ok', dirNames }
}

/**
 * Map each lock key to the directory the CLI would have installed it into,
 * dropping keys whose sanitized form collides with another key's. A collision
 * makes "does this directory exist" ambiguous, and prune is not allowed to
 * guess about deletion.
 * @param keys - Raw lock keys.
 * @returns Unambiguous directory name to lock key pairs.
 * @example buildUniqueDirNameIndex(['a', 'A']) // => Map {}
 */
export function buildUniqueDirNameIndex(
  keys: readonly SkillName[],
): Map<SkillFolderName, SkillName> {
  const byDirName = new Map<SkillFolderName, SkillName>()
  const collided = new Set<SkillFolderName>()
  for (const key of keys) {
    const dirName = sanitizeName(key)
    if (byDirName.has(dirName)) {
      collided.add(dirName)
      continue
    }
    byDirName.set(dirName, key)
  }
  for (const dirName of collided) byDirName.delete(dirName)
  return byDirName
}

/**
 * Find the lock key that owns a source directory, if any.
 * The eviction hook only knows the directory it just deleted; the CLI needs
 * the raw key back (`removeSkillFromLock` looks up `lock.skills[name]` by raw
 * name), so the mapping has to be inverted through `sanitizeName`.
 *
 * Reads inside {@link runLockWrite}: the CLI's own `writeSkillLock` is a plain
 * `writeFile`, so a read racing an install can land on a half-written file and
 * return null. Here that is unrecoverable rather than merely wrong — the trash
 * entry that would re-queue the prune is already evicted, so the record is
 * stranded until the user notices it in the dashboard. Nesting is safe: every
 * `evict` caller is a detached timer or the startup sweep, none of them holding
 * the mutex.
 * @param dirName - Basename of the source directory that was removed.
 * @returns The raw lock key, or null when nothing tracks that directory.
 * @example await resolveLockKeyForDirectory('ce-review') // => 'CE:Review'
 */
export async function resolveLockKeyForDirectory(
  dirName: SkillFolderName,
): Promise<SkillName | null> {
  return runLockWrite(async () => {
    // The manager reader exposes the validated journal view during a deliberate
    // vacancy. A raw live-path read would incorrectly report that tracked skill
    // as absent and let trash eviction skip its prune.
    const lock = await readSkillLock()
    return (
      buildUniqueDirNameIndex(Object.keys(lock.skills) as SkillName[]).get(
        dirName,
      ) ?? null
    )
  })
}

/**
 * True when any agent still holds a REAL directory under this skill name.
 *
 * `skills remove --global` deletes `<agent globalSkillsDir>/<name>` for EVERY
 * agent with `rm(recursive, force)` and no symlink check (upstream
 * `remove.ts:267-269` at v1.5.23), and only the universal-source agents point
 * that at `~/.agents/skills` — `claude-code` resolves to `~/.claude/skills`,
 * `continue` to `~/.continue/skills`. A real directory there is the user's own
 * content, which {@link moveToTrash} deliberately preserves when it skips
 * non-symlinks. Delegating anyway would destroy it with no tombstone and no
 * undo, so a name is only ever handed to the CLI once every agent-side path
 * is proven to be a symlink or absent.
 *
 * `lstat`, never `stat`: `stat` follows the link and reports a healthy symlink
 * as a directory, which would refuse every legitimate prune instead.
 * @param dirName - Sanitized directory name, matching what the CLI resolves.
 * @returns true when at least one agent holds real content under this name.
 * @example await holdsRealAgentDirectory('tdd-workflow') // => false
 */
async function holdsRealAgentDirectory(
  dirName: SkillFolderName,
): Promise<boolean> {
  const perAgent = await Promise.all(
    AGENT_DEFINITIONS.map(async (agent) => {
      try {
        const stats = await fs.lstat(
          join(resolveAgentSkillsPath(agent.installDir), dirName),
        )
        return !stats.isSymbolicLink()
      } catch (error) {
        // Absent is safe — nothing there to destroy. Anything else is doubt,
        // and doubt must block a delete rather than wave it through.
        return !isMissingPathError(error)
      }
    }),
  )
  return perAgent.includes(true)
}

/**
 * Tell whether Protect guards anything with this name: the missing shared folder
 * itself, or an agent link that Restore still needs. The scan and the prune both
 * ask, so the dashboard never offers a record that the prune would refuse.
 * @param dirName - Sanitized directory name, matching what the CLI resolves.
 * @returns true when at least one place under this name must stay, or cannot be read.
 * @example await isKeptByProtect('rex') // => false
 */
async function isKeptByProtect(dirName: SkillFolderName): Promise<boolean> {
  const folders = new Set([
    SOURCE_DIR,
    ...AGENT_DEFINITIONS.flatMap(({ installDir, scanDir }) =>
      [installDir, scanDir].map(resolveAgentSkillsPath),
    ),
  ])
  try {
    const guarded = await findProtectedPaths(
      [...folders].map((folder) => toAbsolutePath(join(folder, dirName))),
    )
    return guarded.size > 0
  } catch (error) {
    // As in {@link holdsRealAgentDirectory}: doubt keeps this one name, and the
    // others go on.
    console.warn('skillLockService: could not ask Protect about a name', {
      name: dirName,
      message: extractErrorMessage(error),
    })
    return true
  }
}

/**
 * Probe the source root so a missing or unreadable root is never mistaken for
 * "every skill was deleted". Shared by {@link scanStaleLockEntries} and
 * {@link pruneLockEntries} deliberately: when only the scan checked it, the two
 * disagreed — the scan refused to report anything while the prune treated the
 * whole lock as stale and deleted it.
 * @returns true when the root exists and is a directory.
 * @example await isSourceRootReadable() // => true
 */
async function isSourceRootReadable(): Promise<boolean> {
  try {
    const stats = await fs.stat(SOURCE_DIR)
    return stats.isDirectory()
  } catch (error) {
    console.error('skillLockService: source dir unreadable', {
      code: errorCode(error),
      message: extractErrorMessage(error),
    })
    return false
  }
}

/**
 * Find every lock record whose skill is gone from disk for good.
 * Runs when the dashboard asks for a health count. It adds no deletions of its
 * own, but it does drain the prune the trash already queued (see
 * {@link flushPruneQueue}) so the count describes the lock as it will settle rather
 * than mid-eviction. Returns `unavailable` rather than a count whenever the
 * source directory, the trash, or the lock itself cannot be read: with one side
 * of the diff missing, every record on the other side looks stale.
 * @returns Raw lock keys safe to prune, or `unavailable`.
 * @example await scanStaleLockEntries() // => { status: 'ok', names: ['old-skill'] }
 */
export async function scanStaleLockEntries(): Promise<StaleLockScanResult> {
  // Settle the queue before reading. A scan fired just after the undo window
  // expires would otherwise report records that are milliseconds away from
  // removal, offering the user a CTA for work already in flight. Only names
  // whose trash entry is already gone can be queued, so this can never cut an
  // undo short. Draining is exact where a timed delay would only be a guess.
  await flushPruneQueue()
  // Read through the same queue every lock write uses, so this app's own
  // writes are never observed half-done.
  const lock = await runLockWrite(readSkillLockKeys)
  // lock.status is 'unavailable' | 'ok'.
  return match(lock)
    .returnType<Promise<StaleLockScanResult>>()
    .with({ status: 'unavailable' }, async () => ({ status: 'unavailable' }))
    .with({ status: 'ok' }, async (lock) => {
      if (lock.keys.length === 0)
        return { status: 'ok', names: [], unprunable: [] }

      // Probe the source root first. If it is missing or unreadable, every lookup
      // below would report ENOENT and the whole lock would present as stale.
      if (!(await isSourceRootReadable())) return { status: 'unavailable' }

      const byDirName = buildUniqueDirNameIndex(lock.keys)

      // `buildUniqueDirNameIndex` deletes every directory name two keys claim, so
      // a key with no entry there is exactly a collided one. Reported rather than
      // dropped: silently omitting them is what left a colliding pair unprunable
      // with nothing in the UI saying why, while `skills -g update` kept
      // resurrecting both. No extra I/O — the index is already built.
      const collided: UnprunableLockEntry[] = lock.keys
        .filter((key) => !byDirName.has(sanitizeName(key)))
        .map((name) => ({ name, reason: 'name-collision' }))

      // Probe absence FIRST, read the trash SECOND. The order is load-bearing and
      // must not be swapped back: a delete landing mid-scan moves the source dir
      // away and stages a tombstone, so reading the trash first would miss the new
      // entry and then see the directory gone — reporting a skill the user can
      // still Undo as stale. With the trash as the later observation, anything that
      // entered it during the scan is still caught.
      const absentDirNames = new Set<string>()
      await Promise.all(
        Array.from(byDirName.keys(), async (dirName) => {
          // Only provable absence counts. `unknown` stays out of the stale list for
          // the same reason it blocks a prune: doubt is not evidence of deletion.
          if (
            (await probeSourcePresence(
              toAbsolutePath(join(SOURCE_DIR, dirName)),
            )) === 'absent'
          ) {
            absentDirNames.add(dirName)
          }
        }),
      )

      const trashed = await readTrashedSourceDirNames()
      if (trashed.status !== 'ok') return { status: 'unavailable' }

      const stale: SkillName[] = []
      for (const [dirName, key] of byDirName) {
        // Still restorable from the trash: the record is not stale yet.
        if (!absentDirNames.has(dirName) || trashed.dirNames.has(dirName))
          continue
        // Restorable from a backup of Protect. Offering it would only be skipped.
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- runs only for names already proven absent, which are normally none.
        if (await isKeptByProtect(dirName)) continue
        stale.push(key)
      }

      // Runs over the already-proven-stale list ONLY, never the whole lock. Each
      // call is one `lstat` per agent, and this scan fires on a timer and on every
      // refresh — over every key it would be a filesystem storm, over a stale list
      // that is normally empty it costs nothing. The prune keeps its own copy of
      // this check as the TOCTOU backstop; this one exists so the user is told
      // BEFORE clicking a button that would only ever report a failure.
      const holdsAgentCopy = await Promise.all(
        stale.map(async (key) => holdsRealAgentDirectory(sanitizeName(key))),
      )

      const names = stale.filter((_, index) => !holdsAgentCopy[index])
      const unprunable: UnprunableLockEntry[] = [
        ...collided,
        ...stale
          .filter((_, index) => holdsAgentCopy[index])
          .map((name): UnprunableLockEntry => ({ name, reason: 'agent-copy' })),
      ]

      return {
        status: 'ok',
        names: names.sort(),
        // Code-unit order, matching `names.sort()` above. `localeCompare` would
        // order these differently under the renderer's ICU than under the node
        // test lane, which is not something a result shape should depend on.
        unprunable: unprunable.sort((a, b) =>
          a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
        ),
      }
    })
    .exhaustive()
}

/**
 * Remove lock records through the in-app skill manager's `remove`.
 *
 * Runs inside {@link runLockWrite}, and revalidates INSIDE that lock: a name is
 * dropped when its record already went away, when another key has come to share
 * its directory name, and when its directory came back
 * (a reinstall during the undo window would otherwise be destroyed by a delete
 * request that is no longer true). Success is decided by re-reading the lock
 * afterwards, because `remove` reports a failure per skill and does not throw.
 * @param requested - Raw lock keys to remove.
 * @returns Which names were pruned, skipped as no longer applicable, or failed.
 * @example await pruneLockEntries(['old-skill']) // => { pruned: ['old-skill'], skipped: [], failed: [] }
 */
export async function pruneLockEntries(
  requested: readonly SkillName[],
): Promise<PruneLockEntriesResult> {
  return runInProtectionQueue(async () => pruneInsideQueue(requested))
}

/**
 * The prune itself. {@link pruneLockEntries} calls it from inside the protection
 * queue, which always comes before the lock queue, so the two never wait for each other.
 */
async function pruneInsideQueue(
  requested: readonly SkillName[],
): Promise<PruneLockEntriesResult> {
  return runLockWrite(async (advanceSnapshot) => {
    const empty: PruneLockEntriesResult = {
      pruned: [],
      skipped: [],
      failed: [],
    }
    // requested is readonly SkillName[].
    return match(requested)
      .with([], async () => empty)
      .with([P._, ...P.array()], async () => {
        const before = await readSkillLockKeys()
        // before.status is 'unavailable' | 'ok'.
        return match(before)
          .with({ status: 'unavailable' }, async () => ({
            ...empty,
            failed: [...requested],
          }))
          .with({ status: 'ok' }, async (before) => {
            // The same root probe the scan performs, for the same reason. Without it an
            // unmounted volume or a renamed root makes every per-skill stat ENOENT, so
            // every requested key looks provably absent and the entire lock is pruned.
            // await isSourceRootReadable() is boolean.
            return match(await isSourceRootReadable())
              .with(false, async () => ({ ...empty, failed: [...requested] }))
              .with(true, async () => {
                const tracked = new Set(before.keys)
                // Rebuilt from the lock as it is NOW, not as the scan saw it. Between scan
                // and confirm another key can appear that sanitizes to the same directory,
                // and upstream `removeSkillFromLock` is last-write-wins over sanitized
                // names — delegating then would delete the OTHER record.
                const unambiguousOwners = buildUniqueDirNameIndex(before.keys)
                const targets: SkillName[] = []
                const skipped: SkillName[] = []
                // Records we could neither confirm stale nor clear. They belong in
                // `failed`, never in `skipped`: per {@link PruneLockEntriesResult}
                // `skipped` is a benign no-op the UI reports as "the skill came back",
                // while these are still stale and the user has to see that.
                const unverifiable: SkillName[] = []
                // Kept apart from `unverifiable` even though both end in `failed`: this is
                // "two records claim one directory", a state the user can act on by
                // renaming, not an I/O error that might clear itself. The split is also the
                // seam the scan-side half lands on — see TODOS.md P2, which needs this
                // distinction to reach the dashboard as its own status.
                const collided: SkillName[] = []
                for (const name of requested) {
                  // Already gone from the lock — nothing to remove, and nothing is wrong.
                  if (!tracked.has(name)) {
                    skipped.push(name)
                    continue
                  }
                  // Another key now owns this directory name too, so "does its source
                  // exist" no longer answers anything about THIS record.
                  if (unambiguousOwners.get(sanitizeName(name)) !== name) {
                    collided.push(name)
                    continue
                  }
                  // react-doctor-disable-next-line react-doctor/async-await-in-loop -- revalidation must stay inside the lock-write mutex; a Promise.all here would still be serialized by it and the batch is at most a screenful of names.
                  const presence = await probeSourcePresence(
                    toAbsolutePath(join(SOURCE_DIR, sanitizeName(name))),
                  )
                  // The skill came back on disk, so the record is live again.
                  // presence is SourcePresence.
                  match(presence)
                    .with('present', () => {
                      skipped.push(name)
                    })
                    .with('absent', () => {
                      targets.push(name)
                    })
                    .with('unknown', () => {
                      unverifiable.push(name)
                    })
                    .exhaustive()
                }

                // targets is SkillName[].
                return match(targets)
                  .with([], async () => ({
                    ...empty,
                    skipped,
                    failed: [...unverifiable, ...collided],
                  }))
                  .with([P._, ...P.array()], async () => {
                    // Absence was probed above; read the trash AFTER it. Same load-bearing
                    // order as {@link scanStaleLockEntries} and it must not be swapped: a
                    // delete landing mid-revalidation stages a tombstone, and only with the
                    // trash as the later observation is that new entry still seen.
                    // `moveToTrash` does not join this mutex, so such a delete really can land
                    // here — "delete X, reinstall X, delete X again" leaves the first
                    // eviction's queued prune pointing at a record the second delete can still
                    // restore.
                    const trashed = await readTrashedSourceDirNames()
                    // Fail closed. The scan reports nothing when the trash is unreadable; here
                    // the same doubt must block a delete, never authorize one. The blocked
                    // names go to `failed`, not `skipped`: per {@link PruneLockEntriesResult}
                    // `skipped` means "dropped before the call" (untracked, or the skill came
                    // back) and the UI reports it as a benign no-op, while these records are
                    // still stale and unverifiable — the user has to see that.
                    // trashed.status is 'unavailable' | 'ok'.
                    return match(trashed)
                      .with({ status: 'unavailable' }, async () => ({
                        ...empty,
                        skipped,
                        failed: [...unverifiable, ...collided, ...targets],
                      }))
                      .with({ status: 'ok' }, async (trashed) => {
                        const removable: SkillName[] = []
                        for (const name of targets) {
                          // Still restorable: a newer delete of this name is inside its undo
                          // window, so pruning now would strand the skill it brings back.
                          // The same goes for a protected skill that Restore can bring back: a prune
                          // would delete the agent links that Restore needs.
                          const dirName = sanitizeName(name)
                          if (
                            trashed.dirNames.has(dirName) ||
                            // react-doctor-disable-next-line react-doctor/async-await-in-loop -- like the checks above, this must stay inside the lock-write mutex.
                            (await isKeptByProtect(dirName))
                          ) {
                            skipped.push(name)
                          } else removable.push(name)
                        }

                        // removable is SkillName[].
                        return match(removable)
                          .with([], async () => ({
                            ...empty,
                            skipped,
                            failed: [...unverifiable, ...collided],
                          }))
                          .with([P._, ...P.array()], async () => {
                            // Last line before an irreversible delegation. See
                            // {@link holdsRealAgentDirectory}: the CLI would recursively delete this
                            // name out of every agent directory, symlink or not.
                            const delegable: SkillName[] = []
                            const refused: SkillName[] = []
                            for (const name of removable) {
                              // react-doctor-disable-next-line react-doctor/async-await-in-loop -- the check must stay inside the lock-write mutex, and the batch is at most a screenful of names.
                              // holdsRealAgentDirectory() is boolean.
                              match(
                                await holdsRealAgentDirectory(
                                  sanitizeName(name),
                                ),
                              )
                                .with(true, () => {
                                  refused.push(name)
                                })
                                .with(false, () => {
                                  delegable.push(name)
                                })
                                .exhaustive()
                            }

                            // delegable is SkillName[].
                            return match(delegable)
                              .with([], async () => ({
                                ...empty,
                                skipped,
                                failed: [
                                  ...unverifiable,
                                  ...collided,
                                  ...refused,
                                ],
                              }))
                              .with([P._, ...P.array()], async () => {
                                // Raw keys, not sanitized — the CLI looks the record up by raw name and
                                // sanitizes internally when it resolves paths.
                                await skillManager.remove(delegable, {
                                  onLockCommit: advanceSnapshot,
                                })

                                const after = await readSkillLockKeys()
                                // after.status is 'unavailable' | 'ok'.
                                return match(after)
                                  .with({ status: 'unavailable' }, () => ({
                                    pruned: [],
                                    skipped,
                                    failed: [
                                      ...unverifiable,
                                      ...collided,
                                      ...delegable,
                                      ...refused,
                                    ],
                                  }))
                                  .with({ status: 'ok' }, (after) => {
                                    const survivors = new Set(after.keys)
                                    return {
                                      pruned: delegable.filter(
                                        (name) => !survivors.has(name),
                                      ),
                                      skipped,
                                      failed: [
                                        ...unverifiable,
                                        ...collided,
                                        ...delegable.filter((name) =>
                                          survivors.has(name),
                                        ),
                                        ...refused,
                                      ],
                                    }
                                  })
                                  .exhaustive()
                              })
                              .exhaustive()
                          })
                          .exhaustive()
                      })
                      .exhaustive()
                  })
                  .exhaustive()
              })
              .exhaustive()
          })
          .exhaustive()
      })
      .exhaustive()
  })
}

/**
 * Queue a lock key for the next batched prune. Called from trash eviction, the
 * moment a deletion stops being undoable.
 *
 * Fire-and-forget by design: eviction runs in a detached timer with nothing
 * awaiting it, so a failure is logged and the record is left for the
 * dashboard's stale-entry row to offer again.
 * @param name - Raw lock key whose skill was just evicted.
 * @example queuePrune('theme-generator')
 */
export function queuePrune(name: SkillName): void {
  pruneQueue.add(name)
  // pruneFlushTimer is Timeout | null.
  match(pruneFlushTimer)
    .with(P.nonNullable, (pruneFlushTimer) => {
      clearTimeout(pruneFlushTimer)
    })
    .with(null, () => undefined)
    .exhaustive()
  pruneFlushTimer = setTimeout(() => {
    void flushPruneQueue()
  }, PRUNE_FLUSH_DELAY_MS)
}

/**
 * Drain the queue into one CLI call. Split out from {@link queuePrune} so tests can
 * flush without waiting on the debounce.
 * @returns Promise that resolves once the batch has been attempted.
 * @example await flushPruneQueue()
 */
export async function flushPruneQueue(): Promise<void> {
  if (pruneFlushTimer) {
    clearTimeout(pruneFlushTimer)
    pruneFlushTimer = null
  }
  const batch = Array.from(pruneQueue)
  pruneQueue.clear()
  // batch is SkillName[].
  return match(batch)
    .with([], async () => undefined)
    .with([P._, ...P.array()], async () => {
      const result = await pruneLockEntries(batch)
      // result.failed is SkillName[].
      match(result.failed)
        .with([P._, ...P.array()], () => {
          console.error('skillLockService: prune failed', {
            failed: result.failed,
            hint: 'lock entries survived `skills remove`; the dashboard will offer them again',
          })
        })
        .with([], () => undefined)
        .exhaustive()
    })
    .exhaustive()
}

/**
 * Test-only helper: drop queued names and any pending debounce so a suite
 * cannot leak a timer or a batch into the next one.
 * Do NOT call from production code.
 */
export function __resetPruneQueueForTests(): void {
  if (pruneFlushTimer) clearTimeout(pruneFlushTimer)
  pruneFlushTimer = null
  pruneQueue.clear()
  lockWriteChain = Promise.resolve()
}
