import { Loader2 } from 'lucide-react'
import type React from 'react'
import { useState } from 'react'

import {
  SegmentedControl,
  type SegmentedControlOption,
} from '@/renderer/src/components/shared/segmented-control'
import { Button } from '@/renderer/src/components/ui/button'
import { Checkbox } from '@/renderer/src/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/renderer/src/components/ui/dialog'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import {
  getMarketplaceInstallStatus,
  selectInstalledSkillsByName,
  shouldCompareSources,
} from '@/renderer/src/redux/selectors'
import {
  selectSkillForInstall,
  installSkill,
} from '@/renderer/src/redux/slices/marketplaceSlice'
import { refreshAllData } from '@/renderer/src/redux/thunks'
import { UNIVERSAL_AGENT_IDS } from '@/shared/constants'
import type { AgentId, InstallOptions } from '@/shared/types'

type InstallTargetMode = 'universal-only' | 'universal-and-agents'

const DEFAULT_INSTALL_TARGET_MODE: InstallTargetMode = 'universal-and-agents'
const SHARED_SOURCE_AGENTS: ReadonlySet<AgentId> = new Set(UNIVERSAL_AGENT_IDS)
const DEFAULT_SELECTED_AGENT_IDS: AgentId[] = ['claude-code']

/**
 * Resolve the CLI agent payload from the visible install mode.
 * @param mode - Install target selected in the Marketplace modal.
 * @param selectedAgents - Agent ids checked for symlink creation.
 * @returns Empty for Universal-only installs; selected ids when symlinks should be created.
 * @example
 * getInstallAgentIds('universal-only', ['claude-code']) // => []
 */
function getInstallAgentIds(
  mode: InstallTargetMode,
  selectedAgents: AgentId[],
): AgentId[] {
  if (mode === 'universal-only') {
    return []
  }

  return selectedAgents
}

/**
 * Modal dialog for configuring Marketplace installs before the CLI runs.
 * @returns Dialog UI when a Marketplace skill is selected, otherwise an inert closed dialog.
 * @example
 * <InstallModal />
 */
