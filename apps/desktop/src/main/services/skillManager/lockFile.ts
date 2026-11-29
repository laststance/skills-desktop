import { createHash, randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'

import { SOURCE_DIR } from '@/main/constants'
import { errorCode, isMissingPathError } from '@/main/utils/errorCode'
import { extractErrorMessage } from '@/main/utils/errors'
import { fsyncPath, fsyncPathOrThrow } from '@/main/utils/fsyncPath'

import {
  decodeUtf8Lossless,
  isSkillLockEnvelopeBytes,
} from '../skillLockEnvelope'
import {
  durableLiveFileMatches,
  linkPreparedRecoveryCopy,
  prepareIndependentRecoveryCopy,
  mergeSkillLockBytesUnion,
  readTornLockRecoverySelection,
  reconcileTornLockRecoveryForWrite,
  type TornLockRecoverySelection,
} from '../skillLockRecovery'

import { sanitizeName } from './copyLayout'

/**
 * Global skill-lock IO for the skill manager — the CLI's version-3 schema at
 * the CLI's location, so users can keep using `npx skills` interchangeably.
 * Normal writes are atomic (temp file + fsync + rename in the same directory).
 * Strict update commits instead use a preserving vacancy transaction: the live
 * lock is moved aside and the replacement is claimed with an exclusive hard
 * link, so a concurrent atomic or in-place writer is preserved rather than
 * overwritten. That deliberately trades a microscopic absent-window for
 * fail-closed preservation; displaced and torn inodes remain as recovery links.
 *
 * Callers still serialize through the app's `runLockWrite` mutex because the
 * lock format itself is a read-modify-write document.
 *
 * Internal to `skillManager/` — not part of the module's public interface.
 */

/** Schema version the CLI reads. Anything lower is treated as empty. */
const SKILL_LOCK_VERSION = 3

/** Lock entry shape the CLI writes per skill (unknown extra fields pass through). */
export interface SkillLockEntry {
  source: string
  sourceType: string
  sourceUrl?: string
  ref?: string
  skillPath?: string
  skillFolderHash?: string
  installedAt?: string
  updatedAt?: string
  [extra: string]: unknown
}

/** Whole-file shape. Unknown top-level fields (`dismissed`, etc.) pass through. */
export interface SkillLockFile {
  version: number
  skills: Record<string, SkillLockEntry>
  [extra: string]: unknown
}

/**
 * Resolve the global lock path exactly as the CLI does. Read at call time
 * because `XDG_STATE_HOME` is an env input, not a constant.
 * @returns Absolute path of `.skill-lock.json`.
 * @example getSkillLockPath() // => '/Users/me/.agents/.skill-lock.json'
 */
function getSkillLockPath(): string {
  const xdgStateHome = process.env.XDG_STATE_HOME
  if (xdgStateHome) return join(xdgStateHome, 'skills', '.skill-lock.json')
  return join(homedir(), '.agents', '.skill-lock.json')
}

function createEmptyLock(): SkillLockFile {
  // `dismissed` is part of the CLI's empty-lock shape (prompt dismissal
  // state). A fresh lock written by the app must carry it so the file stays
  // byte-compatible with what the CLI itself would initialize.
  return { version: SKILL_LOCK_VERSION, skills: {}, dismissed: {} }
}

type ParsedSkillLock =
  | { kind: 'valid'; lock: SkillLockFile }
  | { kind: 'empty' }
  | { kind: 'invalid-shape' }
  | { kind: 'corrupt' }

/** Parse lock bytes once so lenient readers and strict update checks share the same shape rules. */
function parseSkillLockContent(content: string): ParsedSkillLock {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return { kind: 'corrupt' }
  }
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('version' in parsed) ||
    typeof parsed.version !== 'number' ||
    !('skills' in parsed) ||
    typeof parsed.skills !== 'object' ||
    parsed.skills === null ||
    Array.isArray(parsed.skills)
  ) {
    return { kind: 'invalid-shape' }
  }
  if (parsed.version < SKILL_LOCK_VERSION) return { kind: 'empty' }
  return { kind: 'valid', lock: parsed as SkillLockFile }
}

/** Journal pathname recording an in-flight preserving lock publication. */
function publicationJournalPath(lockPath: string): string {
  return `${lockPath}.publication-journal`
}

/** True when a candidate is this lock's own displaced sidecar in the same directory. */
function isDisplacedPathForLock(lockPath: string, candidate: string): boolean {
  return (
    dirname(candidate) === dirname(lockPath) &&
    basename(candidate).startsWith(`${basename(lockPath)}.displaced-`)
  )
}

/** True when a candidate is this lock's own publication temp in the same directory. */
function isTemporaryPathForLock(lockPath: string, candidate: string): boolean {
  return (
    dirname(candidate) === dirname(lockPath) &&
    basename(candidate).startsWith(`${basename(lockPath)}.tmp-`)
  )
}

/** True when a candidate is this lock's own immutable proposal copy in the same directory. */
function isProposalPathForLock(lockPath: string, candidate: string): boolean {
  return (
    dirname(candidate) === dirname(lockPath) &&
    basename(candidate).startsWith(`${basename(lockPath)}.proposal-`)
  )
}

/** True when a candidate is this lock's own preserved occupant in the same directory. */
function isOccupantPathForLock(lockPath: string, candidate: string): boolean {
  return (
    dirname(candidate) === dirname(lockPath) &&
    basename(candidate).startsWith(`${basename(lockPath)}.occupant-`)
  )
}

/** Durable roll-forward metadata for one strict publication transaction. */
interface PublicationJournal {
  version: 3
  displacedPath: string
  temporaryPath: string
  proposalPath: string
  rowKey: string
  expectedPublishedEntry: SkillLockEntry
  /** Canonical tree whose hash must match the expected row before recovery retires. */
  canonicalDir: string
  /**
   * Every preserved generation in the exact order recovery observed it. `bytes`
   * entries are valid live generations journaled before their inode could tear;
   * `path` entries are moved-aside occupant inodes; `own` marks bytes recovery
   * itself published, which never count as external evidence while unchanged.
   */
  generations?: PublicationGenerationRecord[]
}

/** One chronologically ordered preserved lock generation in a publication journal. */
type PublicationGenerationRecord = {
  bytes?: string
  path?: string
  own?: boolean
}

type PublicationJournalRead =
  { status: 'absent' } | { status: 'valid'; journal: PublicationJournal }

/**
 * Validate the durable journal shape before any recovery decision trusts it.
 * Exists as a separate predicate because malformed recovery metadata must be
 * fail-closed, while keeping the read path small enough to audit.
 * @param lockPath - Live global lock pathname.
 * @param parsed - JSON value read from the journal.
 * @returns Whether the value is a supported publication journal.
 * @example isPublicationJournalShape(lockPath, parsed) // => true
 */
/** Validate the transaction identity fields every journal version must bind. */
function hasValidJournalCore(
  lockPath: string,
  candidate: Partial<PublicationJournal>,
): boolean {
  return (
    candidate.version === 3 &&
    typeof candidate.displacedPath === 'string' &&
    isDisplacedPathForLock(lockPath, candidate.displacedPath) &&
    typeof candidate.temporaryPath === 'string' &&
    isTemporaryPathForLock(lockPath, candidate.temporaryPath) &&
    typeof candidate.proposalPath === 'string' &&
    isProposalPathForLock(lockPath, candidate.proposalPath) &&
    typeof candidate.rowKey === 'string' &&
    candidate.rowKey.length > 0
  )
}

/** Validate the published-row binding: entry shape plus exact canonical directory. */
function hasValidJournalRowBinding(
  candidate: Partial<PublicationJournal>,
): boolean {
  return (
    typeof candidate.expectedPublishedEntry === 'object' &&
    candidate.expectedPublishedEntry !== null &&
    !Array.isArray(candidate.expectedPublishedEntry) &&
    isValidLockEntryShape(candidate.expectedPublishedEntry) &&
    typeof candidate.rowKey === 'string' &&
    candidate.canonicalDir === join(SOURCE_DIR, sanitizeName(candidate.rowKey))
  )
}

/** Validate the optional preserved-generation lists carried by v2 journals. */
function hasValidJournalGenerations(
  lockPath: string,
  candidate: Partial<PublicationJournal>,
): boolean {
  if (candidate.generations === undefined) return true
  if (!Array.isArray(candidate.generations)) return false
  return candidate.generations.every((record) => {
    if (typeof record !== 'object' || record === null || Array.isArray(record))
      return false
    const { bytes, path, own } = record
    if (own !== undefined && own !== true) return false
    // Exactly one variant per record: a record carrying both would replay only
    // its bytes and silently discard whatever rows the pathname still held.
    if (bytes !== undefined && path !== undefined) return false
    // Owned provenance only exists for inline bytes: replay skips every
    // pathname record marked own, so accepting one discards a generation.
    if (own === true && path !== undefined) return false
    if (bytes !== undefined) {
      // Byte records must pass the same parser merging uses: anything looser
      // (for example a pre-v3 envelope) is accepted evidence that replays to
      // zero rows while the journal still retires.
      if (typeof bytes !== 'string' || !isSkillLockEnvelopeBytes(bytes))
        return false
      if (parseSkillLockContent(bytes).kind !== 'valid') return false
    }
    if (path !== undefined) {
      if (typeof path !== 'string' || !isOccupantPathForLock(lockPath, path))
        return false
    }
    return bytes !== undefined || path !== undefined
  })
}

function isPublicationJournalShape(
  lockPath: string,
  parsed: unknown,
): parsed is PublicationJournal {
  if (typeof parsed !== 'object' || parsed === null) return false
  const candidate = parsed as Partial<PublicationJournal>
  return (
    hasValidJournalCore(lockPath, candidate) &&
    hasValidJournalRowBinding(candidate) &&
    hasValidJournalGenerations(lockPath, candidate)
  )
}

/**
 * Read the publication journal fail-closed. A missing journal is normal; an
 * unreadable or malformed one is not empty-lock evidence because the live lock
 * may be inside the transaction's deliberate vacancy window.
 * @param lockPath - Live global lock pathname.
 * @returns Absence, or validated journal metadata.
 * @throws Error when journal bytes exist but cannot be trusted.
 * @example await readPublicationJournal('/state/skills/.skill-lock.json')
 */
async function readPublicationJournal(
  lockPath: string,
): Promise<PublicationJournalRead> {
  let raw: string
  try {
    const decoded = decodeUtf8Lossless(
      await fs.readFile(publicationJournalPath(lockPath)),
    )
    if (decoded === undefined) {
      throw new Error('Skill lock publication journal is corrupt')
    }
    raw = decoded
  } catch (error) {
    if (isMissingPathError(error)) return { status: 'absent' }
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Skill lock publication journal is corrupt')
  }
  if (!isPublicationJournalShape(lockPath, parsed)) {
    throw new Error('Skill lock publication journal has an invalid shape')
  }
  return {
    status: 'valid',
    journal: parsed,
  }
}

/**
 * Durably write publication metadata before the live lock is vacated. The
 * journal itself uses temp+fsync+rename so crash recovery never depends on a
 * torn pointer file.
 * @param lockPath - Live global lock pathname.
 * @param journal - Transaction metadata needed for deterministic roll-forward.
 * @returns Promise resolving only after journal and directory flushes succeed.
 * @throws Filesystem error when durability cannot be proven.
 * @example await writePublicationJournal(lockPath, journal)
 */
async function writePublicationJournal(
  lockPath: string,
  journal: PublicationJournal,
): Promise<void> {
  const journalPath = publicationJournalPath(lockPath)
  const tmpJournalPath = `${journalPath}.tmp-${process.pid}-${randomUUID()}`
  try {
    await fs.writeFile(tmpJournalPath, JSON.stringify(journal), 'utf-8')
    await fsyncPathOrThrow(tmpJournalPath)
    await fs.rename(tmpJournalPath, journalPath)
    await fsyncPathOrThrow(dirname(lockPath))
  } catch (error) {
    /* v8 ignore start -- journal write/fsync/rename failures are kernel-level I/O faults no in-process test can raise deterministically; the cleanup is best-effort before the original error propagates */
    await fs.rm(tmpJournalPath, { force: true }).catch(() => {})
    throw error
    /* v8 ignore stop */
  }
}

