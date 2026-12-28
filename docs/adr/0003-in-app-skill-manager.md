# Replace the skills CLI subprocess with an in-app skill manager

**Partly superseded 2026-12-28** by
[ADR 0004](0004-the-app-does-not-download-skills.md): the app no longer installs,
updates or searches skills. Removal, the lock file rules and lock recovery below
still hold.

Marketplace installs silently failed for any user whose `npx` was not on the
GUI-inherited PATH (Finder-launched macOS apps get only
`/usr/bin:/bin:/usr/sbin:/sbin`). Even a perfect PATH fallback list cannot fix
this class of failure: any user without Node.js at all gets nothing, and no
enumerated list can cover every version manager. The app was a shell around a
CLI it could not guarantee exists, and its tests mocked the shell-out, so the
failure shipped green.

We port the skills CLI's install/remove/update/search behavior into the main
process as a deep module, the **skill manager** (`skillManager`), and delete
the subprocess delegation. The module's interface is small: `install`,
`remove`, `update`, `search`, progress events, and structured per-item results.
Everything else — source parsing, tarball fetching, skill discovery, lock IO,
symlink layout, hashing — sits behind the seam as implementation.

## Considered options

**Keep the CLI subprocess, expand PATH fallbacks.** Rejected. Whack-a-mole over
unknowable user environments; users without Node at all are unservable; the
spawn boundary is exactly what made failures silent and untestable.

**Bundle the CLI and run it with `ELECTRON_RUN_AS_NODE`.** Rejected. Removes
the Node dependency but keeps the wrong architecture: progress parsing over
ANSI stdout, exit-code-0-on-partial-failure semantics, no cancellation better
than SIGTERM, and an upstream bundle whose interactive/telemetry code we still
ship. The CLI's own failure semantics ("log per-item failure, exit 0") are
wrong for a UI.

**Shell out to git for cloning.** Rejected. `/usr/bin/git` needs Xcode CLT;
same environment-dependency class, smaller probability. GitHub serves any ref
as a tarball over HTTPS (`codeload.github.com`), extractable in pure
TypeScript, so the fetch path needs no external binary at all. Initial scope:
GitHub sources (`owner/repo` shorthand, github.com URLs incl. `/tree/`).
GitLab/SSH/private/well-known/download/notion sources are out of scope — the
manager reports them as unsupported instead of silently misbehaving.

## Decision details

- **Fetch**: resolve default branch via `api.github.com/repos/<o>/<r>` when
  needed, download `codeload.github.com/<o>/<r>/tar.gz/<ref>` into memory with
  a size cap, extract with a pure-JS tar reader. No git, no gh, no ssh.
- **Lock file**: keep the CLI's version-3 schema and location
  (`$XDG_STATE_HOME/skills/.skill-lock.json` else `~/.agents/.skill-lock.json`)
  so users can still use `npx skills` interchangeably. Writes become atomic
  (write temp + fsync + rename) — backward compatible, and removes the
  truncation-corruption mode the CLI's plain `writeFile` has.
- **Hashing**: `computeSkillFolderHash` replicated byte-exact (sha256 over
  path+content concatenations, posix paths, localeCompare sort, excluding
  `.git`/`node_modules`). New installs always store the content hash. Update
  compares dual-mode for lock compat: 40-hex stored hash compares against the
  folder's git tree SHA from the GitHub API; 64-hex compares content hash.
  Because those compatibility hashes are not an unambiguous manifest of the
  post-copy installation, new installs also record `canonicalCopyHash`, a
  length-delimited digest of the actual canonical tree (including modes,
  dependency noise, and macOS resource-fork bytes). Replacement trusts that
  digest; locks without it fail closed rather than risking local bytes.
- **Discovery**: replicate the CLI's rules — root SKILL.md short-circuit,
  priority container dirs, depth limits, skip dirs, frontmatter name+description
  validation, `sanitizeName` folder derivation.
