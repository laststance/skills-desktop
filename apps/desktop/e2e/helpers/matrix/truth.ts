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
import { basename, join } from 'node:path'

import type { Page } from '@playwright/test'

import { getStoreState } from '../redux'

import {
  LOCK_REL,
  MATRIX_AGENT_IDS,
  MATRIX_AGENTS,
  SOURCE_REL,
  TRASH_REL,
} from './seed'

/** One filesystem-measured source skill row. */
export interface FsSourceRow {
  name: string
  hasReadableSkillMd: boolean
  /** Present but unreadable rows still count in the display contract. */
  countsInSourceTotal: boolean
  /** `description` of the front matter; empty when the file has none or cannot be read. */
  description: string
}

/** One filesystem-measured agent slot. */
export interface FsAgentSlot {
  agentRel: string
  name: string
  /** `local-skill` is a real folder with a SKILL.md; `other` never shows up in the app. */
  kind: 'symlink-valid' | 'symlink-broken' | 'local-skill' | 'other'
  /** Where a symlink points, valid or broken. The fixtures write absolute targets. */
  target?: string
}

export interface FsTruth {
  sourceRows: FsSourceRow[]
  sourceCount: number
  agentSlots: FsAgentSlot[]
  /** agentRel -> valid symlink count. */
  agentValidCounts: Record<string, number>
  /** agentRel -> count of real skill folders. */
  agentLocalCounts: Record<string, number>
  /** Skill names present in the lock file, or null when no lock exists. */
  lockSkillNames: string[] | null
  /** Lock records whose skill folder is gone and that Undo cannot bring back. */
  staleLockNames: string[]
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'ENOENT'
  )
}

/** Read the one-line `description` that every fixture SKILL.md writes. */
async function readDescription(skillMdPath: string): Promise<string> {
  const content = await readFile(skillMdPath, 'utf8').catch(() => '')
  const frontMatter = /^---\n([\s\S]*?)\n---/.exec(content)?.[1] ?? ''
  return /^description: (.*)$/m.exec(frontMatter)?.[1] ?? ''
}

/** True when a path holds a regular file. */
async function isFile(path: string): Promise<boolean> {
  return stat(path).then(
    (stats) => stats.isFile(),
    () => false,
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
      description: await readDescription(
        join(sourceDir, entry.name, 'SKILL.md'),
      ),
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
      } else if (
        entry.isDirectory() &&
        (await isFile(join(slotPath, 'SKILL.md')))
      ) {
        slots.push({ agentRel, name: entry.name, kind: 'local-skill' })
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
    const raw = await readFile(join(home, LOCK_REL), 'utf8')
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

/** Folder names that Undo can still bring back from the app trash. */
async function measureTrashedNames(home: string): Promise<Set<string>> {
  const trashDir = join(home, TRASH_REL)
  const entries = await readdir(trashDir).catch(() => [])
  const names = await Promise.all(
    entries.map(async (entry) => {
      const raw = await readFile(
        join(trashDir, entry, 'manifest.json'),
        'utf8',
      ).catch(() => '{}')
      const { sourcePath }: { sourcePath?: string } = JSON.parse(raw)
      return sourcePath ? [basename(sourcePath)] : []
    }),
  )
  return new Set(names.flat())
}

/**
 * Work out from the disk alone which lock records are stale. Two records that
 * stand for one folder are left out, because neither owns it.
 */
async function measureStaleLockNames(
  home: string,
  lockSkillNames: readonly string[],
): Promise<string[]> {
  // The skills CLI installs `My Skill` into `my-skill`.
  const folderOf = (name: string): string =>
    name.toLowerCase().replace(/[^a-z0-9._]+/g, '-')
  const trashed = await measureTrashedNames(home)
  const stale: string[] = []
  for (const name of lockSkillNames) {
    const folder = folderOf(name)
    const owners = lockSkillNames.filter((other) => folderOf(other) === folder)
    const isInstalled = await stat(join(home, SOURCE_REL, folder)).then(
      () => true,
      () => false,
    )
    if (owners.length === 1 && !isInstalled && !trashed.has(folder)) {
      stale.push(name)
    }
  }
  return stale.sort()
}

/** Count the slots of one kind per agent folder. */
function countSlots(
  slots: readonly FsAgentSlot[],
  kind: FsAgentSlot['kind'],
): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const slot of slots) {
    if (slot.kind === kind) {
      counts[slot.agentRel] = (counts[slot.agentRel] ?? 0) + 1
    }
  }
  return counts
}

