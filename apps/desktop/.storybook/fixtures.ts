import {
  toBackupVersionId,
  toProtectionRecordId,
  type ProtectionStatus,
} from '@/shared/protection'
import { DEFAULT_SETTINGS, type Settings } from '@/shared/settings'
import {
  repositoryId,
  semanticVersion,
  toAbsolutePath,
  toAgentCount,
  toFileExtension,
  toFileName,
  toFileSizeBytes,
  toHttpUrl,
  toHumanFileSize,
  toIsoTimestamp,
  toLineCount,
  toPosixRelativePath,
  toSkillCount,
  toSkillName,
  toSymlinkCount,
  tombstoneId,
  type Agent,
  type BookmarkedSkill,
  type Skill,
  type SkillFile,
  type SkillFileContent,
  type SourceStats,
  type SyncExecuteResult,
  type SyncPreviewResult,
  type UpdateInfo,
} from '@/shared/types'

const now = '2026-05-10T09:00:00.000Z'

/**
 * Agent matrix used by component stories.
 *
 * @returns Realistic installed and not-installed agent rows.
 * @example
 * storyAgents.filter((agent) => agent.exists)
 */
export const storyAgents: Agent[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    path: toAbsolutePath('/Users/raphtalia/.claude/skills'),
    exists: true,
    skillCount: toSkillCount(8),
    localSkillCount: toSkillCount(1),
  },
  {
    id: 'cursor',
    name: 'Cursor',
    path: toAbsolutePath('/Users/raphtalia/.cursor/skills'),
    exists: true,
    skillCount: toSkillCount(6),
    localSkillCount: toSkillCount(0),
  },
  {
    id: 'codex',
    name: 'Codex',
    path: toAbsolutePath('/Users/raphtalia/.codex/skills'),
    exists: true,
    skillCount: toSkillCount(5),
    localSkillCount: toSkillCount(2),
  },
  {
    id: 'gemini-cli',
    name: 'Gemini CLI',
    path: toAbsolutePath('/Users/raphtalia/.gemini/skills'),
    exists: false,
    skillCount: toSkillCount(0),
    localSkillCount: toSkillCount(0),
  },
]

/**
 * Skill fixtures covering valid, broken, missing, local, and orphan states.
 *
 * @returns Skills whose symlink matrix exercises status colors and row actions.
 * @example
 * storySkills.find((skill) => skill.isOrphan)
 */
