import { createSelector } from '@reduxjs/toolkit'
import { match, P } from 'ts-pattern'

import { formatRepositoryFacetLabel } from '@/renderer/src/utils/formatRepositoryFacetLabel'
import {
  formatSourceNames,
  getRepositories,
} from '@/renderer/src/utils/formatSourceNames'
import { isGStackManagedForAgent } from '@/renderer/src/utils/gstackSkill'
import { pluralize } from '@/renderer/src/utils/pluralize'
import {
  LOCAL_SOURCE_LABEL,
  SOURCE_FILTER_MAX_VISIBLE_REPOS,
} from '@/shared/constants'
import type {
  AgentId,
  RepositoryId,
  Skill,
  SkillCount,
  SkillName,
  SymlinkInfo,
} from '@/shared/types'
import { isLinkedSourceSkill, toSkillCount } from '@/shared/types'

import {
  selectBookmarkItems,
  selectCategoryMemberNames,
} from './slices/bookmarkSlice'
import { selectProtectedNamesSet } from './slices/protectionSlice'
import {
  selectInFlightDeleteNames,
  selectInFlightUnlinkNames,
  selectSelectedSkillNames,
  selectSkillsError,
  selectSkillsItems,
} from './slices/skillsSlice'
import {
  getSourceKey,
  isSourceOrphanMode,
  selectExcludedSkillTypeFilters,
  selectSearchQuery,
  selectSelectedBookmarkName,
  selectSelectedAgentId,
  selectSelectedSources,
  selectSkillTypeFilter,
  selectSortOrder,
  selectSourceFilterMode,
} from './slices/uiSlice'
import type {
  BookmarkInstallStatus,
  ExcludableSkillTypeFilter,
  SkillTypeFilter,
  SourceFilterMode,
  SourceFilterSummary,
  SourceKey,
} from './slices/uiSlice'
import type { RootState } from './store'

export interface RepoFacetOption {
  source: RepositoryId
  count: SkillCount
}

/**
 * Detect whether one scanner slot belongs to the active agent list.
 * @param slot - Symlink slot emitted by the skill scanner.
 * @param selectedAgentId - Agent currently selected in the Installed view.
 * @returns True for occupied slots that should appear in that agent.
 * @example
 * isSelectedAgentSlot(skill.symlinks[0], 'cursor')
 */
function isSelectedAgentSlot(
  slot: SymlinkInfo,
  selectedAgentId: AgentId,
): boolean {
  return (
    slot.agentId === selectedAgentId &&
    (slot.status === 'valid' ||
      slot.status === 'broken' ||
      slot.status === 'inaccessible')
  )
}

/**
 * Check whether a skill belongs to one installed type for the selected agent.
 * Include and exclude filtering both call this helper so G-Stack, orphan, local,
 * and symlinked semantics cannot drift apart.
 * @param skill - Installed skill row from the scanner.
 * @param selectedAgentId - Active agent list owner; null means no agent type match.
 * @param skillTypeFilter - Positive type to test.
 * @returns True when the row matches the requested type for the selected agent.
 * @example
 * matchesSkillTypeFilter(skill, 'cursor', 'local')
 */
function matchesSkillTypeFilter(
  skill: Skill,
  selectedAgentId: AgentId | null,
  skillTypeFilter: SkillTypeFilter,
): boolean {
  /* v8 ignore next -- defensive: applyAgentAndTypeFilters returns early on null selectedAgentId — source view intercepts 'orphan' in its own branch and never reaches either matchesSkillTypeFilter call, so this guard is never hit via any selector */
  if (selectedAgentId === null) return false

  const hasSelectedAgentSlot = (slot: SymlinkInfo): boolean =>
    isSelectedAgentSlot(slot, selectedAgentId)

  return match(skillTypeFilter)
    .with('all', () => skill.symlinks.some(hasSelectedAgentSlot))
    .with('symlinked', () =>
      skill.symlinks.some(
        (slot) => hasSelectedAgentSlot(slot) && slot.isLocal === false,
      ),
    )
    .with('local', () =>
      skill.symlinks.some(
        (slot) => hasSelectedAgentSlot(slot) && slot.isLocal === true,
      ),
    )
    .with('gstack', () => isGStackManagedForAgent(skill, selectedAgentId))
    .with(
      'orphan',
      () =>
        skill.isOrphan === true && skill.symlinks.some(hasSelectedAgentSlot),
    )
    .with('unique', () => {
      // "Available to exactly one agent." Count slots the scanner marked usable:
      // status 'valid' covers both a working symlink and a present real folder
      // (see symlinkChecker), so a universal skill (many valid symlinks) and a
      // skill duplicated across agents (>=2 valid slots) are both excluded —
      // exactly the distinction from 'local'. The agentId equality below
      // intentionally subsumes the hasSelectedAgentSlot guard the sibling arms
      // use: if the lone valid slot belongs to the selected agent, the skill is
      // by definition in this agent's view, so a separate slot guard would be
      // redundant. Do not add one.
      const validSlots = skill.symlinks.filter(
        (slot) => slot.status === 'valid',
      )
      return (
        validSlots.length === 1 && validSlots[0].agentId === selectedAgentId
      )
    })
    .exhaustive()
}

