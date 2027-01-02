import { Link2 } from 'lucide-react'
import type React from 'react'
import { toast } from 'sonner'
import { match, P } from 'ts-pattern'

import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  createSymlinks,
  setSkillToSymlink,
} from '@/renderer/src/redux/slices/skillsSlice'
import { refreshAllData } from '@/renderer/src/redux/thunks'
import { describeAgentFailures } from '@/renderer/src/utils/describeAgentFailures'
import { errorToastDescription } from '@/renderer/src/utils/errorToastDescription'
import { pluralize } from '@/renderer/src/utils/pluralize'
import type { AbsolutePath, AgentId } from '@/shared/types'

import { AgentTargetDialog } from './AgentTargetDialog'

/**
 * Creates symlinks to one skill in the agents the user ticks. Opens from
 * `Create symlink…` in the menu of a skill card and of a Tree row.
 * @example <CreateSymlinkModal />
 */
export const CreateSymlinkModal =
  function CreateSymlinkModal(): React.ReactElement {
    const dispatch = useAppDispatch()
    const { skillToSymlink, creatingSymlinks } = useAppSelector(
      (state) => state.skills,
    )

    const linkToAgents = async (
      folder: AbsolutePath,
      agentIds: AgentId[],
    ): Promise<string | null> => {
      if (!skillToSymlink) return null
      const result = await dispatch(
        createSymlinks({ skill: skillToSymlink, skillPath: folder, agentIds }),
      )
      // After a failure too: an agent that was taken since the scan shows it then.
      refreshAllData(dispatch)
      if (createSymlinks.rejected.match(result)) {
        return errorToastDescription(result)
      }
      const { created, failures } = result.payload
      const createdText = `Created ${created} ${pluralize(created, 'symlink')}`
      // failures is an array, empty or not.
      match(failures)
        .with([], () => {
          toast.success(createdText, { description: skillToSymlink.name })
        })
        .with([P._, ...P.array()], (failures) => {
          toast.warning(`${createdText}, ${failures.length} failed`, {
            description: describeAgentFailures(failures),
          })
        })
        .exhaustive()
      return null
    }

    return (
      <AgentTargetDialog
        skill={skillToSymlink}
        title="Create symlink"
        icon={Link2}
        renderDescription={(skillName) => (
          <>Select agents that get a symlink to {skillName}.</>
        )}
        isRunning={creatingSymlinks}
        runningLabel="Creating…"
        getSubmitLabel={(agentCount) =>
          agentCount > 1 ? `Create ${agentCount} symlinks` : 'Create symlink'
        }
        failureTitle="No symlink created."
        onSubmit={linkToAgents}
        onClose={() => dispatch(setSkillToSymlink(null))}
      />
    )
  }
