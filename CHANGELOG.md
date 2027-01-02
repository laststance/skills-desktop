# Changelog

## Unreleased

### Removed

- Remove the Welcome card and the Actions tab from the dashboard. Refresh is in the sidebar. Reset is in Edit mode, where it asks before it replaces your layout. If you put another widget on the Actions tab, the tab and that widget stay. A tab of your own that held only the Welcome card or Quick Actions goes away.
- Remove the Intel build. The app now needs a Mac with Apple Silicon (M1 or later). v0.39.1 stays available as the last version for Intel Macs. The Apple Silicon app is about 17 MB smaller, because it no longer carries Intel image libraries.
- Remove the skill ranking, the Marketplace, and skill install and update. Attackers listed about 10,000 malicious skills on skills.sh and inflated their install counts to rank them higher ([JFrog](https://research.jfrog.com/post/leaderboardcoup-skills-sh-campaign-windows-infostealer/), [Vercel](https://vercel.com/kb/bulletin/security-bulletin-malicious-agent-skills-listed-on-skills-sh)). The app now only manages skills already on your Mac, and it never downloads skills.
- Remove the Trending and What's New widgets and the Discovery dashboard page. Your other widgets and pages stay.
- Remove the "Installed search count" setting. The list header always shows the count.

### Added

- Choose the app icon in Settings → Appearance: the default one or one of 20 new ones. The Dock keeps your icon after you quit the app. If you put Skills Desktop in your Dock with v0.42.1 or earlier, the closed app shows your icon after your next login; to get it at once, remove the app from the Dock and drag it in again from Applications. macOS shows `Dock Tile Extension Added` after the update: that is the part that keeps your icon. In v0.43.0 Finder still kept the default icon.
- Protect now blocks deletion outside this app too. It takes the write permission from the folders of a skill you wrote yourself, so `rm -rf`, an AI agent or `npx skills remove` cannot delete it, also while the app is closed. You can still edit its files. The app keeps backups, the first version and the 5 newest ones, and restores them after a deletion or a bad edit. The shield on the card opens a dialog that explains all of this.
- Skills now fill the width of the window in up to four columns, in List and in Tree. The app picks the number by itself. In Tree, opening a skill makes only its own column longer.
- Hide the panel on the right to give its space to the skills: with the button next to List and Tree, with View > Toggle Inspector (⌃⌘I), or by dragging its edge to the side. While it is hidden, a skill or file opens in a window of its own above the list. The app remembers whether the panel was open and how wide it was.
- Drag the edge of the sidebar to make it wider or narrower, for example to read long agent names. The app remembers the width. Double-click the edge, or use View > Reset Sidebar Width, to go back to the default.
- The edge of the panel on the right shows a line under the pointer and says what it does: drag to resize, double-click to reset. Before, only the pointer changed its shape.
- See exactly what a delete removed. The message after a delete or a bulk unlink has a `View` button that opens a list with the full path of every item, what was kept, and what could not be deleted. You can filter and copy the paths, and undo a skill delete from the list.
- Search in the repository menu. The field above the repositories narrows them by any part of the name, so `sk` finds `laststance/skills`. Ticks that the text hides stay.
- Exclude repositories from the Installed list and search. The repository menu now has Include and Exclude modes and a `Local` row for skills with no recorded repository, and Option-click on a repository name excludes it. When the filter hides what you search for, the empty list says so and offers "Show it".
- See what the skills CLI recorded about your skills, such as their source and dates, without Terminal. The document button on the source folder card opens `.skill-lock.json` with its path and a `Copy` button. The app only shows the file.
- Hover an agent in the sidebar to see how many skills are left in a folder that agent used before.
- Optional Installed Tree view with lazy skill folders, nested file previews, keyboard navigation, shared file discovery and persistent List/Tree preference.

- Skills Desktop is now MIT licensed, with contributing and code-of-conduct guides and an architecture overview for new contributors.
- Report security issues privately through GitHub's vulnerability reporting, linked from the security policy.

### Changed

- Dashboard widgets keep their width when you make the panel on the right narrower or wider. Before, every widget shrank with it, and the name of Symlink Health was cut although the space beside it was empty. Widgets that no longer fit side by side go below each other, and your layout comes back when there is room. Widgets you made as wide as the panel still follow it.
- In the Dashboard's Edit mode, each widget shows the corner that resizes it, and it takes its new size while you pull. Before, the corner was hidden until you pointed at the widget, and nearly invisible in dark themes.
- Right-click a skill card to give the skill to other agents: `Copy…` puts a folder of its own in each agent, `Create symlink…` a link to the same folder. Shift-F10 opens the menu from a button of the card. The `Add` button is gone. It did both jobs under one wrong name, and it took the place of what matters more on a card.
- Protect, Bookmark and the X on a card are larger and easier to see, and the X no longer touches the edge of the card.
- Skill cards are a little shorter and easier to scan: the repository no longer touches the description, and the room above and below is the same. In a narrow list the name gets the whole line.
- Questions name what they are about. Deleting one skill asks `Delete release-notes?` instead of `Delete 1 skill?`, and for several skills the question lists their names. The message afterwards names a single skill too.
- `Cleanup missing skills` says what it does: its button is now `Create 27 symlinks`, not `Cleanup 27 skills`, and it has a link icon instead of an eraser. An agent without skills offers it in the empty list.
- Counts say what they count. Skill Stats says `skills in all folders`, which is why it is larger than the count in the sidebar, and Symlink Health says how many lock records you can prune and how many need attention first.
- Your skills appear about a third sooner after you open the app. On an M4 Max with 137 skills in `~/.agents/skills` it took 0.69 s in v0.43.2 and takes 0.45 s now. The first launch after an update stays slow, because macOS checks the new app first.
- The download is about 15 MB smaller, and the installed app 90 MB. It no longer carries a second, unused copy of the packages that are already built into it.
- Agent Coverage shows the agents you have and puts the others behind one line, `70 not installed`. The dialog for the skill lock gives each reason once instead of once per record.
- The filters above the list look alike and always share one line. The skill type filter says `All types` instead of `All`.
- Settings, dialogs and messages use shorter and plainer words, the same capitals everywhere, and `1 agent` instead of `1 agent(s)`.
- Every message in the corner has a close button at its top right. Before, most had none, and moving the pointer over one to look for it kept it there longer.
- `Lock` and `Unlock` on skill cards are now called `Protect` and `Unprotect`. Protect is offered only for skills with no recorded repository, because the others can be downloaded again. At the first launch the app takes over the skills you had protected and tells you what became of each one.
- Refresh in the sidebar now also looks for lock records of deleted skills, so Symlink Health shows them without a restart.
- A new dashboard has two tabs, Overview and Personal. ⌘2 opens Personal, and Overview has room for one more widget.
- The filter strip above the list and the agent rows in the sidebar are more compact: `Clear` is 28px tall and an agent row 32px, both down from 44px. More agents fit on screen without scrolling.
- Both app windows stay on their own page. A plain link, a script or a dropped file can no longer open another page inside the app.
- Skills already on your Mac stay where they are. Copies that v0.37.0 kept before an update are still in `~/.agents/skills/.skill-backups/`; the app never deletes that folder.
- Bookmark details say when the installed skill comes from another repository or from an unknown one. Bookmarks that opened a skills.sh page now open the GitHub repository.
- The skill list and the dashboard fill the window without a tab bar.
- Refresh desktop, website, and test/build dependencies, including Electron 45, electron-vite 6, Next.js 16.4.2, React 19.3.1, and Happy DOM 21. The renderer-preferences middleware stays on 0.4.0 because 0.4.1 skips retry saves after a failed write (upstream issue filed).
- Markdown preview mode and release-note history now persist through Redux storage middleware, retaining existing preferences while keeping simultaneous window changes in sync.
- Remove all-agent Sync from the source card and Dashboard Quick Actions. Per-agent "Cleanup missing skills" remains available, preserves local folders, and reports its results without conflict replacement.
- The Markdown file preview now remembers your Code/Reading mode across file switches and app restarts instead of always reopening in Code mode.
- A trash entry whose only content is a hand-created directory named `manifest.json` (or `.manual-recovery`) is no longer swept as empty — bookkeeping names count only on regular files.
- Adjust the whole window or each section from 0–100% background opacity while keeping text and icons solid. Settings, menus, notifications, and code previews retain opaque backgrounds.
- Existing opacity preferences migrate automatically and keep their previous transparency levels.
- Select skills in the Installed list without entering a Select mode. Every row has a checkbox, and a list header above the list selects all visible rows, shows how many are selected, and holds Delete or Unlink, Copy to…, and Clear.
- ⌘A selects every visible row the current action can use and Esc clears the selection whenever the Installed list is open. ⌘-click toggles a row, ⇧-click selects a range, and a plain click still opens the Inspector.
- Clicking a card hands the keyboard back to the list, so ⌘A and Esc work right after searching. ⌘A inside the search box now selects the search text.
- The list header says when selected rows are hidden by the search or cannot take the current action, and actions leave those rows alone.
- Source view now has an "Orphan (N)" toggle next to the repository filter whenever orphaned skills exist. Turning it on lists the orphan rows and shows a "marked as orphaned" pill that clears back to source rows.
- Skill-type filters (Orphan, Local, Symlinked, G-Stack, Unique, and the excluded types) now stay selected when switching agents, so auditing the same category across agents no longer reselects it each time. Clicking the source card's "show all" path still clears everything.
- After a Delete or Unlink from the list header, rows that failed stay selected and flash, ready to retry.
- List header tooltips show the keyboard shortcut for their action.
- The Name sort toggle shows A→Z and Z→A icons.
- Settings descriptions, help, status and error text are now 14px instead of 12px, the same size as row labels, so Settings is easier to read. Nested labels like "Image layout" stay the same size and are dimmed, and inline links such as "Adjust opacity" match the sentence around them.

### Fixed

- Create symlink works for a skill that an agent links from a folder outside the skills folders, such as `~/dev/my-skill`, and Unlink removes such a link. Before, both failed with `Path traversal attempt detected`.
- When two agents have different skills under one name, Copy and Create symlink in the view of an agent use the skill of that agent. Before, a symlink could lead to the other one.
- A symlink or copy gets the name of the skill's folder. Before, it got the title from `SKILL.md`, and when that was different the list showed a second skill.
- A copy that breaks off leaves nothing behind, so you can try again. Before, half a skill stayed in the agent and blocked the next try.
- When only some agents get a symlink, the message names the others with the reason. Before, it only said how many worked. When no agent gets one, the dialog stays open and says why.
- In the view of an agent, a protected skill keeps its X, turned off, and says what to do first. Before, the X went away and the bookmark jumped to its place.
- The hint of a button on a card no longer covers the button beside it.
- A right-click while you name a bookmark category no longer opens the menu of the card behind it.
- The Info tab no longer names a symlink that does not exist. It did when you opened a skill and then selected an agent without it.
- The Info tab names a real folder of the selected agent `Local folder`. Before, it said `Symlink`, also when the agent had its own copy of a shared skill.
- A link in `~/.agents/skills` whose folder is gone shows up under `Orphan` and in Symlink Health, and you can remove it there. Before, the app did not show such a link at all, and cleaning an orphan left it behind. The Info tab says where the link leads.
- Every orphan in the list can be cleaned. Before, a folder without `SKILL.md` or a file with the same name in a skills folder stopped the cleanup each time.
- Symlink Health no longer calls a working link broken when the link goes up from inside a linked folder, such as `current/../my-skill`. Before, the cleanup could remove it.
- Skill Stats and Agent Coverage no longer count orphans as skills.
- Skill Stats no longer counts a skill folder of one agent as linked when a dead link has the same name.
- Symlink Health counts only links. Before, a real skill folder of an agent counted as a working link, so the percentage was too high. With no links at all the widget shows `—`.
- Symlink Health no longer lists an agent link that waits for a missing protected skill while another agent has a skill with the same name. Before, every cleanup of that link failed.
- No cleanup offers a link that leads into a missing protected skill, such as a link to a skill in one of its folders. Before, the cleanup could remove the link, and Restore did not bring it back.
- After a partly done cleanup the app says for each link why it stayed. Before, it showed the reason of the first one for all.
- A bookmark still finds its skill when a dead link has the name of the skill. Before, the bookmark said `Not installed`.
- A cleanup removes only links that are directly in a skills folder. Before, a damaged window could send a path that led out of the folder through a linked skill, and the app removed a dead link there.
- Finder and the About panel show the app icon you chose. Before, only the Dock and the app switcher did. The same goes for the Dock of a closed app that you put there with v0.42.1 or earlier: it now shows your icon after your next login.
- The sidebar and the list of an agent show the same number of skills again. A folder of the agent that has the name of a shared skill but holds no `SKILL.md`, such as an empty folder, had a card with the `Local` badge. The app now treats it like a missing skill and leaves the folder alone.
- When a skill cannot be linked or copied to any of the agents you picked, the message names each agent and the reason, for example `Codex: Already exists`.
- In the smallest window, the notice about the skill lock no longer breaks after every word, `Claude Code` is no longer cut in the sidebar, the search hint is whole, and both buttons of Symlink Health are visible. A long path in the Inspector breaks after a slash, not in the middle of a word.
- Text that was too faint is readable in both themes: agents that are not installed, `Local` on a card, and the `linked` note in the dialog that adds a skill to agents.
- The clear button of the search fields has the color of the theme instead of blue.
- The source folder card keeps its left border while an agent is selected.
- After you pick an agent in the sidebar, Enter and Space work on every button of a skill card, and Space ticks its checkbox. Before, `Unlink`, `Delete` and `Add` ignored the keyboard there.
- Closing a dialog puts the keyboard back where you were: on the button, menu or Tree that opened it. Before, the next Tab started at the top of the window.
- Undo for a bulk delete now brings back every skill, also in the last second. Before, a skill late in a large delete could be removed for good while an earlier one was being restored, and a cleanup of lock records could delete a skill that had just come back. When something does not come back, the app says what and why.
- A skill description that spans several lines in SKILL.md is shown whole, and the search finds all of its words. Before, the card showed only the first line, or just `>-`.
- Status text is readable in the light theme: the `orphan`, `inaccessible` and `unreadable` badges, link counts, `Manual review` and the G-Stack label. Before, their contrast was between 1.2:1 and 4.2:1; now it is at least 4.5:1.
- The button that closes all open skills shows only in Tree, where it works, and has the tooltip `Collapse all`. Before, List showed it as a faint icon that did nothing.
- In a narrow dashboard, the buttons, counts and percentage of Symlink Health stay inside the widget. Before, `Scan issues` ran past its left edge in the smallest window.
- In the smallest window, all four buttons of the dashboard's Edit mode are visible. Before, `Widget` was cut off. Closing Add Widget returns the keyboard focus to `Widget`, and the focus ring in its list is complete.
- In the smallest window, the strip above the list keeps the name of the agent or repository readable.
- Text and icons stay readable when you point at them: agents in the copy dialogs, dashboard tabs, filter buttons, bookmarks in the sidebar, small row buttons and Delete in a menu. Before, the contrast fell to between 1.2:1 and 3.3:1 in the default theme.
- Red text, such as Delete in a menu, is brighter in dark themes and darker in light ones.
- Names and agent counts in Tree stay readable on checked and hovered rows. Before, their contrast fell to 2.5:1 and 1.2:1 in the default theme.
- Selecting a skill in Tree no longer moves the content of its row.
- A skill you deleted no longer returns to the skill lock file after `npx skills` was stopped while it wrote that file. Before, `npx skills update` could install the deleted skill again.
- The app reads the skill lock file again when v0.37.0 quit during a skill update and that skill's folder was deleted afterwards.
- A skill that `npx skills` records while the app deletes another one stays in the skill lock file, unless both write at the very same moment.
- Tree shows every skill that List shows. Before, two links of one agent to the same folder were one row in Tree, while Select all and Unlink acted on both.
- The search field suggests only repositories with a skill in the active category.
- The whole search field is visible in the smallest window.
- A skill installed from GitHub over SSH shows its repository as `owner/repo`, together with the skills installed over HTTPS.
- The source card says "1 skill" for one skill, and Tree says "1 linked agent" for one agent.
- A refresh no longer leaves a Delete dialog open, or a skill selected for Delete, Unlink or orphan cleanup, when the folder or link behind it is no longer the one you saw.
- Two spellings of one GitHub repository in the skill lock file, such as `Vercel-Labs/skills` and `vercel-labs/skills`, are now one repository everywhere in the app.
- The repository menu no longer runs past the bottom of the window when you have many repositories.
- Return and Space now work on a card's repository name and GitHub link in an agent view.
- Removing a skill now also clears links to it that older installs left in agent folders.
- Antigravity CLI now lists the skills in its own `~/.gemini/antigravity-cli/skills/` folder.
- A crafted `.skill-lock.json` carrying a non-http(s) `sourceUrl` (e.g. `javascript:`) can no longer reach a rendered link: the URL is dropped at scan time and the skill still lists its source name.
- Switching files in Markdown Reading Mode now starts at the top of the document, including when two files share the same name in different folders.
- Switching files in Markdown Code Mode now also starts at the top instead of clamping the previous file's scroll position into the shorter document.
- If the Markdown preview-mode preference cannot be saved (for example, storage is full or unavailable), a notice now explains that the choice applies for the current session but resets when the app closes — instead of silently reverting later.
- The Markdown Code/Reading mode now stays in sync across windows and between same-window preview surfaces, and removing the stored preference resets to Code mode on the next read.
- Choosing a Markdown mode while viewing a non-Markdown file no longer reverts to the saved value when storage is unavailable — the session remembers the latest choice.
- The app now always uses the macOS system font (SF Pro). Before, it switched to Inter on Macs that had Inter installed, so text looked different from one machine to the next.
- Completed slider adjustments now save before navigating away or closing Settings; Reset saves immediately.
- Rapid slider adjustments keep the latest value even when an earlier save finishes late.
- Failed settings saves now show an error and recover saved values without overwriting newer changes. Both windows display recovery notifications.
- Dimmed and colored text becomes easier to read over translucent backgrounds, while 100% opacity preserves the existing palette.
- Long source repository names stay on one line in narrow windows instead of pushing a card into the next one.
- While an Installed-list Delete, Unlink, or Copy runs, the Dashboard's symlink cleanup stays disabled and a card's Unlink button does nothing, so two actions never work on the same links at once.
- Skills removed outside the app no longer stay selected after the list refreshes.
- Keyboard shortcut hints and other monospace text render in Menlo instead of falling back to Courier on macOS.
- Settings descriptions no longer lose their dimmed color when a component combines its default text styles with the Settings text size.
- Disabled row checkboxes now explain why a skill cannot be bulk-selected (protected, local folder, inaccessible or broken link, or no link for the selected agent), both in the tooltip and the accessible name.
- In narrow windows the two "+N" counters in the list header are now told apart by icons — a funnel for rows hidden by search and a ban for rows that cannot take the action.
- Closing a bulk-action dialog with the keyboard now returns focus to the list header's select-all checkbox (or the main content when it is unavailable) instead of dropping focus on the page.
- The list and inspector panels can no longer be dragged below 264px, where the list header's buttons used to clip; at the smallest window the split simply sits at its minimum.
- In narrow windows, a skill card's status badges (Protected, inaccessible, orphan, unreadable) and its Add/G-Stack actions collapse to icons so the title row stays readable — hover or screen readers still get the full words.
- When the skill list fails to load, the "+N" counters no longer claim selected rows are hidden or ineligible — the counts reflect the error state.
- Rows being unlinked now fade during the operation exactly like rows being deleted.
- Starting a second bulk delete or unlink while one is still running is now ignored instead of corrupting the in-flight row markers.
