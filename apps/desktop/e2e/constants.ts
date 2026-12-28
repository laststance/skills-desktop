/**
 * The 7 azure-* skills in the committed snapshot fixture. global-setup unpacks
 * them once into a snapshot HOME, then each test hardlink-copies that HOME for
 * a ~50ms reset between specs.
 */
export const AZURE_SKILLS_REPO = 'microsoft/azure-skills'
export const AZURE_SKILL_NAMES = [
  'azure-ai',
  'azure-deploy',
  'azure-prepare',
  'azure-diagnostics',
  'azure-compute',
  'azure-validate',
  'azure-storage',
] as const

/** File the global-setup writes for fixtures to discover the snapshot HOME. */
export const SNAPSHOT_INFO_FILE = '.snapshot/info.json'

/**
 * Committed snapshot fixture (a gzip archive of a HOME with the azure-* skills
 * linked into every agent) and the record of its contents, both
 * e2e-root-relative. global-setup unpacks it and fails when the record does not
 * match the constants above. Lives under `fixtures/` (committed input), NOT
 * `.snapshot/` (gitignored runtime output).
 */
export const SNAPSHOT_FIXTURE_TARBALL = 'fixtures/azure-skills-snapshot.tar.gz'
export const SNAPSHOT_FIXTURE_META = 'fixtures/azure-skills-snapshot.meta.json'

/** Skill-lock file inside a snapshot HOME, relative to the HOME root. */
export const SNAPSHOT_LOCK_FILE = '.agents/.skill-lock.json'

/**
 * Version advertised by the fake `latest-mac.yml` feed in the update-detection
 * spec. Deliberately far higher than any real release so it always compares as
 * newer than `UPDATE_DETECTION_CURRENT_VERSION`.
 */
export const UPDATE_DETECTION_ADVERTISED_VERSION = '99.0.0'

/**
 * Baseline version the update-detection spec assigns to `autoUpdater.currentVersion`
 * so the advertised feed version compares as an available update.
 */
export const UPDATE_DETECTION_CURRENT_VERSION = '0.0.1'

/**
 * Loopback host the update-detection feed server binds to. `127.0.0.1` (not
 * `localhost`) avoids DNS/IPv6 resolution flakiness in CI.
 */
export const UPDATE_DETECTION_FEED_HOST = '127.0.0.1'
