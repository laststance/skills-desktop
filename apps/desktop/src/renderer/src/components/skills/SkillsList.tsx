import { SearchX } from 'lucide-react'
import type React from 'react'
import { useLayoutEffect, useRef } from 'react'
import { match, P } from 'ts-pattern'

import { Button } from '@/renderer/src/components/ui/button'
import { useInitialEffect } from '@/renderer/src/hooks/useInitialEffect'
import {
  useAppDispatch,
  useAppSelector,
  useAppStore,
} from '@/renderer/src/redux/hooks'
import {
  selectFilteredSkills,
  selectSourceHiddenMatchCount,
} from '@/renderer/src/redux/selectors'
import {
  fetchSkills,
  selectSkillsError,
  selectSkillsItems,
  selectSkillsLoading,
} from '@/renderer/src/redux/slices/skillsSlice'
import {
  clearExcludedSkillTypeFilters,
  clearSelectedSources,
  selectExcludedSkillTypeFilters,
  selectSearchQuery,
  selectSelectedAgentId,
  selectSkillTypeFilter,
  setCleanupAgentTarget,
  setSearchQuery,
  setSkillTypeFilter,
} from '@/renderer/src/redux/slices/uiSlice'
import { pluralize } from '@/renderer/src/utils/pluralize'
import type { Skill, SkillName } from '@/shared/types'
import { toSearchQuery } from '@/shared/types'

import { ALL_CATEGORIES } from '../../redux/bookmarkCategories'
import { EmptyCategoryFilter } from '../bookmarks/BookmarkCategoryFilter'

import { SkillCardGrid, type SkillCardGridHandle } from './SkillCardGrid'
import type { FilteredEditControl } from './SkillItem'
import { getEmptyListMessage } from './skillsListHelpers'
import { getSourceLinkModel } from './sourceLinkHelpers'

/** Where focus goes once an edit has removed the card that held it. */
interface PendingFocus {
  /** Card to scroll to and search in; null looks in the whole document. */
  rowName: SkillName | null
  selector: string
}

const SHOW_HIDDEN_MATCHES_ID = 'show-hidden-matches'

/**
 * Pick the focus target after an edit removed a card: the same control on the
 * card that stays (`next`), or a control outside the cards when none has it.
 * @param control - Card control the user was on.
 * @param next - Card that takes over, if any.
 * @param isListEmpty - The edit removed the last row.
 * @returns Target for {@link SkillsList}'s focus pass.
 * @example
 * getPendingFocus('source', undefined, true) // => the empty list's "Show it" button
 */
function getPendingFocus(
  control: FilteredEditControl,
  next: Skill | undefined,
  isListEmpty: boolean,
): PendingFocus {
  // control is FilteredEditControl.
  // next is Skill | undefined.
  return match(control)
    .with('category', () =>
      match(next)
        .with(P.nonNullable, (next) => ({
          rowName: next.name,
          selector: `[data-skill-name="${CSS.escape(next.name)}"] [data-category-for]`,
        }))
        .with(undefined, () => ({
          rowName: null,
          selector: '#installed-bookmark-category-filter',
        }))
        .exhaustive(),
    )
    .with('source', () => {
      // next is Skill | undefined.
      return match(next)
        .with(P.nonNullable, (next) => ({
          rowName: next.name,
          selector: `[data-skill-name="${CSS.escape(next.name)}"] [data-source-filter]`,
        }))
        .with(undefined, () => ({
          rowName: null,
          // isListEmpty is boolean.
          selector: match(isListEmpty)
            .with(true, () => `#${SHOW_HIDDEN_MATCHES_ID}`)
            .with(false, () => '#main-content')
            .exhaustive(),
        }))
        .exhaustive()
    })
    .exhaustive()
}

/**
 * Frame for the messages that replace the rows. It scrolls, because in a short
 * window the filter pills can leave less height than the message needs.
 */
function EmptyList({
  children,
}: {
  children: React.ReactNode
}): React.ReactElement {
  return <div className="h-full overflow-y-auto">{children}</div>
}

/**
 * Tells how many rows only the repository filter hides, and offers to show
 * them. {@link SkillsList} renders it before any other empty message, because
 * it is the one that names the real cause.
 * @param hiddenMatchCount - Rows the button brings back; at least 1.
 * @param searchQuery - Trimmed search text; empty when the search is not involved.
 * @param onClearSearch - Clears the search text and keeps the repository filter.
 * @example
 * <HiddenMatches hiddenMatchCount={1} searchQuery="tdd" onClearSearch={clear} />
 */
