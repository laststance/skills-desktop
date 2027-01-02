import { isSameFilesystemEntryIdentity } from '@/shared/filesystemIdentity'
import type { Agent, Skill, SymlinkInfo } from '@/shared/types'

/**
 * View-model for the Inspector's "Location" section.
 *
 * - `sourcePath`: where the files on screen live.
 * - `agentEntry`: what the selected agent has under the name of the skill, when
 *   its path is another one. Without it the Inspector renders a single line.
 */
export interface LocationViewModel {
  sourcePath: Skill['path']
  agentEntry?: {
    label: 'Symlink' | 'Local folder'
    path: SymlinkInfo['linkPath']
  }
}

/**
 * Compute the Location view-model for the Inspector.
 *
 * Under the name of a skill in `~/.agents/skills/` an agent can have a link to it or
 * a real folder. `SkillDetail` calls this, so the Inspector shows both paths and says
 * which of the two it is.
 *
 * @param skill - The skill being inspected.
 * @param selectedAgent - The agent selected in the sidebar, or undefined when none is.
 * @returns
 * - No agent selected, or it does not have the skill: only `sourcePath`.
 * - The path of the agent is `sourcePath` itself: only `sourcePath`.
 * - A link, or `sourcePath` itself through a linked skills folder: `agentEntry` with `Symlink`.
 * - A real folder: `agentEntry` with `Local folder`.
 * @example
 * getLocationViewModel(
 *   { path: '/u/me/.agents/skills/foo', symlinks: [{ agentId: 'opencode', linkPath: '/u/me/.opencode/skills/foo', isLocal: false, ... }] },
 *   { id: 'opencode', filesystemIdentity: { kind: 'directory', ... } },
 * )
 * // => { sourcePath: '/u/me/.agents/skills/foo', agentEntry: { label: 'Symlink', path: '/u/me/.opencode/skills/foo' } }
 *
 * // No agent selected
 * getLocationViewModel(skill, undefined)
 * // => { sourcePath: '/u/me/.agents/skills/foo' }
 */
export function getLocationViewModel(
  skill: Skill,
  selectedAgent: Pick<Agent, 'id' | 'filesystemIdentity'> | undefined,
): LocationViewModel {
  const slot = skill.symlinks.find(
    ({ agentId }) => agentId === selectedAgent?.id,
  )
  if (!slot || slot.linkPath === skill.path) return { sourcePath: skill.path }

  // When `~/.claude/skills` is itself a link to `~/.agents/skills`, the scan sees a
  // real folder in it, but that is the one in `sourcePath`. Both checks are needed:
  // the link can also lead to a folder with other copies, such as dotfiles, and
  // `~/.agents/skills` can be the link that leads to the folder of the agent.
  const leadsToSource =
    selectedAgent?.filesystemIdentity?.kind === 'symlink' &&
    slot.filesystemIdentity !== undefined &&
    skill.filesystemIdentity !== undefined &&
    isSameFilesystemEntryIdentity(
      slot.filesystemIdentity,
      skill.filesystemIdentity,
    )
  return {
    sourcePath: skill.path,
    agentEntry: {
      label: slot.isLocal && !leadsToSource ? 'Local folder' : 'Symlink',
      path: slot.linkPath,
    },
  }
}