export const storySkills: Skill[] = [
  {
    name: toSkillName('design-review'),
    description:
      'Designer-eye QA for spacing, hierarchy, interaction polish, and screenshots.',
    path: toAbsolutePath('/Users/raphtalia/.agents/skills/design-review'),
    symlinkCount: toSymlinkCount(3),
    isSource: true,
    isOrphan: false,
    source: repositoryId('laststance/gstack'),
    sourceUrl: toHttpUrl('https://github.com/laststance/gstack'),
    symlinks: [
      {
        agentId: 'claude-code',
        agentName: 'Claude Code',
        status: 'valid',
        targetPath: toAbsolutePath(
          '/Users/raphtalia/.agents/skills/design-review',
        ),
        linkPath: toAbsolutePath(
          '/Users/raphtalia/.claude/skills/design-review',
        ),
        isLocal: false,
      },
      {
        agentId: 'cursor',
        agentName: 'Cursor',
        status: 'valid',
        targetPath: toAbsolutePath(
          '/Users/raphtalia/.agents/skills/design-review',
        ),
        linkPath: toAbsolutePath(
          '/Users/raphtalia/.cursor/skills/design-review',
        ),
        isLocal: false,
      },
      {
        agentId: 'codex',
        agentName: 'Codex',
        status: 'valid',
        targetPath: toAbsolutePath(
          '/Users/raphtalia/.agents/skills/design-review',
        ),
        linkPath: toAbsolutePath(
          '/Users/raphtalia/.codex/skills/design-review',
        ),
        isLocal: false,
      },
    ],
  },
  {
    name: toSkillName('qa-electron'),
    description:
      'Runs Electron UI verification through Playwright and the debug port.',
    path: toAbsolutePath('/Users/raphtalia/.agents/skills/qa-electron'),
    symlinkCount: toSymlinkCount(2),
    isSource: true,
    isOrphan: false,
    source: repositoryId('laststance/gstack'),
    sourceUrl: toHttpUrl('https://github.com/laststance/gstack'),
    symlinks: [
      {
        agentId: 'claude-code',
        agentName: 'Claude Code',
        status: 'valid',
        targetPath: toAbsolutePath(
          '/Users/raphtalia/.agents/skills/qa-electron',
        ),
        linkPath: toAbsolutePath('/Users/raphtalia/.claude/skills/qa-electron'),
        isLocal: false,
      },
      {
        agentId: 'cursor',
        agentName: 'Cursor',
        status: 'broken',
        targetPath: toAbsolutePath(
          '/Users/raphtalia/.agents/skills/qa-electron',
        ),
        linkPath: toAbsolutePath('/Users/raphtalia/.cursor/skills/qa-electron'),
        isLocal: false,
      },
      {
        agentId: 'codex',
        agentName: 'Codex',
        status: 'missing',
        linkPath: toAbsolutePath('/Users/raphtalia/.codex/skills/qa-electron'),
        isLocal: false,
      },
    ],
  },
  {
    name: toSkillName('open-to-dia'),
    description: 'Local macOS launcher skill for opening current URLs in Dia.',
    path: toAbsolutePath('/Users/raphtalia/.codex/skills/open-to-dia'),
    symlinkCount: toSymlinkCount(0),
    isSource: false,
    isOrphan: false,
    symlinks: [
      {
        agentId: 'codex',
        agentName: 'Codex',
        status: 'valid',
        linkPath: toAbsolutePath('/Users/raphtalia/.codex/skills/open-to-dia'),
        isLocal: true,
      },
    ],
    protectableFolders: [
      toAbsolutePath('/Users/raphtalia/.codex/skills/open-to-dia'),
    ],
  },
  {
    name: toSkillName('retired-skill'),
    description: 'Source folder removed; remaining links need cleanup.',
    path: toAbsolutePath('/Users/raphtalia/.agents/skills/retired-skill'),
    symlinkCount: toSymlinkCount(0),
    isSource: false,
    isOrphan: true,
    symlinks: [
      {
        agentId: 'claude-code',
        agentName: 'Claude Code',
        status: 'broken',
        targetPath: toAbsolutePath(
          '/Users/raphtalia/.agents/skills/retired-skill',
        ),
        linkPath: toAbsolutePath(
          '/Users/raphtalia/.claude/skills/retired-skill',
        ),
        isLocal: false,
      },
      {
        agentId: 'cursor',
        agentName: 'Cursor',
        status: 'broken',
        targetPath: toAbsolutePath(
          '/Users/raphtalia/.agents/skills/retired-skill',
        ),
        linkPath: toAbsolutePath(
          '/Users/raphtalia/.cursor/skills/retired-skill',
        ),
        isLocal: false,
      },
    ],
  },
]

/**
 * Record of the Local story skill, as `protection:check` answers it.
 * @example { ...storyProtection, state: 'missing' }
 */
export const storyProtection: ProtectionStatus = {
  id: toProtectionRecordId('open-to-dia-1f2e3d4c'),
  skillName: toSkillName('open-to-dia'),
  path: toAbsolutePath('/Users/raphtalia/.codex/skills/open-to-dia'),
  scanPaths: [toAbsolutePath('/Users/raphtalia/.codex/skills/open-to-dia')],
  state: 'protected',
  checkedAt: toIsoTimestamp('2026-12-30T01:12:00.000Z'),
  waitingLinks: [],
  versions: [
    {
      id: toBackupVersionId('1798593120000-cccccccc'),
      savedAt: toIsoTimestamp('2026-12-30T01:12:00.000Z'),
      isFirst: false,
    },
    {
      id: toBackupVersionId('1798532400000-bbbbbbbb'),
      savedAt: toIsoTimestamp('2026-12-29T08:20:00.000Z'),
      isFirst: false,
    },
    {
      id: toBackupVersionId('1798300000000-aaaaaaaa'),
      savedAt: toIsoTimestamp('2026-12-26T15:46:40.000Z'),
      isFirst: true,
    },
  ],
}

