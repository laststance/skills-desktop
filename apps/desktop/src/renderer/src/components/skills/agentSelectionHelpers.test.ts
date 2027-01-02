import { describe, expect, test } from 'vitest'

import type { Agent, Skill, SymlinkInfo } from '@/shared/types'
import {
  toAbsolutePath,
  toSkillCount,
  toSkillName,
  toSymlinkCount,
} from '@/shared/types'

import {
  buildTargetAgentOptions,
  getSkillFolderForAction,
  getTargetAgentsForSelection,
} from './agentSelectionHelpers'

/**
 * Creates a minimal Agent object for selection-helper unit tests.
 * @param overrides - Test-specific fields.
 * @returns Agent fixture with stable defaults.
 */
function makeAgent(overrides: Partial<Agent> & Pick<Agent, 'id'>): Agent {
  return {
    id: overrides.id,
    name: overrides.name ?? ('Agent' as Agent['name']),
    path: toAbsolutePath(overrides.path ?? '/tmp/skills'),
    exists: overrides.exists ?? true,
    skillCount: toSkillCount(overrides.skillCount ?? 0),
    localSkillCount: toSkillCount(overrides.localSkillCount ?? 0),
  }
}

describe('getTargetAgentsForSelection', () => {
  test('lists installed agents ahead of not-installed ones in the picker', () => {
    // Arrange
    const agents: Agent[] = [
      makeAgent({ id: 'cursor', exists: true }),
      makeAgent({ id: 'amp', exists: false }),
      makeAgent({ id: 'codex', exists: true }),
      makeAgent({ id: 'augment', exists: false }),
    ]

    // Act
    const result = getTargetAgentsForSelection(agents)

    // Assert
    expect(result.map((agent) => agent.id)).toEqual([
      'cursor',
      'codex',
      'amp',
      'augment',
    ])
  })

  test('hides the source agent from its own copy-target list', () => {
    // Arrange
    const agents: Agent[] = [
      makeAgent({ id: 'claude-code', exists: true }),
      makeAgent({ id: 'cursor', exists: true }),
      makeAgent({ id: 'amp', exists: false }),
    ]

    // Act
    const result = getTargetAgentsForSelection(agents, {
      excludeAgentId: 'claude-code',
    })

    // Assert
    expect(result.map((agent) => agent.id)).toEqual(['cursor', 'amp'])
  })

  test('keeps every agent selectable when no source agent is excluded', () => {
    // Arrange
    const agents: Agent[] = [
      makeAgent({ id: 'claude-code', exists: true }),
      makeAgent({ id: 'cursor', exists: true }),
      makeAgent({ id: 'amp', exists: false }),
    ]

    // Act
    const result = getTargetAgentsForSelection(agents, {})

    // Assert
    expect(result.map((agent) => agent.id)).toEqual([
      'claude-code',
      'cursor',
      'amp',
    ])
  })
})

/**
 * Creates one agent's slot of a skill.
 * @param overrides - At minimum the agent and the status.
 * @returns A link of that agent, unless `isLocal` says folder.
 * @example makeSlot({ agentId: 'cursor', status: 'broken' })
 */
function makeSlot(
  overrides: Partial<SymlinkInfo> & Pick<SymlinkInfo, 'agentId' | 'status'>,
): SymlinkInfo {
  return {
    agentName: 'Agent' as SymlinkInfo['agentName'],
    linkPath: toAbsolutePath(`/home/.${overrides.agentId}/skills/task`),
    isLocal: false,
    ...overrides,
  }
}

/**
 * Creates a skill whose shared folder is in `~/.agents/skills`.
 * @param symlinks - What each agent has under its name.
 * @example makeSkill([makeSlot({ agentId: 'cursor', status: 'valid' })])
 */
function makeSkill(symlinks: SymlinkInfo[]): Skill {
  return {
    name: toSkillName('task'),
    description: '',
    path: toAbsolutePath('/home/.agents/skills/task'),
    symlinkCount: toSymlinkCount(0),
    symlinks,
    isSource: true,
    isOrphan: false,
  }
}

