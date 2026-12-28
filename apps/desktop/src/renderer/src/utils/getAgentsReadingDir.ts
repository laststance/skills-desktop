import { AGENT_DEFINITIONS, SHARED_READ_DIRS } from '@/shared/constants'

/**
 * Find every agent that loads skills from one home folder, not only the agent
 * whose row shows it. Deleting from the folder takes skills away from all of
 * them, so the delete guards and the unlink warning ask this first.
 * @param homeSubdir - Home subpath, as in `scanDir`. @example '.gemini/config'
 * @returns Matching {@link AGENT_DEFINITIONS} entries in definition order.
 * @example
 * getAgentsReadingDir('.gemini/config').map((agent) => agent.id)
 * // => ['antigravity', 'antigravity-cli']
 */
export function getAgentsReadingDir(
  homeSubdir: string,
): (typeof AGENT_DEFINITIONS)[number][] {
  return AGENT_DEFINITIONS.filter(
    (definition) =>
      definition.scanDir === homeSubdir ||
      SHARED_READ_DIRS[definition.id]?.includes(homeSubdir),
  )
}