export const storyBookmarks: BookmarkedSkill[] = [
  {
    name: toSkillName('task'),
    repo: repositoryId('vercel-labs/skills'),
    url: toHttpUrl('https://github.com/vercel-labs/skills'),
    bookmarkedAt: toIsoTimestamp(now),
  },
  {
    name: toSkillName('browser-use'),
    repo: repositoryId('browser-use/skills'),
    url: toHttpUrl('https://github.com/browser-use/skills'),
    bookmarkedAt: toIsoTimestamp(now),
  },
]

export const storySourceStats: SourceStats = {
  path: toAbsolutePath('/Users/raphtalia/.agents/skills'),
  skillCount: toSkillCount(storySkills.length),
  totalSize: toHumanFileSize('4.8 MB'),
  lastModified: toIsoTimestamp(now),
  skillLockPath: toAbsolutePath('/Users/raphtalia/.agents/.skill-lock.json'),
}

export const storySkillFiles: SkillFile[] = [
  {
    name: toFileName('SKILL.md'),
    path: toAbsolutePath(
      '/Users/raphtalia/.agents/skills/design-review/SKILL.md',
    ),
    relativePath: toPosixRelativePath('SKILL.md'),
    extension: toFileExtension('.md'),
    size: toFileSizeBytes(2048),
    previewable: 'text',
  },
  {
    name: toFileName('qa.md'),
    path: toAbsolutePath(
      '/Users/raphtalia/.agents/skills/design-review/references/qa.md',
    ),
    relativePath: toPosixRelativePath('references/qa.md'),
    extension: toFileExtension('.md'),
    size: toFileSizeBytes(1024),
    previewable: 'text',
  },
  {
    name: toFileName('diagram.png'),
    path: toAbsolutePath(
      '/Users/raphtalia/.agents/skills/design-review/assets/diagram.png',
    ),
    relativePath: toPosixRelativePath('assets/diagram.png'),
    extension: toFileExtension('.png'),
    size: toFileSizeBytes(9280),
    previewable: 'image',
  },
]

export const storySkillFileContent: SkillFileContent = {
  name: toFileName('SKILL.md'),
  content: [
    '---',
    'name: design-review',
    'description: Designer-eye QA for production UI',
    '---',
    '',
    '## Workflow',
    '',
    '1. Capture the interface.',
    '2. Mark hierarchy and spacing issues.',
    '3. Fix source and verify with screenshots.',
  ].join('\n'),
  extension: toFileExtension('.md'),
  lineCount: toLineCount(10),
}

export const storySyncPreview: SyncPreviewResult = {
  forAgent: 'cursor',
  totalSkills: toSkillCount(4),
  totalAgents: toAgentCount(1),
  toCreate: toSymlinkCount(3),
  alreadySynced: toSymlinkCount(0),
  conflicts: [
    {
      skillName: toSkillName('qa-electron'),
      agentId: 'cursor',
      agentName: 'Cursor',
      agentSkillPath: toAbsolutePath(
        '/Users/raphtalia/.cursor/skills/qa-electron',
      ),
    },
  ],
}

export const storySyncResult: SyncExecuteResult = {
  success: false,
  created: toSymlinkCount(1),
  skipped: toSymlinkCount(1),
  errors: [
    {
      path: toAbsolutePath('/Users/raphtalia/.cursor/skills/retired-skill'),
      error: 'Broken symlink already removed',
    },
  ],
  details: [
    {
      skillName: toSkillName('design-review'),
      agentName: 'Cursor',
      action: 'created',
    },
    {
      skillName: toSkillName('task'),
      agentName: 'Cursor',
      action: 'skipped',
    },
    {
      skillName: toSkillName('retired-skill'),
      agentName: 'Cursor',
      action: 'error',
      error: 'Broken symlink already removed',
    },
  ],
}

export const storySettings: Settings = {
  ...DEFAULT_SETTINGS,
  hiddenAgentIds: ['cursor'],
}

export const storyUpdateInfo: UpdateInfo = {
  version: semanticVersion('0.17.0'),
  releaseNotes: 'Storybook polish and component coverage.',
}

export const storyTombstoneIds = [
  tombstoneId('1778371200000-design-review-a1b2c3d4'),
  tombstoneId('1778371200000-qa-electron-b5c6d7e8'),
]
