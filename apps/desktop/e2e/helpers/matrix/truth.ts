/**
 * Independent display-truth oracle for the QA matrix.
 *
 * Measures filesystem reality with first-principles probes (never production
 * scanner code — oracle independence is the entire point, eng review ENG-4),
 * reads the renderer's Redux projection, and diffs them into structured
 * discrepancies whose first line is the copy-pasteable failure summary the
 * devex review requires.
 *
 * Triggered after every matrix operation, once convergence has settled.
 */

import { constants as fsConstants } from 'node:fs'
import { readdir, stat, access, readlink, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { Page } from '@playwright/test'

import { getStoreState } from '../redux'

import { MATRIX_AGENT_IDS, MATRIX_AGENTS, SOURCE_REL } from './seed'

/** One filesystem-measured source skill row. */
export interface FsSourceRow {
  name: string
  hasReadableSkillMd: boolean
  /** Present but unreadable rows still count in the display contract. */
  countsInSourceTotal: boolean
}

/** One filesystem-measured agent slot. */
export interface FsAgentSlot {
  agentRel: string
  name: string
  kind: 'symlink-valid' | 'symlink-broken' | 'directory' | 'other'
  /** Resolved target for valid symlinks. */
  target?: string
}

export interface FsTruth {
  sourceRows: FsSourceRow[]
  sourceCount: number
  agentSlots: FsAgentSlot[]
  /** agentRel -> valid symlink count. */
  agentValidCounts: Record<string, number>
  /** Skill names present in the lock file, or null when no lock exists. */
  lockSkillNames: string[] | null
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'ENOENT'
  )
}

/**
 * Measure the fixture HOME's source directory exactly as the display
 * contract defines it: non-hidden direct entries whose SKILL.md probe is
 * valid or unreadable. Entries proven to lack a regular-file SKILL.md are
 * excluded — matching `countSourceSkillDirs` but returning per-row detail
 * because counts alone cannot detect swapped targets (eng review ENG-4).
 */
export async function measureSourceRows(home: string): Promise<FsSourceRow[]> {
  const sourceDir = join(home, SOURCE_REL)
  let entries
  try {
    entries = await readdir(sourceDir, { withFileTypes: true })
  } catch (error) {
    if (isMissing(error)) return []
    throw error
  }
  const rows: FsSourceRow[] = []
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue
    let hasReadable = false
    let counts = false
    try {
      const probe = await stat(join(sourceDir, entry.name, 'SKILL.md'))
      hasReadable = probe.isFile()
      counts = probe.isFile()
    } catch (error) {
      // Missing means proven absent; anything else means unreadable-counted.
      counts = !isMissing(error)
    }
    rows.push({
      name: entry.name,
      hasReadableSkillMd: hasReadable,
      countsInSourceTotal: counts,
    })
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name))
}

/** Measure every agent slot for the three matrix agents. */
export async function measureAgentSlots(home: string): Promise<FsAgentSlot[]> {
  const slots: FsAgentSlot[] = []
  for (const agentRel of Object.values(MATRIX_AGENTS)) {
    const agentDir = join(home, agentRel, 'skills')
    let entries
    try {
      entries = await readdir(agentDir, { withFileTypes: true })
    } catch (error) {
      if (isMissing(error)) continue
      throw error
    }
    for (const entry of entries) {
      const slotPath = join(agentDir, entry.name)
      if (entry.isSymbolicLink()) {
        let kind: FsAgentSlot['kind'] = 'symlink-broken'
        let target: string | undefined
        try {
          target = await readlink(slotPath)
          await access(slotPath, fsConstants.F_OK)
          kind = 'symlink-valid'
        } catch {
          kind = 'symlink-broken'
        }
        slots.push({ agentRel, name: entry.name, kind, target })
      } else if (entry.isDirectory()) {
        slots.push({ agentRel, name: entry.name, kind: 'directory' })
      } else {
        slots.push({ agentRel, name: entry.name, kind: 'other' })
      }
    }
  }
  return slots
}

/** Read lock skill names from the fixture lock, preserving absence as null. */
export async function measureLockSkillNames(
  home: string,
): Promise<string[] | null> {
  try {
    const raw = await readFile(
      join(home, '.agents', '.skill-lock.json'),
      'utf8',
    )
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return []
    const skills = (parsed as { skills?: unknown }).skills
    if (typeof skills !== 'object' || skills === null) return []
    return Object.keys(skills).sort()
  } catch (error) {
    if (isMissing(error)) return null
    throw error
  }
}

