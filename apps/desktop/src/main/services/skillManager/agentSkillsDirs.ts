import { resolveAgentSkillsPath } from '@/main/constants'
import { AGENT_DEFINITIONS, FORMER_AGENT_DIRS } from '@/shared/constants'
import type { AbsolutePath } from '@/shared/types'

/**
 * Which agent folders a removal cleans, and how much it may delete in each.
 *
 * Internal to `skillManager/` — the public seam is `index.ts`.
 */

/**
 * List the folders the skills CLI installs into, one entry per folder. Universal
 * agents (installDir `.agents`) read the shared source itself, so they have none.
 * Called by removal, which deletes the skill's entry in each of them.
 * @returns Unique install folders in definition order.
 * @example agentInstallDirs()[0] // => '/Users/me/.claude/skills'
 */
export function agentInstallDirs(): AbsolutePath[] {
  const dirs = AGENT_DEFINITIONS.filter(
    ({ installDir }) => installDir !== '.agents',
  ).map(({ installDir }) => resolveAgentSkillsPath(installDir))
  // Two agents can share one folder.
  return [...new Set(dirs)]
}

/**
 * List the agent folders the skills CLI no longer installs into but an agent may
 * still read: a universal agent's own folder, plus every {@link FORMER_AGENT_DIRS}
 * entry. Called by removal, which clears only links to the removed skill here.
 * @returns Unique folders, without any that {@link agentInstallDirs} covers.
 * @example formerAgentSkillsDirs().includes('/Users/me/.cursor/skills') // => true
 */
export function formerAgentSkillsDirs(): AbsolutePath[] {
  const installDirs = new Set(agentInstallDirs())
  const formerDirs = AGENT_DEFINITIONS.flatMap((definition) => [
    ...(definition.installDir === '.agents' ? [definition.scanDir] : []),
    ...(FORMER_AGENT_DIRS[definition.id] ?? []),
  ]).map((dir) => resolveAgentSkillsPath(dir))
  return [...new Set(formerDirs)].filter((dir) => !installDirs.has(dir))
}
