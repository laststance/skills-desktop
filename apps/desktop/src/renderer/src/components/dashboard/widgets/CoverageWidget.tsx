import { FolderDot, Link2 } from 'lucide-react'
import type React from 'react'
import { match, P } from 'ts-pattern'

import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import { selectAgentItems } from '@/renderer/src/redux/slices/agentsSlice'
import { selectSkillsItems } from '@/renderer/src/redux/slices/skillsSlice'
import { selectAgent } from '@/renderer/src/redux/slices/uiSlice'
import type { Agent, AgentId, SkillCount } from '@/shared/types'
import { toSkillCount } from '@/shared/types'

// ----------------------------------------------------------------------------
// Pure helpers
// ----------------------------------------------------------------------------

interface CoverageRow {
  agent: Agent
  /** Total = symlinked + local — what shows up in that agent's skills dir. */
  total: SkillCount
  /** Symlinked-from-source count (already on `agent.skillCount`). */
  linked: SkillCount
  /** Locally-created skills in that agent's directory. */
  local: SkillCount
  /** `total / totalSkillsInSource` as 0..1, clamped to 1. */
  ratio: number
}

/**
 * Build one coverage row per agent.
 *
 * `ratio` compares each agent's skill count against the **source directory**
 * size (`~/.agents/skills`). An agent with 8/10 skills shows an 80% fill
 * bar — a quick visual "how covered are you" cue. When source is empty,
 * ratio is 0 so the bar stays at 0 rather than divide-by-zero.
 *
 * @param agents - discovered agents
 * @param totalSourceSkills - size of the shared `.agents/skills` pool
 * @returns one row per agent, unsorted (already in definition order)
 */
function buildCoverageRows(
  agents: readonly Agent[],
  totalSourceSkills: SkillCount,
): CoverageRow[] {
  return agents.map((agent) => {
    const total = toSkillCount(agent.skillCount + agent.localSkillCount)
    const ratio =
      totalSourceSkills > 0
        ? Math.min(1, agent.skillCount / totalSourceSkills)
        : 0
    return {
      agent,
      total,
      linked: agent.skillCount,
      local: agent.localSkillCount,
      ratio,
    }
  })
}

// ----------------------------------------------------------------------------
// CoverageRow — a single agent row. Clicking it selects that agent in the
// main list (same interaction as the sidebar AgentsSection).
// ----------------------------------------------------------------------------

interface CoverageRowViewProps {
  row: CoverageRow
  onSelect: (agentId: AgentId) => void
}

const CoverageRowView = function CoverageRowView({
  row,
  onSelect,
}: CoverageRowViewProps): React.ReactElement {
  const { agent, total, linked, local, ratio } = row
  const ratioPct = Math.round(ratio * 100)

  return (
    <button
      type="button"
      onClick={() => onSelect(agent.id)}
      className="
        group w-full grid grid-cols-[1fr_auto] items-center gap-2 px-3 py-1.5
        rounded-md text-left text-xs
        hover:bg-muted
        focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring
      "

      aria-label={`${agent.name}: ${linked} linked, ${local} local`}
    >
      <div className="min-w-0 flex flex-col gap-1">
        <span className="truncate font-medium text-foreground">
          {agent.name}
        </span>
        <div className="h-1 w-full rounded-full bg-muted overflow-hidden">
          <div
            className="h-full bg-success/70 transition-[width] duration-300"
            style={{ width: `${ratioPct}%` }}
            aria-hidden="true"
          />
        </div>
      </div>
      <div className="flex items-center gap-2 text-dense shrink-0 tabular-nums">
        {linked > 0 && (
          <span className="inline-flex items-center gap-0.5 text-success">
            <Link2 className="h-3 w-3" aria-hidden="true" />
            {linked}
          </span>
        )}
        {local > 0 && (
          <span className="inline-flex items-center gap-0.5 text-local">
            <FolderDot className="h-3 w-3" aria-hidden="true" />
            {local}
          </span>
        )}
        {total === 0 && <span className="text-muted-foreground">0</span>}
      </div>
    </button>
  )
}

/**
 * Agent Coverage widget body.
 *
 * Shows a compact row per installed agent with a fill bar proportional to how
 * many source skills they've linked, and puts the agents that are not installed
 * behind one line. Clicking a row filters the main skill list to that agent
 * (reuses the same selection state as the sidebar).
 */
export const CoverageWidget = function CoverageWidget(): React.ReactElement {
  const dispatch = useAppDispatch()
  const agents = useAppSelector(selectAgentItems)
  const skills = useAppSelector(selectSkillsItems)

  const rows = buildCoverageRows(
    agents.filter((agent) => agent.exists),
    // An orphan is only what is left of a skill, so no agent lacks it.
    toSkillCount(skills.filter((skill) => !skill.isOrphan).length),
  )
  const missingAgents = agents.filter((agent) => !agent.exists)

  const handleSelect = (agentId: AgentId): void => {
    dispatch(selectAgent(agentId))
  }

  // agents is Agent[].
  return match(agents)
    .with([], () => (
      <div className="h-full w-full flex items-center justify-center text-xs text-muted-foreground">
        No agents discovered yet
      </div>
    ))
    .with([P._, ...P.array()], () => (
      <div className="h-full w-full overflow-y-auto py-2">
        <div className="flex flex-col gap-0.5">
          {rows.map((row) => (
            <CoverageRowView
              key={row.agent.id}
              row={row}
              onSelect={handleSelect}
            />
          ))}
        </div>
        {/* One line for all of them, like the sidebar: 70 rows that say the same
          thing hid the few agents this widget is about. */}
        {
          // missingAgents is Agent[].
          match(missingAgents)
            .with([P._, ...P.array()], () => (
              <details className="mt-1 px-3 pb-1 text-xs text-muted-foreground">
                <summary className="min-h-6 content-center rounded-md cursor-pointer hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
                  {missingAgents.length} not installed
                </summary>
                <ul className="mt-1 columns-[8rem] gap-3">
                  {missingAgents.map((agent) => (
                    <li
                      key={agent.id}
                      className="truncate py-0.5"
                      title={agent.name}
                    >
                      {agent.name}
                    </li>
                  ))}
                </ul>
              </details>
            ))
            .with([], () => null)
            .exhaustive()
        }
      </div>
    ))
    .exhaustive()
}