/** Compose the full filesystem-truth measurement. */
export async function measureFilesystemTruth(home: string): Promise<FsTruth> {
  const sourceRows = await measureSourceRows(home)
  const agentSlots = await measureAgentSlots(home)
  const lockSkillNames = await measureLockSkillNames(home)
  const agentValidCounts: Record<string, number> = {}
  for (const slot of agentSlots) {
    if (slot.kind !== 'symlink-valid') continue
    agentValidCounts[slot.agentRel] = (agentValidCounts[slot.agentRel] ?? 0) + 1
  }
  return {
    sourceRows,
    sourceCount: sourceRows.filter((row) => row.countsInSourceTotal).length,
    agentSlots,
    agentValidCounts,
    lockSkillNames,
  }
}

// ── Display projection ───────────────────────────────────────────────────

export interface DisplaySkillRow {
  name: string
  path: string
  symlinkStatuses: Array<{ agentId: string; status: string; isLocal: boolean }>
}

export interface DisplayTruth {
  skillNames: string[]
  skills: DisplaySkillRow[]
  sourceStatCount: number | null
  /** agentId -> displayed skill count. */
  agentCounts: Record<string, number>
}

/**
 * Read the renderer's displayed projection from Redux: skill rows with
 * per-agent symlink statuses, the source stat count, and per-agent counts.
 */
export async function readDisplayTruth(page: Page): Promise<DisplayTruth> {
  return getStoreState(page, (state) => {
    const root = state as {
      skills: {
        items: Array<{
          name: string
          path: string
          symlinks?: Array<{
            agentId: string
            status: string
            isLocal: boolean
          }>
        }>
      }
      ui?: { sourceStats?: { skillCount?: number } | null }
      agents?: { items?: Array<{ id: string; skillCount?: number }> }
    }
    const agentCounts: Record<string, number> = {}
    for (const agent of root.agents?.items ?? []) {
      if (typeof agent.skillCount === 'number')
        agentCounts[agent.id] = agent.skillCount
    }
    return {
      skillNames: root.skills.items.map((skill) => skill.name).sort(),
      skills: root.skills.items.map((skill) => ({
        name: skill.name,
        path: skill.path,
        symlinkStatuses: skill.symlinks ?? [],
      })),
      sourceStatCount: root.ui?.sourceStats?.skillCount ?? null,
      agentCounts,
    }
  })
}

// ── Diff engine ──────────────────────────────────────────────────────────

export interface TruthDiscrepancy {
  /** Display surface: source-list, source-count, agent-slot, agent-count, lock. */
  surface: string
  /** One-line discrepancy in the `<surface> | fs=<x> redux=<y>` failure format. */
  summary: string
  detail: string
}

/**
 * Diff filesystem truth against the display projection.
 *
 * The comparison contract, mirroring the app's own display rules:
 * - displayed skill names ≡ source rows that count (valid or unreadable)
 * - displayed sourceStat count ≡ measured source count
 * - per-agent valid-symlink display rows ≡ measured valid slots
 */
