import { match, P } from 'ts-pattern'

import type {
  ExcludableSkillTypeFilter,
  SkillTypeFilter,
} from '@/renderer/src/redux/slices/uiSlice'
import { isSourceOrphanMode } from '@/renderer/src/redux/slices/uiSlice'
import { ENGLISH_LIST_FORMAT } from '@/renderer/src/utils/formatSourceNames'
import type { SkillCount, AgentId } from '@/shared/types'

interface EmptyMessageContext {
  searchQuery: string
  selectedAgentId: AgentId | null
  skillTypeFilter: SkillTypeFilter
  excludedSkillTypeFilters?: ExcludableSkillTypeFilter[]
}

const SKILL_TYPE_FILTER_LABELS = {
  all: 'all',
  symlinked: 'symlinked',
  local: 'local',
  gstack: 'G-Stack',
  orphan: 'orphan',
  unique: 'unique',
} as const satisfies Record<SkillTypeFilter, string>

/**
 * Gate for the source-view Orphan toggle in the Installed toolbar.
 * The toggle exists only in source view (no agent selected) and only while
 * at least one orphan row exists — a normally-empty population gets no
 * permanent toolbar chrome. Callers: {@link MainContent}'s
 * {@link InstalledToolbar}. While the toggle is active, the
 * `marked as orphaned` FilterPill keeps a labeled exit even if cleanup drops
 * the count to zero and this predicate turns false.
 * @param selectedAgentId - The selected agent, or `null` for source view.
 * @param orphanCount - Orphan rows in the latest scan ({@link selectOrphanCount}).
 * @returns True when the toolbar should render the Orphan toggle.
 * @example
 * shouldShowOrphanToggle(null, 3) // => true  (source view, orphans exist)
 * shouldShowOrphanToggle('cursor', 3) // => false (agent view)
 */
export function shouldShowOrphanToggle(
  selectedAgentId: AgentId | null,
  orphanCount: SkillCount,
): boolean {
  return selectedAgentId === null && orphanCount > 0
}

/**
 * Join active exclude labels in compact English for empty-state copy.
 * @param excludedSkillTypeFilters - Excluded type filters in UI state order.
 * @returns Human-readable label list, e.g. `"local and G-Stack"`.
 * @example
 * formatExcludedSkillTypeFilters(['local', 'gstack'])
 * // => "local and G-Stack"
 */
function formatExcludedSkillTypeFilters(
  excludedSkillTypeFilters: ExcludableSkillTypeFilter[],
): string {
  // The wider map covers every excludable key by construction:
  // `ExcludableSkillTypeFilter = Exclude<SkillTypeFilter, 'all'>` and the map
  // above `satisfies Record<SkillTypeFilter, string>`.
  const labels = excludedSkillTypeFilters.map(
    (filter) => SKILL_TYPE_FILTER_LABELS[filter],
  )
  return ENGLISH_LIST_FORMAT.format(labels)
}

/**
 * Add exclude context to an empty-state sentence only when an exclude is active.
 * @param message - Base empty-state sentence chosen by the priority ladder.
 * @param excludedSkillTypeFilters - Active exclude filters.
 * @returns Sentence with optional `" while excluding ..."` suffix.
 * @example
 * withExcludeContext('No skills for this agent', ['local'])
 * // => "No skills for this agent while excluding local"
 */
function withExcludeContext(
  message: string,
  excludedSkillTypeFilters: ExcludableSkillTypeFilter[],
): string {
  // excludedSkillTypeFilters is ExcludableSkillTypeFilter[].
  return match(excludedSkillTypeFilters)
    .with([], () => message)
    .with(
      [P._, ...P.array()],
      () =>
        `${message} while excluding ${formatExcludedSkillTypeFilters(
          excludedSkillTypeFilters,
        )}`,
    )
    .exhaustive()
}

