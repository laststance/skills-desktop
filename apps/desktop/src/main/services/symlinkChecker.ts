import { lstat, readlink, access, realpath, stat } from 'fs/promises'
import { dirname, isAbsolute, join } from 'path'

import { match, P } from 'ts-pattern'

import { AGENTS } from '@/main/constants'
import { isMissingPathError } from '@/main/utils/errorCode'
import type { AgentId } from '@/shared/constants'
import type {
  AbsolutePath,
  FilesystemEntryIdentity,
  SkillName,
  SymlinkCount,
  SymlinkInfo,
  SymlinkStatus,
} from '@/shared/types'
import { toAbsolutePath, toSymlinkCount } from '@/shared/types'

import { filesystemIdentityFromStats } from './filesystemIdentity'
import { type RawSymlinkTarget, toRawSymlinkTarget } from './rawSymlinkTarget'
import { probeSkillDir } from './skillValidation'

/**
 * Result from checking if a path is a symlink or local folder
 */
interface LinkOrLocalResult {
  status: SymlinkStatus
  isLocal: boolean
}

/**
 * Check if a path is a symlink or local folder
 * @param path - Path to check
 * @returns
 * - Symlink: { status: 'valid'|'broken'|'inaccessible', isLocal: false }
 * - Local folder: { status: 'valid', isLocal: true }
 * - Missing, or a folder without SKILL.md: { status: 'missing', isLocal: false }
 * @example
 * checkLinkOrLocal('/Users/.claude/skills/foo')
 * // => { status: 'valid', isLocal: false } (symlink)
 * // => { status: 'valid', isLocal: true } (real folder)
 */
async function checkLinkOrLocal(
  path: AbsolutePath,
): Promise<LinkOrLocalResult> {
  try {
    const stats = await lstat(path)

    // Discriminate on file-stat kind:
    //   symlink   → check target (valid vs broken)
    //   directory → local skill (real folder), when it holds SKILL.md
    //   other     → treat as missing (file, socket, etc.)
    return await match({
      isSymlink: stats.isSymbolicLink(),
      isDirectory: stats.isDirectory(),
    })
      .with({ isSymlink: true }, async (): Promise<LinkOrLocalResult> => {
        return { status: await probeSymlinkTarget(path), isLocal: false }
      })
      .with(
        { isSymlink: false, isDirectory: true },
        async (): Promise<LinkOrLocalResult> => {
          // The same rule as the count in the sidebar. A folder that cannot be
          // checked stays Local: nothing proves that the skill is not there.
          // probeSkillDir() is SkillDirProbe.
          return match(await probeSkillDir(path))
            .returnType<LinkOrLocalResult>()
            .with('valid', 'unreadable', () => ({
              status: 'valid',
              isLocal: true,
            }))
            .with('not-a-skill', () => ({ status: 'missing', isLocal: false }))
            .exhaustive()
        },
      )
      .with(
        { isSymlink: false, isDirectory: false },
        async (): Promise<LinkOrLocalResult> => ({
          status: 'missing',
          isLocal: false,
        }),
      )
      .exhaustive()
  } catch {
    return { status: 'missing', isLocal: false }
  }
}

/**
 * Find the agents whose skills folder can be opened. A scan of the source folder
 * asks once: most agents are not installed, and looking for every skill in every
 * missing folder took 10,000 calls for 139 skills.
 * @returns Ids for {@link checkSkillSymlinks}. Nothing in the other folders can be read.
 * @example await findAgentsWithSkillsFolder() // => Set { 'claude-code', 'cursor' }
 */
export async function findAgentsWithSkillsFolder(): Promise<
  ReadonlySet<AgentId>
> {
  const ids = await Promise.all(
    AGENTS.map(async ({ id, path }) =>
      stat(path).then(
        () => [id],
        () => [],
      ),
    ),
  )
  return new Set(ids.flat())
}

/**
 * Check symlink status for a skill across all agents
 * @param skillName - Name of the skill directory
 * @param agentsWithFolder - From {@link findAgentsWithSkillsFolder}, for a scan of
 *   many skills: every other agent is `missing` without a look at the disk. Without
 *   it each agent is checked.
 * @returns Array of symlink info for each agent
 * @example
 * checkSkillSymlinks('theme-generator', await findAgentsWithSkillsFolder())
 * // => [{ agentId: 'claude', status: 'valid', isLocal: false, ... }, ...]
 */
