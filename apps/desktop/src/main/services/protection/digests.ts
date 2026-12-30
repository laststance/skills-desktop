import type { Brand } from '@/shared/types'

/**
 * SHA-256 of one file's bytes, the text of a link, or '' for a folder. A part of the two
 * types below, never compared alone.
 * @example '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'
 */
export type ContentDigest = Brand<string, 'ContentDigest'>

/** @example toContentDigest(hash.digest('hex')) */
export const toContentDigest = (value: string): ContentDigest =>
  value as ContentDigest

/**
 * One file of a skill folder as text: path, kind, whether it runs, and its
 * {@link ContentDigest}. Two are equal only when the files are. Before Protect
 * deletes old content, it looks up every file in the digests of what is kept.
 * @example '["SKILL.md","file",false,"9f86d0…"]'
 */
export type FileDigest = Brand<string, 'FileDigest'>

/** @example toFileDigest(JSON.stringify([relativePath, kind, isExecutable, content])) */
export const toFileDigest = (value: string): FileDigest => value as FileDigest

/**
 * SHA-256 over a whole skill folder, made by `fingerprintTree` and stored in
 * `version.json`. It compares folders, never single files: a {@link FileDigest}
 * in its place would never match, and Protect would save or delete the wrong thing.
 * @example 'a3f1c9…'
 */
export type FolderFingerprint = Brand<string, 'FolderFingerprint'>

/** @example toFolderFingerprint(hash.digest('hex')) */
export const toFolderFingerprint = (value: string): FolderFingerprint =>
  value as FolderFingerprint
