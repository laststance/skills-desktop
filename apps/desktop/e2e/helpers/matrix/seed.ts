/**
 * Fixture-HOME seeding for the QA matrix: private-copy home builder plus the
 * sixteen drift-state installers enumerated in `enumerate.ts`.
 *
 * Triggered once per pattern execution before the app observes anything.
 * The eng review's hardlink-trap finding (ENG-3) drives the cardinal rule:
 * every byte seeded here is a private writable copy — never `cp -al`, never
 * a hardlink, never a symlink into shared fixture assets — because patterns
 * mutate SKILL.md in place and chmod entries, and shared inodes would leak
 * those mutations into sibling workers.
 */

import { mkdir, rm, symlink, writeFile, chmod } from 'node:fs/promises'
import { join } from 'node:path'

import type { DriftState, MatrixPattern, Population, Scope } from './enumerate'

/** Canonical universal source inside every fixture HOME. */
export const SOURCE_REL = '.agents/skills'

/** App trash inside every fixture HOME, where a delete waits for Undo. */
export const TRASH_REL = '.agents/.trash'

/** Skill lock inside every fixture HOME. */
export const LOCK_REL = '.agents/.skill-lock.json'

/**
 * Representative agents used by the matrix, keyed to UNIVERSAL_AGENT_IDS in
 * constants.ts: codex and cursor ARE universal-source agents; claude-code is
 * NOT, making `.claude` the per-agent scan target. Values are home-relative
 * scanDir prefixes — skills live under `<value>/skills`.
 */
export const MATRIX_AGENTS = {
  universalA: '.codex',
  universalB: '.cursor',
  perAgent: '.claude',
} as const

/** Redux agent ids keyed the same way — display assertions join on these. */
export const MATRIX_AGENT_IDS = {
  universalA: 'codex',
  universalB: 'cursor',
  perAgent: 'claude-code',
} as const

export function skillMdText(name: string, description: string): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`
}

/**
 * Deterministic tiny PRNG (mulberry32) — seeded variants must produce
 * reproducible fixture bytes so a failure replayed by id regenerates the
 * exact same filesystem state.
 *
 * @returns a function yielding floats in [0, 1) in seed order.
 */
export function matrixPrng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Write one canonical skill directory privately into the fixture source.
 *
 * @returns the absolute skill directory path.
 */
export async function seedCanonicalSkill(
  home: string,
  name: string,
  description = `matrix fixture ${name}`,
  seed?: number,
): Promise<string> {
  const dir = join(home, SOURCE_REL, name)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'SKILL.md'), skillMdText(name, description))
  // Seeded variants write 0-3 deterministic auxiliary files so variant
  // executions measure genuinely different filesystem states — without the
  // seed actually being consumed, `#vN` executions were byte-identical
  // re-runs and the execution count overstated diversity (review finding).
  if (seed !== undefined) {
    const rand = matrixPrng(seed)
    const extraCount = Math.floor(rand() * 4)
    for (let i = 0; i < extraCount; i += 1) {
      const fileName = `aux-${Math.floor(rand() * 1000)}.md`
      await writeFile(
        join(dir, fileName),
        `seed ${seed} aux ${i} content-${Math.floor(rand() * 100000)}\n`,
      )
    }
  }
  return dir
}

/** Symlink a canonical skill into an agent slot, creating the agent dir. */
export async function linkSkillIntoAgent(
  home: string,
  agentRel: string,
  skillName: string,
): Promise<string> {
  const agentSkills = join(home, agentRel, 'skills')
  await mkdir(agentSkills, { recursive: true })
  const linkPath = join(agentSkills, skillName)
  await symlink(join(home, SOURCE_REL, skillName), linkPath)
  return linkPath
}

/** Agents participating in a scope — universal spreads to both universal agents. */
export function agentsForScope(scope: Scope): string[] {
  return scope === 'universal'
    ? [MATRIX_AGENTS.universalA, MATRIX_AGENTS.universalB]
    : [MATRIX_AGENTS.perAgent]
}

/**
 * Seed the base population: `empty` creates only the source directory;
 * `seeded` installs canonical skills alpha/beta (plus gamma for multi
 * cardinality) and links them per scope.
 */
