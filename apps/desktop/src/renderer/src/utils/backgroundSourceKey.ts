import { match, P } from 'ts-pattern'

import type { BackgroundApplySource } from '@/shared/backgrounds'

/** Identifies gallery selections and virtual focus by source identity, independent of row position.
 * @returns Stable source-prefixed key, or empty string for no selection.
 * @example backgroundSourceKey({ kind: 'builtin', builtinId: 'alpine-lake' }) // 'builtin:alpine-lake'
 */
export function backgroundSourceKey(
  source: BackgroundApplySource | null | undefined,
): string {
  // source is BackgroundApplySource | undefined | null.
  return match(source)
    .with(P.nullish, () => '')
    .with(P.nonNullable, (source) =>
      match(source)
        .with({ kind: 'builtin' }, ({ builtinId }) => `builtin:${builtinId}`)
        .with({ kind: 'upload' }, ({ uploadId }) => `upload:${uploadId}`)
        .with({ kind: 'upload-draft' }, ({ draftId }) => `draft:${draftId}`)
        .with({ kind: 'unsplash' }, ({ photo }) => `unsplash:${photo.id}`)
        .exhaustive(),
    )
    .exhaustive()
}
