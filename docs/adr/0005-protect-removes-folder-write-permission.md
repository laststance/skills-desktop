# Protect removes the write permission of folders

Protect used to be a list of names in the window's `localStorage`. It blocked a few
buttons of this app and changed nothing on the disk, so `rm -rf`, an AI agent or
Finder could delete a "protected" skill. A skill the user wrote exists nowhere else.

Protect now does two things to a Local skill:

- It takes the write bits (`mode & ~0o222`) from every real folder of the skill. A
  file can only be deleted, added or renamed by someone who can write in its folder,
  so nothing in it can be deleted, inside or outside the app, also while the app is
  closed. The files keep their modes, so an editor can still save them.
- It keeps backups in `<userData>/protected-skills/`: the first version and the 5
  newest different ones. An existing file can still be overwritten, and a program
  that changes the permissions first can still delete the folder. The backups cover
  both.

The disk decides the state. The app reads the permissions and the backups on every
check and shows `Protected`, `Needs repair` or `Missing`. It keeps no list of
unfinished steps: an action that was cut off can run again from the start.

## Considered options

**An ACL that denies deletion, or the `uchg` flag behind Finder's `Locked` box.**
Rejected. Both stop deletion, but Claude Code's Edit fails on such a file, and Node
sets neither without a child process, which [ADR 0004](0004-the-app-does-not-download-skills.md)
rules out.

**A file watcher that puts deleted files back.** Rejected. It works only while the
app runs, and the accident is likely while it does not.

**Only backups, no permissions.** Rejected. The user would find the skill gone and
have to notice it. Refusing the deletion keeps the agent links and the unsaved edits.

**Only permissions, no backups.** Rejected. An AI agent can overwrite a file it may
not delete.

## Decision details

- **Which skills.** Local ones: a real folder with its own `SKILL.md` and no recorded
  repository. A downloaded skill can be downloaded again. Folders with a `.git`
  inside are refused, because Git must write there, and so are folders over 10 MB,
  because every version is a full copy.
- **What it does not stop.** `sudo`, a program that changes the folder permissions
  first, and moving the whole skills folder away. Moving a folder needs write
  permission on that folder only, not on the ones inside it. After such a move the
  skill shows as `Missing`, and Restore brings it back.
- **Editing.** Claude Code, Vim, Neovim, VS Code and Cursor save into a protected
  skill. Tools that replace a file, such as `sed -i` and `perl -pi`, need to create one
  and fail; the file stays as it was. To add, rename or remove a file, unprotect the
  skill first.
- **Identity.** A record finds its folder by real parent path, inode and birth time, so
  a rename or a reboot does not lose it. The device number is left out, because macOS
  can give a volume another one after a reboot. A new Mac or Time Machine gives every
  folder a new inode. So a folder at the recorded place is taken for the same one when
  it holds a saved version, or when it has no write bits and shares a file with the
  newest version.
- **Agent links.** A recorded link that is gone stays in the record, and Restore brings
  it back. This app refuses to unlink a protected skill, so another program took it.
  `npx skills remove` deletes the links first and fails on the folder afterwards.
- **Guards in the app.** `assertNotProtected` and `findProtectedPaths` guard every
  channel that deletes or unlinks. `skills.protectionGuard.integration.test.ts` lists all
  of them and fails when a new `skills:` channel is not in its lists. The main process no
  longer takes the protected paths from the window. Doubt never allows a delete: a record
  that cannot be read stops it, and while a record is damaged, every folder without write
  bits is guarded.
- **Access control lists.** macOS can allow through an ACL what the mode forbids. Protect
  refuses a folder that is still writable, such as one with `Read & Write` for the user in
  Finder. Node cannot read an ACL, so one that allows deletion and nothing else goes
  unseen.
- **One queue.** Checks, actions and guarded deletes run one at a time in
  `runInProtectionQueue`. It is always entered before `runLockWrite`, never after.

## Consequences

A user who removes the app keeps folders without write bits. The README says how to get
them back. A copy that another program makes of a protected skill has no write bits
either; Copy to Agents in this app gives the copy its normal modes.

Finder does not refuse. It asks for the user's password before `Move to Trash` (tested on
macOS 26.5.2), so a protected skill cannot go there by a slip of the keys.

Backups live on the same Mac. They cover deletion and overwriting, not a lost Mac.
