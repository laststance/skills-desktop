import * as fs from 'node:fs/promises'

import { SOURCE_DIR, resolveAgentSkillsPath } from '@/main/constants'
import { AGENT_DEFINITIONS, FORMER_AGENT_DIRS } from '@/shared/constants'
import type { AbsolutePath } from '@/shared/types'

/**
 * Which agent folders the skill manager writes to, and which it only looks at.
 * Install, update, and remove share these lists so they cannot disagree.
 *
 * Internal to `skillManager/` — the public seam is `index.ts`.
 */

/** One agent folder that receives a link on install. */
export interface AgentInstallTarget {
  /** Home subpath used in failure messages. @example ".claude" */
  installDir: string
  /** Absolute skills folder the link goes into. */
  skillsDir: AbsolutePath
}

/**
 * List the folders installs link into, one entry per folder. Universal agents
 * (installDir `.agents`) read the shared source itself, so they have none.
 * Called by update and remove for every agent, and by install for the picked ones.
 * @param definitions - Agents to resolve; every known agent by default.
 * @returns Unique install folders in definition order.
 * @example agentInstallTargets()[0] // => { installDir: '.claude', skillsDir: '/Users/me/.claude/skills' }
 */
export function agentInstallTargets(
  definitions: readonly { installDir: string }[] = AGENT_DEFINITIONS,
): AgentInstallTarget[] {
  const targets = new Map<string, AgentInstallTarget>()
  for (const { installDir } of definitions) {
    if (installDir === '.agents') continue
    const skillsDir = resolveAgentSkillsPath(installDir)
    // Two agents sharing one folder need one link, not two writes.
    if (!targets.has(skillsDir))
      targets.set(skillsDir, { installDir, skillsDir })
  }
  return [...targets.values()]
}

/**
 * List the agent folders installs no longer write to but an agent may still
 * read: a universal agent's own folder, plus every {@link FORMER_AGENT_DIRS}
 * entry. Update names old copies found here; remove clears links left here.
 * @returns Unique folders, without any that {@link agentInstallTargets} covers.
 * @example formerAgentSkillsDirs().includes('/Users/me/.cursor/skills') // => true
 */
export function formerAgentSkillsDirs(): AbsolutePath[] {
  const installDirs = new Set<string>(
    agentInstallTargets().map((target) => target.skillsDir),
  )
  const formerDirs = AGENT_DEFINITIONS.flatMap((definition) => [
    ...(definition.installDir === '.agents' ? [definition.scanDir] : []),
    ...(FORMER_AGENT_DIRS[definition.id] ?? []),
  ]).map((dir) => resolveAgentSkillsPath(dir))
  return [...new Set(formerDirs)].filter((dir) => !installDirs.has(dir))
}

/**
 * True when an agent folder is only another name for the shared source, as with
 * `~/.claude/skills` linked to `~/.agents/skills`. Entries there ARE the shared
 * skills, so treating one as a separate copy would delete or report the original.
 * @param skillsDir - Agent skills folder to check.
 * @returns false when either folder is missing or they differ.
 * @example await isSourceDirAlias('/Users/me/.claude/skills') // => false
 */
export async function isSourceDirAlias(skillsDir: string): Promise<boolean> {
  try {
    const [agentReal, sourceReal] = await Promise.all([
      fs.realpath(skillsDir),
      fs.realpath(SOURCE_DIR),
    ])
    return agentReal === sourceReal
  } catch {
    return false
  }
}
