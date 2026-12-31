# Skills Desktop

Desktop app for viewing and managing which Skills each AI agent has available.
It manages skills already on the Mac and never downloads them.

The core entities the app displays:

| Entity    | Location                                                | Meaning                                                |
| --------- | ------------------------------------------------------- | ------------------------------------------------------ |
| Skill     | `~/.agents/skills/`, or the folder of one agent         | Folder with a `SKILL.md`                               |
| Agent     | `scanDir` of its entry, for example `~/.claude/skills/` | AI agent, one entry of `AGENT_DEFINITIONS`             |
| Symlink   | Agent → Skill, or `~/.agents/skills/` → Skill           | `valid`, `broken`, `inaccessible` or `missing`         |
| Universal | `~/.agents/skills/`                                     | Folder that every agent in `UNIVERSAL_AGENT_IDS` reads |

The lists are in `apps/desktop/src/shared/constants.ts`. This glossary covers the
vocabulary those entities are not enough to express.

## Language

**Drift**:
Disagreement between what a skill actually is on disk and what some record says
it is. Health is the app's view of drift; a stale lock entry and a broken slot
are two kinds of it.
_Avoid_: inconsistency, desync, corruption

**Orphan**:
A name with nothing left but broken symlinks, in agent folders or in
`~/.agents/skills/` itself. As soon as one agent has a usable skill with that name, it
is no orphan, and what is broken beside it is only a broken symlink. An orphan is not a
skill, so no count of skills includes it.
_Avoid_: broken skill, dead skill, ghost

### Protect

**Local**:
A skill with no recorded repository, so nothing says where to download it again.
The card shows `Local`. While the skill lock cannot be read, the source is
unknown, and unknown is not Local.
_Avoid_: own skill, custom skill, untracked skill

**Protect**:
Making a Local skill undeletable and keeping backups of it. It works on the disk:
the skill's folders lose their write permission, so other programs cannot delete
it either. Its opposite is **Unprotect**, and the state is **Protected**. It has
nothing to do with the skill lock.
_Avoid_: lock, unlock, pin, freeze

**Backup**:
One saved version of a protected skill. The app keeps the first version and the 5
newest different ones. **Restore** puts one back and saves the current files first.
Deleting in the app has its own trash with Undo, which is not a backup.
_Avoid_: snapshot, history, copy

**Needs repair**:
A protected skill whose folder is there, but which could be deleted again or has no
complete backup. **Repair** protects it again.
_Avoid_: broken, unlocked, invalid

**Missing**:
A protected skill whose folder is gone. Its backups and agent links stay until the
user restores it or deletes the backups. A missing symlink slot is another thing: an
agent that never had the skill, or has only a folder without `SKILL.md` under its name.
_Avoid_: deleted, lost, orphan

### App icon

**App icon**:
The icon the user chose in Settings for the Dock, the app switcher, Finder and the
About panel. `Default` is the icon the app ships with; the DMG always shows that one.
_Avoid_: theme, logo, Dock icon

### Skill lock

**Skill lock**:
The record the skills CLI keeps of every skill it installed, and the sole input
to an update run. Distinct from the skills themselves: a skill can exist without
a lock record, and a lock record without a skill.
_Avoid_: lock file, manifest, registry

**Stale lock entry**:
A lock record whose skill no longer exists and cannot be brought back. An update
run reinstalls it, so a stale entry is how a deleted skill comes back. A skill
waiting in the trash does not qualify: it is still restorable, and its record is
still doing its job.
_Avoid_: orphan, ghost, dangling entry

**Untracked skill**:
A skill that exists but has no lock record, because something other than the
skills CLI put it there. Out of scope for the app: it is not the app's to
adopt.
_Avoid_: local skill, manual skill, unmanaged skill

**Prune**:
Removing stale lock entries so the lock and the skills agree. One-directional
by definition: pruning never creates a lock record. Concerns the lock only —
leftover symlinks are a broken slot, and cleaning those is Symlink Health's job.
_Avoid_: sync, reconcile, clean

> **`sync` is reserved for Skills CLI.** The CLI owns `skills sync`
> (discovering skills inside `node_modules`). The app's per-agent missing-link
> recovery is named "Cleanup missing skills"; it never distributes to all agents.
> Neither operation means lock maintenance, so lock work never borrows the word.
