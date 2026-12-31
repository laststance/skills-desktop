import { describe, expect, test } from 'vitest'

import type {
  ExcludableSkillTypeFilter,
  SkillTypeFilter,
  SourceFilterMode,
  SourceKey,
} from '@/renderer/src/redux/slices/uiSlice'
import { createProtectionStatus } from '@/renderer/src/test-utils/protection'
import {
  toBookmarkCategoryId,
  repositoryId,
  toAbsolutePath,
  toFileSizeBytes,
  toHttpUrl,
  toIsoTimestamp,
  toSkillName,
  toSymlinkCount,
  toUnixTimestampMs,
} from '@/shared/types'
import type {
  AgentId,
  BookmarkedSkill,
  Skill,
  SkillName,
  SymlinkInfo,
} from '@/shared/types'

import { STARTER_CATEGORIES } from './bookmarkCategories'
import {
  selectAnyInFlightRemovalSet,
  selectBookmarksWithInstallStatus,
  selectBulkSelectableVisibleSkillNames,
  selectFilteredSkills,
  selectFilteredSkillCount,
  selectSidebarBookmarks,
  selectHiddenSelectedCount,
  selectOrphanCount,
  selectRepoFacetOptions,
  selectRepoSearchSuggestions,
  selectSelectedCount,
  selectSelectedSkillNamesSet,
  selectSelectedVisibleSkillObjects,
  selectSelectedVisibleCount,
  selectSelectedVisibleNames,
  selectSourceFilterViewModel,
  selectSourceHiddenMatchCount,
  selectVisibleIneligibleSelectedCount,
  selectVisibleSkillNames,
} from './selectors'

/** Helper to build a minimal RootState for selector testing */
function buildState(overrides: {
  skills?: Skill[]
  searchQuery?: string
  selectedAgentId?: AgentId | null
  selectedSources?: SourceKey[]
  sourceFilterMode?: SourceFilterMode
  sortOrder?: 'asc' | 'desc'
  skillTypeFilter?: SkillTypeFilter
  excludedSkillTypeFilters?: ExcludableSkillTypeFilter[]
  installedCategoryFilter?: string
  sidebarCategoryFilter?: string
  bookmarks?: BookmarkedSkill[]
  selectedSkillNames?: SkillName[]
  inFlightDeleteNames?: SkillName[]
  inFlightUnlinkNames?: SkillName[]
  protectedSkillNames?: SkillName[]
  skillsError?: string | null
}) {
  return {
    skills: {
      items: overrides.skills ?? [],
      selectedSkill: null,
      loading: false,
      error: overrides.skillsError ?? null,
      skillToUnlink: null,
      unlinking: false,
      skillToAddSymlinks: null,
      selectedAddAgentIds: [],
      addingSymlinks: false,
      skillToCopy: null,
      selectedCopyAgentIds: [],
      copying: false,
      // v2.4 bulk-select state
      selectedSkillNames: overrides.selectedSkillNames ?? [],
      selectionAnchor: null,
      inFlightDeleteNames: overrides.inFlightDeleteNames ?? [],
      inFlightUnlinkNames: overrides.inFlightUnlinkNames ?? [],
      bulkDeleting: false,
      bulkUnlinking: false,
      bulkCopying: false,
      bulkCopyModalOpen: false,
      bulkProgress: null,
    },
    ui: {
      searchQuery: overrides.searchQuery ?? '',
      selectedSources: overrides.selectedSources ?? [],
      sourceFilterMode: overrides.sourceFilterMode ?? 'include',
      sourceStats: null,
      isRefreshing: false,
      selectedAgentId: overrides.selectedAgentId ?? null,
      sortOrder: overrides.sortOrder ?? 'asc',
      skillTypeFilter: overrides.skillTypeFilter ?? 'all',
      excludedSkillTypeFilters: overrides.excludedSkillTypeFilters ?? [],
      isSyncing: false,
      syncPreview: null,
      syncResult: null,
      error: null,
      selectedBookmarkForDetail: null,
      installedCategoryFilter: overrides.installedCategoryFilter ?? 'all',
      sidebarCategoryFilter: overrides.sidebarCategoryFilter ?? 'all',
      undoToast: null,
    },
    // Other slices needed for RootState shape
    agents: {
      items: [],
      loading: false,
      error: null,
      agentToDelete: null,
      deleting: false,
    },
    update: {
      status: 'idle' as const,
      version: null,
      releaseNotes: null,
      progress: 0,
      error: null,
      dismissed: false,
    },
    theme: {
      hue: 0,
      chroma: 0,
      mode: 'dark' as const,
      preset: 'neutral-dark' as const,
    },
    bookmarks: {
      items: overrides.bookmarks ?? [],
      categories: STARTER_CATEGORIES,
    },
    protect: { items: [] },
    protection: {
      records: (overrides.skills ?? [])
        .filter(({ name }) => overrides.protectedSkillNames?.includes(name))
        .map((skill) => createProtectionStatus(skill)),
      unreadableRecords: [],
      dialogTarget: null,
      upgradeItems: [],
    },
  }
}

/**
 * @param isLocal - false = symlinked source skill (default), true = agent-local-only
 *   folder. `isLocal=true` implies the skill exists only under `~/.<agent>/skills/`,
 *   never inside SOURCE_DIR, so `isSource` is forced to `false`.
 * @param source - Optional repo slug (`"owner/repo"`); when provided, sets
 *   both `source` and `sourceUrl` on the skill so search and filter tests can assert
 *   on a real value. Omitted by default to mimic the most common state where
 *   skills lack source metadata.
 * @param status - Agent symlink status for bulk-action eligibility tests.
 */
const makeSkill = (
  name: string,
  agentId: AgentId,
  isLocal = false,
  source?: string,
  status: SymlinkInfo['status'] = 'valid',
): Skill => ({
  name: toSkillName(name),
  description: `${name} skill`,
  path: toAbsolutePath(
    isLocal
      ? `/home/user/.${agentId}/skills/${name}`
      : `/home/user/.agents/skills/${name}`,
  ),
  symlinkCount: toSymlinkCount(isLocal || status === 'missing' ? 0 : 1),
  symlinks: [
    {
      agentId: agentId,
      agentName: agentId as SymlinkInfo['agentName'],
      linkPath: toAbsolutePath(`/home/user/.${agentId}/skills/${name}`),
      targetPath: toAbsolutePath(
        isLocal
          ? `/home/user/.${agentId}/skills/${name}`
          : `/home/user/.agents/skills/${name}`,
      ),
      status,
      isLocal,
    },
  ],
  isSource: !isLocal,
  isOrphan: false,
  ...(source
    ? {
        source: repositoryId(source),
        sourceUrl: toHttpUrl(`https://github.com/${source}.git`),
      }
    : {}),
})

/**
 * Build a skill spanning several agent slots — `makeSkill` only models one
 * agent, but the `'unique'` filter is about availability ACROSS agents, so
 * these tests need multi-slot skills. Each slot defaults to a valid symlink.
 * @param name - Skill name; also seeds the per-slot link/target paths.
 * @param slots - Per-agent slot specs (status defaults to `'valid'`, isLocal to false).
 * @param options.isOrphan - Mark the skill orphan (and non-source) to mirror scanner output.
 * @returns A `Skill` with one `symlinks` entry per slot; `symlinkCount` counts valid non-local slots; `isSource` is `true` unless `isOrphan`.
 * @example
 * makeMultiSlotSkill('u', [{ agentId: 'cursor' }, { agentId: 'codex' }]) // 2 valid slots
 */
const makeMultiSlotSkill = (
  name: string,
  slots: {
    agentId: AgentId
    isLocal?: boolean
    status?: SymlinkInfo['status']
  }[],
  options: { isOrphan?: boolean } = {},
): Skill => {
  const symlinks: SymlinkInfo[] = slots.map((slot) => {
    const isLocal = slot.isLocal ?? false
    return {
      agentId: slot.agentId,
      agentName: slot.agentId as SymlinkInfo['agentName'],
      linkPath: toAbsolutePath(`/home/user/.${slot.agentId}/skills/${name}`),
      targetPath: toAbsolutePath(
        isLocal
          ? `/home/user/.${slot.agentId}/skills/${name}`
          : `/home/user/.agents/skills/${name}`,
      ),
      status: slot.status ?? 'valid',
      isLocal,
    }
  })
  return {
    name: toSkillName(name),
    description: `${name} skill`,
    path: toAbsolutePath(`/home/user/.agents/skills/${name}`),
    symlinkCount: toSymlinkCount(
      symlinks.filter((s) => s.status === 'valid' && !s.isLocal).length,
    ),
    symlinks,
    isSource: !options.isOrphan,
    isOrphan: options.isOrphan ?? false,
  }
}

describe('selectFilteredSkillCount', () => {
  test('counts the visible Installed rows that survived the active filters', () => {
    // Arrange — two unfiltered source skills, both visible
    const skills = [
      makeSkill('task', 'claude-code'),
      makeSkill('browse', 'cursor'),
    ]
    const state = buildState({ skills })

    // Act
    const visibleRowCount = selectFilteredSkillCount(state as never)

    // Assert
    expect(visibleRowCount).toBe(2)
  })

  test('drops the count to zero when the search query matches no visible row', () => {
    // Arrange — query that matches none of the source skills
    const skills = [
      makeSkill('task', 'claude-code'),
      makeSkill('browse', 'cursor'),
    ]
    const state = buildState({ skills, searchQuery: 'nonexistent' })

    // Act
    const visibleRowCount = selectFilteredSkillCount(state as never)

    // Assert
    expect(visibleRowCount).toBe(0)
  })
})

