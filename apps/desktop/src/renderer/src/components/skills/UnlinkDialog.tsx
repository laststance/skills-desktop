import type React from 'react'
import { toast } from 'sonner'
import { match } from 'ts-pattern'

import { DestructiveConfirmDialog } from '@/renderer/src/components/shared/DestructiveConfirmDialog'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  setSkillToUnlink,
  unlinkSkillFromAgent,
} from '@/renderer/src/redux/slices/skillsSlice'
import { refreshAllData } from '@/renderer/src/redux/thunks'
import { AGENT_DEFINITIONS } from '@/shared/constants'
import type { AgentId, SkillName, SymlinkInfo } from '@/shared/types'
import { toSkillName } from '@/shared/types'

/**
 * Three exhaustive states the dialog has to cover:
 * - `local`  : real skill folder lives in the agent dir; removal is permanent.
 * - `broken` : the agent has a dangling symlink to a source that no longer
 *              exists (orphan); removal is permanent (nothing to restore to).
 * - `inaccessible`: symlink target could not be verified; require manual review.
 * - `valid`  : a working symlink that can be safely removed (the source dir
 *              and any other agents' links survive).
 *
 * `'missing'` symlinks never reach this dialog — the unlink button is gated
 * out for them upstream (see SkillItemHelpers).
 */
type UnlinkVariant = 'local' | 'broken' | 'inaccessible' | 'valid'

interface UnlinkCopy {
  title: string
  detailText: string
  confirmLabel: string
  loadingLabel: string
  successTitle: string
  successDescription: string
  errorTitle: string
}

/**
 * Return display names of other agents that scan the exact same skills folder.
 * Used by {@link UnlinkDialog} so removing a link or local folder inside a
 * shared directory warns about every affected peer agent instead of claiming
 * other agents remain untouched.
 * @param agentId - Agent currently targeted by the unlink confirmation.
 * @returns Peer agent display names sharing the same `scanDir`, or empty.
 * @example getSharedScanDirPeerNames('antigravity') // => ['Antigravity CLI']
 */
function getSharedScanDirPeerNames(agentId: AgentId | undefined): string[] {
  if (!agentId) return []
  const current = AGENT_DEFINITIONS.find((agent) => agent.id === agentId)
  if (!current) return []
  return AGENT_DEFINITIONS.filter(
    (agent) => agent.id !== current.id && agent.scanDir === current.scanDir,
  ).map((agent) => agent.name)
}