/**
 * Apply the shared first-pass Installed population gate.
 * Source view returns source-directory skills; agent view returns the selected
 * include type minus any active excludes before repo/search/sort run.
 * @param skills - Raw skill scanner rows from Redux.
 * @param selectedAgentId - Active agent, or null for source view.
 * @param skillTypeFilter - Positive include mode.
 * @param excludedSkillTypeFilters - Negative type filters to subtract.
 * @returns Skills eligible for downstream repo/search/sort filters.
 * @example
 * applyAgentAndTypeFilters(skills, 'cursor', 'all', ['local'])
 */
function applyAgentAndTypeFilters(
  skills: Skill[],
  selectedAgentId: AgentId | null,
  skillTypeFilter: SkillTypeFilter,
  excludedSkillTypeFilters: ExcludableSkillTypeFilter[],
): Skill[] {
  // selectedAgentId is AgentId | null.
  return match(selectedAgentId)
    .with(null, () => {
      // Source view normally lists source-directory skills. The toolbar's Orphan
      // toggle flips the population to orphan rows instead — 'orphan' is
      // intercepted here because {@link matchesSkillTypeFilter} is agent-scoped
      // (it early-returns false for a null agent). Other persisted type filters
      // stay inert in source view.
      // isSourceOrphanMode() is boolean.
      return match(isSourceOrphanMode(selectedAgentId, skillTypeFilter))
        .with(true, () => skills.filter((skill) => skill.isOrphan))
        .with(false, () => skills.filter((skill) => skill.isSource))
        .exhaustive()
    })
    .with(P.nonNullable, (selectedAgentId) => {
      let result = skills.filter((skill) =>
        matchesSkillTypeFilter(skill, selectedAgentId, skillTypeFilter),
      )
      // excludedSkillTypeFilters is ExcludableSkillTypeFilter[].
      return match(excludedSkillTypeFilters)
        .with([], () => result)
        .with([P._, ...P.array()], () => {
          const excludedTypes = new Set<ExcludableSkillTypeFilter>(
            excludedSkillTypeFilters,
          )
          result = result.filter((skill) => {
            for (const excludedType of excludedTypes) {
              if (
                matchesSkillTypeFilter(skill, selectedAgentId, excludedType)
              ) {
                return false
              }
            }
            return true
          })
          return result
        })
        .exhaustive()
    })
    .exhaustive()
}

/**
 * Memoized agent/type-filtered population that the Installed row list, repo
 * facet, search suggestions, and hidden-Local count all start from, so they
 * share one pass instead of each re-running {@link applyAgentAndTypeFilters}.
 * @returns Skills surviving the agent view + skill-type include/exclude filters
 * @example
 * selectVisibleByAgentAndType(state) // => Skill[] before repo filter, search, and sort
 */
const selectVisibleByAgentAndType = createSelector(
  [
    selectSkillsItems,
    selectSelectedAgentId,
    selectSkillTypeFilter,
    selectExcludedSkillTypeFilters,
  ],
  applyAgentAndTypeFilters,
)

/**
 * Order sources for the repository menu and the search suggestions: repositories
 * A to Z, then `Local`, which is not a repository.
 * @example
 * ['Local', repositoryId('b/b'), repositoryId('a/a')].sort(compareSourceKeys) // => ['a/a', 'b/b', 'Local']
 */
function compareSourceKeys(a: SourceKey, b: SourceKey): number {
  if (a === LOCAL_SOURCE_LABEL) return 1
  if (b === LOCAL_SOURCE_LABEL) return -1
  return a.localeCompare(b)
}

/** The agent/type view narrowed to the active Installed category. */
const selectVisibleInCategory = createSelector(
  [
    selectVisibleByAgentAndType,
    (state: RootState) =>
      selectCategoryMemberNames(state, state.ui.installedCategoryFilter),
  ],
  (skills, included) =>
    // included is ReadonlySet<SkillName> | undefined.
    match(included)
      .with(P.nonNullable, (included) =>
        skills.filter(
          ({ name, title }) =>
            included.has(name) || (title !== undefined && included.has(title)),
        ),
      )
      .with(undefined, () => skills)
      .exhaustive(),
)

/**
 * Rows of the current view that match the search text, before the repository
 * filter and the sort. A single query matches the name, repository, or
 * description. The full {@link LOCAL_SOURCE_LABEL} keyword also finds skills
 * without a recorded repository.
 */
const selectSearchMatches = createSelector(
  [selectVisibleInCategory, selectSearchQuery],
  (skills, searchQuery) => {
    const query = searchQuery.trim().toLowerCase()
    if (!query) return skills
    return skills.filter(
      (skill) =>
        skill.name.toLowerCase().includes(query) ||
        skill.description.toLowerCase().includes(query) ||
        // Match the Local suggestion only when the whole label was entered.
        (skill.source
          ? skill.source.toLowerCase().includes(query)
          : query === LOCAL_SOURCE_LABEL.toLowerCase()),
    )
  },
)

