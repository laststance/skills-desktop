import { describe, expect, test } from 'vitest'

import type { AgentId, Skill, SymlinkInfo } from '@/shared/types'
import {
  toUnixTimestampMs,
  toAbsolutePath,
  toFileSizeBytes,
} from '@/shared/types'

import {
  getBulkIneligibilityReason,
  getCardClickIntent,
  getCardCornerSpaceClass,
  getSkillItemVisibility,
  type SkillVisibilityInput,
} from './skillItemHelpers'

/**
 * Create a mock SymlinkInfo for testing
 */
function makeSymlink(
  overrides: Partial<SymlinkInfo> & { agentId: AgentId },
): SymlinkInfo {
  return {
    agentName: 'Test Agent' as SymlinkInfo['agentName'],
    status: 'valid',
    targetPath: toAbsolutePath('/target'),
    linkPath: toAbsolutePath('/link'),
    isLocal: false,
    ...overrides,
  }
}

/**
 * Bundle a list of symlinks into the minimal `Skill` shape that
 * {@link getSkillItemVisibility} reads. `isOrphan` is auto-derived from the
 * symlinks (every entry broken/missing AND no local copy = orphan), matching
 * what `scanOrphanSymlinks` would set in production. Override when a test
 * needs to assert the inverse. `skillMdSymlinkTarget` lives on each
 * `SymlinkInfo` slot — pass it via `makeSymlink` to simulate a gstack-managed
 * local skill whose SKILL.md symlinks into the gstack source tree.
 */
function makeSkill(
  symlinks: SymlinkInfo[],
  overrides?: Partial<Pick<Skill, 'isOrphan'>>,
): SkillVisibilityInput {
  const derivedOrphan =
    symlinks.length > 0 &&
    symlinks.some((s) => s.status === 'broken') &&
    !symlinks.some((s) => s.status === 'valid' || s.isLocal)
  return {
    symlinks,
    isOrphan: overrides?.isOrphan ?? derivedOrphan,
  }
}