/** Format one or more peer agent names into readable prose ("A", "A and B", "A, B, and C"). */
function formatAgentList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`
}

/** Pure mapper from symlink shape → strings shown in the dialog and toast. */
function getUnlinkCopy(
  variant: UnlinkVariant,
  skillName: SkillName,
  agentName: string,
  sharedPeerNames: readonly string[],
): UnlinkCopy {
  const peerList = formatAgentList(sharedPeerNames)
  const hasSharedPeers = sharedPeerNames.length > 0

  return match(variant)
    .with('local', () => ({
      title: 'Delete from Agent',
      detailText: hasSharedPeers
        ? `This will move the shared local skill folder used by ${agentName} and ${peerList} to the operating system Trash.`
        : 'This will move the local skill folder to the operating system Trash.',
      confirmLabel: 'Delete',
      loadingLabel: 'Deleting...',
      successTitle: `Deleted from ${agentName}`,
      successDescription: hasSharedPeers
        ? `${skillName} folder has been moved to Trash from ${agentName} and ${peerList}`
        : `${skillName} folder has been moved to Trash from ${agentName}`,
      errorTitle: 'Failed to delete skill',
    }))
    .with('broken', () => ({
      title: 'Remove Broken Link',
      detailText: hasSharedPeers
        ? `The original skill source no longer exists, so this cannot be undone. Removing it also clears the shared link for ${peerList}.`
        : 'The original skill source no longer exists, so this cannot be undone.',
      confirmLabel: 'Remove',
      loadingLabel: 'Removing...',
      successTitle: `Cleaned up broken link in ${agentName}`,
      successDescription: hasSharedPeers
        ? `Broken symlink to ${skillName} removed from ${agentName} and ${peerList}`
        : `Broken symlink to ${skillName} removed from ${agentName}`,
      errorTitle: 'Failed to remove broken link',
    }))
    .with('inaccessible', () => ({
      title: 'Manual Review Required',
      detailText:
        'The target could not be verified. Review the link in the filesystem before removing it.',
      confirmLabel: 'Close',
      loadingLabel: 'Closing...',
      successTitle: `Manual review needed for ${agentName}`,
      successDescription: `${skillName} was not removed because its target could not be verified.`,
      errorTitle: 'Manual review required',
    }))
    .with('valid', () => ({
      title: 'Remove from Agent',
      detailText: hasSharedPeers
        ? `This removes the shared link used by ${agentName} and ${peerList}. The skill will remain available for other unrelated agents.`
        : 'This only removes the link. The skill will remain available for other agents.',
      confirmLabel: 'Remove',
      loadingLabel: 'Removing...',
      successTitle: `Removed from ${agentName}`,
      successDescription: hasSharedPeers
        ? `${skillName} is no longer linked to ${agentName} or ${peerList}`
        : `${skillName} is no longer linked to ${agentName}`,
      errorTitle: 'Failed to remove skill',
    }))
    .exhaustive()
}

/**
 * Compute the variant from the symlink record (single source of truth).
 *
 * `'missing'` is mapped to `'broken'` defensively: both represent "no live
 * link to remove" (a cleanup operation, not a live unlink). Upstream gating
 * in `SkillItemHelpers` should prevent `'missing'` from ever reaching this
 * dialog, but the explicit branch ensures it can never silently fall through
 * to `'valid'` and surface the wrong "remove live link" copy.
 */
function pickVariant(symlink: SymlinkInfo): UnlinkVariant {
  if (symlink.isLocal) return 'local'
  if (symlink.status === 'inaccessible') return 'inaccessible'
  if (symlink.status === 'broken' || symlink.status === 'missing')
    return 'broken'
  return 'valid'
}

/**
 * Confirmation dialog for removing a skill from the selected agent.
 * Handles local, broken, inaccessible, and live symlink states via an
 * exhaustive ts-pattern match — adding a future
 * variant forces the copy table to be updated at compile time.
 */
export const UnlinkDialog = function UnlinkDialog(): React.ReactElement {
  const dispatch = useAppDispatch()
  const { skillToUnlink, unlinking } = useAppSelector((state) => state.skills)

  const variant: UnlinkVariant = skillToUnlink
    ? pickVariant(skillToUnlink.symlink)
    : 'valid'
  const sharedPeerNames = getSharedScanDirPeerNames(
    skillToUnlink?.symlink.agentId,
  )
  const copy = getUnlinkCopy(
    variant,
    skillToUnlink?.skill.name ?? toSkillName(''),
    skillToUnlink?.symlink.agentName ?? '',
    sharedPeerNames,
  )

  const handleClose = (): void => {
    if (!unlinking) {
      dispatch(setSkillToUnlink(null))
    }
  }

  const handleUnlink = async (): Promise<void> => {
    if (!skillToUnlink) return
    if (variant === 'inaccessible') {
      toast.warning(copy.errorTitle, {
        description: copy.successDescription,
      })
      dispatch(setSkillToUnlink(null))
      return
    }

    const { skill, symlink } = skillToUnlink
    const result = await dispatch(unlinkSkillFromAgent({ skill, symlink }))

    if (unlinkSkillFromAgent.fulfilled.match(result)) {
      toast.success(copy.successTitle, {
        description: copy.successDescription,
      })
    } else {
      toast.error(copy.errorTitle, {
        description: result.error?.message || 'An unexpected error occurred',
      })
    }
    // Always refresh after an unlink attempt: success refreshes the list,
    // failure clears any stale `state.skills.error` (via fetchSkills.pending)
    // so the SkillsList does not stay stuck on the error view.
    refreshAllData(dispatch)
    dispatch(setSkillToUnlink(null))
  }

  return (
    <DestructiveConfirmDialog
      open={!!skillToUnlink}
      onClose={handleClose}
      onConfirm={handleUnlink}
      loading={unlinking}
      title={copy.title}
      description={
        <>
          Are you sure you want to {copy.confirmLabel.toLowerCase()}{' '}
          <strong>{skillToUnlink?.skill.name}</strong> from{' '}
          <strong>{skillToUnlink?.symlink.agentName}</strong>?
          <br />
          <span className="text-muted-foreground mt-2 block">
            {copy.detailText}
          </span>
        </>
      }
      confirmLabel={copy.confirmLabel}
      loadingLabel={copy.loadingLabel}
      iconVariant="warning"
    />
  )
}
