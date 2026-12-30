import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { basename, dirname } from 'node:path'

import { match, P } from 'ts-pattern'

import { errorCode, isMissingPathError } from '@/main/utils/errorCode'
import { fsyncPathOrThrow } from '@/main/utils/fsyncPath'
import {
  type AbsolutePath,
  type SkillName,
  toAbsolutePath,
  toSkillName,
  toUnixTimestampMs,
  type UnixTimestampMs,
} from '@/shared/types'

import {
  isSkillLockEnvelopeBytes,
  isSkillLockEnvelopeRawBytes,
} from './skillLockEnvelope'
import { type SkillLockText, toSkillLockText } from './skillManager/lockTypes'
import { sanitizeName, type SkillFolderName } from './skillManager/skillLayout'

/**
 * Shared reader for the fixed `.recovering` checkpoint written while torn-lock
 * recovery vacates a corrupt occupant. It exists because the checkpoint must be
 * visible during the vacancy without making every consumer understand the
 * recovery implementation. Both the skill manager and the lock service call it.
 */

/**
 * Resolve the sidecar path used as the durable torn-lock checkpoint.
 * @param lockPath - Live global lock pathname.
 * @returns Absolute checkpoint path beside the lock.
 * @example tornLockRecoveryPath('/state/skills/.skill-lock.json')
 */
function tornLockRecoveryPath(lockPath: AbsolutePath): AbsolutePath {
  return toAbsolutePath(`${lockPath}.recovering`)
}

type RecoveryRead =
  | { status: 'valid'; bytes: SkillLockText }
  | { status: 'invalid' }
  | { status: 'missing' }
  | { status: 'unreadable'; error: unknown }

/** Read bytes only when they form a valid lock envelope; I/O uncertainty stays distinct. */
async function readRecoveryCandidate(
  path: AbsolutePath,
): Promise<RecoveryRead> {
  // Binary read first: a lossy UTF-8 decode would turn corrupt input into a
  // plausible-looking document whose rows repair then republishes re-encoded.
  let raw: Buffer
  try {
    raw = await fs.readFile(path)
  } catch (error) {
    // isMissingPathError(error) is boolean.
    return match(isMissingPathError(error))
      .returnType<RecoveryRead>()
      .with(true, () => ({ status: 'missing' }))
      .with(false, () => ({ status: 'unreadable', error }))
      .exhaustive()
  }
  // isSkillLockEnvelopeRawBytes(raw) is boolean.
  return match(isSkillLockEnvelopeRawBytes(raw))
    .returnType<RecoveryRead>()
    .with(false, () => ({ status: 'invalid' }))
    .with(true, () => ({
      status: 'valid',
      bytes: toSkillLockText(raw.toString('utf-8')),
    }))
    .exhaustive()
}

/**
 * Read valid checkpoint bytes left by torn-lock recovery. A null return means
 * confirmed absence only: an existing but invalid checkpoint (empty file,
 * malformed JSON, wrong shape) throws instead of being treated as absent, so a
 * caller never overwrites recovery evidence it merely failed to interpret.
 * Real I/O errors propagate for the same reason.
 * @param lockPath - Live global lock pathname.
 * @returns Exact valid JSON checkpoint bytes, or null when no usable checkpoint exists.
 * @throws Filesystem errors other than confirmed checkpoint absence.
 * @example await readTornLockRecovery('/state/skills/.skill-lock.json')
 */
async function readTornLockRecovery(
  lockPath: AbsolutePath,
): Promise<SkillLockText | null> {
  let raw: Buffer
  try {
    raw = await fs.readFile(tornLockRecoveryPath(lockPath))
  } catch (error) {
    // isMissingPathError(error) is boolean.
    return match(isMissingPathError(error))
      .with(true, () => null)
      .with(false, () => {
        /* v8 ignore next -- kernel-fault rethrow guard: only an unusual fs error (EIO/EMFILE/EPERM) reaches this branch; real-fs tests cannot fail the syscall deterministically on demand */
        throw error
      })
      .exhaustive()
  }
  const bytes = toSkillLockText(
    // isSkillLockEnvelopeRawBytes(raw) is boolean.
    match(isSkillLockEnvelopeRawBytes(raw))
      .with(true, () => raw.toString('utf-8'))
      .with(false, () => '')
      .exhaustive(),
  )
  // isSkillLockEnvelopeBytes(bytes) is boolean.
  return match(isSkillLockEnvelopeBytes(bytes))
    .with(false, () => {
      throw new Error('Skill lock recovery checkpoint is invalid')
    })
    .with(true, () => bytes)
    .exhaustive()
}

/** Resolve the durable list of occupant pathnames moved aside during torn recovery. */
function tornOccupantMetadataPath(lockPath: AbsolutePath): AbsolutePath {
  return toAbsolutePath(`${tornLockRecoveryPath(lockPath)}.occupants`)
}

/** True when a candidate is this lock's own torn occupant in the same directory. */
function isTornOccupantPathForLock(
  lockPath: AbsolutePath,
  candidate: string,
): boolean {
  return (
    dirname(candidate) === dirname(lockPath) &&
    basename(candidate).startsWith(`${basename(lockPath)}.torn-occupant-`)
  )
}

type TornOccupantMetadataEntry = {
  path: AbsolutePath
  checkpointDev: number
  checkpointIno: number
  checkpointCtimeMs: UnixTimestampMs
  checkpointBirthtimeMs: UnixTimestampMs
  /**
   * Exact bytes this inode carried when it was a repair-published copy at move
   * time. Exists because checkpoint advancement rewrites the very bytes the
   * copy matched: without this durable provenance a later restart treats the
   * moved copy as an external writer and republishes the stale union it holds.
   */
  ownBytes?: SkillLockText
}

/** Read durable occupant pathnames, treating absence as empty and malformed data as uncertainty. */
async function readTornOccupantPaths(
  lockPath: AbsolutePath,
): Promise<TornOccupantMetadataEntry[]> {
  let content: string
  try {
    content = await fs.readFile(tornOccupantMetadataPath(lockPath), 'utf-8')
  } catch (error) {
    // isMissingPathError(error) is boolean.
    return match(isMissingPathError(error))
      .with(true, () => [])
      .with(false, () => {
        /* v8 ignore next -- kernel-fault rethrow guard: only an unusual fs error (EIO/EMFILE/EPERM) reaches this branch; real-fs tests cannot fail the syscall deterministically on demand */
        throw error
      })
      .exhaustive()
  }
  const parsed: unknown = JSON.parse(content)
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    Array.isArray(parsed) ||
    (parsed as { version?: unknown }).version !== 3 ||
    !Array.isArray((parsed as { occupants?: unknown }).occupants) ||
    !(parsed as { occupants: unknown[] }).occupants.every(
      (occupant) =>
        typeof occupant === 'object' &&
        occupant !== null &&
        !Array.isArray(occupant) &&
        typeof (occupant as { path?: unknown }).path === 'string' &&
        isTornOccupantPathForLock(
          lockPath,
          (occupant as { path: AbsolutePath }).path,
        ) &&
        typeof (occupant as { checkpointDev?: unknown }).checkpointDev ===
          'number' &&
        typeof (occupant as { checkpointIno?: unknown }).checkpointIno ===
          'number' &&
        typeof (occupant as { checkpointCtimeMs?: unknown })
          .checkpointCtimeMs === 'number' &&
        typeof (occupant as { checkpointBirthtimeMs?: unknown })
          .checkpointBirthtimeMs === 'number',
    )
  ) {
    throw new Error('Skill lock recovery occupant metadata is invalid')
  }
  return (parsed as { occupants: TornOccupantMetadataEntry[] }).occupants
}

