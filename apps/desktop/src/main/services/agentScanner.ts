import { access, lstat, readdir, realpath } from 'fs/promises'
import { join } from 'path'

import { match, P } from 'ts-pattern'

import {
  AGENTS,
  isSharedAgentPath,
  resolveAgentSkillsPath,
} from '@/main/constants'
import { FORMER_AGENT_DIRS } from '@/shared/constants'
import type { AgentId } from '@/shared/constants'
import type {
  AbsolutePath,
  Agent,
  FormerAgentFolder,
  SkillCount,
} from '@/shared/types'
import { toAbsolutePath, toSkillCount } from '@/shared/types'

import { getEmptyAgentFolder } from './emptyAgentFolderService'
import { filesystemIdentityFromStats } from './filesystemIdentity'
import { checkSymlinkStatus } from './symlinkChecker'

/**
 * Scan all supported agents and check their existence.
 *
 * Each agent's scan path comes from `AGENTS.path` (built from
 * `AGENT_DEFINITIONS[].scanDir`). Agents whose CLI install path is the
 * universal `~/.agents/skills` (Cursor, Cline, …) scan their own home dir
 * instead (`~/.cursor/skills`, `~/.cline/skills`) — otherwise the scanner
 * would surface every source skill as a "valid local skill" of those agents
 * (v0.13.0 regression).
 *
 * Mental model: each agent has its own dedicated skills directory AND
 * additionally reads from the open-standard `~/.agents/skills/` path. The
 * two are independent reads, not an alias — so hiding rows whose own dir
 * doesn't exist would remove a legitimate affordance (direct file copies
 * into a specific agent's dir, e.g. Cursor's chat autocomplete).
 *
 * Data-loss prevention for the v0.13.0 regression is handled one layer
 * down: the IPC handler for SKILLS_REMOVE_ALL_FROM_AGENT rejects any
 * agentPath in SHARED_AGENT_PATHS, and deletes go through
 * `shell.trashItem` for recoverability.
 *
 * @returns Array of Agent objects with existence, skill count, and local skill count
 * @example
 * scanAgents()
 * // => [{ id: 'claude', name: 'Claude Code', exists: true, skillCount: 3, localSkillCount: 1 }]
 */
export async function scanAgents(): Promise<Agent[]> {
  const agents = await Promise.all(
    AGENTS.map(async (agent) => {
      const exists = await checkAgentExists(agent.path)
      // exists is boolean.
      const [skillCount, localSkillCount] = await match(exists)
        .with(
          true,
          async () =>
            await Promise.all([
              countAgentSkills(agent.path),
              countLocalSkills(agent.path),
            ]),
        )
        .with(false, async () => [toSkillCount(0), toSkillCount(0)])
        .exhaustive()
      // exists is boolean.
      const filesystemIdentity = await match(exists)
        .with(
          true,
          async () =>
            await lstat(agent.path)
              .then((stats) => filesystemIdentityFromStats(stats))
              .catch(() => undefined),
        )
        .with(false, async () => undefined)
        .exhaustive()
      const formerFolders = await findFormerFolders(agent)

      // formerFolders is FormerAgentFolder[].
      return {
        id: agent.id,
        name: agent.name,
        path: agent.path,
        exists,
        skillCount,
        localSkillCount,
        filesystemIdentity,
        // exists is boolean.
        emptyParentFolder: await match(exists)
          .with(true, async () => undefined)
          .with(false, async () => await getEmptyAgentFolder(agent))
          .exhaustive(),
        ...match(formerFolders)
          .with([P._, ...P.array()], () => ({ formerFolders }))
          .with([], () => ({}))
          .exhaustive(),
      }
    }),
  )

  // Sort: existing agents first, then alphabetically
  return agents.sort((a, b) => {
    if (a.exists !== b.exists)
      // a.exists is boolean.
      return match(a.exists)
        .with(true, () => -1)
        .with(false, () => 1)
        .exhaustive()
    return a.name.localeCompare(b.name)
  })
}

