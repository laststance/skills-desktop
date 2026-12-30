import { createHash, randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import * as fs from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'

import { match, P } from 'ts-pattern'

import { SOURCE_DIR } from '@/main/constants'
import { errorCode, isMissingPathError } from '@/main/utils/errorCode'
import { extractErrorMessage } from '@/main/utils/errors'
import { fsyncPath, fsyncPathOrThrow } from '@/main/utils/fsyncPath'
import {
  type AbsolutePath,
  type SkillName,
  toAbsolutePath,
  toSkillName,
} from '@/shared/types'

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
  removeTornRecoveryArtifacts,
  replaceTornLockRecoveryCopy,
} from '../skillLockRecovery'

import {
  type CanonicalCopyHash,
  type SkillLockText,
  toCanonicalCopyHash,
  toSkillLockText,
} from './lockTypes'
import { sanitizeName } from './skillLayout'

/**
 * Global skill-lock IO for the skill manager — the CLI's version-3 schema at
 * the CLI's location, so users can keep using `npx skills` interchangeably.
 * Writes are atomic (temp file + fsync + rename in the same directory).
 *
 * v0.37.0 also updated skills. An update recorded the new row in a publication
 * journal, moved the live lock aside, and then claimed the empty pathname with
 * an exclusive hard link. This version starts no such publication, but quitting
 * v0.37.0 midway leaves its journal and side files on disk.
 * The recovery code below finishes that publication before the next lock write.
 * It claims the pathname the same way, so a concurrent writer is preserved rather
 * than overwritten; displaced and torn inodes remain as recovery links.
 *
 * Callers still serialize through the app's `runLockWrite` mutex because the
 * lock format itself is a read-modify-write document.
 *
 * Internal to `skillManager/` — not part of the module's public interface.
 */

/** Schema version the CLI reads. Anything lower is treated as empty. */
const SKILL_LOCK_VERSION = 3

/** How often one removal starts over while another program changes the lock. */
const LOCK_REMOVAL_ATTEMPTS = 3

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
function getSkillLockPath(): AbsolutePath {
  const xdgStateHome = process.env.XDG_STATE_HOME
  // xdgStateHome is string | undefined.
  return match(xdgStateHome)
    .with(undefined, '', () =>
      toAbsolutePath(join(homedir(), '.agents', '.skill-lock.json')),
    )
    .with(P.string, (xdgStateHome) =>
      toAbsolutePath(join(xdgStateHome, 'skills', '.skill-lock.json')),
    )
    .exhaustive()
}

function createEmptyLock(): SkillLockFile {
  // `dismissed` is part of the CLI's empty-lock shape (prompt dismissal
  // state). A fresh lock written by the app must carry it so the file stays
  // byte-compatible with what the CLI itself would initialize.
  return { version: SKILL_LOCK_VERSION, skills: {}, dismissed: {} }
}

type ParsedSkillLock =
  | { kind: 'valid'; lock: SkillLockFile }
  | { kind: 'empty'; lock: SkillLockFile }
  | { kind: 'invalid-shape' }
  | { kind: 'corrupt' }

/** Parse lock bytes once so lenient reads, removal, and recovery share the same shape rules. */
function parseSkillLockContent(content: SkillLockText): ParsedSkillLock {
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
  const lock = parsed as SkillLockFile
  return { kind: parsed.version < SKILL_LOCK_VERSION ? 'empty' : 'valid', lock }
}

/** Journal pathname recording an in-flight preserving lock publication. */
function publicationJournalPath(lockPath: AbsolutePath): AbsolutePath {
  return toAbsolutePath(`${lockPath}.publication-journal`)
}

/** True when a candidate is this lock's own displaced sidecar in the same directory. */
function isDisplacedPathForLock(
  lockPath: AbsolutePath,
  candidate: string,
): boolean {
  return (
    dirname(candidate) === dirname(lockPath) &&
    basename(candidate).startsWith(`${basename(lockPath)}.displaced-`)
  )
}

/** True when a candidate is this lock's own publication temp in the same directory. */
function isTemporaryPathForLock(
  lockPath: AbsolutePath,
  candidate: string,
): boolean {
  return (
    dirname(candidate) === dirname(lockPath) &&
    basename(candidate).startsWith(`${basename(lockPath)}.tmp-`)
  )
}

/** True when a candidate is this lock's own immutable proposal copy in the same directory. */
function isProposalPathForLock(
  lockPath: AbsolutePath,
  candidate: string,
): boolean {
  return (
    dirname(candidate) === dirname(lockPath) &&
    basename(candidate).startsWith(`${basename(lockPath)}.proposal-`)
  )
}

/** True when a candidate is this lock's own preserved occupant in the same directory. */
function isOccupantPathForLock(
  lockPath: AbsolutePath,
  candidate: string,
): boolean {
  return (
    dirname(candidate) === dirname(lockPath) &&
    basename(candidate).startsWith(`${basename(lockPath)}.occupant-`)
  )
}