/**
 * True when valid lock bytes contain the exact row this publication journal is
 * allowed to roll forward. Exists because a syntactically valid lock with the
 * wrong version of the row must never become authoritative merely because a
 * journal pathname points at it.
 * @param bytes - Candidate lock bytes read from a journal target.
 * @param rowKey - Raw row key named by the journal.
 * @param expectedEntry - Exact row the strict update intended to publish.
 * @returns Whether the candidate is a valid lock carrying that exact row.
 * @example lockBytesHaveExpectedRow(bytes, 'alpha', row) // => true
 */
function lockBytesHaveExpectedRow(
  bytes: string,
  rowKey: string,
  expectedEntry: SkillLockEntry,
): boolean {
  const parsed = parseSkillLockContent(bytes)
  if (parsed.kind !== 'valid') return false
  const row = parsed.lock.skills[rowKey]
  return (
    typeof row === 'object' &&
    row !== null &&
    !Array.isArray(row) &&
    stableJson(row) === stableJson(expectedEntry)
  )
}

/**
 * Read a file only when it exists; real I/O errors remain fail-closed evidence.
 * Malformed UTF-8 yields undefined for the same reason absence does: bytes that
 * cannot decode exactly can never be a valid lock generation, so they carry no
 * mergeable evidence either way.
 */
async function readFileIfPresent(path: string): Promise<string | undefined> {
  try {
    return decodeUtf8Lossless(await fs.readFile(path))
  } catch (error) {
    if (isMissingPathError(error)) return undefined
    /* v8 ignore next -- kernel-fault rethrow guard: only an unusual fs error (EIO/EMFILE/EPERM) reaches this branch; real-fs tests cannot fail the syscall deterministically on demand */
    throw error
  }
}

/**
 * Merge lock generations against the independently prepared proposal baseline.
 * A generation only wins an unrelated row when it differs from that baseline;
 * this prevents the updater's own fast-path hardlink from looking newer than a
 * completed pre-vacancy edit. When several external generations differ, the
 * newest differing generation wins. A missing row is not deletion evidence during
 * recovery because a stale external save cannot be distinguished from an explicit
 * unrelated-row removal; publication favors preserving rows and never uses the
 * transaction to garbage-collect them.
 * @param liveBytes - Valid or invalid current live bytes, when present.
 * @param displacedBytes - Pre-vacancy generation bytes, when present.
 * @param proposalBytes - Independently fsynced baseline proposal bytes.
 * @param rowKey - Raw row key being updated.
 * @param expectedEntry - Exact tree-consistent row to force.
 * @param occupantBytes - Preserved post-vacancy generations in chronological order.
 * @returns Merged lock bytes containing the expected row and preserved unrelated rows.
 * @example mergePublicationGenerations(live, displaced, proposal, 'alpha', row, [])
 */
function mergePublicationGenerations(
  liveBytes: string | undefined,
  orderedEvidenceBytes: readonly (string | undefined)[],
  proposalBytes: string,
  rowKey: string,
  expectedEntry: SkillLockEntry,
): string {
  const baselineParsed = parseSkillLockContent(proposalBytes)
  /* v8 ignore next 3 -- every caller validates proposal bytes first: the mutation path gates them through lockBytesHaveExpectedRow (which returns false for non-valid content) and the observation path reads them through readJournalProposal, so only a refactor breaking that invariant reaches this throw */
  if (baselineParsed.kind !== 'valid') {
    throw new Error('Skill lock publication proposal is not valid lock JSON')
  }
  const baseline = baselineParsed.lock
  const generationBytes = [...orderedEvidenceBytes, liveBytes]
  const generations = generationBytes
    .map((bytes) =>
      bytes === undefined ? undefined : parseSkillLockContent(bytes),
    )
    .flatMap((parsed) => (parsed?.kind === 'valid' ? [parsed.lock] : []))

  const missing = Symbol('missing')
  const rowAt = (lock: SkillLockFile, key: string): unknown =>
    Object.prototype.hasOwnProperty.call(lock.skills, key)
      ? lock.skills[key]
      : missing
  const sameRow = (left: unknown, right: unknown): boolean =>
    left === missing && right === missing
      ? true
      : left !== missing &&
        right !== missing &&
        stableJson(left) === stableJson(right)

  const merged = structuredClone(baseline)
  // Null-prototype rows are required for literal keys such as `__proto__`;
  // assignment into a normal object would invoke the inherited setter instead.
  merged.skills = Object.create(null) as Record<string, SkillLockEntry>
  const keys = new Set<string>(Object.keys(baseline.skills))
  for (const generation of generations) {
    for (const key of Object.keys(generation.skills)) keys.add(key)
  }
  for (const key of keys) {
    if (key === rowKey) continue
    const baselineRow = rowAt(baseline, key)
    let selected = baselineRow
    for (const generation of generations) {
      const generationRow = rowAt(generation, key)
      if (generationRow !== missing && !sameRow(generationRow, baselineRow)) {
        selected = generationRow
      }
    }
    if (selected !== missing) {
      merged.skills[key] = structuredClone(selected) as SkillLockEntry
    }
  }
  merged.skills[rowKey] = structuredClone(expectedEntry)
  // Established non-row preferences are user state, not transaction metadata.
  // Preserve newer present values from valid generations using the same
  // baseline rules as unrelated rows; absence is not deletion evidence here either.
  for (const field of ['dismissed', 'lastSelectedAgents'] as const) {
    const baselineValue = baseline[field]
    let selected = baselineValue
    for (const generation of generations) {
      if (!Object.prototype.hasOwnProperty.call(generation, field)) continue
      const generationValue = generation[field]
      if (stableJson(generationValue) !== stableJson(baselineValue)) {
        selected = generationValue
      }
    }
    if (selected === undefined) delete merged[field]
    else merged[field] = structuredClone(selected)
  }
  return JSON.stringify(merged, null, 2)
}

/** Throw when two raw lock keys would own the same canonical directory. */
function assertNoSanitizedKeyCollision(bytes: string): void {
  const parsed = parseSkillLockContent(bytes)
  /* v8 ignore next 3 -- the merged bytes reaching this collision check are JSON.stringify output of an already-valid lock document produced by mergePublicationGenerations, so they always parse valid; only a hand-crafted call outside that invariant reaches this throw */
  if (parsed.kind !== 'valid') {
    throw new Error('Merged skill lock publication is invalid')
  }
  const ownerBySanitized = new Map<string, string>()
  for (const key of Object.keys(parsed.lock.skills)) {
    const sanitized = sanitizeName(key)
    const owner = ownerBySanitized.get(sanitized)
    if (owner !== undefined && owner !== key) {
      throw new Error(
        `Skill lock publication is ambiguous: ${owner} and ${key} resolve to ${sanitized}`,
      )
    }
    ownerBySanitized.set(sanitized, key)
  }
}

/** True when two valid lock byte strings describe the same JSON value. */
function lockBytesSemanticallyEqual(first: string, second: string): boolean {
  try {
    return stableJson(JSON.parse(first)) === stableJson(JSON.parse(second))
  } catch {
    return false
  }
}

/** Verify that the canonical tree still matches the row recovery intends to publish. */
async function verifyPublicationTree(
  journal: PublicationJournal,
): Promise<string> {
  const canonicalStats = await fs.lstat(journal.canonicalDir)
  if (!canonicalStats.isDirectory() || canonicalStats.isSymbolicLink()) {
    throw new Error('Skill lock publication journal canonical path is invalid')
  }
  const expectedHash = journal.expectedPublishedEntry.canonicalCopyHash
  if (typeof expectedHash !== 'string') {
    throw new Error('Skill lock publication journal has no canonical hash')
  }
  const actualHash = await computeCanonicalCopyHash(journal.canonicalDir)
  if (actualHash !== expectedHash) {
    throw new Error(
      'Skill lock publication recovery found a canonical tree mismatch',
    )
  }
  // The walk is long enough for the root pathname to be replaced: a symlink to
  // the displaced tree hashes identically, so content alone cannot reject the
  // substitution. The root identity — type, device, and inode — must survive
  // the walk unchanged before preview, claim, or retirement may rely on it.
  const postWalkStats = await fs.lstat(journal.canonicalDir)
  /* v8 ignore next 10 -- replacing the canonical root inode mid-walk requires a second process racing the hash walk at kernel scheduling granularity; no single-process test can interleave the replacement between the pre- and post-walk stats */
  if (
    !postWalkStats.isDirectory() ||
    postWalkStats.isSymbolicLink() ||
    postWalkStats.dev !== canonicalStats.dev ||
    postWalkStats.ino !== canonicalStats.ino
  ) {
    throw new Error(
      'Skill lock publication canonical root was replaced during verification',
    )
  }
  return actualHash
}

/** Retire publication artifacts only after live bytes and the canonical tree verify. */
async function retireResolvedPublicationJournal(
  lockPath: string,
  journal: PublicationJournal,
): Promise<void> {
  // The final publication decision has already reconciled torn state. Doing it
  // here would let a newly observed generation bypass merge validation while its
  // journal is retired. Confirm journal removal before deleting the proposal:
  // if unlinking fails or is uncertain, the surviving journal must retain its
  // recovery input.
  const journalPath = publicationJournalPath(lockPath)
  await fs.rm(journalPath, { force: true })
  try {
    await fs.stat(journalPath)
    /* v8 ignore next 3 -- a successful fs.rm followed by a stat that still sees the journal means either the unlink silently failed (a kernel/filesystem violation of rm semantics) or another process recreated the file in the microsecond gap; neither interleaving is constructible in a single-process test */
    throw new Error(
      'Skill lock publication journal removal could not be confirmed',
    )
  } catch (error) {
    if (!isMissingPathError(error)) throw error
  }
  await fsyncPathOrThrow(dirname(lockPath))
  await fs.rm(journal.temporaryPath, { force: true }).catch(() => {})
  await fs.rm(journal.proposalPath, { force: true }).catch(() => {})
  await fsyncPathOrThrow(dirname(lockPath))
}

/**
 * Persist the accepted live generation before its canonical hash walk begins.
 * Exists because the walk is long and fallible: a tear during it would
 * otherwise lose every unrelated row the accepted document carried. Only an
 * immediately redundant repeat is deduplicated — the same value recurring
 * after an intervening save carries new precedence and must replay latest.
 * @param lockPath - Live global lock pathname.
 * @param journal - Mutable in-memory journal mirrored to disk on change.
 * @param bytes - Exact valid accepted bytes to record.
 * @returns Promise resolving after any needed journal rewrite is durable.
 * @example await journalAcceptedGenerationBeforeVerification(lockPath, journal, bytes)
 */
async function journalAcceptedGenerationBeforeVerification(
  lockPath: string,
  journal: PublicationJournal,
  bytes: string,
): Promise<void> {
  const lastRecord = (journal.generations ?? []).at(-1)
  const alreadyJournaled =
    lastRecord?.bytes !== undefined &&
    lockBytesSemanticallyEqual(lastRecord.bytes, bytes)
  if (alreadyJournaled) return
  const observedGenerations: PublicationGenerationRecord[] = [
    ...(journal.generations ?? []),
    { bytes },
  ]
  await writePublicationJournal(lockPath, {
    ...journal,
    generations: observedGenerations,
  })
  journal.generations = observedGenerations
}