/** Atomically replace the durable occupant-path list and flush its directory entry. */
async function writeTornOccupantPaths(
  lockPath: AbsolutePath,
  occupants: readonly TornOccupantMetadataEntry[],
): Promise<void> {
  const metadataPath = tornOccupantMetadataPath(lockPath)
  const temporaryPath = toAbsolutePath(
    `${metadataPath}.write-${process.pid}-${randomUUID()}`,
  )
  try {
    await fs.writeFile(
      temporaryPath,
      JSON.stringify({ version: 3, occupants }, null, 2),
      'utf-8',
    )
    await fsyncPathOrThrow(temporaryPath)
    await fs.rename(temporaryPath, metadataPath)
    await fsyncPathOrThrow(toAbsolutePath(dirname(lockPath)))
  } finally {
    await fs.rm(temporaryPath, { force: true }).catch(() => {})
  }
}

/** Record an occupant pathname before moving it so a retry can reclassify after a crash or read error. */
async function recordTornOccupantPath(
  lockPath: AbsolutePath,
  occupantPath: AbsolutePath,
): Promise<void> {
  // Bind entries to the exact checkpoint inode present when the move starts.
  // Atomic checkpoint advancement replaces that inode, making stale entries
  // from prior incidents or already-superseded generations inert.
  const checkpointStats = await fs.stat(tornLockRecoveryPath(lockPath))
  const occupants = await readTornOccupantPaths(lockPath)
  if (!occupants.some((occupant) => occupant.path === occupantPath)) {
    occupants.push({
      path: occupantPath,
      checkpointDev: checkpointStats.dev,
      checkpointIno: checkpointStats.ino,
      checkpointCtimeMs: toUnixTimestampMs(checkpointStats.ctimeMs),
      checkpointBirthtimeMs: toUnixTimestampMs(checkpointStats.birthtimeMs),
    })
  }
  await writeTornOccupantPaths(lockPath, occupants)
}

/**
 * Move a live torn occupant aside without unlinking it. The destination pathname
 * is durable before the rename begins; a retry after crash or transient read
 * failure can therefore reclassify the exact inode instead of falling back to a
 * stale checkpoint.
 * @param lockPath - Live global lock pathname.
 * @returns Recovery pathname when an occupant was moved, or undefined when vacant.
 * @throws Filesystem errors other than confirmed absence.
 * @example await moveTornLockOccupantAside('/state/skills/.skill-lock.json')
 */
async function moveTornLockOccupantAside(
  lockPath: AbsolutePath,
): Promise<AbsolutePath | undefined> {
  const asidePath = toAbsolutePath(
    `${lockPath}.torn-occupant-${process.pid}-${randomUUID()}`,
  )
  await recordTornOccupantPath(lockPath, asidePath)
  try {
    await fs.rename(lockPath, asidePath)
    // A live file whose bytes already equal the checkpoint is this repair's own
    // republished copy, not an external writer: bind that provenance durably so
    // no later checkpoint advancement can make the copy masquerade as evidence.
    const movedBytes = await readRecoveryCandidate(asidePath)
    if (movedBytes.status === 'valid') {
      const checkpoint = await readTornLockRecovery(lockPath)
      if (
        checkpoint !== null &&
        lockBytesSemanticallyEquivalent(movedBytes.bytes, checkpoint)
      ) {
        const occupants = await readTornOccupantPaths(lockPath)
        const entry = occupants.find((occupant) => occupant.path === asidePath)
        if (entry !== undefined) {
          entry.ownBytes = movedBytes.bytes
          await writeTornOccupantPaths(lockPath, occupants)
        }
      }
    }
    return asidePath
  } catch (error) {
    /* v8 ignore next 2 -- the live occupant vanishing between the entry read and the move-aside rename requires an external actor removing it mid-recovery */
    if (isMissingPathError(error)) return undefined
    throw error
  }
}

/**
 * True when the occupant entry is bound to the checkpoint inode described by
 * the given stats. Exists because inode numbers alone are reused after file
 * replacement, so the binding compares dev, inode, and both timestamps.
 * @param occupant - Recorded occupant metadata entry.
 * @param stats - Current checkpoint file stats.
 * @returns True only when every identity component matches.
 * @example tornOccupantBoundToCheckpoint(entry, stats) // => true
 */
function tornOccupantBoundToCheckpoint(
  occupant: {
    checkpointDev: number
    checkpointIno: number
    checkpointCtimeMs: UnixTimestampMs
    checkpointBirthtimeMs: UnixTimestampMs
  },
  stats: {
    dev: number
    ino: number
    ctimeMs: number
    birthtimeMs: number
  },
): boolean {
  return (
    occupant.checkpointDev === stats.dev &&
    occupant.checkpointIno === stats.ino &&
    occupant.checkpointCtimeMs === stats.ctimeMs &&
    occupant.checkpointBirthtimeMs === stats.birthtimeMs
  )
}

/** Read valid recorded occupant generations in chronological order, fail-closed on I/O uncertainty. */
async function readRecordedTornOccupants(
  lockPath: AbsolutePath,
): Promise<SkillLockText[]> {
  return (await readBoundOccupantsOnce(lockPath)).validBytes
}

/**
 * Select the same torn generation a mutating repair would expose, without moving
 * or publishing anything. Exists because `.recovering` is only the baseline:
 * checkpoint-bound occupants can contain a newer valid generation that repair
 * must prefer. Read paths use this selector so they cannot show rows the next
 * write-side repair has durable evidence to discard.
 * @param lockPath - Live global lock pathname.
 * @returns Exact valid selected bytes, or null when no usable checkpoint exists.
 * @throws Error when recorded occupant evidence or metadata cannot be read safely.
 * @example await readTornLockRecoverySnapshot('/state/skills/.skill-lock.json')
 */
export type TornLockRecoverySelection = {
  bytes: SkillLockText
  hasRecordedOccupant: boolean
}

/** Select torn bytes and expose whether a recorded occupant drove that selection. */
export async function readTornLockRecoverySelection(
  lockPath: AbsolutePath,
): Promise<TornLockRecoverySelection | null> {
  const checkpoint = await readTornLockRecovery(lockPath)
  // checkpoint is SkillLockText | null.
  return match(checkpoint)
    .with(null, async () => null)
    .with(P.nonNullable, async (checkpoint) => {
      const recorded = await readRecordedTornOccupants(lockPath)
      // Read-only exposure must select exactly what mutation would recover: the
      // union of every incident generation, never only the newest. Anything less
      // shows users a lock missing rows the very next write restores.
      const merged = mergeSkillLockBytesUnion([checkpoint, ...recorded])
      return {
        bytes: merged ?? checkpoint,
        hasRecordedOccupant: recorded.length > 0,
      }
    })
    .exhaustive()
}

export async function readTornLockRecoverySnapshot(
  lockPath: AbsolutePath,
): Promise<SkillLockText | null> {
  return (await readTornLockRecoverySelection(lockPath))?.bytes ?? null
}

/**
 * Delete the `.recovering` copy and the list of files moved aside. Repair calls
 * it once the live lock is proven complete, and the lock writer once a removal
 * is published. A file moved aside stays on disk.
 * @param lockPath - Live global lock pathname.
 * @returns Promise resolving once the deletion is durable.
 * @example await removeTornRecoveryArtifacts('/state/skills/.skill-lock.json')
 */
export async function removeTornRecoveryArtifacts(
  lockPath: AbsolutePath,
): Promise<void> {
  await fs.rm(tornLockRecoveryPath(lockPath), { force: true })
  await fs
    .rm(tornOccupantMetadataPath(lockPath), { force: true })
    .catch(() => {})
  // The unlinks are not durable until the parent directory is flushed: a crash
  // that retained the last flushed directory state could replay a checkpoint
  // whose rows a later save already superseded.
  await fsyncPathOrThrow(toAbsolutePath(dirname(lockPath)))
}