- **Layout**: canonical `~/.agents/skills/<sanitized>` copy (wipe-and-recopy,
  excluding `.git`, `__pycache__`, `__pypackages__`, `metadata.json`), relative
  symlinks into non-universal agents, universal agents need none. A real file or
  folder in a picked agent's slot stops that skill's install before the first
  write. The CLI deletes it instead, but it can be the user's only copy and the
  app has no way to bring it back. Folders installs no longer write to (a
  universal agent's own folder, plus `FORMER_AGENT_DIRS`) are only read: an
  update names old copies there and still updates the shared one, and removal
  unlinks only symlinks that name the removed skill. Mutating
  replacement is staged in a private sibling first. The displaced canonical
  tree is moved into the hidden same-volume backup directory `~/.agents/skills/.skill-backups/`
  and verified while the canonical pathname is absent; update placements reuse
  correct symlinks but never delete real occupants or incorrect symlinks. A
  successful automatic update retains that backup rather than unlinking it:
  an already-open editor can still write to the old inode after verification,
  and user bytes are more important than reclaiming a small directory. Failed
  replacement restores the old tree when the pathname is still free and
  preserves both the occupant and the backup when it is not.
- **Dropped**: telemetry (`skills.sh/tele/*`), the security-audit lookup,
  interactive prompts, agent auto-detection, the find-skills upsell, eve/
  promptscript special-casing, project scope (the app is global-only),
  `experimental_sync`, `use`.
- **Update outcome semantics**: update results are per-lock-key statuses.
  `updated` means the mutation completed for that skill; `current` means the
  upstream content already matches the lock; `update-available` is emitted only
  by an explicit dry-run check and means a later mutation should be offered;
  `skipped` and `missing-upstream` are informational non-fatal states for
  entries the manager cannot safely or correctly update automatically;
  `failed` is an error and makes the run-level `success` false. A dry run
  resolves upstream and compares hashes but must not write canonical files,
  agent entries, or the lock; it therefore bypasses the lock-write mutex whose
  torn-lock recovery may itself write. Before any replacement, both check and
  mutation verify the canonical copy against `canonicalCopyHash` (or fail
  closed for older locks without that unambiguous baseline) and skip the skill
  when local drift cannot be ruled out, because wiping it would erase edits
  made through agent symlinks. The subsequent mutation re-checks
  upstream and is the authoritative write. Its final lock commit must still
  find the same well-formed row, source identity, path, and baseline hashes it
  resolved before replacement. Update commits then treat canonical replacement
  as the point of no rollback: there is no distributed filesystem transaction,
  so strict lock publication rolls the selected row forward to the tree truth
  instead of rolling canonical bytes back after publication has begun. The live
  lock is moved aside and the vacant pathname is claimed with an exclusive hard
  link, never renaming over a concurrent occupant. The proposal is also written
  to a separately fsynced independent inode before vacancy, so an in-place tear
  through a live hardlink cannot destroy the only recovery copy.
  Publication/recovery merge valid live, displaced, and preserved occupant lock
  generations against the independently prepared proposal as a three-way baseline:
  unrelated rows survive, a generation wins an unrelated row only when it differs
  from that prepared baseline, the newest differing present value wins, and the
  updated row is forced to the exact tree-consistent value. A missing unrelated
  row is not deletion evidence during recovery because a stale external save
  cannot be distinguished from an explicit removal; publication favors preserving
  rows and never uses the update transaction to garbage-collect them. The deliberate consequence: a skill deleted outside the
  app (for example with the upstream CLI) keeps its lock row, because absence is
  never treated as deletion evidence. The row is not resurrected as installed
  state either — when the canonical installation is gone the updater reports the
  row as skipped rather than reinstalling or garbage-collecting it, so the user
  (not a stale external save) decides whether the entry is removed. CONTEXT.md
  defines this lingering record as a stale lock entry. This prevents the
  updater's own fast-path hardlink from reversing a completed pre-vacancy edit to
  an unrelated row. A same-row lock-only divergence therefore cannot remain
  authoritative after canonical replacement; its bytes are preserved in an
  occupant sidecar even though the row itself is rolled forward. Invalid or
  unreadable occupants are never silently erased. A versioned durable publication
  journal records the displaced path, publication temp, independent proposal,
  exact row, canonical directory, and every occupant pathname before that occupant
  is moved aside, so a failed replacement link cannot make a tracked generation
  drop out of the next retry. The canonical directory is not trusted as freeform
  journal data: it must be the canonical path derived from the row key and its
  root must be a real directory. Recovery verifies the canonical tree hash before
  exposing, publishing, or retiring the transaction; after the hash walk it
  re-reads every generation, reconciles torn checkpoints before the final
  decision, reclassifies the live occupant and merged document, fsyncs the
  accepted live file, verifies that the same inode and bytes survive that flush,
  and only then retires the journal. Strict canonical replacement flushes every
  staged file before its parent directory and flushes the directories affected by
  backup and canonical renames before that journal can retire, because the lock
  and source tree may reside on independently durable volumes. Journal removal is
  confirmed and parent-flushed before the independent proposal is deleted or a
  pre-vacancy error becomes rollback-eligible; uncertain removal retains tree,
  journal, and proposal as inconclusive recovery state. Prepared-proposal
  collisions fail before vacancy with the exact observed lock bytes attached for
  the batch checkpoint, while collisions first introduced by another generation
  leave the transaction unresolved. Post-vacancy I/O failure is
  inconclusive rather than a rollback trigger, and the outer batch torn-lock guard
  defers to the journal instead of restoring a stale snapshot. The serialized
  mutation mutex reconciles publication recovery before taking its checkpoint, so
  a batch snapshot can never predate the roll-forward committed by that same
  mutation. Removal likewise resolves recovery before deleting any canonical
  tree the journal needs for verification, and source-backed Trash deletion is
  serialized through the same mutation boundary before links or source bytes are
  touched. When recovery completes inside a later row's mutation reader, its exact
  committed bytes advance the outer batch checkpoint unless a subsequent row
  commit supersedes them. Journal read, reconciliation,
  missing-proposal, canonical-mismatch, and pre-vacancy flush failures fail
  closed. Commit-time canonical-name uniqueness is rechecked against merged
  generations, including empty raw keys; a post-vacancy collision retains the
  tree, journal, and occupant bytes as unresolved ambiguity. Batch lock recovery
  advances its known-good snapshot after each committed row using the exact
  serialized bytes accepted by the atomic writer, so even a tear before
  checkpointing cannot rewind earlier rows into inconsistent canonical/lock
  pairs. `.recovering` is also advanced to the exact newer live or moved-occupant
  bytes before retirement, making a failed checkpoint unlink safe to replay rather
  than a resurrection of rows already removed. Torn occupant pathnames are also
  written to durable metadata before their move, so a transient sidecar read
  failure cannot make retry forget the exact inode it must reclassify. Entries are
  bound to the checkpoint inode and timestamps that recorded them; a replacement checkpoint,
  inode reuse, or later incident cannot replay stale occupants and resurrect rows removed after
  that earlier incident. The initially absent first-install state is represented
  by a valid empty checkpoint before its torn occupant moves, so that branch uses
  the same durable occupant tracking rather than an untracked sidecar. Read-only
  publication evaluation uses a bounded byte-for-byte stable observation across
  live, journal, proposal, displaced, occupant, torn, and canonical-hash inputs;
  any mid-evaluation change retries rather than returning an empty or stale
  transaction boundary. Its torn fallback shares the write-side checkpoint-bound
  occupant selector, including when invalid bytes still occupy the live path, and
  unreadable evidence fails closed. Update-mode
  verification requires every agent entry to remain a physically resolvable
  correct symlink rather than merely existing as an `lstat` object. Update
  cancellation is scoped separately from install cancellation, and update
  progress carries a caller-supplied operation id so concurrent
  checks/applies cannot repaint the wrong UI.
- **A removal ends an open lock repair** (added 2026-12-28): a repair keeps its
  `.recovering` copy while a file it moved aside could still be completed by a
  slow writer. Merging that copy again after a removal brought the removed row
  back, because a merge cannot express a deletion. By the time the app publishes
  a removal, the live lock holds every row of the repair. The app therefore
  replaces the copy with the new lock, publishes that lock, and then deletes the
  copy. A stop before the publication leaves the row in the live lock: the
  removal just did not happen, and only the list of moved-aside files is
  forgotten. The cost: an `npx skills` that is
  still writing into the moved-aside file at that moment loses its rows. Its
  skill folders stay, and the next `npx skills` run records them again. File
  times are not used to decide that a writer is gone, because a suspended
  process can continue later.
- **An interrupted v0.37.0 update whose skill folder is gone** (added
  2026-12-28): recovery finishes the journal without forcing its row, so the row
  is merged like every other row, possibly in the version from before the update,
  and shows up as a stale record. That also happens when `npx skills` had removed
  the skill: a merge cannot tell that from a lost row, and pruning the stale
  record ends it. When the whole
  `~/.agents/skills` folder is missing, for example on a volume that is not
  mounted, recovery waits.
- **Failure semantics**: per-item structured results `{success, error}`. A
  mutation either leaves the expected filesystem state or reports failure;
  install verifies its own writes before reporting success.

## Consequences

The app's core operations become testable end-to-end in-process: unit and
integration tests run the real manager against a real filesystem in an
isolated HOME, with a local fixture tarball server instead of the network.
E2E tests operate on the real filesystem with throwaway skills. The final QA
gate is a pattern matrix (add/remove/copy/update/rename/out-of-band edits)
executed a thousand times, asserting displayed state equals filesystem truth
after every operation.

The app no longer inherits upstream CLI features automatically; porting a new
source type is deliberate work. The blob-install fast path and tree-API
shortcuts are skipped: correctness first, bandwidth optimization later if
measurement says so.