/**
 * Find an agent's older folders that still hold skills, so the sidebar can name
 * them. Called once per agent by {@link scanAgents}; missing and empty folders
 * are left out, and so is one that is only a link to a folder already scanned.
 * @param agent - Agent whose {@link FORMER_AGENT_DIRS} entry is checked.
 * @returns Folders holding at least one skill, or an empty array.
 * @example
 * await findFormerFolders({ id: 'kilo', path: '/Users/me/.kilo/skills' })
 * // => [{ path: '/Users/me/.kilocode/skills', skillCount: 3 }]
 */
async function findFormerFolders(agent: {
  id: AgentId
  path: AbsolutePath
}): Promise<FormerAgentFolder[]> {
  const folders = await Promise.all(
    (FORMER_AGENT_DIRS[agent.id] ?? []).map(async (formerDir) => {
      const path = resolveAgentSkillsPath(formerDir)
      const [realFormerPath, realCurrentPath] = await Promise.all([
        realpath(path).catch(() => null),
        realpath(agent.path).catch(() => null),
      ])
      // The same skills already count in the agent's row or the shared source.
      if (realFormerPath === realCurrentPath || isSharedAgentPath(path)) {
        return { path, skillCount: toSkillCount(0) }
      }
      // Both counters return 0 for a missing or unreadable folder.
      const [linkedCount, localCount] = await Promise.all([
        countAgentSkills(path),
        countLocalSkills(path),
      ])
      return { path, skillCount: toSkillCount(linkedCount + localCount) }
    }),
  )
  return folders.filter((folder) => folder.skillCount > 0)
}

/**
 * Check if an agent's skills directory exists
 * @param agentPath - Path to agent's skills directory
 * @returns true if directory exists
 */
async function checkAgentExists(agentPath: AbsolutePath): Promise<boolean> {
  try {
    await access(agentPath)
    return true
  } catch {
    return false
  }
}

/**
 * Count number of valid skills (symlinks with existing targets) in an agent's skills dir
 * @param agentPath - Path to agent's skills directory
 * @returns Number of valid symlinked skills (broken symlinks and local folders excluded)
 * @example
 * countAgentSkills('/Users/.claude/skills')
 * // => 3 (only symlinks pointing to existing targets)
 */
async function countAgentSkills(agentPath: AbsolutePath): Promise<SkillCount> {
  try {
    const entries = await readdir(agentPath, { withFileTypes: true })
    const symlinks = entries.filter((e) => e.isSymbolicLink())

    // Check each symlink's validity
    const validityChecks = await Promise.all(
      symlinks.map(async (entry) => {
        const linkPath = toAbsolutePath(join(agentPath, entry.name))
        const status = await checkSymlinkStatus(linkPath)
        return status === 'valid'
      }),
    )

    return toSkillCount(validityChecks.filter(Boolean).length)
  } catch {
    return toSkillCount(0)
  }
}

/**
 * Count number of local skills (real folders with SKILL.md) in an agent's skills dir
 * @param agentPath - Path to agent's skills directory
 * @returns Number of valid local skills
 * @example
 * countLocalSkills('/Users/.claude/skills')
 * // => 1 (folders with SKILL.md, not symlinks)
 */
async function countLocalSkills(agentPath: AbsolutePath): Promise<SkillCount> {
  try {
    const entries = await readdir(agentPath, { withFileTypes: true })
    // Get directories that are NOT symlinks and don't start with '.'
    const dirs = entries.filter(
      (e) => e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith('.'),
    )

    // Check each has SKILL.md
    const validChecks = await Promise.all(
      dirs.map(async (d) => {
        const skillMd = join(agentPath, d.name, 'SKILL.md')
        try {
          await access(skillMd)
          return true
        } catch {
          return false
        }
      }),
    )

    return toSkillCount(validChecks.filter(Boolean).length)
  } catch {
    return toSkillCount(0)
  }
}