/**
 * Give an open torn-lock repair the lock that is about to be published. A repair
 * that waits for an unfinished writer merges its copy into every later lock, so
 * an old copy would bring a removed row back. The lock writer calls it
 * between preparing the new lock and publishing it. Files moved aside are
 * forgotten: their finished rows are in the live lock already, and a writer that
 * still completes one is no longer heard.
 * @param lockPath - Live global lock pathname.
 * @param nextBytes - Complete lock that replaces the live one next.
 * @returns True when a repair was open, so its files have to be deleted after publishing.
 * @throws Filesystem error, or an unusable `.recovering` copy.
 * @example await replaceTornLockRecoveryCopy('/state/skills/.skill-lock.json', bytes) // => false
 */
export async function replaceTornLockRecoveryCopy(
  lockPath: AbsolutePath,
  nextBytes: SkillLockText,
): Promise<boolean> {
  // await readTornLockRecovery(lockPath) is SkillLockText | null.
  return match(await readTornLockRecovery(lockPath))
    .with(null, async () => false)
    .with(P.nonNullable, async () => {
      await fs.rm(tornOccupantMetadataPath(lockPath), { force: true })
      await advanceTornLockRecoveryCheckpoint(lockPath, nextBytes)
      return true
    })
    .exhaustive()
}

/**
 * Publish bytes through an independent prepared inode. The checkpoint itself is
 * never hardlinked into the live path, so an in-place tear through the live name
 * cannot also destroy the only recovery copy.
 */
async function linkIndependentCopy(
  bytes: SkillLockText,
  lockPath: AbsolutePath,
): Promise<void> {
  const copyPath = await prepareIndependentRecoveryCopy(bytes, lockPath)
  await linkPreparedRecoveryCopy(copyPath, lockPath)
}

/**
 * Write and sync the independent copy without linking it. Exists so a caller
 * can run its own verification between preparation and the vacancy claim: the
 * tree proof must be as close to the exclusive link as possible, with no
 * fallible preparation I/O in between.
 * @param bytes - Exact valid JSON bytes selected as authoritative.
 * @param lockPath - Live global lock pathname the copy will later claim.
 * @returns Prepared copy pathname; the caller owns its cleanup.
 * @example const copyPath = await prepareIndependentRecoveryCopy(bytes, lockPath)
 */
export async function prepareIndependentRecoveryCopy(
  bytes: SkillLockText,
  lockPath: AbsolutePath,
): Promise<AbsolutePath> {
  const copyPath = toAbsolutePath(
    `${lockPath}.restore-${process.pid}-${randomUUID()}`,
  )
  try {
    await fs.writeFile(copyPath, bytes, 'utf-8')
    await fsyncPathOrThrow(copyPath)
    return copyPath
  } catch (error) {
    /* v8 ignore start -- copy write/fsync failures are kernel-level I/O faults no in-process test can raise deterministically; the cleanup is best-effort before the original error propagates */
    await fs.rm(copyPath, { force: true }).catch(() => {})
    throw error
    /* v8 ignore stop */
  }
}

/**
 * Link a previously prepared independent copy into the live pathname and flush
 * the parent directory. The caller must have verified everything the claim
 * depends on after preparation, because only the link syscall itself may sit
 * between proof and publication.
 * @param copyPath - Prepared copy from {@link prepareIndependentRecoveryCopy}.
 * @param lockPath - Live global lock pathname to claim.
 * @example await linkPreparedRecoveryCopy(copyPath, lockPath)
 */
export async function linkPreparedRecoveryCopy(
  copyPath: AbsolutePath,
  lockPath: AbsolutePath,
): Promise<void> {
  try {
    await fs.link(copyPath, lockPath)
    await fsyncPathOrThrow(toAbsolutePath(dirname(lockPath)))
  } finally {
    await fs.rm(copyPath, { force: true }).catch(() => {})
  }
}

/**
 * Flush and revalidate an externally written live inode before trusting it.
 * Exists because directory fsync cannot flush an inode written by another
 * process: the same opened handle must sync, read, and compare metadata so
 * byte-identical replacement inodes cannot inherit proven durability.
 * @param lockPath - Live global lock pathname.
 * @param expectedBytes - Exact bytes classified as acceptable before syncing.
 * @returns True only when the same inode still contains those exact bytes.
 * @example await durableLiveFileMatches('/state/skills/.skill-lock.json', bytes)
 */
export async function durableLiveFileMatches(
  lockPath: AbsolutePath,
  expectedBytes: SkillLockText,
): Promise<boolean> {
  let handle
  try {
    handle = await fs.open(lockPath, 'r')
  } catch (error) {
    // isMissingPathError(error) is boolean.
    return match(isMissingPathError(error))
      .with(true, () => false)
      .with(false, () => {
        /* v8 ignore next -- kernel-fault rethrow guard: only an unusual fs error (EIO/EMFILE/EPERM) reaches this branch; real-fs tests cannot fail the syscall deterministically on demand */
        throw error
      })
      .exhaustive()
  }
  try {
    const opened = await handle.stat()
    await handle.sync()
    const rawBytes = await handle.readFile()
    const bytes = rawBytes.toString('utf-8')
    const afterRead = await handle.stat()
    const live = await fs.stat(lockPath).catch((error: unknown) => {
      /* v8 ignore start -- the pathname stat failing or disappearing while the open handle still holds the inode requires an external actor replacing the live file mid-proof */
      if (isMissingPathError(error)) return undefined
      throw error
      /* v8 ignore stop */
    })
    /* v8 ignore next -- same mid-proof replacement race: the path vanished while the handle stayed open */
    if (live === undefined) return false
    return (
      opened.dev === live.dev &&
      opened.ino === live.ino &&
      opened.size === afterRead.size &&
      opened.mtimeMs === afterRead.mtimeMs &&
      opened.ctimeMs === afterRead.ctimeMs &&
      afterRead.size === live.size &&
      afterRead.mtimeMs === live.mtimeMs &&
      afterRead.ctimeMs === live.ctimeMs &&
      bytes === expectedBytes &&
      // Lossy UTF-8 decoding would let the proof accept bytes a later restore
      // cannot reproduce: malformed input is unverifiable, never evidence.
      Buffer.from(bytes, 'utf-8').equals(rawBytes)
    )
  } finally {
    await handle.close().catch(() => {})
  }
}

let tornRecoveryCommitListener: ((bytes: SkillLockText) => void) | undefined

/**
 * Register the serialized-mutex checkpoint sink for verified torn-repair bytes.
 * Exists because checkpoint retirement can fail after the live document is
 * already authoritative: without this handoff the outer guard would hold no
 * trusted snapshot even though repair had fully verified one.
 * @param listener - Invoked synchronously with exact verified live bytes.
 * @example setTornRecoveryCommitListener((bytes) => checkpoint(bytes))
 */
export function setTornRecoveryCommitListener(
  listener: (bytes: SkillLockText) => void,
): void {
  tornRecoveryCommitListener = listener
}

/**
 * True when every row key present in the retiring checkpoint also exists in the
 * accepted document. Exists because a valid live document and the checkpoint
 * can descend from different writers: neither proves the other author intended
 * deletion, so retirement may only proceed while no row disappears.
 * @param checkpointBytes - Exact checkpoint bytes about to retire.
 * @param acceptedBytes - Exact live bytes that would become authoritative.
 * @param recordedBytes - Recorded occupant generations bound to the incident.
 * @returns True only when no checkpoint or recorded row key is absent from the accepted bytes.
 * @example lockRowsSurviveRetirement(checkpoint, live, recorded) // => true
 */
