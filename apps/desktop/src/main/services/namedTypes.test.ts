import { describe, expect, test } from 'vitest'

import {
  type BackgroundUploadId,
  toBackgroundDraftId,
  toBackgroundUploadId,
} from '@/shared/backgrounds'
import {
  type AbsolutePath,
  type PixelWidth,
  toAbsolutePath,
  toPixelHeight,
  toPixelWidth,
  toSkillName,
} from '@/shared/types'

import {
  type FolderFingerprint,
  toFileDigest,
  toFolderFingerprint,
} from './protection/digests'
import { toSkillLockText } from './skillManager/lockTypes'
import { sanitizeName, type SkillFolderName } from './skillManager/skillLayout'

/**
 * `tsc` is the real check here: `@ts-expect-error` fails the build as soon as the
 * line below it compiles, which happens when a type becomes a plain alias again.
 */
describe('values that destructive code passes side by side cannot be swapped', () => {
  test('the text of the skill lock is no path to read, rename or delete', () => {
    const takesPath = (path: AbsolutePath): string => path

    // @ts-expect-error -- the text of the lock where its path belongs.
    expect(takesPath(toSkillLockText('{}'))).toBe('{}')
    expect(takesPath(toAbsolutePath('/home/.skill-lock.json'))).toBe(
      '/home/.skill-lock.json',
    )
  })

  test('the name of a skill is no folder name, because the two can differ', () => {
    const takesFolderName = (name: SkillFolderName): string => name

    // @ts-expect-error -- `CE:Review` lives in the folder `ce-review`.
    expect(takesFolderName(toSkillName('CE:Review'))).toBe('CE:Review')
    expect(takesFolderName(sanitizeName('CE:Review'))).toBe('ce-review')
  })

  test('an image draft cannot be removed as a saved upload', () => {
    const takesUpload = (id: BackgroundUploadId): string => id

    // @ts-expect-error -- both are UUIDs, and both name a folder with an original.
    expect(takesUpload(toBackgroundDraftId('draft'))).toBe('draft')
    expect(takesUpload(toBackgroundUploadId('upload'))).toBe('upload')
  })

  test('the digest of one file is no fingerprint of a whole skill folder', () => {
    const takesFingerprint = (digest: FolderFingerprint): string => digest

    // @ts-expect-error -- Protect would take an unchanged skill for an edited one.
    expect(takesFingerprint(toFileDigest('a3f1'))).toBe('a3f1')
    expect(takesFingerprint(toFolderFingerprint('9f86'))).toBe('9f86')
  })

  test('the height of an image is no width', () => {
    const takesWidth = (width: PixelWidth): number => width

    // @ts-expect-error -- a swapped size crops the wrong part of the picture.
    expect(takesWidth(toPixelHeight(1080))).toBe(1080)
    expect(takesWidth(toPixelWidth(1920))).toBe(1920)
  })
})