/**
 * Compute the empty-state message for SkillsList based on which filters are
 * currently narrowing the result: search query, selected agent and skill-type
 * pill. When the intersection produces zero rows, the user needs a message
 * that names the *last action* they took, not a catch-all "no skills match
 * your filter."
 *
 * The repository filter has no arm here. When it is what hides the rows,
 * {@link SkillsList} offers `Show it` before it asks for this message, so a
 * message from here never blames that filter.
 *
 * Priority order — search > source-orphan-mode > (agent + type) > agent >
 * fallback — mirrors the user's mental model: "I just typed in the search box
 * → the search is what hid my rows."
 *
 * Why ts-pattern: the `match().with().otherwise()` chain forces the priority
 * order to be data-shaped (top-down), not nesting-shaped (deeply ternaried).
 * Adding a new filter axis means inserting one `.with(...)` line in the
 * right slot, not unfurling an N+1 deep ternary.
 *
 * @param ctx - Snapshot of the active filter values from Redux.
 * @returns
 * - When `searchQuery` is non-empty: `"No skills match your search"`
 * - When the source-view Orphan toggle is active: `"No orphaned skills"`
 * - When `selectedAgentId` is set AND `skillTypeFilter !== 'all'`:
 *   `"No <symlinked|local|G-Stack|orphan|unique> skills for this agent"`
 * - When only `selectedAgentId` is set: that it has no skills yet, and how to link some
 * - Otherwise: `"No skills match your filter"`
 * Active excludes append `" while excluding <types>"` to whichever arm wins —
 * agent view only; excludes never apply in source view so the suffix would lie.
 *
 * @example
 * getEmptyListMessage({
 *   searchQuery: '',
 *   selectedAgentId: 'cursor',
 *   skillTypeFilter: 'local',
 *   excludedSkillTypeFilters: ['gstack'],
 * })
 * // => "No local skills for this agent while excluding G-Stack"
 */
export function getEmptyListMessage(ctx: EmptyMessageContext): string {
  const baseMessage = match({
    hasSearchQuery: ctx.searchQuery.length > 0,
    hasSelectedAgent: ctx.selectedAgentId !== null,
    hasTypeNarrow: ctx.skillTypeFilter !== 'all',
    hasExcludes: (ctx.excludedSkillTypeFilters ?? []).length > 0,
    // Distinct from hasTypeNarrow because a persisted agent filter ('local',
    // 'unique', ...) is inert in source view and must not claim an orphan
    // empty state.
    sourceOrphanMode: isSourceOrphanMode(
      ctx.selectedAgentId,
      ctx.skillTypeFilter,
    ),
  })
    .with({ hasSearchQuery: true }, () => 'No skills match your search')
    .with({ sourceOrphanMode: true }, () => 'No orphaned skills')
    .with(
      { hasSelectedAgent: true, hasTypeNarrow: true },
      () =>
        `No ${SKILL_TYPE_FILTER_LABELS[ctx.skillTypeFilter]} skills for this agent`,
    )
    // The excludes may hide skills the agent does have, so claim nothing more.
    .with(
      { hasSelectedAgent: true, hasExcludes: true },
      () => 'No skills for this agent',
    )
    .with(
      { hasSelectedAgent: true },
      () =>
        // Not "this agent has no skills": some agents read ~/.agents/skills too.
        'No skills in the folder of this agent. You can link the ones in ~/.agents/skills to it.',
    )
    .with({ hasSelectedAgent: false }, () => 'No skills match your filter')
    .exhaustive()

  // Excludes only apply in agent view — never append the suffix in source
  // view, where a persisted exclude is inert and the claim would be false.
  // ctx.selectedAgentId is AgentId | null.
  return match(ctx.selectedAgentId)
    .with(P.nonNullable, () =>
      withExcludeContext(baseMessage, ctx.excludedSkillTypeFilters ?? []),
    )
    .with(null, () => baseMessage)
    .exhaustive()
}
