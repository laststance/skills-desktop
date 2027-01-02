import { match, P } from 'ts-pattern'

import type {
  AbsolutePath,
  Agent,
  AgentId,
  Skill,
  SymlinkInfo,
} from '@/shared/types'

/**
 * Why an agent cannot get a symlink or a copy.
 * - `linked`: a valid symlink already exists
 * - `local`: a real directory already exists in the agent's skills dir
 * - `broken`: a broken symlink occupies the destination path
 * - `inaccessible`: a symlink exists but needs manual filesystem review
 */
type OccupiedAgentReason = 'linked' | 'local' | 'broken' | 'inaccessible'

interface TargetAgentOption {
  agentId: AgentId
  name: Agent['name']
  checked: boolean
  disabled: boolean
  secondaryLabel?: string
}

const OCCUPIED_AGENT_REASON_LABELS: Record<OccupiedAgentReason, string> = {
  linked: 'linked',
  local: 'local',
  broken: 'broken link',
  inaccessible: 'manual review required',
}

/**
 * Returns the agents that the Create symlink and Copy dialogs list.
 * Installed agents are listed first for quick access, then not-installed
 * agents so users can still prepare skills directories ahead of installation.
 *
 * @param agents - Full agent list from Redux state.
 * @param options - Optional filtering options.
 * @returns
 * - Agents eligible for selection, ordered as installed -> not installed.
 *
 * @example
 * getTargetAgentsForSelection(
 *   [
 *     { id: 'cursor', exists: true } as Agent,
 *     { id: 'amp', exists: false } as Agent,
 *   ],
 * )
 * // => [cursor, amp]
 *
 * @example
 * getTargetAgentsForSelection(agents, { excludeAgentId: 'claude-code' })
 * // => all except claude-code
 */
export function getTargetAgentsForSelection(
  agents: Agent[],
  options: { excludeAgentId?: AgentId | null } = {},
): Agent[] {
  const { excludeAgentId = null } = options
  // excludeAgentId is AgentId | null.
  const filteredAgents = match(excludeAgentId)
    .with(null, () => agents)
    .with(P.nonNullable, (excludeAgentId) =>
      agents.filter((agent) => agent.id !== excludeAgentId),
    )
    .exhaustive()
  const installedAgents = filteredAgents.filter((agent) => agent.exists)
  const notInstalledAgents = filteredAgents.filter((agent) => !agent.exists)

  return [...installedAgents, ...notInstalledAgents]
}

/**
 * Collapse per-agent skill state into one occupancy reason map for selection UIs.
 * Any existing destination entry should block both actions because the main-process
 * filesystem operations would otherwise fail with `EEXIST`.
 *
 * @param symlinks - Per-agent skill state from the scanned Skill model.
 * @returns AgentId -> occupied reason for every blocked destination.
 * @example
 * getOccupiedAgentReasonById([
 *   { agentId: 'cursor', status: 'valid', isLocal: false } as SymlinkInfo,
 *   { agentId: 'codex', status: 'broken', isLocal: false } as SymlinkInfo,
 * ])
 * // => Map { 'cursor' => 'linked', 'codex' => 'broken' }
 */
function getOccupiedAgentReasonById(
  symlinks: SymlinkInfo[],
): Map<AgentId, OccupiedAgentReason> {
  const occupiedAgentReasonById = new Map<AgentId, OccupiedAgentReason>()

  for (const symlink of symlinks) {
    occupiedAgentReasonById.set(
      symlink.agentId,
      getOccupiedAgentReason(symlink),
    )
  }

  return occupiedAgentReasonById
}

/**
 * Convert an occupied-agent reason into the UI label shown beside the agent name.
 * @param occupiedReason - Reason the destination is unavailable.
 * @returns Human-readable status text for the modal row.
 * @example
 * getOccupiedAgentReasonLabel('linked') // => "linked"
 */
function getOccupiedAgentReasonLabel(
  occupiedReason: OccupiedAgentReason,
): string {
  return OCCUPIED_AGENT_REASON_LABELS[occupiedReason]
}

/**
 * Pick the secondary label shown beside an agent row.
 * Occupancy outranks the "not installed" hint because it explains why the
 * destination cannot be selected.
 *
 * @param params.occupiedReason - Existing destination state, if any.
 * @param params.exists - Whether the agent's skills directory exists.
 * @returns Human-readable status text, or undefined for a selectable row.
 * @example
 * getTargetAgentSecondaryLabel({ occupiedReason: 'broken', exists: true }) // => "broken link"
 */