export async function checkSkillSymlinks(
  skillName: SkillName,
  agentsWithFolder: ReadonlySet<AgentId> = new Set(AGENTS.map(({ id }) => id)),
): Promise<SymlinkInfo[]> {
  const results = await Promise.all(
    AGENTS.map(async (agent) => {
      const linkPath = toAbsolutePath(join(agent.path, skillName))
      // agentsWithFolder.has(agent.id) is boolean.
      const { status, isLocal } = await match(agentsWithFolder.has(agent.id))
        .with(true, async () => checkLinkOrLocal(linkPath))
        .with(false, async (): Promise<LinkOrLocalResult> => ({
          status: 'missing',
          isLocal: false,
        }))
        .exhaustive()

      // Only symlinks (not local folders, not missing entries) have a target
      // worth recording. Read it lazily and tolerate failures so a flaky
      // readlink doesn't poison the whole scan.
      // readlink() returns the raw stored target string — relative when the
      // symlink was created with a relative target (`ln -s ../foo bar`). The
      // `AbsolutePath` contract requires an absolute path, so resolve it
      // against the physical symlink parent, mirroring checkSymlinkStatus.
      let targetPath: AbsolutePath | undefined
      let skillMdSymlinkTarget: AbsolutePath | undefined
      let filesystemIdentity: FilesystemEntryIdentity | undefined
      // status is SymlinkStatus, isLocal is boolean.
      await match([status, isLocal])
        .with([P.union('valid', 'broken', 'inaccessible'), false], async () => {
          try {
            const target = toRawSymlinkTarget(await readlink(linkPath))
            targetPath = await resolveRawSymlinkTarget(linkPath, target)
          } catch {
            // Leave undefined — the link disappeared between lstat and readlink
          }
        })
        .with(
          ['missing', P._],
          [P.union('valid', 'broken', 'inaccessible'), true],
          async () => {
            // isLocal is boolean.
            await match(isLocal)
              .with(true, async () => {
                // Local folder: probe the SKILL.md inside it for a gstack-managed
                // symlink. Per-agent so the renderer's badge attribution is bound to
                // THIS slot, not to a sibling agent that happens to share the name.
                const [skillMdTarget, localStats] = await Promise.all([
                  readSymlinkTargetIfPresent(
                    toAbsolutePath(join(linkPath, 'SKILL.md')),
                  ),
                  lstat(linkPath).catch(() => undefined),
                ])
                skillMdSymlinkTarget = skillMdTarget
                // localStats is Stats | undefined.
                filesystemIdentity = match(localStats)
                  .with(P.nonNullable, (localStats) =>
                    filesystemIdentityFromStats(localStats),
                  )
                  .with(undefined, () => undefined)
                  .exhaustive()
              })
              .with(false, async () => undefined)
              .exhaustive()
          },
        )
        .exhaustive()

      return {
        agentId: agent.id,
        agentName: agent.name,
        status,
        targetPath,
        linkPath,
        isLocal,
        filesystemIdentity,
        skillMdSymlinkTarget,
      }
    }),
  )

  return results
}

/**
 * Check the status of a single symlink
 * @param linkPath - Path to the potential symlink
 * @returns Status: 'valid' | 'broken' | 'inaccessible' | 'missing'
 * @example
 * checkSymlinkStatus('/Users/.claude/skills/foo')
 * // => 'valid' (if symlink exists and target exists)
 */
export async function checkSymlinkStatus(
  linkPath: AbsolutePath,
): Promise<SymlinkStatus> {
  try {
    const stats = await lstat(linkPath)

    if (!stats.isSymbolicLink()) {
      // It's a real directory/file, not a symlink
      return 'missing'
    }

    return await probeSymlinkTarget(linkPath)
  } catch {
    return 'missing'
  }
}

/**
 * Fast-path of {@link checkSymlinkStatus} for callers that already proved the
 * path is a symbolic link (e.g. via `Dirent.isSymbolicLink()` from `readdir`).
 * Skips the redundant `lstat` syscall — saves one I/O per orphan candidate
 * across all agent dirs during a full scan.
 *
 * @param linkPath - Path that is known (by the caller) to be a symbolic link
 * @returns 'valid' if target exists, 'broken' if dangling, 'inaccessible' if
 * probe is unsafe, or 'missing' if the link disappeared during lookup
 * @example
 * // Inside a readdir loop where entry.isSymbolicLink() === true:
 * await checkSymlinkTargetFromKnownLink(join(dir, entry.name))
 */
export async function checkSymlinkTargetFromKnownLink(
  linkPath: AbsolutePath,
): Promise<SymlinkStatus> {
  try {
    return await probeSymlinkTarget(linkPath)
  } catch {
    return 'missing'
  }
}