export async function seedPopulation(
  home: string,
  population: Population,
  scope: Scope,
  multi: boolean,
  seed?: number,
): Promise<void> {
  await mkdir(join(home, SOURCE_REL), { recursive: true })
  if (population === 'empty') return
  const names = multi ? ['alpha', 'beta', 'gamma'] : ['alpha', 'beta']
  for (const name of names) {
    await seedCanonicalSkill(home, name, undefined, seed)
    for (const agentRel of agentsForScope(scope)) {
      await linkSkillIntoAgent(home, agentRel, name)
    }
  }
  // Seeded fuzz diversity: 0-2 plain background noise skills, always boring
  // valid rows so the oracle contract is unchanged — only the measured
  // reality varies between variants.
  if (seed !== undefined) {
    const rand = matrixPrng(seed ^ 0x9e3779b9)
    const noiseCount = Math.floor(rand() * 3)
    for (let i = 0; i < noiseCount; i += 1) {
      const noiseName = `noise-${Math.floor(rand() * 100000)}`
      await seedCanonicalSkill(home, noiseName, undefined, seed ^ (i + 1))
      for (const agentRel of agentsForScope(scope)) {
        await linkSkillIntoAgent(home, agentRel, noiseName)
      }
    }
  }
}

/**
 * Install one drift state into an already-populated fixture HOME.
 *
 * Each installer is deliberately small and independent — DAMP over DRY per
 * repo testing rules — so a failing pattern names exactly one installer.
 */
