import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { SNAPSHOT_INFO_FILE } from './constants'
import { restoreCommittedFixture } from './helpers/snapshot-fixture'

/**
 * Build a snapshot HOME populated with the 7 azure-* skills. Playwright calls
 * it once before any spec. Per-test fixtures hardlink-copy from this snapshot
 * in ~50ms.
 *
 * The skills come only from the committed fixture, so setup never uses the
 * network. A missing, corrupt or mismatched fixture fails the run: there is no
 * download to fall back to, and an empty snapshot would turn one broken file
 * into dozens of unrelated UI assertion failures.
 *
 * If `E2E_SKIP_INSTALL=1` is set, the snapshot HOME stays empty, for smoke
 * tests that don't need the azure-* skills. Specs that do need them check
 * for the skill folder and skip.
 */
async function globalSetup(): Promise<void> {
  const e2eRoot = __dirname
  const snapshotInfoPath = resolve(e2eRoot, SNAPSHOT_INFO_FILE)

  // realpathSync.native canonicalizes /var/folders → /private/var/folders
  // which is critical for symlink target comparisons inside specs.
  const snapshotHome = realpathSync.native(
    mkdtempSync(join(tmpdir(), 'skills-desktop-e2e-snapshot-')),
  )
  console.log(`[e2e:setup] Snapshot HOME: ${snapshotHome}`)

  mkdirSync(join(snapshotHome, '.agents', 'skills'), { recursive: true })

  if (process.env['E2E_SKIP_INSTALL'] === '1') {
    console.log('[e2e:setup] E2E_SKIP_INSTALL=1: snapshot HOME stays empty')
  } else {
    try {
      restoreCommittedFixture(snapshotHome)
    } catch (error) {
      // Teardown finds the HOME through the info file, which does not exist
      // yet, so a failed setup removes its own temp folder.
      rmSync(snapshotHome, { recursive: true, force: true })
      throw error
    }
    console.log('[e2e:setup] Restored the committed snapshot fixture')
  }

  mkdirSync(dirname(snapshotInfoPath), { recursive: true })
  writeFileSync(
    snapshotInfoPath,
    JSON.stringify(
      { snapshotHome, createdAt: new Date().toISOString() },
      null,
      2,
    ),
  )
  console.log(`[e2e:setup] Snapshot info → ${snapshotInfoPath}`)
}

export default globalSetup