export const InstallModal = function InstallModal(): React.ReactElement {
  const dispatch = useAppDispatch()
  const { selectedSkill, status, installProgress, error } = useAppSelector(
    (state) => state.marketplace,
  )
  const { items: agents } = useAppSelector((state) => state.agents)

  const local = useAppSelector((state) =>
    selectedSkill
      ? selectInstalledSkillsByName(state).get(selectedSkill.name)
      : undefined,
  )
  const installStatus = selectedSkill
    ? getMarketplaceInstallStatus(selectedSkill.repo, local)
    : 'available'
  const compareSources = shouldCompareSources(installStatus)

  const [installTargetMode, setInstallTargetMode] = useState<InstallTargetMode>(
    DEFAULT_INSTALL_TARGET_MODE,
  )
  const [selectedAgents, setSelectedAgents] = useState<AgentId[]>([
    ...DEFAULT_SELECTED_AGENT_IDS,
  ])

  const isInstalling = status === 'installing'
  // Universal agents already read the shared directory. The CLI creates separate links only for the others.
  const existingAgents = agents.filter(
    (agent) => agent.exists && !SHARED_SOURCE_AGENTS.has(agent.id),
  )

  const existingAgentIds = new Set(existingAgents.map((agent) => agent.id))

  const validSelectedAgents = selectedAgents.filter((id) =>
    existingAgentIds.has(id),
  )

  const hasAvailableAgents = existingAgents.length > 0
  // With no installed agents, Universal-only is the only actionable target.
  const effectiveInstallTargetMode: InstallTargetMode = hasAvailableAgents
    ? installTargetMode
    : 'universal-only'
  const shouldCreateAgentSymlinks =
    effectiveInstallTargetMode === 'universal-and-agents'
  const canInstall =
    !isInstalling &&
    selectedSkill !== null &&
    installStatus !== 'installed' &&
    (!shouldCreateAgentSymlinks || validSelectedAgents.length > 0)

  const handleClose = (): void => {
    if (!isInstalling) {
      dispatch(selectSkillForInstall(null))
      setInstallTargetMode(DEFAULT_INSTALL_TARGET_MODE)
      setSelectedAgents([...DEFAULT_SELECTED_AGENT_IDS])
    }
  }

  const handleInstallTargetModeChange = (value: InstallTargetMode): void => {
    setInstallTargetMode(value)
  }

  // Build the segments here (not at module scope) so the second target can
  // disable itself when no agents are installed to receive symlinks.
  const installTargetOptions: readonly SegmentedControlOption<InstallTargetMode>[] =
    [
      {
        value: 'universal-only',
        label: 'Universal',
        ariaLabel: 'Universal only',
      },
      {
        value: 'universal-and-agents',
        label: 'Universal + agents',
        ariaLabel: 'Universal plus selected agents',
        disabled: !hasAvailableAgents,
      },
    ]

  const handleAgentToggle = (agentId: AgentId): void => {
    setSelectedAgents((prev) =>
      prev.includes(agentId)
        ? prev.filter((id) => id !== agentId)
        : [...prev, agentId],
    )
  }

  const handleInstall = async (): Promise<void> => {
    if (!canInstall || !selectedSkill) return

    const options: InstallOptions = {
      repo: selectedSkill.repo,
      // Marketplace installs are global-only by design — skills land in the
      // shared ~/.agents/skills/ source dir. The target mode below only
      // controls whether the CLI also creates agent symlinks.
      global: true,
      agents: getInstallAgentIds(
        effectiveInstallTargetMode,
        validSelectedAgents,
      ),
      skills: [selectedSkill.name],
    }

    const action = await dispatch(installSkill(options))
    // A failed install can still leave a copied canonical tree behind — the
    // copy step precedes the linking/verification it failed at — so the
    // installed list refreshes on every outcome. Closing stays success-only:
    // on failure the modal remains open with the inline error.
    refreshAllData(dispatch)
    if (installSkill.fulfilled.match(action) && action.payload.success) {
      handleClose()
    }
  }

  return (
    <Dialog open={!!selectedSkill} onOpenChange={handleClose}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {compareSources ? 'Compare sources' : 'Install Skill'}
          </DialogTitle>
          <DialogDescription>
            Configure installation options for{' '}
            <strong>{selectedSkill?.name}</strong>
          </DialogDescription>
        </DialogHeader>

        <div className="py-4">
          <div className="space-y-4">
            {compareSources && selectedSkill && (
              <div className="space-y-2">
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                  <dt className="text-muted-foreground">Installed source</dt>
                  <dd className="break-words font-mono">
                    {local?.source || 'Unknown'}
                  </dd>
                  <dt className="text-muted-foreground">Marketplace source</dt>
                  <dd className="break-words font-mono">
                    {selectedSkill.repo}
                  </dd>
                </dl>
                <p className="text-sm text-muted-foreground">
                  Installing this source may replace the existing skill.
                </p>
              </div>
            )}
            <div>
              <h4 className="text-sm font-medium mb-2">Install target</h4>
              <SegmentedControl
                aria-label="Install target"
                value={effectiveInstallTargetMode}
                onValueChange={handleInstallTargetModeChange}
                options={installTargetOptions}
                disabled={isInstalling}
                fullWidth
              />
            </div>

            {shouldCreateAgentSymlinks ? (
              <div>
                <h4 className="text-sm font-medium mb-3">
                  Symlink agent directories
                </h4>
                <div className="max-h-60 overflow-y-auto rounded-md border p-2 space-y-1">
                  {existingAgents.map((agent) => (
                    <InstallAgentOption
                      key={agent.id}
                      agentId={agent.id}
                      name={agent.name}
                      checked={selectedAgents.includes(agent.id)}
                      disabled={isInstalling}
                      onToggle={handleAgentToggle}
                    />
                  ))}
                </div>
                {validSelectedAgents.length === 0 && (
                  <p className="text-sm text-destructive mt-2">
                    Please select at least one agent
                  </p>
                )}
              </div>
            ) : (
              <div className="rounded-md border bg-muted/20 p-3">
                <p className="text-sm font-medium">No agent symlinks</p>
                <p className="mt-1 font-mono text-xs text-muted-foreground">
                  ~/.agents/skills/{selectedSkill?.name}
                </p>
              </div>
            )}
          </div>

          {!isInstalling && error && (
            <div
              role="alert"
              className="mt-4 rounded-md border border-destructive/40 bg-destructive/10 p-3"
            >
              <p className="text-sm text-destructive">{error}</p>
            </div>
          )}

          {isInstalling && installProgress && (
            <div className="mt-4 p-3 bg-primary/10 rounded-md">
              <div className="flex items-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                <span className="text-sm">{installProgress.message}</span>
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={handleClose}
            disabled={isInstalling}
          >
            Cancel
          </Button>
          <Button type="button" onClick={handleInstall} disabled={!canInstall}>
            {isInstalling ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
                Installing...
              </>
            ) : (
              'Install'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

interface InstallAgentOptionProps {
  agentId: AgentId
  name: string
  checked: boolean
  disabled: boolean
  onToggle: (agentId: AgentId) => void
}

/**
 * Checkbox row for choosing which installed agent dirs receive Marketplace symlinks.
 * @param props - Agent identity, disabled state, checked state, and toggle callback.
 * @returns A compact selectable row for the install dialog.
 * @example
 * <InstallAgentOption agentId="claude-code" name="Claude Code" checked={true} disabled={false} onToggle={toggle} />
 */
const InstallAgentOption = function InstallAgentOption({
  agentId,
  name,
  checked,
  disabled,
  onToggle,
}: InstallAgentOptionProps): React.ReactElement {
  const handleCheckedChange = (): void => {
    onToggle(agentId)
  }

  return (
    <label className="flex items-center gap-3 p-2 rounded-md hover:bg-muted cursor-pointer">
      <Checkbox
        checked={checked}
        onCheckedChange={handleCheckedChange}
        disabled={disabled}
      />

      <span className="text-sm">{name}</span>
    </label>
  )
}
