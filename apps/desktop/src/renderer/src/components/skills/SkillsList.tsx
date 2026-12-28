import { SearchX } from 'lucide-react'
import type React from 'react'
import { useLayoutEffect, useRef } from 'react'
import {
  List,
  type RowComponentProps,
  type ListImperativeAPI,
} from 'react-window'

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
  clearSelectedSources,
  selectExcludedSkillTypeFilters,
  selectSearchQuery,
  selectSelectedAgentId,
  selectSkillTypeFilter,
  setSearchQuery,
} from '@/renderer/src/redux/slices/uiSlice'
import { pluralize } from '@/renderer/src/utils/pluralize'
import type { Skill, SkillName } from '@/shared/types'
import { toSearchQuery } from '@/shared/types'

import { ALL_CATEGORIES } from '../../redux/bookmarkCategories'
import { EmptyCategoryFilter } from '../bookmarks/BookmarkCategoryFilter'

import {
  type FilteredEditControl,
  type FilteredEditHandler,
  SkillItem,
} from './SkillItem'
import { getEmptyListMessage } from './skillsListHelpers'
import { getSourceLinkModel } from './sourceLinkHelpers'

/** Base height: padding (32) + title (24) + source link (20) + source-link mb-2 (8) + row gap pb-3 (12) + border (2) + font metrics (3) */
const ROW_HEIGHT_BASE = 101
/** Extra height for description (line-clamp-2, text-sm: ~40px + mt-1: 4px) */
const ROW_HEIGHT_DESCRIPTION = 44
/** Extra height for status badges row (pt-3: 12px + badge: 22px) */
const ROW_HEIGHT_BADGES = 34

/** Props passed to SkillRow via rowProps */
interface SkillRowProps {
  data: Skill[]
  onFilteredEdit: FilteredEditHandler
}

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
  if (control === 'category') {
    return next
      ? {
          rowName: next.name,
          selector: `[data-category-for="${CSS.escape(next.name)}"]`,
        }
      : { rowName: null, selector: '#installed-bookmark-category-filter' }
  }
  if (next) {
    return {
      rowName: next.name,
      selector: `[data-skill-name="${CSS.escape(next.name)}"] [data-source-filter]`,
    }
  }
  return {
    rowName: null,
    selector: isListEmpty ? `#${SHOW_HIDDEN_MATCHES_ID}` : '#main-content',
  }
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
  const noun = hasSearch
    ? pluralize(hiddenMatchCount, 'match', 'matches')
    : pluralize(hiddenMatchCount, 'skill')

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
 * Virtual row component for react-window v2.
 * Receives `index` and `style` from List, plus `data` via rowProps.
 * @param props - RowComponentProps with skill data array
 * @returns Rendered skill item wrapped in positioned div
 * @example
 * <List rowComponent={SkillRow} rowProps={{ data: skills }} ... />
 */
function SkillRow({
  index,
  style,
  data,
  onFilteredEdit,
}: RowComponentProps<SkillRowProps>): React.ReactElement {
  return (
    <div style={style}>
      <div className="pb-3 pr-[5px]">
        <SkillItem skill={data[index]} onFilteredEdit={onFilteredEdit} />
      </div>
    </div>
  )
}

/**
 * Keys each virtual row by its skill, so row state (the failure flash, an open
 * context menu) stays with that skill when a refresh or filter shifts the rows.
 * react-window keys rows by index otherwise. Module-level so the List gets the
 * stable function it requires.
 * @param index - Row index in the filtered list
 * @param rowProps - The List's rowProps, carrying the visible skills
 * @returns The row's skill name
 * @example
 * getSkillRowKey(0, { data: [taskSkill] }) // => 'task'
 */
function getSkillRowKey(index: number, { data }: SkillRowProps): Skill['name'] {
  return data[index].name
}

/**
 * List of all skills with search, agent filtering, and virtual scrolling.
 * Uses react-window v2 for O(visible) DOM nodes instead of O(n).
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
  const skillTypeFilter = useAppSelector(selectSkillTypeFilter)
  const searchQuery = useAppSelector(selectSearchQuery).trim()
  const excludedSkillTypeFilters = useAppSelector(
    selectExcludedSkillTypeFilters,
  )
  const filteredSkills = useAppSelector(selectFilteredSkills)
  const hiddenMatchCount = useAppSelector(selectSourceHiddenMatchCount)
  const filter = useAppSelector((state) => state.ui.installedCategoryFilter)
  const store = useAppStore()
  const list = useRef<ListImperativeAPI | null>(null)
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
    const scope = rowName === null ? document : list.current?.element
    const control = scope?.querySelector<HTMLElement>(selector)
    if (control) {
      control.focus()
      pendingFocus.current = undefined
    }
  }
  useLayoutEffect(() => {
    if (pendingFocus.current === undefined) return
    const { rowName } = pendingFocus.current
    const index = filteredSkills.findIndex((skill) => skill.name === rowName)
    if (index >= 0) list.current?.scrollToRow({ index, align: 'auto' })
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

  /**
   * Compute row height from skill data without DOM measurement.
   * @param index - Row index in filteredSkills
   * @returns Height in px, accounting for description and status badges
   */
  const getRowHeight = (index: number): number => {
    const skill = filteredSkills[index]
    let height = ROW_HEIGHT_BASE
    if (skill?.description) height += ROW_HEIGHT_DESCRIPTION
    if (!selectedAgentId) height += ROW_HEIGHT_BADGES
    return height
  }

  const rowProps = {
    data: filteredSkills,
    onFilteredEdit: editFilteredRow,
  }
  const listStyle = {
    width: '100%',
    height: '100%',
    scrollbarGutter: 'stable',
  }

  if (loading && skills.length === 0) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-muted-foreground">Loading skills...</div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-destructive">{error}</div>
      </div>
    )
  }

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

  if (skills.length === 0) {
    return (
      <EmptyList>
        <div className="flex flex-col items-center justify-center py-12 text-center">
          <p className="text-lg font-medium mb-2">No skills installed</p>
          <p className="text-sm text-muted-foreground mb-4">
            Add a skill folder here, then refresh the list.
          </p>
          <code className="px-3 py-2 bg-muted rounded-md text-sm font-mono">
            ~/.agents/skills
          </code>
        </div>
      </EmptyList>
    )
  }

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
          <Button variant="ghost" size="sm" onClick={handleClearSearch}>
            Clear search
          </Button>
        </div>
      </EmptyList>
    )
  }

  if (filteredSkills.length === 0) {
    const emptyMessage = getEmptyListMessage({
      searchQuery,
      selectedAgentId,
      skillTypeFilter,
      excludedSkillTypeFilters,
    })
    return (
      <EmptyList>
        <div className="flex items-center justify-center py-12">
          <div className="text-muted-foreground">{emptyMessage}</div>
        </div>
      </EmptyList>
    )
  }

  if (children) return <>{children}</>

  return (
    <List<SkillRowProps>
      className="skills-list-scrollbar"
      listRef={list}
      onRowsRendered={focusRenderedCard}
      rowComponent={SkillRow}
      rowCount={filteredSkills.length}
      rowHeight={getRowHeight}
      rowKey={getSkillRowKey}
      rowProps={rowProps}
      overscanCount={5}
      style={listStyle}
    />
  )
}
