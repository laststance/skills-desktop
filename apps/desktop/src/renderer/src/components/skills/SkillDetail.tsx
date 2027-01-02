import { Check, Copy, Unlink2 } from 'lucide-react'
import React, { Activity } from 'react'
import { toast } from 'sonner'
import { match, P } from 'ts-pattern'

import { PathText } from '@/renderer/src/components/shared/PathText'
import { SymlinkStatus } from '@/renderer/src/components/status/SymlinkStatus'
import { Button } from '@/renderer/src/components/ui/button'
import { DialogTitle } from '@/renderer/src/components/ui/dialog'
import { Separator } from '@/renderer/src/components/ui/separator'
import { useUpdateSettings } from '@/renderer/src/hooks/useUpdateSettings'
import { cn } from '@/renderer/src/lib/utils'
import { useAppDispatch, useAppSelector } from '@/renderer/src/redux/hooks'
import { setInspectorTabOverride } from '@/renderer/src/redux/slices/skillsSlice'
import type { LocationViewModel } from '@/renderer/src/utils/getLocationViewModel'
import { getLocationViewModel } from '@/renderer/src/utils/getLocationViewModel'
import {
  AGENT_DEFINITIONS,
  COPIED_FEEDBACK_DURATION_MS,
  SOURCE_FOLDER_LABEL,
} from '@/shared/constants'
import type { Settings } from '@/shared/settings'
import type {
  AbsolutePath,
  Agent,
  Skill,
  SymlinkCount,
  SymlinkStatus as SkillLinkStatus,
} from '@/shared/types'
import { toSymlinkCount } from '@/shared/types'

import { CodePreview } from './CodePreview'
import { SourceLink } from './SourceLink'

/** One line of the list `Symlink Status` in {@link InfoView}. */
interface AgentSkillStatus extends Pick<Agent, 'id' | 'name'> {
  /** `missing` when the agent does not have the skill. */
  status: SkillLinkStatus
}

interface SkillDetailProps {
  skill: Skill
  /** True in {@link SkillDetailDialog}: the heading names the dialog and clears its close button. */
  isInDialog?: boolean
}

/**
 * Detailed view of a selected skill with tabs.
 *
 * The active tab is read from the persisted `settings.defaultSkillTab`
 * (single source of truth, owned by the main process). Tapping a tab
 * dispatches `setSettings` for instant UI feedback and fires a
 * `settings:set` IPC so the choice is durable across sessions and
 * synchronised with the Settings window — both surfaces edit the exact
 * same field. This means "last used tab is the default tab" by design.
 */
