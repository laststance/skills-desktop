/**
 * Points every website download link at a release. Each of the 3 files has one
 * link; `llms.txt` was missed in two past releases, so this script owns the list
 * and fails unless every file has exactly one Apple Silicon link.
 *
 * Run by `/electron-release` after the GitHub release exists (never before, or
 * the live links 404 during the build): `pnpm release:bump-website [version]`.
 */
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { REPO_ROOT, resolveVersion } from './release-common.mjs'

const WEBSITE_DOWNLOAD_FILES = [
  'apps/website/src/components/Hero.tsx',
  'apps/website/src/components/Download.tsx',
  'apps/website/public/llms.txt',
]
const RELEASE_URL =
  /releases\/download\/v\d+\.\d+\.\d+\/skills-desktop-\d+\.\d+\.\d+-(?=(\w+)\.dmg)/g

const version = await resolveVersion(process.argv[2])
const replacement = `releases/download/v${version}/skills-desktop-${version}-`
const sources = await Promise.all(
  WEBSITE_DOWNLOAD_FILES.map(async (relativePath) => {
    const path = join(REPO_ROOT, relativePath)
    const source = await readFile(path, 'utf8')
    const arches = [...source.matchAll(RELEASE_URL)].map(([, arch]) => arch)
    // Checked before any write, so a moved or Intel link leaves every file untouched.
    if (arches.length !== 1 || arches[0] !== 'arm64')
      throw new Error(
        `${relativePath}: expected one arm64 DMG URL, found [${arches.join(', ')}]`,
      )
    return { relativePath, path, source }
  }),
)

for (const { relativePath, path, source } of sources) {
  // Temp file + rename so an interrupted run never leaves a half-written source.
  await writeFile(`${path}.tmp`, source.replaceAll(RELEASE_URL, replacement))
  await rename(`${path}.tmp`, path)
  console.log(`${relativePath} → v${version}`)
}
console.log(`✅ ${sources.length} website download URLs point at v${version}`)