export async function installDrift(
  home: string,
  drift: DriftState,
  scope: Scope,
): Promise<void> {
  const source = join(home, SOURCE_REL)
  const [firstAgent] = agentsForScope(scope)
  const agentSkills = join(home, firstAgent, 'skills')
  switch (drift) {
    case 'clean':
      return
    case 'broken-symlink': {
      // A symlink whose target never existed — the classic broken entry.
      await mkdir(agentSkills, { recursive: true })
      await symlink(
        join(source, 'ghost-skill'),
        join(agentSkills, 'ghost-skill'),
      )
      return
    }
    case 'missing-skillmd': {
      // Canonical directory present but SKILL.md removed.
      const dir = await seedCanonicalSkill(home, 'no-skillmd')
      await rm(join(dir, 'SKILL.md'))
      return
    }
    case 'empty-skillmd': {
      const dir = await seedCanonicalSkill(home, 'empty-skillmd')
      await writeFile(join(dir, 'SKILL.md'), '')
      return
    }
    case 'stale-lock-entry': {
      // Lock row naming a skill that no longer exists anywhere.
      await mkdir(join(home, '.agents'), { recursive: true })
      await writeFile(
        join(home, LOCK_REL),
        JSON.stringify({
          version: 3,
          skills: {
            'stale-ghost': {
              source: 'acme/matrix-fixture',
              sourceType: 'github',
              ref: 'main',
            },
          },
        }),
      )
      return
    }
    case 'orphaned-trash-entry': {
      // A deleted skill inside its undo window, as the app leaves it: the folder
      // sits in the app trash and its lock record is still there. No row may
      // show it, and its record must not be called stale while Undo can return it.
      const deletedAt = Date.now()
      const entry = join(home, TRASH_REL, `${deletedAt}-orphaned-aaaaaaaa`)
      await mkdir(join(entry, 'source'), { recursive: true })
      await writeFile(
        join(entry, 'source', 'SKILL.md'),
        skillMdText('orphaned', 'orphaned trash'),
      )
      await writeFile(
        join(entry, 'manifest.json'),
        JSON.stringify({
          schemaVersion: 2,
          kind: 'source-backed',
          deletedAt,
          skillName: 'orphaned',
          sourcePath: join(source, 'orphaned'),
          symlinks: [],
        }),
      )
      await writeFile(
        join(home, LOCK_REL),
        JSON.stringify({
          version: 3,
          skills: {
            orphaned: {
              source: 'acme/matrix-fixture',
              sourceType: 'github',
              ref: 'main',
            },
          },
        }),
      )
      return
    }
    case 'sanitized-name-collision': {
      // Two lock rows whose raw names sanitize to ONE canonical directory
      // (sanitizeName lowercases and hyphenates, so 'My Skill' and 'my-skill'
      // share one tree), so neither row alone owns the folder. The
      // production regression fixture in remove.integration.test.ts
      // ('removes the shared canonical tree once the final colliding owner
      // is removed') encodes exactly this shape. An earlier draft seeded two
      // directories that never compete — coverage theatre, caught in review.
      await seedCanonicalSkill(home, 'my-skill')
      await mkdir(join(home, '.agents'), { recursive: true })
      // Rows carry the fields the skills CLI writes, so the drift tests
      // collision tolerance rather than how the app reads an incomplete row.
      const row = {
        source: 'acme/matrix-fixture',
        sourceType: 'github',
        ref: 'main',
        skillPath: 'skills/my-skill',
        skillFolderHash: 'matrix-collision-hash',
        installedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }
      await writeFile(
        join(home, LOCK_REL),
        JSON.stringify({
          version: 3,
          skills: {
            'My Skill': row,
            'my-skill': { ...row, source: 'acme/other-fixture' },
          },
        }),
      )
      return
    }
    case 'nested-subdir-skill': {
      // Skill living one level deeper inside a wrapper directory.
      const nested = join(source, 'wrapper', 'nested-skill')
      await mkdir(nested, { recursive: true })
      await writeFile(
        join(nested, 'SKILL.md'),
        skillMdText('nested-skill', 'nested'),
      )
      return
    }
    case 'hidden-entries': {
      await writeFile(join(source, '.hidden-file'), 'hidden')
      await mkdir(join(source, '.hidden-dir'), { recursive: true })
      return
    }
    case 'unreadable-perms': {
      const dir = await seedCanonicalSkill(home, 'unreadable')
      await chmod(join(dir, 'SKILL.md'), 0o000)
      return
    }
    case 'cross-generation-lock': {
      // Lock rows written by two different schema generations.
      await mkdir(join(home, '.agents'), { recursive: true })
      await writeFile(
        join(home, LOCK_REL),
        JSON.stringify({
          version: 3,
          skills: {
            alpha: {
              source: 'acme/matrix-fixture',
              sourceType: 'github',
              ref: 'main',
            },
            beta: {
              source: 'acme/other-fixture',
              sourceType: 'github',
              ref: 'v1',
            },
          },
        }),
      )
      return
    }
    case 'canonical-missing-lock': {
      // Lock row present while the canonical directory is absent.
      await mkdir(join(home, '.agents'), { recursive: true })
      await writeFile(
        join(home, LOCK_REL),
        JSON.stringify({
          version: 3,
          skills: {
            'canonical-gone': {
              source: 'acme/matrix-fixture',
              sourceType: 'github',
              ref: 'main',
            },
          },
        }),
      )
      return
    }
    case 'symlink-chain': {
      // Agent slot pointing at another symlink rather than the canonical dir.
      await seedCanonicalSkill(home, 'chain-target')
      await mkdir(agentSkills, { recursive: true })
      const intermediate = join(agentSkills, 'chain-intermediate')
      await symlink(join(source, 'chain-target'), intermediate)
      await symlink(intermediate, join(agentSkills, 'chain-link'))
      return
    }
    case 'case-variant-name': {
      await seedCanonicalSkill(home, 'CaseSkill')
      return
    }
    case 'agent-local-folder': {
      // A real folder in the agent's own skills folder, as **Copy to…** or the
      // user leaves it, next to one that is not a skill.
      const local = join(agentSkills, 'agent-local')
      await mkdir(local, { recursive: true })
      await writeFile(
        join(local, 'SKILL.md'),
        skillMdText('agent-local', 'lives in one agent'),
      )
      await mkdir(join(agentSkills, 'not-a-skill'), { recursive: true })
      return
    }
    case 'foreign-dir': {
      // A directory without any SKILL.md — not a skill at all.
      const foreign = join(source, 'random-folder')
      await mkdir(foreign, { recursive: true })
      await writeFile(join(foreign, 'README.md'), 'not a skill')
      return
    }
  }
}

/**
 * Build the complete private fixture HOME for one pattern execution.
 *
 * @returns nothing — the caller owns the home path lifecycle.
 */
export async function seedMatrixHome(
  home: string,
  pattern: MatrixPattern,
): Promise<void> {
  await rm(home, { recursive: true, force: true })
  await mkdir(home, { recursive: true })
  await seedPopulation(
    home,
    pattern.population,
    pattern.scope,
    pattern.cardinality === 'multi',
    pattern.seed,
  )
  await installDrift(home, pattern.drift, pattern.scope)
}
