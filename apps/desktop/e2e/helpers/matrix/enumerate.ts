/**
 * QA matrix pattern enumeration — the dimension tables, satisfiability
 * preconditions, and stable pattern IDs mandated by ADR-0003 ("a pattern
 * matrix ... executed a thousand times, asserting displayed state equals
 * filesystem truth after every operation").
 *
 * Triggered when `spec-matrix/matrix.e2e.ts` loads, which then applies
 * `MATRIX_LIST`, `MATRIX_PATTERN` and `MATRIX_FAMILY`; nothing here touches the
 * filesystem or launches Electron — it is a pure enumeration so `MATRIX_LIST=1`
 * runs without booting the app.
 *
 * Design decisions absorbed from the eng outside review:
 * - The 1000 floor counts EXECUTIONS, not distinct behaviors (ADR wording).
 *   Unique satisfiable cases and executed steps are reported separately.
 * - Every operation carries explicit preconditions; unsatisfiable
 *   combinations are never emitted (e.g. `rename` requires a populated
 *   source — an empty source has no canonical skill to rename).
 * - IDs are stable, readable, and copy-pasteable into `MATRIX_PATTERN=<id>`.
 */

/** App-driven operations — executed through production renderer actions. */
export const APP_OPS = ['remove'] as const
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
  'agent-local-folder',
] as const
export type DriftState = (typeof DRIFT_STATES)[number]

export const POPULATIONS = ['empty', 'seeded'] as const
export type Population = (typeof POPULATIONS)[number]

/** One fully-specified matrix coordinate. */
export interface MatrixPattern {
  /** Stable readable ID, e.g. `remove/single/universal/stale-lock-entry/seeded`. */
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
  // Operations that act on an existing canonical skill need one to exist.
  const needsCanonical =
    operation === 'remove' ||
    operation === 'rename-skill' ||
    operation === 'copy-skill' ||
    operation === 'edit-content'
  if (needsCanonical && population === 'empty') return false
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
  // Scope is meaningful for mutations on agent slots and for remove;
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
 * the plan repeats them with distinct seeds. Each round starts with `remove`,
 * the only operation that runs app code instead of a plain filesystem change,
 * so a partial last round always includes it. Patterns with an empty population
 * run once: the seed changes nothing there, so a repetition would be the same
 * run again. Every repetition is reported separately.
 *
 * @param patterns - Unique patterns from {@link enumerateMatrixPatterns}.
 * @returns execution entries — pattern plus variant index (0 = base).
 * @example
 * buildExecutionPlan(enumerateMatrixPatterns()).length // => 1000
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
  // Fill the floor with seeded variants: `remove` first, then the filesystem
  // mutations in table order.
  const seeded = patterns.filter((pattern) => pattern.population === 'seeded')
  const removeFirst = [
    ...seeded.filter((pattern) => pattern.operation === 'remove'),
    ...seeded.filter((pattern) => pattern.operation !== 'remove'),
  ]
  let variantRound = 1
  while (plan.length < EXECUTION_FLOOR) {
    for (const pattern of removeFirst) {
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