/**
 * The one rule of the repository filter: does a source stay in the list?
 * Rows, hidden counts and search suggestions all call it, so they cannot disagree. With no ticks everything stays. Orphan mode (source view +
 * 'orphan' toggle) pauses the filter: orphans carry no repo provenance users
 * ticked, so it would zero the list. Ticks and mode stay in state and resume
 * on toggle-off.
 * @returns Predicate over a source key.
 * @example
 * selectIsSourceShown(state)('Local') // => false while Local is excluded
 */
const selectIsSourceShown = createSelector(
  [
    selectSelectedSources,
    selectSourceFilterMode,
    selectSelectedAgentId,
    selectSkillTypeFilter,
  ],
  (selectedSources, mode, selectedAgentId, skillTypeFilter) => {
    if (
      selectedSources.length === 0 ||
      isSourceOrphanMode(selectedAgentId, skillTypeFilter)
    ) {
      return (): boolean => true
    }
    const ticked = new Set(selectedSources)
    // mode is SourceFilterMode.
    return match(mode)
      .with(
        'include',
        () =>
          (source: SourceKey): boolean =>
            ticked.has(source),
      )
      .with(
        'exclude',
        () =>
          (source: SourceKey): boolean =>
            !ticked.has(source),
      )
      .exhaustive()
  },
)

/**
 * Installed rows after agent, type, category, search text and repository
 * filter, shared by List, Tree, counts and bulk selection. An exact name leads
 * the results in either sort direction.
 * @returns Filtered + sorted skills array
 * @example
 * const filteredSkills = useAppSelector(selectFilteredSkills)
 */
export const selectFilteredSkills = createSelector(
  [
    selectSearchMatches,
    selectIsSourceShown,
    selectSearchQuery,
    selectSortOrder,
  ],
  (matches, isSourceShown, searchQuery, sortOrder) => {
    const query = searchQuery.trim().toLowerCase()
    return matches
      .filter((skill) => isSourceShown(getSourceKey(skill)))
      .sort((a, b) => {
        // Give a directly named skill priority in both list and tree views.
        if (query) {
          const aExact = a.name.toLowerCase() === query
          const bExact = b.name.toLowerCase() === query
          if (aExact !== bExact) return aExact ? -1 : 1
        }
        const cmp = a.name.localeCompare(b.name)
        return sortOrder === 'asc' ? cmp : -cmp
      })
  },
)

/**
 * Count the rows that only the repository filter keeps out of the list. The
 * empty list announces it beside `Show it`, which turns that filter off and
 * brings back exactly this many rows.
 * @returns Hidden rows of the current agent, type, category and search text.
 * @example
 * useAppSelector(selectSourceHiddenMatchCount) // => 1 → "1 match is hidden by the repository filter"
 */
export const selectSourceHiddenMatchCount = createSelector(
  [selectSearchMatches, selectFilteredSkills],
  (matches, filteredSkills): number => matches.length - filteredSkills.length,
)

/**
 * Count visible Installed rows after every active Installed filter has run.
 * @returns Number of rows currently rendered by `SkillsList`.
 * @example
 * const count = useAppSelector(selectFilteredSkillCount) // => 24
 */
export const selectFilteredSkillCount = createSelector(
  [selectFilteredSkills],
  (filteredSkills): number => filteredSkills.length,
)

/**
 * Count orphan skill rows for the source-view Orphan toggle's label.
 * An orphan is a skill whose folder is gone while symlinks still lead to it ({@link Skill.isOrphan}); the count is row-level. It can
 * exceed {@link SymlinkCleanupPlan}'s `totals.orphanRecords`, which skips
 * orphans with zero cleanup-eligible broken slots.
 * @returns Number of orphan skills in the latest scan.
 * @example
 * const orphanCount = useAppSelector(selectOrphanCount) // => 3 → "Orphan (3)"
 */
export const selectOrphanCount = createSelector(
  [selectSkillsItems],
  (skills): SkillCount =>
    toSkillCount(skills.filter((skill) => skill.isOrphan).length),
)

/**
 * Exact repo choices for the Installed toolbar. It shares the agent/type gates
 * with `selectFilteredSkills`, but intentionally ignores the active repository
 * filter and text query so users can recover from an over-narrowed filter.
 * `Local` is not a repository; {@link selectSourceFilterViewModel} adds its row.
 * @returns Sorted source options with matching row counts.
 * @example
 * const repoOptions = useAppSelector(selectRepoFacetOptions)
 */
export const selectRepoFacetOptions = createSelector(
  [selectVisibleByAgentAndType],
  (visibleByAgentAndType): RepoFacetOption[] => {
    const sourceCounts = new Map<RepositoryId, SkillCount>()
    for (const skill of visibleByAgentAndType) {
      if (!skill.source) continue
      sourceCounts.set(
        skill.source,
        toSkillCount((sourceCounts.get(skill.source) ?? 0) + 1),
      )
    }
    return [...sourceCounts.entries()]
      .sort(([sourceA], [sourceB]) => sourceA.localeCompare(sourceB))
      .map(([source, count]) => ({ source, count }))
  },
)