export const SkillDetail = function SkillDetail({
  skill,
  isInDialog = false,
}: SkillDetailProps): React.ReactElement {
  const settings = useAppSelector((state) => state.settings)
  const override = useAppSelector((state) => state.skills.inspectorTabOverride)
  const activeTab = override ?? settings.defaultSkillTab
  const dispatch = useAppDispatch()
  const { items: agents } = useAppSelector((state) => state.agents)
  const selectedAgentId = useAppSelector((state) => state.ui.selectedAgentId)
  const updateSettings = useUpdateSettings()

  const handleTabChange = (nextTab: Settings['defaultSkillTab']): void => {
    if (nextTab === activeTab) return
    dispatch(setInspectorTabOverride(null))
    updateSettings({ defaultSkillTab: nextTab })
  }

  // Every installed agent, also those without the skill: they have no slot.
  const installedIds = new Set(
    agents.filter(({ exists }) => exists).map(({ id }) => id),
  )
  const statusByAgent = new Map(
    skill.symlinks.map(({ agentId, status }) => [agentId, status]),
  )
  const installedAgents = AGENT_DEFINITIONS.filter(({ id }) =>
    installedIds.has(id),
  ).map(({ id, name }): AgentSkillStatus => ({
    id,
    name,
    status: statusByAgent.get(id) ?? 'missing',
  }))

  const locationView = getLocationViewModel(
    skill,
    agents.find(({ id }) => id === selectedAgentId),
  )

  const validCount = installedAgents.filter((a) => a.status === 'valid').length
  // The broken link in the source folder counts too, although no agent has it.
  const brokenCount =
    installedAgents.filter((a) => a.status === 'broken').length +
    (skill.brokenSourceLink ? 1 : 0)
  const inaccessibleCount = installedAgents.filter(
    (a) => a.status === 'inaccessible',
  ).length

  return (
    // Fill DetailPanel's remaining height after its drag strip so tab scrollers are not clipped.
    <div className="flex min-h-0 flex-1 flex-col">
      <div className={cn('p-4 border-b border-border', isInDialog && 'pr-14')}>
        {
          // isInDialog is boolean.
          match(isInDialog)
            .with(true, () => (
              <DialogTitle className="truncate leading-7 tracking-normal">
                {skill.name}
              </DialogTitle>
            ))
            .with(false, () => (
              <h2 className="text-lg font-semibold truncate">{skill.name}</h2>
            ))
            .exhaustive()
        }
        {skill.description && (
          <p className="text-sm text-muted-foreground mt-1 line-clamp-2">
            {skill.description}
          </p>
        )}
      </div>

      <div className="flex border-b border-border">
        <button
          type="button"
          aria-pressed={activeTab === 'files'}
          onClick={() => handleTabChange('files')}
          className={cn(
            'px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
            // activeTab is 'files' | 'info'.
            match(activeTab)
              .with('files', () => 'text-primary border-primary')
              .with(
                'info',
                () =>
                  'text-muted-foreground border-transparent hover:text-foreground',
              )
              .exhaustive(),
          )}
        >
          Files
        </button>
        <button
          type="button"
          aria-pressed={activeTab === 'info'}
          onClick={() => handleTabChange('info')}
          className={cn(
            'px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
            // activeTab is 'files' | 'info'.
            match(activeTab)
              .with('info', () => 'text-primary border-primary')
              .with(
                'files',
                () =>
                  'text-muted-foreground border-transparent hover:text-foreground',
              )
              .exhaustive(),
          )}
        >
          Info
        </button>
      </div>

      {/* Tab content: both branches stay mounted so their state — scroll
           position, selected file tab — survives toggling between Files
           and Info. See react-rules.md "<Activity> - State Preservation".
            Orphan note: when `skill.isOrphan` is true the source path is a
           dead symlink. CodePreview would `lstat(skill.path)` and surface
           a confusing error, so we swap in OrphanNotice for the Files tab.
           InfoView still works — it shows the broken symlinks per agent,
           which is exactly what the user needs to decide on cleanup. */}
      <div className="flex-1 min-h-0 relative">
        <Activity
          // activeTab is 'files' | 'info'.
          mode={match(activeTab)
            .returnType<'hidden' | 'visible' | undefined>()
            .with('files', () => 'visible')
            .with('info', () => 'hidden')
            .exhaustive()}
        >
          {
            // skill.isOrphan is boolean.
            match(skill.isOrphan)
              .with(true, () => <OrphanNotice />)
              .with(false, () => <CodePreview skillPath={skill.path} />)
              .exhaustive()
          }
        </Activity>
        <Activity
          // activeTab is 'files' | 'info'.
          mode={match(activeTab)
            .returnType<'hidden' | 'visible' | undefined>()
            .with('info', () => 'visible')
            .with('files', () => 'hidden')
            .exhaustive()}
        >
          <InfoView
            skill={skill}
            // react-doctor-disable-next-line react-doctor/jsx-no-new-array-as-prop -- InfoView lives in a hidden <Activity>; deriving this array inline is a render micro-opt deferred to /simplify (P8).
            installedAgents={installedAgents}
            validCount={toSymlinkCount(validCount)}
            brokenCount={toSymlinkCount(brokenCount)}
            inaccessibleCount={toSymlinkCount(inaccessibleCount)}
            location={locationView}
          />
        </Activity>
      </div>
    </div>
  )
}

/**
 * Files-tab placeholder shown when `skill.isOrphan` is true. The original
 * `~/.agents/skills/<name>/` directory is gone; only broken symlinks remain,
 * in agent dirs or in the source folder. There is nothing to preview, so we explain
 * the state and point the user at the Info tab where the list of links lives.
 */
