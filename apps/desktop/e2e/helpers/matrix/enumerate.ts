/**
 * QA matrix pattern enumeration — the dimension tables, satisfiability
 * preconditions, and stable pattern IDs mandated by ADR-0003 ("a pattern
 * matrix ... executed a thousand times, asserting displayed state equals
 * filesystem truth after every operation").
 *
 * Triggered by the matrix lane CLI (`--list`, `--pattern`, `--family`,
 * `--shard`) and by spec-matrix shards at startup; nothing here touches the
 * filesystem or launches Electron — it is a pure enumeration so `--list`
 * runs without booting the app.
 *
 * Design decisions absorbed from the eng outside review:
 * - The 1000 floor counts EXECUTIONS, not distinct behaviors (ADR wording).
 *   Unique satisfiable cases and executed steps are reported separately.
 * - Every operation carries explicit preconditions; unsatisfiable
 *   combinations are never emitted (e.g. `rename` requires a populated
 *   source — an empty source has no canonical skill to rename).
 * - IDs are stable, readable, and copy-pasteable into `--pattern <id>`.
 */

/** App-driven operations — executed through production renderer actions. */
export const APP_OPS = ['install', 'remove', 'update'] as const
export type AppOp = (typeof APP_OPS)[number]

/** Out-of-band filesystem mutations — the app must display their aftermath correctly. */
export const OOB_MUTATIONS = [
  'copy-skill',
  'rename-skill',
  'edit-content',
  'break-symlink',
  'delete-canonical',
  'inject-foreign',
] as const
export type OobMutation = (typeof OOB_MUTATIONS)[number]

export type Operation = AppOp | OobMutation

export const CARDINALITIES = ['single', 'multi'] as const
export type Cardinality = (typeof CARDINALITIES)[number]

export const SCOPES = ['universal', 'per-agent'] as const
export type Scope = (typeof SCOPES)[number]

/**
 * Pre-existing drift states installed into the fixture HOME before the
 * operation runs. Each name maps to a seed installer in `seed.ts`.
 */
export const DRIFT_STATES = [
  'clean',
  'broken-symlink',
  'missing-skillmd',
  'empty-skillmd',
  'stale-lock-entry',
  'orphaned-trash-entry',
  'sanitized-name-collision',
  'nested-subdir-skill',
  'hidden-entries',
  'unreadable-perms',
  'cross-generation-lock',
  'canonical-missing-lock',
  'symlink-chain',
  'case-variant-name',
  'foreign-dir',
] as const
export type DriftState = (typeof DRIFT_STATES)[number]

export const POPULATIONS = ['empty', 'seeded'] as const
export type Population = (typeof POPULATIONS)[number]

/** One fully-specified matrix coordinate. */
export interface MatrixPattern {
  /** Stable readable ID, e.g. `update/single/universal/stale-lock-entry/seeded`. */
  id: string
  operation: Operation
  cardinality: Cardinality
  scope: Scope
  drift: DriftState
  population: Population
  /** Deterministic seed for any randomized fixture content within the pattern. */
  seed: number
}

/**
 * Whether one operation can meaningfully execute under a coordinate.
 *
 * Triggered during enumeration only; encodes the redundancy findings of the
 * eng review so impossible or fully-equivalent combinations are never
 * emitted rather than emitted-then-skipped.
 *
 * @returns true when the combination exercises a distinct contract.
 */