describe('selectFilteredSkills', () => {
  test('shows every source-dir skill in the SourceCard view when no agent is selected', () => {
    // Arrange
    const skills = [
      makeSkill('task', 'claude-code'),
      makeSkill('browse', 'cursor'),
    ]
    const state = buildState({ skills })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result).toHaveLength(2)
  })

  test('hides agent-local-only skills from the SourceCard view (no agent selected)', () => {
    // Arrange — regression: clicking the SourceCard ("~/.agents/skills") used
    // to leak every claude-/cursor-local skill into the list because the
    // selector skipped filtering when selectedAgentId was null. Source-only
    // filter keeps the SourceCard view consistent with its label.
    const skills = [
      makeSkill('task', 'claude-code'), // source skill
      makeSkill('local-only', 'claude-code', true), // agent-local
    ]
    const state = buildState({ skills })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((s) => s.name)).toEqual(['task'])
  })

  test('narrows the list to skills whose name matches the search query', () => {
    // Arrange
    const skills = [
      makeSkill('task', 'claude-code'),
      makeSkill('browse', 'cursor'),
    ]
    const state = buildState({ skills, searchQuery: 'task' })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('task')
  })

  test.each([
    ['asc', ['triage', 'alpha', 'beta', 'triage-docs']],
    ['desc', ['triage', 'triage-docs', 'beta', 'alpha']],
  ] as const)(
    'shows an exact name before repository, description, and partial-name matches in %s order',
    (sortOrder, expected) => {
      // Arrange
      const skills = [
        makeSkill('alpha', 'cursor', false, 'field-labs/triage'),
        {
          ...makeSkill('beta', 'cursor'),
          description: 'Incident triage workflows',
        },
        makeSkill('unrelated', 'cursor'),
        makeSkill('triage-docs', 'cursor'),
        makeSkill('triage', 'cursor', false, 'triage/tools'),
      ]
      const state = buildState({ skills, sortOrder, searchQuery: '  TRIAGE  ' })

      // Act
      const rows = selectFilteredSkills(state as never)

      // Assert
      expect(rows.map((row) => row.name)).toEqual(expected)
    },
  )

  test('matches the search query case-insensitively', () => {
    // Arrange
    const skills = [makeSkill('Task', 'claude-code')]
    const state = buildState({ skills, searchQuery: 'TASK' })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result).toHaveLength(1)
  })

  test('narrows the list to skills linked into the selected agent', () => {
    // Arrange
    const skills = [
      makeSkill('task', 'claude-code'),
      makeSkill('browse', 'cursor'),
    ]
    const state = buildState({ skills, selectedAgentId: 'cursor' })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('browse')
  })

  test('intersects the agent filter with the search query', () => {
    // Arrange
    const skills = [
      makeSkill('task', 'claude-code'),
      makeSkill('browse', 'cursor'),
      makeSkill('code-review', 'cursor'),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      searchQuery: 'browse',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('browse')
  })

  test('surfaces broken (orphan) symlinks for agent filter so user can clean them up', () => {
    // An orphan: source dir vanished, but cursor still has a dangling symlink
    // pointing at where the source used to live. The per-agent view must
    // surface this row so the right-click "Cleanup missing skills…" flow
    // has something to act on. Hiding it would silently strand the orphan
    // symlink in the agent dir.
    // Arrange
    const skill: Skill = {
      name: toSkillName('broken-skill'),
      description: 'broken',
      path: toAbsolutePath('/home/user/.agents/skills/broken-skill'),
      symlinkCount: toSymlinkCount(1),
      symlinks: [
        {
          agentId: 'cursor',
          agentName: 'Cursor',
          linkPath: toAbsolutePath('/home/user/.cursor/skills/broken-skill'),
          targetPath: toAbsolutePath('/home/user/.agents/skills/broken-skill'),
          status: 'broken',
          isLocal: false,
        },
      ],
      isSource: false,
      isOrphan: true,
    }
    const state = buildState({ skills: [skill], selectedAgentId: 'cursor' })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('broken-skill')
    expect(result[0].isOrphan).toBe(true)
  })

  test('excludes "missing" symlink entries from agent filter', () => {
    // status:'missing' is the scanner's way of representing an agent slot
    // with NO on-disk symlink at all — there's nothing to surface or clean
    // up, so it must not pollute the per-agent list.
    // Arrange
    const skill: Skill = {
      name: toSkillName('unlinked-skill'),
      description: 'unlinked',
      path: toAbsolutePath('/home/user/.agents/skills/unlinked-skill'),
      symlinkCount: toSymlinkCount(0),
      symlinks: [
        {
          agentId: 'cursor',
          agentName: 'Cursor',
          linkPath: toAbsolutePath('/home/user/.cursor/skills/unlinked-skill'),
          targetPath: toAbsolutePath(
            '/home/user/.agents/skills/unlinked-skill',
          ),
          status: 'missing',
          isLocal: false,
        },
      ],
      isSource: true,
      isOrphan: false,
    }
    const state = buildState({ skills: [skill], selectedAgentId: 'cursor' })

    // Act & Assert
    expect(selectFilteredSkills(state as never)).toHaveLength(0)
  })

  test('shows an empty list when nothing matches the filters', () => {
    // Arrange
    const skills = [makeSkill('task', 'claude-code')]
    const state = buildState({ skills, searchQuery: 'nonexistent' })

    // Act & Assert
    expect(selectFilteredSkills(state as never)).toHaveLength(0)
  })

  test('orders skills A→Z by default', () => {
    // Arrange
    const skills = [
      makeSkill('zebra', 'claude-code'),
      makeSkill('alpha', 'claude-code'),
      makeSkill('middle', 'claude-code'),
    ]
    const state = buildState({ skills })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((s) => s.name)).toEqual(['alpha', 'middle', 'zebra'])
  })

  test('orders skills Z→A when the sort order is descending', () => {
    // Arrange
    const skills = [
      makeSkill('alpha', 'claude-code'),
      makeSkill('zebra', 'claude-code'),
      makeSkill('middle', 'claude-code'),
    ]
    const state = buildState({ skills, sortOrder: 'desc' })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((s) => s.name)).toEqual(['zebra', 'middle', 'alpha'])
  })

  test('shows only symlinked skills in the agent view when the Symlinked filter is active', () => {
    // Arrange
    const skills = [
      makeSkill('linked-one', 'cursor'),
      makeSkill('local-one', 'cursor', true),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      skillTypeFilter: 'symlinked',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('linked-one')
  })

  test('shows only local skills in the agent view when the Local filter is active', () => {
    // Arrange
    const skills = [
      makeSkill('linked-one', 'cursor'),
      makeSkill('local-one', 'cursor', true),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      skillTypeFilter: 'local',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('local-one')
  })

  test('subtracts excluded local skills from the all-types agent list', () => {
    // Arrange
    const skills = [
      makeSkill('linked-one', 'cursor'),
      makeSkill('local-one', 'cursor', true),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      excludedSkillTypeFilters: ['local'],
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((s) => s.name)).toEqual(['linked-one'])
  })

  test('surfaces both symlinked and local G-Stack skills when the G-Stack filter is active', () => {
    // Arrange — the G-Stack filter should match the same two production shapes
    // as the card badge: direct agent symlinks into `skills/gstack/` and local
    // sibling skills whose SKILL.md points into that tree.
    const linkedGStack = makeSkill('linked-gstack', 'cursor')
    linkedGStack.symlinks = [
      {
        ...linkedGStack.symlinks[0],
        targetPath: toAbsolutePath(
          '/Users/me/.cursor/skills/gstack/linked-gstack',
        ),
      },
    ]

    const localGStack = makeSkill('local-gstack', 'cursor', true)
    localGStack.symlinks = [
      {
        ...localGStack.symlinks[0],
        skillMdSymlinkTarget: toAbsolutePath(
          '/Users/me/.cursor/skills/gstack/local-gstack/SKILL.md',
        ),
      },
    ]

    const skills = [
      makeSkill('linked-plain', 'cursor'),
      linkedGStack,
      makeSkill('local-plain', 'cursor', true),
      localGStack,
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      skillTypeFilter: 'gstack',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((skill) => skill.name)).toEqual([
      'linked-gstack',
      'local-gstack',
    ])
  })

  test('subtracts local rows from the G-Stack include population', () => {
    // Arrange
    const linkedGStack = makeSkill('linked-gstack', 'cursor')
    linkedGStack.symlinks = [
      {
        ...linkedGStack.symlinks[0],
        targetPath: toAbsolutePath(
          '/Users/me/.cursor/skills/gstack/linked-gstack',
        ),
      },
    ]

    const localGStack = makeSkill('local-gstack', 'cursor', true)
    localGStack.symlinks = [
      {
        ...localGStack.symlinks[0],
        skillMdSymlinkTarget: toAbsolutePath(
          '/Users/me/.cursor/skills/gstack/local-gstack/SKILL.md',
        ),
      },
    ]

    const state = buildState({
      skills: [linkedGStack, localGStack],
      selectedAgentId: 'cursor',
      skillTypeFilter: 'gstack',
      excludedSkillTypeFilters: ['local'],
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((skill) => skill.name)).toEqual(['linked-gstack'])
  })

  test('keeps G-Stack filtering scoped to the selected agent slot', () => {
    // Arrange — same skill name can exist as a G-Stack-managed sibling in one
    // agent and as a plain linked skill in another; the selected agent owns
    // the answer.
    const mixedSkill = makeSkill('mixed-skill', 'cursor')
    mixedSkill.symlinks = [
      mixedSkill.symlinks[0],
      {
        agentId: 'claude-code',
        agentName: 'Claude Code',
        linkPath: toAbsolutePath('/Users/me/.claude/skills/mixed-skill'),
        targetPath: toAbsolutePath(
          '/Users/me/.claude/skills/gstack/mixed-skill',
        ),
        status: 'valid',
        isLocal: false,
      },
    ]

    const state = buildState({
      skills: [mixedSkill],
      selectedAgentId: 'cursor',
      skillTypeFilter: 'gstack',
    })

    // Act & Assert
    expect(selectFilteredSkills(state as never)).toHaveLength(0)
  })

  test('surfaces only orphan skills in the agent view when the Orphan filter is active', () => {
    // Arrange — mixed list: a normal symlinked skill (NOT orphan), a local
    // skill (NOT orphan), and an orphan whose source dir vanished but still has
    // a broken symlink under cursor. The Orphan filter must surface only the
    // orphan.
    const orphanSkill: Skill = {
      name: toSkillName('orphan-one'),
      description: 'orphan',
      path: toAbsolutePath('/home/user/.agents/skills/orphan-one'),
      symlinkCount: toSymlinkCount(1),
      symlinks: [
        {
          agentId: 'cursor',
          agentName: 'Cursor',
          linkPath: toAbsolutePath('/home/user/.cursor/skills/orphan-one'),
          targetPath: toAbsolutePath('/home/user/.agents/skills/orphan-one'),
          status: 'broken',
          isLocal: false,
        },
      ],
      isSource: false,
      isOrphan: true,
    }
    const skills = [
      makeSkill('linked-one', 'cursor'),
      makeSkill('local-one', 'cursor', true),
      orphanSkill,
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      skillTypeFilter: 'orphan',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((s) => s.name)).toEqual(['orphan-one'])
  })

  test('hides an orphan stranded in another agent from the selected agent Orphan view', () => {
    // Arrange — Codex-flagged correctness contract: an orphan whose remaining
    // broken slot points at agent A must NOT surface when the user is viewing
    // agent B. Pass 1 (agent-slot gate) drops the row before Pass 2
    // (skill.isOrphan check) ever runs.
    const orphanForAgentA: Skill = {
      name: toSkillName('orphan-agent-a'),
      description: 'orphan stranded in agent A',
      path: toAbsolutePath('/home/user/.agents/skills/orphan-agent-a'),
      symlinkCount: toSymlinkCount(1),
      symlinks: [
        {
          agentId: 'claude-code',
          agentName: 'Claude Code',
          linkPath: toAbsolutePath('/home/user/.claude/skills/orphan-agent-a'),
          targetPath: toAbsolutePath(
            '/home/user/.agents/skills/orphan-agent-a',
          ),
          status: 'broken',
          isLocal: false,
        },
      ],
      isSource: false,
      isOrphan: true,
    }
    const state = buildState({
      skills: [orphanForAgentA],
      selectedAgentId: 'cursor',
      skillTypeFilter: 'orphan',
    })

    // Act & Assert
    expect(selectFilteredSkills(state as never)).toHaveLength(0)
  })

  test('shows the empty Orphan state when the selected agent has no orphan skills', () => {
    // Arrange — empty-state contract: when the user picks Orphan but every
    // visible skill is healthy (isOrphan === false), the list is empty and the
    // empty-state copy ("No orphan skills for this agent") takes over.
    const skills = [
      makeSkill('linked-one', 'cursor'),
      makeSkill('local-one', 'cursor', true),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      skillTypeFilter: 'orphan',
    })

    // Act & Assert
    expect(selectFilteredSkills(state as never)).toHaveLength(0)
  })

  test('shows an empty list when the search query and type filter together exclude everything', () => {
    // Arrange
    const skills = [
      makeSkill('linked-one', 'cursor'),
      makeSkill('local-one', 'cursor', true),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      skillTypeFilter: 'local',
      searchQuery: 'linked',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result).toHaveLength(0)
  })

  test.each(['all', 'symlinked', 'local', 'gstack', 'unique'] as const)(
    'ignores the skillTypeFilter (%s) in the SourceCard view where source-only filtering rules',
    (skillTypeFilter) => {
      // Arrange — SourceCard view applies its own source-only filter, so
      // skillTypeFilter is moot here. `local-task` is hidden because it lives
      // outside SOURCE_DIR, not because of the symlinked/local filter.
      // ('orphan' is intentionally absent: the source-view Orphan toggle gives
      // it real meaning — see the dedicated test below.)
      const skills = [
        makeSkill('task', 'claude-code'),
        makeSkill('local-task', 'cursor', true),
      ]
      const state = buildState({ skills, skillTypeFilter })

      // Act
      const result = selectFilteredSkills(state as never)

      // Assert
      expect(result.map((s) => s.name)).toEqual(['task'])
    },
  )

  test('lists orphan rows instead of source rows in SourceCard view while the Orphan toggle is on', () => {
    // Arrange — one source skill, one orphan (source dir gone, agent link remains).
    const skills = [
      makeSkill('task', 'claude-code'),
      makeMultiSlotSkill('gone-source', [{ agentId: 'cursor' }], {
        isOrphan: true,
      }),
    ]
    const state = buildState({ skills, skillTypeFilter: 'orphan' })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert — the population swaps to orphans only
    expect(result.map((s) => s.name)).toEqual(['gone-source'])
  })

  test('ignores the source-repo include filter while the source-view Orphan toggle is on', () => {
    // Arrange — a repo tick that would zero the orphan population (orphans
    // carry no repo provenance for the facet to match).
    const skills = [
      makeSkill('task', 'claude-code'),
      makeMultiSlotSkill('gone-source', [{ agentId: 'cursor' }], {
        isOrphan: true,
      }),
    ]
    const state = buildState({
      skills,
      skillTypeFilter: 'orphan',
      selectedSources: [repositoryId('vercel-labs/skills')],
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert — orphan rows survive; the ticked repo narrowing is suppressed
    expect(result.map((s) => s.name)).toEqual(['gone-source'])
  })

  test('resumes the source-repo include filter when the Orphan toggle turns back off', () => {
    // Arrange — same fixture as above but the toggle is off: the repo tick
    // narrows the source population again.
    const skills = [
      makeSkill('task', 'claude-code'),
      makeMultiSlotSkill('gone-source', [{ agentId: 'cursor' }], {
        isOrphan: true,
      }),
    ]
    const state = buildState({
      skills,
      skillTypeFilter: 'all',
      selectedSources: [repositoryId('vercel-labs/skills')],
    })

    // Act — 'task' has no `source` in the fixture, so the ticked repo drops it
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((s) => s.name)).toEqual([])
  })

  test('counts orphan rows for the source-view Orphan toggle label', () => {
    // Arrange — one orphan among two source skills; N is row-level, matching
    // the "Orphan records" total in the cleanup plan.
    const skills = [
      makeSkill('task', 'claude-code'),
      makeMultiSlotSkill('gone-source', [{ agentId: 'cursor' }], {
        isOrphan: true,
      }),
      makeMultiSlotSkill('gone-source-2', [{ agentId: 'codex' }], {
        isOrphan: true,
      }),
    ]
    const state = buildState({ skills })

    // Act + Assert
    expect(selectOrphanCount(state as never)).toBe(2)
  })

  test('shows a skill that is a real folder in only the selected agent under the Unique filter', () => {
    // Arrange — one real-folder slot, one agent → available to exactly one agent.
    const skills = [makeSkill('solo-local', 'claude-code', true)]
    const state = buildState({
      skills,
      selectedAgentId: 'claude-code',
      skillTypeFilter: 'unique',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((s) => s.name)).toEqual(['solo-local'])
  })

  test('shows a lone valid symlink under Unique because Unique asks "how many agents", not "is it a symlink"', () => {
    // Arrange — single valid symlink (isLocal false) in only the selected agent.
    const skills = [makeSkill('solo-symlink', 'cursor', false)]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      skillTypeFilter: 'unique',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((s) => s.name)).toEqual(['solo-symlink'])
  })

  test('hides a non-symlink skill duplicated across two agents, even viewed from an owning agent (Unique is not Local)', () => {
    // Arrange — two valid real-folder slots → available to 2 agents → NOT unique,
    // though every slot is Local. Viewed from claude-code, which owns one copy.
    const skills = [
      makeMultiSlotSkill('dup-local', [
        { agentId: 'claude-code', isLocal: true },
        { agentId: 'cursor', isLocal: true },
      ]),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'claude-code',
      skillTypeFilter: 'unique',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result).toHaveLength(0)
  })

  test('hides a universal skill that is valid-symlinked into many agents under Unique', () => {
    // Arrange — one source, valid symlinks in three agents → 3 valid slots.
    const skills = [
      makeMultiSlotSkill('universal', [
        { agentId: 'claude-code' },
        { agentId: 'cursor' },
        { agentId: 'codex' },
      ]),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'claude-code',
      skillTypeFilter: 'unique',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result).toHaveLength(0)
  })

  test('hides a skill whose only valid slot belongs to a different agent than the one in view', () => {
    // Arrange — unique to cursor, but the list is filtered for claude-code.
    const skills = [makeSkill('cursor-only', 'cursor', true)]
    const state = buildState({
      skills,
      selectedAgentId: 'claude-code',
      skillTypeFilter: 'unique',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result).toHaveLength(0)
  })

  test('treats a skill as Unique when its sole valid slot sits beside a broken slot in another agent', () => {
    // Arrange — valid in claude-code, broken symlink in cursor. A broken slot is
    // not "available", so the skill is still reachable by exactly one agent.
    const skills = [
      makeMultiSlotSkill('one-valid-one-broken', [
        { agentId: 'claude-code', isLocal: true, status: 'valid' },
        { agentId: 'cursor', isLocal: false, status: 'broken' },
      ]),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'claude-code',
      skillTypeFilter: 'unique',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((s) => s.name)).toEqual(['one-valid-one-broken'])
  })

  test('hides an orphan skill under Unique because orphans carry only broken slots (available to no agent)', () => {
    // Arrange — orphan: a broken slot only, zero valid slots anywhere.
    const skills = [
      makeMultiSlotSkill(
        'orphan-skill',
        [{ agentId: 'claude-code', isLocal: false, status: 'broken' }],
        { isOrphan: true },
      ),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'claude-code',
      skillTypeFilter: 'unique',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result).toHaveLength(0)
  })

  test('matches a query against the skill repository slug', () => {
    // Arrange
    const skills = [
      makeSkill('task', 'claude-code', false, 'vercel-labs/skills'),
      makeSkill('browse', 'cursor', false, 'pbakaus/impeccable'),
      makeSkill('mcp', 'cursor', false, 'figma/mcp-server-guide'),
    ]
    const state = buildState({
      skills,
      searchQuery: 'figma',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((s) => s.name)).toEqual(['mcp'])
  })

  test('finds a skill with no recorded repository by its name', () => {
    // Arrange
    const skills = [
      makeSkill('task', 'cursor'), // no source — Local-flavored
      makeSkill('task-from-repo', 'cursor', false, 'vercel-labs/skills'),
    ]
    const state = buildState({
      skills,
      searchQuery: 'task',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((s) => s.name)).toEqual(['task', 'task-from-repo'])
  })

  test('surfaces source-less skills when the query is the Local label', () => {
    // Arrange — the SearchBox offers "Local" as a pseudo-repo suggestion;
    // picking it must narrow to skills without a source, and typing it by
    // hand is case-insensitive like every other repo query.
    const skills = [
      makeSkill('handmade', 'cursor'), // no source — displayed as "Local"
      makeSkill('task', 'cursor', false, 'vercel-labs/skills'),
    ]
    const state = buildState({
      skills,
      searchQuery: 'local',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((s) => s.name)).toEqual(['handmade'])
  })

  test('requires the full Local keyword to include every source-less skill', () => {
    // Arrange — "Local" is an exact keyword, not a substring target: typing
    // "lo" on the way to a repo name must not flood the list with every
    // source-less skill (the pre-suggestion behaviour users relied on).
    const skills = [
      makeSkill('handmade', 'cursor'), // no source — displayed as "Local"
      makeSkill('task', 'cursor', false, 'vercel-labs/skills'),
    ]
    const state = buildState({
      skills,
      searchQuery: 'lo',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert — no repo contains "lo" and Local needs the full keyword
    expect(result.map((s) => s.name)).toEqual([])
  })

  test('narrows to a single repo when only the source pill is set and no query is typed', () => {
    // Arrange
    const skills = [
      makeSkill('a', 'claude-code', false, 'vercel-labs/skills'),
      makeSkill('b', 'claude-code', false, 'vercel-labs/skills'),
      makeSkill('c', 'claude-code', false, 'pbakaus/impeccable'),
    ]
    const state = buildState({
      skills,
      selectedSources: [repositoryId('vercel-labs/skills')],
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((s) => s.name)).toEqual(['a', 'b'])
  })

  test('narrows name matches to the selected repository', () => {
    // Arrange
    const skills = [
      makeSkill('alpha', 'claude-code', false, 'vercel-labs/skills'),
      makeSkill('beta', 'claude-code', false, 'vercel-labs/skills'),
      makeSkill('alpha-other', 'claude-code', false, 'pbakaus/impeccable'),
    ]
    const state = buildState({
      skills,
      selectedSources: [repositoryId('vercel-labs/skills')],
      searchQuery: 'alpha',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((s) => s.name)).toEqual(['alpha'])
  })

  test('intersects the source pill with the agent filter as independent constraints', () => {
    // Arrange — per Issue 4 decision: the source pill is independent of the
    // agent pill. Selecting an agent must not silently reset the pill, and the
    // resulting list intersects both filters.
    const skills = [
      makeSkill('a', 'cursor', false, 'vercel-labs/skills'),
      makeSkill('b', 'claude-code', false, 'vercel-labs/skills'),
      makeSkill('c', 'cursor', false, 'pbakaus/impeccable'),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      selectedSources: [repositoryId('vercel-labs/skills')],
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((s) => s.name)).toEqual(['a'])
  })

  test('shows local and repository skills for the selected agent when the query is blank', () => {
    // Arrange
    const skills = [
      makeSkill('local-task', 'cursor', true),
      makeSkill('repo-task', 'cursor', false, 'vercel-labs/skills'),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      searchQuery: '  ',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((s) => s.name)).toEqual(['local-task', 'repo-task'])
  })

  test('finds a repository within the selected source filter', () => {
    // Arrange
    const skills = [
      makeSkill('a', 'claude-code', false, 'vercel-labs/skills'),
      makeSkill('b', 'claude-code', false, 'vercel-labs/skills'),
      makeSkill('c', 'claude-code', false, 'pbakaus/impeccable'),
    ]
    const state = buildState({
      skills,
      selectedSources: [repositoryId('vercel-labs/skills')],
      searchQuery: 'vercel',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((s) => s.name)).toEqual(['a', 'b'])
  })

  test('hides repository matches outside the selected source filter', () => {
    // Arrange
    const skills = [
      makeSkill('a', 'claude-code', false, 'vercel-labs/skills'),
      makeSkill('b', 'claude-code', false, 'figma/mcp-server-guide'),
    ]
    const state = buildState({
      skills,
      selectedSources: [repositoryId('vercel-labs/skills')],
      searchQuery: 'figma',
    })

    // Act
    const result = selectFilteredSkills(state as never)

    // Assert
    expect(result.map((s) => s.name)).toEqual([])
  })

  test('counts repo facets after the agent and type gates while ignoring the source pill and query', () => {
    // Arrange
    const skills = [
      makeSkill('alpha', 'cursor', false, 'vercel-labs/skills'),
      makeSkill('beta', 'cursor', false, 'vercel-labs/skills'),
      makeSkill('gamma', 'cursor', false, 'pbakaus/impeccable'),
      makeSkill('local-only', 'cursor', true),
      makeSkill('other-agent', 'claude-code', false, 'vercel-labs/skills'),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      selectedSources: [repositoryId('pbakaus/impeccable')],
      searchQuery: 'nothing matches',
    })

    // Act & Assert
    expect(selectRepoFacetOptions(state as never)).toEqual([
      { source: repositoryId('pbakaus/impeccable'), count: 1 },
      { source: repositoryId('vercel-labs/skills'), count: 2 },
    ])
  })

  test('returns the same array reference on repeat reads so consumers do not re-render needlessly', () => {
    // Arrange
    const skills = [makeSkill('task', 'claude-code')]
    const state = buildState({ skills })

    // Act
    const result1 = selectFilteredSkills(state as never)
    const result2 = selectFilteredSkills(state as never)

    // Assert
    expect(result1).toBe(result2)
  })
})

const makeBookmark = (name: string, repo: string): BookmarkedSkill => ({
  name: toSkillName(name),
  repo: repositoryId(repo),
  url: toHttpUrl(`https://github.com/acme/${name}`),
  bookmarkedAt: toIsoTimestamp('2026-04-01T00:00:00.000Z'),
})

describe('selectBookmarksWithInstallStatus', () => {
  test('tells apart the same source, another source, an unrecorded source, no local skill, and a bookmark without a source', () => {
    // Arrange
    const state = buildState({
      skills: [
        makeSkill('same', 'claude-code', false, 'Vercel-Labs/skills'),
        makeSkill('other', 'claude-code', false, 'other/skills'),
        makeSkill('unrecorded', 'claude-code'),
        makeSkill('local-only', 'claude-code'),
        makeSkill('lost-source', 'claude-code', false, 'other/skills'),
      ],
      bookmarks: [
        makeBookmark('same', 'vercel-labs/skills'),
        makeBookmark('other', 'vercel-labs/skills'),
        makeBookmark('unrecorded', 'vercel-labs/skills'),
        makeBookmark('absent', 'vercel-labs/skills'),
        makeBookmark('local-only', ''),
        makeBookmark('lost-source', ''),
      ],
    })

    // Act
    const result = selectBookmarksWithInstallStatus(state as never)

    // Assert
    expect(result.map((bookmark) => bookmark.installStatus)).toEqual([
      'installed',
      'different-source',
      'unknown-source',
      'not-installed',
      'installed',
      'unknown-source',
    ])
  })

  // protects=a dead link does not make the bookmark of a usable skill say Not installed; fails_when=the bookmark is looked up by the name in the list only; no_claim=the scan that keeps the title
  test('finds a bookmarked skill by its title while an orphan has its name', () => {
    // Arrange
    const state = buildState({
      skills: [
        {
          ...makeSkill('renamed-dir', 'claude-code'),
          title: toSkillName('task'),
        },
        { ...makeSkill('task', 'claude-code'), isOrphan: true },
      ],
      // v0.43.1 saved the folder name while the dead link was there.
      bookmarks: [makeBookmark('task', ''), makeBookmark('renamed-dir', '')],
    })

    // Act
    const bookmarks = selectBookmarksWithInstallStatus(state as never)

    // Assert
    expect(bookmarks.map(({ installStatus }) => installStatus)).toEqual([
      'installed',
      'installed',
    ])
  })

  test('shows an empty bookmarks list when nothing is bookmarked', () => {
    // Arrange
    const state = buildState({
      skills: [makeSkill('task', 'claude-code')],
      bookmarks: [],
    })

    // Act & Assert
    expect(selectBookmarksWithInstallStatus(state as never)).toHaveLength(0)
  })

  test('returns the same array reference on repeat reads so consumers do not re-render needlessly', () => {
    // Arrange
    const state = buildState({
      skills: [makeSkill('task', 'claude-code')],
      bookmarks: [makeBookmark('task', 'vercel-labs/skills')],
    })

    // Act
    const result1 = selectBookmarksWithInstallStatus(state as never)
    const result2 = selectBookmarksWithInstallStatus(state as never)

    // Assert
    expect(result1).toBe(result2)
  })
})

describe('bookmark category scopes', () => {
  // protects=a skill stays in its category while a dead link has its title; fails_when=only one of its two names is looked up; no_claim=the scan that keeps the title
  test.each([{ savedAs: 'task' }, { savedAs: 'renamed-dir' }])(
    'keeps a skill in the category of its bookmark $savedAs',
    ({ savedAs }) => {
      // Arrange
      const state = buildState({
        skills: [
          {
            ...makeSkill('renamed-dir', 'claude-code'),
            title: toSkillName('task'),
          },
          makeSkill('never-saved', 'claude-code'),
        ],
        bookmarks: [
          {
            ...makeBookmark(savedAs, ''),
            categoryId: toBookmarkCategoryId('frontend-design'),
          },
        ],
        installedCategoryFilter: 'frontend-design',
      })

      // Act
      const skills = selectFilteredSkills(state as never)

      // Assert
      expect(skills.map(({ name }) => name)).toEqual(['renamed-dir'])
    },
  )

  test('combines Installed search and category for visible rows and bulk actions while the sidebar includes an uninstalled bookmark', () => {
    // Arrange
    const state = buildState({
      skills: [
        ...['audit-code', 'package-check', 'never-saved'].map((name) =>
          makeSkill(name, 'claude-code'),
        ),
        // The sidebar badge requires the recorded repository to match too.
        makeSkill('audit-local', 'claude-code', false, 'acme/tools'),
      ],
      bookmarks: [
        {
          ...makeBookmark('audit-code', 'acme/tools'),
          categoryId: toBookmarkCategoryId('security'),
        },
        {
          ...makeBookmark('package-check', 'acme/tools'),
          categoryId: toBookmarkCategoryId('security'),
        },
        {
          ...makeBookmark('audit-local', 'acme/tools'),
          categoryId: toBookmarkCategoryId('retired-category'),
        },
        makeBookmark('uninstalled', 'acme/tools'),
      ],
      searchQuery: 'audit',
      installedCategoryFilter: 'security',
      sidebarCategoryFilter: 'uncategorized',
    })

    // Act
    const visible = selectVisibleSkillNames(state as never)
    const eligible = selectBulkSelectableVisibleSkillNames(state as never)
    const sidebar = selectSidebarBookmarks(state as never)

    // Assert
    expect(visible).toEqual(['audit-code'])
    expect(eligible).toEqual(['audit-code'])
    expect(selectFilteredSkillCount(state as never)).toBe(1)
    expect(
      sidebar.map(({ name, installStatus }) => [name, installStatus]),
    ).toEqual([
      ['audit-local', 'installed'],
      ['uninstalled', 'not-installed'],
    ])
  })

  test('keeps the Installed list reference while All categories is active and a bookmark changes', () => {
    // Arrange
    const state = buildState({ skills: [makeSkill('audit', 'claude-code')] })
    const original = selectFilteredSkills(state as never)

    // Act
    const saved = {
      ...state,
      bookmarks: {
        ...state.bookmarks,
        items: [makeBookmark('audit', 'acme/tools')],
      },
    }

    // Assert
    expect(selectFilteredSkills(saved as never)).toBe(original)
  })
})

describe('selectVisibleSkillNames', () => {
  test('lists the visible skill names in display order', () => {
    // Arrange
    const skills = [
      makeSkill('zebra', 'claude-code'),
      makeSkill('alpha', 'claude-code'),
    ]
    const state = buildState({ skills })

    // Act & Assert
    expect(selectVisibleSkillNames(state as never)).toEqual(['alpha', 'zebra'])
  })

  test('lists no names when the filter produces no rows', () => {
    // Arrange
    const skills = [makeSkill('task', 'claude-code')]
    const state = buildState({ skills, searchQuery: 'unmatched' })

    // Act & Assert
    expect(selectVisibleSkillNames(state as never)).toEqual([])
  })
})

describe('selectBulkSelectableVisibleSkillNames', () => {
  test('offers nothing to bulk-select while the skills list shows a load error', () => {
    // Arrange — the rows are still in state, but SkillsList draws only the error
    const state = buildState({
      skills: [makeSkill('task', 'claude-code'), makeSkill('theme', 'cursor')],
      skillsError: 'Failed to fetch skills',
    })

    // Act
    const bulkSelectableNames = selectBulkSelectableVisibleSkillNames(
      state as never,
    )

    // Assert — ⌘A, ⇧-click and the master checkbox have nothing to select
    expect(bulkSelectableNames).toEqual([])
  })

  test('offers every visible global-view row to bulk-select once the list loads', () => {
    // Arrange — same rows, no load error
    const state = buildState({
      skills: [makeSkill('task', 'claude-code'), makeSkill('theme', 'cursor')],
    })

    // Act
    const bulkSelectableNames = selectBulkSelectableVisibleSkillNames(
      state as never,
    )

    // Assert
    expect(bulkSelectableNames).toEqual(['task', 'theme'])
  })

  test('does not offer a source folder that is itself a link, because the app never deletes through it', () => {
    // Arrange
    const linked: Skill = {
      ...makeSkill('linked', 'claude-code'),
      filesystemIdentity: {
        kind: 'symlink',
        dev: 1,
        ino: 2,
        size: toFileSizeBytes(64),
        ctimeMs: toUnixTimestampMs(1),
        mtimeMs: toUnixTimestampMs(1),
      },
    }
    const state = buildState({ skills: [linked, makeSkill('theme', 'cursor')] })

    // Act
    const bulkSelectableNames = selectBulkSelectableVisibleSkillNames(
      state as never,
    )

    // Assert
    expect(bulkSelectableNames).toEqual(['theme'])
  })

  test('keeps broken agent rows visible but excludes them from bulk unlink names', () => {
    // Arrange
    const brokenSkill: Skill = {
      ...makeSkill('broken-skill', 'cursor'),
      isSource: false,
      isOrphan: true,
      symlinks: [
        {
          agentId: 'cursor',
          agentName: 'Cursor',
          linkPath: toAbsolutePath('/home/user/.cursor/skills/broken-skill'),
          targetPath: toAbsolutePath('/home/user/.agents/skills/broken-skill'),
          status: 'broken',
          isLocal: false,
        },
      ],
    }
    const validSkill = makeSkill('valid-skill', 'cursor')
    const state = buildState({
      skills: [brokenSkill, validSkill],
      selectedAgentId: 'cursor',
    })

    // Act & Assert — the broken row stays in the visible list…
    expect(selectVisibleSkillNames(state as never)).toEqual([
      'broken-skill',
      'valid-skill',
    ])
    // …but is excluded from the bulk-unlink candidate names
    expect(selectBulkSelectableVisibleSkillNames(state as never)).toEqual([
      'valid-skill',
    ])
  })

  test('excludes inaccessible agent rows from bulk unlink names', () => {
    // Arrange
    const inaccessibleSkill: Skill = {
      ...makeSkill('manual-review', 'cursor'),
      symlinks: [
        {
          agentId: 'cursor',
          agentName: 'Cursor',
          linkPath: toAbsolutePath('/home/user/.cursor/skills/manual-review'),
          targetPath: toAbsolutePath('/home/user/.agents/skills/manual-review'),
          status: 'inaccessible',
          isLocal: false,
        },
      ],
    }
    const state = buildState({
      skills: [inaccessibleSkill],
      selectedAgentId: 'cursor',
    })

    // Act & Assert — the row is still visible…
    expect(selectFilteredSkills(state as never)).toHaveLength(1)
    // …but excluded from the bulk-unlink candidate names
    expect(selectBulkSelectableVisibleSkillNames(state as never)).toEqual([])
  })

  test('excludes local agent folders from bulk unlink names', () => {
    // Arrange
    const localSkill: Skill = {
      ...makeSkill('local-only', 'cursor'),
      symlinks: [
        {
          agentId: 'cursor',
          agentName: 'Cursor',
          linkPath: toAbsolutePath('/home/user/.cursor/skills/local-only'),
          status: 'valid',
          isLocal: true,
        },
      ],
    }
    const validSymlinkSkill = makeSkill('valid-symlink', 'cursor')
    const state = buildState({
      skills: [localSkill, validSymlinkSkill],
      selectedAgentId: 'cursor',
    })

    // Act & Assert — the local folder stays in the visible list…
    expect(selectVisibleSkillNames(state as never)).toEqual([
      'local-only',
      'valid-symlink',
    ])
    // …but is excluded from the bulk-unlink candidate names
    expect(selectBulkSelectableVisibleSkillNames(state as never)).toEqual([
      'valid-symlink',
    ])
  })

  test('excludes protected valid agent rows from bulk unlink names', () => {
    // Arrange
    const protectedSkill = makeSkill('protected-skill', 'cursor')
    const availableSkill = makeSkill('available-skill', 'cursor')
    const state = buildState({
      skills: [protectedSkill, availableSkill],
      selectedAgentId: 'cursor',
      protectedSkillNames: [toSkillName('protected-skill')],
    })

    // Act
    const visibleNames = selectVisibleSkillNames(state as never)
    const bulkSelectableNames = selectBulkSelectableVisibleSkillNames(
      state as never,
    )

    // Assert
    expect(visibleNames).toEqual(['available-skill', 'protected-skill'])
    expect(bulkSelectableNames).toEqual(['available-skill'])
  })

  test('keeps protected rows selectable in global delete view so the confirm dialog can report the skip', () => {
    // Arrange
    const protectedSkill = makeSkill('protected-skill', 'cursor')
    const state = buildState({
      skills: [protectedSkill],
      selectedAgentId: null,
      protectedSkillNames: [toSkillName('protected-skill')],
    })

    // Act
    const bulkSelectableNames = selectBulkSelectableVisibleSkillNames(
      state as never,
    )

    // Assert
    expect(bulkSelectableNames).toEqual(['protected-skill'])
  })
})

describe('selectSelectedCount', () => {
  test('shows a zero selection count when nothing is ticked', () => {
    // Arrange
    const state = buildState({})

    // Act & Assert
    expect(selectSelectedCount(state as never)).toBe(0)
  })

  test('counts every ticked skill even when some are scrolled out of the visible list', () => {
    // Arrange
    const state = buildState({
      selectedSkillNames: [
        toSkillName('a'),
        toSkillName('b'),
        toSkillName('c'),
      ],
    })

    // Act & Assert
    expect(selectSelectedCount(state as never)).toBe(3)
  })
})

describe('selectSelectedVisibleNames', () => {
  test('lists the ticked names that are currently visible in visible order, dropping ghosts', () => {
    // Arrange
    const skills = [
      makeSkill('alpha', 'claude-code'),
      makeSkill('browser', 'claude-code'),
      makeSkill('task', 'claude-code'),
    ]
    const state = buildState({
      skills,
      selectedSkillNames: [
        toSkillName('task'),
        toSkillName('alpha'),
        toSkillName('ghost'),
      ],
    })

    // Act & Assert — visible order is alphabetical (alpha, browser, task);
    // intersecting the selection yields alpha, task and drops 'ghost'
    expect(selectSelectedVisibleNames(state as never)).toEqual([
      'alpha',
      'task',
    ])
  })

  test('lists no names when the whole selection is hidden by the active filter', () => {
    // Arrange
    const skills = [makeSkill('task', 'claude-code')]
    const state = buildState({
      skills,
      searchQuery: 'task',
      selectedSkillNames: [toSkillName('something-else')],
    })

    // Act & Assert
    expect(selectSelectedVisibleNames(state as never)).toEqual([])
  })
})

describe('selectSelectedVisibleCount', () => {
  test('counts only the ticked skills that are currently visible', () => {
    // Arrange
    const skills = [
      makeSkill('alpha', 'claude-code'),
      makeSkill('browser', 'claude-code'),
      makeSkill('task', 'claude-code'),
    ]
    const state = buildState({
      skills,
      selectedSkillNames: [
        toSkillName('alpha'),
        toSkillName('task'),
        toSkillName('hidden'),
      ],
    })

    // Act & Assert
    expect(selectSelectedVisibleCount(state as never)).toBe(2)
  })
})

describe('selectHiddenSelectedCount', () => {
  test('counts the ticked skills scrolled or filtered out of the visible list', () => {
    // Arrange
    const skills = [
      makeSkill('alpha', 'claude-code'),
      makeSkill('browser', 'claude-code'),
    ]
    const state = buildState({
      skills,
      selectedSkillNames: [
        toSkillName('alpha'),
        toSkillName('hidden-1'),
        toSkillName('hidden-2'),
      ],
    })

    // Act & Assert
    expect(selectHiddenSelectedCount(state as never)).toBe(2)
  })

  test('reports zero hidden selections when every ticked skill is visible', () => {
    // Arrange
    const skills = [
      makeSkill('alpha', 'claude-code'),
      makeSkill('browser', 'claude-code'),
    ]
    const state = buildState({
      skills,
      selectedSkillNames: [toSkillName('alpha'), toSkillName('browser')],
    })

    // Act & Assert
    expect(selectHiddenSelectedCount(state as never)).toBe(0)
  })

  test('does not count a visible-but-ineligible agent row as hidden by the filter', () => {
    // Arrange
    const skills = [
      makeSkill('valid-task', 'cursor'),
      makeSkill('broken-task', 'cursor', false, undefined, 'broken'),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      selectedSkillNames: [
        toSkillName('valid-task'),
        toSkillName('broken-task'),
      ],
    })

    // Act & Assert
    expect(selectHiddenSelectedCount(state as never)).toBe(0)
  })

  test('reports zero hidden selections while the skills error screen replaces the rows', () => {
    // Arrange — ticks survive a failed bulk op for retry, but the error
    // screen draws no rows, so "hidden by filter" must not appear.
    const skills = [makeSkill('alpha', 'claude-code')]
    const state = buildState({
      skills,
      selectedSkillNames: [toSkillName('alpha'), toSkillName('hidden-1')],
      skillsError: 'Failed to copy skill',
    })

    // Act & Assert
    expect(selectHiddenSelectedCount(state as never)).toBe(0)
  })
})

describe('selectVisibleIneligibleSelectedCount', () => {
  test('counts ticked rows that are visible yet excluded from the bulk action', () => {
    // Arrange
    const skills = [
      makeSkill('valid-task', 'cursor'),
      makeSkill('broken-task', 'cursor', false, undefined, 'broken'),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      selectedSkillNames: [
        toSkillName('valid-task'),
        toSkillName('broken-task'),
        toSkillName('hidden-task'),
      ],
    })

    // Act & Assert
    expect(selectVisibleIneligibleSelectedCount(state as never)).toBe(1)
  })

  test('reports zero not-eligible selections while the skills error screen replaces the rows', () => {
    // Arrange — a rejected bulk op leaves ticks on the state while the error
    // screen draws no rows; every ticked name would misread as "not eligible"
    // without the error gate.
    const skills = [
      makeSkill('valid-task', 'cursor'),
      makeSkill('broken-task', 'cursor', false, undefined, 'broken'),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      selectedSkillNames: [
        toSkillName('valid-task'),
        toSkillName('broken-task'),
      ],
      skillsError: 'Failed to unlink skills',
    })

    // Act & Assert
    expect(selectVisibleIneligibleSelectedCount(state as never)).toBe(0)
  })
})

describe('selectAnyInFlightRemovalSet', () => {
  test('marks the rows of an active bulk delete as fading via Set membership', () => {
    // Arrange
    const state = buildState({
      inFlightDeleteNames: [toSkillName('skill-a'), toSkillName('skill-b')],
    })

    // Act
    const inFlightSet = selectAnyInFlightRemovalSet(state as never)

    // Assert
    expect(inFlightSet.has(toSkillName('skill-a'))).toBe(true)
    expect(inFlightSet.has(toSkillName('skill-b'))).toBe(true)
    expect(inFlightSet.has(toSkillName('skill-c'))).toBe(false)
    expect(inFlightSet.size).toBe(2)
  })

  test('marks the rows of an active bulk unlink as fading the same way deletes do', () => {
    // Arrange
    const state = buildState({
      inFlightUnlinkNames: [toSkillName('skill-u')],
    })

    // Act
    const inFlightSet = selectAnyInFlightRemovalSet(state as never)

    // Assert
    expect(inFlightSet.has(toSkillName('skill-u'))).toBe(true)
    expect(inFlightSet.has(toSkillName('skill-a'))).toBe(false)
  })

  test('unions delete and unlink names when both ops run', () => {
    // Arrange
    const state = buildState({
      inFlightDeleteNames: [toSkillName('skill-a')],
      inFlightUnlinkNames: [toSkillName('skill-u')],
    })

    // Act
    const inFlightSet = selectAnyInFlightRemovalSet(state as never)

    // Assert
    expect(inFlightSet.size).toBe(2)
    expect(inFlightSet.has(toSkillName('skill-a'))).toBe(true)
    expect(inFlightSet.has(toSkillName('skill-u'))).toBe(true)
  })

  test('returns the shared empty Set when no bulk delete is in flight so idle renders allocate nothing', () => {
    // Arrange
    const stateWithoutDeletes = buildState({
      inFlightDeleteNames: [],
    })
    const otherIdleState = buildState({
      inFlightDeleteNames: [],
      selectedSkillNames: [toSkillName('unrelated')],
    })

    // Act
    const firstIdleSet = selectAnyInFlightRemovalSet(
      stateWithoutDeletes as never,
    )
    const secondIdleSet = selectAnyInFlightRemovalSet(otherIdleState as never)

    // Assert
    expect(firstIdleSet.size).toBe(0)
    expect(firstIdleSet).toBe(secondIdleSet)
  })
})

describe('selectSelectedSkillNamesSet', () => {
  test('exposes the ticked skill names as a Set for fast membership checks', () => {
    // Arrange
    const state = buildState({
      selectedSkillNames: [toSkillName('x'), toSkillName('y')],
    })

    // Act
    const result = selectSelectedSkillNamesSet(state as never)

    // Assert
    expect(result.has(toSkillName('x'))).toBe(true)
    expect(result.size).toBe(2)
  })

  test('returns the same Set reference on repeat reads so consumers do not re-render needlessly', () => {
    // Arrange
    const state = buildState({
      selectedSkillNames: [toSkillName('x')],
    })

    // Act
    const result1 = selectSelectedSkillNamesSet(state as never)
    const result2 = selectSelectedSkillNamesSet(state as never)

    // Assert
    expect(result1).toBe(result2)
  })
})

describe('selectSelectedVisibleSkillObjects', () => {
  test('resolves the ticked names to their full skill objects so the bulk-copy modal can read each path', () => {
    // Arrange — three live skills, two of them ticked, no filter active
    const skills = [
      makeSkill('alpha', 'claude-code'),
      makeSkill('beta', 'claude-code'),
      makeSkill('gamma', 'claude-code'),
    ]
    const state = buildState({
      skills,
      selectedSkillNames: [toSkillName('gamma'), toSkillName('alpha')],
    })

    // Act
    const result = selectSelectedVisibleSkillObjects(state as never)

    // Assert — kept in items order (alpha, gamma), each a full Skill with a path
    expect(result.map((skill) => skill.name)).toEqual(['alpha', 'gamma'])
    expect(result[0].path).toBe('/home/user/.agents/skills/alpha')
  })

  test('drops ticked names whose skill is gone so a stale selection cannot copy a phantom', () => {
    // Arrange — "ghost" was ticked then removed by a background refresh
    const skills = [makeSkill('alpha', 'claude-code')]
    const state = buildState({
      skills,
      selectedSkillNames: [toSkillName('alpha'), toSkillName('ghost')],
    })

    // Act
    const result = selectSelectedVisibleSkillObjects(state as never)

    // Assert
    expect(result.map((skill) => skill.name)).toEqual(['alpha'])
  })

  test('excludes ticked skills hidden by the active filter so bulk copy honors the "will not be affected" promise', () => {
    // Arrange — alpha and beta both ticked, but a search query hides beta
    const skills = [
      makeSkill('alpha', 'claude-code'),
      makeSkill('beta', 'claude-code'),
    ]
    const state = buildState({
      skills,
      selectedSkillNames: [toSkillName('alpha'), toSkillName('beta')],
      searchQuery: 'alpha',
    })

    // Act
    const result = selectSelectedVisibleSkillObjects(state as never)

    // Assert — only the visible-and-ticked skill survives; hidden beta is dropped,
    // matching the bulk delete/unlink behavior the list header's hidden note advertises
    expect(result.map((skill) => skill.name)).toEqual(['alpha'])
  })

  test('drops ticked orphan rows so bulk copy cannot replicate a dead symlink as the copy source', () => {
    // Arrange — an orphan's `path` is the broken agent-side link, not a real
    // directory, so copying it would seed dangling links into target agents.
    const skills = [
      makeSkill('alpha', 'claude-code'),
      makeMultiSlotSkill(
        'abandoned',
        [{ agentId: 'claude-code', status: 'broken' }],
        { isOrphan: true },
      ),
    ]
    const state = buildState({
      skills,
      selectedSkillNames: [toSkillName('alpha'), toSkillName('abandoned')],
    })

    // Act
    const result = selectSelectedVisibleSkillObjects(state as never)

    // Assert — the orphan row is filtered out even though it is selected
    expect(result.map((skill) => skill.name)).toEqual(['alpha'])
  })
})

describe('repository filter with Exclude and Local', () => {
  const VERCEL = repositoryId('vercel-labs/skills')
  const IMPECCABLE = repositoryId('pbakaus/impeccable')
  const mixedSkills = [
    makeSkill('design-critique', 'cursor', false, 'pbakaus/impeccable'),
    makeSkill('design-polish', 'cursor', false, 'pbakaus/impeccable'),
    makeSkill('find-skills', 'cursor', false, 'vercel-labs/skills'),
    makeSkill('handmade', 'cursor'),
  ]
  const visibleNames = (
    overrides: Parameters<typeof buildState>[0],
  ): SkillName[] =>
    selectVisibleSkillNames(
      buildState({ skills: mixedSkills, ...overrides }) as never,
    )

  test('excluding a repository hides its skills and keeps the skills with no repository', () => {
    // Act
    const names = visibleNames({
      sourceFilterMode: 'exclude',
      selectedSources: [IMPECCABLE],
    })

    // Assert
    expect(names).toEqual(['find-skills', 'handmade'])
  })

  test('excluding Local hides only the skills with no recorded repository', () => {
    // Act
    const names = visibleNames({
      sourceFilterMode: 'exclude',
      selectedSources: ['Local'],
    })

    // Assert
    expect(names).toEqual(['design-critique', 'design-polish', 'find-skills'])
  })

  test('including only Local shows only the skills with no recorded repository', () => {
    // Act
    const names = visibleNames({ selectedSources: ['Local'] })

    // Assert
    expect(names).toEqual(['handmade'])
  })

  test('Include and Exclude with the same ticks split an agent view in two', () => {
    // Arrange
    const selectedSources: SourceKey[] = [VERCEL, 'Local']

    // Act
    const included = visibleNames({
      selectedAgentId: 'cursor',
      selectedSources,
    })
    const excluded = visibleNames({
      selectedAgentId: 'cursor',
      selectedSources,
      sourceFilterMode: 'exclude',
    })

    // Assert
    expect(included).toEqual(['find-skills', 'handmade'])
    expect(excluded).toEqual(['design-critique', 'design-polish'])
  })

  test('Exclude with no ticks shows every skill', () => {
    // Act
    const names = visibleNames({ sourceFilterMode: 'exclude' })

    // Assert
    expect(names).toEqual([
      'design-critique',
      'design-polish',
      'find-skills',
      'handmade',
    ])
  })

  test('a repository that first appears after a refresh is visible in Exclude', () => {
    // Act
    const names = visibleNames({
      skills: [
        ...mixedSkills,
        makeSkill('brand-new', 'cursor', false, 'new/repo'),
      ],
      sourceFilterMode: 'exclude',
      selectedSources: [VERCEL, IMPECCABLE, 'Local'],
    })

    // Assert
    expect(names).toEqual(['brand-new'])
  })

  test('orphan mode in the source view pauses an exclusion', () => {
    // Arrange
    const orphan: Skill = {
      ...makeSkill('lost', 'cursor', false, 'pbakaus/impeccable'),
      isOrphan: true,
      isSource: false,
    }

    // Act
    const names = visibleNames({
      skills: [...mixedSkills, orphan],
      skillTypeFilter: 'orphan',
      sourceFilterMode: 'exclude',
      selectedSources: [IMPECCABLE],
    })

    // Assert
    expect(names).toEqual(['lost'])
  })

  test('a skill ticked for delete and then excluded is not a delete target', () => {
    // Act
    const targets = selectSelectedVisibleNames(
      buildState({
        skills: mixedSkills,
        selectedSkillNames: [
          toSkillName('design-polish'),
          toSkillName('find-skills'),
        ],
        sourceFilterMode: 'exclude',
        selectedSources: [IMPECCABLE],
      }) as never,
    )

    // Assert
    expect(targets).toEqual(['find-skills'])
  })

  test('the search field suggests only sources the exclusion still shows', () => {
    // Act
    const suggestions = selectRepoSearchSuggestions(
      buildState({
        skills: mixedSkills,
        sourceFilterMode: 'exclude',
        selectedSources: [IMPECCABLE, 'Local'],
      }) as never,
    )

    // Assert
    expect(suggestions).toEqual(['vercel-labs/skills'])
  })

  test('the hidden count follows the category and ignores the search text', () => {
    // Arrange — one of the two excluded skills is in the Design category
    const bookmarks: BookmarkedSkill[] = [
      {
        name: toSkillName('design-polish'),
        repo: IMPECCABLE,
        url: toHttpUrl('https://github.com/pbakaus/impeccable'),
        bookmarkedAt: toIsoTimestamp('2026-01-01T00:00:00.000Z'),
        categoryId: toBookmarkCategoryId('frontend-design'),
      },
    ]
    const exclusion = {
      skills: mixedSkills,
      bookmarks,
      sourceFilterMode: 'exclude',
      selectedSources: [IMPECCABLE],
      searchQuery: 'no such skill',
    } as const satisfies Parameters<typeof buildState>[0]

    // Act
    const inAllCategories = selectSourceFilterViewModel(
      buildState({
        ...exclusion,
        selectedSources: [...exclusion.selectedSources],
      }) as never,
    )
    const inDesign = selectSourceFilterViewModel(
      buildState({
        ...exclusion,
        selectedSources: [...exclusion.selectedSources],
        installedCategoryFilter: 'frontend-design',
      }) as never,
    )

    // Assert
    expect(inAllCategories.excludedCount).toBe(2)
    expect(inDesign.excludedCount).toBe(1)
  })

  test.each<{ mode: SourceFilterMode; selectedSources: SourceKey[] }>([
    { mode: 'exclude', selectedSources: [IMPECCABLE] },
    { mode: 'include', selectedSources: [VERCEL] },
  ])(
    'counts the search matches only the repository filter hides, in $mode',
    ({ mode, selectedSources }) => {
      // Arrange — "polish" matches one skill, of pbakaus/impeccable
      const state = buildState({
        skills: mixedSkills,
        sourceFilterMode: mode,
        selectedSources,
        searchQuery: 'polish',
      })

      // Act
      const hiddenMatches = selectSourceHiddenMatchCount(state as never)

      // Assert
      expect(selectFilteredSkillCount(state as never)).toBe(0)
      expect(hiddenMatches).toBe(1)
    },
  )
})

describe('selectSourceFilterViewModel', () => {
  test('shows the "All repos" trigger and a generic aria-label when nothing is ticked', () => {
    // Arrange — one repo skill in the cursor view, but no include filter yet
    const skills = [makeSkill('a', 'cursor', false, 'vercel-labs/skills')]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      selectedSources: [],
    })

    // Act
    const viewModel = selectSourceFilterViewModel(state as never)

    // Assert — empty-state defaults; the lone facet repo renders unchecked
    expect(viewModel.triggerLabel).toBe('All repos')
    expect(viewModel.triggerAriaLabel).toBe(
      'All repos. Filter by source repository',
    )
    expect(viewModel.summary).toBeNull()
    expect(viewModel.localHiddenCount).toBe(0)
    expect(viewModel.dropdownRows).toEqual([
      { source: repositoryId('vercel-labs/skills'), count: 1, checked: false },
    ])
  })

  test('names the single ticked repo in the trigger, aria-label, and checkbox tick', () => {
    // Arrange — two skills from one repo, that repo ticked
    const skills = [
      makeSkill('a', 'cursor', false, 'vercel-labs/skills'),
      makeSkill('b', 'cursor', false, 'vercel-labs/skills'),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      selectedSources: [repositoryId('vercel-labs/skills')],
    })

    // Act
    const viewModel = selectSourceFilterViewModel(state as never)

    // Assert — single-repo phrasing; row is checked and the bulk-confirm scope holds it
    expect(viewModel.triggerLabel).toBe('vercel-labs/skills')
    expect(viewModel.triggerAriaLabel).toBe(
      'vercel-labs/skills. Filtering by source repository vercel-labs/skills',
    )
    expect(viewModel.summary).toEqual({
      mode: 'include',
      sources: [repositoryId('vercel-labs/skills')],
      localHiddenCount: 0,
    })
    expect(viewModel.dropdownRows).toEqual([
      { source: repositoryId('vercel-labs/skills'), count: 2, checked: true },
    ])
  })

  test('collapses the trigger to "N repos" and spells out the aria-label for multiple ticks', () => {
    // Arrange — one skill per repo, both repos ticked
    const skills = [
      makeSkill('a', 'cursor', false, 'vercel-labs/skills'),
      makeSkill('b', 'cursor', false, 'pbakaus/impeccable'),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      selectedSources: [
        repositoryId('vercel-labs/skills'),
        repositoryId('pbakaus/impeccable'),
      ],
    })

    // Act
    const viewModel = selectSourceFilterViewModel(state as never)

    // Assert — compact count label; aria spells each repo in selection order
    expect(viewModel.triggerLabel).toBe('2 repos')
    expect(viewModel.triggerAriaLabel).toBe(
      '2 repos. Filtering by 2 source repositories: vercel-labs/skills, pbakaus/impeccable',
    )
    // Every facet repo is ticked → "Select all" is pointless
    expect(viewModel.isSelectAllDisabled).toBe(true)
  })

  test('summarizes the overflow as "and N more" when the aria-label exceeds the spelled-repo cap', () => {
    // Arrange — four repos ticked, one past SOURCE_FILTER_MAX_VISIBLE_REPOS (3),
    // so the screen-reader label must name the first three then summarize the
    // remainder instead of reading an unbounded list.
    const skills = [
      makeSkill('a', 'cursor', false, 'aaa/repo'),
      makeSkill('b', 'cursor', false, 'bbb/repo'),
      makeSkill('c', 'cursor', false, 'ccc/repo'),
      makeSkill('d', 'cursor', false, 'ddd/repo'),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      selectedSources: [
        repositoryId('aaa/repo'),
        repositoryId('bbb/repo'),
        repositoryId('ccc/repo'),
        repositoryId('ddd/repo'),
      ],
    })

    // Act
    const viewModel = selectSourceFilterViewModel(state as never)

    // Assert — first three repos spelled in selection order, fourth folded into "and 1 more"
    expect(viewModel.triggerAriaLabel).toBe(
      '4 repos. Filtering by 4 source repositories: aaa/repo, bbb/repo, ccc/repo, and 1 more',
    )
  })

  test('keeps a ticked repo with zero remaining rows in the dropdown but out of the bulk-confirm scope', () => {
    // A repo the user ticked that no longer backs any visible facet row (here a
    // not-yet-pruned stale id) must still render — checked — so the user can
    // untick it; but it must be excluded from the bulk-confirm scope snapshot.
    // Arrange
    const skills = [makeSkill('a', 'cursor', false, 'vercel-labs/skills')]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      selectedSources: [
        repositoryId('vercel-labs/skills'),
        repositoryId('stale/removed-repo'),
      ],
    })

    // Act
    const viewModel = selectSourceFilterViewModel(state as never)

    // Assert — stale repo sorts first (alpha), count 0, still checked…
    expect(viewModel.dropdownRows).toEqual([
      { source: repositoryId('stale/removed-repo'), count: 0, checked: true },
      { source: repositoryId('vercel-labs/skills'), count: 1, checked: true },
    ])
    // …but only the facet-backed repo survives into the actionable scope
    expect(viewModel.summary).toEqual({
      mode: 'include',
      sources: [repositoryId('vercel-labs/skills')],
      localHiddenCount: 0,
    })
  })

  test('counts source-less local skills suppressed by an active repo filter', () => {
    // Arrange — cursor view: one repo skill plus two source-less local skills,
    // repo filter active
    const skills = [
      makeSkill('linked', 'cursor', false, 'vercel-labs/skills'),
      makeSkill('local-one', 'cursor', true),
      makeSkill('local-two', 'cursor', true),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      selectedSources: [repositoryId('vercel-labs/skills')],
    })

    // Act
    const viewModel = selectSourceFilterViewModel(state as never)

    // Assert — both locals are hidden by the include filter
    expect(viewModel.localHiddenCount).toBe(2)
  })

  test('reports zero hidden locals when no repo filter is active', () => {
    // Arrange — same source-less locals, but the include filter is empty
    const skills = [
      makeSkill('linked', 'cursor', false, 'vercel-labs/skills'),
      makeSkill('local-one', 'cursor', true),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      selectedSources: [],
    })

    // Act
    const viewModel = selectSourceFilterViewModel(state as never)

    // Assert — nothing is "hidden" because the filter is showing everything
    expect(viewModel.localHiddenCount).toBe(0)
  })

  test('lists only Local, with nothing to select all of, when no skill has a repository', () => {
    // Arrange — only skills with no recorded repository exist
    const skills = [makeSkill('local-only', 'cursor', true)]
    const state = buildState({ skills, selectedAgentId: 'cursor' })

    // Act
    const viewModel = selectSourceFilterViewModel(state as never)

    // Assert
    expect(viewModel.dropdownRows).toEqual([
      { source: 'Local', count: 1, checked: false },
    ])
    expect(viewModel.isSelectAllDisabled).toBe(true)
  })

  test('has no menu rows when the view has no skills and nothing is ticked', () => {
    // Arrange
    const state = buildState({ skills: [], selectedAgentId: 'cursor' })

    // Act
    const viewModel = selectSourceFilterViewModel(state as never)

    // Assert — the menu shows "No source repositories"
    expect(viewModel.dropdownRows).toEqual([])
  })

  test('keeps a ticked Local row after the view loses its last skill without a repository', () => {
    // Arrange — ticked under another agent; this view has repository skills only
    const skills = [makeSkill('task', 'cursor', false, 'zed/skills')]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      selectedSources: ['Local'],
    })

    // Act
    const viewModel = selectSourceFilterViewModel(state as never)

    // Assert — last in the list, count 0, still there to untick
    expect(viewModel.dropdownRows).toEqual([
      { source: repositoryId('zed/skills'), count: 1, checked: false },
      { source: 'Local', count: 0, checked: true },
    ])
  })

  test.each<{
    selectedSources: SourceKey[]
    mode: SourceFilterMode
    triggerLabel: string
    triggerAriaLabel: string
  }>([
    {
      selectedSources: ['Local'],
      mode: 'include',
      triggerLabel: 'Local',
      triggerAriaLabel:
        'Local. Filtering by skills with no recorded repository',
    },
    {
      selectedSources: [repositoryId('a/one'), 'Local'],
      mode: 'include',
      triggerLabel: '1 repo + Local',
      triggerAriaLabel:
        '1 repo + Local. Filtering by source repository a/one, and Local',
    },
    {
      selectedSources: ['Local', repositoryId('a/one'), repositoryId('b/two')],
      mode: 'include',
      triggerLabel: '2 repos + Local',
      triggerAriaLabel:
        '2 repos + Local. Filtering by 2 source repositories: a/one, b/two, and Local',
    },
    {
      selectedSources: [repositoryId('a/one'), 'Local'],
      mode: 'exclude',
      triggerLabel: '2 excluded',
      triggerAriaLabel: '2 excluded. Excluding skills from a/one and Local',
    },
    {
      selectedSources: [
        repositoryId('a/one'),
        repositoryId('b/two'),
        repositoryId('c/three'),
        repositoryId('d/four'),
        'Local',
      ],
      mode: 'exclude',
      triggerLabel: '5 excluded',
      triggerAriaLabel: '5 excluded. Excluding skills from 4 repos and Local',
    },
    {
      selectedSources: [],
      mode: 'exclude',
      triggerLabel: 'All repos',
      triggerAriaLabel: 'All repos. Filter by source repository',
    },
  ])(
    'labels the trigger "$triggerLabel" in $mode mode for $selectedSources',
    ({ selectedSources, mode, triggerLabel, triggerAriaLabel }) => {
      // Arrange
      const state = buildState({ selectedSources, sourceFilterMode: mode })

      // Act
      const viewModel = selectSourceFilterViewModel(state as never)

      // Assert
      expect(viewModel.triggerLabel).toBe(triggerLabel)
      expect(viewModel.triggerAriaLabel).toBe(triggerAriaLabel)
    },
  )

  test('stops counting hidden locals once Local is one of the included sources', () => {
    // Arrange
    const skills = [
      makeSkill('linked', 'cursor', false, 'vercel-labs/skills'),
      makeSkill('handmade', 'cursor'),
    ]
    const state = buildState({
      skills,
      selectedSources: [repositoryId('vercel-labs/skills'), 'Local'],
    })

    // Act
    const viewModel = selectSourceFilterViewModel(state as never)

    // Assert
    expect(viewModel.localHiddenCount).toBe(0)
  })

  test('gives the delete dialog only the excluded sources in view, and no "Select all"', () => {
    // Arrange — other/repo backs no skill here
    const skills = [
      makeSkill('linked', 'cursor', false, 'vercel-labs/skills'),
      makeSkill('handmade', 'cursor'),
    ]
    const state = buildState({
      skills,
      sourceFilterMode: 'exclude',
      selectedSources: [repositoryId('other/repo'), 'Local'],
    })

    // Act
    const viewModel = selectSourceFilterViewModel(state as never)

    // Assert
    expect(viewModel.summary).toEqual({ mode: 'exclude', sources: ['Local'] })
    expect(viewModel.isSelectAllDisabled).toBe(true)
  })

  test('tells the delete dialog that Local cannot be trusted while the lock file is unreadable', () => {
    // Arrange — the scanner could not read which repository the skill came from
    const state = buildState({
      skills: [
        { ...makeSkill('recorded', 'cursor'), isSourceUnreadable: true },
      ],
      selectedSources: ['Local'],
    })

    // Act
    const viewModel = selectSourceFilterViewModel(state as never)

    // Assert
    expect(viewModel.summary).toEqual({
      mode: 'include',
      sources: ['Local'],
      localHiddenCount: 0,
      hasUnreadableSource: true,
    })
  })

  test('gives the delete dialog nothing to say when no excluded source is in view', () => {
    // Arrange
    const skills = [makeSkill('linked', 'cursor', false, 'vercel-labs/skills')]
    const state = buildState({
      skills,
      sourceFilterMode: 'exclude',
      selectedSources: [repositoryId('other/repo')],
    })

    // Act
    const viewModel = selectSourceFilterViewModel(state as never)

    // Assert
    expect(viewModel.summary).toBeNull()
    expect(viewModel.excludedCount).toBe(0)
  })

  test('leaves "Select all" enabled while at least one facet repo is unticked', () => {
    // Arrange — two facet repos, only one ticked
    const skills = [
      makeSkill('a', 'cursor', false, 'vercel-labs/skills'),
      makeSkill('b', 'cursor', false, 'pbakaus/impeccable'),
    ]
    const state = buildState({
      skills,
      selectedAgentId: 'cursor',
      selectedSources: [repositoryId('vercel-labs/skills')],
    })

    // Act
    const viewModel = selectSourceFilterViewModel(state as never)

    // Assert — there is still a repo left to add, so the action stays live
    expect(viewModel.isSelectAllDisabled).toBe(false)
  })
})