export function diffTruthVsDisplay(
  fsTruth: FsTruth,
  display: DisplayTruth,
): TruthDiscrepancy[] {
  const discrepancies: TruthDiscrepancy[] = []
  // Display contract discovered by the matrix's first slice run: the skill
  // list is source rows UNION names referenced by agent symlinks — a skill
  // whose canonical directory vanishes out-of-band still displays while its
  // dangling symlinks exist, because surfacing the broken state is the
  // product's job. The oracle must encode exactly that union.
  const symlinkReferencedNames = fsTruth.agentSlots
    .filter(
      (slot) => slot.kind === 'symlink-valid' || slot.kind === 'symlink-broken',
    )
    .map((slot) => slot.name)
  const countedNames = [
    ...new Set([
      ...fsTruth.sourceRows
        .filter((row) => row.countsInSourceTotal)
        .map((row) => row.name),
      ...symlinkReferencedNames,
    ]),
  ].sort()
  const missingOnDisplay = countedNames.filter(
    (name) => !display.skillNames.includes(name),
  )
  const extraOnDisplay = display.skillNames.filter(
    (name) => !countedNames.includes(name),
  )
  if (missingOnDisplay.length > 0 || extraOnDisplay.length > 0) {
    discrepancies.push({
      surface: 'source-list',
      summary: `source-list | fs=${countedNames.length} redux=${display.skillNames.length}`,
      detail: `missing-on-display: [${missingOnDisplay.join(', ')}] extra-on-display: [${extraOnDisplay.join(', ')}]`,
    })
  }
  if (
    display.sourceStatCount !== null &&
    display.sourceStatCount !== fsTruth.sourceCount
  ) {
    discrepancies.push({
      surface: 'source-count',
      summary: `source-count | fs=${fsTruth.sourceCount} redux=${display.sourceStatCount}`,
      detail:
        'ui.sourceStats.skillCount disagrees with the measured source directory',
    })
  }

  // Agent-slot comparison: every measured slot must appear in the display
  // with the matching status. Agent rel-paths join to Redux ids through
  // MATRIX_AGENT_IDS.
  const relToId: Record<string, string> = {
    [MATRIX_AGENTS.universalA]: MATRIX_AGENT_IDS.universalA,
    [MATRIX_AGENTS.universalB]: MATRIX_AGENT_IDS.universalB,
    [MATRIX_AGENTS.perAgent]: MATRIX_AGENT_IDS.perAgent,
  }
  for (const slot of fsTruth.agentSlots) {
    if (slot.kind === 'other') continue
    const agentId = relToId[slot.agentRel]
    if (!agentId) continue
    if (slot.kind !== 'symlink-valid' && slot.kind !== 'symlink-broken')
      continue
    const expectedStatus = slot.kind === 'symlink-valid' ? 'valid' : 'broken'
    const displaySkill = display.skills.find(
      (skill) => skill.name === slot.name,
    )
    if (!displaySkill) {
      // A valid symlink implies canonical content exists, so the skill must
      // display; a broken one may legitimately be absent when nothing else
      // references the name.
      if (slot.kind === 'symlink-valid') {
        discrepancies.push({
          surface: 'agent-slot',
          summary: `agent-slot ${agentId}/${slot.name} | fs=valid redux=absent`,
          detail:
            'valid symlink exists but no display row carries the skill at all',
        })
      }
      continue
    }
    const displayLink = displaySkill.symlinkStatuses.find(
      (link) => link.agentId === agentId,
    )
    if (!displayLink) {
      discrepancies.push({
        surface: 'agent-slot',
        summary: `agent-slot ${agentId}/${slot.name} | fs=${expectedStatus} redux=no-entry`,
        detail:
          'filesystem slot exists but the display row has no entry for this agent',
      })
      continue
    }
    if (displayLink.status !== expectedStatus) {
      discrepancies.push({
        surface: 'agent-slot',
        summary: `agent-slot ${agentId}/${slot.name} | fs=${expectedStatus} redux=${displayLink.status}`,
        detail:
          'symlink status mismatch between filesystem measurement and display',
      })
    }
  }

  // Reverse comparison: every valid/broken symlink entry in the display
  // must correspond to a measured filesystem slot — a stale Redux entry
  // whose link was deleted out-of-band must surface, not pass silently.
  for (const skill of display.skills) {
    for (const link of skill.symlinkStatuses) {
      if (link.status !== 'valid' && link.status !== 'broken') continue
      const agentRel = Object.entries(relToId).find(
        ([, id]) => id === link.agentId,
      )?.[0]
      if (!agentRel) continue
      const measured = fsTruth.agentSlots.find(
        (slot) => slot.agentRel === agentRel && slot.name === skill.name,
      )
      const measuredKind =
        measured?.kind === 'symlink-valid'
          ? 'valid'
          : measured?.kind === 'symlink-broken'
            ? 'broken'
            : undefined
      if (measuredKind !== link.status) {
        discrepancies.push({
          surface: 'agent-slot',
          summary: `agent-slot ${link.agentId}/${skill.name} | fs=${measuredKind ?? 'absent'} redux=${link.status}`,
          detail:
            'display carries a symlink entry with no matching filesystem slot (stale or phantom state)',
        })
      }
    }
  }

  // Agent-count comparison: counts must be present whenever the fixture has
  // any measurable state — an absent count in a populated fixture means the
  // refresh never delivered it, which must not pass silently.
  for (const [agentRel, agentId] of Object.entries(relToId)) {
    const measured = fsTruth.agentValidCounts[agentRel] ?? 0
    const displayed = display.agentCounts[agentId]
    if (displayed === undefined) {
      const agentPopulated = fsTruth.agentSlots.some(
        (slot) => slot.agentRel === agentRel,
      )
      if (agentPopulated) {
        discrepancies.push({
          surface: 'agent-count',
          summary: `agent-count ${agentId} | fs=${measured} redux=absent`,
          detail:
            'populated fixture but the display has no count for this agent',
        })
      }
      continue
    }
    if (displayed !== measured) {
      discrepancies.push({
        surface: 'agent-count',
        summary: `agent-count ${agentId} | fs=${measured} redux=${displayed}`,
        detail: 'sidebar skill count disagrees with measured valid symlinks',
      })
    }
  }
  return discrepancies
}