function isSatisfiable(
  operation: Operation,
  cardinality: Cardinality,
  scope: Scope,
  drift: DriftState,
  population: Population,
): boolean {
  // Mutations that act on an existing canonical skill need one to exist.
  const needsCanonical =
    operation === 'rename-skill' ||
    operation === 'copy-skill' ||
    operation === 'edit-content'
  if (needsCanonical && population === 'empty') return false
  // remove/update need an installed skill — present only in seeded populations,
  // except `install` which creates one and is therefore meaningful in both.
  const needsInstalled = operation === 'remove' || operation === 'update'
  if (needsInstalled && population === 'empty') return false
  // Multi-cardinality on an empty population cannot batch-remove/update.
  if (needsInstalled && cardinality === 'multi' && population === 'empty')
    return false
  // A foreign-dir drift duplicates inject-foreign's own effect — keep only one pairing.
  if (operation === 'inject-foreign' && drift === 'foreign-dir') return false
  // canonical-missing-lock drift is itself a delete-canonical aftermath; pairing
  // it with delete-canonical would make pre- and post-state indistinguishable.
  if (operation === 'delete-canonical' && drift === 'canonical-missing-lock')
    return false
  // break-symlink on broken-symlink drift is a no-op pre-state.
  if (operation === 'break-symlink' && drift === 'broken-symlink') return false
  // break-symlink on an empty population has no link to break — the mutation
  // degenerates to injecting a broken symlink, an end state already covered
  // by the broken-symlink drift, so the combination is redundant by design.
  if (operation === 'break-symlink' && population === 'empty') return false
  // delete-canonical on an empty population has no alpha directory to delete —
  // rm -force no-ops silently and the execution is vacuous (review finding).
  if (operation === 'delete-canonical' && population === 'empty') return false
  // Scope is meaningful for mutations on agent slots and for install/remove;
  // pure canonical-content edits are scope-invariant — keep only universal to halve redundancy.
  if (operation === 'edit-content' && scope === 'per-agent') return false
  return true
}

/**
 * Enumerate every satisfiable matrix pattern in deterministic order.
 *
 * Ordering is stable across runs and machines: dimension tables are iterated
 * in declaration order, so `--shard k/n` partitions are reproducible and a
 * pattern ID always refers to the same coordinate.
 *
 * @returns the full filtered pattern list, one entry per satisfiable coordinate.
 */
export function enumerateMatrixPatterns(): MatrixPattern[] {
  const patterns: MatrixPattern[] = []
  const operations: Operation[] = [...APP_OPS, ...OOB_MUTATIONS]
  for (const operation of operations) {
    for (const cardinality of CARDINALITIES) {
      for (const scope of SCOPES) {
        for (const drift of DRIFT_STATES) {
          for (const population of POPULATIONS) {
            if (
              !isSatisfiable(operation, cardinality, scope, drift, population)
            )
              continue
            const id = `${operation}/${cardinality}/${scope}/${drift}/${population}`
            // Seeds derive from the ID hash, so adding/removing dimensions or
            // reordering tables never reshuffles existing patterns' fixtures.
            let hash = 5381
            for (let i = 0; i < id.length; i++)
              hash = ((hash << 5) + hash + id.charCodeAt(i)) >>> 0
            patterns.push({
              id,
              operation,
              cardinality,
              scope,
              drift,
              population,
              seed: hash % 2 ** 31,
            })
          }
        }
      }
    }
  }
  return patterns
}

/** Total executions including seeded repetitions needed to reach the ADR floor. */
export const EXECUTION_FLOOR = 1000

/**
 * Expand unique patterns into the execution plan.
 *
 * When unique satisfiable patterns fall short of the 1000-execution floor,
 * seeded variants of update/install patterns (the richest behavior surface)
 * repeat with distinct seeds; every repetition is reported separately per
 * the review's green-count semantics.
 *
 * @returns execution entries — pattern plus variant index (0 = base).
 */
export function buildExecutionPlan(
  patterns: MatrixPattern[],
): Array<{ pattern: MatrixPattern; variant: number; executionId: string }> {
  const plan = patterns.map((pattern) => ({
    pattern,
    variant: 0,
    executionId: pattern.id,
  }))
  if (plan.length >= EXECUTION_FLOOR) return plan
  // Fill the floor with seeded variants, cycling richest-first operations.
  const richFirst = [...patterns].sort((a, b) => {
    const rank = (p: MatrixPattern) =>
      p.operation === 'update'
        ? 0
        : p.operation === 'install'
          ? 1
          : p.operation === 'remove'
            ? 2
            : 3
    return rank(a) - rank(b)
  })
  let variantRound = 1
  while (plan.length < EXECUTION_FLOOR) {
    for (const pattern of richFirst) {
      if (plan.length >= EXECUTION_FLOOR) break
      plan.push({
        pattern: { ...pattern, seed: pattern.seed + variantRound * 97 },
        variant: variantRound,
        executionId: `${pattern.id}#v${variantRound}`,
      })
    }
    variantRound += 1
  }
  return plan
}