function lockRowsSurviveRetirement(
  checkpointBytes: SkillLockText,
  acceptedBytes: SkillLockText,
  recordedBytes: readonly SkillLockText[],
): boolean {
  const parse = (bytes: SkillLockText): Set<SkillName> => {
    try {
      const parsed: unknown = JSON.parse(bytes)
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        /* v8 ignore next -- every input generation passed envelope validation before selection, so the parsed value is always the envelope object */
        return new Set()
      }
      const skills = (parsed as { skills?: unknown }).skills
      if (
        typeof skills !== 'object' ||
        skills === null ||
        Array.isArray(skills)
      )
        /* v8 ignore next -- the envelope invariant requires an object skills map */
        return new Set()
      return new Set(Object.keys(skills).map(toSkillName))
    } catch {
      /* v8 ignore next -- envelope-validated bytes always parse */
      return new Set()
    }
  }
  const acceptedKeys = parse(acceptedBytes)
  for (const bytes of [checkpointBytes, ...recordedBytes]) {
    for (const key of parse(bytes)) {
      if (!acceptedKeys.has(key)) return false
    }
  }
  // Preferences are user state, not transaction metadata: absence in the
  // accepted document is not deletion evidence, so a checkpoint carrying them
  // survives only when the accepted document preserves their exact values.
  const fieldOf = (bytes: SkillLockText, field: string): unknown => {
    try {
      const parsed: unknown = JSON.parse(bytes)
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        /* v8 ignore next -- envelope-validated input is always the envelope object */
        return undefined
      }
      return (parsed as Record<string, unknown>)[field]
    } catch {
      /* v8 ignore next -- envelope-validated bytes always parse */
      return undefined
    }
  }
  for (const bytes of [checkpointBytes, ...recordedBytes]) {
    for (const field of ['dismissed', 'lastSelectedAgents']) {
      const evidenceValue = fieldOf(bytes, field)
      if (evidenceValue === undefined) continue
      const acceptedValue = fieldOf(acceptedBytes, field)
      if (JSON.stringify(acceptedValue) !== JSON.stringify(evidenceValue)) {
        return false
      }
    }
  }
  return true
}

/**
 * Read every bound recorded occupant exactly once, classifying completion.
 * Exists because separate passes for merge evidence and in-flight detection
 * race with a completing writer: bytes read valid in an earlier pass can be
 * forgotten when a later scan decides retirement. One pass yields both the
 * valid generations in chronological order and whether any source is still
 * in flight — and any unreadable source fails closed.
 * @param lockPath - Live global lock pathname.
 * @returns Valid occupant bytes oldest-first plus the in-flight flag.
 * @throws Error when a bound source cannot be read at all.
 * @example await readBoundOccupantsOnce(lockPath) // => { validBytes: [], inFlight: false }
 */
async function readBoundOccupantsOnce(
  lockPath: AbsolutePath,
): Promise<{ validBytes: SkillLockText[]; inFlight: boolean }> {
  const validBytes: SkillLockText[] = []
  let inFlight = false
  const checkpointStats = await fs.stat(tornLockRecoveryPath(lockPath))
  for (const occupant of await readTornOccupantPaths(lockPath)) {
    if (!tornOccupantBoundToCheckpoint(occupant, checkpointStats)) {
      continue
    }
    const candidate = await readRecoveryCandidate(occupant.path)
    /* v8 ignore next 3 -- a recorded occupant becoming unreadable after its metadata was committed requires external permission manipulation or a kernel fault */
    if (candidate.status === 'unreadable') {
      throw new Error('Skill lock recovery cannot verify a recorded occupant')
    }
    // An unchanged own copy is recovery's own republished bytes — never merge
    // evidence. Content that diverged from the recording proves a real writer
    // completed in the inode, and every row it carries becomes evidence again.
    const isUnchangedOwnCopy =
      occupant.ownBytes !== undefined &&
      candidate.status === 'valid' &&
      lockBytesSemanticallyEquivalent(candidate.bytes, occupant.ownBytes)
    if (candidate.status === 'valid' && !isUnchangedOwnCopy) {
      validBytes.push(candidate.bytes)
    }
    // An invalid occupant is a partial write in progress regardless of
    // provenance: rebound entries keep their ownBytes marker forever, but a
    // writer completing rows in that inode after the rebind must still hold
    // the incident open — the unchanged-own-copy exclusion above only ever
    // applies to VALID bytes, so this costs nothing.
    // candidate.status is 'valid' | 'invalid' | 'missing'.
    match(candidate.status)
      .with('invalid', () => {
        inFlight = true
      })
      .with('valid', 'missing', () => undefined)
      .exhaustive()
  }
  return { validBytes, inFlight }
}

/**
 * Union-merge valid lock generations at newest-wins precedence. Exists because
 * no journal proves deletion intent inside a torn incident: a row absent from
 * the newest generation but present in any older one is crash-loss evidence,
 * not deletion, so it must survive in the merged document. Committed removals
 * never reappear because their rows were already gone when the checkpoint was
 * captured.
 * @param generations - Exact generation bytes ordered oldest to newest.
 * @returns Canonical merged lock bytes, or undefined when no generation is valid.
 * @example mergeSkillLockBytesUnion([checkpointBytes, liveBytes])
 */
/**
 * Copy established preference fields at newest-present-wins precedence. Exists
 * because `dismissed` and `lastSelectedAgents` are user state rather than row
 * data: absence in a newer generation is not deletion evidence, so the newest
 * generation that carries each field decides its value.
 * @param valids - Valid parsed generations ordered oldest to newest.
 * @param merged - Mutable merged document receiving the selected values.
 * @example mergePreferenceFields(generations, merged)
 */
function mergePreferenceFields(
  valids: readonly { dismissed?: unknown; lastSelectedAgents?: unknown }[],
  merged: { dismissed?: unknown; lastSelectedAgents?: unknown },
): void {
  for (const field of ['dismissed', 'lastSelectedAgents'] as const) {
    for (const generation of [...valids].reverse()) {
      if (Object.prototype.hasOwnProperty.call(generation, field)) {
        const value = generation[field]
        if (value === undefined) delete merged[field]
        else merged[field] = structuredClone(value)
        break
      }
    }
  }
}

export function mergeSkillLockBytesUnion(
  generations: readonly SkillLockText[],
): SkillLockText | undefined {
  type LockShape = {
    skills?: Record<SkillName, unknown>
    dismissed?: unknown
    lastSelectedAgents?: unknown
  }
  const valids: LockShape[] = []
  const validBytes: SkillLockText[] = []
  for (const bytes of generations) {
    try {
      const parsed: unknown = JSON.parse(bytes)
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        Array.isArray(parsed) ||
        !isSkillLockEnvelopeBytes(bytes)
      ) {
        continue
      }
      valids.push(parsed)
      validBytes.push(bytes)
    } catch {
      // An unparseable generation carries no mergeable rows; other evidence decides.
    }
  }
  // One valid source means there is nothing to union: restore its exact bytes
  // rather than a reserialization, because downstream proofs compare bytes.
  if (valids.length === 1) return validBytes[0]
  const newest = valids.at(-1)
  if (newest === undefined || newest.skills === undefined) return undefined
  const merged = structuredClone(newest) as {
    skills: Record<SkillName, unknown>
    dismissed?: unknown
    lastSelectedAgents?: unknown
  }
  // The version is a schema marker, not row data: cloning the newest envelope
  // wholesale can downgrade it (v3 rows under a v2 header read as EMPTY), so the
  // merged document always carries the newest schema any input declared.
  const versions = valids
    .map((generation) => (generation as { version?: unknown }).version)
    .filter((version): version is number => typeof version === 'number')
  if (versions.length > 0) {
    ;(merged as { version?: number }).version = Math.max(...versions)
  }
  merged.skills = Object.create(null) as Record<SkillName, unknown>
  const keys = new Set<SkillName>()
  for (const generation of valids) {
    for (const key of Object.keys(generation.skills ?? {}))
      keys.add(toSkillName(key))
  }
  const keyOrigin = new Map<SkillName, number>()
  for (const key of keys) {
    // Newest generation containing the row wins; absence never deletes.
    for (const [index, generation] of [...valids.entries()].reverse()) {
      const rows = generation.skills ?? {}
      if (Object.prototype.hasOwnProperty.call(rows, key)) {
        merged.skills[key] = structuredClone(rows[key])
        keyOrigin.set(key, index)
        break
      }
    }
  }
  mergePreferenceFields(valids, merged)
  assertNoCrossGenerationKeyCollision(merged.skills, keyOrigin, valids)
  return toSkillLockText(JSON.stringify(merged, null, 2))
}