/**
 * Read the OS-resolved target of a symbolic link if the given path is itself a symlink.
 * Returns `undefined` when the path is a regular file or directory, when it
 * does not exist, or when readlink races with deletion.
 *
 * Used by the skill scanner to capture where a `SKILL.md` symlink points —
 * gstack-managed sibling skills (e.g. `~/.claude/skills/ship/`) have a real
 * directory whose `SKILL.md` is a symlink into the gstack source tree. The
 * raw target string is exposed to the renderer so it can match the `gstack`
 * path segment and decorate those skills with the G-Stack badge.
 *
 * @param path - Absolute path that *may or may not* be a symbolic link
 * @returns
 * - Path is a symlink: resolved absolute target (anchors relative targets to
 *   the link's physical parent directory)
 * - Path is a regular file/directory, missing, or fails mid-syscall: `undefined`
 * @example
 * await readSymlinkTargetIfPresent('/Users/me/.claude/skills/ship/SKILL.md')
 * // => '/Users/me/.claude/skills/gstack/ship/SKILL.md' (when symlinked)
 * await readSymlinkTargetIfPresent('/Users/me/.agents/skills/foo/SKILL.md')
 * // => undefined (regular file)
 */
export async function readSymlinkTargetIfPresent(
  path: AbsolutePath,
): Promise<AbsolutePath | undefined> {
  try {
    const stats = await lstat(path)
    if (!stats.isSymbolicLink()) return undefined

    // Resolve through the physical parent so symlinked agent dirs mirror OS behavior.
    const target = toRawSymlinkTarget(await readlink(path))
    return await resolveRawSymlinkTarget(path, target)
  } catch {
    return undefined
  }
}

/**
 * Resolve readlink's raw target as the OS does, also when folders on the way are links.
 * `path.resolve` takes `alias/..` off the text, but the OS goes up from where `alias`
 * leads. Cleanup compares these paths, so two links to different places must never
 * get the same one. Folders keep their name as long as no `..` follows them.
 * @param linkPath - Logical path to the symlink being inspected.
 * @param target - Raw `readlink` target, absolute or relative.
 * @returns Absolute target path anchored at the physical symlink parent.
 * @example
 * resolveRawSymlinkTarget('/home/me/.config/devin/skills/foo', '../../../../.agents/skills/foo')
 * // => '/home/me/.agents/skills/foo' when `.config` points into dotfiles
 * @example
 * resolveRawSymlinkTarget('/home/me/.agents/skills/foo', '/base/alias/../foo')
 * // => '/other/foo' when `/base/alias` points to `/other/inner`
 */
export async function resolveRawSymlinkTarget(
  linkPath: AbsolutePath,
  target: RawSymlinkTarget,
): Promise<AbsolutePath> {
  const start = isAbsolute(target) ? '/' : await realpath(dirname(linkPath))
  // `isPhysical` is true while no folder on the way can be a link we have not followed.
  const { path } = await target.split('/').reduce(
    async (before, segment) => {
      const { path, isPhysical } = await before
      if (segment === '' || segment === '.') return { path, isPhysical }
      // Not `join`: it would take `alias/..` off the text.
      const longerPath = `${path === '/' ? '' : path}/${segment}`
      if (segment !== '..') return { path: longerPath, isPhysical: false }
      // Ask the OS to take this step first: `realpath` alone accepts a file here too.
      const folder = isPhysical
        ? path
        : await access(longerPath)
            .then(async () => realpath(path))
            .catch(() => null)
      // Nobody can say now where `..` leads from there, so it stays in the path.
      return folder === null
        ? { path: longerPath, isPhysical: false }
        : { path: dirname(folder), isPhysical: true }
    },
    Promise.resolve({ path: start, isPhysical: true }),
  )
  return toAbsolutePath(path)
}

/**
 * Shared core of every symlink status: let the OS follow the link and see whether it arrives.
 * It asks about the link and not about a path that we worked out, because a mistake
 * there would make a working link look broken, and cleanup would remove it.
 * @param linkPath - Path that is known to be a symlink.
 * @returns `valid` when target exists, `broken` when missing, or `inaccessible` when probing is unsafe.
 * @throws When the link went away since the caller saw it.
 * @example
 * probeSymlinkTarget('/Users/me/.config/devin/skills/foo')
 * // => 'valid'
 */
async function probeSymlinkTarget(
  linkPath: AbsolutePath,
): Promise<SymlinkStatus> {
  // Without it a link that went away would count as broken.
  await readlink(linkPath)
  try {
    await access(linkPath)
    return 'valid'
  } catch (error) {
    // isMissingPathError(error) is boolean.
    return match(isMissingPathError(error))
      .returnType<SymlinkStatus>()
      .with(true, () => 'broken')
      .with(false, () => 'inaccessible')
      .exhaustive()
  }
}

/**
 * Count symlinks per status for a skill
 * @param symlinks - Array of symlink info
 * @returns Count of valid symlinks
 * @example
 * countValidSymlinks([{ status: 'valid' }, { status: 'missing' }])
 * // => 1
 */
export function countValidSymlinks(symlinks: SymlinkInfo[]): SymlinkCount {
  return toSymlinkCount(symlinks.filter((s) => s.status === 'valid').length)
}