/** Read every durable generation named by a publication journal. */
async function readPublicationGenerationInputs(
  lockPath: string,
  journal: PublicationJournal,
): Promise<{
  displacedBytes: string | undefined
  tornBytes: string | undefined
  occupantBytes: (string | undefined)[]
}> {
  // Malformed bytes are evidence-shaped state, not absence: two different
  // malformed occupants must fingerprint differently or the stability check
  // would accept a writer observably changing the input mid-check. The hash
  // sentinel is unparseable, so merge evidence still excludes it either way.
  const displacedRaw = await fs
    .readFile(journal.displacedPath)
    .catch((error: unknown) => {
      if (isMissingPathError(error)) return undefined
      /* v8 ignore next -- a non-ENOENT read error on the displaced sidecar is a kernel-level I/O fault no in-process test can sequence inside the observation flow */
      throw error
    })
  const displacedBytes =
    displacedRaw === undefined
      ? undefined
      : (decodeUtf8Lossless(displacedRaw) ??
        `\x00malformed-utf8:${createHash('sha256').update(displacedRaw).digest('hex')}`)
  const occupantBytes: (string | undefined)[] = []
  // A `.recovering` incident can coexist with the publication journal. Its rows
  // are the oldest evidence here: publication must merge them or its own live
  // copy would supersede the only record of an unrelated row.
  const tornSelection = await readTornLockRecoverySelection(lockPath)
  const tornBytes = tornSelection?.bytes
  // Replay in the exact order recovery recorded each generation: precedence is
  // chronological, so interleaving observations and moved occupants matters.
  // Inline byte records are historical snapshots fixed at their journal
  // positions; pathname records contribute only the knowledge that the source
  // exists — the fresh re-read is a NEW observation and must take precedence
  // AFTER every historical snapshot, or replaying the stale inline copy later
  // would reverse edits a writer made to the same inode.
  const occupantPaths: string[] = []
  const isOwnCopy = journaledOwnCopyBytes(journal, undefined)
  // External inline records always replay at their recorded positions: they
  // are durable observations of other writers, and publishing identical bytes
  // later can never revoke evidence that was already established.
  const inlineExternal: string[] = []
  for (const record of journal.generations ?? []) {
    if (record.own === true) continue
    if (record.bytes !== undefined) {
      inlineExternal.push(record.bytes)
      occupantBytes.push(record.bytes)
      continue
    }
    if (record.path !== undefined && !occupantPaths.includes(record.path)) {
      occupantPaths.push(record.path)
    }
  }
  // A re-read advances precedence only when its source actually changed: bytes
  // matching any journaled observation are that same generation, already in
  // the merge at its original position, while unmatched bytes are genuinely
  // new evidence and correctly win as the newest observation.
  const alreadyObserved = (bytes: string | undefined): boolean =>
    bytes !== undefined &&
    inlineExternal.some((inline) => lockBytesSemanticallyEqual(inline, bytes))
  if (!isOwnCopy(displacedBytes) && !alreadyObserved(displacedBytes)) {
    occupantBytes.push(displacedBytes)
  }
  for (const occupantPath of occupantPaths) {
    const freshBytes = await readFileIfPresent(occupantPath)
    if (!isOwnCopy(freshBytes) && !alreadyObserved(freshBytes)) {
      occupantBytes.push(freshBytes)
    }
  }
  return { displacedBytes, tornBytes, occupantBytes }
}

/**
 * Reconcile the live lock to the durable proposal. Valid external occupants are
 * never overwritten or discarded: they are moved aside, re-read, and their
 * unrelated rows are merged into the roll-forward result. Invalid bytes are also
 * preserved at occupant sidecars. The bounded loop leaves the journal in place
 * when a constantly changing external writer prevents a verifiable outcome.
 * @param lockPath - Live global lock pathname.
 * @param journal - Durable publication transaction metadata.
 * @param proposalBytes - Independently fsynced proposal bytes.
 * @returns Exact valid live bytes containing the expected row.
 * @throws Error when live/tree state cannot be verified safely.
 */
/** Mutable generation inputs shared across one reconciliation's bounded retries. */
type PublicationGenerationState = {
  displacedBytes: string | undefined
  tornBytes: string | undefined
  occupantBytes: (string | undefined)[]
}

/**
 * Order merge evidence oldest-first: torn-incident rows predate the displaced
 * pre-transaction lock, which predates every occupant observed during recovery.
 * Precedence is chronological — the last differing present row wins — so the
 * sequence decides which unrelated rows survive retirement.
 * @param tornBytes - Selected incident evidence, or undefined when absent.
 * @param displacedBytes - Pre-transaction lock bytes, or undefined.
 * @param occupantBytes - Occupant generations in the order they were recorded.
 * @returns Evidence array in merge precedence order, holes allowed.
 * @example orderedPublicationEvidence(torn, displaced, occupants)
 */
function orderedPublicationEvidence(
  tornBytes: string | undefined,
  displacedBytes: string | undefined,
  occupantBytes: readonly (string | undefined)[],
): (string | undefined)[] {
  return [
    validLockBytes(tornBytes),
    validLockBytes(displacedBytes),
    ...occupantBytes,
  ]
}

/** Narrow a generation to bytes parseable as a valid lock, dropping corrupt input. */
function validLockBytes(bytes: string | undefined): string | undefined {
  return bytes !== undefined && parseSkillLockContent(bytes).kind === 'valid'
    ? bytes
    : undefined
}

/**
 * Re-apply one row upsert to the reconciled live document before publication.
 * Exists because the caller's content was computed before recovery ran: rows
 * recovery itself just surfaced are absent from it, and publishing verbatim
 * would overwrite them in the same transaction that accepted them. When the
 * reconciled live document already carries the exact row the content is left
 * untouched; otherwise the rewritten proposal and temp copies are re-fsynced.
 * @param lockPath - Live global lock pathname.
 * @param rowKey - Raw lock key this publication upserts.
 * @param expectedEntry - Exact row value the upsert must commit.
 * @param content - Precomputed publication document.
 * @param tmpPath - Fast-path hardlink source to rewrite on change.
 * @param proposalPath - Independently fsynced proposal to rewrite on change.
 * @returns The publication document to use, reapplied or original.
 * @example await reapplyRowUpsertToReconciledLive(path, key, entry, content, tmp, proposal)
 */
async function reapplyRowUpsertToReconciledLive(
  lockPath: string,
  rowKey: string,
  expectedEntry: SkillLockEntry,
  content: string,
  tmpPath: string,
  proposalPath: string,
): Promise<string> {
  const reconciledLive = await readFileIfPresent(lockPath)
  if (reconciledLive === undefined) return content
  const reparsed = parseSkillLockContent(reconciledLive)
  if (reparsed.kind !== 'valid') return content
  const reconciledRow = reparsed.lock.skills[rowKey]
  if (
    reconciledRow !== undefined &&
    stableJson(reconciledRow) === stableJson(expectedEntry)
  ) {
    return content
  }
  reparsed.lock.skills[rowKey] = expectedEntry
  const reapplied = JSON.stringify(reparsed.lock, null, 2)
  /* v8 ignore start -- the reconciled live diverging from the precomputed content requires an external writer adding rows between the operation start and this reapply; single-process tests always recompute identical bytes */
  if (reapplied === content) return content
  await fs.writeFile(tmpPath, reapplied, 'utf-8')
  await fsyncPathOrThrow(tmpPath)
  await fs.writeFile(proposalPath, reapplied, 'utf-8')
  await fsyncPathOrThrow(proposalPath)
  return reapplied
  /* v8 ignore stop */
}

/**
 * Snapshot the pre-transaction live bytes into the journal's first generation
 * slot. Exists because those bytes become the displaced inode's content
 * verbatim: every later re-read of that inode can then tell an unchanged file
 * — which must keep this oldest precedence position — from a genuine new write
 * landing in the same inode mid-transaction.
 * @param lockPath - Live global lock pathname, read before the vacancy rename.
 * @param journal - Mutable in-memory journal mirrored to disk on change.
 * @returns Promise resolving once the in-memory journal carries the snapshot.
 * @example await snapshotPreTransactionLiveIntoJournal(lockPath, journal)
 */
async function snapshotPreTransactionLiveIntoJournal(
  lockPath: string,
  journal: PublicationJournal,
): Promise<void> {
  const preTransactionLive = await readFileIfPresent(lockPath)
  if (
    preTransactionLive !== undefined &&
    parseSkillLockContent(preTransactionLive).kind === 'valid'
  ) {
    journal.generations = [{ bytes: preTransactionLive }]
  }
}

/** Exact bytes recovery itself published, journaled across restarts and in-memory. */
function journaledOwnCopyBytes(
  journal: PublicationJournal,
  inMemoryBytes: string | undefined,
): (bytes: string | undefined) => boolean {
  const ownBytes = (journal.generations ?? [])
    .filter((record) => record.own === true && record.bytes !== undefined)
    .map((record) => record.bytes)
    .filter((bytes): bytes is string => bytes !== undefined)
  if (inMemoryBytes !== undefined) ownBytes.push(inMemoryBytes)
  return (bytes) =>
    bytes !== undefined &&
    ownBytes.some((own) => lockBytesSemanticallyEqual(own, bytes))
}

/**
 * Attempt the final acceptance decision for a live publication that already
 * merged cleanly. Exists as its own step because the canonical hash walk is long
 * enough for external saves to supersede the row being accepted: the live inode
 * must be reclassified, flushed, and only then may the durable journal retire.
 * @param lockPath - Live global lock pathname.
 * @param journal - Durable publication transaction metadata.
 * @param proposalBytes - Independently fsynced proposal bytes.
 * @param recoveryPublishedBytes - Bytes this recovery itself published, if any.
 * @param generations - Mutable merge inputs, refreshed before the final decision.
 * @returns Accepted exact live bytes, or undefined when the transaction must retry.
 * @example await finalizeAcceptedPublication(lockPath, journal, proposal, undefined, generations)
 */
async function finalizeAcceptedPublication(
  lockPath: string,
  journal: PublicationJournal,
  proposalBytes: string,
  recoveryPublishedBytes: string | undefined,
  generations: PublicationGenerationState,
): Promise<string | undefined> {
  await verifyPublicationTree(journal)
  // The walk is long: the proposal must still be byte-identical afterward, or
  // the decision inputs no longer describe a stable transaction.
  try {
    const reprobedProposal = await readJournalProposal(journal)
    /* v8 ignore next -- the proposal bytes changing between the merge decision and this re-probe requires an external actor editing or deleting the proposal file mid-recovery; that interleaving belongs to a second process and cannot be sequenced in-process */
    if (reprobedProposal !== proposalBytes) return undefined
  } catch {
    /* v8 ignore next -- the proposal read failing only inside the re-probe window means the file vanished or corrupted after the merge decision already validated it, which again requires mid-recovery external mutation */
    return undefined
  }
  // Torn evidence must reach the final publication decision, but the live
  // claim itself belongs to this journal alone: independently published torn
  // bytes would expose rows that predate the proposal against the already
  // updated canonical tree. Evidence-only mode preserves every generation for
  // the merge below without ever writing the live pathname.
  await reconcileTornLockRecoveryForWrite(lockPath, { evidenceOnly: true })
  const reread = await readPublicationGenerationInputs(lockPath, journal)
  generations.displacedBytes = reread.displacedBytes
  generations.tornBytes = reread.tornBytes
  generations.occupantBytes = reread.occupantBytes
  const finalEvaluation = await evaluateLivePublication(
    lockPath,
    journal.rowKey,
    journal.expectedPublishedEntry,
  )
  const finalLiveBytes =
    finalEvaluation.status === 'accepted' ||
    finalEvaluation.status === 'conflict'
      ? finalEvaluation.bytes
      : undefined
  const finalMergedBytes = mergePublicationGenerations(
    journaledOwnCopyBytes(journal, recoveryPublishedBytes)(finalLiveBytes)
      ? undefined
      : finalLiveBytes,
    orderedPublicationEvidence(
      generations.tornBytes,
      undefined,
      generations.occupantBytes,
    ),
    proposalBytes,
    journal.rowKey,
    journal.expectedPublishedEntry,
  )
  // The final evaluation is evidence whether or not it accepts: a conflicting
  // valid document can still carry rows seen nowhere else, and a tear before
  // the next retry would otherwise lose them with the transaction retiring.
  if (
    finalLiveBytes !== undefined &&
    !journaledOwnCopyBytes(journal, recoveryPublishedBytes)(finalLiveBytes)
  ) {
    await journalAcceptedGenerationBeforeVerification(
      lockPath,
      journal,
      finalLiveBytes,
    )
  }
  assertNoSanitizedKeyCollision(finalMergedBytes)
  /* v8 ignore next 4 -- the final evaluation failing after the occupant claim succeeded means another writer replaced the live bytes between the exclusive link and this comparison; that interleaving requires a concurrent process and cannot be ordered in-process */
  if (
    finalEvaluation.status !== 'accepted' ||
    !lockBytesSemanticallyEqual(finalEvaluation.bytes, finalMergedBytes)
  ) {
    return undefined
  }
  /* v8 ignore next 3 -- durableLiveFileMatches false here means the live inode changed during its own fsync-and-revalidate window, which again requires a concurrent external writer */
  if (!(await durableLiveFileMatches(lockPath, finalEvaluation.bytes))) {
    return undefined
  }
  await fsyncPathOrThrow(dirname(lockPath))
  // Even if retirement cleanup now fails, the accepted bytes are the committed
  // generation the outer batch checkpoint must preserve.
  publicationRecoveryCommitListener?.(finalEvaluation.bytes)
  await retireResolvedPublicationJournal(lockPath, journal)
  return finalEvaluation.bytes
}

