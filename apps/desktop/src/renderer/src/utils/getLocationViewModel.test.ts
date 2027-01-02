import { describe, expect, test } from 'vitest'

import type {
  Agent,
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

/** Two paths with one `ino` lead to one folder. */
const makeIdentity = (
  kind: FilesystemEntryIdentity['kind'],
  ino: number,
): FilesystemEntryIdentity => ({
  kind,
  dev: 1,
  ino,
  size: toFileSizeBytes(96),
  ctimeMs: toUnixTimestampMs(1000),
  mtimeMs: toUnixTimestampMs(1000),
})

/** What the scan found in the skills folder of one agent, under the name of the skill. */
const makeSlot = (
  agentId: AgentId,
  linkPath: string,
  isLocal: boolean,
  ino = 20,
): SymlinkInfo => ({
  agentId,
  agentName: agentId as SymlinkInfo['agentName'],
  status: 'valid',
  linkPath: toAbsolutePath(linkPath),
  isLocal,
  // Only a folder gets one.
  filesystemIdentity: isLocal ? makeIdentity('directory', ino) : undefined,
})

const makeSkill = (path: string, symlinks: SymlinkInfo[]): Skill => ({
  name: toSkillName('foo'),
  description: 'foo skill',
  path: toAbsolutePath(path),
  filesystemIdentity: makeIdentity('directory', 10),
  symlinkCount: toSymlinkCount(symlinks.length),
  symlinks,
  isSource: true,
  isOrphan: false,
})

/** The selected agent. `kind` says whether its skills folder is a folder or itself a link. */
const makeAgent = (
  id: AgentId,
  kind: FilesystemEntryIdentity['kind'] = 'directory',
): Pick<Agent, 'id' | 'filesystemIdentity'> => ({
  id,
  filesystemIdentity: makeIdentity(kind, 1),
})

describe('getLocationViewModel', () => {
  test('shows only the source path when no agent is selected', () => {
    // Arrange
    const skill = makeSkill('/u/me/.agents/skills/foo', [
      makeSlot('opencode', '/u/me/.opencode/skills/foo', false),
    ])

    // Act
    const viewModel = getLocationViewModel(skill, undefined)

    // Assert
    expect(viewModel).toEqual({ sourcePath: '/u/me/.agents/skills/foo' })
  })

  test('shows only the source path when the selected agent does not have the skill', () => {
    // Arrange
    const skill = makeSkill('/u/me/.agents/skills/foo', [
      makeSlot('opencode', '/u/me/.opencode/skills/foo', false),
    ])

    // Act
    const viewModel = getLocationViewModel(skill, makeAgent('cursor'))

    // Assert
    expect(viewModel).toEqual({ sourcePath: '/u/me/.agents/skills/foo' })
  })

  test('shows one path for a skill that lives only in the folder of the selected agent', () => {
    // Arrange
    const skill = makeSkill('/u/me/.cursor/skills/foo', [
      makeSlot('cursor', '/u/me/.cursor/skills/foo', true),
    ])

    // Act
    const viewModel = getLocationViewModel(skill, makeAgent('cursor'))

    // Assert
    expect(viewModel).toEqual({ sourcePath: '/u/me/.cursor/skills/foo' })
  })

  test('names the symlink of the selected agent, not the one of another agent', () => {
    // Arrange
    const skill = makeSkill('/u/me/.agents/skills/foo', [
      makeSlot('claude-code', '/u/me/.claude/skills/foo', false),
      makeSlot('opencode', '/u/me/.opencode/skills/foo', false),
    ])

    // Act
    const viewModel = getLocationViewModel(skill, makeAgent('opencode'))

    // Assert
    expect(viewModel).toEqual({
      sourcePath: '/u/me/.agents/skills/foo',
      agentEntry: { label: 'Symlink', path: '/u/me/.opencode/skills/foo' },
    })
  })

  test('calls a real folder of the selected agent a local folder, not a symlink', () => {
    // Arrange: a shared skill, and Cursor has a folder with the same name
    const skill = makeSkill('/u/me/.agents/skills/foo', [
      makeSlot('cursor', '/u/me/.cursor/skills/foo', true),
    ])

    // Act
    const viewModel = getLocationViewModel(skill, makeAgent('cursor'))

    // Assert
    expect(viewModel).toEqual({
      sourcePath: '/u/me/.agents/skills/foo',
      agentEntry: { label: 'Local folder', path: '/u/me/.cursor/skills/foo' },
    })
  })

  test('keeps the word symlink when the whole skills folder of the agent leads to the shared one', () => {
    // Arrange: ~/.gemini/skills is a link to ~/.agents/skills, so the scan sees a folder in it
    const skill = makeSkill('/u/me/.agents/skills/foo', [
      makeSlot('gemini-cli', '/u/me/.gemini/skills/foo', true, 10),
    ])

    // Act
    const viewModel = getLocationViewModel(
      skill,
      makeAgent('gemini-cli', 'symlink'),
    )

    // Assert
    expect(viewModel).toEqual({
      sourcePath: '/u/me/.agents/skills/foo',
      agentEntry: { label: 'Symlink', path: '/u/me/.gemini/skills/foo' },
    })
  })

  test('calls a copy a local folder when the skills folder of the agent leads into dotfiles', () => {
    // Arrange: ~/.claude/skills is a link to ~/dotfiles/claude-skills, which has its own foo
    const skill = makeSkill('/u/me/.agents/skills/foo', [
      makeSlot('claude-code', '/u/me/.claude/skills/foo', true, 20),
    ])

    // Act
    const viewModel = getLocationViewModel(
      skill,
      makeAgent('claude-code', 'symlink'),
    )

    // Assert
    expect(viewModel).toEqual({
      sourcePath: '/u/me/.agents/skills/foo',
      agentEntry: { label: 'Local folder', path: '/u/me/.claude/skills/foo' },
    })
  })

  test('calls the folder of the agent a local folder when the shared skills folder leads to it', () => {
    // Arrange: ~/.agents/skills is a link to ~/.claude/skills
    const skill = makeSkill('/u/me/.agents/skills/foo', [
      makeSlot('claude-code', '/u/me/.claude/skills/foo', true, 10),
    ])

    // Act
    const viewModel = getLocationViewModel(skill, makeAgent('claude-code'))

    // Assert
    expect(viewModel).toEqual({
      sourcePath: '/u/me/.agents/skills/foo',
      agentEntry: { label: 'Local folder', path: '/u/me/.claude/skills/foo' },
    })
  })
})
