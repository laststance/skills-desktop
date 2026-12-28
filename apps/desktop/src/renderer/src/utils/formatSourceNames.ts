import type { SourceKey } from '@/renderer/src/redux/slices/uiSlice'
import {
  LOCAL_SOURCE_LABEL,
  SOURCE_FILTER_MAX_VISIBLE_REPOS,
} from '@/shared/constants'
import type { RepositoryId } from '@/shared/types'

/**
 * Joins labels as English prose, built once: constructing an
 * {@link Intl.ListFormat} does an ICU locale lookup, and the formatter is
 * stateless. `'en'` is pinned because the surrounding copy is English; a ja-JP
 * machine would otherwise join with CLDR's `、` separator. The empty list's
 * excluded skill types use it too.
 * @example ENGLISH_LIST_FORMAT.format(['local', 'G-Stack']) // => "local and G-Stack"
 */
export const ENGLISH_LIST_FORMAT = new Intl.ListFormat('en', {
  style: 'long',
  type: 'conjunction',
})

/**
 * Pick the repositories out of the ticked sources, so `Local` is never counted
 * or worded as one.
 * @example getRepositories([repositoryId('a/b'), 'Local']) // => ['a/b']
 */
export function getRepositories(sources: readonly SourceKey[]): RepositoryId[] {
  return sources.filter(
    (source): source is RepositoryId => source !== LOCAL_SOURCE_LABEL,
  )
}

/**
 * Name every source of the repository filter, `Local` last. The exclusion
 * strip's `title` uses it, where the full list must be readable.
 * @param sources - Ticked sources in any order.
 * @returns English list of all names.
 * @example
 * formatAllSourceNames(['Local', repositoryId('vercel-labs/skills')]) // => 'vercel-labs/skills and Local'
 */
export function formatAllSourceNames(sources: readonly SourceKey[]): string {
  const names: string[] = getRepositories(sources)
  if (names.length < sources.length) names.push(LOCAL_SOURCE_LABEL)
  return ENGLISH_LIST_FORMAT.format(names)
}

/**
 * Name the sources of the repository filter while they are few, else count
 * them. The exclusion strip, the menu trigger's label, the include pill for
 * many sources and the bulk delete dialog share this one rule. `Local` comes
 * last and never counts as a repository.
 * @param sources - Ticked sources in any order.
 * @param countRepositories - Wording for the counted repositories.
 * @returns
 * - Up to {@link SOURCE_FILTER_MAX_VISIBLE_REPOS} sources: every name.
 * - Above that: the repository count, plus `and Local` when it is ticked.
 * @example
 * formatSourceNames([repositoryId('a/b'), 'Local']) // => 'a/b and Local'
 * formatSourceNames(fourRepositoriesAndLocal) // => '4 repos and Local'
 */
export function formatSourceNames(
  sources: readonly SourceKey[],
  countRepositories: (count: number) => string = (count) => `${count} repos`,
): string {
  if (sources.length <= SOURCE_FILTER_MAX_VISIBLE_REPOS) {
    return formatAllSourceNames(sources)
  }
  const repositoryCount = getRepositories(sources).length
  const counted = countRepositories(repositoryCount)
  return repositoryCount < sources.length
    ? `${counted} and ${LOCAL_SOURCE_LABEL}`
    : counted
}