/**
 * Record the intended occupant move in the durable journal before it happens.
 * Exists because a crash or failed write after the move must let the next retry
 * reconstruct every generation: the observation record precedes the pathname
 * record because chronology is merge precedence. Live bytes identical to
 * recovery's own copy are not evidence and are never journaled as input.
 * @param lockPath - Live global lock pathname.
 * @param journal - Mutable in-memory journal mirrored to disk.
 * @param liveBytes - Live bytes observed this attempt, when readable.
 * @param recoveryPublishedBytes - Bytes recovery published this process, if any.
 * @returns Occupant destination pathname plus the live evidence bytes pushed.
 * @example await journalOccupantMoveIntent(lockPath, journal, live, own)
 */
async function journalOccupantMoveIntent(
  lockPath: string,
  journal: PublicationJournal,
  liveBytes: string | undefined,
  recoveryPublishedBytes: string | undefined,
): Promise<{ occupantPath: string; liveEvidenceBytes: string | undefined }> {
  const occupantPath = `${lockPath}.occupant-${process.pid}-${randomUUID()}`
  const liveIsOwnCopy = journaledOwnCopyBytes(
    journal,
    recoveryPublishedBytes,
  )(liveBytes)
  const liveEvidenceBytes =
    liveBytes !== undefined &&
    !liveIsOwnCopy &&
    parseSkillLockContent(liveBytes).kind === 'valid'
      ? liveBytes
      : undefined
  const nextGenerations: PublicationGenerationRecord[] = [
    ...(journal.generations ?? []),
    ...(liveEvidenceBytes !== undefined ? [{ bytes: liveBytes }] : []),
    { path: occupantPath },
  ]
  await writePublicationJournal(lockPath, {
    ...journal,
    generations: nextGenerations,
  })
  journal.generations = nextGenerations
  return { occupantPath, liveEvidenceBytes }
}

/**
 * Move the live occupant aside, then read and journal the bytes that actually
 * moved. Exists because a late writer can complete between the entry probe and
 * the rename: only the post-move read describes the generation the vacancy
 * merge may consume, and the durable record must precede any use of it.
 * @param lockPath - Live global lock pathname.
 * @param journal - Mutable in-memory journal mirrored to disk.
 * @param occupantPath - Journaled pathname the occupant moves to.
 * @param recoveryPublishedBytes - Bytes recovery published this process, if any.
 * @returns Exact bytes read from the moved inode, or undefined when absent.
 * @example await moveAndJournalLiveOccupant(lockPath, journal, aside, own)
 */
async function moveAndJournalLiveOccupant(
  lockPath: string,
  journal: PublicationJournal,
  occupantPath: string,
  recoveryPublishedBytes: string | undefined,
): Promise<string | undefined> {
  let movedOccupantPath: string | undefined
  try {
    await fs.rename(lockPath, occupantPath)
    movedOccupantPath = occupantPath
  } catch (error) {
    /* v8 ignore next -- a non-ENOENT rename failure is a kernel-level I/O fault (EACCES/EPERM/ENOSPC) that single-process tests cannot inject into fs.rename without replacing the function the implementation actually calls */
    if (!isMissingPathError(error)) throw error
  }
  const occupantBytes = movedOccupantPath
    ? await readFileIfPresent(movedOccupantPath)
    : undefined
  await journalMovedOccupantBytes(
    lockPath,
    journal,
    occupantBytes,
    recoveryPublishedBytes,
  )
  return occupantBytes
}

/**
 * Persist freshly read moved-occupant bytes before acting on them. Exists
 * because once the inode tears neither its pathname nor the earlier observation
 * reconstructs these bytes; own copies are already durable inline in the
 * journal and are never evidence.
 * @param lockPath - Live global lock pathname.
 * @param journal - Mutable in-memory journal mirrored to disk.
 * @param occupantBytes - Bytes read from the moved occupant, when readable.
 * @param recoveryPublishedBytes - Bytes recovery published this process, if any.
 * @returns Promise resolving after any needed journal rewrite is durable.
 * @example await journalMovedOccupantBytes(lockPath, journal, bytes, own)
 */
async function journalMovedOccupantBytes(
  lockPath: string,
  journal: PublicationJournal,
  occupantBytes: string | undefined,
  recoveryPublishedBytes: string | undefined,
): Promise<void> {
  if (
    occupantBytes === undefined ||
    journaledOwnCopyBytes(journal, recoveryPublishedBytes)(occupantBytes) ||
    parseSkillLockContent(occupantBytes).kind !== 'valid'
  ) {
    return
  }
  const withOccupant: PublicationGenerationRecord[] = [
    ...(journal.generations ?? []),
    { bytes: occupantBytes },
  ]
  await writePublicationJournal(lockPath, {
    ...journal,
    generations: withOccupant,
  })
  journal.generations = withOccupant
}

/**
 * Prepare, prove, and claim one vacancy publication attempt. Exists so every
 * claim orders its steps identically: fsync the independent inode first, walk
 * the canonical tree immediately before the exclusive link, and record copy
 * provenance before the link so no fault window can hide ownership.
 * @param lockPath - Live global lock pathname.
 * @param journal - Mutable in-memory journal mirrored to disk.
 * @param publishBytes - Exact merged bytes this attempt publishes.
 * @returns True when the exclusive link landed, false when another writer won.
 * @example await claimVacancyWithPreparedCopy(lockPath, journal, bytes) // => true
 */
async function claimVacancyWithPreparedCopy(
  lockPath: string,
  journal: PublicationJournal,
  publishBytes: string,
): Promise<boolean> {
  const preparedCopyPath = await prepareIndependentRecoveryCopy(
    publishBytes,
    lockPath,
  )
  // Provenance precedes verification: the journal write is the last fallible
  // step allowed between the tree proof and the exclusive link. Own-ness is
  // safe even when verification then fails — it only ever suppresses
  // generations byte-identical to what recovery merged anyway.
  const ownGenerations: PublicationGenerationRecord[] = [
    ...(journal.generations ?? []),
    { bytes: publishBytes, own: true },
  ]
  // Every failure before the link attempt owns the prepared copy's removal:
  // the link helper only takes over cleanup once invoked, so a journal-write
  // or verification throw would otherwise leak a synced `.restore-*` file on
  // every retried publication.
  try {
    await writePublicationJournal(lockPath, {
      ...journal,
      generations: ownGenerations,
    })
    journal.generations = ownGenerations
    await verifyPublicationTree(journal)
  } catch (error) {
    /* v8 ignore next 2 -- a write/verification failure after preparation means an injected kernel fault or canonical-tree replacement race; the cleanup itself is best-effort before the original error propagates */
    await fs.rm(preparedCopyPath, { force: true }).catch(() => {})
    throw error
  }
  try {
    await linkPreparedRecoveryCopy(preparedCopyPath, lockPath)
    return true
  } catch (error) {
    /* v8 ignore next -- concurrent-writer race window: requires an external process mutating the lock inside a microsecond window; single-process tests cannot interleave there */
    if (errorCode(error) !== 'EEXIST') throw error
    return false
  }
}

async function reconcilePublicationToProposal(
  lockPath: string,
  journal: PublicationJournal,
  proposalBytes: string,
): Promise<string> {
  // The tree must already match the row before any repair publishes it. A
  // mismatch is unresolved transaction state, not something a lock write may heal.
  await verifyPublicationTree(journal)

  // Writes that landed before the vacancy live only in the displaced inode.
  const initialInputs = await readPublicationGenerationInputs(lockPath, journal)
  // Persist the displaced pre-transaction generation before anything can tear
  // its inode: rows that exist only there are otherwise unrecoverable.
  if (
    initialInputs.displacedBytes !== undefined &&
    parseSkillLockContent(initialInputs.displacedBytes).kind === 'valid'
  ) {
    const lastRecord = (journal.generations ?? []).at(-1)
    const alreadyJournaled =
      lastRecord?.bytes !== undefined &&
      lockBytesSemanticallyEqual(lastRecord.bytes, initialInputs.displacedBytes)
    if (!alreadyJournaled) {
      const withDisplaced: PublicationGenerationRecord[] = [
        { bytes: initialInputs.displacedBytes },
        ...(journal.generations ?? []),
      ]
      await writePublicationJournal(lockPath, {
        ...journal,
        generations: withDisplaced,
      })
      journal.generations = withDisplaced
    }
  }
  const generations: PublicationGenerationState = {
    displacedBytes: initialInputs.displacedBytes,
    tornBytes: initialInputs.tornBytes,
    occupantBytes: initialInputs.occupantBytes,
  }
  let recoveryPublishedBytes: string | undefined

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const evaluation = await evaluateLivePublication(
      lockPath,
      journal.rowKey,
      journal.expectedPublishedEntry,
    )
    const liveBytes =
      evaluation.status === 'accepted' || evaluation.status === 'conflict'
        ? evaluation.bytes
        : undefined
    const mergedBytes = mergePublicationGenerations(
      journaledOwnCopyBytes(journal, recoveryPublishedBytes)(liveBytes)
        ? undefined
        : liveBytes,
      orderedPublicationEvidence(
        generations.tornBytes,
        undefined,
        generations.occupantBytes,
      ),
      proposalBytes,
      journal.rowKey,
      journal.expectedPublishedEntry,
    )
    assertNoSanitizedKeyCollision(mergedBytes)
    if (
      evaluation.status === 'accepted' &&
      lockBytesSemanticallyEqual(evaluation.bytes, mergedBytes)
    ) {
      await journalAcceptedGenerationBeforeVerification(
        lockPath,
        journal,
        evaluation.bytes,
      )
      const acceptedBytes = await finalizeAcceptedPublication(
        lockPath,
        journal,
        proposalBytes,
        recoveryPublishedBytes,
        generations,
      )
      if (acceptedBytes !== undefined) return acceptedBytes
      /* v8 ignore next -- a claim that neither publishes nor accepts means the vacancy outcome changed mid-iteration, which only a concurrent writer produces; the bounded retry simply reclassifies on the next pass */
      continue
    }
    /* v8 ignore next 3 -- live bytes becoming unreadable inside the reconcile loop requires the occupant to be swapped for an unreadable inode mid-recovery by an external actor */
    if (evaluation.status === 'unreadable') {
      throw new Error('Skill lock publication recovery cannot read live bytes')
    }

    const { occupantPath, liveEvidenceBytes } = await journalOccupantMoveIntent(
      lockPath,
      journal,
      liveBytes,
      recoveryPublishedBytes,
    )
    if (liveEvidenceBytes !== undefined) {
      generations.occupantBytes.push(liveEvidenceBytes)
    }
    const occupantBytes = await moveAndJournalLiveOccupant(
      lockPath,
      journal,
      occupantPath,
      recoveryPublishedBytes,
    )
    const occupantIsOwn = journaledOwnCopyBytes(
      journal,
      recoveryPublishedBytes,
    )(occupantBytes)
    generations.occupantBytes.push(occupantIsOwn ? undefined : occupantBytes)
    const publishBytes = mergePublicationGenerations(
      occupantIsOwn ? undefined : occupantBytes,
      orderedPublicationEvidence(
        generations.tornBytes,
        undefined,
        generations.occupantBytes.slice(0, -1),
      ),
      proposalBytes,
      journal.rowKey,
      journal.expectedPublishedEntry,
    )
    assertNoSanitizedKeyCollision(publishBytes)

    const claimed = await claimVacancyWithPreparedCopy(
      lockPath,
      journal,
      publishBytes,
    )
    if (claimed) {
      recoveryPublishedBytes = publishBytes
    } else {
      // Another writer won the vacancy; the next bounded iteration classifies it.
      /* v8 ignore next -- losing the vacancy requires a concurrent process to claim the live pathname in the gap between this recovery moving the occupant aside and linking its copy; single-process tests always own the vacancy */
      continue
    }
  }
  /* v8 ignore next 3 -- exhausting the bounded retry loop means a concurrent writer kept winning or mutating the occupant across every iteration; deterministic tests cannot sustain that interference */
  throw new Error(
    'Skill lock publication recovery could not reach a stable occupant',
  )
}