/** Skills of the agent/type view with no recorded repository: the menu's `Local` row and the include filter's hidden-local hint. */
const selectVisibleLocalCount = createSelector(
  [selectVisibleByAgentAndType],
  (visibleSkills): SkillCount =>
    toSkillCount(
      visibleSkills.filter(
        (skill) => getSourceKey(skill) === LOCAL_SOURCE_LABEL,
      ).length,
    ),
)

/**
 * Repository suggestions for the Installed search field: every source with a
 * skill in the current agent, type and category view that contains the typed
 * query, and `Local` for skills with no recorded repository. Sources the
 * repository filter hides are left out, because picking one would find nothing.
 * @returns Case-insensitive matches, repos A→Z with {@link LOCAL_SOURCE_LABEL} last
 * @example
 * useAppSelector(selectRepoSearchSuggestions) // query "micro" => ['microsoft/azure-skills', 'microsoft/webwright']
 */
export const selectRepoSearchSuggestions = createSelector(
  [selectVisibleInCategory, selectIsSourceShown, selectSearchQuery],
  (visibleInCategory, isSourceShown, searchQuery): SourceKey[] => {
    // Same normalization as the row filter so a suggestion and its rows agree.
    const query = searchQuery.trim().toLowerCase()
    return [...new Set(visibleInCategory.map(getSourceKey))]
      .filter(
        (source) =>
          isSourceShown(source) && source.toLowerCase().includes(query),
      )
      .sort(compareSourceKeys)
  },
)

interface SourceFilterRow {
  source: SourceKey
  count: SkillCount
  /** True when this row is in `selectedSources` (drives the checkbox tick). */
  checked: boolean
}

/**
 * Everything the toolbar's repository filter UI needs, derived once so the
 * trigger, dropdown, pills, strip, hint, and bulk-confirm snapshot read from
 * one consistent shape (no per-component recomputation or drift).
 * - `selectedSources`: ticked sources (already pruned of dead ones at fetch
 *   time); drives pills, the trigger count, and checkbox ticks.
 * - `mode`: whether the ticked sources are the ones shown or the ones hidden.
 * - `summary`: ticked sources that still back ≥1 visible row, snapshotted into
 *   the bulk-confirm dialog so it states only scope the user can see. Null
 *   when the filter has nothing to say about the current view.
 * - `dropdownRows`: facet repos ∪ ticked repos, alpha-sorted, then `Local`; a
 *   ticked source narrowed to 0 rows by the type filter still renders (count
 *   0, checked) so the user can untick it. Empty → the menu's empty state.
 * - `triggerLabel` / `triggerAriaLabel`: compact button text, and the same text
 *   followed by the spelled scope for screen readers.
 * - `isSelectAllDisabled`: every facet repo already ticked, or exclude mode,
 *   where ticking all would hide them all.
 * - `localHiddenCount`: skills with no recorded repository that an include
 *   filter hides (drives the "N local skills hidden" hint); 0 otherwise.
 *   Ignores the search query and the category.
 * - `excludedCount`: rows of the current agent, type and category view that an
 *   exclude filter hides; 0 in include. Ignores the search query, so with an
 *   empty search box it is the number of rows that `Clear` brings back.
 */
export interface SourceFilterViewModel {
  selectedSources: SourceKey[]
  mode: SourceFilterMode
  summary: SourceFilterSummary | null
  dropdownRows: SourceFilterRow[]
  triggerLabel: string
  triggerAriaLabel: string
  isSelectAllDisabled: boolean
  localHiddenCount: SkillCount
  excludedCount: SkillCount
}

/**
 * Build the trigger's compact text (CSS truncates further).
 * `Local` is not a repository, so it is named beside the count, never in it.
 * @example
 * formatSourceFilterTriggerLabel([], 'exclude') // => 'All repos'
 * formatSourceFilterTriggerLabel([repositoryId('a/b'), 'Local'], 'include') // => '1 repo + Local'
 * formatSourceFilterTriggerLabel([repositoryId('a/b'), 'Local'], 'exclude') // => '2 excluded'
 */
function formatSourceFilterTriggerLabel(
  selectedSources: SourceKey[],
  mode: SourceFilterMode,
): string {
  // selectedSources is SourceKey[].
  return match(selectedSources)
    .with([], () => 'All repos')
    .with([P._, ...P.array()], () => {
      // mode is SourceFilterMode.
      return match(mode)
        .with('exclude', () => `${selectedSources.length} excluded`)
        .with('include', () => {
          const repositories = getRepositories(selectedSources)
          // repositories is RepositoryId[].
          return match(repositories)
            .with([], () => LOCAL_SOURCE_LABEL)
            .with([P._, ...P.array()], () => {
              const repositoryCount = `${repositories.length} ${pluralize(repositories.length, 'repo')}`
              if (repositories.length < selectedSources.length) {
                return `${repositoryCount} + ${LOCAL_SOURCE_LABEL}`
              }
              return repositories.length === 1
                ? formatRepositoryFacetLabel(repositories[0])
                : repositoryCount
            })
            .exhaustive()
        })
        .exhaustive()
    })
    .exhaustive()
}

