import { lstat, readdir, realpath, stat } from 'fs/promises'
import { basename, join } from 'path'

import { match, P } from 'ts-pattern'
import { z } from 'zod'

import { AGENTS, SOURCE_DIR } from '@/main/constants'
import { isMissingPathError } from '@/main/utils/errorCode'
import { LOCAL_SOURCE_LABEL } from '@/shared/constants'
import { formatBytes } from '@/shared/fileTypes'
import {
  repositoryId,
  toAbsolutePath,
  toFileSizeBytes,
  toHumanFileSize,
  toIsoTimestamp,
  toSkillCount,
  toSkillName,
  toSymlinkCount,
  tryHttpUrl,
} from '@/shared/types'
import type {
  AbsolutePath,
  BrokenSourceLink,
  FileSizeBytes,
  Skill,
  SkillName,
  SourceStats,
  SymlinkInfo,
  SymlinkStatus,
} from '@/shared/types'

import { listSourceSkillDirs } from './dirScanner'
import { filesystemIdentityFromStats } from './filesystemIdentity'
import { parseSkillMetadata } from './metadataParser'
import { collectSkillFolders } from './protection/protectableFolders'
import { findProtectedPaths } from './protection/protectionService'
import { buildUniqueDirNameIndex, findSkillLockPath } from './skillLockService'
import { readRecordedSkills } from './skillManager/lockFile'
import { sanitizeName } from './skillManager/skillLayout'
import { isValidSkillDir } from './skillValidation'
import {
  checkSkillSymlinks,
  checkSymlinkTargetFromKnownLink,
  countValidSymlinks,
  findAgentsWithSkillsFolder,
  readSymlinkTargetIfPresent,
} from './symlinkChecker'

// Validate provenance one record at a time so a damaged sibling cannot take down Installed.
const lockSource = z.object({
  // The repository filter keeps this name for skills with no recorded repository.
  source: z
    .string()
    .trim()
    .min(1)
    .refine((source) => source !== LOCAL_SOURCE_LABEL),
  // A damaged type must not hide a repository name that is still readable.
  sourceType: z.string().optional().catch(undefined),
  sourceUrl: z.string().catch(''),
})

type AgentDefinition = (typeof AGENTS)[number]

/** Partial slot update used only while merging scanner observations into a grouped skill record. */
type SymlinkInfoPatch = Partial<SymlinkInfo>

/** One observed agent-side symlink entry from a status scan, grouped later by skill name into `Skill` records. */
interface AgentSymlinkStatusHit {
  /** Agent definition the symlink was found under. */
  agent: AgentDefinition
  /** Link/directory name observed in the agent's skills dir. */
  name: SkillName
  /** Absolute path to the symlink inside the agent's skills dir. */
  linkPath: AbsolutePath
  /** Symlink state resolved for this entry (valid, broken, inaccessible, or missing). */
  status: SymlinkStatus
  /** Resolved symlink target when readable; omitted when no target could be read. */
  targetPath?: AbsolutePath
}

/**
 * Build the all-agent symlink slots used by grouped local, linked, and orphan
 * skills. Each scanner then updates only the agent slot it actually observed.
 * @param name - Directory or link name to render for every agent slot
 * @returns Missing symlink slots for all known agents
 * @example
 * createMissingSymlinkSlots('frontend-design')
 * // => [{ agentId: 'cursor', status: 'missing', ... }, ...]
 */
function createMissingSymlinkSlots(name: SkillName): SymlinkInfo[] {
  return AGENTS.map((agent) => ({
    agentId: agent.id,
    agentName: agent.name,
    status: 'missing',
    linkPath: toAbsolutePath(join(agent.path, name)),
    isLocal: false,
  }))
}

/**
 * Replace one agent slot on a grouped skill record.
 * @param skill - Skill being grouped by name
 * @param agentId - Agent slot to update
 * @param patch - Slot fields discovered by the scanner
 * @example
 * updateAgentSymlinkSlot(skill, agent.id, { status: 'valid', targetPath })
 */
function updateAgentSymlinkSlot(
  skill: Skill,
  agentId: AgentDefinition['id'],
  patch: SymlinkInfoPatch,
): void {
  const slot = skill.symlinks.findIndex(
    (symlink) => symlink.agentId === agentId,
  )
  /* v8 ignore next -- slots are built from AGENTS via createMissingSymlinkSlots and callers always pass an agent.id from that same list, so findIndex never returns -1 */
  if (slot < 0) return

  skill.symlinks[slot] = {
    ...skill.symlinks[slot],
    ...patch,
  }
}

/**
 * Scan agent directories for symlink entries not already represented by the
 * universal source directory. Used by valid agent-only and broken-orphan flows.
 * @param sourceNames - Source skill names that should be skipped
 * @returns Symlink status hits grouped later by the caller
 * @example
 * scanAgentSymlinkStatusHits(new Set(['review']))
 */
