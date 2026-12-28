import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import {
  AZURE_SKILLS_REPO,
  AZURE_SKILL_NAMES,
  SNAPSHOT_FIXTURE_META,
  SNAPSHOT_FIXTURE_TARBALL,
} from '../constants'

/** Contents of the committed archive, recorded next to it. */
interface FixtureMeta {
  repo: string
  skillNames: readonly string[]
}

/**
 * Resolve an e2e-root-relative path (constants store paths relative to e2e/).
 * @param relativePath - Path relative to the `e2e/` directory.
 * @returns The absolute path under `e2e/`.
 * @example e2ePath('fixtures/azure-skills-snapshot.tar.gz') // => '/…/e2e/fixtures/azure-skills-snapshot.tar.gz'
 */
function e2ePath(relativePath: string): string {
  return resolve(__dirname, '..', relativePath)
}

/**
 * Fail when the record next to the archive does not name the skills the specs
 * use, so a half-finished fixture change stops the run at setup.
 * @throws When the meta file is missing, is not JSON, or differs from
 *   `AZURE_SKILLS_REPO` / `AZURE_SKILL_NAMES`.
 * @example assertFixtureMatchesConstants()
 */
function assertFixtureMatchesConstants(): void {
  const recorded = JSON.parse(
    readFileSync(e2ePath(SNAPSHOT_FIXTURE_META), 'utf-8'),
  ) as FixtureMeta
  const expected: FixtureMeta = {
    repo: AZURE_SKILLS_REPO,
    skillNames: AZURE_SKILL_NAMES,
  }
  if (
    recorded.repo !== expected.repo ||
    recorded.skillNames.join() !== expected.skillNames.join()
  ) {
    throw new Error(
      `${SNAPSHOT_FIXTURE_META} does not match e2e/constants.ts: recorded ${JSON.stringify(recorded)}, expected ${JSON.stringify(expected)}`,
    )
  }
}

/**
 * Extract the committed snapshot archive into a snapshot HOME, without
 * network. global-setup calls it once per run. Symlinks in the archive are
 * HOME-relative, so they resolve within whichever HOME they land in.
 * @param home - Snapshot HOME root to populate.
 * @throws When the meta file or the archive is missing, corrupt or mismatched,
 *   or when a skill the specs use is not in the archive.
 * @example restoreCommittedFixture('/tmp/skills-desktop-e2e-snapshot-abc')
 */
export function restoreCommittedFixture(home: string): void {
  assertFixtureMatchesConstants()
  execFileSync('tar', ['-xzf', e2ePath(SNAPSHOT_FIXTURE_TARBALL), '-C', home], {
    stdio: 'inherit',
  })
  // The record is edited by hand, so check the unpacked files themselves.
  const missingNames = AZURE_SKILL_NAMES.filter(
    (name) => !existsSync(join(home, '.agents', 'skills', name, 'SKILL.md')),
  )
  if (missingNames.length > 0) {
    throw new Error(
      `${SNAPSHOT_FIXTURE_TARBALL} does not hold: ${missingNames.join(', ')}`,
    )
  }
}
