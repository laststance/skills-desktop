/**
 * Turns a fresh `pnpm build:mac` output into the 3 publishable release assets.
 *
 * electron-builder staples the `.app` but not the DMG container, and stapling
 * changes the DMG bytes, so the DMG `sha512`/`size` in `latest-mac.yml` go
 * stale. Publishing them unfixed breaks DMG integrity checks. This script
 * notarizes + staples the DMG, re-measures it into the yml, and copies the
 * space-named ZIP to the hyphenated name the yml already references.
 *
 * It first checks that the packaged app and the native code behind the app icon are
 * arm64 and that the signature is complete.
 *
 * Run by `/electron-release` after the build: `pnpm release:prepare-assets`.
 * Idempotent: an already-stapled DMG is not resubmitted.
 */
import { copyFile, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import {
  assetNames,
  DIST_DIR,
  execFileAsync,
  isStapled,
  parseLatestMacYml,
  resolveVersion,
  sha512Base64,
} from './release-common.mjs'

const keychainProfile = process.env.APPLE_KEYCHAIN_PROFILE ?? 'skills-desktop'
const version = await resolveVersion(process.argv[2])
const names = assetNames(version)
const ymlPath = join(DIST_DIR, 'latest-mac.yml')
let yml = await readFile(ymlPath, 'utf8')
const parsed = parseLatestMacYml(yml)

// The build config decides the architecture, so check the app that was really packaged.
// Missing native code fails here too: without the plug-in the Dock drops the chosen
// icon on quit, and without the addon Finder keeps the default one.
const app = join(DIST_DIR, 'mac-arm64', 'Skills Desktop.app')
for (const executable of [
  'MacOS/Skills Desktop',
  'PlugIns/AppIcon.docktileplugin/Contents/MacOS/AppIconDockTile',
  'Resources/app-icon-finder.node',
]) {
  const { stdout: architectures } = await execFileAsync('lipo', [
    '-archs',
    join(app, 'Contents', executable),
  ])
  if (architectures.trim() !== 'arm64')
    throw new Error(
      `${executable}: expected arm64, found: ${architectures.trim()}`,
    )
}
// Exits with an error when any nested code is unsigned or was changed later.
await execFileAsync('codesign', ['--verify', '--deep', '--strict', app])

// Prove the hash method on the untouched ZIP before trusting it for the DMG rewrite.
const builtZip = join(
  DIST_DIR,
  names.zip.replace('Skills-Desktop', 'Skills Desktop'),
)
const zipEntry = parsed.files.find((file) => file.url === names.zip)
if (zipEntry?.sha512 !== sha512Base64(await readFile(builtZip)))
  throw new Error(`${names.zip}: yml sha512 does not match the built ZIP`)
await copyFile(builtZip, join(DIST_DIR, names.zip))

const dmg = join(DIST_DIR, names.dmg)
if (!(await isStapled(dmg))) {
  await execFileAsync('xcrun', [
    'notarytool',
    'submit',
    dmg,
    '--keychain-profile',
    keychainProfile,
    '--wait',
  ])
  await execFileAsync('xcrun', ['stapler', 'staple', dmg])
  if (!(await isStapled(dmg)))
    throw new Error(`${names.dmg}: staple did not validate`)
}

const dmgBytes = await readFile(dmg)
const dmgEntry = parsed.files.find((file) => file.url === names.dmg)
if (!dmgEntry) throw new Error(`${names.dmg} missing from latest-mac.yml`)
// The hash is unique in the yml, so it marks the DMG's own two lines.
const staleLines = `sha512: ${dmgEntry.sha512}\n    size: ${dmgEntry.size}`
if (!yml.includes(staleLines))
  throw new Error(`${names.dmg}: unexpected layout in latest-mac.yml`)
yml = yml.replace(
  staleLines,
  `sha512: ${sha512Base64(dmgBytes)}\n    size: ${dmgBytes.length}`,
)
// Temp file + rename so an interrupted run never leaves a truncated manifest.
await writeFile(`${ymlPath}.tmp`, yml)
await rename(`${ymlPath}.tmp`, ymlPath)

console.log(`✅ v${version} assets ready in ${DIST_DIR}:`)
for (const asset of ['latest-mac.yml', names.zip, names.dmg]) {
  console.log(`  ${asset}`)
}
