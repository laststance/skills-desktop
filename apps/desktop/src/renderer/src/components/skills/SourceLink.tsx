import { ExternalLink } from 'lucide-react'
import type React from 'react'
import { match, P } from 'ts-pattern'

import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  excludeSource,
  isSourceOrphanMode,
  selectSelectedAgentId,
  selectSkillTypeFilter,
  showOnlySource,
} from '@/renderer/src/redux/slices/uiSlice'
import { LOCAL_SOURCE_LABEL } from '@/shared/constants'
import type { HttpUrl, RepositoryId } from '@/shared/types'

import { getSourceLinkModel } from './sourceLinkHelpers'

interface SourceLinkProps {
  source?: RepositoryId
  sourceUrl?: HttpUrl
  /**
   * Runs the exclusion for a list whose card is about to leave, so the list can
   * move focus to a card that stays. Omitted where the button stays in place.
   */
  onExclude?: (change: () => void) => void
}

/**
 * Display skill source. Three render modes from `getSourceLinkModel`:
 * - `local` — "Local" label, no interactive affordance.
 * - `text`  — source identifier, plain text (no URL to link to).
 * - `link`  — split affordances: a `<button>` that filters the skill list by
 *             repository (a click shows only that repository, an Option-click
 *             excludes it) and a separate `<a target="_blank">` whose icon
 *             opens the repository on GitHub.
 *
 * Why split the `link` mode? Mixing a Redux-dispatch action and an external
 * navigation under one `<a>` was ambiguous — clicking the repo text used to
 * navigate away when the user often just wanted to narrow the list. The
 * split puts each affordance under its semantic element (`<button>` for
 * in-app actions, `<a>` for navigation) and gives each its own keyboard
 * focus stop.
 *
 * Both interactive elements stop event propagation so they do not bubble to
 * the surrounding `<Card>`'s click handler, which would otherwise toggle
 * skill selection silently when the user just wanted to filter or open a link.
 *
 * @param source - Short source identifier, e.g. "pbakaus/impeccable"
 * @param sourceUrl - Full URL to repository, e.g. "https://github.com/pbakaus/impeccable.git"
 * @param onExclude - Wraps the exclusion when the button itself will leave the screen.
 * @example
 * <SourceLink source={repositoryId('pbakaus/impeccable')} sourceUrl="https://github.com/pbakaus/impeccable.git" />
 * // => filter button (repo text) + external-link icon (anchor)
 * <SourceLink />
 * // => "Local" label
 */
export const SourceLink = function SourceLink({
  source,
  sourceUrl,
  onExclude,
}: SourceLinkProps): React.ReactElement {
  const dispatch = useAppDispatch()
  const model = getSourceLinkModel(source, sourceUrl)
  // Source-view orphan mode suppresses repo narrowing — a filter button that
  // still dispatches would write invisible state that only materializes on
  // exit. Render the source as plain text + the GitHub anchor instead.
  const repoFilterSuspended = useAppSelector((state) =>
    isSourceOrphanMode(
      selectSelectedAgentId(state),
      selectSkillTypeFilter(state),
    ),
  )

  // SourceLinkModel has three render modes; new modes must add explicit JSX here.
  return match(model)
    .with({ kind: 'local' }, () => (
      <span className="block text-sm text-muted-foreground">
        {LOCAL_SOURCE_LABEL}
      </span>
    ))
    .with({ kind: 'text' }, ({ source }) => (
      // One line at any width: the list's row slots assume it (DESIGN.md
      // "Installed list"), so a long name truncates and `title` keeps it whole.
      <span className="text-sm text-muted-foreground inline-flex max-w-full items-center gap-1">
        <span className="truncate" title={source}>
          {source}
        </span>
      </span>
    ))
    .with({ kind: 'link' }, ({ href, source }) => {
      // Stop both clicks from reaching the surrounding `<Card>`'s onClick so
      // filtering/opening a repository never toggles skill selection.
      const handleFilterClick = (
        event: React.MouseEvent<HTMLButtonElement>,
      ): void => {
        event.stopPropagation()
        // event.altKey is boolean.
        return match(event.altKey)
          .with(true, () => {
            const exclude = (): void => {
              dispatch(excludeSource(source))
            }
            // onExclude is ((change: () => void) => void) | undefined.
            match(onExclude)
              .with(P.nonNullable, (onExclude) => {
                onExclude(exclude)
              })
              .with(undefined, () => {
                exclude()
              })
              .exhaustive()
            return
          })
          .with(false, () => {
            // Replace active repo filters with this focused "show me this repo"
            // jump, rather than adding another filter to the existing selection.
            dispatch(showOnlySource(source))
          })
          .exhaustive()
      }

      const handleExternalClick = (
        event: React.MouseEvent<HTMLAnchorElement>,
      ): void => {
        event.stopPropagation()
      }

      return (
        // One line at any width: the list's row slots assume it (DESIGN.md
        // "Installed list"), so a long name truncates before the GitHub icon
        // and `title` keeps it whole.
        <span className="inline-flex max-w-full items-center gap-1">
          {
            // repoFilterSuspended is boolean.
            match(repoFilterSuspended)
              .with(true, () => (
                <span
                  className="min-w-0 truncate text-sm text-muted-foreground"
                  title={source}
                >
                  {source}
                </span>
              ))
              .with(false, () => (
                <button
                  type="button"
                  onClick={handleFilterClick}
                  data-source-filter
                  aria-label={`Filter skills by repository ${source}`}
                  title={`${source}\nOption-click to exclude`}
                  className="min-w-0 truncate text-sm text-muted-foreground hover:text-foreground transition-colors cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  {source}
                </button>
              ))
              .exhaustive()
          }
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            onClick={handleExternalClick}
            aria-label={`Open ${source} on GitHub`}
            className="shrink-0 text-muted-foreground hover:text-foreground transition-colors inline-flex items-center rounded-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <ExternalLink className="h-3 w-3" />
          </a>
        </span>
      )
    })
    .exhaustive()
}
