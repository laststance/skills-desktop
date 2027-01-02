import { AGENT_DEFINITIONS } from '@/shared/constants'
import type { CreateSymlinksResult } from '@/shared/types'

/** A Node message such as `EACCES: permission denied, symlink '/a' -> '/b'`. */
const SYSTEM_MESSAGE = /^E[A-Z0-9]+: (.+?), /

/**
 * Names the agents that did not get a skill, each with its reason, for the text the
 * user reads. The main process never writes over what an agent already has, and only
 * this text says so. Create symlink and Copy use it in their toasts, and in their
 * dialog when no agent got the skill. Of a system message only the reason stays: the
 * paths fill a toast, and the agent is named already.
 * @param failures - One entry per agent, from the main process.
 * @returns The names with their reasons, in the order of the entries.
 * @example
 * describeAgentFailures([{ agentId: 'codex', error: 'Already exists' }]) // => 'Codex: Already exists'
 * describeAgentFailures([{ agentId: 'codex', error: "EACCES: permission denied, mkdir '/a'" }]) // => 'Codex: permission denied'
 */
export function describeAgentFailures(
  failures: CreateSymlinksResult['failures'],
): string {
  return failures
    .map(({ agentId, error }) => {
      const name =
        AGENT_DEFINITIONS.find((agent) => agent.id === agentId)?.name ?? agentId
      const reason = SYSTEM_MESSAGE.exec(error)?.[1] ?? error
      return `${name}: ${reason}`
    })
    .join(', ')
}