async function scanAgentSymlinkStatusHits(
  sourceNames: Set<SkillName>,
): Promise<AgentSymlinkStatusHit[]> {
  const hits = await Promise.all(
    AGENTS.map(async (agent) => {
      try {
        const entries = await readdir(agent.path, { withFileTypes: true })
        const candidates = entries.filter(
          (entry) =>
            entry.isSymbolicLink() && !sourceNames.has(toSkillName(entry.name)),
        )
        return Promise.all(
          candidates.map(async (link) => {
            const linkPath = toAbsolutePath(join(agent.path, link.name))
            const [status, targetPath] = await Promise.all([
              checkSymlinkTargetFromKnownLink(linkPath),
              readSymlinkTargetIfPresent(linkPath),
            ])
            return {
              agent,
              name: toSkillName(link.name),
              linkPath,
              status,
              targetPath,
            }
          }),
        )
      } catch {
        return []
      }
    }),
  )

  return hits.flat()
}

/** The lock rows, and whether a recorded lock could not be read. */
interface SkillLockReading {
  entries: Map<SkillName, unknown>
  isUnreadable: boolean
}

/**
 * Read the global skill lock to get source info for installed skills. It uses
 * the reader that also sees an interrupted repair, so the list and a delete
 * agree on which repository a skill belongs to. {@link scanSkills} calls it once.
 * @returns
 * - Lock read, or never written: every row by skill name, `isUnreadable: false`.
 * - Damaged or unreadable lock: no rows, `isUnreadable: true`.
 * @example
 * readSkillLock()
 * // => { entries: Map { 'frontend-design' => { source: 'pbakaus/impeccable', sourceUrl: '...' } }, isUnreadable: false }
 */
async function readSkillLock(): Promise<SkillLockReading> {
  const records = await readRecordedSkills().catch(() => null)
  const entries = new Map(
    Object.entries(records ?? {}).map(([name, entry]) => [
      toSkillName(name),
      entry,
    ]),
  )
  return { entries, isUnreadable: records === null }
}

/**
 * A GitHub address with `owner/repo` as its group: `https://github.com/a/b`,
 * `git@github.com:a/b.git` or `ssh://git@ssh.github.com:443/a/b.git`.
 */
