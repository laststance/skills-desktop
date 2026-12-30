import type React from 'react'
import { toast } from 'sonner'
import { match, P } from 'ts-pattern'

import { DestructiveConfirmDialog } from '@/renderer/src/components/shared/DestructiveConfirmDialog'
import { useLastValue } from '@/renderer/src/hooks/useLastValue'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  setSkillToUnlink,
  unlinkSkillFromAgent,
} from '@/renderer/src/redux/slices/skillsSlice'
import { refreshAllData } from '@/renderer/src/redux/thunks'
import { getAgentsReadingDir } from '@/renderer/src/utils/getAgentsReadingDir'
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
 * Return display names of other agents that read the exact same skills folder.
 * Used by {@link UnlinkDialog} so removing a link or local folder inside a
 * shared directory warns about every affected peer agent instead of claiming
 * other agents remain untouched.
 * @param agentId - Agent currently targeted by the unlink confirmation.
 * @returns Peer agent display names reading the same `scanDir`, or empty.
 * @example getSharedScanDirPeerNames('antigravity') // => ['Antigravity CLI']
 */
function getSharedScanDirPeerNames(agentId: AgentId | undefined): string[] {
  if (!agentId) return []
  const current = AGENT_DEFINITIONS.find((agent) => agent.id === agentId)
  if (!current) return []
  return getAgentsReadingDir(current.scanDir)
    .filter((agent) => agent.id !== current.id)
    .map((agent) => agent.name)
}

const AGENT_LIST_FORMATTER = new Intl.ListFormat('en', {
  style: 'long',
  type: 'conjunction',
})