describe('buildTargetAgentOptions', () => {
  test('lists a ticked agent, a free one and one that is not installed', () => {
    // Arrange
    const agents = [
      makeAgent({ id: 'amp', exists: false, name: 'Amp' }),
      makeAgent({ id: 'codex', name: 'Codex' }),
      makeAgent({ id: 'cursor', name: 'Cursor' }),
    ]

    // Act
    const rows = buildTargetAgentOptions(agents, {
      skill: makeSkill([]),
      selectedAgentId: null,
      pickedAgentIds: ['codex'],
      isDisabled: false,
    })

    // Assert
    expect(rows).toEqual([
      {
        agentId: 'codex',
        name: 'Codex',
        checked: true,
        disabled: false,
        secondaryLabel: undefined,
      },
      {
        agentId: 'cursor',
        name: 'Cursor',
        checked: false,
        disabled: false,
        secondaryLabel: undefined,
      },
      {
        agentId: 'amp',
        name: 'Amp',
        checked: false,
        disabled: false,
        secondaryLabel: 'not installed',
      },
    ])
  })

  test('ticks and locks every agent that already has something there, with the reason', () => {
    // Arrange — Warp is not installed any more, and its broken link still counts
    const agents = [
      makeAgent({ id: 'claude-code' }),
      makeAgent({ id: 'cursor' }),
      makeAgent({ id: 'codex' }),
      makeAgent({ id: 'warp', exists: false }),
    ]

    // Act
    const rows = buildTargetAgentOptions(agents, {
      skill: makeSkill([
        makeSlot({ agentId: 'claude-code', status: 'valid', isLocal: true }),
        makeSlot({ agentId: 'cursor', status: 'valid' }),
        makeSlot({ agentId: 'codex', status: 'inaccessible' }),
        makeSlot({ agentId: 'warp', status: 'broken' }),
      ]),
      selectedAgentId: null,
      pickedAgentIds: [],
      isDisabled: false,
    })

    // Assert
    expect(
      rows.map(({ agentId, checked, disabled, secondaryLabel }) => [
        agentId,
        checked,
        disabled,
        secondaryLabel,
      ]),
    ).toEqual([
      ['claude-code', true, true, 'local'],
      ['cursor', true, true, 'linked'],
      ['codex', true, true, 'manual review required'],
      ['warp', true, true, 'broken link'],
    ])
  })

  test('leaves the agent of the current view out', () => {
    // Act
    const rows = buildTargetAgentOptions(
      [makeAgent({ id: 'cursor' }), makeAgent({ id: 'codex' })],
      {
        skill: makeSkill([makeSlot({ agentId: 'cursor', status: 'valid' })]),
        selectedAgentId: 'cursor',
        pickedAgentIds: [],
        isDisabled: false,
      },
    )

    // Assert
    expect(rows.map(({ agentId }) => agentId)).toEqual(['codex'])
  })

  test('locks the free agents too while the action runs', () => {
    // Act
    const rows = buildTargetAgentOptions([makeAgent({ id: 'codex' })], {
      skill: makeSkill([]),
      selectedAgentId: null,
      pickedAgentIds: ['codex'],
      isDisabled: true,
    })

    // Assert
    expect(rows[0]).toMatchObject({ checked: true, disabled: true })
  })
})

describe('getSkillFolderForAction', () => {
  // Claude Code has its own folder, Cursor a link, Codex a dead link.
  const skill = makeSkill([
    makeSlot({ agentId: 'claude-code', status: 'valid', isLocal: true }),
    makeSlot({ agentId: 'cursor', status: 'valid' }),
    makeSlot({ agentId: 'codex', status: 'broken' }),
  ])

  test.each([
    { view: null, folder: '/home/.agents/skills/task' },
    { view: 'claude-code', folder: '/home/.claude-code/skills/task' },
    { view: 'cursor', folder: '/home/.cursor/skills/task' },
    { view: 'codex', folder: null },
    { view: 'warp', folder: null },
  ] as const)('takes $folder in the view of $view', ({ view, folder }) => {
    // Act + Assert
    expect(getSkillFolderForAction(skill, view)).toBe(folder)
  })
})