/**
 * Read proposed bytes for an in-flight publication after a crash. Recovery never
 * falls back to the displaced pre-transaction lock: once the journal exists, the
 * canonical tree may already be updated and only the exact row proposal is safe.
 * @param lockPath - Live global lock pathname.
 * @returns Recoverable valid proposal bytes, or null only when no journal exists.
 * @throws Error when a journal exists but its independent proposal cannot be trusted.
 * @example await readJournalFallback('/state/skills/.skill-lock.json')
 */
export async function readJournalFallback(
  lockPath: string,
): Promise<string | null> {
  const journalRead = await readPublicationJournal(lockPath)
  if (journalRead.status === 'absent')
    return (await readTornLockRecoverySelection(lockPath))?.bytes ?? null
  /* v8 ignore start -- the fallback only runs after recoverPublicationJournal already reconciled every pre-existing journal: reaching the lines below with a journal still present means one appeared in the race window between recovery and this read, which requires a concurrent publication process */
  const { journal } = journalRead
  const proposalBytes = await readFileIfPresent(journal.proposalPath)
  if (proposalBytes === undefined) {
    throw new Error(
      'Skill lock publication journal has no recoverable proposal',
    )
  }
  if (
    !lockBytesHaveExpectedRow(
      proposalBytes,
      journal.rowKey,
      journal.expectedPublishedEntry,
    )
  ) {
    throw new Error(
      'Skill lock publication journal row does not match its proposal',
    )
  }
  return proposalBytes
  /* v8 ignore stop */
}

/** Read and validate the independent proposal copy fail-closed. */
async function readJournalProposal(
  journal: PublicationJournal,
): Promise<string> {
  const proposalBytes = await readFileIfPresent(journal.proposalPath)
  if (proposalBytes === undefined) {
    throw new Error(
      'Skill lock publication journal has no recoverable proposal',
    )
  }
  if (
    !lockBytesHaveExpectedRow(
      proposalBytes,
      journal.rowKey,
      journal.expectedPublishedEntry,
    )
  ) {
    throw new Error('Skill lock publication recovery found a row mismatch')
  }
  return proposalBytes
}

type PublicationRecoveryCommitListener = (bytes: string) => void
let publicationRecoveryCommitListener:
  PublicationRecoveryCommitListener | undefined

/**
 * Register the serialized lock mutex as the consumer of recovery commits.
 * Exists because recovery can complete inside a later row's mutation reader,
 * after that mutex has already taken its initial snapshot. The listener is
 * process-local control metadata only; it never carries user data beyond the
 * exact lock bytes already owned by the lock writer.
 * @param listener - Callback receiving exact live bytes committed by recovery.
 * @example setPublicationRecoveryCommitListener((bytes) => checkpoint(bytes))
 */
let skillLockCommitListener: ((bytes: string) => void) | undefined

/**
 * Register the serialized-mutex checkpoint sink for every successful lock
 * commit. Exists because removal and install callers can omit the explicit
 * callback handoff; only an automatic report guarantees the outer finalizer
 * never restores a document that resurrects committed rows.
 * @param listener - Invoked synchronously with exact committed live bytes.
 * @example setSkillLockCommitListener((bytes) => checkpoint(bytes))
 */
export function setSkillLockCommitListener(
  listener: (bytes: string) => void,
): void {
  skillLockCommitListener = listener
}

export function setPublicationRecoveryCommitListener(
  listener: PublicationRecoveryCommitListener | undefined,
): void {
  publicationRecoveryCommitListener = listener
}

/**
 * Repair an interrupted publication before a mutating lock write. Recovery
 * always rolls forward to the independently fsynced proposal because canonical
 * replacement has already happened when strict publication starts. Valid live
 * occupants contribute unrelated rows through the merge step.
 * @param lockPath - Live global lock pathname.
 * @returns Promise resolving only after the journal is reconciled.
 * @throws Error when recovery cannot preserve a deterministic lock/tree state.
 * @example await recoverPublicationJournal('/state/skills/.skill-lock.json')
 */
async function recoverPublicationJournal(
  lockPath: string,
): Promise<string | undefined> {
  const journalRead = await readPublicationJournal(lockPath)
  if (journalRead.status === 'absent') {
    const tornBytes = await reconcileTornLockRecoveryForWrite(lockPath)
    if (tornBytes !== undefined) publicationRecoveryCommitListener?.(tornBytes)
    return tornBytes
  }
  // Even an exact live row is not enough: the displaced and preserved occupant
  // generations may carry unrelated rows that still have to be merged before
  // the journal can retire. The independent proposal is therefore mandatory.
  const proposalBytes = await readJournalProposal(journalRead.journal)
  const committedBytes = await reconcilePublicationToProposal(
    lockPath,
    journalRead.journal,
    proposalBytes,
  )
  // The committed publication merged every torn generation at verified
  // precedence, so the incident can now retire against it: rows survive by
  // construction, and the retirement never publishes anything itself.
  const tornBytes = await reconcileTornLockRecoveryForWrite(lockPath)
  publicationRecoveryCommitListener?.(tornBytes ?? committedBytes)
  // Torn reconciliation runs after the publication commit and verifies the
  // newest live truth: when it accepts bytes of its own they already incorporate
  // the committed rows plus any completion the publication never saw, so the
  // mutex checkpoint must initialize from them rather than the earlier bytes.
  return tornBytes ?? committedBytes
}

/**
 * Reconcile journal-owned and torn lock recovery before a serialized mutation.
 * Exists for the outer lock-write mutex: its checkpoint must describe the exact
 * recovered generation rather than a stale pre-recovery snapshot. Called once by
 * {@link runLockWrite} before the operation callback starts.
 * @returns Exact bytes committed by publication recovery, or undefined when only
 * torn/no-op reconciliation ran.
 * @throws Error when recovery cannot reach a verified lock/tree state.
 * @example await reconcileSkillLockForMutation()
 */
export async function reconcileSkillLockForMutation(): Promise<
  string | undefined
> {
  return recoverPublicationJournal(getSkillLockPath())
}

class SkillLockObservationChangedError extends Error {}

type ObservedSkillLockState = {
  liveBytes?: string
  journalRead: PublicationJournalRead
  proposalBytes?: string
  displacedBytes?: string
  occupantBytes: (string | undefined)[]
  tornBytes?: TornLockRecoverySelection | null
  tornEvidenceBytes?: string
  canonicalHash?: string
}

/** Observe every lock generation that read-only evaluation is allowed to use. */
async function observeSkillLockState(
  lockPath: string,
): Promise<ObservedSkillLockState> {
  let liveBytes: string | undefined
  try {
    // Malformed UTF-8 decodes lossy in place: route it through an unparseable
    // sentinel so evaluation treats the occupant as the invalid generation it
    // is — never as valid evidence carrying silent U+FFFD replacements.
    const raw = await fs.readFile(lockPath)
    const decoded = decodeUtf8Lossless(raw)
    liveBytes =
      decoded ??
      `\x00malformed-utf8:${createHash('sha256').update(raw).digest('hex')}`
  } catch (error) {
    if (!isMissingPathError(error)) throw error
  }
  const journalRead = await readPublicationJournal(lockPath)
  if (journalRead.status === 'absent') {
    return {
      liveBytes,
      journalRead,
      occupantBytes: [],
      tornBytes: await readTornLockRecoverySelection(lockPath),
    }
  }
  return observeJournaledSkillLockState(lockPath, liveBytes, journalRead)
}

/**
 * Observe the lock state while a publication journal is active. Exists because
 * the hash walk is long enough for the transaction itself to retire midway, so
 * every post-walk sample must be re-validated against the initial journal —
 * each mismatch retries the whole observation rather than merging stale input.
 * @param lockPath - Live global lock pathname.
 * @param liveBytes - Pre-walk live lock bytes, or undefined when absent.
 * @param journalRead - Validated active journal read.
 * @returns The complete observed generation set for evaluation.
 * @throws SkillLockObservationChangedError when any input changes mid-observation.
 * @example await observeJournaledSkillLockState(lockPath, live, journalRead)
 */
async function observeJournaledSkillLockState(
  lockPath: string,
  liveBytes: string | undefined,
  journalRead: PublicationJournalRead & { status: 'valid' },
): Promise<ObservedSkillLockState> {
  // Hash first, then re-read the journal. A transaction that changes or retires
  // during that long walk is observation evidence to retry, not a missing proposal.
  const initialJournal = journalRead.journal
  let proposalBytes: string
  try {
    proposalBytes = await readJournalProposal(initialJournal)
  } catch (error) {
    const currentJournal = await readPublicationJournal(lockPath)
    if (
      currentJournal.status === 'absent' ||
      stableJson(currentJournal.journal) !== stableJson(initialJournal)
    ) {
      /* v8 ignore next -- a journal changing or retiring between the proposal read and this re-read requires an external mutation process racing the observation; single-process tests hold every input stable */
      throw new SkillLockObservationChangedError()
    }
    throw error
  }
  // A failing walk can be caused by the transaction itself retiring midway —
  // that is a changed observation to retry, not an error to expose.
  let canonicalHash: string
  try {
    canonicalHash = await verifyPublicationTree(initialJournal)
  } catch (walkError) {
    const duringWalkJournal = await readPublicationJournal(lockPath)
    if (
      duringWalkJournal.status === 'absent' ||
      stableJson(duringWalkJournal.journal) !== stableJson(initialJournal)
    ) {
      /* v8 ignore next -- the journal retiring mid-hash-walk requires the transaction process to complete concurrently with this read-only observation, an interleaving no single-process test can schedule */
      throw new SkillLockObservationChangedError()
    }
    throw walkError
  }
  const postHashJournalRead = await readPublicationJournal(lockPath)
  /* v8 ignore next 7 -- same mid-walk retirement race as above: the journal can only change here through a concurrent transaction process */
  if (
    postHashJournalRead.status === 'absent' ||
    stableJson(postHashJournalRead.journal) !== stableJson(initialJournal)
  ) {
    throw new SkillLockObservationChangedError()
  }
  // Re-validate the exact proposal bytes too: an external actor editing or
  // deleting it during the walk invalidates the pre-walk sample even when the
  // journal itself is untouched.
  try {
    const resampledProposal = await readJournalProposal(initialJournal)
    /* v8 ignore next 3 -- the proposal bytes changing mid-walk requires external editing of the proposal file concurrent with this observation */
    if (resampledProposal !== proposalBytes) {
      throw new SkillLockObservationChangedError()
    }
  } catch (error) {
    /* v8 ignore next -- concurrent-writer race window: requires an external process mutating the lock inside a microsecond window; single-process tests cannot interleave there */
    if (error instanceof SkillLockObservationChangedError) throw error
    /* v8 ignore next -- a non-ENOENT proposal read error inside the resample is a kernel-level I/O fault */
    if (!isMissingPathError(error)) throw error
    /* v8 ignore next -- the proposal vanishing exactly inside the resample window is the same external-mutation race */
    throw new SkillLockObservationChangedError()
  }
  // A stable journal does not establish stable lock contents: re-sample live
  // bytes after the long hash walk so an in-place save during it retries rather
  // than returning the pre-walk document.
  try {
    const resampledRaw = await fs.readFile(lockPath)
    const resampledLive =
      decodeUtf8Lossless(resampledRaw) ??
      `\x00malformed-utf8:${createHash('sha256').update(resampledRaw).digest('hex')}`
    /* v8 ignore next 2 -- live bytes changing between the pre-walk read and this resample requires an external writer saving the lock mid-observation */
    if (resampledLive !== liveBytes)
      throw new SkillLockObservationChangedError()
  } catch (error) {
    if (error instanceof SkillLockObservationChangedError) throw error
    if (!isMissingPathError(error)) throw error
    /* v8 ignore next -- the live file vanishing exactly inside the resample window is the same external-mutation race */
    if (liveBytes !== undefined) throw new SkillLockObservationChangedError()
  }
  const { displacedBytes, tornBytes, occupantBytes } =
    await readPublicationGenerationInputs(lockPath, postHashJournalRead.journal)
  return {
    liveBytes,
    journalRead: postHashJournalRead,
    proposalBytes,
    displacedBytes,
    occupantBytes,
    tornBytes: null,
    tornEvidenceBytes: tornBytes,
    canonicalHash,
  }
}