describe('getSkillItemVisibility', () => {
  describe('global view (no agent selected)', () => {
    test('keeps a shared source symlink visible without offering to delete or distribute its target', () => {
      // Arrange
      const linked: SkillVisibilityInput = {
        ...makeSkill([]),
        filesystemIdentity: {
          kind: 'symlink',
          dev: 1,
          ino: 2,
          size: toFileSizeBytes(8),
          ctimeMs: toUnixTimestampMs(0),
          mtimeMs: toUnixTimestampMs(0),
        },
      }

      // Act
      const actions = getSkillItemVisibility(null, linked)

      // Assert
      expect(actions.showDeleteButton).toBe(false)
      expect(actions.showAddButton).toBe(false)
    })

    test('offers Delete and Add but no Unlink in the global view of a skill with no symlinks', () => {
      // Arrange — global view (no agent selected), skill with no symlinks.
      // Act
      const result = getSkillItemVisibility(null, makeSkill([]))

      // Assert
      expect(result.showDeleteButton).toBe(true)
      expect(result.showAddButton).toBe(true)
      expect(result.showUnlinkButton).toBe(false)
      expect(result.isLinked).toBe(false)
      expect(result.selectedAgentSymlink).toBeNull()
      expect(result.selectedLocalSkillInfo).toBeNull()
    })

    test('keeps Delete and Add (still no Unlink) in the global view even when symlinks exist', () => {
      // Arrange — global view, skill with an existing symlink.
      const symlinks = [makeSymlink({ agentId: 'cursor' })]

      // Act
      const result = getSkillItemVisibility(null, makeSkill(symlinks))

      // Assert
      expect(result.showDeleteButton).toBe(true)
      expect(result.showAddButton).toBe(true)
      expect(result.showUnlinkButton).toBe(false)
    })
  })

  describe('agent filtered view (agent selected)', () => {
    test('hides both Delete and Add when the selected agent has no copy of the skill', () => {
      // Arrange — an agent is selected but the skill has no symlinks for it.
      // Act
      const result = getSkillItemVisibility('cursor', makeSkill([]))

      // Assert
      expect(result.showDeleteButton).toBe(false)
      expect(result.showAddButton).toBe(false)
    })

    test('offers Add when the selected agent already has a valid symlink', () => {
      // Arrange — selected agent has a valid (non-local) symlink.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'valid', isLocal: false }),
      ]

      // Act
      const result = getSkillItemVisibility('cursor', makeSkill(symlinks))

      // Assert
      expect(result.showAddButton).toBe(true)
    })

    test('offers Add when the selected agent has a local copy of the skill', () => {
      // Arrange — selected agent has a local skill.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'valid', isLocal: true }),
      ]

      // Act
      const result = getSkillItemVisibility('cursor', makeSkill(symlinks))

      // Assert
      expect(result.showAddButton).toBe(true)
    })

    test('offers Unlink and marks the skill linked when the selected agent has a valid symlink', () => {
      // Arrange — selected agent has a valid (non-local) symlink.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'valid', isLocal: false }),
      ]

      // Act
      const result = getSkillItemVisibility('cursor', makeSkill(symlinks))

      // Assert
      expect(result.showUnlinkButton).toBe(true)
      expect(result.isLinked).toBe(true)
      expect(result.selectedAgentSymlink).toBe(symlinks[0])
    })

    test('hides normal unlink for orphan-only broken symlink so reviewed cleanup owns it', () => {
      // Broken rows can become live after scan. The normal per-row unlink
      // lacks reviewed target revalidation, so cleanup must route through the
      // exact broken-slot IPC instead of this generic affordance.
      // Arrange — selected agent has only a broken symlink.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'broken', isLocal: false }),
      ]

      // Act
      const result = getSkillItemVisibility('cursor', makeSkill(symlinks))

      // Assert
      expect(result.showUnlinkButton).toBe(false)
      // isLinked still requires status==='valid'; broken does NOT count as
      // linked.
      expect(result.isLinked).toBe(false)
    })

    test('hides normal unlink for broken symlink even when another agent has a valid copy', () => {
      // Live source skill with one healthy and one broken agent link — the
      // source exists, but the reviewed link path can still be stale by the
      // time the user clicks. The cleanup IPC owns the safe path.
      // Arrange — selected agent broken, another agent valid.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'broken', isLocal: false }),
        makeSymlink({ agentId: 'codex', status: 'valid', isLocal: false }),
      ]

      // Act
      const result = getSkillItemVisibility('cursor', makeSkill(symlinks))

      // Assert
      expect(result.showUnlinkButton).toBe(false)
      expect(result.isLinked).toBe(false)
    })

    test('hides Add and Copy when the selected agent row is broken', () => {
      // The source exists through another agent, but Cursor's visible row is a
      // broken slot. Add/Copy would route through a generic source-copy flow
      // instead of the reviewed cleanup path for this exact broken link.
      // Arrange — selected agent broken, another agent valid.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'broken', isLocal: false }),
        makeSymlink({ agentId: 'codex', status: 'valid', isLocal: false }),
      ]

      // Act
      const result = getSkillItemVisibility('cursor', makeSkill(symlinks))

      // Assert
      expect(result.showAddButton).toBe(false)
      expect(result.showCopyButton).toBe(false)
    })

    test('hides Unlink and exposes no selected symlink when the skill has none for the selected agent', () => {
      // Arrange — the skill is symlinked for a different agent, not the selected one.
      const symlinks = [
        makeSymlink({ agentId: 'codex', status: 'valid', isLocal: false }),
      ]

      // Act
      const result = getSkillItemVisibility('cursor', makeSkill(symlinks))

      // Assert
      expect(result.showUnlinkButton).toBe(false)
      expect(result.selectedAgentSymlink).toBeNull()
    })

    test('offers Unlink for a local skill and routes it through the local-skill slot, not the symlink slot', () => {
      // Arrange — selected agent has a local skill.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'valid', isLocal: true }),
      ]

      // Act
      const result = getSkillItemVisibility('cursor', makeSkill(symlinks))

      // Assert
      expect(result.showUnlinkButton).toBe(true)
      expect(result.selectedAgentSymlink).toBeNull()
      expect(result.selectedLocalSkillInfo).toBe(symlinks[0])
    })

    test('flags a local skill as local (not linked) and surfaces its local-skill info for the selected agent', () => {
      // Arrange — selected agent has a local skill.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'valid', isLocal: true }),
      ]

      // Act
      const result = getSkillItemVisibility('cursor', makeSkill(symlinks))

      // Assert
      expect(result.isLocalSkill).toBe(true)
      expect(result.isLinked).toBe(false)
      expect(result.selectedLocalSkillInfo).toBe(symlinks[0])
    })

    test('treats a symlinked skill as linked rather than local for the selected agent', () => {
      // Arrange — selected agent has a valid (non-local) symlink.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'valid', isLocal: false }),
      ]

      // Act
      const result = getSkillItemVisibility('cursor', makeSkill(symlinks))

      // Assert
      expect(result.isLocalSkill).toBe(false)
      expect(result.isLinked).toBe(true)
      expect(result.selectedLocalSkillInfo).toBeNull()
    })

    test('never reports a local skill in the global view (local-skill state needs a selected agent)', () => {
      // Arrange — global view (no agent selected) over a local skill.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'valid', isLocal: true }),
      ]

      // Act
      const result = getSkillItemVisibility(null, makeSkill(symlinks))

      // Assert
      expect(result.isLocalSkill).toBe(false)
      expect(result.selectedLocalSkillInfo).toBeNull()
    })

    test('hides Unlink for a missing symlink on the selected agent', () => {
      // Arrange — selected agent has a missing symlink.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'missing', isLocal: false }),
      ]

      // Act
      const result = getSkillItemVisibility('cursor', makeSkill(symlinks))

      // Assert
      expect(result.showUnlinkButton).toBe(false)
    })

    test('hides normal unlink for inaccessible symlinks while keeping manual-review state visible', () => {
      // Arrange — selected agent has an inaccessible symlink.
      const symlinks = [
        makeSymlink({
          agentId: 'cursor',
          status: 'inaccessible',
          isLocal: false,
        }),
      ]

      // Act
      const result = getSkillItemVisibility('cursor', makeSkill(symlinks))

      // Assert
      expect(result.showUnlinkButton).toBe(false)
      expect(result.isInaccessibleSkill).toBe(true)
      expect(result.selectedAgentSymlink).toBe(symlinks[0])
    })

    test('hides Add and Copy for inaccessible symlinks so unverifiable targets cannot fan out', () => {
      // Arrange — selected agent has an inaccessible symlink.
      const symlinks = [
        makeSymlink({
          agentId: 'cursor',
          status: 'inaccessible',
          isLocal: false,
        }),
      ]

      // Act
      const result = getSkillItemVisibility('cursor', makeSkill(symlinks))

      // Assert
      expect(result.showAddButton).toBe(false)
      expect(result.showCopyButton).toBe(false)
      expect(result.isInaccessibleSkill).toBe(true)
    })
  })

  describe('showCopyButton', () => {
    test('hides Copy in the global view since there is no single agent to copy from', () => {
      // Arrange — global view (no agent selected) over a valid symlink.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'valid', isLocal: false }),
      ]

      // Act
      const result = getSkillItemVisibility(null, makeSkill(symlinks))

      // Assert
      expect(result.showCopyButton).toBe(false)
    })

    test('hides Copy when the skill is symlinked for a different agent than the selected one', () => {
      // Arrange — skill is valid for cursor, but codex is selected.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'valid', isLocal: false }),
      ]

      // Act
      const result = getSkillItemVisibility('codex', makeSkill(symlinks))

      // Assert
      expect(result.showCopyButton).toBe(false)
    })

    test('offers Copy when the selected agent has a valid symlink to copy from', () => {
      // Arrange — selected agent has a valid (non-local) symlink.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'valid', isLocal: false }),
      ]

      // Act
      const result = getSkillItemVisibility('cursor', makeSkill(symlinks))

      // Assert
      expect(result.showCopyButton).toBe(true)
    })

    test('offers Copy when the selected agent has a local skill to copy from', () => {
      // Arrange — selected agent has a local skill.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'valid', isLocal: true }),
      ]

      // Act
      const result = getSkillItemVisibility('cursor', makeSkill(symlinks))

      // Assert
      expect(result.showCopyButton).toBe(true)
    })

    test('hides Copy when the selected agent has no copy of the skill at all', () => {
      // Arrange — skill is valid for codex, but cursor is selected.
      const symlinks = [
        makeSymlink({ agentId: 'codex', status: 'valid', isLocal: false }),
      ]

      // Act
      const result = getSkillItemVisibility('cursor', makeSkill(symlinks))

      // Assert
      expect(result.showCopyButton).toBe(false)
    })
  })

  describe('showGStackBadge', () => {
    test('shows the G-Stack badge for a gstack-backed symlink in a supported agent view', () => {
      // Arrange — claude-code symlink whose target lives under a gstack tree.
      const symlinks = [
        makeSymlink({
          agentId: 'claude-code',
          targetPath: toAbsolutePath('/Users/me/.claude/skills/gstack/task'),
          linkPath: toAbsolutePath('/Users/me/.claude/skills/task'),
          isLocal: false,
          status: 'valid',
        }),
      ]

      // Act
      const result = getSkillItemVisibility('claude-code', makeSkill(symlinks))

      // Assert
      expect(result.showGStackBadge).toBe(true)
    })

    test('shows the G-Stack badge for codex-managed gstack symlinks too, not only claude-code', () => {
      // symlinkChecker resolves relative readlink results to absolute paths
      // before populating `targetPath`, so the renderer always sees the
      // resolved form (e.g. `/Users/me/.codex/skills/gstack/task`). This
      // guards multi-agent coverage of GSTACK_BADGE_AGENT_IDS — earlier
      // versions only matched on `claude-code`.
      // Arrange — codex symlink whose target lives under a gstack tree.
      const symlinks = [
        makeSymlink({
          agentId: 'codex',
          targetPath: toAbsolutePath('/Users/me/.codex/skills/gstack/task'),
          linkPath: toAbsolutePath('/Users/me/.codex/skills/task'),
          isLocal: false,
          status: 'valid',
        }),
      ]

      // Act
      const result = getSkillItemVisibility('codex', makeSkill(symlinks))

      // Assert
      expect(result.showGStackBadge).toBe(true)
    })

    test('hides the G-Stack badge in the global view even when a gstack path exists', () => {
      // Arrange — global view (no agent) over a gstack-backed symlink.
      const symlinks = [
        makeSymlink({
          agentId: 'claude-code',
          targetPath: toAbsolutePath('/Users/me/.claude/skills/gstack/task'),
          isLocal: false,
          status: 'valid',
        }),
      ]

      // Act
      const result = getSkillItemVisibility(null, makeSkill(symlinks))

      // Assert
      expect(result.showGStackBadge).toBe(false)
    })

    test('hides the G-Stack badge for an agent that does not support gstack', () => {
      // Arrange — gemini-cli (unsupported) symlink under a gstack tree.
      const symlinks = [
        makeSymlink({
          agentId: 'gemini-cli',
          targetPath: toAbsolutePath('/Users/me/.gemini/skills/gstack/task'),
          linkPath: toAbsolutePath('/Users/me/.gemini/skills/task'),
          isLocal: false,
          status: 'valid',
        }),
      ]

      // Act
      const result = getSkillItemVisibility('gemini-cli', makeSkill(symlinks))

      // Assert
      expect(result.showGStackBadge).toBe(false)
    })

    test('shows the G-Stack badge for a local skill whose SKILL.md symlinks into the gstack tree', () => {
      // Real production case: ~/.claude/skills/ship/ is a real folder whose
      // only entry is a SKILL.md symlink into ~/.claude/skills/gstack/ship/.
      // Neither the linkPath (the real folder) nor any agent symlink contains
      // the "gstack" segment — only the resolved SKILL.md target does.
      // Without the fourth candidate, the badge would be hidden.
      // Arrange — local claude-code skill whose SKILL.md points into gstack.
      const symlinks = [
        makeSymlink({
          agentId: 'claude-code',
          linkPath: toAbsolutePath('/Users/me/.claude/skills/ship'),
          isLocal: true,
          status: 'valid',
          targetPath: undefined,
          skillMdSymlinkTarget: toAbsolutePath(
            '/Users/me/.claude/skills/gstack/ship/SKILL.md',
          ),
        }),
      ]

      // Act
      const result = getSkillItemVisibility('claude-code', makeSkill(symlinks))

      // Assert
      expect(result.showGStackBadge).toBe(true)
    })

    test('hides the G-Stack badge when the SKILL.md target points somewhere other than the gstack tree', () => {
      // A user-installed local skill whose SKILL.md happens to be a symlink
      // into a different location (not gstack) — no badge should show.
      // Arrange — local claude-code skill whose SKILL.md points outside gstack.
      const symlinks = [
        makeSymlink({
          agentId: 'claude-code',
          linkPath: toAbsolutePath('/Users/me/.claude/skills/custom'),
          isLocal: true,
          status: 'valid',
          targetPath: undefined,
          skillMdSymlinkTarget: toAbsolutePath(
            '/Users/me/projects/my-skills/custom/SKILL.md',
          ),
        }),
      ]

      // Act
      const result = getSkillItemVisibility('claude-code', makeSkill(symlinks))

      // Assert
      expect(result.showGStackBadge).toBe(false)
    })

    test('still shows the G-Stack badge from the agent symlink target when skillMdSymlinkTarget is absent (legacy records)', () => {
      // Guards the existing 3-candidate path — agent symlink whose targetPath
      // contains "gstack" must still flip the badge on, exactly as before.
      // skillMdSymlinkTarget defaults to undefined via makeSkill(), simulating
      // a Skill record produced before the new field landed.
      // Arrange — claude-code gstack symlink with no skillMdSymlinkTarget.
      const symlinks = [
        makeSymlink({
          agentId: 'claude-code',
          targetPath: toAbsolutePath('/Users/me/.claude/skills/gstack/task'),
          linkPath: toAbsolutePath('/Users/me/.claude/skills/task'),
          isLocal: false,
          status: 'valid',
        }),
      ]

      // Act
      const result = getSkillItemVisibility('claude-code', makeSkill(symlinks))

      // Assert
      expect(result.showGStackBadge).toBe(true)
    })
  })

  describe('orphan skill guard', () => {
    test('shows global Delete for an orphan-only skill so the user can sweep the dangling row', () => {
      // Arrange — orphan skill: broken symlinks on two agents, no live source.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'broken', isLocal: false }),
        makeSymlink({ agentId: 'codex', status: 'broken', isLocal: false }),
      ]

      // Act
      const result = getSkillItemVisibility(null, makeSkill(symlinks))

      // Assert
      expect(result.showDeleteButton).toBe(true)
    })

    test('keeps global Delete when at least one agent still holds a valid copy', () => {
      // Arrange — one valid and one broken agent symlink (not an orphan).
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'valid', isLocal: false }),
        makeSymlink({ agentId: 'codex', status: 'broken', isLocal: false }),
      ]

      // Act
      const result = getSkillItemVisibility(null, makeSkill(symlinks))

      // Assert
      expect(result.showDeleteButton).toBe(true)
    })

    test('keeps global Delete when at least one agent still holds a local copy', () => {
      // Arrange — one broken symlink and one local copy (not an orphan).
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'broken', isLocal: false }),
        makeSymlink({ agentId: 'codex', status: 'valid', isLocal: true }),
      ]

      // Act
      const result = getSkillItemVisibility(null, makeSkill(symlinks))

      // Assert
      expect(result.showDeleteButton).toBe(true)
    })

    test('keeps global Delete but still gates Add when a skill is explicitly marked orphan', () => {
      // Arrange — valid symlink but the skill is force-flagged isOrphan: true.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'valid', isLocal: false }),
      ]

      // Act
      const result = getSkillItemVisibility(
        null,
        makeSkill(symlinks, { isOrphan: true }),
      )

      // Assert
      expect(result.showDeleteButton).toBe(true)
      // …and the orphan override DOES still gate Add as designed.
      expect(result.showAddButton).toBe(false)
    })

    test('hides Add for an orphan skill in the global view since there is no live source to link to', () => {
      // Add (AddSymlinkModal / CopyToAgentsModal) requires a live source
      // dir to symlink _to_; for orphans the source is gone.
      // Arrange — orphan skill: broken symlinks on two agents, no live source.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'broken', isLocal: false }),
        makeSymlink({ agentId: 'codex', status: 'broken', isLocal: false }),
      ]

      // Act
      const result = getSkillItemVisibility(null, makeSkill(symlinks))

      // Assert
      expect(result.showAddButton).toBe(false)
    })

    test('hides Add, Unlink, and Copy for an orphan skill in the agent view', () => {
      // Arrange — orphan skill: broken symlinks on two agents, no live source.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'broken', isLocal: false }),
        makeSymlink({ agentId: 'codex', status: 'broken', isLocal: false }),
      ]

      // Act
      const result = getSkillItemVisibility('cursor', makeSkill(symlinks))

      // Assert
      // Add stays gated: even though the broken cursor entry passes the
      // `valid|broken` filter, there is no live source to symlink TO.
      expect(result.showAddButton).toBe(false)
      // Reviewed cleanup owns broken symlink removal.
      expect(result.showUnlinkButton).toBe(false)
      // Copy fans out from the live source skill — same reason Add is
      // hidden, this must be hidden too. Without this assertion the
      // context-menu Copy entry leaks through and lands the user in
      // CopyToAgentsModal with no source to copy from.
      expect(result.showCopyButton).toBe(false)
    })

    test('keeps Add available in both views for a non-orphan skill with valid symlinks', () => {
      // Sanity check: the && !isOrphan term must NOT regress the
      // happy path where Add was always available.
      // Arrange — non-orphan skill with a single valid symlink.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'valid', isLocal: false }),
      ]

      // Act
      const globalResult = getSkillItemVisibility(null, makeSkill(symlinks))
      const agentResult = getSkillItemVisibility('cursor', makeSkill(symlinks))

      // Assert
      expect(globalResult.showAddButton).toBe(true)
      expect(agentResult.showAddButton).toBe(true)
    })
  })

  describe('regression: dual delete buttons', () => {
    test('shows Unlink but not Delete in the agent view, never both X and Trash at once', () => {
      // This was the bug: both X (delete) and Trash (unlink) showed in agent view
      // Arrange — agent selected over a valid symlink.
      const symlinks = [
        makeSymlink({ agentId: 'cursor', status: 'valid', isLocal: false }),
      ]

      // Act
      const result = getSkillItemVisibility('cursor', makeSkill(symlinks))

      // Assert
      // When agent is selected, delete must be hidden
      expect(result.showDeleteButton).toBe(false)
      expect(result.showUnlinkButton).toBe(true)
    })

    test('never shows Delete and Unlink together, whether or not an agent is selected', () => {
      // Arrange — a valid symlink for claude-code.
      const symlinks = [
        makeSymlink({
          agentId: 'claude-code',
          status: 'valid',
          isLocal: false,
        }),
      ]

      // Act
      const agentView = getSkillItemVisibility(
        'claude-code',
        makeSkill(symlinks),
      )
      const globalView = getSkillItemVisibility(null, makeSkill(symlinks))

      // Assert
      expect(agentView.showDeleteButton && agentView.showUnlinkButton).toBe(
        false,
      )
      expect(globalView.showDeleteButton && globalView.showUnlinkButton).toBe(
        false,
      )
    })
  })
})