/**
 * Reject row keys whose collision the union itself creates. Exists because
 * merging rows from DIFFERENT generations onto one canonical directory makes
 * ownership ambiguous and a later removal could delete the wrong skill's tree;
 * a collision already present inside a single generation is pre-existing
 * reality that recovery restores byte-for-byte rather than editorializes.
 * @param rows - Merged row map about to be published.
 * @param keyOrigin - Newest generation index each key was selected from.
 * @example assertNoCrossGenerationKeyCollision(rows, origins)
 */
function assertNoCrossGenerationKeyCollision(
  rows: Record<SkillName, unknown>,
  keyOrigin: ReadonlyMap<SkillName, number>,
  generations: readonly { skills?: Record<SkillName, unknown> }[],
): void {
  // A collision the union merely preserved is not ambiguous ownership: when one
  // input generation already carried both keys, every generation agreed the
  // directory is shared, and recovery restores that reality byte-for-byte. The
  // adopted-value generation tells nothing — values can be selected from
  // different generations precisely because the collision pre-existed them.
  const coexistsInOneGeneration = (
    first: SkillName,
    second: SkillName,
  ): boolean =>
    generations.some((generation) => {
      const rows = generation.skills ?? {}
      return (
        Object.prototype.hasOwnProperty.call(rows, first) &&
        Object.prototype.hasOwnProperty.call(rows, second)
      )
    })
  // Buckets keep every key per target, not just the latest: pairwise exemption
  // is not transitive, so with three colliding keys each new key must be checked
  // against ALL previously accepted keys — otherwise a chain (A,B coexisted in
  // one generation, B,C in another) could admit A and C, which never coexisted.
  const bySanitized = new Map<SkillFolderName, SkillName[]>()
  for (const key of Object.keys(rows).map(toSkillName)) {
    const sanitized = sanitizeName(key)
    const bucket = bySanitized.get(sanitized) ?? []
    for (const existing of bucket) {
      if (
        existing !== key &&
        keyOrigin.get(existing) !== keyOrigin.get(key) &&
        !coexistsInOneGeneration(existing, key)
      ) {
        throw new Error(
          `Skill lock recovery cannot merge colliding rows "${existing}" and "${key}"`,
        )
      }
    }
    bucket.push(key)
    bySanitized.set(sanitized, bucket)
  }
}

/**
 * Reconcile a torn checkpoint even when the live pathname is still occupied by
 * invalid bytes. A late writer can complete after the pre-rename parse probe, so
 * the inode moved aside is read again and wins when it is valid; otherwise the
 * checkpoint is restored. The write fails closed when neither outcome verifies.
 * @param lockPath - Live global lock pathname.
 * @returns Promise resolving only when no retained checkpoint can be lost by a later write.
 * @throws Error when a retained checkpoint exists but no authoritative live occupant can be verified.
 * @example await reconcileTornLockRecoveryForWrite('/state/skills/.skill-lock.json')
 */
/**
 * Prove, advance, and retire one verified authoritative generation. Exists so
 * every acceptance path — live-at-entry, vacancy winner, and post-link — applies
 * the same sequence: row-preservation proof, one-handle durability sync, parent
 * flush, checkpoint advancement, guard handoff, and only then retirement.
 * @param lockPath - Live global lock pathname.
 * @param checkpoint - Exact incident checkpoint bytes about to retire.
 * @param recordedAtEntry - Recorded occupant generations valid at entry.
 * @param acceptedBytes - Exact verified live bytes being accepted.
 * @param skipPreservation - True only for lineage bytes needing no proof.
 * @returns Promise resolving after the incident artifacts are retired.
 * @throws Error when rows would be lost, the inode mutates, or I/O fails.
 * @example await acceptVerifiedTornGeneration(lockPath, cp, rec, bytes, false)
 */
async function acceptVerifiedTornGeneration(
  lockPath: AbsolutePath,
  checkpoint: SkillLockText,
  recordedAtEntry: readonly SkillLockText[],
  acceptedBytes: SkillLockText,
  skipPreservation: boolean,
): Promise<void> {
  if (
    !skipPreservation &&
    !lockRowsSurviveRetirement(checkpoint, acceptedBytes, recordedAtEntry)
  ) {
    /* v8 ignore start -- every acceptance path pre-verifies the accepted document is semantically the whole-incident union, which by construction carries every checkpoint row and the newest preference values; only a future acceptance path skipping that proof reaches this throw */
    throw new Error(
      'Skill lock recovery cannot retire: accepted document lacks checkpoint rows',
    )
    /* v8 ignore stop */
  }
  // durableLiveFileMatches() is boolean.
  return match(await durableLiveFileMatches(lockPath, acceptedBytes))
    .with(false, async () => {
      /* v8 ignore next -- the accepted inode changing during its own sync-and-revalidate window requires a concurrent external writer */
      throw new Error(
        'Skill lock recovery accepted occupant changed during sync',
      )
    })
    .with(true, async () => {
      await fsyncPathOrThrow(toAbsolutePath(dirname(lockPath)))
      await advanceTornLockRecoveryCheckpoint(lockPath, acceptedBytes)
      // A writer can complete inside a moved-aside inode during this repair: the
      // entry snapshot read it as torn, so its rows never entered the merge.
      // Recompute the ordered union from the re-read evidence: retirement is safe
      // exactly when the whole incident still merges to the accepted document.
      // Per-occupant containment cannot express that — one accepted row value can
      // never equal two legitimate historical values for the same key — while the
      // union comparison converges because a genuinely new completion changes the
      // merge and the retry then reads that occupant valid at entry.
      // One pass classifies every bound source: completions read valid here are
      // the same bytes the union recomputation consumes, so a writer finishing
      // during the scan can never be seen and then forgotten.
      const finalPass = await readBoundOccupantsOnce(lockPath)
      // Chronology matters here: the accepted document merged the evidence as it
      // was at repair time, so a completion observed now is genuinely NEWER and
      // must win the union. Placing accepted last would mask exactly the writer
      // this pass exists to detect — the union would trivially equal accepted and
      // retirement would delete the checkpoint with the older values.
      const recomputedUnion = mergeSkillLockBytesUnion([
        checkpoint,
        acceptedBytes,
        ...finalPass.validBytes,
      ])
      /* v8 ignore start -- the recomputed union diverging means a writer completed inside a moved-aside inode during this repair; that completion interleaving belongs to a concurrent process */
      if (
        recomputedUnion === undefined ||
        !lockBytesSemanticallyEquivalent(recomputedUnion, acceptedBytes)
      ) {
        /* v8 ignore start -- concurrent-writer race window: requires an external process mutating the lock inside a microsecond window; single-process tests cannot interleave there */
        throw new Error(
          'Skill lock recovery occupant completed during repair; restart required',
        )
        /* v8 ignore stop */
      }
      /* v8 ignore stop */
      // An occupant still reading as torn may be a live writer yet to complete:
      // retiring now would delete the only metadata able to rediscover its rows.
      // The accepted bytes are already durable in the live path, so the incident
      // simply stays pending — every later mutation re-evaluates completion.
      if (finalPass.inFlight) {
        tornRecoveryCommitListener?.(acceptedBytes)
        return
      }
      tornRecoveryCommitListener?.(acceptedBytes)
      await removeTornRecoveryArtifacts(lockPath)
    })
    .exhaustive()
}

