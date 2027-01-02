import { Copy } from 'lucide-react'
import type React from 'react'
import { toast } from 'sonner'
import { match, P } from 'ts-pattern'

import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  copyToAgents,
  setSkillToCopy,
} from '@/renderer/src/redux/slices/skillsSlice'
import { refreshAllData } from '@/renderer/src/redux/thunks'
import { describeAgentFailures } from '@/renderer/src/utils/describeAgentFailures'
import { errorToastDescription } from '@/renderer/src/utils/errorToastDescription'
import { pluralize } from '@/renderer/src/utils/pluralize'
import type { AbsolutePath, AgentId } from '@/shared/types'

import { AgentTargetDialog } from './AgentTargetDialog'

/**
 * Copies the folder of one skill into the agents the user ticks. Opens from `Copy…`
 * in the menu of a skill card and of a Tree row.
 * @example <CopyToAgentsModal />
 */
export const CopyToAgentsModal =
  function CopyToAgentsModal(): React.ReactElement {
    const dispatch = useAppDispatch()
    const { skillToCopy, copying } = useAppSelector((state) => state.skills)

    const copyToPickedAgents = async (
      folder: AbsolutePath,
      agentIds: AgentId[],
    ): Promise<string | null> => {
      if (!skillToCopy) return null
      const result = await dispatch(
        copyToAgents({ skill: skillToCopy, sourcePath: folder, agentIds }),
      )
      // After a failure too: an agent that was taken since the scan shows it then.
      refreshAllData(dispatch)
      if (copyToAgents.rejected.match(result)) {
        return errorToastDescription(result)
      }
      const { copied, failures } = result.payload
      const copiedText = `Copied to ${copied} ${pluralize(copied, 'agent')}`
      // failures is an array, empty or not.
      match(failures)
        .with([], () => {
          toast.success(copiedText, { description: skillToCopy.name })
        })
        .with([P._, ...P.array()], (failures) => {
          toast.warning(`${copiedText}, ${failures.length} failed`, {
            description: describeAgentFailures(failures),
          })
        })
        .exhaustive()
      return null
    }

    return (
      <AgentTargetDialog
        skill={skillToCopy}
        title="Copy to agents"
        icon={Copy}
        renderDescription={(skillName) => (
          <>Select agents to copy {skillName} to.</>
        )}
        isRunning={copying}
        runningLabel="Copying…"
        getSubmitLabel={(agentCount) =>
          `Copy to ${agentCount} ${pluralize(agentCount, 'agent')}`
        }
        failureTitle="Nothing copied."
        onSubmit={copyToPickedAgents}
        onClose={() => dispatch(setSkillToCopy(null))}
      />
    )
  }