/**
 * Spell out the scope for the aria-label of the repository filter trigger, naming up
 * to `SOURCE_FILTER_MAX_VISIBLE_REPOS` sources then summarizing the remainder
 * so screen-reader users hear the active scope without an unbounded list. The view
 * model puts the visible label before it.
 * @param selectedSources - The ticked sources.
 * @param mode - Whether the ticked sources are shown or hidden.
 * @returns
 * - `[]` → "Filter by source repository"
 * - Exclude → "Excluding skills from a and Local", or "... from 4 repos and Local"
 * - Include, only Local → "Filtering by skills with no recorded repository"
 * - Include, 1 repo → "Filtering by source repository owner/repo"
 * - Include, ≤cap → "Filtering by N source repositories: a, b, c"
 * - Include, >cap → "Filtering by N source repositories: a, b, c, and M more"
 * - Include, repos and Local → the text for the repos, then ", and Local"
 * @example
 * formatSourceFilterAriaLabel([], 'include') // => "Filter by source repository"
 */
function formatSourceFilterAriaLabel(
  selectedSources: SourceKey[],
  mode: SourceFilterMode,
): string {
  // selectedSources is SourceKey[].
  return match(selectedSources)
    .with([], () => 'Filter by source repository')
    .with([P._, ...P.array()], () => {
      // mode is SourceFilterMode.
      return match(mode)
        .with(
          'exclude',
          () => `Excluding skills from ${formatSourceNames(selectedSources)}`,
        )
        .with('include', () => {
          const repositories = getRepositories(selectedSources)
          // repositories is RepositoryId[].
          return match(repositories)
            .with([], () => 'Filtering by skills with no recorded repository')
            .with([P._, ...P.array()], () => {
              const localSuffix =
                repositories.length < selectedSources.length
                  ? `, and ${LOCAL_SOURCE_LABEL}`
                  : ''
              if (repositories.length === 1) {
                return `Filtering by source repository ${repositories[0]}${localSuffix}`
              }
              const spelled = repositories
                .slice(0, SOURCE_FILTER_MAX_VISIBLE_REPOS)
                .join(', ')
              const remainder =
                repositories.length - SOURCE_FILTER_MAX_VISIBLE_REPOS
              const remainderSuffix =
                remainder > 0 ? `, and ${remainder} more` : ''
              return `Filtering by ${repositories.length} source repositories: ${spelled}${remainderSuffix}${localSuffix}`
            })
            .exhaustive()
        })
        .exhaustive()
    })
    .exhaustive()
}

/**
 * Consolidated view-model for the Installed toolbar's repository filter. Folds
 * the ticks, the mode, the (agent/type-gated) facet options, and both hidden
 * counts into one memoized shape — see `SourceFilterViewModel` for field
 * semantics.
 * @returns SourceFilterViewModel
 * @example
 * const sourceFilter = useAppSelector(selectSourceFilterViewModel)
 * // sourceFilter.triggerLabel === '2 repos'
 */
export const selectSourceFilterViewModel = createSelector(
  [
    selectSelectedSources,
    selectSourceFilterMode,
    selectRepoFacetOptions,
    selectVisibleLocalCount,
    selectVisibleInCategory,
    selectIsSourceShown,
  ],
  (
    selectedSources,
    mode,
    facetOptions,
    localCount,
    visibleInCategory,
    isSourceShown,
  ): SourceFilterViewModel => {
    const countBySource = new Map<SourceKey, SkillCount>(
      facetOptions.map((option) => [option.source, option.count]),
    )
    if (localCount > 0) countBySource.set(LOCAL_SOURCE_LABEL, localCount)
    const selectedSet = new Set(selectedSources)

    // Dropdown render set = sources in view ∪ ticked sources. A source the user
    // ticked then narrowed to 0 rows via the type filter must still render
    // (checked) so they can untick it — otherwise the filter is stuck on.
    const dropdownRows: SourceFilterRow[] = [
      ...new Set([...countBySource.keys(), ...selectedSources]),
    ]
      .sort(compareSourceKeys)
      .map((source) => ({
        source,
        count: countBySource.get(source) ?? toSkillCount(0),
        checked: selectedSet.has(source),
      }))

    const isInclude = mode === 'include'
    const localHiddenCount =
      isInclude &&
      selectedSources.length > 0 &&
      !selectedSet.has(LOCAL_SOURCE_LABEL)
        ? localCount
        : toSkillCount(0)

    // Ticked sources that still back ≥1 row. Snapshotted into the bulk-confirm
    // dialog so it reflects only the scope the user can see.
    const sourcesInView = selectedSources.filter((source) =>
      countBySource.has(source),
    )
    const hasUnreadableSource = visibleInCategory.some(
      (skill) => skill.isSourceUnreadable && isSourceShown(getSourceKey(skill)),
    )
    // hasUnreadableSource is boolean.
    const caveat = match(hasUnreadableSource)
      .with(true, () => ({ hasUnreadableSource }))
      .with(false, () => ({}))
      .exhaustive()
    let summary: SourceFilterSummary | null = null
    if (isInclude && (sourcesInView.length > 0 || localHiddenCount > 0)) {
      summary = {
        mode: 'include',
        sources: sourcesInView,
        localHiddenCount,
        ...caveat,
      }
    } else
      // isInclude is boolean, sourcesInView is SourceKey[].
      match([isInclude, sourcesInView])
        .with([false, [P._, ...P.array()]], () => {
          summary = { mode: 'exclude', sources: sourcesInView, ...caveat }
        })
        .with([true, P._], [false, []], () => undefined)
        .exhaustive()
    // Zero in include, where the pills and the hidden-local hint speak instead.
    // isInclude is boolean.
    const excludedCount = match(isInclude)
      .with(true, () => 0)
      .with(
        false,
        () =>
          visibleInCategory.filter(
            (skill) => !isSourceShown(getSourceKey(skill)),
          ).length,
      )
      .exhaustive()

    const triggerLabel = formatSourceFilterTriggerLabel(selectedSources, mode)

    return {
      selectedSources,
      mode,
      summary,
      dropdownRows,
      triggerLabel,
      // Voice control finds the button by its visible text, so that comes first.
      triggerAriaLabel: `${triggerLabel}. ${formatSourceFilterAriaLabel(selectedSources, mode)}`,
      isSelectAllDisabled:
        !isInclude ||
        facetOptions.every((option) => selectedSet.has(option.source)),
      localHiddenCount,
      excludedCount: toSkillCount(excludedCount),
    }
  },
)