/** Durable roll-forward metadata for one publication that v0.37.0 started. */
interface PublicationJournal {
  version: 3
  displacedPath: AbsolutePath
  temporaryPath: AbsolutePath
  proposalPath: AbsolutePath
  rowKey: SkillName
  expectedPublishedEntry: SkillLockEntry
  /** Canonical tree whose hash must match the expected row before recovery retires. */
  canonicalDir: AbsolutePath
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
  bytes?: SkillLockText
  path?: AbsolutePath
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
  lockPath: AbsolutePath,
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
  lockPath: AbsolutePath,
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
  lockPath: AbsolutePath,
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
  lockPath: AbsolutePath,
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
    // isMissingPathError(error) is boolean.
    return match(isMissingPathError(error))
      .returnType<PublicationJournalRead>()
      .with(true, () => ({ status: 'absent' }))
      .with(false, () => {
        throw error
      })
      .exhaustive()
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
 * Durably record recovery's own progress before it moves or publishes a lock.
 * The journal itself uses temp+fsync+rename so the next recovery attempt never
 * depends on a torn pointer file.
 * @param lockPath - Live global lock pathname.
 * @param journal - Transaction metadata needed for deterministic roll-forward.
 * @returns Promise resolving only after journal and directory flushes succeed.
 * @throws Filesystem error when durability cannot be proven.
 * @example await writePublicationJournal(lockPath, journal)
 */
async function writePublicationJournal(
  lockPath: AbsolutePath,
  journal: PublicationJournal,
): Promise<void> {
  const journalPath = publicationJournalPath(lockPath)
  const tmpJournalPath = toAbsolutePath(
    `${journalPath}.tmp-${process.pid}-${randomUUID()}`,
  )
  try {
    await fs.writeFile(tmpJournalPath, JSON.stringify(journal), 'utf-8')
    await fsyncPathOrThrow(tmpJournalPath)
    await fs.rename(tmpJournalPath, journalPath)
    await fsyncPathOrThrow(toAbsolutePath(dirname(lockPath)))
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
 * @param expectedEntry - Exact row the interrupted update intended to publish.
 * @returns Whether the candidate is a valid lock carrying that exact row.
 * @example lockBytesHaveExpectedRow(bytes, 'alpha', row) // => true
 */
function lockBytesHaveExpectedRow(
  bytes: SkillLockText,
  rowKey: SkillName,
  expectedEntry: SkillLockEntry,
): boolean {
  const parsed = parseSkillLockContent(bytes)
  // parsed.kind is 'valid' | 'empty' | 'invalid-shape' | 'corrupt'.
  return match(parsed)
    .with(
      { kind: 'empty' },
      { kind: 'invalid-shape' },
      { kind: 'corrupt' },
      () => false,
    )
    .with({ kind: 'valid' }, (parsed) => {
      const row = parsed.lock.skills[rowKey]
      return (
        typeof row === 'object' &&
        row !== null &&
        !Array.isArray(row) &&
        stableJson(row) === stableJson(expectedEntry)
      )
    })
    .exhaustive()
}

/**
 * Read a file only when it exists; real I/O errors remain fail-closed evidence.
 * Malformed UTF-8 yields undefined for the same reason absence does: bytes that
 * cannot decode exactly can never be a valid lock generation, so they carry no
 * mergeable evidence either way.
 */
async function readFileIfPresent(
  path: AbsolutePath,
): Promise<SkillLockText | undefined> {
  try {
    return decodeUtf8Lossless(await fs.readFile(path))
  } catch (error) {
    // isMissingPathError(error) is boolean.
    return match(isMissingPathError(error))
      .with(true, () => undefined)
      .with(false, () => {
        /* v8 ignore next -- kernel-fault rethrow guard: only an unusual fs error (EIO/EMFILE/EPERM) reaches this branch; real-fs tests cannot fail the syscall deterministically on demand */
        throw error
      })
      .exhaustive()
  }
}

/**
 * Merge lock generations against the independently prepared proposal baseline.
 * A generation only wins an unrelated row when it differs from that baseline;
 * this prevents the interrupted update's own copy of the proposal from looking
 * newer than a completed pre-vacancy edit. When several external generations differ, the
 * newest differing generation wins. A missing row is not deletion evidence during
 * recovery because a stale external save cannot be distinguished from an explicit
 * unrelated-row removal; publication favors preserving rows and never uses the
 * transaction to garbage-collect them.
 * @param liveBytes - Valid or invalid current live bytes, when present.
 * @param displacedBytes - Pre-vacancy generation bytes, when present.
 * @param proposalBytes - Independently fsynced baseline proposal bytes.
 * @param rowKey - Raw row key named by the journal.
 * @param expectedEntry - Exact tree-consistent row to force, or undefined when
 *   the skill folder is gone and `rowKey` follows the rule for every other row.
 * @param occupantBytes - Preserved post-vacancy generations in chronological order.
 * @returns Merged lock bytes containing the expected row and preserved unrelated rows.
 * @example mergePublicationGenerations(live, displaced, proposal, 'alpha', row, [])
 */
function mergePublicationGenerations(
  liveBytes: SkillLockText | undefined,
  orderedEvidenceBytes: readonly (SkillLockText | undefined)[],
  proposalBytes: SkillLockText,
  rowKey: SkillName,
  expectedEntry: SkillLockEntry | undefined,
): SkillLockText {
  const baselineParsed = parseSkillLockContent(proposalBytes)
  /* v8 ignore next 3 -- every caller validates proposal bytes first: the mutation path gates them through lockBytesHaveExpectedRow (which returns false for non-valid content) and the observation path reads them through readJournalProposal, so only a refactor breaking that invariant reaches this throw */
  if (baselineParsed.kind !== 'valid') {
    throw new Error('Skill lock publication proposal is not valid lock JSON')
  }
  const baseline = baselineParsed.lock
  const generationBytes = [...orderedEvidenceBytes, liveBytes]
  const generations = generationBytes
    .map((bytes) =>
      // bytes is SkillLockText | undefined.
      match(bytes)
        .with(undefined, () => undefined)
        .with(P.nonNullable, (bytes) => parseSkillLockContent(bytes))
        .exhaustive(),
    )
    .flatMap((parsed) =>
      // parsed?.kind is 'valid' | 'empty' | 'invalid-shape' | 'corrupt' | undefined.
      match(parsed)
        .with({ kind: 'valid' }, (parsed) => [parsed.lock])
        .with(
          undefined,
          { kind: 'empty' },
          { kind: 'invalid-shape' },
          { kind: 'corrupt' },
          () => [],
        )
        .exhaustive(),
    )
  // Merging into this version's schema would strip what a newer CLI wrote.
  if (generations.some((lock) => lock.version > SKILL_LOCK_VERSION)) {
    throw new Error('Skill lock was written by a newer skills CLI')
  }

  const missing = Symbol('missing')
  const rowAt = (lock: SkillLockFile, key: SkillName): unknown =>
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
  const keys = new Set<SkillName>(Object.keys(baseline.skills).map(toSkillName))
  for (const generation of generations) {
    for (const key of Object.keys(generation.skills)) keys.add(toSkillName(key))
  }
  for (const key of keys) {
    if (key === rowKey && expectedEntry !== undefined) continue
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
  // expectedEntry is SkillLockEntry | undefined.
  match(expectedEntry)
    .with(P.nonNullable, (expectedEntry) => {
      merged.skills[rowKey] = structuredClone(expectedEntry)
    })
    .with(undefined, () => undefined)
    .exhaustive()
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
  return toSkillLockText(JSON.stringify(merged, null, 2))
}

/** Throw when two raw lock keys would own the same canonical directory. */
function assertNoSanitizedKeyCollision(bytes: SkillLockText): void {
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
function lockBytesSemanticallyEqual(
  first: SkillLockText,
  second: SkillLockText,
): boolean {
  try {
    return stableJson(JSON.parse(first)) === stableJson(JSON.parse(second))
  } catch {
    return false
  }
}

/** What the skill folder says about the row an interrupted update meant to record. */
interface VerifiedPublicationTree {
  /** Digest of the folder, or null when the folder is gone. */
  canonicalHash: CanonicalCopyHash | null
  /** Row that must be published, or undefined when no folder backs it. */
  expectedEntry: SkillLockEntry | undefined
}

/**
 * Verify that the canonical tree still matches the row recovery intends to
 * publish. Recovery and read-only evaluation call it before they use that row.
 * @param journal - Durable publication transaction metadata.
 * @returns
 * - Folder matches: its digest and the row to publish.
 * - Folder is gone: no digest and no forced row. The user deleted the skill, so
 *   its row is kept like any other and shows up as a stale record.
 * @throws Error when the folder differs from the row, or when the whole skills
 *   folder is missing and nothing can be said about one skill.
 * @example (await verifyPublicationTree(journal)).expectedEntry
 */
async function verifyPublicationTree(
  journal: PublicationJournal,
): Promise<VerifiedPublicationTree> {
  let canonicalStats: Stats
  try {
    canonicalStats = await fs.lstat(journal.canonicalDir)
  } catch (error) {
    // isMissingPathError(error) is boolean.
    return await match(isMissingPathError(error))
      .with(false, async () => {
        throw error
      })
      .with(true, async () => {
        const sourceStats = await readFolderStats(SOURCE_DIR)
        if (!sourceStats?.isDirectory()) {
          throw new Error(
            `Skill lock recovery has to wait: ${SOURCE_DIR} is missing`,
          )
        }
        return { canonicalHash: null, expectedEntry: undefined }
      })
      .exhaustive()
  }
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
  return {
    canonicalHash: actualHash,
    expectedEntry: journal.expectedPublishedEntry,
  }
}

/**
 * Prove again, right before a publication step, that the skill folder still
 * backs the row recovery decided on. Deleting or restoring the folder in the
 * middle leaves the journal in place, and the next lock write starts over.
 * @param journal - Durable publication transaction metadata.
 * @param expectedEntry - Row the folder backed when recovery started.
 * @throws Error when the folder no longer matches, appeared or disappeared.
 * @example await assertPublicationTreeUnchanged(journal, expectedEntry)
 */
async function assertPublicationTreeUnchanged(
  journal: PublicationJournal,
  expectedEntry: SkillLockEntry | undefined,
): Promise<void> {
  const tree = await verifyPublicationTree(journal)
  /* v8 ignore next 3 -- the folder appearing or disappearing between two steps of one recovery needs a second process */
  if (tree.expectedEntry !== expectedEntry) {
    throw new Error('Skill folder changed during skill lock recovery')
  }
}

/** Stats of what a path leads to, or undefined when nothing is there. */
async function readFolderStats(path: AbsolutePath): Promise<Stats | undefined> {
  try {
    return await fs.stat(path)
  } catch (error) {
    if (isMissingPathError(error)) return undefined
    throw error
  }
}

/** Retire publication artifacts only after live bytes and the canonical tree verify. */
async function retireResolvedPublicationJournal(
  lockPath: AbsolutePath,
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
  await fsyncPathOrThrow(toAbsolutePath(dirname(lockPath)))
  await fs.rm(journal.temporaryPath, { force: true }).catch(() => {})
  await fs.rm(journal.proposalPath, { force: true }).catch(() => {})
  await fsyncPathOrThrow(toAbsolutePath(dirname(lockPath)))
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
  lockPath: AbsolutePath,
  journal: PublicationJournal,
  bytes: SkillLockText,
): Promise<void> {
  const lastRecord = (journal.generations ?? []).at(-1)
  const alreadyJournaled =
    lastRecord?.bytes !== undefined &&
    lockBytesSemanticallyEqual(lastRecord.bytes, bytes)
  // alreadyJournaled is boolean.
  return match(alreadyJournaled)
    .with(true, async () => undefined)
    .with(false, async () => {
      const observedGenerations: PublicationGenerationRecord[] = [
        ...(journal.generations ?? []),
        { bytes },
      ]
      await writePublicationJournal(lockPath, {
        ...journal,
        generations: observedGenerations,
      })
      journal.generations = observedGenerations
    })
    .exhaustive()
}

/** Read every durable generation named by a publication journal. */
async function readPublicationGenerationInputs(
  lockPath: AbsolutePath,
  journal: PublicationJournal,
): Promise<{
  displacedBytes: SkillLockText | undefined
  tornBytes: SkillLockText | undefined
  occupantBytes: (SkillLockText | undefined)[]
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
  // displacedRaw is NonSharedBuffer | undefined.
  const displacedBytes = match(displacedRaw)
    .with(undefined, () => undefined)
    .with(
      P.nonNullable,
      (displacedRaw) =>
        decodeUtf8Lossless(displacedRaw) ??
        toSkillLockText(
          `\x00malformed-utf8:${createHash('sha256').update(displacedRaw).digest('hex')}`,
        ),
    )
    .exhaustive()
  const occupantBytes: (SkillLockText | undefined)[] = []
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
  const occupantPaths: AbsolutePath[] = []
  const isOwnCopy = journaledOwnCopyBytes(journal, undefined)
  // External inline records always replay at their recorded positions: they
  // are durable observations of other writers, and publishing identical bytes
  // later can never revoke evidence that was already established.
  const inlineExternal: SkillLockText[] = []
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
  const alreadyObserved = (bytes: SkillLockText | undefined): boolean =>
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
  displacedBytes: SkillLockText | undefined
  tornBytes: SkillLockText | undefined
  occupantBytes: (SkillLockText | undefined)[]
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
  tornBytes: SkillLockText | undefined,
  displacedBytes: SkillLockText | undefined,
  occupantBytes: readonly (SkillLockText | undefined)[],
): (SkillLockText | undefined)[] {
  return [
    validLockBytes(tornBytes),
    validLockBytes(displacedBytes),
    ...occupantBytes,
  ]
}

/** Narrow a generation to bytes parseable as a valid lock, dropping corrupt input. */
function validLockBytes(
  bytes: SkillLockText | undefined,
): SkillLockText | undefined {
  return bytes !== undefined && parseSkillLockContent(bytes).kind === 'valid'
    ? bytes
    : undefined
}

/** Exact bytes recovery itself published, journaled across restarts and in-memory. */
function journaledOwnCopyBytes(
  journal: PublicationJournal,
  inMemoryBytes: SkillLockText | undefined,
): (bytes: SkillLockText | undefined) => boolean {
  const ownBytes = (journal.generations ?? [])
    .filter((record) => record.own === true && record.bytes !== undefined)
    .map((record) => record.bytes)
    .filter((bytes): bytes is SkillLockText => bytes !== undefined)
  // inMemoryBytes is SkillLockText | undefined.
  match(inMemoryBytes)
    .with(P.nonNullable, (inMemoryBytes) => {
      ownBytes.push(inMemoryBytes)
    })
    .with(undefined, () => undefined)
    .exhaustive()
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
 * @param expectedEntry - Row the skill folder backed when recovery started.
 * @returns Accepted exact live bytes, or undefined when the transaction must retry.
 * @example await finalizeAcceptedPublication(lockPath, journal, proposal, undefined, generations)
 */
async function finalizeAcceptedPublication(
  lockPath: AbsolutePath,
  journal: PublicationJournal,
  proposalBytes: SkillLockText,
  recoveryPublishedBytes: SkillLockText | undefined,
  generations: PublicationGenerationState,
  expectedEntry: SkillLockEntry | undefined,
): Promise<SkillLockText | undefined> {
  await assertPublicationTreeUnchanged(journal, expectedEntry)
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
    expectedEntry,
  )
  const finalLiveBytes =
    finalEvaluation.status === 'accepted' ||
    finalEvaluation.status === 'conflict'
      ? finalEvaluation.bytes
      : undefined
  const finalMergedBytes = mergePublicationGenerations(
    // the call() is boolean.
    match(
      journaledOwnCopyBytes(journal, recoveryPublishedBytes)(finalLiveBytes),
    )
      .with(true, () => undefined)
      .with(false, () => finalLiveBytes)
      .exhaustive(),
    orderedPublicationEvidence(
      generations.tornBytes,
      undefined,
      generations.occupantBytes,
    ),
    proposalBytes,
    journal.rowKey,
    expectedEntry,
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
  await fsyncPathOrThrow(toAbsolutePath(dirname(lockPath)))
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
  lockPath: AbsolutePath,
  journal: PublicationJournal,
  liveBytes: SkillLockText | undefined,
  recoveryPublishedBytes: SkillLockText | undefined,
): Promise<{
  occupantPath: AbsolutePath
  liveEvidenceBytes: SkillLockText | undefined
}> {
  const occupantPath = toAbsolutePath(
    `${lockPath}.occupant-${process.pid}-${randomUUID()}`,
  )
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
    // liveEvidenceBytes is SkillLockText | undefined.
    ...match(liveEvidenceBytes)
      .with(P.nonNullable, () => [{ bytes: liveBytes }])
      .with(undefined, () => [])
      .exhaustive(),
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
  lockPath: AbsolutePath,
  journal: PublicationJournal,
  occupantPath: AbsolutePath,
  recoveryPublishedBytes: SkillLockText | undefined,
): Promise<SkillLockText | undefined> {
  let movedOccupantPath: AbsolutePath | undefined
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
  lockPath: AbsolutePath,
  journal: PublicationJournal,
  occupantBytes: SkillLockText | undefined,
  recoveryPublishedBytes: SkillLockText | undefined,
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
 * @param expectedEntry - Row the skill folder backed when recovery started.
 * @returns True when the exclusive link landed, false when another writer won.
 * @example await claimVacancyWithPreparedCopy(lockPath, journal, bytes) // => true
 */
async function claimVacancyWithPreparedCopy(
  lockPath: AbsolutePath,
  journal: PublicationJournal,
  publishBytes: SkillLockText,
  expectedEntry: SkillLockEntry | undefined,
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
    await assertPublicationTreeUnchanged(journal, expectedEntry)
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
  lockPath: AbsolutePath,
  journal: PublicationJournal,
  proposalBytes: SkillLockText,
): Promise<SkillLockText> {
  // The tree must already match the row before any repair publishes it. A
  // mismatch is unresolved transaction state, not something a lock write may heal.
  const { expectedEntry } = await verifyPublicationTree(journal)

  // Writes that landed before the vacancy live only in the displaced inode.
  const initialInputs = await readPublicationGenerationInputs(lockPath, journal)
  // Persist the displaced pre-transaction generation before anything can tear
  // its inode: rows that exist only there are otherwise unrecoverable.
  if (
    initialInputs.displacedBytes !== undefined &&
    parseSkillLockContent(initialInputs.displacedBytes).kind === 'valid'
  ) {
    // It is recorded first, so a retry finds it there. Looking at the last record
    // instead added another copy on every retry.
    const firstRecord = (journal.generations ?? []).at(0)
    const alreadyJournaled =
      firstRecord?.bytes !== undefined &&
      lockBytesSemanticallyEqual(
        firstRecord.bytes,
        initialInputs.displacedBytes,
      )
    // alreadyJournaled is boolean.
    await match(alreadyJournaled)
      .with(false, async () => {
        const withDisplaced: PublicationGenerationRecord[] = [
          { bytes: initialInputs.displacedBytes },
          ...(journal.generations ?? []),
        ]
        await writePublicationJournal(lockPath, {
          ...journal,
          generations: withDisplaced,
        })
        journal.generations = withDisplaced
      })
      .with(true, async () => undefined)
      .exhaustive()
  }
  const generations: PublicationGenerationState = {
    displacedBytes: initialInputs.displacedBytes,
    tornBytes: initialInputs.tornBytes,
    occupantBytes: initialInputs.occupantBytes,
  }
  let recoveryPublishedBytes: SkillLockText | undefined

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const evaluation = await evaluateLivePublication(
      lockPath,
      journal.rowKey,
      expectedEntry,
    )
    // evaluation.status is one of 5 values.
    const liveBytes = match(evaluation)
      .with(
        { status: 'accepted' },
        { status: 'conflict' },
        (evaluation) => evaluation.bytes,
      )
      .with(
        { status: 'missing' },
        { status: 'invalid' },
        { status: 'unreadable' },
        () => undefined,
      )
      .exhaustive()
    const mergedBytes = mergePublicationGenerations(
      // the call() is boolean.
      match(journaledOwnCopyBytes(journal, recoveryPublishedBytes)(liveBytes))
        .with(true, () => undefined)
        .with(false, () => liveBytes)
        .exhaustive(),
      orderedPublicationEvidence(
        generations.tornBytes,
        undefined,
        generations.occupantBytes,
      ),
      proposalBytes,
      journal.rowKey,
      expectedEntry,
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
        expectedEntry,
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
    // liveEvidenceBytes is SkillLockText | undefined.
    match(liveEvidenceBytes)
      .with(P.nonNullable, (liveEvidenceBytes) => {
        generations.occupantBytes.push(liveEvidenceBytes)
      })
      .with(undefined, () => undefined)
      .exhaustive()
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
      expectedEntry,
    )
    assertNoSanitizedKeyCollision(publishBytes)

    const claimed = await claimVacancyWithPreparedCopy(
      lockPath,
      journal,
      publishBytes,
      expectedEntry,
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
  lockPath: AbsolutePath,
): Promise<SkillLockText | null> {
  const journalRead = await readPublicationJournal(lockPath)
  // journalRead.status is 'valid' | 'absent'.
  return match(journalRead)
    .with(
      { status: 'absent' },
      async () =>
        (await readTornLockRecoverySelection(lockPath))?.bytes ?? null,
    )
    .with({ status: 'valid' }, async (journalRead) => {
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
    })
    .exhaustive()
}

/** Read and validate the independent proposal copy fail-closed. */
async function readJournalProposal(
  journal: PublicationJournal,
): Promise<SkillLockText> {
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

type PublicationRecoveryCommitListener = (bytes: SkillLockText) => void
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
let skillLockCommitListener: ((bytes: SkillLockText) => void) | undefined

/**
 * Register the serialized-mutex checkpoint sink for every successful lock
 * commit. Exists because a removal caller can omit the explicit
 * callback handoff; only an automatic report guarantees the outer finalizer
 * never restores a document that resurrects committed rows.
 * @param listener - Invoked synchronously with exact committed live bytes.
 * @example setSkillLockCommitListener((bytes) => checkpoint(bytes))
 */
export function setSkillLockCommitListener(
  listener: (bytes: SkillLockText) => void,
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
 * always rolls forward to the independently fsynced proposal because the update
 * had already replaced the canonical tree when it started to publish. Valid live
 * occupants contribute unrelated rows through the merge step.
 * @param lockPath - Live global lock pathname.
 * @returns Promise resolving only after the journal is reconciled.
 * @throws Error when recovery cannot preserve a deterministic lock/tree state.
 * @example await recoverPublicationJournal('/state/skills/.skill-lock.json')
 */
async function recoverPublicationJournal(
  lockPath: AbsolutePath,
): Promise<SkillLockText | undefined> {
  const journalRead = await readPublicationJournal(lockPath)
  // journalRead.status is 'valid' | 'absent'.
  return match(journalRead)
    .with({ status: 'absent' }, async () => {
      const tornBytes = await reconcileTornLockRecoveryForWrite(lockPath)
      // tornBytes is SkillLockText | undefined.
      match(tornBytes)
        .with(P.nonNullable, (tornBytes) => {
          publicationRecoveryCommitListener?.(tornBytes)
        })
        .with(undefined, () => undefined)
        .exhaustive()
      return tornBytes
    })
    .with({ status: 'valid' }, async (journalRead) => {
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
    })
    .exhaustive()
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
  SkillLockText | undefined
> {
  return recoverPublicationJournal(getSkillLockPath())
}

class SkillLockObservationChangedError extends Error {}

type ObservedSkillLockState = {
  liveBytes?: SkillLockText
  journalRead: PublicationJournalRead
  proposalBytes?: SkillLockText
  displacedBytes?: SkillLockText
  occupantBytes: (SkillLockText | undefined)[]
  tornBytes?: TornLockRecoverySelection | null
  tornEvidenceBytes?: SkillLockText
  /** Null when the skill folder is gone. */
  canonicalHash?: CanonicalCopyHash | null
  expectedEntry?: SkillLockEntry
}

/** Observe every lock generation that read-only evaluation is allowed to use. */
async function observeSkillLockState(
  lockPath: AbsolutePath,
): Promise<ObservedSkillLockState> {
  let liveBytes: SkillLockText | undefined
  try {
    // Malformed UTF-8 decodes lossy in place: route it through an unparseable
    // sentinel so evaluation treats the occupant as the invalid generation it
    // is — never as valid evidence carrying silent U+FFFD replacements.
    const raw = await fs.readFile(lockPath)
    const decoded = decodeUtf8Lossless(raw)
    liveBytes =
      decoded ??
      toSkillLockText(
        `\x00malformed-utf8:${createHash('sha256').update(raw).digest('hex')}`,
      )
  } catch (error) {
    if (!isMissingPathError(error)) throw error
  }
  const journalRead = await readPublicationJournal(lockPath)
  // journalRead.status is 'valid' | 'absent'.
  return match(journalRead)
    .with({ status: 'absent' }, async (journalRead) => ({
      liveBytes,
      journalRead,
      occupantBytes: [],
      tornBytes: await readTornLockRecoverySelection(lockPath),
    }))
    .with({ status: 'valid' }, async (journalRead) =>
      observeJournaledSkillLockState(lockPath, liveBytes, journalRead),
    )
    .exhaustive()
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
  lockPath: AbsolutePath,
  liveBytes: SkillLockText | undefined,
  journalRead: PublicationJournalRead & { status: 'valid' },
): Promise<ObservedSkillLockState> {
  // Hash first, then re-read the journal. A transaction that changes or retires
  // during that long walk is observation evidence to retry, not a missing proposal.
  const initialJournal = journalRead.journal
  let proposalBytes: SkillLockText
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
  let tree: VerifiedPublicationTree
  try {
    tree = await verifyPublicationTree(initialJournal)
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
  // Re-validate the exact proposal bytes too: another window can finish the
  // update during the walk and delete the proposal, and then the read starts over.
  if (
    (await readFileIfPresent(initialJournal.proposalPath)) !== proposalBytes
  ) {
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
    canonicalHash: tree.canonicalHash,
    expectedEntry: tree.expectedEntry,
  }
}

/** Fingerprint the exact byte/state generation set, not only pathnames. */
function skillLockObservationFingerprint(
  observed: ObservedSkillLockState,
): string {
  return stableJson({
    liveBytes: observed.liveBytes ?? null,
    // observed.journalRead.status is 'valid' | 'absent'.
    journal: match(observed.journalRead)
      .with({ status: 'valid' }, (journalRead) => journalRead.journal)
      .with({ status: 'absent' }, () => null)
      .exhaustive(),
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
): Promise<SkillLockText | null> {
  // observed.journalRead.status is 'valid' | 'absent'.
  return match(observed.journalRead)
    .with({ status: 'absent' }, () => {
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
            // observed.tornBytes.hasRecordedOccupant is boolean.
            return match(observed.tornBytes.hasRecordedOccupant)
              .with(true, () => {
                throw new Error(
                  'Skill lock recovery has unresolved recorded occupant evidence',
                )
              })
              .with(false, () => unionBytes)
              .exhaustive()
          }
        }
        return observed.liveBytes
      }
      return observed.tornBytes?.bytes ?? observed.liveBytes ?? null
    })
    .with({ status: 'valid' }, (journalRead) => {
      const { journal } = journalRead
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
        observed.proposalBytes ?? toSkillLockText(''),
        journal.rowKey,
        observed.expectedEntry,
      )
      assertNoSanitizedKeyCollision(mergedBytes)
      return mergedBytes
    })
    .exhaustive()
}

/** Read lock bytes, mapping only a missing lock to null while preserving real I/O errors. */
async function readSkillLockContent(): Promise<SkillLockText | null> {
  const lockPath = getSkillLockPath()
  // Publication recovery can finish, mutate its occupant list, or expose a torn
  // generation while the canonical hash walk is in progress. Evaluate only a
  // byte-for-byte stable observation; a changing transaction is retried rather
  // than reported as empty/stale truth.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let before: ObservedSkillLockState
    let after: ObservedSkillLockState
    let content: SkillLockText | null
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
  // content is SkillLockText | null.
  return match(content)
    .with(null, () => createEmptyLock())
    .with(P.nonNullable, (content) => {
      const parsed = parseSkillLockContent(content)
      return parsed.kind === 'valid' ? parsed.lock : createEmptyLock()
    })
    .exhaustive()
}

/**
 * Read every recorded skill for display. {@link readSkillLock} answers a damaged
 * lock with an empty one, but the skill list must not show a skill as recorded
 * nowhere when its record just cannot be read. The skill scan calls it once.
 * @returns
 * - The rows, also of a pre-v3 lock, merged with what an unfinished repair holds.
 * - No rows when no lock was ever written.
 * - Null when the lock is damaged.
 * @throws Error when lock or recovery files cannot be read.
 * @example await readRecordedSkills() // => { tdd: { source: 'mattpocock/skills', ... } }
 */
export async function readRecordedSkills(): Promise<Record<
  SkillName,
  unknown
> | null> {
  const content = await readSkillLockContent()
  // content is SkillLockText | null.
  return match(content)
    .with(null, () => ({}))
    .with(P.nonNullable, (content) => {
      const parsed = parseSkillLockContent(content)
      // parsed.kind is 'valid' | 'empty' | 'invalid-shape' | 'corrupt'.
      return match(parsed)
        .with(
          { kind: 'valid' },
          { kind: 'empty' },
          (parsed) => parsed.lock.skills,
        )
        .with({ kind: 'invalid-shape' }, { kind: 'corrupt' }, () => null)
        .exhaustive()
    })
    .exhaustive()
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

/**
 * End a repair whose copy equals the lock that was just published. A failure
 * leaves a harmless copy behind, so it must not turn a finished removal into an
 * error.
 */
async function endPublishedRepair(lockPath: AbsolutePath): Promise<void> {
  try {
    await removeTornRecoveryArtifacts(lockPath)
  } catch (error) {
    /* v8 ignore next 4 -- deleting a file the app wrote a moment ago fails only on a kernel-level I/O fault; the next lock write ends the repair */
    console.warn('skillManager: lock repair files could not be deleted', {
      code: errorCode(error),
      message: extractErrorMessage(error),
    })
  }
}

/** Best-effort directory durability for an already committed lock pathname. */
async function fsyncCommittedLockDirectory(
  lockPath: AbsolutePath,
): Promise<void> {
  try {
    await fsyncPath(toAbsolutePath(dirname(lockPath)))
  } catch (error) {
    /* v8 ignore next 5 -- a directory fsync failure is a kernel-level I/O fault no in-process test can raise deterministically; the warning is observability-only and the commit itself is already durable */
    console.warn('skillManager: lock committed but directory fsync failed', {
      code: errorCode(error),
      message: extractErrorMessage(error),
    })
  }
}

type LivePublicationEvaluation =
  | { status: 'accepted'; bytes: SkillLockText }
  | { status: 'conflict'; bytes: SkillLockText }
  | { status: 'invalid' }
  | { status: 'missing' }
  | { status: 'unreadable' }

/**
 * Classify valid live lock bytes by the row the interrupted update meant to publish.
 * Identity is deliberately not enough: an in-place writer can change an inode's
 * bytes without changing dev/ino, while an atomic writer can preserve the same
 * row in a different inode. The row content is the consistency boundary.
 * @param lockPath - Live global lock pathname.
 * @param rowKey - Raw lock key named by the journal.
 * @param expectedEntry - Exact row value the update intended to commit, or
 *   undefined when any valid lock is acceptable.
 * @returns Accepted bytes, conflicting valid bytes, or unavailable for invalid/missing/unreadable bytes.
 * @example await evaluateLivePublication(path, 'alpha', row)
 */
async function evaluateLivePublication(
  lockPath: AbsolutePath,
  rowKey: SkillName,
  expectedEntry: SkillLockEntry | undefined,
): Promise<LivePublicationEvaluation> {
  let bytes: SkillLockText
  try {
    const decoded = decodeUtf8Lossless(await fs.readFile(lockPath))
    if (decoded === undefined) return { status: 'invalid' }
    bytes = decoded
  } catch (error) {
    return { status: isMissingPathError(error) ? 'missing' : 'unreadable' }
  }
  const parsed = parseSkillLockContent(bytes)
  // parsed.kind is 'valid' | 'empty' | 'invalid-shape' | 'corrupt'.
  return match(parsed)
    .returnType<LivePublicationEvaluation>()
    .with(
      { kind: 'empty' },
      { kind: 'invalid-shape' },
      { kind: 'corrupt' },
      () => ({ status: 'invalid' }),
    )
    .with({ kind: 'valid' }, (parsed) => {
      if (expectedEntry === undefined) return { status: 'accepted', bytes }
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
    })
    .exhaustive()
}

/**
 * Atomically publish lock bytes in the CLI-compatible format: temp file, fsync,
 * rename. Called by {@link removeSkillFromLock} after it deletes one row.
 * @param lock - Complete lock object to publish, unknown fields included.
 * @param replacedBytes - Live bytes `lock` was made from, or undefined when no
 *   live file existed.
 * @returns
 * - The exact bytes committed.
 * - Undefined when the live lock is no longer `replacedBytes`: nothing was
 *   written, and the caller has to start from the new lock.
 * @throws Error when an earlier publication cannot be recovered or the write fails.
 * @example await writeSkillLock(lock, bytes) // => '{\n  "version": 3, ...'
 */
async function writeSkillLock(
  lock: SkillLockFile,
  replacedBytes: SkillLockText | undefined,
): Promise<SkillLockText | undefined> {
  const lockPath = getSkillLockPath()
  await fs.mkdir(dirname(lockPath), { recursive: true })
  const tmpPath = toAbsolutePath(
    `${lockPath}.tmp-${process.pid}-${randomUUID()}`,
  )
  const content = toSkillLockText(JSON.stringify(lock, null, 2))
  try {
    await fs.writeFile(tmpPath, content, 'utf-8')
    await fsyncPath(tmpPath)
    // Reconcile again right before the rename: a recovery journal that is still
    // on disk after this write would bring removed rows back later.
    await recoverPublicationJournal(lockPath)
    const isLiveUnchanged = async (): Promise<boolean> =>
      (await readFileIfPresent(lockPath)) === replacedBytes
    // await isLiveUnchanged() is boolean.
    return await match(await isLiveUnchanged())
      .with(false, async () => {
        await fs.rm(tmpPath, { force: true })
        return undefined
      })
      .with(true, async () => {
        // An open repair merges its own copy into every later lock, so that copy
        // must lose the removed row too. It goes first: if the app quits before the
        // rename, the live lock still has the row and the removal did not happen.
        const isRepairOpen = await replaceTornLockRecoveryCopy(
          lockPath,
          content,
        )
        // Compare as late as possible: replacing the copy flushes to disk several
        // times, which is long enough for `npx skills` to save. The next attempt
        // merges its lock with the copy.
        // await isLiveUnchanged() is boolean.
        return await match(await isLiveUnchanged())
          .with(false, async () => {
            await fs.rm(tmpPath, { force: true })
            return undefined
          })
          .with(true, async () => {
            await fs.rename(tmpPath, lockPath)
            // isRepairOpen is boolean.
            await match(isRepairOpen)
              .with(true, async () => {
                await endPublishedRepair(lockPath)
              })
              .with(false, async () => undefined)
              .exhaustive()
            await fsyncCommittedLockDirectory(lockPath)
            // Report before returning so even a caller without the explicit callback
            // cannot leave the serialized checkpoint behind the committed rows.
            skillLockCommitListener?.(content)
            return content
          })
          .exhaustive()
      })
      .exhaustive()
  } catch (error) {
    await fs.rm(tmpPath, { force: true }).catch(() => {})
    console.error('skillManager: atomic lock write failed', {
      code: errorCode(error),
      message: extractErrorMessage(error),
    })
    throw error
  }
}

/**
 * Read the lock for a read-modify-write cycle — stricter than
 * {@link readSkillLock}, because a false "empty" here is not a display
 * glitch: the following write would replace every record the file held.
 * Only a provably missing file or a pre-v3 lock reads as empty. Damaged bytes
 * and filesystem errors (`EMFILE`, `EIO`, `EACCES`, …) throw, so removal deletes
 * nothing and the bytes stay in place for repair. Called by removal before it
 * deletes any folder, and {@link removeSkillFromLock} reads the same way for each row.
 * @returns Parsed lock, or an empty v3 skeleton only when nothing is recorded.
 * @throws Error when the lock is damaged, unreadable, or cannot be recovered.
 * @example await readSkillLockForMutation()
 */
export async function readSkillLockForMutation(): Promise<SkillLockFile> {
  return (await readLiveSkillLock()).lock
}

/**
 * {@link readSkillLockForMutation}, plus the live bytes the lock was read from,
 * so that a write can prove it replaces exactly those.
 * @returns The lock, and undefined bytes when no live file existed.
 * @throws Error when the lock is damaged, unreadable, or cannot be recovered.
 * @example const { lock, liveBytes } = await readLiveSkillLock()
 */
async function readLiveSkillLock(): Promise<{
  lock: SkillLockFile
  liveBytes: SkillLockText | undefined
}> {
  const lockPath = getSkillLockPath()
  // Reconcile any interrupted publication before validation: removal must decide
  // from the recovered live lock, not from read-only fallback bytes whose
  // transaction may later be aborted.
  await recoverPublicationJournal(lockPath)
  let content: SkillLockText | undefined
  let liveBytes: SkillLockText | undefined
  try {
    // Validate the original buffer before decoding: lossy replacement would
    // silently rewrite unrelated rows and then certify the changed bytes.
    content = decodeUtf8Lossless(await fs.readFile(lockPath))
    liveBytes = content
  } catch (error) {
    if (!isMissingPathError(error)) throw error
    const fallback = await readJournalFallback(lockPath)
    if (fallback === null) return { lock: createEmptyLock(), liveBytes }
    content = fallback
  }

  // Bytes that are not valid UTF-8 are damage, the same as torn JSON.
  // content is SkillLockText | undefined.
  const parsed: ParsedSkillLock = match(content)
    .returnType<ParsedSkillLock>()
    .with(undefined, () => ({ kind: 'corrupt' }))
    .with(P.nonNullable, (content) => parseSkillLockContent(content))
    .exhaustive()
  // parsed.kind is 'valid' | 'empty' | 'invalid-shape' | 'corrupt'.
  return match(parsed)
    .with({ kind: 'valid' }, (parsed) => ({ lock: parsed.lock, liveBytes }))
    .with({ kind: 'empty' }, () => ({ lock: createEmptyLock(), liveBytes }))
    .with({ kind: 'invalid-shape' }, { kind: 'corrupt' }, () => {
      throw new Error(
        'Skill lock is corrupt or unreadable; refusing to discard installation records.',
      )
    })
    .exhaustive()
}

/**
 * Hash an installed skill folder with unambiguous, length-delimited records.
 * Unlike the CLI compatibility hash, this digest includes modes, symlinks, empty
 * directories, `node_modules`, and content lengths. v0.37.0 recorded it in the
 * lock row, and recovery compares it to prove the folder still matches that row.
 * The format must not change, or journals v0.37.0 left behind stop verifying.
 * @param skillDir - Canonical installation directory to inspect.
 * @returns Lowercase sha256 digest of the complete local tree shape.
 * @example await computeCanonicalCopyHash('/Users/me/.agents/skills/a')
 */
export async function computeCanonicalCopyHash(
  skillDir: AbsolutePath,
): Promise<CanonicalCopyHash> {
  const records: string[] = []
  const rootStats = await fs.lstat(skillDir)
  records.push(`root:${(rootStats.mode & 0o777).toString(8)}`)
  const collect = async (currentDir: AbsolutePath): Promise<void> => {
    const entries = await fs.readdir(currentDir, { withFileTypes: true })
    for (const entry of entries) {
      const fullPath = toAbsolutePath(join(currentDir, entry.name))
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
  return toCanonicalCopyHash(hash.digest('hex'))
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
 * Validate the identity and hash fields of the row a journal wants published.
 * Exists because {@link SkillLockEntry} is only a compile-time view of JSON
 * bytes; the file can still contain numbers, arrays, or nulls. Called by
 * {@link hasValidJournalRowBinding} before recovery trusts the journal.
 * @param entry - Row value read from the journal.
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
 * Delete one skill's lock entry. Must run inside the caller's mutex.
 * @param rawName - Raw lock key.
 * @param reviewedEntry - Record the caller decided to remove, when it read the
 *   lock earlier. Without it the first read here decides.
 * @returns
 * - Removed: the exact committed bytes, for the batch checkpoint.
 * - Not removed, `isRecordedAgain`: the skill was installed again meanwhile, and
 *   its new record keeps its claim on the folder.
 * - Not removed otherwise: there was no such record.
 * @throws Error when another program keeps changing the lock, or it cannot be read or written.
 * @example await removeSkillFromLock('tdd') // => { removed: true, committedBytes: '{ ... }' }
 */
export async function removeSkillFromLock(
  rawName: SkillName,
  reviewedEntry?: SkillLockEntry,
): Promise<{
  removed: boolean
  committedBytes?: SkillLockText
  isRecordedAgain?: true
}> {
  // `npx skills` can record a skill between the read and the write. Start again
  // from its lock, or this write would drop the new row.
  let reviewedRow = reviewedEntry && stableJson(reviewedEntry)
  for (let attempt = 0; attempt < LOCK_REMOVAL_ATTEMPTS; attempt += 1) {
    const { lock, liveBytes } = await readLiveSkillLock()
    if (!(rawName in lock.skills)) return { removed: false }
    const row = stableJson(lock.skills[rawName])
    reviewedRow ??= row
    // The skill was installed again meanwhile: this record is not the one to remove.
    if (row !== reviewedRow) return { removed: false, isRecordedAgain: true }
    delete lock.skills[rawName]
    // The exact committed document must reach the outer batch checkpoint: a
    // deletion has to supersede recovery bytes captured earlier in the batch,
    // or a later tear would resurrect the removed row.
    const committedBytes = await writeSkillLock(lock, liveBytes)
    if (committedBytes !== undefined) return { removed: true, committedBytes }
  }
  throw new Error('Skill lock kept changing while a record was removed')
}