describe('getBulkIneligibilityReason', () => {
  test('names the protection before anything else so a protected valid-linked row still explains itself', () => {
    // Arrange — protected skill WITH a valid agent link. Without the
    // protected-first ordering the 'valid' early return would produce null
    // and the disabled checkbox would go silent.
    const input = {
      isProtected: true,
      isLocalSkill: false,
      selectedAgentSymlinkStatus: 'valid' as const,
    }

    // Act & Assert
    expect(getBulkIneligibilityReason(input)).toBe(
      'Protected — unprotect to include in bulk actions',
    )
  })

  test('names the linked source folder, because bulk actions leave a link of the user alone', () => {
    // Arrange
    const input = {
      isProtected: false,
      isLinkedSource: true,
      isLocalSkill: false,
      selectedAgentSymlinkStatus: 'valid' as const,
    }

    // Act & Assert
    expect(getBulkIneligibilityReason(input)).toBe(
      'Linked source folder — manage this link on disk',
    )
  })

  test('names the local folder because bulk unlink only removes symlinks', () => {
    // Arrange — local (real folder) row for the selected agent. Its own slot
    // is not a symlink so the selected-agent slot reports no 'valid' link;
    // the row must still say why bulk actions skip it.
    const input = {
      isProtected: false,
      isLocalSkill: true,
      selectedAgentSymlinkStatus: null,
    }

    // Act & Assert
    expect(getBulkIneligibilityReason(input)).toBe(
      'Local folder — bulk unlink only removes symlinks',
    )
  })

  test('names the inaccessible link so the disabled box points at manual review', () => {
    // Arrange — inaccessible non-local slot for the selected agent. Guards
    // the tooltip/aria text screen readers and hovers announce for
    // unverifiable links (a regression would leave the box unexplained).
    const input = {
      isProtected: false,
      isLocalSkill: false,
      selectedAgentSymlinkStatus: 'inaccessible' as const,
    }

    // Act & Assert
    expect(getBulkIneligibilityReason(input)).toBe(
      'Inaccessible link — review it before removing',
    )
  })

  test('names the broken link and points at Symlink cleanup as the removal path', () => {
    // Arrange — broken non-local slot; bulk unlink skips broken links so the
    // row must redirect the user to the reviewed cleanup flow.
    const input = {
      isProtected: false,
      isLocalSkill: false,
      selectedAgentSymlinkStatus: 'broken' as const,
    }

    // Act & Assert
    expect(getBulkIneligibilityReason(input)).toBe(
      'Broken link — use Symlink cleanup to remove it',
    )
  })

  test('returns null for a valid agent link because a valid link IS the eligibility condition', () => {
    // Arrange — a valid non-local slot can always be bulk-selected, so no
    // reason may be reported. This guard also keeps a rendered row that is
    // only transiently ineligible (error screen emptied the eligible list)
    // from inventing a reason.
    const input = {
      isProtected: false,
      isLocalSkill: false,
      selectedAgentSymlinkStatus: 'valid' as const,
    }

    // Act & Assert
    expect(getBulkIneligibilityReason(input)).toBeNull()
  })

  test('falls back to a real reason when no named cause applies', () => {
    // Arrange — a 'missing' slot or no slot at all for the selected agent
    // reaches the fallback; the row filter normally keeps such rows out of
    // agent view. The sentence must be a real reason, not the label's own
    // sentence, or the aria-label would stutter "not eligible — not eligible".
    const missingInput = {
      isProtected: false,
      isLocalSkill: false,
      selectedAgentSymlinkStatus: 'missing' as const,
    }
    const noSlotInput = { ...missingInput, selectedAgentSymlinkStatus: null }

    // Act & Assert
    expect(getBulkIneligibilityReason(missingInput)).toBe(
      'No link for the selected agent',
    )
    expect(getBulkIneligibilityReason(noSlotInput)).toBe(
      'No link for the selected agent',
    )
  })
})