/** Fingerprint the exact byte/state generation set, not only pathnames. */
function skillLockObservationFingerprint(
  observed: ObservedSkillLockState,
): string {
  return stableJson({
    liveBytes: observed.liveBytes ?? null,
    journal:
      observed.journalRead.status === 'valid'
        ? observed.journalRead.journal
        : null,
    proposalBytes: observed.proposalBytes ?? null,
    displacedBytes: observed.displacedBytes ?? null,
    occupantBytes: observed.occupantBytes,
    tornBytes: observed.tornBytes ?? null,
    tornEvidenceBytes: observed.tornEvidenceBytes ?? null,
    // The fingerprint must distinguish a bound occupant from a plain checkpoint
    // even when their selected bytes coincide: the binding decides whether a
    // conflicting live document may be accepted.
    tornHasRecordedOccupant: observed.tornBytes?.hasRecordedOccupant ?? null,
    canonicalHash: observed.canonicalHash ?? null,
  })
}

/** Evaluate one stable observed generation set without mutating recovery state. */
async function evaluateObservedSkillLockState(
  observed: ObservedSkillLockState,
): Promise<string | null> {
  if (observed.journalRead.status === 'absent') {
    if (
      observed.liveBytes !== undefined &&
      isSkillLockEnvelopeBytes(observed.liveBytes)
    ) {
      // Preview must expose exactly what the next mutation would recover: the
      // union of the whole torn incident and the live document. Comparing
      // bytes instead of content would reject formatting-only differences in
      // an already-complete live file, and returning live verbatim would hide
      // rows only the checkpoint still carries.
      if (observed.tornBytes !== null && observed.tornBytes !== undefined) {
        const unionBytes = mergeSkillLockBytesUnion([
          observed.tornBytes.bytes,
          observed.liveBytes,
        ])
        if (
          unionBytes !== undefined &&
          !lockBytesSemanticallyEqual(unionBytes, observed.liveBytes)
        ) {
          if (observed.tornBytes.hasRecordedOccupant === true) {
            throw new Error(
              'Skill lock recovery has unresolved recorded occupant evidence',
            )
          }
          return unionBytes
        }
      }
      return observed.liveBytes
    }
    return observed.tornBytes?.bytes ?? observed.liveBytes ?? null
  }
  const { journal } = observed.journalRead
  // An unchanged copy recovery itself published is not external evidence:
  // preview must merge exactly the generations mutation would, or the user
  // sees the owned copy's rows while the next write commits the wider union.
  const liveEvidenceBytes =
    observed.liveBytes !== undefined &&
    !journaledOwnCopyBytes(journal, undefined)(observed.liveBytes)
      ? observed.liveBytes
      : undefined
  // Occupied and vacant paths share this evaluation. The observation has
  // already verified and fingerprinted the canonical hash; a changed tree makes
  // the surrounding stable-snapshot comparison retry instead of exposing rows.
  const mergedBytes = mergePublicationGenerations(
    liveEvidenceBytes,
    orderedPublicationEvidence(
      observed.tornEvidenceBytes,
      observed.displacedBytes,
      observed.occupantBytes,
    ),
    observed.proposalBytes ?? '',
    journal.rowKey,
    journal.expectedPublishedEntry,
  )
  assertNoSanitizedKeyCollision(mergedBytes)
  return mergedBytes
}

/** Read lock bytes, mapping only a missing lock to null while preserving real I/O errors. */
async function readSkillLockContent(): Promise<string | null> {
  const lockPath = getSkillLockPath()
  // Publication recovery can finish, mutate its occupant list, or expose a torn
  // generation while the canonical hash walk is in progress. Evaluate only a
  // byte-for-byte stable observation; a changing transaction is retried rather
  // than reported as empty/stale truth.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let before: ObservedSkillLockState
    let after: ObservedSkillLockState
    let content: string | null
    try {
      before = await observeSkillLockState(lockPath)
      content = await evaluateObservedSkillLockState(before)
      after = await observeSkillLockState(lockPath)
    } catch (error) {
      if (error instanceof SkillLockObservationChangedError) continue
      throw error
    }
    if (
      skillLockObservationFingerprint(before) ===
      skillLockObservationFingerprint(after)
    ) {
      return content
    }
  }
  /* v8 ignore next -- exhausting the bounded observation retries means an external writer kept mutating lock state across every attempt; no single-process test sustains that interference */
  throw new Error('Skill lock changed while being read')
}

/**
 * Read the global lock with the CLI's forgiveness rules: a missing file, an
 * unparseable file, or a pre-v3 schema all read as an empty lock. Newer
 * versions pass through untouched — the CLI does the same, and downgrading
 * them would destroy records a newer tool wrote.
 * @returns The parsed lock, or an empty v3 skeleton.
 */
export async function readSkillLock(): Promise<SkillLockFile> {
  const content = await readSkillLockContent()
  if (content === null) return createEmptyLock()
  const parsed = parseSkillLockContent(content)
  return parsed.kind === 'valid' ? parsed.lock : createEmptyLock()
}

/**
 * Read the lock for update checks without write-side forgiveness. A missing
 * or pre-v3 lock is still a valid empty lock, but unreadable bytes, torn JSON,
 * and wrong shapes are errors: update must never report "nothing to do" when
 * it could not determine what is installed. Unlike the write path, this never
 * renames corrupt bytes aside because the check itself is read-only.
 * @returns The parsed lock, or an empty v3 skeleton.
 * @throws Error when the lock exists but cannot be read or parsed safely.
 */
export async function readSkillLockForUpdate(): Promise<SkillLockFile> {
  const content = await readSkillLockContent()
  if (content === null) return createEmptyLock()
  const parsed = parseSkillLockContent(content)
  if (parsed.kind === 'valid') return parsed.lock
  if (parsed.kind === 'empty') return createEmptyLock()
  if (parsed.kind === 'invalid-shape') {
    throw new Error('Skill lock has an invalid shape')
  }
  throw new Error('Skill lock is corrupted and cannot be checked for updates')
}

/** Serialize JSON-compatible data with sorted object keys for semantic comparison. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(',')}]`
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(
        ([key, entryValue]) =>
          `${JSON.stringify(key)}:${stableJson(entryValue)}`,
      )
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value) ?? 'undefined'
}

interface LockPublicationOptions {
  /** Semantic lock state used to prepare the write; displaced bytes must still match it. */
  expectedPreviousLock?: SkillLockFile
  /** Raw row key whose post-update entry decides whether live bytes commit. */
  publishedRowKey?: string
  /** Exact row this transaction must see in valid live bytes before accepting. */
  expectedPublishedEntry?: SkillLockEntry
  /** Canonical directory whose digest must match the expected row before recovery retires. */
  canonicalDir?: string
  /** Exact live bytes observed while preparing the write, carried through pre-vacancy refusals. */
  observedLockBytes?: string
}

/** Marker for an intervening-write conflict after live bytes were preserved. */
class LockPublicationConflictError extends Error {
  /** Valid live lock bytes preserved or restored by conflict handling. */
  readonly restoredLockBytes?: string

  constructor(message: string, restoredLockBytes?: string) {
    super(message)
    this.restoredLockBytes = restoredLockBytes
  }
}

/** Marker for a committed publication whose post-commit observation is inconclusive. */
class LockPublicationInconclusiveError extends Error {}

/**
 * True when a lock publication reached its atomic commit point but could not be
 * observed well enough to classify. The installer uses this marker to avoid a
 * rollback that would knowingly create a lock/tree mismatch; the retained journal
 * lets a later mutation finish recovery instead.
 * @param error - Error propagated from strict publication.
 * @returns Whether the canonical tree must be left in place for recovery.
 * @example isInconclusiveLockPublication(error) // => true
 */
export function isInconclusiveLockPublication(error: unknown): boolean {
  return error instanceof LockPublicationInconclusiveError
}

/**
 * Extract valid live lock bytes preserved or restored after a publication conflict.
 * Exists because {@link addSkillToLock} cannot advance the outer mutex
 * checkpoint itself; the row caller uses these bytes to prevent later torn-lock
 * recovery from rewinding an intervening write that was already restored.
 * @param error - Error propagated from a failed lock publication.
 * @returns Exact preserved bytes when publication conflict handling made them live, otherwise undefined.
 * @example getRestoredLockBytes(error) // => '{"version":3,...}'
 */
export function getRestoredLockBytes(error: unknown): string | undefined {
  return error instanceof LockPublicationConflictError
    ? error.restoredLockBytes
    : undefined
}

/** Best-effort directory durability for an already committed lock pathname. */
async function fsyncCommittedLockDirectory(lockPath: string): Promise<void> {
  try {
    await fsyncPath(dirname(lockPath))
  } catch (error) {
    /* v8 ignore next 5 -- a directory fsync failure is a kernel-level I/O fault no in-process test can raise deterministically; the warning is observability-only and the commit itself is already durable */
    console.warn('skillManager: lock committed but directory fsync failed', {
      code: errorCode(error),
      message: extractErrorMessage(error),
    })
  }
}

type LivePublicationEvaluation =
  | { status: 'accepted'; bytes: string }
  | { status: 'conflict'; bytes: string }
  | { status: 'invalid' }
  | { status: 'missing' }
  | { status: 'unreadable' }

/**
 * Classify valid live lock bytes by the row this transaction intended to publish.
 * Identity is deliberately not enough: an in-place writer can change an inode's
 * bytes without changing dev/ino, while an atomic writer can preserve the same
 * row in a different inode. The row content is the consistency boundary.
 * @param lockPath - Live global lock pathname.
 * @param rowKey - Raw lock key being updated.
 * @param expectedEntry - Exact row value the update intended to commit.
 * @returns Accepted bytes, conflicting valid bytes, or unavailable for invalid/missing/unreadable bytes.
 * @example await evaluateLivePublication(path, 'alpha', row)
 */
async function evaluateLivePublication(
  lockPath: string,
  rowKey: string,
  expectedEntry: SkillLockEntry,
): Promise<LivePublicationEvaluation> {
  let bytes: string
  try {
    const decoded = decodeUtf8Lossless(await fs.readFile(lockPath))
    if (decoded === undefined) return { status: 'invalid' }
    bytes = decoded
  } catch (error) {
    return { status: isMissingPathError(error) ? 'missing' : 'unreadable' }
  }
  const parsed = parseSkillLockContent(bytes)
  if (parsed.kind !== 'valid') return { status: 'invalid' }
  const row = parsed.lock.skills[rowKey]
  if (
    typeof row === 'object' &&
    row !== null &&
    !Array.isArray(row) &&
    stableJson(row) === stableJson(expectedEntry)
  ) {
    return { status: 'accepted', bytes }
  }
  return { status: 'conflict', bytes }
}

