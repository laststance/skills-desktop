/**
 * Compiles and signs the two small pieces of native code behind the app icon:
 * the Dock plug-in, and the addon that sets the icon Finder shows. `pnpm build:mac`
 * runs it before electron-builder, which copies the results into the app. The E2E
 * test of the addon runs it with `--unsigned`, which needs no certificate.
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

import { include_dir as nodeApiHeaders } from 'node-api-headers'

const run = promisify(execFile)
const native = join(dirname(fileURLToPath(import.meta.url)), '../native')

const dockTile = join(native, 'app-icon-dock-tile')
const plugin = join(dockTile, 'build/AppIcon.docktileplugin')
const contents = join(plugin, 'Contents')

const finder = join(native, 'app-icon-finder')
const addon = join(finder, 'build/app-icon-finder.node')

/** Compiles one Objective-C file into a bundle that macOS or Node can load. */
const compile = (source, output, ...flags) =>
  run('xcrun', [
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
    ...flags,
    source,
    '-o',
    output,
  ])

// A file from an older build must not end up in the signed app.
await rm(join(dockTile, 'build'), { recursive: true, force: true })
await rm(join(finder, 'build'), { recursive: true, force: true })
await mkdir(join(contents, 'MacOS'), { recursive: true })
await mkdir(dirname(addon), { recursive: true })
await copyFile(join(dockTile, 'Info.plist'), join(contents, 'Info.plist'))

await Promise.all([
  compile(
    join(dockTile, 'AppIconDockTile.m'),
    join(contents, 'MacOS/AppIconDockTile'),
  ),
  compile(
    join(finder, 'AppIconFinder.m'),
    addon,
    `-I${nodeApiHeaders}`,
    // The Node-API functions are part of Electron, so the linker finds them only
    // when the app loads the addon.
    '-undefined',
    'dynamic_lookup',
  ),
])

if (!process.argv.includes('--unsigned')) await sign(plugin, addon)

/** Signs with the certificate of the release, or for this Mac only without one. */
async function sign(...files) {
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
    ...files,
  ])
  console.log(`Built ${files.join(' and ')}, signed with ${identity}`)
}