describe('selectRepoSearchSuggestions', () => {
  test('lists every repo in view A→Z with Local last when a source-less skill is present', () => {
    // Arrange
    const skills = [
      makeSkill('z-task', 'cursor', false, 'vercel-labs/skills'),
      makeSkill('a-task', 'cursor', false, 'microsoft/azure-skills'),
      makeSkill('handmade', 'cursor'), // no source → "Local"
    ]
    const state = buildState({ skills })

    // Act
    const suggestions = selectRepoSearchSuggestions(state as never)

    // Assert
    expect(suggestions).toEqual([
      'microsoft/azure-skills',
      'vercel-labs/skills',
      'Local',
    ])
  })

  test('suggests only repositories with a skill in the active category', () => {
    // Arrange — the Design category holds one of the three skills
    const state = buildState({
      skills: [
        makeSkill('design-polish', 'cursor', false, 'pbakaus/impeccable'),
        makeSkill('task', 'cursor', false, 'vercel-labs/skills'),
        makeSkill('handmade', 'cursor'),
      ],
      bookmarks: [
        {
          name: toSkillName('design-polish'),
          repo: repositoryId('pbakaus/impeccable'),
          url: toHttpUrl('https://github.com/pbakaus/impeccable'),
          bookmarkedAt: toIsoTimestamp('2026-01-01T00:00:00.000Z'),
          categoryId: toBookmarkCategoryId('frontend-design'),
        },
      ],
      installedCategoryFilter: 'frontend-design',
    })

    // Act
    const suggestions = selectRepoSearchSuggestions(state as never)

    // Assert — a pick from the other two would find nothing
    expect(suggestions).toEqual(['pbakaus/impeccable'])
  })

  test('omits Local when every skill in view has a source repo', () => {
    // Arrange
    const skills = [makeSkill('task', 'cursor', false, 'vercel-labs/skills')]
    const state = buildState({ skills })

    // Act
    const suggestions = selectRepoSearchSuggestions(state as never)

    // Assert
    expect(suggestions).toEqual(['vercel-labs/skills'])
  })

  test('narrows suggestions to entries containing the typed query, case-insensitively', () => {
    // Arrange
    const skills = [
      makeSkill('task', 'cursor', false, 'vercel-labs/skills'),
      makeSkill('azure', 'cursor', false, 'microsoft/azure-skills'),
      makeSkill('handmade', 'cursor'),
    ]
    const state = buildState({ skills, searchQuery: 'MICRO' })

    // Act
    const suggestions = selectRepoSearchSuggestions(state as never)

    // Assert — Local drops out too: "Local" does not contain "micro"
    expect(suggestions).toEqual(['microsoft/azure-skills'])
  })

  test('keeps offering Local for a partial query like "loc" so the keyword stays discoverable', () => {
    // Arrange — rows only match the full "Local" keyword, so the suggestion
    // list is how a user completes it.
    const skills = [
      makeSkill('task', 'cursor', false, 'vercel-labs/skills'),
      makeSkill('handmade', 'cursor'),
    ]
    const state = buildState({ skills, searchQuery: 'loc' })

    // Act
    const suggestions = selectRepoSearchSuggestions(state as never)

    // Assert
    expect(suggestions).toEqual(['Local'])
  })

  test('offers only the ticked repos while the repo include filter is active', () => {
    // Arrange — the include filter hides the other repos and every Local row,
    // so suggesting them would guarantee an empty result.
    const skills = [
      makeSkill('a', 'cursor', false, 'vercel-labs/skills'),
      makeSkill('b', 'cursor', false, 'pbakaus/impeccable'),
      makeSkill('handmade', 'cursor'),
    ]
    const state = buildState({
      skills,
      selectedSources: [repositoryId('pbakaus/impeccable')],
    })

    // Act
    const suggestions = selectRepoSearchSuggestions(state as never)

    // Assert
    expect(suggestions).toEqual(['pbakaus/impeccable'])
  })
})