/**
 * Index the scanner's occupied skill names for bookmarks. A skill that shows its folder
 * name is found by that name too, because v0.43.1 and older saved bookmarks under it.
 * A dangling agent link alone does not establish an installation.
 * @example selectInstalledSkillsByName(state).get(bookmark.name)
 */
const selectInstalledSkillsByName = createSelector(
  [selectSkillsItems],
  (skills) =>
    new Map(
      skills
        .filter((skill) => !skill.isOrphan)
        .flatMap((skill) => [
          [skill.name, skill],
          [skill.title ?? skill.name, skill],
        ]),
    ),
)

/**
 * Compare a bookmark's repository with the local skill occupying the same name.
 * A repository-less bookmark matches only a local skill that has none either.
 * @example getBookmarkInstallStatus(bookmark.repo, selectInstalledSkillsByName(state).get(bookmark.name))
 */
function getBookmarkInstallStatus(
  repo: RepositoryId | '',
  local: Skill | undefined,
): BookmarkInstallStatus {
  // local is Skill | undefined.
  return match(local)
    .returnType<BookmarkInstallStatus>()
    .with(undefined, () => 'not-installed')
    .with(P.nonNullable, (local) => {
      // Neither side names a repository, so the bookmark was made from this skill.
      if (repo === '' && !local.source) return 'installed'
      // With one side missing, a shared name does not prove a shared source.
      if (repo === '' || !local.source) return 'unknown-source'
      // GitHub owner/repo identifiers are case-insensitive, including older lock records.
      return local.source.toLowerCase() === repo.toLowerCase()
        ? 'installed'
        : 'different-source'
    })
    .exhaustive()
}

/** Attach the latest scan's install status to every saved bookmark.
 * @example const bookmarks = useAppSelector(selectBookmarksWithInstallStatus)
 */
export const selectBookmarksWithInstallStatus = createSelector(
  [selectBookmarkItems, selectInstalledSkillsByName],
  (bookmarks, installedByName) =>
    bookmarks.map((bookmark) => ({
      ...bookmark,
      installStatus: getBookmarkInstallStatus(
        bookmark.repo,
        installedByName.get(bookmark.name),
      ),
    })),
)

/** Resolve the current detail directly from the saved bookmark and latest scan. */
export const selectSelectedBookmarkForDetail = createSelector(
  [selectSelectedBookmarkName, selectBookmarksWithInstallStatus],
  (name, bookmarks) =>
    bookmarks.find((bookmark) => bookmark.name === name) ?? null,
)

export const selectSidebarBookmarks = createSelector(
  [
    selectBookmarksWithInstallStatus,
    (state: RootState) =>
      selectCategoryMemberNames(state, state.ui.sidebarCategoryFilter),
  ],
  (bookmarks, included) =>
    // included is ReadonlySet<SkillName> | undefined.
    match(included)
      .with(P.nonNullable, (included) =>
        bookmarks.filter((bookmark) => included.has(bookmark.name)),
      )
      .with(undefined, () => bookmarks)
      .exhaustive(),
)

/**
 * Ordered array of skill names the user can currently see (after filter + sort).
 * Used as the span order for a shift-click range and for the hidden-selection count.
 * @returns SkillName[] in display order
 * @example
 * // Selection range between two user-clicked rows:
 * const visibleNames = useAppSelector(selectVisibleSkillNames)
 * dispatch(selectRange(computeRangeSelection(anchor, target, visibleNames, eligibleNamesSet)))
 */
