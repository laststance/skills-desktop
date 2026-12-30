/**
 * Compiles and signs the Dock plug-in that keeps the chosen app icon in the Dock
 * after the app quits. `pnpm build:mac` runs it before electron-builder, which
 * copies the result into the app.
 *
 * It signs here because electron-builder never signs `Contents/PlugIns`
 * (`MacTargetHelper.js`, `ignore`), and then its own check of the app fails.
 *
 * Needs `clang` from Xcode or from its command line tools.
 */
import { execFile } from 'node:child_process'
import { copyFile, mkdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const source = join(
  dirname(fileURLToPath(import.meta.url)),
  '../native/app-icon-dock-tile',
)
const plugin = join(source, 'build/AppIcon.docktileplugin')
const contents = join(plugin, 'Contents')

// A file from an older build must not end up in the signed app.
await rm(join(source, 'build'), { recursive: true, force: true })
await mkdir(join(contents, 'MacOS'), { recursive: true })
await copyFile(join(source, 'Info.plist'), join(contents, 'Info.plist'))
await run('xcrun', [
  'clang',
  '-fobjc-arc',
  '-Wall',
  '-Werror',
  '-arch',
  'arm64',
  // Same as LSMinimumSystemVersion of the app and of the plug-in.
  '-mmacosx-version-min=13.0',
  '-framework',
  'AppKit',
  '-bundle',
  join(source, 'AppIconDockTile.m'),
  '-o',
  join(contents, 'MacOS/AppIconDockTile'),
])

const { stdout: identities } = await run('security', [
  'find-identity',
  '-v',
  '-p',
  'codesigning',
])
// The fingerprint, because a Mac can hold two certificates with a similar name.
// Without one, `-` signs for this Mac only. electron-builder does both the same way.
const identity =
  /([0-9A-F]{40}) "Developer ID Application:/.exec(identities)?.[1] ?? '-'
// Notarization asks for the hardened runtime and a secure timestamp.
await run('codesign', [
  '--sign',
  identity,
  '--force',
  '--options',
  'runtime',
  '--timestamp',
  plugin,
])
console.log(`Built ${plugin}, signed with ${identity}`)
