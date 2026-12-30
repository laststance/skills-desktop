import { Copy, Loader2 } from 'lucide-react'
import type React from 'react'
import { match, P } from 'ts-pattern'

import { Button } from '@/renderer/src/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/renderer/src/components/ui/dialog'
import { useCycleEffect } from '@/renderer/src/hooks/useCycleEffect'
import { useDialogFocusReturn } from '@/renderer/src/hooks/useDialogFocusReturn'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  clearCopyAgentSelection,
  selectSelectedCopyAgentIds,
  setSkillToCopy,
  toggleCopyAgentSelection,
} from '@/renderer/src/redux/slices/skillsSlice'
import { pluralize } from '@/renderer/src/utils/pluralize'
import type { AgentId } from '@/shared/types'

import {
  buildCopyAgentOptionViewModel,
  getOccupiedAgentReasonById,
  getTargetAgentsForSelection,
} from './agentSelectionHelpers'
import type { OccupiedAgentReason } from './agentSelectionHelpers'
import { AgentSelectionOption } from './AgentSelectionOption'
import { copyToAgentsWithToast } from './copyToAgentsWithToast'

/**
 * Modal for selecting target agents when copying a skill source from one agent to others.
 * Triggered by right-click "Copy to…" on a skill card in Agent View.
 * @example
 * <CopyToAgentsModal />
 */
export const CopyToAgentsModal =
  function CopyToAgentsModal(): React.ReactElement {
    const dispatch = useAppDispatch()
    const focusReturn = useDialogFocusReturn()
    const { skillToCopy, copying } = useAppSelector((state) => state.skills)
    const selectedAgents = useAppSelector(selectSelectedCopyAgentIds)
    const { selectedAgentId } = useAppSelector((state) => state.ui)
    const { items: agents } = useAppSelector((state) => state.agents)
    const skillToCopyName = skillToCopy?.name ?? null

    // Reset Copy modal selections when the target skill identity changes or
    // closes. A full skill object can be refreshed while the modal is open, so
    // depending on the stable name avoids wiping the user's current checks.
    useCycleEffect(() => {
      dispatch(clearCopyAgentSelection())
    }, [dispatch, skillToCopyName])

    const targetAgents = (() => {
      if (!selectedAgentId) return []
      return getTargetAgentsForSelection(agents, {
        excludeAgentId: selectedAgentId,
      })
    })()

    /** Agent IDs where this skill already occupies the destination path. */
    const occupiedAgentReasonById = (() => {
      // skillToCopy is Skill | null.
      return match(skillToCopy)
        .with(null, () => new Map<AgentId, OccupiedAgentReason>())
        .with(P.nonNullable, (skillToCopy) =>
          getOccupiedAgentReasonById(skillToCopy.symlinks),
        )
        .exhaustive()
    })()

    /** The on-disk source entry for the selected agent's copy operation. */
    const sourcePath = (() => {
      if (!skillToCopy || !selectedAgentId) return null
      const symlink = skillToCopy.symlinks.find(
        (s) => s.agentId === selectedAgentId,
      )
      // symlink is SymlinkInfo | undefined.
      return match(symlink)
        .with(undefined, () => null)
        .with(P.nonNullable, (symlink) => {
          // symlink is SymlinkInfo.
          return match(symlink)
            .with(
              {
                isLocal: false,
                status: P.union('broken', 'inaccessible', 'missing'),
              },
              () => null,
            )
            .with(
              { isLocal: true },
              { isLocal: false, status: 'valid' },
              (symlink) => symlink.linkPath,
            )
            .exhaustive()
        })
        .exhaustive()
    })()
    const isSourceUnavailable = sourcePath === null

    const copyAgentOptionViewModels = targetAgents.map((agent) =>
      buildCopyAgentOptionViewModel(agent, {
        occupiedAgentReasonById,
        selectedAgentIds: selectedAgents,
        copying,
        isSourceUnavailable,
      }),
    )

    const handleClose = (): void => {
      if (!copying) {
        dispatch(setSkillToCopy(null))
      }
    }

    const handleAgentToggle = (agentId: AgentId): void => {
      if (occupiedAgentReasonById.has(agentId)) return
      dispatch(toggleCopyAgentSelection(agentId))
    }

    const handleCopy = async (): Promise<void> => {
      if (!skillToCopy || !sourcePath || selectedAgents.length === 0) return
      await copyToAgentsWithToast(dispatch, {
        skill: skillToCopy,
        sourcePath,
        agentIds: selectedAgents,
      })
    }

    const handleOpenChange = (open: boolean): void => {
      if (!open) handleClose()
    }

    const hasNewSelections = selectedAgents.length > 0

    return (
      <Dialog open={!!skillToCopy} onOpenChange={handleOpenChange}>
        <DialogContent className="sm:max-w-md" {...focusReturn}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Copy className="h-4 w-4" />
              Copy to agents
            </DialogTitle>
            <DialogDescription>
              Select agents to copy <strong>{skillToCopy?.name}</strong> to.
            </DialogDescription>
          </DialogHeader>

          <div className="max-h-64 overflow-y-auto space-y-2 py-2">
            {copyAgentOptionViewModels.map((viewModel) => {
              return (
                <CopyToAgentOption
                  key={viewModel.agentId}
                  agentId={viewModel.agentId}
                  name={viewModel.name}
                  checked={viewModel.checked}
                  disabled={viewModel.disabled}
                  secondaryLabel={viewModel.secondaryLabel}
                  onToggle={handleAgentToggle}
                />
              )
            })}
          </div>
          {
            // isSourceUnavailable is boolean.
            match(isSourceUnavailable)
              .with(true, () => (
                <p className="text-sm text-muted-foreground">
                  The selected source is unavailable. Choose a valid or local
                  skill before copying.
                </p>
              ))
              .with(false, () => null)
              .exhaustive()
          }

          <DialogFooter>
            <Button variant="outline" onClick={handleClose} disabled={copying}>
              Cancel
            </Button>
            <Button
              onClick={handleCopy}
              disabled={!hasNewSelections || copying || isSourceUnavailable}
            >
              {
                // copying is boolean.
                match(copying)
                  .with(true, () => (
                    <Loader2 className="h-4 w-4 animate-spin mr-2" />
                  ))
                  .with(false, () => null)
                  .exhaustive()
              }
              {
                // copying is boolean.
                match(copying)
                  .with(true, () => 'Copying…')
                  .with(
                    false,
                    () =>
                      `Copy to ${selectedAgents.length} ${pluralize(selectedAgents.length, 'agent')}`,
                  )
                  .exhaustive()
              }
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }

interface CopyToAgentOptionProps {
  agentId: AgentId
  name: string
  checked: boolean
  disabled: boolean
  secondaryLabel?: string
  onToggle: (agentId: AgentId) => void
}

const CopyToAgentOption = function CopyToAgentOption({
  agentId,
  name,
  checked,
  disabled,
  secondaryLabel,
  onToggle,
}: CopyToAgentOptionProps): React.ReactElement {
  return (
    <AgentSelectionOption
      agentId={agentId}
      checkboxId={`copy-agent-${agentId}`}
      name={name}
      checked={checked}
      disabled={disabled}
      secondaryLabel={secondaryLabel}
      onToggle={onToggle}
    />
  )
}