function HiddenMatches({
  hiddenMatchCount,
  searchQuery,
  onClearSearch,
}: {
  hiddenMatchCount: number
  searchQuery: string
  onClearSearch: () => void
}): React.ReactElement {
  const dispatch = useAppDispatch()
  const hasSearch = searchQuery.length > 0
  // hasSearch is boolean.
  const noun = match(hasSearch)
    .with(true, () => pluralize(hiddenMatchCount, 'match', 'matches'))
    .with(false, () => pluralize(hiddenMatchCount, 'skill'))
    .exhaustive()

  const handleShowHidden = (): void => {
    dispatch(clearSelectedSources())
    // This button leaves with the empty list; keep the keyboard in the pane.
    document.getElementById('main-content')?.focus()
  }

  return (
    <div className="flex flex-col items-center justify-center py-12 text-center gap-3">
      <SearchX
        className="h-8 w-8 text-muted-foreground/40"
        aria-hidden="true"
      />
      {hasSearch ? (
        <p className="text-sm text-muted-foreground">
          No skills match &ldquo;{searchQuery}&rdquo;
        </p>
      ) : null}
      <p className="text-sm text-muted-foreground">
        {hiddenMatchCount} {noun} {pluralize(hiddenMatchCount, 'is', 'are')}{' '}
        hidden by the repository filter
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button
          id={SHOW_HIDDEN_MATCHES_ID}
          variant="ghost"
          size="sm"
          onClick={handleShowHidden}
        >
          Show {pluralize(hiddenMatchCount, 'it', 'them')}
        </Button>
        {hasSearch ? (
          <Button variant="ghost" size="sm" onClick={onClearSearch}>
            Clear search
          </Button>
        ) : null}
      </div>
    </div>
  )
}

/**
 * Message for a list that the agent view, the skill type or the excludes leave
 * empty, with the next step below it. {@link SkillsList} renders it last, after
 * the causes that have a message of their own.
 * @returns One muted line and, when something can be done, one button.
 * @example <EmptyFilterMessage />
 */
function EmptyFilterMessage(): React.ReactElement {
  const dispatch = useAppDispatch()
  const selectedAgentId = useAppSelector(selectSelectedAgentId)
  const skillTypeFilter = useAppSelector(selectSkillTypeFilter)
  const excludedSkillTypeFilters = useAppSelector(
    selectExcludedSkillTypeFilters,
  )
  const isTypeFiltered =
    skillTypeFilter !== 'all' || excludedSkillTypeFilters.length > 0

  const handleShowAllTypes = (): void => {
    dispatch(setSkillTypeFilter('all'))
    dispatch(clearExcludedSkillTypeFilters())
    // This button leaves with the empty list; keep the keyboard in the pane.
    document.getElementById('main-content')?.focus()
  }

  return (
    <div className="flex flex-col items-center gap-3 py-12 text-center">
      <p className="text-sm text-muted-foreground">
        {getEmptyListMessage({
          searchQuery: '',
          selectedAgentId,
          skillTypeFilter,
          excludedSkillTypeFilters,
        })}
      </p>
      {
        // isTypeFiltered is boolean.
        // selectedAgentId is AgentId | null.
        match(isTypeFiltered)
          .with(true, () => (
            <Button variant="ghost" size="sm" onClick={handleShowAllTypes}>
              Show all types
            </Button>
          ))
          .with(false, () =>
            match(selectedAgentId)
              .with(P.nonNullable, (selectedAgentId) => (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    dispatch(setCleanupAgentTarget(selectedAgentId))
                  }
                >
                  Cleanup missing skills…
                </Button>
              ))
              .with(null, () => null)
              .exhaustive(),
          )
          .exhaustive()
      }
    </div>
  )
}

/**
 * List of all skills with search, agent filtering, and the messages for an
 * empty list. {@link SkillCardGrid} draws the cards; `children` replaces them,
 * which is how the Tree reuses the loading, error and empty states.
 */
