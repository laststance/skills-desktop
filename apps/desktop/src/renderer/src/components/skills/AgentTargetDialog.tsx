import { Loader2, type LucideIcon } from 'lucide-react'
import type React from 'react'
import { useState } from 'react'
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
import { useDialogFocusReturn } from '@/renderer/src/hooks/useDialogFocusReturn'
import { useLastValue } from '@/renderer/src/hooks/useLastValue'
import { useAppSelector } from '@/renderer/src/redux/hooks'
import type { AbsolutePath, AgentId, Skill } from '@/shared/types'

import {
  buildTargetAgentOptions,
  getSkillFolderForAction,
} from './agentSelectionHelpers'
import { AgentSelectionOption } from './AgentSelectionOption'

interface AgentTargetDialogProps {
  /** Skill the action is about; null keeps the dialog closed. */
  skill: Skill | null
  title: string
  icon: LucideIcon
  /** Sentence under the title, around the name of the skill. */
  renderDescription: (skillName: React.ReactElement) => React.ReactNode
  /** True while the action runs; the dialog cannot close then. */
  isRunning: boolean
  runningLabel: string
  /** Text of the main button for a number of ticked agents. */
  getSubmitLabel: (agentCount: number) => string
  /** First sentence of the message when no agent got the skill. */
  failureTitle: string
  /**
   * Runs the action. Resolves to the reason when no agent got the skill, and to
   * null when at least one did; the caller reports that and clears `skill`.
   */
  onSubmit: (
    folder: AbsolutePath,
    agentIds: AgentId[],
  ) => Promise<string | null>
  onClose: () => void
}

/**
 * Asks which agents get a skill. {@link CreateSymlinkModal} and
 * {@link CopyToAgentsModal} are this dialog with their own words, so the two actions
 * cannot drift apart in what they list, disable or report.
 * @param props - The skill, the words of the action, and what runs it.
 * @returns Dialog with the agents, closed while `skill` is null.
 * @example
 * <AgentTargetDialog skill={skillToCopy} title="Copy to agents" icon={Copy} onSubmit={copy} onClose={close} … />
 */
export const AgentTargetDialog = function AgentTargetDialog({
  skill,
  title,
  icon: Icon,
  renderDescription,
  isRunning,
  onClose,
  ...formProps
}: AgentTargetDialogProps): React.ReactElement {
  const focusReturn = useDialogFocusReturn()
  // The dialog fades out after `skill` is gone and keeps its content until then.
  const shownSkill = useLastValue(skill)

  const handleClose = (): void => {
    if (!isRunning) onClose()
  }

  return (
    <Dialog
      open={skill !== null}
      onOpenChange={(open) => {
        if (!open) handleClose()
      }}
    >
      <DialogContent
        className="max-w-md"
        // A close button that does nothing would look broken.
        hideCloseButton={isRunning}
        {...focusReturn}
      >
        <DialogHeader>
          <div className="flex items-center gap-2">
            <Icon className="h-5 w-5 text-primary" aria-hidden="true" />
            <DialogTitle>{title}</DialogTitle>
          </div>
          <DialogDescription>
            {renderDescription(<strong>{shownSkill?.name}</strong>)}
          </DialogDescription>
        </DialogHeader>
        {
          // shownSkill is Skill | null.
          match(shownSkill)
            .with(P.nonNullable, (shownSkill) => (
              <AgentTargetForm
                // Another skill starts without ticks.
                key={shownSkill.name}
                skill={shownSkill}
                isRunning={isRunning}
                onClose={handleClose}
                {...formProps}
              />
            ))
            .with(null, () => null)
            .exhaustive()
        }
      </DialogContent>
    </Dialog>
  )
}

type AgentTargetFormProps = Omit<
  AgentTargetDialogProps,
  'skill' | 'title' | 'icon' | 'renderDescription'
> & { skill: Skill }

/**
 * The agents and the buttons. Lives only while the dialog is open, so the ticks and
 * the last failure never reach the next skill.
 */
const AgentTargetForm = function AgentTargetForm({
  skill,
  isRunning,
  runningLabel,
  getSubmitLabel,
  failureTitle,
  onSubmit,
  onClose,
}: AgentTargetFormProps): React.ReactElement {
  const selectedAgentId = useAppSelector((state) => state.ui.selectedAgentId)
  const { items: agents } = useAppSelector((state) => state.agents)
  const [pickedAgentIds, setPickedAgentIds] = useState<AgentId[]>([])
  const [failureReason, setFailureReason] = useState<string | null>(null)

  const folder = getSkillFolderForAction(skill, selectedAgentId)
  // A rescan can find a ticked agent taken. It is no target any more then.
  const targetAgentIds = pickedAgentIds.filter(
    (id) => !skill.symlinks.some(({ agentId }) => agentId === id),
  )
  const options = buildTargetAgentOptions(agents, {
    skill,
    selectedAgentId,
    pickedAgentIds: targetAgentIds,
    isDisabled: isRunning || folder === null,
  })

  const toggleAgent = (agentId: AgentId): void => {
    setFailureReason(null)
    setPickedAgentIds((picked) =>
      picked.includes(agentId)
        ? picked.filter((id) => id !== agentId)
        : [...picked, agentId],
    )
  }

  const submit = async (): Promise<void> => {
    if (folder === null) return
    setFailureReason(null)
    setFailureReason(await onSubmit(folder, targetAgentIds))
  }

  return (
    <>
      {/* `min-w-0`: a long reason would widen the grid of the dialog and push the list and
          the buttons over its edge. */}
      <div className="min-w-0 space-y-2 py-2" aria-busy={isRunning}>
        <div className="max-h-64 space-y-1 overflow-y-auto rounded-md border p-2">
          {options.map(({ agentId, ...option }) => (
            <AgentSelectionOption
              key={agentId}
              agentId={agentId}
              checkboxId={`target-agent-${agentId}`}
              onToggle={toggleAgent}
              {...option}
            />
          ))}
        </div>
        {
          // folder is AbsolutePath | null, targetAgentIds is AgentId[].
          match([folder, targetAgentIds])
            .with([null, P._], () => (
              <p className="text-sm text-muted-foreground">
                The selected agent no longer has this skill.
              </p>
            ))
            .with([P.nonNullable, []], () => (
              <p className="text-sm text-muted-foreground">
                Select at least one available agent.
              </p>
            ))
            .with([P.nonNullable, [P._, ...P.array()]], () => null)
            .exhaustive()
        }
        {
          // failureReason is string | null.
          match(failureReason)
            .with(P.string, (failureReason) => (
              <p
                role="alert"
                className="max-h-24 overflow-y-auto text-sm wrap-anywhere text-destructive"
              >
                {failureTitle} {failureReason}
              </p>
            ))
            .with(null, () => null)
            .exhaustive()
        }
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={isRunning}>
          Cancel
        </Button>
        <Button
          onClick={submit}
          disabled={isRunning || folder === null || targetAgentIds.length === 0}
        >
          {
            // isRunning is boolean.
            match(isRunning)
              .with(true, () => (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {runningLabel}
                </>
              ))
              .with(false, () => getSubmitLabel(targetAgentIds.length))
              .exhaustive()
          }
        </Button>
      </DialogFooter>
    </>
  )
}
