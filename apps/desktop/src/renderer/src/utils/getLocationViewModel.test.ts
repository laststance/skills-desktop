import { describe, expect, test } from 'vitest'

import type {
  AgentId,
  FilesystemEntryIdentity,
  Skill,
  SymlinkInfo,
} from '@/shared/types'
import {
  toAbsolutePath,
  toFileSizeBytes,
  toSkillName,
  toSymlinkCount,
  toUnixTimestampMs,
} from '@/shared/types'

import { getLocationViewModel } from './getLocationViewModel'

const makeSymlink = (
  agentId: AgentId,
  linkPath: SymlinkInfo['linkPath'],
  targetPath: SymlinkInfo['targetPath'],
  isLocal = false,
): SymlinkInfo => ({
  agentId,
  agentName: agentId as SymlinkInfo['agentName'],
  status: 'valid',
  targetPath,
  linkPath,
  isLocal,
})

const makeSkill = (
  path: Skill['path'],
  symlinks: SymlinkInfo[],
  isSource = true,
): Skill => ({
  name: toSkillName('foo'),
  description: 'foo skill',
  path,
  symlinkCount: toSymlinkCount(
    symlinks.filter((s) => s.status === 'valid').length,
  ),
  symlinks,
  isSource,
  isOrphan: false,
})

const makeFolderIdentity = (ino: number): FilesystemEntryIdentity => ({
  kind: 'directory',
  dev: 1,
  ino,
  size: toFileSizeBytes(96),
  ctimeMs: toUnixTimestampMs(1000),
  mtimeMs: toUnixTimestampMs(1000),
})

describe('getLocationViewModel', () => {
  test('shows only the source path when no agent is selected', () => {
    // Arrange — a sourced skill linked into opencode, but nothing selected
    const skill = makeSkill(toAbsolutePath('/u/me/.agents/skills/foo'), [
      makeSymlink(
        'opencode',
        toAbsolutePath('/u/me/.opencode/skills/foo'),
        toAbsolutePath('/u/me/.agents/skills/foo'),
      ),
    ])

    // Act
    const viewModel = getLocationViewModel(skill, null)

    // Assert — with no selection there is no agent symlink to surface
    expect(viewModel).toEqual({ sourcePath: '/u/me/.agents/skills/foo' })
  })

  test('shows only the source path when the selected agent has no symlink for this skill', () => {
    // Arrange — skill is linked into opencode but the selected agent is cursor
    const skill = makeSkill(toAbsolutePath('/u/me/.agents/skills/foo'), [
      makeSymlink(
        'opencode',
        toAbsolutePath('/u/me/.opencode/skills/foo'),
        toAbsolutePath('/u/me/.agents/skills/foo'),
      ),
    ])

    // Act
    const viewModel = getLocationViewModel(skill, 'cursor')

    // Assert — cursor has no link here, so no symlink path is shown
    expect(viewModel).toEqual({ sourcePath: '/u/me/.agents/skills/foo' })
  })

  test('hides the symlink path for a local skill whose link path equals its own path', () => {
    // Arrange — a local (non-sourced) cursor skill that links to itself
    const skill = makeSkill(
      toAbsolutePath('/u/me/.cursor/skills/foo'),
      [
        makeSymlink(
          'cursor',
          toAbsolutePath('/u/me/.cursor/skills/foo'),
          toAbsolutePath('/u/me/.cursor/skills/foo'),
          true,
        ),
      ],
      false,
    )

    // Act
    const viewModel = getLocationViewModel(skill, 'cursor')

    // Assert — a self-referential local link is not shown as a separate path
    expect(viewModel).toEqual({ sourcePath: '/u/me/.cursor/skills/foo' })
  })

  test('shows the symlink path when the selected agent links to a different path', () => {
    // Arrange — skill sourced in .agents and linked into both opencode and claude
    const skill = makeSkill(toAbsolutePath('/u/me/.agents/skills/foo'), [
      makeSymlink(
        'opencode',
        toAbsolutePath('/u/me/.opencode/skills/foo'),
        toAbsolutePath('/u/me/.agents/skills/foo'),
      ),
      makeSymlink(
        'claude-code',
        toAbsolutePath('/u/me/.claude/skills/foo'),
        toAbsolutePath('/u/me/.agents/skills/foo'),
      ),
    ])

    // Act
    const viewModel = getLocationViewModel(skill, 'opencode')

    // Assert — opencode's distinct link path surfaces alongside the source
    expect(viewModel).toEqual({
      sourcePath: '/u/me/.agents/skills/foo',
      agentEntry: { label: 'Symlink', path: '/u/me/.opencode/skills/foo' },
    })
  })

  test('calls the own folder of the selected agent a local folder, not a symlink', () => {
    // Arrange: a shared skill, and Cursor has a copy with the same name
    const skill: Skill = {
      ...makeSkill(toAbsolutePath('/u/me/.agents/skills/foo'), [
        {
          agentId: 'cursor',
          agentName: 'Cursor',
          status: 'valid',
          linkPath: toAbsolutePath('/u/me/.cursor/skills/foo'),
          isLocal: true,
          filesystemIdentity: makeFolderIdentity(20),
        },
      ]),
      filesystemIdentity: makeFolderIdentity(10),
    }

    // Act
    const viewModel = getLocationViewModel(skill, 'cursor')

    // Assert
    expect(viewModel).toEqual({
      sourcePath: '/u/me/.agents/skills/foo',
      agentEntry: { label: 'Local Folder', path: '/u/me/.cursor/skills/foo' },
    })
  })

  test('keeps the word symlink when the whole skills folder of the agent leads to the shared one', () => {
    // Arrange: ~/.gemini/skills is a link to ~/.agents/skills, so both paths are one folder
    const sharedFolder = makeFolderIdentity(10)
    const skill: Skill = {
      ...makeSkill(toAbsolutePath('/u/me/.agents/skills/foo'), [
        {
          agentId: 'gemini-cli',
          agentName: 'Gemini CLI',
          status: 'valid',
          linkPath: toAbsolutePath('/u/me/.gemini/skills/foo'),
          isLocal: true,
          filesystemIdentity: sharedFolder,
        },
      ]),
      filesystemIdentity: sharedFolder,
    }

    // Act
    const viewModel = getLocationViewModel(skill, 'gemini-cli')

    // Assert
    expect(viewModel).toEqual({
      sourcePath: '/u/me/.agents/skills/foo',
      agentEntry: { label: 'Symlink', path: '/u/me/.gemini/skills/foo' },
    })
  })
})