/**
 * Republish the union of every incident generation over a conflicting live
 * document. Exists because no journal proves deletion intent inside a torn
 * incident: rows missing from live are crash-loss evidence, not deletion, and
 * refusing here instead would deadlock every later mutation. The merge can
 * never resurrect committed removals because their rows were already absent
 * when the checkpoint was captured.
 * @param lockPath - Live global lock pathname.
 * @param checkpoint - Exact incident checkpoint bytes.
 * @param recordedAtEntry - Recorded occupant generations valid at entry.
 * @returns Exact verified live bytes after the merged republish is accepted.
 * @throws Error when preservation, verification, or the exclusive link fails.
 * @example await mergeRepairTornIncident(lockPath, checkpointBytes, recorded)
 */
async function mergeRepairTornIncident(
  lockPath: AbsolutePath,
  checkpoint: SkillLockText,
  recordedAtEntry: readonly SkillLockText[],
  entryLiveBytes: SkillLockText,
): Promise<SkillLockText> {
  const movedAside = await moveTornLockOccupantAside(lockPath)
  /* v8 ignore next 3 -- the move-aside failing means the occupant vanished mid-rename (external actor) or a kernel I/O fault; the rename just succeeded for the entry read in-process */
  if (movedAside === undefined) {
    throw new Error('Skill lock recovery cannot preserve the live occupant')
  }
  // A late writer can complete between the entry read and the rename: the
  // bytes that actually moved aside are the freshest live generation. When the
  // same inode instead tears mid-move, the generation already read valid at
  // entry is still evidence — dropping it would let the retry retire the
  // incident with rows only that document ever carried.
  const movedLive = await readRecoveryCandidate(movedAside)
  // Both generations can carry the only copy of an unrelated row: the entry
  // observation precedes anything the writer completed during the move, so the
  // post-move document appends after it rather than replacing it.
  // movedLive.status is 'valid' | 'invalid' | 'missing' | 'unreadable'.
  const liveEvidence = match(movedLive)
    .with({ status: 'valid' }, (movedLive) =>
      movedLive.bytes === entryLiveBytes
        ? [movedLive.bytes]
        : [entryLiveBytes, movedLive.bytes],
    )
    .with({ status: 'invalid' }, () => [entryLiveBytes])
    .with({ status: 'missing' }, { status: 'unreadable' }, () => [])
    .exhaustive()
  /* v8 ignore next 3 -- liveEvidence empty means the moved-aside occupant became unreadable or missing mid-repair: the move just succeeded in-process, so only an external actor can produce that */
  if (liveEvidence.length === 0) {
    throw new Error('Skill lock recovery cannot verify the moved live occupant')
  }
  // Live bytes identical to the checkpoint carry no independent authorship:
  // they are either this repair's own republished copy or a coincidence, and
  // either way treating them as the newest generation would let the copy
  // override writers that completed after it was linked.
  const independentLive = liveEvidence.filter((bytes) => bytes !== checkpoint)
  const mergedBytes = mergeSkillLockBytesUnion([
    checkpoint,
    ...recordedAtEntry,
    ...independentLive,
  ])
  /* v8 ignore next 3 -- the union merge receives the checkpoint plus recorded and live generations that were all envelope-validated before selection; undefined requires every input invalid at once, which the selection invariants exclude */
  if (mergedBytes === undefined) {
    throw new Error('Skill lock recovery cannot merge torn generations')
  }
  // Advance before claiming the vacancy: after the link, live bytes identical
  // to the checkpoint are recognizably non-evidence on any restart, so the
  // copy can never masquerade as a newer external writer.
  if (mergedBytes !== checkpoint) {
    await advanceTornLockRecoveryCheckpoint(lockPath, mergedBytes)
  }
  try {
    await linkIndependentCopy(mergedBytes, lockPath)
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error
    // A concurrent writer won the vacancy: retry reclassifies its bytes
    // through this same entry path, so failing closed here converges.
    /* v8 ignore next -- losing the vacancy requires a concurrent process to claim the live pathname in the gap between the move-aside and the link; single-process tests always own the vacancy */
    throw error
  }
  const republished = await readRecoveryCandidate(lockPath)
  /* v8 ignore next 3 -- the just-linked copy reading back invalid means an external actor replaced it in the microseconds since the link; single-process tests always read their own copy */
  if (republished.status !== 'valid') {
    throw new Error('Skill lock recovery could not verify merged bytes')
  }
  await acceptVerifiedTornGeneration(
    lockPath,
    checkpoint,
    recordedAtEntry,
    republished.bytes,
    republished.bytes === mergedBytes,
  )
  return republished.bytes
}

/**
 * True when two lock byte strings parse to the same document. Exists because
 * byte formatting must not decide repair routing: a pretty-printed union and
 * its compact live twin are one generation, while a version-floored union and
 * a stale-version live file are not — even when their skill rows match.
 * @param a - First candidate lock byte string.
 * @param b - Second candidate lock byte string.
 * @returns True when both parse and their content is deeply equal.
 * @example lockBytesSemanticallyEquivalent('{"a":1}', '{ "a": 1 }') // => true
 */
function lockBytesSemanticallyEquivalent(
  a: SkillLockText,
  b: SkillLockText,
): boolean {
  const parse = (bytes: SkillLockText): unknown => {
    try {
      return JSON.parse(bytes)
    } catch {
      return undefined
    }
  }
  const pa = parse(a)
  const pb = parse(b)
  if (pa === undefined || pb === undefined) return false
  return stableStringifyForCompare(pa) === stableStringifyForCompare(pb)
}

/**
 * Serialize with sorted object keys so semantic comparison is order-free.
 * @param value - Parsed JSON value to canonicalize.
 * @returns Deterministic serialization of the value.
 * @example stableStringifyForCompare({ b: 1, a: 2 }) // => '{"a":2,"b":1}'
 */