export const selectVisibleSkillNames = createSelector(
  [selectFilteredSkills],
  (filteredSkills): SkillName[] => filteredSkills.map((skill) => skill.name),
)

/**
 * Detect whether a visible agent-view row can use the reviewed bulk Unlink path.
 * Rows failing this predicate explain themselves via
 * {@link getBulkIneligibilityReason} — keep the guard order in sync.
 * @param skill - Visible skill row.
 * @param selectedAgentId - Active agent filter; null means global delete flow.
 * @param protectedNames - Skill names that Protect guards.
 * @returns True when bulk action can safely include this row.
 * @example
 * isBulkSelectableSkill(validSkill, 'cursor', new Set()) // => true
 */
function isBulkSelectableSkill(
  skill: Skill,
  selectedAgentId: AgentId | null,
  protectedNames: ReadonlySet<SkillName>,
): boolean {
  // isLinkedSourceSkill(skill) is boolean.
  return match(isLinkedSourceSkill(skill))
    .with(true, () => false)
    .with(false, () => {
      // selectedAgentId is AgentId | null.
      return match(selectedAgentId)
        .with(null, () => true)
        .with(P.nonNullable, (selectedAgentId) => {
          if (protectedNames.has(skill.name)) return false

          return skill.symlinks.some(
            (symlink) =>
              symlink.agentId === selectedAgentId &&
              symlink.status === 'valid' &&
              !symlink.isLocal,
          )
        })
        .exhaustive()
    })
    .exhaustive()
}

/**
 * Ordered visible names that can safely flow through the current bulk action.
 * Agent-view local/broken/inaccessible rows stay visible but are excluded
 * because reviewed bulk Unlink only removes symlink slots. Empty while the
 * skills list shows a load error: {@link SkillsList} then draws only the error text,
 * so the header checkbox, ⌘A and ⇧-click must not reach rows that are not drawn.
 * @returns
 * - Skill names eligible for Select all, Shift range, and primary action
 * - `[]` while `skills.error` is set
 * @example
 * const names = useAppSelector(selectBulkSelectableVisibleSkillNames)
 */
export const selectBulkSelectableVisibleSkillNames = createSelector(
  [
    selectFilteredSkills,
    selectSkillsItems,
    selectSelectedAgentId,
    selectProtectedNamesSet,
    selectSkillsError,
  ],
  (
    filteredSkills,
    allSkills,
    selectedAgentId,
    protectedNames,
    skillsError,
  ): SkillName[] => {
    // The error screen hides every row; ambiguous names cannot identify one mutation target.
    // skillsError is string | null.
    return match(skillsError)
      .with(P.nonNullable, () => [])
      .with(null, () => {
        const counts = new Map<SkillName, number>()
        for (const skill of allSkills)
          counts.set(skill.name, (counts.get(skill.name) ?? 0) + 1)
        return filteredSkills
          .filter(
            (skill) =>
              counts.get(skill.name) === 1 &&
              isBulkSelectableSkill(skill, selectedAgentId, protectedNames),
          )
          .map((skill) => skill.name)
      })
      .exhaustive()
  },
)

/**
 * Count of items currently ticked in `selectedSkillNames`. Separate from
 * `selectedSkillNames.length` at callsites so components can subscribe to the
 * scalar without re-rendering on any selection mutation (the list header
 * shows "3 selected" — it only needs the count).
 * @returns number — total ticked names (NOT intersected with visible list)
 * @example
 * const count = useAppSelector(selectSelectedCount) // 3
 */
export const selectSelectedCount = createSelector(
  [selectSelectedSkillNames],
  (selectedNames): number => selectedNames.length,
)

/**
 * Intersection of `selectedSkillNames` with the currently visible (filtered)
 * list. A user can tick 10 items, then narrow the list to 3 via search — the
 * list header's "Delete" button should operate on the visible-and-selected subset
 * (the 3 visible ones), not on the full 10-item selection.
 * @returns SkillName[] that are both ticked AND visible, preserving visible order.
 * @example
 * // selectedSkillNames = ['task', 'theme', 'browser']
 * // visible after search = ['task', 'browser']
 * // => ['task', 'browser']
 */
export const selectSelectedVisibleNames = createSelector(
  [selectSelectedSkillNames, selectBulkSelectableVisibleSkillNames],
  (selectedNames, visibleNames): SkillName[] => {
    const selectedSet = new Set(selectedNames)
    return visibleNames.filter((name) => selectedSet.has(name))
  },
)

/**
 * Count of selected-and-visible names — what the list header's action buttons
 * should advertise. Separates the scalar from the array so a header
 * subscribing only to the count does not re-render on in-flight array changes.
 * @returns number
 */
export const selectSelectedVisibleCount = createSelector(
  [selectSelectedVisibleNames],
  (visibleSelected): number => visibleSelected.length,
)