const OrphanNotice = function OrphanNotice(): React.ReactElement {
  return (
    <div className="flex flex-col items-center justify-center h-full p-6 text-center">
      <Unlink2 className="size-10 text-needs-review mb-3" aria-hidden />
      <h3 className="text-sm font-medium text-foreground mb-1">
        Source skill is missing
      </h3>
      <p className="text-xs text-muted-foreground max-w-xs">
        The original skill folder no longer exists. Every remaining link to it
        is broken. See the Info tab for where the links are.
      </p>
    </div>
  )
}

interface InfoViewProps {
  skill: Skill
  installedAgents: readonly AgentSkillStatus[]
  validCount: SymlinkCount
  brokenCount: SymlinkCount
  inaccessibleCount: SymlinkCount
  location: LocationViewModel
}

interface LocationPathClipboardState {
  copiedPath: AbsolutePath | null
  copyPath: (path: AbsolutePath, label: string) => Promise<void>
}

/**
 * Manage clipboard writes and short-lived copied feedback for Location path rows.
 * @returns Copied path state and copy handler for LocationPathRow.
 * @example
 * const { copiedPath, copyPath } = useLocationPathClipboard()
 */
function useLocationPathClipboard(): LocationPathClipboardState {
  const [copiedPath, setCopiedPath] = React.useState<AbsolutePath | null>(null)
  const resetCopiedPathTimeoutRef = React.useRef<number | null>(null)

  // react-doctor-disable-next-line react-doctor/exhaustive-deps -- mount-once cleanup that intentionally reads the LATEST resetCopiedPathTimeoutRef.current at unmount to clear a pending timer; capturing it earlier would leak the timer.
  React.useEffect(() => {
    return (): void => {
      if (resetCopiedPathTimeoutRef.current !== null) {
        window.clearTimeout(resetCopiedPathTimeoutRef.current)
      }
    }
  }, [])

  const copyPath = async (path: AbsolutePath, label: string): Promise<void> => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard API unavailable')
      }
      await navigator.clipboard.writeText(path)
      setCopiedPath(path)

      // Reset feedback after a short confirmation window.
      if (resetCopiedPathTimeoutRef.current !== null) {
        window.clearTimeout(resetCopiedPathTimeoutRef.current)
      }
      resetCopiedPathTimeoutRef.current = window.setTimeout(() => {
        setCopiedPath((currentPath) =>
          currentPath === path ? null : currentPath,
        )
        resetCopiedPathTimeoutRef.current = null
      }, COPIED_FEEDBACK_DURATION_MS)
    } catch {
      toast.error(`Failed to copy ${getLocationPathCopyName(label)}`)
    }
  }

  return { copiedPath, copyPath }
}