/** Pure mapper from symlink shape → strings shown in the dialog and toast. */
function getUnlinkCopy(
  variant: UnlinkVariant,
  skillName: SkillName,
  agentName: string,
  sharedPeerNames: readonly string[],
): UnlinkCopy {
  const peerList = AGENT_LIST_FORMATTER.format(sharedPeerNames)
  const hasSharedPeers = sharedPeerNames.length > 0

  return match(variant)
    .with('local', () => ({
      title: `Delete ${skillName} from ${agentName}?`,
      // hasSharedPeers is boolean.
      detailText: match(hasSharedPeers)
        .with(
          true,
          () =>
            `This moves the local skill folder that ${agentName} shares with ${peerList} to Trash.`,
        )
        .with(false, () => 'This moves the local skill folder to Trash.')
        .exhaustive(),
      confirmLabel: 'Delete',
      loadingLabel: 'Deleting…',
      successTitle: `Deleted from ${agentName}`,
      // hasSharedPeers is boolean.
      successDescription: match(hasSharedPeers)
        .with(
          true,
          () =>
            `${skillName} folder has been moved to Trash from ${agentName} and ${peerList}`,
        )
        .with(
          false,
          () => `${skillName} folder has been moved to Trash from ${agentName}`,
        )
        .exhaustive(),
      errorTitle: 'Failed to delete skill',
    }))
    .with('broken', () => ({
      title: `Remove the broken link to ${skillName} from ${agentName}?`,
      // hasSharedPeers is boolean.
      detailText: match(hasSharedPeers)
        .with(
          true,
          () =>
            `The original skill source no longer exists, so this cannot be undone. Removing it also clears the shared link for ${peerList}.`,
        )
        .with(
          false,
          () =>
            'The original skill source no longer exists, so this cannot be undone.',
        )
        .exhaustive(),
      confirmLabel: 'Remove',
      loadingLabel: 'Removing…',
      successTitle: `Cleaned up broken link in ${agentName}`,
      // hasSharedPeers is boolean.
      successDescription: match(hasSharedPeers)
        .with(
          true,
          () =>
            `Broken symlink to ${skillName} removed from ${agentName} and ${peerList}`,
        )
        .with(
          false,
          () => `Broken symlink to ${skillName} removed from ${agentName}`,
        )
        .exhaustive(),
      errorTitle: 'Failed to remove broken link',
    }))
    .with('inaccessible', () => ({
      title: 'Manual review required',
      detailText: `The target of ${skillName} in ${agentName} could not be verified. Check the link on disk before you remove it.`,
      confirmLabel: 'Close',
      loadingLabel: 'Closing…',
      successTitle: `Manual review needed for ${agentName}`,
      successDescription: `${skillName} was not removed because its target could not be verified.`,
      errorTitle: 'Manual review required',
    }))
    .with('valid', () => ({
      title: `Remove ${skillName} from ${agentName}?`,
      // hasSharedPeers is boolean.
      detailText: match(hasSharedPeers)
        .with(
          true,
          () =>
            `This removes the link that ${agentName} shares with ${peerList}. The skill stays available for other agents.`,
        )
        .with(
          false,
          () =>
            'This only removes the link. The skill stays available for other agents.',
        )
        .exhaustive(),
      confirmLabel: 'Remove',
      loadingLabel: 'Removing…',
      successTitle: `Removed from ${agentName}`,
      // hasSharedPeers is boolean.
      successDescription: match(hasSharedPeers)
        .with(
          true,
          () =>
            `${skillName} is no longer linked to ${agentName} or ${peerList}`,
        )
        .with(false, () => `${skillName} is no longer linked to ${agentName}`)
        .exhaustive(),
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
  // symlink.isLocal is boolean.
  return match(symlink.isLocal)
    .returnType<UnlinkVariant>()
    .with(true, () => 'local')
    .with(false, () => {
      // symlink.status is SymlinkStatus.
      return match(symlink.status)
        .returnType<UnlinkVariant>()
        .with('inaccessible', () => 'inaccessible')
        .with('broken', 'missing', () => 'broken')
        .with('valid', () => 'valid')
        .exhaustive()
    })
    .exhaustive()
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

  const shownTarget = useLastValue(skillToUnlink)

  // shownTarget is { skill: Skill; symlink: SymlinkInfo; } | null.
  const variant: UnlinkVariant = match(shownTarget)
    .returnType<UnlinkVariant>()
    .with(P.nonNullable, (shownTarget) => pickVariant(shownTarget.symlink))
    .with(null, () => 'valid')
    .exhaustive()
  const sharedPeerNames = getSharedScanDirPeerNames(
    shownTarget?.symlink.agentId,
  )
  const copy = getUnlinkCopy(
    variant,
    shownTarget?.skill.name ?? toSkillName(''),
    shownTarget?.symlink.agentName ?? '',
    sharedPeerNames,
  )

  const handleClose = (): void => {
    // unlinking is boolean.
    match(unlinking)
      .with(false, () => {
        dispatch(setSkillToUnlink(null))
      })
      .with(true, () => undefined)
      .exhaustive()
  }

  const handleUnlink = async (): Promise<void> => {
    // skillToUnlink is { skill: Skill; symlink: SymlinkInfo; } | null.
    return match(skillToUnlink)
      .with(null, async () => undefined)
      .with(P.nonNullable, async (skillToUnlink) => {
        // variant is UnlinkVariant.
        return match(variant)
          .with('inaccessible', async () => {
            toast.warning(copy.errorTitle, {
              description: copy.successDescription,
            })
            dispatch(setSkillToUnlink(null))
            return
          })
          .with('local', 'broken', 'valid', async () => {
            const { skill, symlink } = skillToUnlink
            const result = await dispatch(
              unlinkSkillFromAgent({ skill, symlink }),
            )

            if (unlinkSkillFromAgent.fulfilled.match(result)) {
              toast.success(copy.successTitle, {
                description: copy.successDescription,
              })
            } else {
              toast.error(copy.errorTitle, {
                description:
                  result.error?.message || 'An unexpected error occurred',
              })
            }
            // Always refresh after an unlink attempt: success refreshes the list,
            // failure clears any stale `state.skills.error` (via fetchSkills.pending)
            // so the SkillsList does not stay stuck on the error view.
            refreshAllData(dispatch)
            dispatch(setSkillToUnlink(null))
          })
          .exhaustive()
      })
      .exhaustive()
  }

  return (
    <DestructiveConfirmDialog
      open={!!skillToUnlink}
      onClose={handleClose}
      onConfirm={handleUnlink}
      loading={unlinking}
      title={copy.title}
      description={copy.detailText}
      confirmLabel={copy.confirmLabel}
      loadingLabel={copy.loadingLabel}
      iconVariant="warning"
    />
  )
}