/**
 * The hidden-selected count shown in the list header as a badge ("+2 hidden by
 * filter") so the user realizes they have out-of-view selections. Visible
 * but ineligible rows are counted separately by `selectVisibleIneligibleSelectedCount`.
 * @returns number — selected names that are NOT in the visible list, or `0`
 *   while `skills.error` is set
 */
export const selectHiddenSelectedCount = createSelector(
  [selectSelectedSkillNames, selectVisibleSkillNames, selectSkillsError],
  (selectedNames, visibleNames, skillsError): number => {
    // While the error screen replaces the rows, the header must not count
    // invisible ticks as "hidden by filter" — the list is not drawn at all.
    // skillsError is string | null.
    return match(skillsError)
      .with(P.nonNullable, () => 0)
      .with(null, () => {
        const visibleSet = new Set(visibleNames)
        let hidden = 0
        for (const name of selectedNames) {
          if (!visibleSet.has(name)) hidden += 1
        }
        return hidden
      })
      .exhaustive()
  },
)

/**
 * Count selected rows that are visible but excluded from the current bulk action.
 * @returns number — visible selected rows that cannot use Delete/Unlink
 *   safely, or `0` while `skills.error` is set
 * @example
 * // broken agent-view row selected on screen => 1 not eligible
 */
export const selectVisibleIneligibleSelectedCount = createSelector(
  [
    selectSelectedSkillNames,
    selectVisibleSkillNames,
    selectBulkSelectableVisibleSkillNames,
    selectSkillsError,
  ],
  (selectedNames, visibleNames, eligibleVisibleNames, skillsError): number => {
    // While the error screen replaces the rows, every ticked name would
    // count as "not eligible" (selectBulkSelectableVisibleSkillNames is [])
    // — suppress the indicator instead of mislabeling an undrawn list.
    // skillsError is string | null.
    return match(skillsError)
      .with(P.nonNullable, () => 0)
      .with(null, () => {
        const selectedSet = new Set(selectedNames)
        const eligibleSet = new Set(eligibleVisibleNames)
        let visibleIneligible = 0
        for (const name of visibleNames) {
          if (selectedSet.has(name) && !eligibleSet.has(name)) {
            visibleIneligible += 1
          }
        }
        return visibleIneligible
      })
      .exhaustive()
  },
)

// Shared empty Set sentinel — returned by `selectAnyInFlightRemovalSet` when
// no bulk delete is in flight, avoiding an allocation on every idle render.
const EMPTY_SKILL_NAME_SET: ReadonlySet<SkillName> = new Set()

/**
 * Set of skill names currently in flight for a bulk delete or unlink.
 * SkillItem subscribes to fade rows that the user just dispatched a removal
 * on — unlinking rows fade the same way deleting rows do. Kept as a memoized
 * Set so per-row `.has(name)` lookups stay O(1) without each row rebuilding
 * the Set every render.
 * @returns ReadonlySet<SkillName>
 * @example
 * const inFlight = useAppSelector(selectAnyInFlightRemovalSet)
 * const isFading = inFlight.has(skill.name)
 */
export const selectAnyInFlightRemovalSet = createSelector(
  [selectInFlightDeleteNames, selectInFlightUnlinkNames],
  (deleteNames, unlinkNames): ReadonlySet<SkillName> => {
    // deleteNames is SkillName[], unlinkNames is SkillName[].
    return match([deleteNames, unlinkNames])
      .with([[], []], () => EMPTY_SKILL_NAME_SET)
      .with(
        [[P._, ...P.array()], P._],
        [[], [P._, ...P.array()]],
        () => new Set<SkillName>([...deleteNames, ...unlinkNames]),
      )
      .exhaustive()
  },
)

/**
 * Memoized Set wrapper around `selectedSkillNames` — used by the checkbox in
 * SkillItem to determine its ticked state without scanning the array per row.
 * @returns ReadonlySet<SkillName>
 */
export const selectSelectedSkillNamesSet = createSelector(
  [selectSelectedSkillNames],
  (names): ReadonlySet<SkillName> => new Set(names),
)

/**
 * The full `Skill` objects for the ticked names that are ALSO currently visible
 * (pass the active search/repo filter). Mirrors `selectSelectedVisibleNames`
 * used by bulk delete/unlink, so bulk copy honors the list header's "+K hidden by
 * filter — will not be affected" promise instead of silently copying hidden
 * selections. Any ticked name with no live skill (removed by a concurrent
 * refresh) is dropped too. Feeds the bulk copy modal, which needs each skill's
 * `path` as the copy source — orphan rows are excluded because their `path`
 * is a dead agent-side symlink (`scanOrphanSymlinks` sets `path: linkPath`),
 * so copying one would replicate a dangling link into every target agent.
 * @returns Skill[] in `items` order, restricted to the visible-and-selected set
 */
export const selectSelectedVisibleSkillObjects = createSelector(
  [selectSkillsItems, selectSelectedVisibleNames],
  (items, visibleSelectedNames): Skill[] => {
    const visibleSelectedSet = new Set(visibleSelectedNames)
    return items.filter(
      (skill) => visibleSelectedSet.has(skill.name) && !skill.isOrphan,
    )
  },
)