/** Compose the full filesystem-truth measurement. */
export async function measureFilesystemTruth(home: string): Promise<FsTruth> {
  const sourceRows = await measureSourceRows(home)
  const agentSlots = await measureAgentSlots(home)
  const lockSkillNames = await measureLockSkillNames(home)
  return {
    sourceRows,
    sourceCount: sourceRows.filter((row) => row.countsInSourceTotal).length,
    agentSlots,
    agentValidCounts: countSlots(agentSlots, 'symlink-valid'),
    agentLocalCounts: countSlots(agentSlots, 'local-skill'),
    lockSkillNames,
    staleLockNames: await measureStaleLockNames(home, lockSkillNames ?? []),
  }
}

// ── Display projection ───────────────────────────────────────────────────

export interface DisplaySkillRow {
  name: string
  path: string
  description: string
  symlinkStatuses: Array<{
    agentId: string
    status: string
    isLocal: boolean
    targetPath?: string
  }>
}

export interface DisplayTruth {
  skillNames: string[]
  skills: DisplaySkillRow[]
  sourceStatCount: number | null
  /** agentId -> displayed count of linked skills. */
  agentCounts: Record<string, number>
  /** agentId -> displayed count of the agent's own skills. */
  agentLocalCounts: Record<string, number>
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
          description: string
          symlinks?: DisplaySkillRow['symlinkStatuses']
        }>
      }
      ui?: { sourceStats?: { skillCount?: number } | null }
      agents?: {
        items?: Array<{
          id: string
          skillCount?: number
          localSkillCount?: number
        }>
      }
    }
    const agentCounts: Record<string, number> = {}
    const agentLocalCounts: Record<string, number> = {}
    for (const agent of root.agents?.items ?? []) {
      if (typeof agent.skillCount === 'number')
        agentCounts[agent.id] = agent.skillCount
      if (typeof agent.localSkillCount === 'number')
        agentLocalCounts[agent.id] = agent.localSkillCount
    }
    return {
      skillNames: root.skills.items.map((skill) => skill.name).sort(),
      skills: root.skills.items.map((skill) => ({
        name: skill.name,
        path: skill.path,
        description: skill.description,
        symlinkStatuses: skill.symlinks ?? [],
      })),
      sourceStatCount: root.ui?.sourceStats?.skillCount ?? null,
      agentCounts,
      agentLocalCounts,
    }
  })
}

// ── Diff engine ──────────────────────────────────────────────────────────

export interface TruthDiscrepancy {
  /** Display surface: source-list, source-count, description, agent-slot, agent-count, stale-records, dom. */
  surface: string
  /** One-line discrepancy in the `<surface> | fs=<x> redux=<y>` failure format. */
  summary: string
  detail: string
}

/** Agent folder prefix to the agent id the app uses. */
const AGENT_ID_BY_REL: Record<string, string> = {
  [MATRIX_AGENTS.universalA]: MATRIX_AGENT_IDS.universalA,
  [MATRIX_AGENTS.universalB]: MATRIX_AGENT_IDS.universalB,
  [MATRIX_AGENTS.perAgent]: MATRIX_AGENT_IDS.perAgent,
}

/**
 * Diff filesystem truth against the display projection.
 *
 * The comparison contract, mirroring the app's own display rules:
 * - displayed skill names ≡ source rows that count (valid or unreadable), plus
 *   every name an agent slot holds as a link or as a real skill folder
 * - displayed description ≡ front matter of the source skill
 * - displayed sourceStat count ≡ measured source count
 * - per agent: each slot's kind, status and link target, and both counts
 * - stale lock records ≡ records whose folder is gone and not in the trash
 *
 * @param fsTruth - Measured from the disk with no production code.
 * @param display - What the store holds.
 * @param displayedStaleNames - The app's own stale record scan.
 * @returns One entry per disagreement; empty when both sides agree.
 */
export function diffTruthVsDisplay(
  fsTruth: FsTruth,
  display: DisplayTruth,
  displayedStaleNames: readonly string[] | null,
): TruthDiscrepancy[] {
  return [
    ...diffSkillNames(fsTruth, display),
    ...diffDescriptions(fsTruth, display),
    ...diffSourceCount(fsTruth, display),
    ...diffAgentSlots(fsTruth, display),
    ...diffAgentCounts(fsTruth, display),
    ...diffStaleNames(fsTruth, displayedStaleNames),
  ]
}

/**
 * A skill whose canonical folder vanished still displays while its dangling
 * links exist, because surfacing the broken state is the product's job. So the
 * expected list is the source rows plus every name an agent slot holds.
 */