describe('getCardCornerSpaceClass', () => {
  test('reserves the wide gutter so the Add control never overlaps a stacked bookmark + delete pair', () => {
    // Arrange — global-view repo skill: the bookmark sits at right-7 and the
    // delete X at right-0, two 28px buttons in a 56px stack. This is the exact
    // state from the reported hover bug where "+ Add" slid under the bookmark.
    const flags = {
      showProtect: false,
      showBookmark: true,
      showUnlinkButton: false,
      showDeleteButton: true,
    }

    // Act
    const cornerSpaceClass = getCardCornerSpaceClass(flags)

    // Assert — 44px plus the card's 16px padding clears the 56px stack with a 4px gap.
    expect(cornerSpaceClass).toBe('[--card-corner-space:2.75rem]')
  })

  test('reserves the wide gutter when a bookmark stacks with the unlink button in agent view', () => {
    // Arrange — agent view, valid symlink: bookmark + unlink X also stack to 56px.
    const flags = {
      showProtect: false,
      showBookmark: true,
      showUnlinkButton: true,
      showDeleteButton: false,
    }

    // Act
    const cornerSpaceClass = getCardCornerSpaceClass(flags)

    // Assert
    expect(cornerSpaceClass).toBe('[--card-corner-space:2.75rem]')
  })

  test('reserves a single-button gutter when only the bookmark shows', () => {
    // Arrange — bookmarkable skill whose agent row is broken: no X button, so
    // the bookmark sits alone at right-0 (one 28px overlay).
    const flags = {
      showProtect: false,
      showBookmark: true,
      showUnlinkButton: false,
      showDeleteButton: false,
    }

    // Act
    const cornerSpaceClass = getCardCornerSpaceClass(flags)

    // Assert — 16px plus the card's 16px padding clears one 28px button with a 4px gap.
    expect(cornerSpaceClass).toBe('[--card-corner-space:1rem]')
  })

  test('reserves a single-button gutter when only an X button shows (non-bookmarkable skill)', () => {
    // Arrange — local skill (no repo source → not bookmarkable) with an unlink X.
    const flags = {
      showProtect: false,
      showBookmark: false,
      showUnlinkButton: true,
      showDeleteButton: false,
    }

    // Act
    const cornerSpaceClass = getCardCornerSpaceClass(flags)

    // Assert
    expect(cornerSpaceClass).toBe('[--card-corner-space:1rem]')
  })

  test('leaves the title line at full width when no overlay buttons render', () => {
    // Arrange — no bookmark, no X (e.g. orphan row in agent view).
    const flags = {
      showProtect: false,
      showBookmark: false,
      showUnlinkButton: false,
      showDeleteButton: false,
    }

    // Act
    const cornerSpaceClass = getCardCornerSpaceClass(flags)

    // Assert — only the card's own padding is left.
    expect(cornerSpaceClass).toBe('[--card-corner-space:0rem]')
  })

  test('reserves the widest gutter when the shield, bookmark, and delete buttons all show (three-button stack)', () => {
    // Arrange — protected skill with a bookmark and a delete button: the production
    // case where ProtectButton sits at right-14 and the stack reaches 84px.
    const flags = {
      showProtect: true,
      showBookmark: true,
      showUnlinkButton: false,
      showDeleteButton: true,
    }

    // Act
    const cornerSpaceClass = getCardCornerSpaceClass(flags)

    // Assert — 72px plus the card's 16px padding clears the full 84px stack.
    expect(cornerSpaceClass).toBe('[--card-corner-space:4.5rem]')
  })

  test('reserves the widest gutter when shield, bookmark, and unlink all show', () => {
    // Arrange — agent-view skill with shield + bookmark + unlink X.
    const flags = {
      showProtect: true,
      showBookmark: true,
      showUnlinkButton: true,
      showDeleteButton: false,
    }

    // Act
    const cornerSpaceClass = getCardCornerSpaceClass(flags)

    // Assert
    expect(cornerSpaceClass).toBe('[--card-corner-space:4.5rem]')
  })

  test('reserves the two-button gutter when shield and bookmark show without an X', () => {
    // Arrange — bookmarked source skill that has no X (e.g. broken agent row in
    // install view but the user has protected it): shield + bookmark = two-button stack.
    const flags = {
      showProtect: true,
      showBookmark: true,
      showUnlinkButton: false,
      showDeleteButton: false,
    }

    // Act
    const cornerSpaceClass = getCardCornerSpaceClass(flags)

    // Assert — 44px plus the card's 16px padding clears the 56px two-button stack.
    expect(cornerSpaceClass).toBe('[--card-corner-space:2.75rem]')
  })

  test('reserves the two-button gutter when shield and an X show without a bookmark', () => {
    // Arrange — non-bookmarkable skill (no source) with shield + delete X.
    const flags = {
      showProtect: true,
      showBookmark: false,
      showUnlinkButton: false,
      showDeleteButton: true,
    }

    // Act
    const cornerSpaceClass = getCardCornerSpaceClass(flags)

    // Assert
    expect(cornerSpaceClass).toBe('[--card-corner-space:2.75rem]')
  })

  test('reserves a single-button gutter when only the shield shows', () => {
    // Arrange — an agent-view row with no unlink action or bookmark keeps only
    // the shield at right-0.
    const flags = {
      showProtect: true,
      showBookmark: false,
      showUnlinkButton: false,
      showDeleteButton: false,
    }

    // Act
    const cornerSpaceClass = getCardCornerSpaceClass(flags)

    // Assert — 16px plus the card's 16px padding clears a single 28px button.
    expect(cornerSpaceClass).toBe('[--card-corner-space:1rem]')
  })
})

describe('getCardClickIntent', () => {
  test('opens the inspector on a plain card click', () => {
    // Arrange
    const modifiers = { metaKey: false, shiftKey: false }

    // Act
    const intent = getCardClickIntent(modifiers)

    // Assert
    expect(intent).toBe('open')
  })

  test('toggles the row into the selection on a ⌘-click instead of opening it', () => {
    // Arrange
    const modifiers = { metaKey: true, shiftKey: false }

    // Act
    const intent = getCardClickIntent(modifiers)

    // Assert
    expect(intent).toBe('toggle')
  })

  test('extends the selection as a range on a ⇧-click', () => {
    // Arrange
    const modifiers = { metaKey: false, shiftKey: true }

    // Act
    const intent = getCardClickIntent(modifiers)

    // Assert
    expect(intent).toBe('range')
  })

  test('treats ⇧⌘-click as a range, like Finder, rather than a single toggle', () => {
    // Arrange
    const modifiers = { metaKey: true, shiftKey: true }

    // Act
    const intent = getCardClickIntent(modifiers)

    // Assert — ⇧ wins over ⌘
    expect(intent).toBe('range')
  })
})