const InfoView = function InfoView({
  skill,
  installedAgents,
  validCount,
  brokenCount,
  inaccessibleCount,
  location,
}: InfoViewProps): React.ReactElement {
  const { copiedPath, copyPath } = useLocationPathClipboard()

  return (
    <div data-skill-info-scroll className="h-full overflow-auto px-4 pt-4 pb-6">
      <div className="mb-2 flex">
        <SourceLink source={skill.source} sourceUrl={skill.sourceUrl} />
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm mb-4">
        <div>
          <span className="text-muted-foreground">Valid:</span>
          <span
            className={cn(
              'ml-1',
              validCount > 0 ? 'text-success' : 'text-muted-foreground',
            )}
          >
            {validCount}
          </span>
        </div>
        <div>
          <span className="text-muted-foreground">Broken:</span>
          <span
            className={cn(
              'ml-1',
              brokenCount > 0 ? 'text-needs-review' : 'text-muted-foreground',
            )}
          >
            {brokenCount}
          </span>
        </div>
        <div>
          <span className="text-muted-foreground">Inaccessible:</span>
          <span
            className={cn(
              'ml-1',
              inaccessibleCount > 0
                ? 'text-needs-review'
                : 'text-muted-foreground',
            )}
          >
            {inaccessibleCount}
          </span>
        </div>
      </div>

      <Separator className="my-4" />

      <div>
        <h3 className="text-sm font-medium text-muted-foreground uppercase tracking-wider mb-2">
          Location
        </h3>
        {location.agentEntry ? (
          <div className="space-y-2">
            <LocationPathRow
              label="Source files"
              path={location.sourcePath}
              isCopied={copiedPath === location.sourcePath}
              onCopy={copyPath}
            />

            <LocationPathRow
              label={location.agentEntry.label}
              path={location.agentEntry.path}
              isCopied={copiedPath === location.agentEntry.path}
              onCopy={copyPath}
            />
          </div>
        ) : (
          <LocationPathRow
            label="Path"
            path={location.sourcePath}
            isCopied={copiedPath === location.sourcePath}
            onCopy={copyPath}
          />
        )}
        {
          // A target on a disk that is not connected looks like a deleted one, and
          // removing the link cannot be undone. So say where it leads.
          // skill.brokenSourceLink is BrokenSourceLink | undefined.
          match(skill.brokenSourceLink)
            .with(P.nonNullable, ({ targetPath }) => (
              <div className="mt-2">
                <LocationPathRow
                  // The path above can be another link, or a usable folder.
                  label={`Missing target of the link in ${SOURCE_FOLDER_LABEL}`}
                  path={targetPath}
                  isCopied={copiedPath === targetPath}
                  onCopy={copyPath}
                />
              </div>
            ))
            .with(undefined, () => null)
            .exhaustive()
        }
      </div>

      <Separator className="my-4" />

      <div>
        <h3 className="text-sm font-medium text-muted-foreground uppercase tracking-wider mb-3">
          Symlink Status
        </h3>
        <div className="space-y-2">
          {skill.brokenSourceLink && (
            <SymlinkStatus ownerName={SOURCE_FOLDER_LABEL} status="broken" />
          )}
          {installedAgents.map(({ id, name, status }) => (
            <SymlinkStatus key={id} ownerName={name} status={status} />
          ))}
        </div>
      </div>
    </div>
  )
}

interface LocationPathRowProps {
  label: string
  path: AbsolutePath
  isCopied: boolean
  onCopy: (path: AbsolutePath, label: string) => Promise<void>
}

/**
 * Render one copyable path row in the Skill Info Location section.
 * @param label - Short label shown above the path and used in copy feedback.
 * @param path - Absolute filesystem path displayed to the user.
 * @param isCopied - Whether this row is currently showing copied feedback.
 * @param onCopy - Clipboard writer owned by InfoView.
 * @returns A labelled path with a compact Copy/Copied action.
 * @example
 * <LocationPathRow label="Path" path="/Users/me/.agents/skills/foo" isCopied={false} onCopy={copyPath} />
 */
const LocationPathRow = function LocationPathRow({
  label,
  path,
  isCopied,
  onCopy,
}: LocationPathRowProps): React.ReactElement {
  const copyName = getLocationPathCopyName(label)
  const handleCopyClick = (): void => {
    void onCopy(path, label)
  }

  return (
    <div>
      <div className="text-xs text-muted-foreground mb-1">{label}</div>
      <div className="flex items-start gap-2 min-w-0">
        <div className="flex-1 min-w-0 rounded bg-muted px-2 py-1 text-xs">
          <PathText path={path} />
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={handleCopyClick}
          aria-label={`Copy ${copyName}`}
          className="h-7 shrink-0 px-2 text-xs text-muted-foreground"
        >
          {
            // isCopied is boolean.
            match(isCopied)
              .with(true, () => (
                <>
                  <Check className="h-3.5 w-3.5" aria-hidden />
                  Copied
                </>
              ))
              .with(false, () => (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden />
                  Copy
                </>
              ))
              .exhaustive()
          }
        </Button>
      </div>
    </div>
  )
}

/**
 * Build human copy for Location path actions without producing "path path".
 * @param label - Visible row label from the Location section.
 * @returns Lowercase phrase used in aria labels and error toasts.
 * @example
 * getLocationPathCopyName('Path') // => 'path'
 * getLocationPathCopyName('Source files') // => 'source files path'
 */
function getLocationPathCopyName(label: string): string {
  return label === 'Path' ? 'path' : `${label.toLowerCase()} path`
}