const GITHUB_ADDRESS =
  /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?(?:www\.|ssh\.)?github\.com(?::\d+)?[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i

/**
 * Read the repository a lock row names. The skills CLI records `owner/repo` for
 * GitHub over HTTPS, but keeps the whole address for GitHub over SSH and for
 * every other host. {@link applyInstalledNamesAndSources} calls it per row.
 * @returns The name to show, and whether GitHub hosts it: only GitHub ignores
 *   upper and lower case in names.
 * @example
 * readRepository({ source: 'git@github.com:a/b.git', sourceType: 'git', sourceUrl: '' }) // => { name: 'a/b', isGitHub: true }
 */
function readRepository(entry: z.infer<typeof lockSource>): {
  name: string
  isGitHub: boolean
} {
  const address = GITHUB_ADDRESS.exec(entry.source)
  // address is RegExpExecArray | null.
  return match(address)
    .with(P.nonNullable, (address) => ({ name: address[1], isGitHub: true }))
    .with(null, () => {
      const isGitHub =
        entry.sourceType === 'github' || GITHUB_ADDRESS.test(entry.sourceUrl)
      return { name: entry.source, isGitHub }
    })
    .exhaustive()
}

/**
 * Pick one spelling for each GitHub repository the lock file names, so that
 * `Vercel-Labs/skills` and `vercel-labs/skills` are one row in the repository
 * filter. {@link applyInstalledNamesAndSources} calls it once per scan.
 * @param lockEntries - Every lock row, installed or not, so that the spelling
 *   does not change when one skill is deleted.
 * @returns Lowercase name to the spelling every skill gets.
 * @example
 * pickGitHubSpellings(new Map([['a', { source: 'Vercel-Labs/skills', sourceType: 'github' }], ['b', { source: 'vercel-labs/skills', sourceType: 'github' }]]))
 * // => Map { 'vercel-labs/skills' => 'Vercel-Labs/skills' }
 */
function pickGitHubSpellings(
  lockEntries: ReadonlyMap<SkillName, unknown>,
): Map<string, string> {
  const names = [...lockEntries.values()].flatMap((entry) => {
    const parsed = lockSource.safeParse(entry)
    // parsed.success is boolean.
    return match(parsed)
      .with({ success: false }, () => [])
      .with({ success: true }, (parsed) => {
        const { name, isGitHub } = readRepository(parsed.data)
        // isGitHub is boolean.
        return match(isGitHub)
          .with(true, () => [name])
          .with(false, () => [])
          .exhaustive()
      })
      .exhaustive()
  })
  const spellings = new Map<string, string>()
  // Sorted, so the order of the rows in the file does not matter.
  for (const name of names.sort()) {
    const key = name.toLowerCase()
    if (!spellings.has(key)) spellings.set(key, name)
  }
  return spellings
}

/**
 * Scan ~/.agents/skills/ and return all installed skills (source + local + orphan)
 *
 * Orphan symlinks (broken symlinks in agent dirs or in the source folder whose
 * skill no longer exists) are surfaced as `Skill` records with `isSource:false`,
 * per-agent `symlinks[].status:'broken'` and `brokenSourceLink`. Without this,
 * broken-symlink data never enters the renderer and `HealthWidget` reports 100%
 * even when links dangle — see issues #127 and #537.
 *
 * Group by installed slot, with precedence source > local > linked > orphan. A live source slot
 * never becomes an orphan record (broken agent links for live source
 * skills are already represented inside `Skill.symlinks`).
 *
 * @returns Array of Skill objects with symlink info
 * @example
 * scanSkills()
 * // => [{ name: 'theme-generator', symlinkCount: 3, ... }]
 */
export async function scanSkills(): Promise<Skill[]> {
  // Agent-only symlink scans need sourceNames to skip live sources, so they
  // chain off sourceSkills via .then() instead of awaiting separately — that
  // lets them overlap with scanAllLocalSkills and readSkillLock in the same
  // Promise.all.
  const sourceSkillsPromise = scanSourceSkills()
  const sourceNamesPromise = sourceSkillsPromise.then(
    (src) => new Set(src.map((skill) => toSkillName(basename(skill.path)))),
  )
  const linkedAgentSkillsPromise = sourceNamesPromise.then(
    async (sourceNames) => scanAgentLinkedSymlinks(sourceNames),
  )
  const orphanSkillsPromise = sourceNamesPromise.then(async (sourceNames) =>
    scanOrphanSymlinks(sourceNames),
  )
  const [
    sourceSkills,
    localSkills,
    linkedAgentSkills,
    skillLock,
    orphanSkills,
  ] = await Promise.all([
    sourceSkillsPromise,
    scanAllLocalSkills(),
    linkedAgentSkillsPromise,
    readSkillLock(),
    orphanSkillsPromise,
  ])

  // Merge precedence: source > local > linked-agent > orphan (first record's
  // metadata wins).
  // Naive first-wins discards later records entirely — but a `local + orphan`
  // collision (real folder in agent A, broken symlink in agent B for the
  // same name) needs the orphan's broken slots merged into the local record,
  // otherwise the broken state silently disappears from the UI (issue #127's
  // failure mode resurfaces). Same agent slot can't legitimately have both
  // 'valid+local' and 'broken' (a path is either a directory or a symlink),
  // so per-slot non-missing-wins is conflict-free.
  const bySlot = new Map<SkillName, Skill>()
  for (const skill of [
    ...sourceSkills,
    ...localSkills,
    ...linkedAgentSkills,
    ...orphanSkills,
  ]) {
    // Copies and source records carry their installed path. An agent-only link
    // carries the destination path, so its slot key is the observed link name.
    // skill.filesystemIdentity is FilesystemEntryIdentity | undefined.
    const slot = match(skill.filesystemIdentity)
      .with(P.nonNullable, () => toSkillName(basename(skill.path)))
      .with(undefined, () => skill.name)
      .exhaustive()
    const existing = bySlot.get(slot)
    if (!existing) {
      bySlot.set(slot, skill)
      continue
    }
    for (let i = 0; i < existing.symlinks.length; i++) {
      if (
        existing.symlinks[i].status === 'missing' &&
        skill.symlinks[i].status !== 'missing'
      ) {
        existing.symlinks[i] = skill.symlinks[i]
      }
    }
    // An orphan adds no working link, and a new count would take a local folder for one.
    if (!skill.isOrphan) {
      existing.symlinkCount = countValidSymlinks(existing.symlinks)
    }
    // The usable skill of an agent does not repair the dead link beside it.
    existing.brokenSourceLink ??= skill.brokenSourceLink
    // Once a real source or local folder is present, the skill is no longer
    // an orphan in the UI sense — only treat as orphan if every contributing
    // record agreed.
    /* v8 ignore next -- on a name collision the surviving `existing` record is always a non-orphan (orphans merge last & are name-deduped), so existing.isOrphan is always false and skill.isOrphan is never evaluated */
    existing.isOrphan = existing.isOrphan && skill.isOrphan
  }
  await leaveOutLinksOfMissingProtectedSkills(bySlot)
  applyInstalledNamesAndSources(bySlot, skillLock.entries)
  // skillLock.isUnreadable is boolean.
  match(skillLock.isUnreadable)
    .with(true, () => {
      for (const skill of bySlot.values()) skill.isSourceUnreadable = true
    })
    .with(false, () => undefined)
    .exhaustive()
  await markProtectableFolders([...bySlot.values()])
  return [...bySlot.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Keep every cleanup away from the broken links that wait for a protected skill
 * Restore can bring back. The notice above the list stands for them. An orphan does
 * not list them, and goes too when it has no other link. A usable skill marks its
 * agent links instead, because Add has to see that their slots are taken.
 * {@link scanSkills} calls it.
 * @example await leaveOutLinksOfMissingProtectedSkills(bySlot)
 */
async function leaveOutLinksOfMissingProtectedSkills(
  bySlot: Map<SkillName, Skill>,
): Promise<void> {
  for (const [slot, skill] of bySlot) {
    const agentLinks = skill.symlinks.filter(
      ({ status }) => status === 'broken',
    )
    const links = [skill.brokenSourceLink, ...agentLinks].flatMap(
      (link) => link?.linkPath ?? [],
    )
    if (links.length === 0) continue
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- broken links are normally none; parallel lookups would read the records once per row at the same time.
    // Unreadable records must not empty the whole list. The links stay then, and
    // the main process still refuses to clean them up.
    const guarded = await findProtectedPaths(links).catch(() => null)
    if (!guarded || guarded.size === 0) continue
    const [firstLink] = links.filter((link) => !guarded.has(link))
    if (skill.isOrphan && !firstLink) {
      bySlot.delete(slot)
      continue
    }
    if (
      skill.brokenSourceLink &&
      guarded.has(skill.brokenSourceLink.linkPath)
    ) {
      delete skill.brokenSourceLink
    }
    skill.symlinks = skill.symlinks.map((link) => {
      if (!guarded.has(link.linkPath)) return link
      return skill.isOrphan
        ? { ...link, status: 'missing', targetPath: undefined }
        : { ...link, waitsForRestore: true }
    })
    // The path of an orphan is one of its links, and that one can be gone now.
    if (skill.isOrphan) skill.path = firstLink
  }
}

/**
 * Note which folders Protect can cover. Only for skills that surely came from no
 * repository: a downloaded one can be downloaded again. {@link scanSkills} calls
 * it last, because the sources must be known.
 * @example await markProtectableFolders(skills)
 */
async function markProtectableFolders(skills: Skill[]): Promise<void> {
  await Promise.all(
    skills
      .filter(
        ({ source, isSourceUnreadable }) => !source && !isSourceUnreadable,
      )
      .map(async (skill) => {
        const folders = await collectSkillFolders(skill)
        // folders is AbsolutePath[].
        match(folders)
          .with([P._, ...P.array()], () => {
            skill.protectableFolders = folders
          })
          .with([], () => undefined)
          .exhaustive()
      }),
  )
}

/**
 * Give each installed slot a unique display name and its independently validated lock source,
 * spelled the same for every skill of one repository.
 * Called after {@link scanSkills} merges observations from the source and agent directories.
 * @example applyInstalledNamesAndSources(installedBySlot, lockEntries)
 */
function applyInstalledNamesAndSources(
  bySlot: ReadonlyMap<SkillName, Skill>,
  lockEntries: ReadonlyMap<SkillName, unknown>,
): void {
  const uniqueOwners: Map<string, SkillName> = buildUniqueDirNameIndex([
    ...lockEntries.keys(),
  ])
  // Older installs can retain the raw directory or manifest spelling. Only unambiguous keys may supply either alias.
  for (const owner of [...uniqueOwners.values()]) uniqueOwners.set(owner, owner)
  const recordedDirectories = new Set([...lockEntries.keys()].map(sanitizeName))
  const spellings = pickGitHubSpellings(lockEntries)
  // An orphan has no title, only the name of its link.
  const titleCounts = new Map<SkillName, number>()
  for (const { name, isOrphan } of bySlot.values()) {
    if (!isOrphan) titleCounts.set(name, (titleCounts.get(name) ?? 0) + 1)
  }

  for (const [slot, skill] of bySlot) {
    // A fallback to the physical slot must never collide with another row's title.
    const ambiguousTitle =
      titleCounts.get(skill.name) !== 1 ||
      (skill.name !== slot && bySlot.has(skill.name))
    // ambiguousTitle is boolean.
    match(ambiguousTitle)
      .with(true, () => {
        // Only a dead link has the same name, so the title still means this skill.
        const isTitleClear =
          !skill.isOrphan &&
          titleCounts.get(skill.name) === 1 &&
          bySlot.get(skill.name)?.isOrphan === true
        if (isTitleClear) skill.title = skill.name
        skill.name = slot
      })
      .with(false, () => undefined)
      .exhaustive()

    const directory = toSkillName(basename(skill.path))
    const title = skill.title ?? skill.name
    const owner =
      uniqueOwners.get(directory) ??
      uniqueOwners.get(slot) ??
      (lockEntries.has(title) ? uniqueOwners.get(title) : undefined)
    // Two records can claim one folder, and then none of them owns it.
    if (!owner && !recordedDirectories.has(sanitizeName(directory))) continue
    const entry = lockSource.safeParse(owner && lockEntries.get(owner))
    if (!entry.success) {
      skill.isSourceUnreadable = true
      continue
    }
    if (entry.data.sourceType === 'local') continue
    const { name, isGitHub } = readRepository(entry.data)
    // isGitHub is boolean.
    const spelling = match(isGitHub)
      .with(true, () => spellings.get(name.toLowerCase()))
      .with(false, () => name)
      .exhaustive()
    skill.source = repositoryId(spelling ?? name)
    skill.sourceUrl = tryHttpUrl(entry.data.sourceUrl)
  }
}

/**
 * Scan source directory (~/.agents/skills/) for skills
 * @returns Array of source skills
 */
async function scanSourceSkills(): Promise<Skill[]> {
  const [listing, agentsWithFolder] = await Promise.all([
    listSourceSkillDirs({ includeLinkedSkills: true }),
    findAgentsWithSkillsFolder(),
  ])
  // Degrade to an empty source list when the directory itself could not be
  // read, exactly as the old swallow did — but the emptiness is now stated
  // here, and `SourceStats.isUnreadable` is what tells the user about it.
  // listing.status is 'listed' | 'unreadable'.
  const sourceDirs = match(listing)
    .with({ status: 'listed' }, (listing) => listing.entries)
    .with({ status: 'unreadable' }, () => [])
    .exhaustive()

  const skills = await Promise.all(
    sourceDirs.map(async (dir): Promise<Skill | null> => {
      try {
        const [metadata, symlinks, stats] = await Promise.all([
          parseSkillMetadata(dir.path),
          checkSkillSymlinks(dir.name, agentsWithFolder),
          lstat(dir.path),
        ])

        return {
          name: metadata.name,
          description: metadata.description,
          path: dir.path,
          filesystemIdentity: filesystemIdentityFromStats(stats),
          symlinkCount: countValidSymlinks(symlinks),
          symlinks,
          isSource: true,
          isOrphan: false,
          // Kept in the list on purpose: `SKILL.md` could not be probed, so the
          // row carries the doubt instead of disappearing like a deleted skill.
          isUnreadable: dir.isUnreadable,
        }
      } catch (error) {
        // Race: another process deleted the source dir after readdir/stat but
        // before identity capture. Drop only that stale row; keep the scan alive.
        // isMissingPathError(error) is boolean.
        return match(isMissingPathError(error))
          .with(true, () => null)
          .with(false, () => {
            throw error
          })
          .exhaustive()
      }
    }),
  )

  return skills.filter((skill): skill is Skill => skill !== null)
}

/**
 * Scan agent directories for valid symlinks whose link names are not present
 * in `~/.agents/skills/`.
 *
 * These entries still count as "linked" in `scanAgents()` because the agent
 * has a valid symlink on disk, but they used to be invisible in the skills
 * list because `scanSourceSkills()` only starts from the universal source
 * directory. The displayed `Skill.name` intentionally follows the agent-side
 * link name (not `SKILL.md` frontmatter) so row actions like bulk unlink still
 * address the actual path under the selected agent.
 *
 * @param sourceNames - Source skill names already represented by `scanSourceSkills`.
 * @returns Agent-only linked skills with valid or manual-review non-local symlink slots.
 * @example
 * // ~/.codex/skills/gstack-browse -> ~/gstack/.agents/skills/gstack-browse
 * scanAgentLinkedSymlinks(new Set())
 * // => [{ name: 'gstack-browse', isSource: false, symlinkCount: 1, ... }]
 */
async function scanAgentLinkedSymlinks(
  sourceNames: Set<SkillName>,
): Promise<Skill[]> {
  const linkedHits = (
    await Promise.all(
      (await scanAgentSymlinkStatusHits(sourceNames))
        .filter(
          (hit) => hit.status === 'valid' || hit.status === 'inaccessible',
        )
        .map(async (hit) => {
          // hit.status is SymlinkStatus.
          return match(hit.status)
            .with('inaccessible', async () => ({
              ...hit,
              metadata: null,
            }))
            .with('valid', 'broken', 'missing', async () => {
              try {
                if (!hit.targetPath) return null
                const metadata = await parseSkillMetadata(hit.targetPath)
                return { ...hit, metadata }
              } catch {
                return null
              }
            })
            .exhaustive()
        }),
    )
  ).filter((item): item is NonNullable<typeof item> => item !== null)

  const linkedSkillsByName = new Map<SkillName, Skill>()
  for (const {
    agent,
    name,
    linkPath,
    status,
    targetPath,
    metadata,
  } of linkedHits) {
    let skill = linkedSkillsByName.get(name)
    if (!skill) {
      skill = {
        name,
        description:
          metadata?.description ??
          'Inaccessible symlink — target cannot be verified',
        path: targetPath ?? linkPath,
        symlinkCount: toSymlinkCount(0),
        symlinks: createMissingSymlinkSlots(name),
        isSource: false,
        isOrphan: false,
      }
      linkedSkillsByName.set(name, skill)
    } else if (metadata) {
      // If an inaccessible slot was seen before a valid sibling, upgrade the
      // display metadata to the readable skill target.
      skill.description = metadata.description
      /* v8 ignore next -- metadata is truthy only for a valid hit that passed the line-350 targetPath guard, so targetPath is always defined and the ?? fallback never runs */
      skill.path = targetPath ?? skill.path
    }

    updateAgentSymlinkSlot(skill, agent.id, {
      status,
      targetPath,
      linkPath,
      isLocal: false,
    })
    skill.symlinkCount = countValidSymlinks(skill.symlinks)
  }

  return Array.from(linkedSkillsByName.values())
}

/** One broken link in the source folder with its name. */
interface SourceLinkHit extends BrokenSourceLink {
  name: SkillName
}

/**
 * Tell whether an agent's folder is the source folder itself, through a link such
 * as `~/.claude/skills → ~/.agents/skills` or a `CLAUDE_CONFIG_DIR` that points there.
 * @returns true when the slots of that agent already list every source link.
 * @example await isSourceFolderAlsoAgentFolder() // => false
 */
async function isSourceFolderAlsoAgentFolder(): Promise<boolean> {
  const readRealPath = async (path: AbsolutePath): Promise<string | null> =>
    realpath(path).catch(() => null)
  const [sourceFolder, ...agentFolders] = await Promise.all(
    [SOURCE_DIR, ...AGENTS.map(({ path }) => path)].map(readRealPath),
  )
  return sourceFolder !== null && agentFolders.includes(sourceFolder)
}

/**
 * Find links in the source folder whose target is gone. {@link listSourceSkillDirs}
 * drops them, because for its `SKILL.md` probe they look like a folder that is no
 * skill. {@link scanOrphanSymlinks} calls it, so they do not disappear.
 * @param sourceNames - Names the source scan already lists, unreadable ones included.
 * @returns The broken links, or none when an agent's slots list them already.
 * @example
 * await scanBrokenSourceLinks(new Set())
 * // => [{ name: 'task', linkPath: '/Users/me/.agents/skills/task', targetPath: '/Users/me/dev/task' }]
 */
async function scanBrokenSourceLinks(
  sourceNames: Set<SkillName>,
): Promise<SourceLinkHit[]> {
  // The source scan already reports a folder that cannot be read.
  const entries = await readdir(SOURCE_DIR, { withFileTypes: true }).catch(
    () => [],
  )
  const candidates = entries.filter(
    (entry) =>
      entry.isSymbolicLink() &&
      !entry.name.startsWith('.') &&
      !sourceNames.has(toSkillName(entry.name)),
  )
  const hits = await Promise.all(
    candidates.map(async (entry): Promise<SourceLinkHit[]> => {
      const linkPath = toAbsolutePath(join(SOURCE_DIR, entry.name))
      const [status, targetPath] = await Promise.all([
        checkSymlinkTargetFromKnownLink(linkPath),
        readSymlinkTargetIfPresent(linkPath),
      ])
      // No target: the link went away while we looked.
      return status === 'broken' && targetPath
        ? [{ name: toSkillName(entry.name), linkPath, targetPath }]
        : []
    }),
  )
  const brokenLinks = hits.flat()
  // Asked last: it looks at every agent folder, and broken links are rare.
  if (brokenLinks.length > 0 && (await isSourceFolderAlsoAgentFolder())) {
    return []
  }
  return brokenLinks
}

/**
 * Scan the agent directories and the source folder for orphan symlinks — broken
 * symlinks whose skill no longer exists in `~/.agents/skills/`.
 *
 * Each orphan name collapses into a single `Skill` record whose `symlinks[]`
 * marks every affected agent as `'broken'` and the rest as `'missing'`, and whose
 * `brokenSourceLink` holds the link in the source folder. Names
 * that already exist as source skills are skipped — broken symlinks for live
 * sources are represented inside the source skill's own `symlinks[]`.
 *
 * @param sourceNames - Names of source skills to exclude from orphan scan
 * @returns Array of orphan skills with `isSource:false` and broken symlink info
 * @example
 * scanOrphanSymlinks(new Set(['theme-generator']))
 * // => [{ name: 'connect-chrome', isSource: false, symlinks: [{ status: 'broken', ... }] }]
 */
async function scanOrphanSymlinks(
  sourceNames: Set<SkillName>,
): Promise<Skill[]> {
  // Phase 1 — collect (agent, name, linkPath) tuples for every broken symlink
  // across all AGENTS in parallel. `entry.isSymbolicLink()` already proved
  // these are symlinks, so the fast-path checker skips the redundant lstat.
  const [agentHits, brokenSourceLinks] = await Promise.all([
    scanAgentSymlinkStatusHits(sourceNames),
    scanBrokenSourceLinks(sourceNames),
  ])
  const brokenLinks = agentHits.filter((hit) => hit.status === 'broken')

  // Phase 2 — group by name; first sighting builds the full per-agent
  // template (every agent 'missing'), subsequent sightings flip that agent's
  // slot to 'broken'. Single branch, no existing/new split.
  const orphansByName = new Map<SkillName, Skill>()
  const getOrphan = (name: SkillName, linkPath: AbsolutePath): Skill => {
    const orphan = orphansByName.get(name) ?? {
      name,
      description: 'Orphan symlink — source skill no longer exists',
      path: linkPath,
      symlinkCount: toSymlinkCount(0),
      symlinks: createMissingSymlinkSlots(name),
      isSource: false,
      isOrphan: true,
    }
    orphansByName.set(name, orphan)
    return orphan
  }
  for (const { agent, name, linkPath, targetPath } of brokenLinks) {
    updateAgentSymlinkSlot(getOrphan(name, linkPath), agent.id, {
      status: 'broken',
      linkPath,
      targetPath,
    })
  }
  for (const { name, linkPath, targetPath } of brokenSourceLinks) {
    getOrphan(name, linkPath).brokenSourceLink = { linkPath, targetPath }
  }

  return Array.from(orphansByName.values())
}

/**
 * Scan all agent directories for local skills (real folders, not symlinks).
 *
 * Mirrors {@link scanOrphanSymlinks}: Phase 1 fans out across every agent in
 * parallel collecting `(agent, skillPath, metadata)` tuples; Phase 2 groups
 * by skill name with first-sighting-creates / later-sightings-update logic
 * — no existing/new branch split, no per-agent sequential I/O.
 *
 * @returns Array of local skills with their per-agent presence map
 */
async function scanAllLocalSkills(): Promise<Skill[]> {
  // Phase 1 — for each agent, list real directories (not symlinks, not
  // dotfiles), validate them in parallel, and parse metadata only for the
  // ones that pass validation. Each successful tuple carries the bits Phase 2
  // needs to update the per-agent slot for that skill.
  const localHits = (
    await Promise.all(
      AGENTS.map(async (agent) => {
        try {
          const entries = await readdir(agent.path, { withFileTypes: true })
          const candidates = entries.filter(
            (e) =>
              e.isDirectory() && !e.isSymbolicLink() && !e.name.startsWith('.'),
          )
          const validated = await Promise.all(
            candidates.map(async (dir) => {
              const skillPath = toAbsolutePath(join(agent.path, dir.name))
              // await isValidSkillDir(skillPath) is boolean.
              return match(await isValidSkillDir(skillPath))
                .with(false, async () => null)
                .with(true, async () => {
                  // Parse metadata and probe SKILL.md for a symlink target in
                  // parallel — gstack-managed sibling skills (e.g. ~/.claude/skills/ship)
                  // are real directories whose SKILL.md is a symlink into the
                  // gstack source tree (~/.claude/skills/gstack/<name>/SKILL.md).
                  // Capturing that target lets the renderer display the G-Stack
                  // badge on every gstack-managed skill, not just the parent.
                  const [metadata, skillMdSymlinkTarget, stats] =
                    await Promise.all([
                      parseSkillMetadata(skillPath),
                      readSymlinkTargetIfPresent(
                        toAbsolutePath(join(skillPath, 'SKILL.md')),
                      ),
                      lstat(skillPath),
                    ])
                  return {
                    agent,
                    dirName: dir.name,
                    skillPath,
                    filesystemIdentity: filesystemIdentityFromStats(stats),
                    metadata,
                    skillMdSymlinkTarget,
                  }
                })
                .exhaustive()
            }),
          )
          return validated.filter(
            (item): item is NonNullable<typeof item> => item !== null,
          )
        } catch {
          return []
        }
      }),
    )
  ).flat()

  // Phase 2 — group by installed directory. First sighting builds the full per-agent
  // template (every agent 'missing'); every sighting (including the first)
  // then flips its own agent slot to a valid local entry, carrying the
  // SKILL.md symlink target ON THE SLOT — per-agent attribution prevents
  // cross-agent badge bleed when two agents share a skill name but only one
  // is gstack-managed.
  const localSkillsByDir = new Map<string, Skill>()
  for (const {
    agent,
    dirName,
    skillPath,
    filesystemIdentity,
    metadata,
    skillMdSymlinkTarget,
  } of localHits) {
    let skill = localSkillsByDir.get(dirName)
    if (!skill) {
      skill = {
        name: metadata.name,
        description: metadata.description,
        path: skillPath,
        filesystemIdentity,
        symlinkCount: toSymlinkCount(0), // Local skills have 0 symlinks
        symlinks: createMissingSymlinkSlots(toSkillName(dirName)),
        isSource: false,
        isOrphan: false,
      }
      localSkillsByDir.set(dirName, skill)
    }
    updateAgentSymlinkSlot(skill, agent.id, {
      status: 'valid',
      linkPath: toAbsolutePath(join(agent.path, dirName)),
      isLocal: true,
      filesystemIdentity,
      skillMdSymlinkTarget,
    })
  }

  return Array.from(localSkillsByDir.values())
}

/**
 * Get a single skill by name
 * @param skillName - Name of the skill directory
 * @returns Skill object or null if not found
 * @example
 * getSkill('theme-generator')
 * // => { name: 'theme-generator', ... } or null
 */
export async function getSkill(skillName: SkillName): Promise<Skill | null> {
  const skillPath = toAbsolutePath(join(SOURCE_DIR, skillName))

  try {
    const stats = await stat(skillPath)
    if (!stats.isDirectory()) return null

    const metadata = await parseSkillMetadata(skillPath)
    const symlinks = await checkSkillSymlinks(skillName)

    return {
      name: metadata.name,
      description: metadata.description,
      path: skillPath,
      symlinkCount: countValidSymlinks(symlinks),
      symlinks,
      isSource: true,
      isOrphan: false,
    }
  } catch {
    return null
  }
}

/**
 * Get source directory statistics
 * @returns Stats including skill count and total size
 * @example
 * getSourceStats()
 * // => { path: '~/.agents/skills', skillCount: 5, totalSize: '2.3 MB' }
 */
export async function getSourceStats(): Promise<SourceStats> {
  // Three independent reads of SOURCE_DIR. `listSourceSkillDirs` and
  // `calculateDirectorySize` both swallow their own failures, and `stat` is
  // settled here rather than allowed to reject the whole batch: when
  // SOURCE_DIR's parent is not traversable BOTH the listing and the stat fail,
  // and a shared catch would have thrown away the `unreadable` fact and
  // rendered the folder as an honest-looking "0 skills" — the exact lie this
  // function exists to stop telling.
  const [listing, stats, totalBytes, skillLockPath] = await Promise.all([
    listSourceSkillDirs({ includeLinkedSkills: true }),
    stat(SOURCE_DIR).catch(() => null),
    calculateDirectorySize(SOURCE_DIR),
    findSkillLockPath(),
  ])

  return {
    path: SOURCE_DIR,
    // Counts what the list renders, unreadable rows included, so the sidebar
    // count and the list cannot disagree.
    skillCount: toSkillCount(
      // listing.status is 'listed' | 'unreadable'.
      match(listing)
        .with({ status: 'listed' }, (listing) => listing.entries.length)
        .with({ status: 'unreadable' }, () => 0)
        .exhaustive(),
    ),
    totalSize: toHumanFileSize(formatBytes(totalBytes)),
    // No consumer renders this today; "now" keeps the field a valid
    // `IsoTimestamp` without widening the type for an unread value.
    lastModified: toIsoTimestamp((stats?.mtime ?? new Date()).toISOString()),
    // The one place a "0 skills" reading is a lie gets to say so.
    isUnreadable: listing.status === 'unreadable',
    skillLockPath,
  }
}

/**
 * Calculate total size of a directory recursively
 * @param dirPath - Directory path
 * @returns Total size in bytes
 */
async function calculateDirectorySize(
  dirPath: AbsolutePath,
): Promise<FileSizeBytes> {
  let total = 0

  try {
    const entries = await readdir(dirPath, { withFileTypes: true })

    for (const entry of entries) {
      const fullPath = toAbsolutePath(join(dirPath, entry.name))
      if (entry.isDirectory()) {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- recursive directory-size walk; parallelizing the recursion would fan out stat fds (EMFILE) on deep trees for no perceptible benefit.
        total += await calculateDirectorySize(fullPath)
      } else if (entry.isFile()) {
        const stats = await stat(fullPath)
        total += stats.size
      }
    }
  } catch {
    // Ignore errors
  }

  return toFileSizeBytes(total)
}