/**
 * Atomically publish lock bytes. Normal writes retain the CLI-compatible
 * temp+fsync+rename format. Strict update commits never rename over an
 * occupied live pathname: they first move the live lock aside, then claim the
 * vacant pathname with an exclusive hard link. Acceptance is content-based —
 * valid live bytes containing the exact updated row commit when unrelated rows
 * from the live and displaced generations are preserved. Once vacancy begins,
 * recovery rolls the updated row forward to the canonical tree truth instead of
 * rolling the tree back; divergent occupants are moved aside rather than
 * unlinked. The publication journal points at a separately fsynced independent
 * proposal inode, so an in-place tear cannot destroy the only recovery copy.
 * @param lock - Complete lock object to publish, unknown fields included.
 * @param options - Expected pre-write state and exact row used by strict commits.
 * @returns Exact valid live bytes accepted for this commit.
 * @throws Error when the lock changed during preparation or the write fails.
 */
async function writeSkillLock(
  lock: SkillLockFile,
  options: LockPublicationOptions = {},
): Promise<string> {
  const lockPath = getSkillLockPath()
  await fs.mkdir(dirname(lockPath), { recursive: true })
  const tmpPath = `${lockPath}.tmp-${process.pid}-${randomUUID()}`
  let content = JSON.stringify(lock, null, 2)
  const strictPrevious = options.expectedPreviousLock

  if (!strictPrevious) {
    try {
      // Ordinary writes are the next mutating entry point after any interrupted
      // strict publication or torn-lock repair. Reconciling first prevents a
      // stale recovery journal from resurrecting rows after a later mutation.
      await recoverPublicationJournal(lockPath)
      await fs.writeFile(tmpPath, content, 'utf-8')
      await fsyncPath(tmpPath)
      await fs.rename(tmpPath, lockPath)
      await fsyncCommittedLockDirectory(lockPath)
      // Report before returning so even a caller without the explicit callback
      // cannot leave the serialized checkpoint behind the committed rows.
      skillLockCommitListener?.(content)
      return content
    } catch (error) {
      await fs.rm(tmpPath, { force: true }).catch(() => {})
      console.error('skillManager: atomic lock write failed', {
        code: errorCode(error),
        message: extractErrorMessage(error),
      })
      throw error
    }
  }

  if (
    options.publishedRowKey === undefined ||
    options.expectedPublishedEntry === undefined
  ) {
    /* v8 ignore next -- defensive invariant: strict publication options are constructed as a unit at every call site, so this partial combination cannot be produced */
    throw new Error('Strict skill lock publication requires its expected row')
  }
  const rowKey = options.publishedRowKey
  const expectedEntry = options.expectedPublishedEntry
  // A collision already present in the prepared document must fail before the
  // vacancy/journal begins; otherwise every later write would inherit it as
  // unresolved post-vacancy ambiguity even without a concurrent writer.
  try {
    assertNoSanitizedKeyCollision(content)
  } catch (error) {
    throw new LockPublicationConflictError(
      extractErrorMessage(error),
      options.observedLockBytes,
    )
  }
  const displacedPath = `${lockPath}.displaced-${process.pid}-${randomUUID()}`
  const proposalPath = `${lockPath}.proposal-${process.pid}-${randomUUID()}`
  const journalPath = publicationJournalPath(lockPath)
  const journal: PublicationJournal = {
    version: 3,
    displacedPath,
    temporaryPath: tmpPath,
    proposalPath,
    rowKey,
    expectedPublishedEntry: expectedEntry,
    canonicalDir: options.canonicalDir ?? '',
  }
  if (journal.canonicalDir.length === 0) {
    /* v8 ignore start -- defensive invariant: strict publication options are constructed as a unit at every call site, so this partial combination cannot be produced */
    throw new Error(
      'Strict skill lock publication requires its canonical directory',
    )
  }
  /* v8 ignore stop */
  let vacancyCreated = false
  try {
    // The publication temp is only a fast-path hardlink source. The proposal is
    // a separately fsynced inode, so an in-place tear through the live hardlink
    // cannot destroy the only recoverable v2 bytes.
    await fs.writeFile(tmpPath, content, 'utf-8')
    await fsyncPathOrThrow(tmpPath)
    await fs.writeFile(proposalPath, content, 'utf-8')
    await fsyncPathOrThrow(proposalPath)

    await recoverPublicationJournal(lockPath)
    content = await reapplyRowUpsertToReconciledLive(
      lockPath,
      rowKey,
      expectedEntry,
      content,
      tmpPath,
      proposalPath,
    )
    await snapshotPreTransactionLiveIntoJournal(lockPath, journal)
    let journalPublished = false
    try {
      await writePublicationJournal(lockPath, journal)
      journalPublished = true
      // Move, never overwrite: every version that existed before publication
      // keeps a pathname even if the transaction fails at any later point.
      await fs.rename(lockPath, displacedPath)
      vacancyCreated = true
    } catch (error) {
      // Once the journal is durable, rollback is no longer the safer outcome:
      // retaining it lets recovery roll the already-installed tree truth forward.
      if (journalPublished) {
        throw new LockPublicationInconclusiveError(
          `Skill lock publication is pending recovery: ${extractErrorMessage(error)}`,
        )
      }
      // Before a durable journal exists this transaction has not started, but
      // cleanup may itself fail after an uncertain journal write. Delete the
      // proposal only after journal absence is proven and durable; otherwise the
      // surviving journal would lose its recovery input and the installer must
      // not roll the canonical tree back.
      // unlink is atomic with a certain outcome: success means the journal is
      // gone, ENOENT means it was already gone — both prove absence without any
      // confirming stat. force:true could not make that distinction, and a
      // separate stat probe was exactly the uncertain step that could strand
      // the proposal without a discoverable record.
      /* v8 ignore start -- the journal write/rename failing mid-transaction is a kernel-level I/O fault; every branch below exists for fault and uncertainty windows no single-process test can produce */
      let journalRemoved = false
      try {
        await fs.unlink(journalPath)
        journalRemoved = true
      } catch (cleanupError) {
        journalRemoved = isMissingPathError(cleanupError)
      }
      if (journalRemoved) {
        try {
          await fsyncPathOrThrow(dirname(lockPath))
        } catch {
          // Removal may already have happened while its durability flush failed.
          // Re-publish the in-memory journal best-effort so the retained tree and
          // proposal remain discoverable instead of stranded without recovery metadata.
          await writePublicationJournal(lockPath, journal).catch(() => {})
          throw new LockPublicationInconclusiveError(
            `Skill lock publication cleanup could not flush journal removal: ${extractErrorMessage(error)}`,
          )
        }
        await fs.rm(tmpPath, { force: true }).catch(() => {})
        await fs.rm(proposalPath, { force: true }).catch(() => {})
        throw error
      }
      // Absence could not be proven: the unlink may already have happened while
      // the confirming probe failed. The tree and proposal are retained either
      // way, so roll-forward is the only consistent outcome — re-publish the
      // in-memory journal best-effort or recovery could never discover it.
      await writePublicationJournal(lockPath, journal).catch(() => {})
      throw new LockPublicationInconclusiveError(
        `Skill lock publication cleanup could not confirm journal removal: ${extractErrorMessage(error)}`,
      )
      /* v8 ignore stop */
    }

    // Do not expose the proposed row through a fast-path link before recovery
    // verifies the live canonical tree. Reconciliation performs that verification
    // first and only then claims the vacancy with tree-consistent merged bytes.
    const acceptedBytes = await reconcilePublicationToProposal(
      lockPath,
      journal,
      content,
    )
    skillLockCommitListener?.(acceptedBytes)
    return acceptedBytes
  } catch (error) {
    if (
      !vacancyCreated &&
      !(error instanceof LockPublicationInconclusiveError)
    ) {
      /* v8 ignore start -- fault-injection only: cleanup of a failed strict publication whose mid-sequence failure requires an injected kernel fault */
      await fs.rm(tmpPath, { force: true }).catch(() => {})
      await fs.rm(proposalPath, { force: true }).catch(() => {})
      /* v8 ignore stop */
    }
    /* v8 ignore start -- a failure after the vacancy exists means the commit itself faulted at the kernel level or an external actor interfered mid-transaction; single-process tests reach only the pre-vacancy and success paths */
    if (
      vacancyCreated &&
      !(error instanceof LockPublicationInconclusiveError)
    ) {
      // Every post-vacancy failure is ambiguous with respect to publication.
      // The installer must retain the canonical tree and let the journal recover
      // instead of rolling back into a lock/tree mismatch.
      const inconclusive = new LockPublicationInconclusiveError(
        `Skill lock publication is pending recovery: ${extractErrorMessage(error)}`,
      )
      console.error('skillManager: preserving lock write is inconclusive', {
        code: errorCode(error),
        message: extractErrorMessage(error),
      })
      throw inconclusive
    }
    /* v8 ignore stop */
    if (!vacancyCreated) {
      console.error('skillManager: preserving lock write failed', {
        code: errorCode(error),
        message: extractErrorMessage(error),
      })
    }
    throw error
  }
}

/**
 * Move corrupt lock bytes aside before empty-lock forgiveness overwrites them.
 * Exists because a wrong-shape or torn file may still be recoverable evidence,
 * while a pre-v3 lock is the CLI's documented migration path and needs no backup.
 * Called by {@link readSkillLockForWrite} only for non-legacy invalid content.
 * @param lockPath - Live global lock pathname.
 * @returns Promise resolving after best-effort preservation.
 * @example await backupCorruptLockAside('/state/skills/.skill-lock.json')
 */
async function backupCorruptLockAside(lockPath: string): Promise<void> {
  const backupPath = `${lockPath}.corrupt-${Date.now()}`
  await fs.rename(lockPath, backupPath).catch((error: unknown) => {
    // A failed backup must not block the write — an unwriteable lock surfaces
    // properly at writeSkillLock with the real reason.
    console.warn(
      `skillManager: could not back up corrupt lock to ${backupPath}: ${extractErrorMessage(error)}`,
    )
  })
}

/**
 * Read the lock for a read-modify-write cycle — stricter than
 * {@link readSkillLock}, because a false "empty" here is not a display
 * glitch: the following write would replace every record the file held.
 * Only a provably-missing file reads as empty; transient or hard fs errors
 * (`EMFILE`, `EIO`, `EACCES`, …) propagate so the install fails instead of
 * destroying the records. Unparseable bytes are still an empty lock (the
 * CLI's forgiveness rule), but they are first renamed aside so the
 * overwrite never destroys evidence a user could recover by hand.
 * @param strictExistingLock - Whether update requires an existing valid row set.
 * @returns Parsed lock plus the exact bytes read when a real lock existed, or an empty v3 skeleton only when forgiveness is safe.
 * @throws Error when strict update sees corrupt bytes or any real read error occurs.
 * @example await readSkillLockForWrite(true)
 */