function diffSkillNames(
  fsTruth: FsTruth,
  display: DisplayTruth,
): TruthDiscrepancy[] {
  const expected = new Set([
    ...fsTruth.sourceRows
      .filter((row) => row.countsInSourceTotal)
      .map((row) => row.name),
    ...fsTruth.agentSlots
      .filter((slot) => slot.kind !== 'other')
      .map((slot) => slot.name),
  ])
  const missing = [...expected].filter(
    (name) => !display.skillNames.includes(name),
  )
  // A second row for one skill is extra too.
  const extra = display.skillNames.filter(
    (name, index, names) =>
      !expected.has(name) || names.indexOf(name) !== index,
  )
  if (missing.length === 0 && extra.length === 0) return []
  return [
    {
      surface: 'source-list',
      summary: `source-list | fs=${expected.size} redux=${display.skillNames.length}`,
      detail: `missing-on-display: [${missing.join(', ')}] extra-on-display: [${extra.join(', ')}]`,
    },
  ]
}

function diffDescriptions(
  fsTruth: FsTruth,
  display: DisplayTruth,
): TruthDiscrepancy[] {
  return fsTruth.sourceRows.flatMap((row) => {
    const skill = display.skills.find(({ name }) => name === row.name)
    // A missing row is already reported by the list comparison.
    if (!skill || skill.description === row.description) return []
    return [
      {
        surface: 'description',
        summary: `description ${row.name} | fs="${row.description}" redux="${skill.description}"`,
        detail: 'the displayed text is not the description in SKILL.md',
      },
    ]
  })
}

function diffSourceCount(
  fsTruth: FsTruth,
  display: DisplayTruth,
): TruthDiscrepancy[] {
  if (display.sourceStatCount === fsTruth.sourceCount) return []
  return [
    {
      surface: 'source-count',
      summary: `source-count | fs=${fsTruth.sourceCount} redux=${display.sourceStatCount ?? 'absent'}`,
      detail:
        'ui.sourceStats.skillCount disagrees with the measured source directory',
    },
  ]
}

/** Write a slot the way the app stores it, so both sides compare as one text. */
function describeSlot(slot: FsAgentSlot): string {
  if (slot.kind === 'local-skill') return 'local folder'
  const status = slot.kind === 'symlink-valid' ? 'valid' : 'broken'
  return `${status} link to ${slot.target}`
}

/** The displayed counterpart of {@link describeSlot}; `missing` means no slot. */
function describeLink(
  link: DisplaySkillRow['symlinkStatuses'][number],
): string {
  return link.isLocal
    ? 'local folder'
    : `${link.status} link to ${link.targetPath}`
}

/** Compare every slot in both directions: lost on display, and displayed but gone. */
function diffAgentSlots(
  fsTruth: FsTruth,
  display: DisplayTruth,
): TruthDiscrepancy[] {
  const expected = new Map(
    fsTruth.agentSlots
      .filter((slot) => slot.kind !== 'other')
      .map((slot) => [
        `${AGENT_ID_BY_REL[slot.agentRel]}/${slot.name}`,
        describeSlot(slot),
      ]),
  )
  const matrixAgentIds = Object.values(AGENT_ID_BY_REL)
  const displayed = new Map(
    display.skills.flatMap((skill) =>
      skill.symlinkStatuses
        .filter(
          (link) =>
            link.status !== 'missing' && matrixAgentIds.includes(link.agentId),
        )
        .map((link) => [`${link.agentId}/${skill.name}`, describeLink(link)]),
    ),
  )
  return [...new Set([...expected.keys(), ...displayed.keys()])]
    .filter((slot) => expected.get(slot) !== displayed.get(slot))
    .map((slot) => ({
      surface: 'agent-slot',
      summary: `agent-slot ${slot} | fs=${expected.get(slot) ?? 'absent'} redux=${displayed.get(slot) ?? 'absent'}`,
      detail: 'the agent folder and the displayed slot disagree',
    }))
}

function diffAgentCounts(
  fsTruth: FsTruth,
  display: DisplayTruth,
): TruthDiscrepancy[] {
  return Object.entries(AGENT_ID_BY_REL).flatMap(([agentRel, agentId]) => {
    const measured = `${fsTruth.agentValidCounts[agentRel] ?? 0} linked, ${fsTruth.agentLocalCounts[agentRel] ?? 0} local`
    const displayed = `${display.agentCounts[agentId]} linked, ${display.agentLocalCounts[agentId]} local`
    if (measured === displayed) return []
    return [
      {
        surface: 'agent-count',
        summary: `agent-count ${agentId} | fs=${measured} redux=${displayed}`,
        detail: 'sidebar skill counts disagree with the agent folder',
      },
    ]
  })
}

function diffStaleNames(
  fsTruth: FsTruth,
  displayedStaleNames: readonly string[] | null,
): TruthDiscrepancy[] {
  const measured = fsTruth.staleLockNames.join(', ')
  const displayed = displayedStaleNames?.join(', ') ?? 'unavailable'
  if (measured === displayed) return []
  return [
    {
      surface: 'stale-records',
      summary: `stale-records | fs=[${measured}] app=[${displayed}]`,
      detail:
        'a record is stale only when its folder is gone and Undo cannot bring it back',
    },
  ]
}