export const SkillsList = function SkillsList({
  children,
}: {
  children?: React.ReactNode
}): React.ReactElement {
  const dispatch = useAppDispatch()
  const skills = useAppSelector(selectSkillsItems)
  const loading = useAppSelector(selectSkillsLoading)
  const error = useAppSelector(selectSkillsError)
  const selectedAgentId = useAppSelector(selectSelectedAgentId)
  const searchQuery = useAppSelector(selectSearchQuery).trim()
  const filteredSkills = useAppSelector(selectFilteredSkills)
  const hiddenMatchCount = useAppSelector(selectSourceHiddenMatchCount)
  const filter = useAppSelector((state) => state.ui.installedCategoryFilter)
  const store = useAppStore()
  const grid = useRef<SkillCardGridHandle>(null)
  const pendingFocus = useRef<PendingFocus | undefined>(undefined)

  // Remember the pre-edit order. Only relocate focus if this edit actually removes the row.
  function editFilteredRow(
    name: SkillName,
    control: FilteredEditControl,
    change: () => void,
  ): void {
    change()
    const remaining = new Set(
      selectFilteredSkills(store.getState()).map((skill) => skill.name),
    )
    if (remaining.has(name)) return
    // A card without the control the user was on cannot take the focus over.
    const canTakeFocus = (skill: Skill): boolean =>
      remaining.has(skill.name) &&
      (control === 'category' ||
        getSourceLinkModel(skill.source, skill.sourceUrl).kind === 'link')
    const index = filteredSkills.findIndex((skill) => skill.name === name)
    const next =
      filteredSkills.slice(index + 1).find(canTakeFocus) ??
      filteredSkills.slice(0, index).reverse().find(canTakeFocus)
    pendingFocus.current = getPendingFocus(control, next, remaining.size === 0)
  }
  function focusRenderedCard(): void {
    if (pendingFocus.current === undefined) return
    const { rowName, selector } = pendingFocus.current
    // The Inspector repeats some card controls, so a card's is sought in the list only.
    // rowName is SkillName | null.
    const scope = match(rowName)
      .with(null, () => document)
      .with(P.nonNullable, () => grid.current?.element)
      .exhaustive()
    const control = scope?.querySelector<HTMLElement>(selector)
    // control is HTMLElement | null | undefined.
    match(control)
      .with(P.nonNullable, (control) => {
        control.focus()
        pendingFocus.current = undefined
      })
      .with(P.nullish, () => undefined)
      .exhaustive()
  }
  useLayoutEffect(() => {
    if (pendingFocus.current === undefined) return
    const { rowName } = pendingFocus.current
    const index = filteredSkills.findIndex((skill) => skill.name === rowName)
    if (index >= 0) grid.current?.scrollToSkill(index)
    const frame = requestAnimationFrame(focusRenderedCard)
    return (): void => cancelAnimationFrame(frame)
  }, [filteredSkills])

  useInitialEffect(() => {
    dispatch(fetchSkills())
  })

  /** Resets the search query to empty; fired by the "Clear search" CTA in the search-miss empty state. */
  const handleClearSearch = (): void => {
    dispatch(setSearchQuery(toSearchQuery('')))
  }

  // loading is boolean, skills is Skill[].
  return match([loading, skills])
    .with([true, []], () => (
      <div className="flex items-center justify-center py-12">
        <div className="text-muted-foreground">Loading skills…</div>
      </div>
    ))
    .with([false, P._], [true, [P._, ...P.array()]], () => {
      // error is string | null.
      return match(error)
        .with(null, '', () => {
          // Before the category check: with a category active, the repository filter
          // can still be the only thing between the user and the row.
          if (filteredSkills.length === 0 && hiddenMatchCount > 0) {
            return (
              <EmptyList>
                <HiddenMatches
                  hiddenMatchCount={hiddenMatchCount}
                  searchQuery={searchQuery}
                  onClearSearch={handleClearSearch}
                />
              </EmptyList>
            )
          }

          if (filteredSkills.length === 0 && filter !== ALL_CATEGORIES) {
            return (
              <EmptyList>
                <EmptyCategoryFilter surface="installed" />
              </EmptyList>
            )
          }

          // skills is Skill[].
          return match(skills)
            .with([], () => (
              <EmptyList>
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  <p className="text-lg font-medium mb-2">
                    No skills installed
                  </p>
                  <p className="text-sm text-muted-foreground mb-4">
                    Add a skill folder here, then refresh the list.
                  </p>
                  <code className="px-3 py-2 bg-muted rounded-md text-sm font-mono">
                    ~/.agents/skills
                  </code>
                </div>
              </EmptyList>
            ))
            .with([P._, ...P.array()], () => {
              if (filteredSkills.length === 0 && searchQuery.length > 0) {
                return (
                  <EmptyList>
                    <div className="flex flex-col items-center justify-center py-12 text-center gap-3">
                      <SearchX
                        className="h-8 w-8 text-muted-foreground/40"
                        aria-hidden="true"
                      />

                      <p className="text-sm text-muted-foreground">
                        No skills match &ldquo;{searchQuery}&rdquo;
                      </p>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={handleClearSearch}
                      >
                        Clear search
                      </Button>
                    </div>
                  </EmptyList>
                )
              }

              // filteredSkills is Skill[].
              return match(filteredSkills)
                .with([], () => (
                  <EmptyList>
                    <EmptyFilterMessage />
                  </EmptyList>
                ))
                .with([P._, ...P.array()], () => {
                  if (children) return <>{children}</>

                  return (
                    <SkillCardGrid
                      gridRef={grid}
                      skills={filteredSkills}
                      hasStatusBadges={!selectedAgentId}
                      onFilteredEdit={editFilteredRow}
                      onCardsRendered={focusRenderedCard}
                    />
                  )
                })
                .exhaustive()
            })
            .exhaustive()
        })
        .with(P.string, (error) => (
          <div className="flex items-center justify-center py-12">
            <div className="text-destructive">{error}</div>
          </div>
        ))
        .exhaustive()
    })
    .exhaustive()
}