function getTargetAgentSecondaryLabel(params: {
  occupiedReason: OccupiedAgentReason | undefined
  exists: boolean
}): string | undefined {
  const { occupiedReason, exists } = params

  // occupiedReason is OccupiedAgentReason | undefined.
  return match(occupiedReason)
    .with(P.nonNullable, (occupiedReason) =>
      getOccupiedAgentReasonLabel(occupiedReason),
    )
    .with(undefined, () => {
      // exists is boolean.
      return match(exists)
        .with(false, () => 'not installed')
        .with(true, () => undefined)
        .exhaustive()
    })
    .exhaustive()
}

/**
 * Build the agent rows of {@link AgentTargetDialog}: what is ticked, what is taken
 * and why. Keeps that decision out of the markup, so it can be tested alone.
 *
 * @param agents - Full agent list from Redux state.
 * @param options.skill - Skill of the dialog; its slots say which agents are taken.
 * @param options.selectedAgentId - Agent of the current view, which is left out.
 * @param options.pickedAgentIds - Agents the user ticked.
 * @param options.isDisabled - True while nothing can be ticked at all.
 * @returns One row per agent, installed agents first.
 * @example
 * buildTargetAgentOptions(agents, { skill, selectedAgentId: null, pickedAgentIds: ['codex'], isDisabled: false })
 * // => [{ agentId: 'codex', name: 'Codex', checked: true, disabled: false, secondaryLabel: undefined }, …]
 */
export function buildTargetAgentOptions(
  agents: Agent[],
  options: {
    skill: Skill
    selectedAgentId: AgentId | null
    pickedAgentIds: readonly AgentId[]
    isDisabled: boolean
  },
): TargetAgentOption[] {
  const occupiedReasonById = getOccupiedAgentReasonById(options.skill.symlinks)
  return getTargetAgentsForSelection(agents, {
    excludeAgentId: options.selectedAgentId,
  }).map((agent) => {
    const occupiedReason = occupiedReasonById.get(agent.id)
    const isOccupied = occupiedReason !== undefined
    return {
      agentId: agent.id,
      name: agent.name,
      checked: isOccupied || options.pickedAgentIds.includes(agent.id),
      disabled: isOccupied || options.isDisabled,
      secondaryLabel: getTargetAgentSecondaryLabel({
        occupiedReason,
        exists: agent.exists,
      }),
    }
  })
}

/**
 * Find the folder that Copy takes and Create symlink points to. Two agents can hold
 * different skills under one name, and `skill.path` is only the first one found, so
 * an agent view uses what that agent has.
 * @param skill - Skill of the card or Tree row.
 * @param selectedAgentId - Agent of the current view, or null in the global view.
 * @returns
 * - `skill.path` in the global view
 * - the folder or link of the agent in its view; the main process follows a link
 * - null when that agent does not have the skill, or only a link that leads nowhere
 * @example
 * getSkillFolderForAction(skill, null) // => '/Users/me/.agents/skills/task'
 * getSkillFolderForAction(skill, 'cursor') // => '/Users/me/.cursor/skills/task'
 */
export function getSkillFolderForAction(
  skill: Pick<Skill, 'path' | 'symlinks'>,
  selectedAgentId: AgentId | null,
): AbsolutePath | null {
  // selectedAgentId is AgentId | null.
  return match(selectedAgentId)
    .with(null, () => skill.path)
    .with(
      P.nonNullable,
      (selectedAgentId) =>
        skill.symlinks.find(
          ({ agentId, status }) =>
            agentId === selectedAgentId && status === 'valid',
        )?.linkPath ?? null,
    )
    .exhaustive()
}

/**
 * Say what occupies the destination path of an agent that has a slot.
 * @param symlink - One agent's relationship to the current skill.
 * @returns
 * - `linked`: valid symlink already present
 * - `local`: local skill directory already present
 * - `broken`: broken symlink still occupies the destination path
 * - `inaccessible`: target cannot be verified; manual review required
 * @example
 * getOccupiedAgentReason({ status: 'broken', isLocal: false } as SymlinkInfo)
 * // => "broken"
 */
function getOccupiedAgentReason(symlink: SymlinkInfo): OccupiedAgentReason {
  // symlink.isLocal is boolean.
  return match(symlink.isLocal)
    .returnType<OccupiedAgentReason>()
    .with(true, () => 'local')
    .with(false, () => {
      // symlink.status is 'valid' | 'broken' | 'inaccessible'.
      return match(symlink.status)
        .returnType<OccupiedAgentReason>()
        .with('valid', () => 'linked')
        .with('broken', () => 'broken')
        .with('inaccessible', () => 'inaccessible')
        .exhaustive()
    })
    .exhaustive()
}
