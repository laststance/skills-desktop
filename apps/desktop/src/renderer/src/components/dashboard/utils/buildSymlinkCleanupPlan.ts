import { match, P } from 'ts-pattern'

import {
  listCleanupLinks,
  type CleanupLink,
} from '@/renderer/src/components/skills/cleanupLinks'
import { SOURCE_FOLDER_LABEL } from '@/shared/constants'
import type {
  AbsolutePath,
  AgentCount,
  AgentId,
  Brand,
  IsoTimestamp,
  Skill,
  SkillCount,
  SkillName,
  SymlinkCount,
} from '@/shared/types'
import {
  toAgentCount,
  toIsoTimestamp,
  toSkillCount,
  toSkillName,
  toSymlinkCount,
} from '@/shared/types'

/**
 * @description Stable review-row identifier generated for Symlink Health cleanup selection.
 * @example "broken:cursor:my-skill" or "broken:cursor:name%3Awith%2Fslash" when escaped.
 */
export type SymlinkCleanupItemId = Brand<string, 'SymlinkCleanupItemId'>

export interface OrphanCleanupPlanItem {
  id: SymlinkCleanupItemId
  kind: 'orphan-record'
  skillName: SkillName
  links: CleanupLink[]
  symlinkCount: SymlinkCount
}

/** A broken link of a skill that is still usable somewhere else. */
export interface BrokenSlotCleanupPlanItem extends CleanupLink {
  id: SymlinkCleanupItemId
  kind: 'broken-slot'
  displaySkillName: SkillName
  linkName: SkillName
  preservedSkillPath: AbsolutePath
}

export type SymlinkCleanupPlanItem =
  OrphanCleanupPlanItem | BrokenSlotCleanupPlanItem

/**
 * @description Broken cleanup rows grouped by owning agent for sectioned dashboard rendering.
 * @example { cursor: [{ kind: 'broken-slot', id: 'broken:cursor:task', ... }] }
 */
export type BrokenSlotsByAgent = Partial<
  Record<AgentId, BrokenSlotCleanupPlanItem[]>
>

export interface SymlinkCleanupPlan {
  generatedAt: IsoTimestamp
  orphanRecords: OrphanCleanupPlanItem[]
  brokenSlotsByAgent: BrokenSlotsByAgent
  /** Broken links in the source folder beside a skill that an agent folder still has. */
  brokenSourceLinks: BrokenSlotCleanupPlanItem[]
  totals: {
    orphanRecords: SkillCount
    orphanSymlinks: SymlinkCount
    brokenSlots: SymlinkCount
    affectedAgents: AgentCount
  }
}

/**
 * Builds a stable id segment for cleanup row selection when scan results drive dialog checkboxes.
 * @param value - Raw skill, agent, or link name segment.
 * @returns URI-escaped segment safe to join with `:`.
 * @example
 * encodeCleanupIdSegment('agent:skill') // => 'agent%3Askill'
 */
function encodeCleanupIdSegment(value: string): string {
  return encodeURIComponent(value)
}

/**
 * Builds an orphan cleanup row id from the skill name when the review list renders.
 * @param skillName - Skill whose only remaining records are orphan symlinks.
 * @returns Stable orphan row id.
 * @example
 * createOrphanCleanupItemId('abandoned') // => 'orphan:abandoned'
 */
export function createOrphanCleanupItemId(
  skillName: SkillName,
): SymlinkCleanupItemId {
  return `orphan:${encodeCleanupIdSegment(skillName)}` as SymlinkCleanupItemId
}

/**
 * Builds a broken-slot cleanup row id from the agent and link name when rows need independent selection.
 * @param agentId - Agent that owns the dangling symlink, or null for the source folder.
 * @param linkName - Agent-side symlink basename used by unlink IPC.
 * @returns Stable broken-slot row id.
 * @example
 * createBrokenSlotCleanupItemId('cursor', 'agent:skill') // => 'broken:cursor:agent%3Askill'
 */
export function createBrokenSlotCleanupItemId(
  agentId: AgentId | null,
  linkName: SkillName,
): SymlinkCleanupItemId {
  // No agent id has a slash, so the source folder cannot share an id with one.
  return `broken:${encodeCleanupIdSegment(agentId ?? SOURCE_FOLDER_LABEL)}:${encodeCleanupIdSegment(linkName)}` as SymlinkCleanupItemId
}