async function readSkillLockForWrite(
  strictExistingLock = false,
): Promise<{ lock: SkillLockFile; content?: string }> {
  const lockPath = getSkillLockPath()
  // This reader exists only for read-modify-write cycles, so reconcile any
  // interrupted publication before validation. Strict row checks must observe
  // the recovered live lock rather than making decisions against read-only
  // fallback bytes whose transaction may later be aborted.
  await recoverPublicationJournal(lockPath)
  let content: string
  try {
    // Validate the original buffer before decoding: lossy replacement would
    // silently rewrite unrelated rows and then certify the changed bytes.
    const decoded = decodeUtf8Lossless(await fs.readFile(lockPath))
    if (decoded === undefined) {
      if (strictExistingLock) {
        throw new Error(
          'Skill lock is corrupt or unreadable; refusing to discard installation records.',
        )
      }
      await backupCorruptLockAside(lockPath)
      return { lock: createEmptyLock() }
    }
    content = decoded
  } catch (error) {
    if (!isMissingPathError(error)) throw error
    const fallback = await readJournalFallback(lockPath)
    if (fallback === null) return { lock: createEmptyLock() }
    content = fallback
  }

  const parsed = parseSkillLockContent(content)
  if (parsed.kind === 'valid') return { lock: parsed.lock, content }
  if (parsed.kind === 'empty') return { lock: createEmptyLock(), content }
  if (strictExistingLock) {
    throw new Error(
      'Skill lock is corrupt or unreadable; refusing to discard installation records.',
    )
  }
  await backupCorruptLockAside(lockPath)
  return { lock: createEmptyLock() }
}

/**
 * Read a lock for an install-time collision check while retaining the exact
 * bytes that established the decision. Exists because a refusal can happen
 * before any row commit, yet later torn-lock recovery must not rewind those
 * observed external rows to a pre-batch snapshot.
 * @returns Parsed lock plus exact bytes when a real lock existed.
 * @throws Filesystem errors that make the lock state uncertain.
 * @example await readSkillLockForMutation()
 */
export async function readSkillLockForMutation(
  strictExistingLock = false,
): Promise<{
  lock: SkillLockFile
  content?: string
}> {
  return readSkillLockForWrite(strictExistingLock)
}

/**
 * Entry fields `addSkillToLock` accepts. Declared explicitly rather than as
 * an `Omit` of {@link SkillLockEntry} because `Omit` over an index-signature
 * type erases the required properties from the spread result.
 */
export interface SkillLockEntryInput {
  source: string
  sourceType: string
  sourceUrl?: string
  ref?: string
  skillPath?: string
  skillFolderHash?: string
  pluginName?: string
  [extra: string]: unknown
}

/**
 * Hash the actual canonical post-copy tree with unambiguous, length-delimited
 * records. Unlike the CLI compatibility hash, this digest includes modes,
 * symlinks, empty directories, `node_modules`, and content lengths; it exists
 * only to prove replacement will not delete local bytes.
 * @param skillDir - Canonical installation directory to inspect.
 * @returns Lowercase sha256 digest of the complete local tree shape.
 * @example await computeCanonicalCopyHash('/Users/me/.agents/skills/a')
 */
export async function computeCanonicalCopyHash(
  skillDir: string,
  signal?: AbortSignal,
): Promise<string> {
  const records: string[] = []
  const rootStats = await fs.lstat(skillDir)
  records.push(`root:${(rootStats.mode & 0o777).toString(8)}`)
  const collect = async (currentDir: string): Promise<void> => {
    const entries = await fs.readdir(currentDir, { withFileTypes: true })
    for (const entry of entries) {
      signal?.throwIfAborted()
      const fullPath = join(currentDir, entry.name)
      const rel = JSON.stringify(relative(skillDir, fullPath))
      const stats = await fs.lstat(fullPath)
      const mode = (stats.mode & 0o777).toString(8)
      if (entry.isDirectory()) {
        records.push(`d:${rel.length}:${rel}:${mode}`)
        await collect(fullPath)
      } else if (entry.isSymbolicLink()) {
        const target = await fs.readlink(fullPath)
        records.push(`l:${rel.length}:${rel}:${target.length}:${target}`)
      } else if (entry.isFile()) {
        const content = await fs.readFile(fullPath)
        let resourceForkDigest = ''
        let resourceForkLength = 0
        if (process.platform === 'darwin') {
          try {
            const resourceFork = await fs.readFile(
              join(fullPath, '..namedfork', 'rsrc'),
            )
            resourceForkLength = resourceFork.length
            resourceForkDigest = createHash('sha256')
              .update(resourceFork)
              .digest('hex')
          } catch (error) {
            if (!isMissingPathError(error)) throw error
          }
        }
        records.push(
          `f:${rel.length}:${rel}:${mode}:${content.length}:${createHash('sha256').update(content).digest('hex')}:${resourceForkLength}:${resourceForkDigest}`,
        )
      } else {
        records.push(`x:${rel.length}:${rel}:${mode}`)
      }
    }
  }
  await collect(skillDir)
  records.sort()
  const hash = createHash('sha256')
  for (const record of records) {
    hash.update(record.length.toString())
    hash.update(':')
    hash.update(record)
  }
  return hash.digest('hex')
}

/**
 * True when a lock field is either absent or a string, the only shapes the
 * CLI-compatible row format uses for optional identity/hash metadata.
 * @param value - Unknown field value read from disk.
 * @returns Whether the value has a representable optional-string shape.
 * @example isOptionalLockString(undefined) // => true
 */
function isOptionalLockString(value: unknown): boolean {
  return value === undefined || typeof value === 'string'
}

/**
 * Validate the identity and baseline fields update relies on before trusting a
 * row comparison. Exists because `Record<string, SkillLockEntry>` is only a
 * compile-time view of JSON bytes; the file can still contain numbers, arrays,
 * or nulls. Called by {@link lockEntryMatchesExpected} through
 * {@link addSkillToLock} immediately before the final atomic commit.
 * @param entry - Row value read from the live lock.
 * @returns True when required identity fields are strings and optional fields are absent or strings.
 * @example isValidLockEntryShape(entry) // => true
 */
function isValidLockEntryShape(entry: SkillLockEntry): boolean {
  return (
    typeof entry.source === 'string' &&
    typeof entry.sourceType === 'string' &&
    isOptionalLockString(entry.ref) &&
    isOptionalLockString(entry.skillPath) &&
    isOptionalLockString(entry.skillFolderHash) &&
    isOptionalLockString(entry.canonicalCopyHash)
  )
}

/**
 * Compare the live row with the exact baseline update resolved earlier.
 * Exists because a truthful but unrelated row is still an intervening write:
 * update may not overwrite it merely because the key still exists. Called by
 * {@link addSkillToLock} immediately before the final atomic commit.
 * @param actual - Row currently present in the lock.
 * @param expected - Row update read when resolving the candidate.
 * @returns True only when the row shape is valid and source identity plus both baseline hashes still match exactly.
 * @example lockEntryMatchesExpected(current, resolved) // => true
 */
function lockEntryMatchesExpected(
  actual: SkillLockEntry,
  expected: SkillLockEntry,
): boolean {
  return (
    isValidLockEntryShape(actual) &&
    actual.source === expected.source &&
    actual.sourceType === expected.sourceType &&
    actual.ref === expected.ref &&
    actual.skillPath === expected.skillPath &&
    actual.skillFolderHash === expected.skillFolderHash &&
    actual.canonicalCopyHash === expected.canonicalCopyHash
  )
}

/**
 * Insert or replace one skill's lock entry, preserving the original
 * `installedAt` across reinstalls and bumping `updatedAt` — exactly the CLI's
 * `addSkillToLock`. Must run inside the caller's lock-write mutex. Update
 * callers pass `expectedEntry` so an intervening writer cannot have its row
 * silently replaced by this commit.
 * @param rawName - Raw frontmatter name; the lock is keyed by it verbatim.
 * @param entry - Entry fields, minus the timestamps this function owns.
 * @param options - `requireExisting` fails closed for update rows;
 * `expectedEntry` is the baseline row that must still match before writing.
 * @throws Error when a required row is absent, malformed, or no longer matches
 * the resolved update baseline.
 * @example await addSkillToLock('alpha', entry, { requireExisting: true })
 */
export async function addSkillToLock(
  rawName: string,
  entry: SkillLockEntryInput,
  options: {
    requireExisting?: boolean
    expectedEntry?: SkillLockEntry
    canonicalDir?: string
  } = {},
): Promise<string> {
  const strictExisting = options.requireExisting === true
  const lockRead = await readSkillLockForWrite(strictExisting)
  const lock = lockRead.lock
  const observedLockBytes = lockRead.content
  const now = new Date().toISOString()
  const hasExistingEntry = Object.prototype.hasOwnProperty.call(
    lock.skills,
    rawName,
  )
  const existingEntry = hasExistingEntry ? lock.skills[rawName] : undefined
  const previousLock = structuredClone(lock)
  if (strictExisting) {
    const sanitized = sanitizeName(rawName)
    const collidingKey = Object.keys(lock.skills).find(
      (key) => key !== rawName && sanitizeName(key) === sanitized,
    )
    if (collidingKey !== undefined) {
      throw new LockPublicationConflictError(
        `Skill lock entry for ${rawName} collides with ${collidingKey} during update; refusing to overwrite installation records.`,
        observedLockBytes,
      )
    }
  }
  if (strictExisting && !existingEntry) {
    throw new LockPublicationConflictError(
      `Skill lock entry for ${rawName} disappeared during update; refusing to discard installation records.`,
      observedLockBytes,
    )
  }
  if (
    options.expectedEntry &&
    (typeof existingEntry !== 'object' ||
      existingEntry === null ||
      Array.isArray(existingEntry) ||
      !lockEntryMatchesExpected(existingEntry, options.expectedEntry))
  ) {
    throw new LockPublicationConflictError(
      `Skill lock entry for ${rawName} changed during update; refusing to overwrite installation records.`,
      observedLockBytes,
    )
  }
  const publishedEntry: SkillLockEntry = {
    ...entry,
    installedAt: existingEntry?.installedAt ?? now,
    updatedAt: now,
  }
  lock.skills[rawName] = publishedEntry
  return writeSkillLock(lock, {
    ...(strictExisting
      ? {
          observedLockBytes,
          expectedPreviousLock: previousLock,
          publishedRowKey: rawName,
          expectedPublishedEntry: publishedEntry,
          ...(options.canonicalDir
            ? { canonicalDir: options.canonicalDir }
            : {}),
        }
      : {}),
  })
}

/**
 * Delete one skill's lock entry. Must run inside the caller's mutex.
 * @param rawName - Raw lock key.
 * @returns Whether the entry existed, plus exact committed bytes for the batch checkpoint.
 */
export async function removeSkillFromLock(
  rawName: string,
): Promise<{ removed: boolean; committedBytes?: string }> {
  // Strict for the same reason as the removal caller: forgiving corrupt bytes
  // here would rename the guard's repair input aside and empty every row.
  const { lock } = await readSkillLockForWrite(true)
  if (!(rawName in lock.skills)) return { removed: false }
  delete lock.skills[rawName]
  // The exact committed document must reach the outer batch checkpoint: a
  // deletion has to supersede recovery bytes captured earlier in the batch,
  // or a later tear would resurrect the removed row.
  const committedBytes = await writeSkillLock(lock)
  return { removed: true, committedBytes }
}

/**
 * Byte-exact port of the CLI's `computeSkillFolderHash`: sha256 over every
 * file in the tree except `.git`/`node_modules` content, files sorted by
 * POSIX relative path with `localeCompare`, feeding `hash.update(path)` then
 * `hash.update(bytes)` with no separator. Symlinks are not files for this
 * purpose — Dirent.isFile() is false for them, so they never enter the hash.
 * @param skillDir - Directory to hash, typically the pre-copy source tree.
 * @returns Lowercase hex digest.
 * @example await computeSkillFolderHash('/tmp/extract/skills/azure-ai')
 */
export async function computeSkillFolderHash(
  skillDir: string,
): Promise<string> {
  const files: { relativePath: string; content: Buffer }[] = []

  const collect = async (
    baseDir: string,
    currentDir: string,
  ): Promise<void> => {
    const entries = await fs.readdir(currentDir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue
        await collect(baseDir, fullPath)
      } else if (entry.isFile()) {
        const content = await fs.readFile(fullPath)
        files.push({
          relativePath: relative(baseDir, fullPath).split('\\').join('/'),
          content,
        })
      }
    }
  }
  await collect(skillDir, skillDir)

  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
  const hash = createHash('sha256')
  for (const file of files) {
    hash.update(file.relativePath)
    hash.update(file.content)
  }
  return hash.digest('hex')
}
