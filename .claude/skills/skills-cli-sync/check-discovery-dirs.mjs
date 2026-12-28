#!/usr/bin/env node
// Drift gate for the skills-cli-sync skill: asserts AGENT_PROJECT_SKILL_DIRS in
// skillManager/discover.ts lists the same folders the upstream CLI searches in a
// repository. A missing folder hides skills from install without any error.
// Usage: node check-discovery-dirs.mjs /tmp/agents.ts
// The argument is upstream's src/agents/definitions.ts at the synced version. It
// is read as text and never run. Exits non-zero on any drift.
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// This file lives at <repo>/.claude/skills/skills-cli-sync/ — root is three up.
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const DISCOVER_PATH = `${ROOT}/apps/desktop/src/main/services/skillManager/discover.ts`

/** Every single-quoted string in a piece of source text. */
const quotedStrings = (text) =>
  [...text.matchAll(/'([^']+)'/g)].map((match) => match[1])

/**
 * Rebuilds upstream's AGENT_PROJECT_SKILL_DIRS: each agent's `skillsDir` plus its
 * `legacySkillsDirs`, without the root `skills` folder, which discovery always
 * searches on its own.
 */
function readUpstreamDirs(definitionsPath) {
  const source = readFileSync(definitionsPath, 'utf-8')
  const current = [...source.matchAll(/\bskillsDir:\s*'([^']+)'/g)].map(
    (match) => match[1],
  )
  const legacy = [
    ...source.matchAll(/\blegacySkillsDirs:\s*\[([^\]]*)\]/g),
  ].flatMap((match) => quotedStrings(match[1]))
  if (current.length === 0 || legacy.length === 0) {
    throw new Error(
      `No skillsDir or legacySkillsDirs found in ${definitionsPath}; upstream may have changed its format.`,
    )
  }
  return new Set([...current, ...legacy].filter((dir) => dir !== 'skills'))
}

/** Reads the app's hand-copied list out of discover.ts. */
function readAppDirs() {
  const source = readFileSync(DISCOVER_PATH, 'utf-8')
  const list = source.match(
    /const AGENT_PROJECT_SKILL_DIRS = \[([\s\S]*?)\] as const/,
  )
  if (!list) throw new Error('Could not locate AGENT_PROJECT_SKILL_DIRS')
  return new Set(quotedStrings(list[1]))
}

const definitionsPath = process.argv[2]
if (!definitionsPath) {
  console.error(
    'Usage: node check-discovery-dirs.mjs <upstream definitions.ts>',
  )
  process.exit(2)
}
const upstreamDirs = readUpstreamDirs(definitionsPath)
const appDirs = readAppDirs()
const missing = [...upstreamDirs].filter((dir) => !appDirs.has(dir)).sort()
const extra = [...appDirs].filter((dir) => !upstreamDirs.has(dir)).sort()

console.log(
  `upstream folders: ${upstreamDirs.size}, app folders: ${appDirs.size}`,
)
for (const dir of missing) console.log(`❌ MISSING in discover.ts: ${dir}`)
for (const dir of extra) console.log(`❌ NOT UPSTREAM any more: ${dir}`)
if (missing.length > 0 || extra.length > 0) process.exit(1)
console.log('✅ Discovery folders match upstream.')