/**
 * Extracts the final path segment from a symlink link path so unlink targets the agent-side name.
 * @param linkPath - Absolute path to the symlink inside an agent skills directory.
 * @returns Last path segment, or the full path when no separator is present.
 * @example
 * getLinkNameFromPath('/Users/me/.cursor/skills/task') // => 'task'
 */
export function getLinkNameFromPath(linkPath: AbsolutePath): SkillName {
  const normalizedPath = linkPath.replaceAll('\\', '/')
  const pathSegments = normalizedPath.split('/').filter(Boolean)
  return toSkillName(pathSegments[pathSegments.length - 1] ?? normalizedPath)
}

/**
 * Flattens a cleanup plan into review rows for selection, validation, and execution.
 * @param plan - Cleanup plan returned by `buildSymlinkCleanupPlan`.
 * @returns Orphan rows, broken links in the source folder, then broken-slot rows grouped by agent.
 * @example
 * getSymlinkCleanupPlanItems(plan).map((item) => item.id)
 */
export function getSymlinkCleanupPlanItems(
  plan: SymlinkCleanupPlan,
): SymlinkCleanupPlanItem[] {
  return [
    ...plan.orphanRecords,
    ...plan.brokenSourceLinks,
    /* v8 ignore next -- buildSymlinkCleanupPlan (sole producer) never emits undefined slot arrays; only a hand-built malformed plan reaches this */
    ...Object.values(plan.brokenSlotsByAgent).flatMap((items) => items ?? []),
  ]
}

/**
 * Builds the Symlink Health cleanup plan from a fresh scanner snapshot before review or stale checks.
 * @param skills - Fresh Skill[] returned by `fetchSkills().unwrap()`.
 * @returns Renderer-only cleanup plan separating orphan records from broken agent slots.
 * @example
 * buildSymlinkCleanupPlan([{ name: 'task', isOrphan: true, symlinks: [brokenSlot], ...rest }])
 */
export function buildSymlinkCleanupPlan(
  skills: readonly Skill[],
): SymlinkCleanupPlan {
  const orphanRecords: OrphanCleanupPlanItem[] = []
  const brokenSlotsByAgent: BrokenSlotsByAgent = {}
  const brokenSourceLinks: BrokenSlotCleanupPlanItem[] = []
  const affectedAgentIds = new Set<AgentId>()

  for (const skill of skills) {
    const links = listCleanupLinks(skill)
    if (links.length === 0) continue

    for (const { agentId } of links) {
      // The source folder is not an agent.
      if (agentId !== null) affectedAgentIds.add(agentId)
    }

    if (skill.isOrphan) {
      orphanRecords.push({
        id: createOrphanCleanupItemId(skill.name),
        kind: 'orphan-record',
        skillName: skill.name,
        links,
        symlinkCount: toSymlinkCount(links.length),
      })
      continue
    }

    for (const link of links) {
      const linkName = getLinkNameFromPath(link.linkPath)
      const planItem: BrokenSlotCleanupPlanItem = {
        id: createBrokenSlotCleanupItemId(link.agentId, linkName),
        kind: 'broken-slot',
        displaySkillName: skill.name,
        linkName,
        preservedSkillPath: skill.path,
        ...link,
      }
      // link.agentId is AgentId | null.
      match(link.agentId)
        .with(null, () => {
          brokenSourceLinks.push(planItem)
        })
        .with(P.string, (agentId) => {
          brokenSlotsByAgent[agentId] = [
            ...(brokenSlotsByAgent[agentId] ?? []),
            planItem,
          ]
        })
        .exhaustive()
    }
  }

  const brokenSlots = Object.values(brokenSlotsByAgent).reduce(
    /* v8 ignore next -- brokenSlotsByAgent is a local const built only with non-empty arrays; no producer emits undefined slot arrays */
    (total, items) => total + (items?.length ?? 0),
    brokenSourceLinks.length,
  )

  return {
    generatedAt: toIsoTimestamp(new Date().toISOString()),
    orphanRecords,
    brokenSlotsByAgent,
    brokenSourceLinks,
    totals: {
      orphanRecords: toSkillCount(orphanRecords.length),
      orphanSymlinks: toSymlinkCount(
        orphanRecords.reduce((total, item) => total + item.symlinkCount, 0),
      ),
      brokenSlots: toSymlinkCount(brokenSlots),
      affectedAgents: toAgentCount(affectedAgentIds.size),
    },
  }
}
