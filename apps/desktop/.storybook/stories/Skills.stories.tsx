import React from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'

import type { PreviewContent } from '@/renderer/src/hooks/useCodePreview'
import {
  buildDeletedAgentFolders,
  buildDeletedSkills,
} from '@/renderer/src/components/deletedItems/buildDeletedItems'
import { DeletedItemsDialog } from '@/renderer/src/components/deletedItems/DeletedItemsDialog'
import type { DeletedItems } from '@/renderer/src/redux/slices/uiSlice'
import { AddSymlinkModal } from '@/renderer/src/components/skills/AddSymlinkModal'
import { CodePreview } from '@/renderer/src/components/skills/CodePreview'
import { CopyToAgentsModal } from '@/renderer/src/components/skills/CopyToAgentsModal'
import { FileContent } from '@/renderer/src/components/skills/FileContent'
import { FileTabs } from '@/renderer/src/components/skills/FileTabs'
import { InstalledListHeader } from '@/renderer/src/components/skills/InstalledListHeader'
import { ProtectDialog } from '@/renderer/src/components/skills/ProtectDialog'
import { ProtectionNotices } from '@/renderer/src/components/skills/ProtectionNotices'
import { SearchBox } from '@/renderer/src/components/skills/SearchBox'
import { SkillDetail } from '@/renderer/src/components/skills/SkillDetail'
import { SkillItem } from '@/renderer/src/components/skills/SkillItem'
import { SkillsList } from '@/renderer/src/components/skills/SkillsList'
import { SourceLink } from '@/renderer/src/components/skills/SourceLink'
import { UndoToast } from '@/renderer/src/components/skills/UndoToast'
import { UnlinkDialog } from '@/renderer/src/components/skills/UnlinkDialog'

import {
  storyProtection,
  storySkillFileContent,
  storySkillFiles,
  storySkills,
  storyTombstoneIds,
} from '../fixtures'
import { StoryCard, StoryGrid } from '../storybook-utils'
import { toProtectionRecordId } from '@/shared/protection'
import {
  toAbsolutePath,
  toFileName,
  toFileSizeBytes,
  toIsoTimestamp,
  toSearchQuery,
  toSkillName,
} from '@/shared/types'
import type { RemovedEntry } from '@/shared/types'