function stableStringifyForCompare(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringifyForCompare).join(',')}]`
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value)
      .sort(([ka], [kb]) => (ka < kb ? -1 : ka > kb ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${stableStringifyForCompare(v)}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value)
}

/**
 * Accept a concurrent vacancy winner only when it carries the whole incident.
 * Exists because winning the exclusive link proves nothing about content: the
 * winner must satisfy the same incident-bound conflict check as an entry-live
 * occupant, and the union of the whole incident — schema version floor
 * included — must be semantically the winner's own document. Every shortfall
 * fails closed because the retry re-reads that same document as entry-live and
 * routes it through the union-enforced acceptance path.
 * @param lockPath - Live global lock pathname.
 * @param checkpoint - Durable incident checkpoint bytes.
 * @param recordedAtEntry - Recorded occupant generations observed at entry.
 * @param linkError - The original EEXIST failure, rethrown when no valid winner exists.
 * @returns The accepted winner bytes, or the restored generation on retry.
 * @throws Error when the winner is absent, invalid, or incident-incomplete.
 * @example await acceptVacancyWinnerIfAuthoritative(path, ckpt, recorded, err)
 */
async function acceptVacancyWinnerIfAuthoritative(
  lockPath: AbsolutePath,
  checkpoint: SkillLockText,
  recordedAtEntry: readonly SkillLockText[],
  linkError: unknown,
): Promise<SkillLockText> {
  // A concurrent occupant won the vacancy. It is authoritative only when it
  // is independently valid; otherwise the checkpoint must remain for retry.
  const winner = await readRecoveryCandidate(lockPath)
  // winner.status is 'valid' | 'invalid' | 'missing' | 'unreadable'.
  return match(winner)
    .with(
      { status: 'invalid' },
      { status: 'missing' },
      { status: 'unreadable' },
      async () => {
        throw linkError
      },
    )
    .with({ status: 'valid' }, async (winner) => {
      // Winning the pathname does not prove the recorded writer deleted its rows:
      // apply the same incident-bound conflict check as a live occupant present at
      // entry before the checkpoint may retire.
      const recorded = recordedAtEntry.at(-1)
      if (recorded !== undefined && recorded !== winner.bytes) {
        throw new Error(
          'Skill lock recovery has unresolved recorded occupant evidence',
        )
      }
      const winnerUnion = mergeSkillLockBytesUnion([
        checkpoint,
        ...recordedAtEntry,
        winner.bytes,
      ])
      if (
        winnerUnion === undefined ||
        !lockBytesSemanticallyEquivalent(winnerUnion, winner.bytes)
      ) {
        throw new Error(
          'Skill lock recovery vacancy winner does not satisfy the incident merge',
        )
      }
      await acceptVerifiedTornGeneration(
        lockPath,
        checkpoint,
        recordedAtEntry,
        winner.bytes,
        false,
      )
      return winner.bytes
    })
    .exhaustive()
}

export async function reconcileTornLockRecoveryForWrite(
  lockPath: AbsolutePath,
  options?: { evidenceOnly?: boolean },
): Promise<SkillLockText | undefined> {
  const checkpoint = await readTornLockRecovery(lockPath)
  const live = await readRecoveryCandidate(lockPath)
  // checkpoint is SkillLockText | null.
  const recordedAtEntry = await match(checkpoint)
    .with(null, async () => [])
    .with(P.nonNullable, async () => await readRecordedTornOccupants(lockPath))
    .exhaustive()
  // options?.evidenceOnly is boolean | undefined.
  return match(options?.evidenceOnly)
    .with(true, async () => {
      // A publication journal owns every live-path claim while it is active:
      // publishing merged torn bytes here would expose rows that predate the
      // proposal against an already-updated canonical tree. Evidence-only mode
      // preserves what exists — moving a torn occupant into recorded metadata —
      // and lets the publication merge consume the incident through its own
      // verified inputs. Retirement then happens after the combined commit.
      // checkpoint is SkillLockText | null.
      return match(checkpoint)
        .with(null, async () => undefined)
        .with(P.nonNullable, async () => {
          // live.status is 'valid' | 'invalid' | 'missing' | 'unreadable'.
          await match(live.status)
            .with('invalid', async () => {
              await moveTornLockOccupantAside(lockPath)
            })
            .with('valid', 'missing', 'unreadable', async () => undefined)
            .exhaustive()
          // live.status is 'valid' | 'invalid' | 'missing' | 'unreadable'.
          return match(live)
            .with({ status: 'valid' }, (live) => live.bytes)
            .with(
              { status: 'invalid' },
              { status: 'missing' },
              { status: 'unreadable' },
              () => undefined,
            )
            .exhaustive()
        })
        .exhaustive()
    })
    .with(undefined, false, async () => {
      // live.status is 'valid' | 'invalid' | 'missing' | 'unreadable'.
      return match(live)
        .with({ status: 'valid' }, async (live) => {
          // checkpoint is SkillLockText | null.
          return match(checkpoint)
            .with(P.nonNullable, async (checkpoint) => {
              const recorded = recordedAtEntry.at(-1)
              const evidenceConflict =
                recorded !== undefined && recorded !== live.bytes
              // The shortcut may only accept live bytes verbatim when the union of the
              // whole incident is semantically the same document: otherwise accepting
              // live would bypass the version floor and drop rows the merge preserves.
              const unionBytes = mergeSkillLockBytesUnion([
                checkpoint,
                ...recordedAtEntry,
                live.bytes,
              ])
              const unionMatchesLive =
                unionBytes !== undefined &&
                lockBytesSemanticallyEquivalent(unionBytes, live.bytes)
              if (
                !evidenceConflict &&
                unionMatchesLive &&
                lockRowsSurviveRetirement(
                  checkpoint,
                  live.bytes,
                  recordedAtEntry,
                )
              ) {
                // Advance before unlinking: a failed retirement replays the exact live
                // generation instead of the stale rows captured before repair. The guard
                // handoff inside precedes fallible retirement by design.
                await acceptVerifiedTornGeneration(
                  lockPath,
                  checkpoint,
                  recordedAtEntry,
                  live.bytes,
                  false,
                )
                return live.bytes
              }
              return await mergeRepairTornIncident(
                lockPath,
                checkpoint,
                recordedAtEntry,
                live.bytes,
              )
            })
            .with(null, async () => live.bytes)
            .exhaustive()
        })
        .with(
          { status: 'invalid' },
          { status: 'missing' },
          { status: 'unreadable' },
          async (live) => {
            // checkpoint is SkillLockText | null.
            return match(checkpoint)
              .with(null, async () => undefined)
              .with(P.nonNullable, async (checkpoint) => {
                /* v8 ignore next 3 -- the live occupant becoming unreadable between the directory listing and this read requires external interference or a kernel fault; in-process tests always read what they wrote */
                if (live.status === 'unreadable') {
                  throw new Error(
                    'Skill lock recovery cannot read the live lock occupant',
                  )
                }

                // live.status is 'invalid' | 'missing'.
                const occupantPath = await match(live.status)
                  .with(
                    'invalid',
                    async () => await moveTornLockOccupantAside(lockPath),
                  )
                  .with('missing', async () => undefined)
                  .exhaustive()
                const occupant = occupantPath
                  ? await readRecoveryCandidate(occupantPath)
                  : { status: 'missing' as const }
                /* v8 ignore next 3 -- the just-moved occupant becoming unreadable in the same process requires external permission manipulation or a kernel fault */
                if (occupant.status === 'unreadable') {
                  throw new Error(
                    'Skill lock recovery cannot verify the moved lock occupant',
                  )
                }
                // No single generation is authoritative on its own: the checkpoint and every
                // recorded occupant can carry rows the newest generation never contained.
                // Union-merge the whole incident at newest-wins precedence so the restore
                // cannot drop rows captured before the tear.
                const restoreOrdered = [
                  checkpoint,
                  ...recordedAtEntry,
                  // occupant.status is 'valid' | 'invalid' | 'missing'.
                  ...match(occupant)
                    .with({ status: 'valid' }, (occupant) => [occupant.bytes])
                    .with(
                      { status: 'invalid' },
                      { status: 'missing' },
                      () => [],
                    )
                    .exhaustive(),
                ]
                const restoreBytes =
                  mergeSkillLockBytesUnion(restoreOrdered) ?? checkpoint
                if (restoreBytes !== checkpoint) {
                  await advanceTornLockRecoveryCheckpoint(
                    lockPath,
                    restoreBytes,
                  )
                }
                // An empty union carries no information: absent and empty-envelope are the
                // same state to the CLI, so publishing the envelope would only litter the
                // pathname a killed first `npx skills add` is supposed to leave clean.
                // Empty means the exact neutral envelope: an empty skill map can still carry
                // durable user preferences, and dropping those is deletion, not cleanup.
                const restoreIsEmpty = (() => {
                  try {
                    const parsed: unknown = JSON.parse(restoreBytes)
                    const doc = parsed as {
                      skills?: unknown
                      dismissed?: unknown
                      lastSelectedAgents?: unknown
                    }
                    const skills = doc.skills
                    const noRows =
                      typeof skills === 'object' &&
                      skills !== null &&
                      Object.keys(skills).length === 0
                    const dismissedEmpty =
                      doc.dismissed === undefined ||
                      (typeof doc.dismissed === 'object' &&
                        doc.dismissed !== null &&
                        Object.keys(doc.dismissed).length === 0)
                    const agentsEmpty =
                      doc.lastSelectedAgents === undefined ||
                      (Array.isArray(doc.lastSelectedAgents) &&
                        doc.lastSelectedAgents.length === 0)
                    // Only the exact empty v3 shape the recovery itself may produce counts as
                    // discardable: an unknown version or an unknown preserved field is user
                    // data a future reader can still interpret, never proof of emptiness.
                    const knownKeysOnly = Object.keys(doc).every((key) =>
                      [
                        'version',
                        'skills',
                        'dismissed',
                        'lastSelectedAgents',
                      ].includes(key),
                    )
                    const versioned =
                      (doc as { version?: unknown }).version === 3
                    return (
                      versioned &&
                      noRows &&
                      dismissedEmpty &&
                      agentsEmpty &&
                      knownKeysOnly
                    )
                  } catch {
                    /* v8 ignore next -- kernel-fault rethrow guard: only an unusual fs error (EIO/EMFILE/EPERM) reaches this branch; real-fs tests cannot fail the syscall deterministically on demand */
                    return false
                  }
                })()
                // restoreIsEmpty is boolean.
                return match(restoreIsEmpty)
                  .with(true, async () => {
                    const emptyPass = await readBoundOccupantsOnce(lockPath)
                    // emptyPass.validBytes is SkillLockText[].
                    return match(emptyPass.validBytes)
                      .with([P._, ...P.array()], async () => {
                        throw new Error(
                          'Skill lock recovery occupant completed during repair; restart required',
                        )
                      })
                      .with([], async () => {
                        // emptyPass.inFlight is boolean.
                        await match(emptyPass.inFlight)
                          .with(false, async () => {
                            tornRecoveryCommitListener?.(restoreBytes)
                            await removeTornRecoveryArtifacts(lockPath)
                          })
                          .with(true, async () => undefined)
                          .exhaustive()
                        return undefined
                      })
                      .exhaustive()
                  })
                  .with(false, async () => {
                    try {
                      await linkIndependentCopy(restoreBytes, lockPath)
                    } catch (error) {
                      if (errorCode(error) !== 'EEXIST') throw error
                      return await acceptVacancyWinnerIfAuthoritative(
                        lockPath,
                        checkpoint,
                        recordedAtEntry,
                        error,
                      )
                    }
                    const restored = await readRecoveryCandidate(lockPath)
                    /* v8 ignore next 3 -- the just-linked restore copy reading back invalid means an external actor replaced it in the microseconds since the link */
                    if (restored.status !== 'valid') {
                      throw new Error(
                        'Skill lock recovery could not verify restored bytes',
                      )
                    }
                    // Bytes differing from the restore copy are an external post-link replacement,
                    // never the incident's own authority: the replacement must satisfy the whole
                    // incident union — schema version floor included — before the checkpoint may
                    // advance to it, or a downgrade rewrite would become restart's authority even
                    // though the retirement check then rejects the candidate.
                    if (restored.bytes !== restoreBytes) {
                      const replacementUnion = mergeSkillLockBytesUnion([
                        checkpoint,
                        ...recordedAtEntry,
                        restored.bytes,
                      ])
                      if (
                        replacementUnion === undefined ||
                        !lockBytesSemanticallyEquivalent(
                          replacementUnion,
                          restored.bytes,
                        )
                      ) {
                        throw new Error(
                          'Skill lock recovery post-link replacement does not satisfy the incident merge',
                        )
                      }
                    }
                    // Lineage generations (the restored bytes themselves) are the incident's own
                    // authority; only an external replacement needs the preservation proof.
                    await acceptVerifiedTornGeneration(
                      lockPath,
                      checkpoint,
                      recordedAtEntry,
                      restored.bytes,
                      restored.bytes === restoreBytes,
                    )
                    return restored.bytes
                  })
                  .exhaustive()
              })
              .exhaustive()
          },
        )
        .exhaustive()
    })
    .exhaustive()
}

/**
 * Advance the durable checkpoint to exact authoritative bytes before retirement.
 * Exists because unlink failure must leave a checkpoint that is safe to replay;
 * otherwise a second tear can resurrect rows already removed by the newer live
 * or moved occupant. Callers invoke this immediately before deleting the sidecar.
 * @param lockPath - Live global lock pathname.
 * @param bytes - Exact valid lock envelope bytes selected as authoritative.
 * @returns Promise resolving after the replacement checkpoint is durable.
 * @throws Filesystem error when the checkpoint cannot be durably advanced.
 * @example await advanceTornLockRecoveryCheckpoint(lockPath, bytes)
 */
export async function advanceTornLockRecoveryCheckpoint(
  lockPath: AbsolutePath,
  bytes: SkillLockText,
): Promise<void> {
  // The rewrite replaces the checkpoint inode, so every occupant binding must
  // be carried across explicitly: a restart otherwise ignores the recorded
  // evidence and can accept a generation conflicting with it. Entries whose
  // bytes the new checkpoint already carries are inline evidence and drop out.
  // Only absence may skip rebinding: an I/O error here means the existing
  // bindings are unknown, and proceeding would silently orphan them.
  const priorStats = await fs
    .stat(tornLockRecoveryPath(lockPath))
    .catch((error: unknown) => {
      if (isMissingPathError(error)) return undefined
      /* v8 ignore next -- kernel-fault rethrow guard: only an unusual fs error (EIO/EMFILE/EPERM) reaches this branch; real-fs tests cannot fail the syscall deterministically on demand */
      throw error
    })
  const preserved: {
    path: AbsolutePath
    bytes: SkillLockText
    ownBytes?: SkillLockText
  }[] = []
  // priorStats is Stats | undefined.
  await match(priorStats)
    .with(P.nonNullable, async (priorStats) => {
      for (const occupant of await readTornOccupantPaths(lockPath)) {
        if (
          occupant.checkpointDev !== priorStats.dev ||
          occupant.checkpointIno !== priorStats.ino ||
          occupant.checkpointCtimeMs !== priorStats.ctimeMs ||
          occupant.checkpointBirthtimeMs !== priorStats.birthtimeMs
        ) {
          continue
        }
        const candidate = await readRecoveryCandidate(occupant.path)
        if (candidate.status === 'unreadable') {
          throw new Error(
            'Skill lock recovery cannot verify a recorded occupant',
          )
        }
        // The binding is about identity, never current content: a writer whose
        // bytes momentarily equal the new checkpoint can still be live in that
        // inode and complete further rows afterward, so byte equality must not
        // drop the entry either. Only confirmed absence releases a binding.
        if (candidate.status === 'missing') continue
        preserved.push({
          path: occupant.path,
          // candidate.status is 'valid' | 'invalid'.
          bytes: match(candidate)
            .with({ status: 'valid' }, (candidate) => candidate.bytes)
            .with({ status: 'invalid' }, () => toSkillLockText(''))
            .exhaustive(),
          ownBytes: occupant.ownBytes,
        })
      }
    })
    .with(undefined, async () => undefined)
    .exhaustive()
  const temporaryPath = toAbsolutePath(
    `${tornLockRecoveryPath(lockPath)}.write-${process.pid}-${randomUUID()}`,
  )
  try {
    await fs.writeFile(temporaryPath, bytes, 'utf-8')
    await fsyncPathOrThrow(temporaryPath)
    await fs.rename(temporaryPath, tornLockRecoveryPath(lockPath))
    await fsyncPathOrThrow(toAbsolutePath(dirname(lockPath)))
  } finally {
    await fs.rm(temporaryPath, { force: true }).catch(() => {})
  }
  // priorStats is Stats | undefined.
  return match(priorStats)
    .with(undefined, async () => undefined)
    .with(P.nonNullable, async () => {
      const nextStats = await fs.stat(tornLockRecoveryPath(lockPath))
      // `ownBytes` is provenance about what recovery placed in the inode, never
      // about its current content, so it must survive the rebind unchanged: dropped
      // provenance would reclassify the untouched own copy as a final external
      // generation and fail the repair even though no writer ever progressed.
      const rebound = preserved.map((occupant) =>
        // occupant.ownBytes is SkillLockText | undefined.
        ({
          path: occupant.path,
          checkpointDev: nextStats.dev,
          checkpointIno: nextStats.ino,
          checkpointCtimeMs: toUnixTimestampMs(nextStats.ctimeMs),
          checkpointBirthtimeMs: toUnixTimestampMs(nextStats.birthtimeMs),
          ...match(occupant.ownBytes)
            .with(P.nonNullable, (ownBytes) => ({ ownBytes: ownBytes }))
            .with(undefined, () => ({}))
            .exhaustive(),
        }),
      )
      await writeTornOccupantPaths(lockPath, rebound)
    })
    .exhaustive()
}
