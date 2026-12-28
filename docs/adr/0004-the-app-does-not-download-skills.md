# The app does not download skills

In December 2026 attackers listed about 10,000 malicious skills on skills.sh and
inflated their install counts, so the harmful listings rose in its ranking. The
skills.sh security audits still showed passes hours after malware was added
([JFrog](https://research.jfrog.com/post/leaderboardcoup-skills-sh-campaign-windows-infostealer/),
[Vercel](https://vercel.com/kb/bulletin/security-bulletin-malicious-agent-skills-listed-on-skills-sh)).

This app showed that ranking, searched that registry, previewed its pages, and
downloaded skills into folders that AI agents read. An installed skill is text an
agent follows, often with shell access. The app had no way to tell a harmful
skill from a safe one, and its ranking pointed users at the harmful ones.

We removed the ranking, search, preview, install and update features. The app
only manages skills that are already on the Mac: it scans, previews, bookmarks,
copies, unlinks, deletes and restores them. This supersedes the install, update
and search parts of [ADR 0003](0003-in-app-skill-manager.md). Removal and the
skill lock from that ADR stay.

## Considered options

**Keep install, drop the ranking and search.** Rejected. Pasting a repository
still puts unreviewed text in every agent, and the app would keep the download,
unpack and lock publication code that only install and update need.

**Keep install behind a warning.** Rejected. The user has no more facts than the
app has, so the warning moves the risk and does not lower it.

**Keep updates for installed skills only.** Rejected. An update replaces reviewed
text with whatever the repository holds now, and a repository can be taken over
after the first install.

## Decision details

- **Allowed connections.** Main, preload and shared code may use the network in
  two places: `updater.ts` (app updates from GitHub Releases, through
  electron-updater) and `services/backgroundsRemote.ts` (Unsplash backgrounds).
  In development only, `utils/installDevelopmentDevToolsExtensions.ts` also
  downloads React and Redux DevTools; a packaged app never does. Links the user
  clicks open in the browser. A new connection needs a change to this ADR.
- **Lint guard.** `outboundRequestRules` in `apps/desktop/eslint.config.mjs`
  rejects `fetch`, Node's network modules, Electron's `net`, `child_process` and
  the update and extension clients outside the exempt files. It also rejects the
  ways around an import rule, such as an import whose name is not a plain string.
  A download or a `npx skills` call in new code fails lint. The rule reads the
  app's own code, not its dependencies.
- **Runtime check.** `apps/desktop/e2e/spec/outbound-requests.e2e.ts` drives the
  main window with a recorder loaded before the app and expects no outbound
  request and no child process.
- **The skill lock.** The app still reads it, removes rows from it and finishes
  or undoes a lock write that v0.37.0 left half done. It never adds a row.
- **Earlier copies.** Updates in v0.37.0 kept the replaced folder in
  `~/.agents/skills/.skill-backups/`. The app never deletes that folder.

## Consequences

Users install and update skills with a tool they choose and then refresh the
app. The app no longer says when an installed skill has a newer version.

Bookmarks keep the repository link, so a user can still open the source of a
skill they removed. A bookmark that pointed at a skills.sh page now points at the
GitHub repository.