const meta = {
  title: 'Skills/Components',
  parameters: {
    skillsDesktop: {
      width: 1180,
    },
  },
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

const textPreview: PreviewContent = {
  kind: 'text',
  data: storySkillFileContent,
}

const binaryPreview: PreviewContent = {
  kind: 'binary',
  fileName: toFileName('archive.zip'),
  size: toFileSizeBytes(420_000),
}

export const SkillRowsAndSearch: Story = {
  render: () => (
    <StoryGrid columns={2}>
      <StoryCard label="SearchBox">
        <SearchBox />
      </StoryCard>
      <StoryCard label="InstalledListHeader">
        <InstalledListHeader
          agentDisplayName="Claude Code"
          onPrimaryAction={() => undefined}
        />
      </StoryCard>
      {storySkills.map((skill) => (
        <StoryCard key={skill.name} label={`SkillItem / ${skill.name}`}>
          <SkillItem skill={skill} />
        </StoryCard>
      ))}
    </StoryGrid>
  ),
  parameters: {
    skillsDesktop: {
      state: {
        ui: {
          selectedAgentId: 'claude-code',
        },
        skills: {
          selectedSkill: storySkills[0],
          selectedSkillNames: [storySkills[0]!.name, storySkills[1]!.name],
        },
      },
    },
  },
}

const storySkillNames = storySkills.map((skill) => skill.name)
const noopAction = (): void => undefined

/** Center column at the default split of the 1200px launch window. */
const LAUNCH_WINDOW_CENTER_COLUMN_PX = 464
/** Center column at the default split of the 800px minimum window. */
const MIN_WINDOW_CENTER_COLUMN_PX = 264

/**
 * Mimics MainContent's list column at a given center-column width: the
 * column's own padding plus the header's scrollbar-gutter wrapper, so the
 * header lands in the same container-query tier as in the real window.
 * @param props - The center column width and the header to place in it.
 * @returns The header inside a column shaped like the Installed list's.
 * @example
 * <StoryListColumn widthPx={MIN_WINDOW_CENTER_COLUMN_PX}><InstalledListHeader onPrimaryAction={noopAction} /></StoryListColumn>
 */
function StoryListColumn({
  widthPx,
  children,
}: {
  widthPx: number
  children: React.ReactNode
}): React.ReactElement {
  return (
    <div className="pl-4 pr-[5px]" style={{ width: widthPx }}>
      <div className="skills-list-scrollbar overflow-hidden [scrollbar-gutter:stable] pr-[5px]">
        {children}
      </div>
    </div>
  )
}

export const ListHeaderRest: Story = {
  render: () => (
    <StoryCard label="InstalledListHeader / rest (visible count)">
      <InstalledListHeader
        onPrimaryAction={noopAction}
        onCopyAction={noopAction}
      />
    </StoryCard>
  ),
  parameters: {
    skillsDesktop: {
      state: {
        skills: { selectedSkill: null, selectedSkillNames: [] },
      },
    },
  },
}

export const ListHeaderSomeSelected: Story = {
  render: () => (
    <StoryCard label="InstalledListHeader / some selected (mixed master)">
      <InstalledListHeader
        onPrimaryAction={noopAction}
        onCopyAction={noopAction}
      />
    </StoryCard>
  ),
  parameters: {
    skillsDesktop: {
      state: {
        skills: { selectedSkillNames: storySkillNames.slice(0, 2) },
      },
    },
  },
}

export const ListHeaderAllSelected: Story = {
  render: () => (
    <StoryCard label="InstalledListHeader / all selected">
      <InstalledListHeader
        onPrimaryAction={noopAction}
        onCopyAction={noopAction}
      />
    </StoryCard>
  ),
  parameters: {
    skillsDesktop: {
      state: {
        skills: { selectedSkillNames: storySkillNames },
      },
    },
  },
}

export const ListHeaderAgentView: Story = {
  render: () => (
    <StoryCard label="InstalledListHeader / agent view (Unlink)">
      <InstalledListHeader
        agentDisplayName="Claude Code"
        onPrimaryAction={noopAction}
      />
    </StoryCard>
  ),
  parameters: {
    skillsDesktop: {
      state: {
        ui: { selectedAgentId: 'claude-code' },
        skills: { selectedSkillNames: storySkillNames.slice(0, 2) },
      },
    },
  },
}

export const ListHeaderWithIndicators: Story = {
  render: () => (
    <StoryCard label="InstalledListHeader / hidden-by-filter indicator (full tier)">
      <InstalledListHeader
        onPrimaryAction={noopAction}
        onCopyAction={noopAction}
      />
    </StoryCard>
  ),
  parameters: {
    skillsDesktop: {
      state: {
        // The search hides every ticked row but one, so the note appears.
        ui: { searchQuery: toSearchQuery('review') },
        skills: { selectedSkillNames: storySkillNames },
      },
    },
  },
}

export const ListHeaderNarrow: Story = {
  render: () => (
    <StoryCard label="InstalledListHeader / narrow tier (1200px launch window)">
      <StoryListColumn widthPx={LAUNCH_WINDOW_CENTER_COLUMN_PX}>
        <InstalledListHeader
          onPrimaryAction={noopAction}
          onCopyAction={noopAction}
        />
      </StoryListColumn>
    </StoryCard>
  ),
  parameters: {
    skillsDesktop: {
      state: {
        ui: { searchQuery: toSearchQuery('review') },
        skills: { selectedSkillNames: storySkillNames },
      },
    },
  },
}

export const ListHeaderCompact: Story = {
  render: () => (
    <StoryCard label="InstalledListHeader / compact tier (800px minimum window)">
      <StoryListColumn widthPx={MIN_WINDOW_CENTER_COLUMN_PX}>
        <InstalledListHeader
          onPrimaryAction={noopAction}
          onCopyAction={noopAction}
        />
      </StoryListColumn>
    </StoryCard>
  ),
  parameters: {
    skillsDesktop: {
      state: {
        skills: { selectedSkillNames: storySkillNames },
      },
    },
  },
}

export const FullSkillsList: Story = {
  render: () => (
    <StoryCard label="SkillsList" className="h-[520px] overflow-hidden">
      <SkillsList />
    </StoryCard>
  ),
}

export const DetailAndCodePreview: Story = {
  render: () => (
    <StoryGrid columns={2}>
      <StoryCard
        label="SkillDetail / Files"
        className="h-[560px] overflow-hidden"
      >
        <SkillDetail skill={storySkills[0]!} />
      </StoryCard>
      <StoryCard label="CodePreview" className="h-[560px] overflow-hidden">
        <CodePreview skillPath={storySkills[0]!.path} />
      </StoryCard>
      <StoryCard label="FileTabs">
        <FileTabs
          files={storySkillFiles}
          activeFilePath={storySkillFiles[0]!.path}
        />
      </StoryCard>
      <StoryCard label="SourceLink">
        <SourceLink
          source={storySkills[0]!.source}
          sourceUrl={storySkills[0]!.sourceUrl}
        />
      </StoryCard>
    </StoryGrid>
  ),
}

export const FilePreviewStates: Story = {
  render: () => (
    <StoryGrid columns={2}>
      <StoryCard label="FileContent / text" className="h-80 overflow-hidden">
        <FileContent content={textPreview} />
      </StoryCard>
      <StoryCard label="FileContent / binary" className="h-80 overflow-hidden">
        <FileContent content={binaryPreview} />
      </StoryCard>
      <StoryCard label="FileContent / empty" className="h-80 overflow-hidden">
        <FileContent content={{ kind: 'empty' }} />
      </StoryCard>
      <StoryCard label="UndoToast">
        <UndoToast
          skillNames={[storySkills[0]!.name, storySkills[1]!.name]}
          tombstoneIds={storyTombstoneIds}
          // react-doctor-disable-next-line react-doctor/rendering-hydration-mismatch-time -- Storybook story renders client-only with no SSR hydration boundary; Date.now() here is intentional fixture data (15s expiry) and cannot mismatch.
          expiresAt={toIsoTimestamp(
            new Date(Date.now() + 15_000).toISOString(),
          )}
          summary="Deleted 2 skills. 5 symlinks removed."
          onUndo={() => undefined}
          onView={() => undefined}
          toastId="storybook-undo-toast"
        />
      </StoryCard>
    </StoryGrid>
  ),
}

export const UnlinkDialogOpen: Story = {
  render: () => <UnlinkDialog />,
  parameters: {
    skillsDesktop: {
      state: {
        skills: {
          skillToUnlink: {
            skill: storySkills[1],
            symlink: storySkills[1]!.symlinks[1]!,
          },
        },
      },
    },
  },
}

export const AddSymlinkDialogOpen: Story = {
  render: () => <AddSymlinkModal />,
  parameters: {
    skillsDesktop: {
      state: {
        skills: {
          skillToAddSymlinks: storySkills[1],
          selectedAddAgentIds: ['codex'],
        },
      },
    },
  },
}

export const CopyToAgentsDialogOpen: Story = {
  render: () => <CopyToAgentsModal />,
  parameters: {
    skillsDesktop: {
      state: {
        ui: {
          selectedAgentId: 'codex',
        },
        skills: {
          skillToCopy: storySkills[2],
        },
      },
    },
  },
}

/** Opens the Protect dialog for the Local story skill. */
const protectDialogTarget = {
  kind: 'skill' as const,
  name: storyProtection.skillName,
}

export const ProtectDialogNotProtected: Story = {
  render: () => <ProtectDialog />,
  parameters: {
    skillsDesktop: {
      state: { protection: { dialogTarget: protectDialogTarget } },
    },
  },
}

export const ProtectDialogProtected: Story = {
  render: () => <ProtectDialog />,
  parameters: {
    skillsDesktop: {
      state: {
        protection: {
          records: [storyProtection],
          dialogTarget: protectDialogTarget,
        },
      },
    },
  },
}

export const ProtectDialogNeedsRepair: Story = {
  render: () => <ProtectDialog />,
  parameters: {
    skillsDesktop: {
      state: {
        protection: {
          records: [{ ...storyProtection, state: 'needs-repair' as const }],
          dialogTarget: protectDialogTarget,
        },
      },
    },
  },
}

export const ProtectDialogMissing: Story = {
  render: () => <ProtectDialog />,
  parameters: {
    skillsDesktop: {
      state: {
        protection: {
          records: [{ ...storyProtection, state: 'missing' as const }],
          dialogTarget: { kind: 'record' as const, id: storyProtection.id },
        },
      },
    },
  },
}

const sharedFolder = toAbsolutePath(
  '/Users/raphtalia/.agents/skills/open-to-dia',
)

export const ProtectDialogTwoFolders: Story = {
  render: () => <ProtectDialog />,
  parameters: {
    skillsDesktop: {
      state: {
        skills: {
          items: storySkills.map((skill) =>
            skill.name === storyProtection.skillName
              ? {
                  ...skill,
                  protectableFolders: [sharedFolder, storyProtection.path],
                }
              : skill,
          ),
        },
        protection: {
          records: [storyProtection],
          dialogTarget: protectDialogTarget,
        },
      },
    },
  },
}

export const ProtectNotices: Story = {
  render: () => (
    <StoryCard label="ProtectionNotices / upgrade, missing, no card, damaged">
      <ProtectionNotices />
    </StoryCard>
  ),
  parameters: {
    skillsDesktop: {
      state: {
        skills: { items: [] },
        protection: {
          records: [
            { ...storyProtection, state: 'missing' as const },
            {
              ...storyProtection,
              id: toProtectionRecordId('rex-2a2a2a2a'),
              skillName: toSkillName('rex'),
              state: 'needs-repair' as const,
            },
          ],
          unreadableRecords: [
            {
              id: toProtectionRecordId('old-3b3b3b3b'),
              path: toAbsolutePath('/Users/raphtalia/protected-skills/old'),
            },
          ],
          upgradeItems: [
            { name: toSkillName('open-to-dia'), outcome: 'protected' as const },
            { name: toSkillName('yomiyasu'), outcome: 'downloaded' as const },
            { name: toSkillName('docs'), outcome: 'not-found' as const },
          ],
        },
      },
    },
  },
}

/** The Local story skill as a card in the narrowest, a usual and a wide column. */
const renderProtectCards = (): React.ReactElement => (
  <StoryGrid columns={2}>
    {[232, 347, 480].map((width) => (
      <StoryCard key={width} label={`SkillItem / ${width}px`}>
        <div style={{ width }}>
          <SkillItem skill={storySkills[2]!} />
        </div>
      </StoryCard>
    ))}
  </StoryGrid>
)

export const ProtectCards: Story = {
  render: renderProtectCards,
  parameters: {
    skillsDesktop: { state: { protection: { records: [storyProtection] } } },
  },
}

export const ProtectCardsNeedRepair: Story = {
  render: renderProtectCards,
  parameters: {
    skillsDesktop: {
      state: {
        protection: {
          records: [{ ...storyProtection, state: 'needs-repair' as const }],
        },
      },
    },
  },
}

/** Real skill names, so long paths wrap in the stories as they do in the app. */
const deletedSkillNames = [
  'agent-desktop',
  'better-auth-security-best-practices',
  'design-review',
  'next-cache-components-adoption',
  'office-hours',
  'remotion-best-practices',
]

/**
 * Make symlink rows of one agent for the deleted items stories.
 * @param agentFolder - Folder below the story home.
 * @param count - Number of rows.
 * @returns Entries as the main process reports them.
 * @example storyLinks('.codex/skills', 2)
 */
function storyLinks(agentFolder: string, count: number): RemovedEntry[] {
  return Array.from({ length: count }, (_, index) => {
    const name = deletedSkillNames[index % deletedSkillNames.length]!
    const suffix =
      index < deletedSkillNames.length
        ? ''
        : `-${Math.floor(index / deletedSkillNames.length)}`
    return {
      path: toAbsolutePath(`/Users/story/${agentFolder}/${name}${suffix}`),
      kind: 'symlink',
    }
  })
}

/** 239 items of six hidden agents, as in the toast that started this list. */
const deletedHiddenAgents = buildDeletedAgentFolders(
  [
    { agentName: 'Codex' as const, folder: '.codex/skills', links: 60 },
    { agentName: 'Cline' as const, folder: '.cline/skills', links: 45 },
    { agentName: 'Warp' as const, folder: '.warp/skills', links: 40 },
    { agentName: 'Goose' as const, folder: '.config/goose/skills', links: 38 },
    { agentName: 'Trae' as const, folder: '.trae/skills', links: 31 },
    { agentName: 'Roo Code' as const, folder: '.roo/skills', links: 24 },
  ].map(({ agentName, folder, links }, index) => ({
    agentName,
    agentPath: toAbsolutePath(`/Users/story/${folder}`),
    result: {
      removed:
        index === 0
          ? [
              ...storyLinks(folder, links),
              {
                path: toAbsolutePath(`/Users/story/${folder}/my-draft`),
                kind: 'folder' as const,
              },
            ]
          : storyLinks(folder, links),
      kept:
        index === 0
          ? [
              toAbsolutePath(`/Users/story/${folder}/release-checklist`),
              toAbsolutePath(`/Users/story/${folder}/tone-of-voice`),
            ]
          : [],
      failed:
        index === 1
          ? [
              {
                path: toAbsolutePath(`/Users/story/${folder}/locked-notes`),
                message: "EACCES: permission denied, rename 'locked-notes'",
              },
            ]
          : [],
      ...(index > 1 ? { trashName: 'skills.trash-3f2a91c4' } : {}),
    },
  })),
  [],
  true,
)!

const deletedSkills = buildDeletedSkills({
  items: [
    ...storySkills.slice(0, 2).map(({ name }, index) => ({
      skillName: name,
      outcome: 'deleted' as const,
      tombstoneId: storyTombstoneIds[index]!,
      removed: [
        {
          path: toAbsolutePath(`/Users/story/.agents/skills/${name}`),
          kind: 'folder' as const,
        },
        ...['.claude', '.cursor', '.codex'].map((agentFolder) => ({
          path: toAbsolutePath(`/Users/story/${agentFolder}/skills/${name}`),
          kind: 'symlink' as const,
        })),
      ],
    })),
    {
      skillName: storySkills[2]!.name,
      outcome: 'orphan-cleared',
      removed: storyLinks('.windsurf/skills', 1),
    },
  ],
  reviewedPaths: new Map(),
  kept: [],
  undo: {
    toastId: 'storybook-undo-toast',
    // An hour, so the story can be read without the countdown running out.
    expiresAt: toIsoTimestamp(new Date(Date.now() + 3_600_000).toISOString()),
  },
})!

/**
 * One story per state of the dialog, opened through the store like in the app.
 * @param deletedItems - The list to show.
 * @returns A story.
 * @example deletedItemsStory(deletedSkills)
 */
function deletedItemsStory(deletedItems: DeletedItems): Story {
  return {
    render: () => <DeletedItemsDialog />,
    parameters: { skillsDesktop: { state: { ui: { deletedItems } } } },
  }
}

export const DeletedItemsOfHiddenAgents = deletedItemsStory(deletedHiddenAgents)

export const DeletedItemsWithUndo = deletedItemsStory(deletedSkills)

export const DeletedItemsUndoExpired = deletedItemsStory({
  ...deletedSkills,
  undo: {
    toastId: 'storybook-undo-toast',
    expiresAt: toIsoTimestamp('2020-01-01T00:00:00.000Z'),
  },
})

export const DeletedItemsRestored = deletedItemsStory({
  ...deletedSkills,
  restored: storyTombstoneIds.slice(0, 2).map((tombstoneId) => ({
    tombstoneId,
    result: { outcome: 'restored', notRestored: [] },
  })),
})

export const DeletedItemsPartlyRestored = deletedItemsStory({
  ...deletedSkills,
  restored: [
    {
      tombstoneId: storyTombstoneIds[0]!,
      result: {
        outcome: 'restored',
        notRestored: [
          {
            path: toAbsolutePath('/Users/story/.cursor/skills/design-review'),
            message: 'Something else is at this path now',
          },
        ],
      },
    },
    {
      tombstoneId: storyTombstoneIds[1]!,
      result: {
        outcome: 'error',
        error: {
          message:
            'A skill already exists at the original path. The files are in /Users/story/.agents/.trash/1778371200000-qa-electron-b5c6d7e8',
        },
      },
    },
  ],
})
