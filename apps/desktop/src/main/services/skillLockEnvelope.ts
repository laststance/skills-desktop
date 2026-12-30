import { match, P } from 'ts-pattern'

import { type SkillLockText, toSkillLockText } from './skillManager/lockTypes'

/**
 * Shared validation for the CLI skill-lock envelope. Exists because recovery
 * code must not treat syntactically valid but meaningless JSON (`{}`) as an
 * authoritative lock merely because `JSON.parse` accepted it.
 */

/**
 * Validate the minimum skill-lock document shape without interpreting versions.
 * @param value - Parsed JSON value.
 * @returns Whether the value has numeric `version` and object `skills` fields.
 * @example isSkillLockEnvelopeObject({ version: 3, skills: {} }) // => true
 */
function isSkillLockEnvelopeObject(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'version' in value &&
    typeof value.version === 'number' &&
    'skills' in value &&
    typeof value.skills === 'object' &&
    value.skills !== null &&
    !Array.isArray(value.skills)
  )
}

/**
 * Validate raw bytes as parseable JSON with the skill-lock envelope shape.
 * @param bytes - Candidate lock file bytes.
 * @returns Whether the bytes are a structurally valid skill-lock document.
 * @example isSkillLockEnvelopeBytes('{"version":3,"skills":{}}') // => true
 */
/**
 * Decode a buffer as UTF-8 only when the round trip is exact. Exists because
 * lossy decoding turns malformed bytes into U+FFFD text that then validates
 * and republishes as if it were the original document: bytes that cannot
 * round-trip are not a lock generation at all.
 * @param buffer - Raw file bytes to decode.
 * @returns The exact string, or undefined when the bytes are malformed UTF-8.
 * @example decodeUtf8Lossless(Buffer.from('{"a":1}')) // => '{"a":1}'
 */
export function decodeUtf8Lossless(buffer: Buffer): SkillLockText | undefined {
  const text = buffer.toString('utf-8')
  return Buffer.from(text, 'utf-8').equals(buffer)
    ? toSkillLockText(text)
    : undefined
}

export function isSkillLockEnvelopeBytes(bytes: SkillLockText): boolean {
  // JSON is Unicode by definition: input that cannot round-trip through UTF-8
  // is corrupt, not a lock document. The bytes parameter is already a decoded
  // string here, so corruption can only enter through the lossy decode that
  // produced it — callers reading raw files must compare bytes before parsing.
  try {
    return isSkillLockEnvelopeObject(JSON.parse(bytes))
  } catch {
    return false
  }
}

/**
 * Validate raw file bytes as a skill-lock envelope without lossy decoding.
 * Exists because recovery inputs arrive as Buffers from the filesystem: a raw
 * 0xFF inside any checkpoint or displaced row otherwise lossy-decodes to
 * U+FFFD and repair re-encodes the replacement character into new live bytes.
 * @param raw - Exact bytes read from the filesystem.
 * @returns Whether the bytes are well-formed UTF-8 carrying a valid envelope.
 * @example isSkillLockEnvelopeRawBytes(await fs.readFile(lockPath)) // => true
 */
export function isSkillLockEnvelopeRawBytes(raw: Buffer): boolean {
  // One lossless-decision implementation for every recovery input: reimplementing
  // the round-trip here once let the envelope probe and the strict readers
  // disagree about which bytes count as corrupt UTF-8.
  const bytes = decodeUtf8Lossless(raw)
  // bytes is SkillLockText | undefined.
  return match(bytes)
    .with(undefined, () => false)
    .with(P.nonNullable, (bytes) => isSkillLockEnvelopeBytes(bytes))
    .exhaustive()
}
