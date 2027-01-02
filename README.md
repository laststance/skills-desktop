# Skills Desktop

> Visualize installed Skills and symlink status across AI agents

[![Test](https://github.com/laststance/skills-desktop/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/laststance/skills-desktop/actions/workflows/test.yml)
[![Build](https://github.com/laststance/skills-desktop/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/laststance/skills-desktop/actions/workflows/build.yml)
[![Lint](https://github.com/laststance/skills-desktop/actions/workflows/lint.yml/badge.svg?branch=main)](https://github.com/laststance/skills-desktop/actions/workflows/lint.yml)
[![E2E](https://github.com/laststance/skills-desktop/actions/workflows/e2e.yml/badge.svg?branch=main)](https://github.com/laststance/skills-desktop/actions/workflows/e2e.yml)
[![Fallow](https://github.com/laststance/skills-desktop/actions/workflows/fallow.yml/badge.svg?branch=main)](https://github.com/laststance/skills-desktop/actions/workflows/fallow.yml)
[![Security](https://github.com/laststance/skills-desktop/actions/workflows/security.yml/badge.svg?branch=main)](https://github.com/laststance/skills-desktop/actions/workflows/security.yml)
[![Socket](https://github.com/laststance/skills-desktop/actions/workflows/socket.yml/badge.svg?branch=main)](https://github.com/laststance/skills-desktop/actions/workflows/socket.yml)
[![Codecov](https://codecov.io/gh/laststance/skills-desktop/branch/main/graph/badge.svg)](https://codecov.io/gh/laststance/skills-desktop)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/laststance/skills-desktop/badge)](https://scorecard.dev/viewer/?uri=github.com/laststance/skills-desktop)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform: macOS](https://img.shields.io/badge/Platform-macOS-lightgrey.svg)](https://www.apple.com/macos/)
[![Ask DeepWiki](https://img.shields.io/badge/Ask-DeepWiki-blue.svg)](https://deepwiki.com/laststance/skills-desktop)

<p align="center">
  <img src=".github/screenshot.png" alt="Skills Desktop" width="800" />
</p>

Skills Desktop provides a GUI to manage and monitor the skills already on your Mac, such as those installed with the [skills CLI](https://github.com/vercel-labs/skills). It does not search for, download or update skills ([why](https://research.jfrog.com/post/leaderboardcoup-skills-sh-campaign-windows-infostealer/)). It displays the central skill repository (`~/.agents/skills/`) and shows symlink status for each supported AI agent.

## Features

- **73 AI Agents Supported** - Auto-detects Claude Code, Cursor, Codex, Gemini CLI, and more
- **Symlink Status Visualization** - Valid (✓), Broken (◐), Inaccessible (!), Missing (○) indicators
- **Skills in Columns** - List and Tree fill the window with up to four columns. Hide the Inspector on the right (⌃⌘I) to give its space to the skills
- **Resizable Sidebar** - Drag its edge to read long agent names. Double-click the edge, or use View > Reset Sidebar Width, to go back
- **Copy and Create symlink** - Right-click a skill to give it to other agents. See [Give a skill to another agent](#give-a-skill-to-another-agent)
- **Protect** - Block deletion of the skills you wrote yourself, also from Terminal and AI agents, and keep backups of them. See [Protect your own skills](#protect-your-own-skills)
- **Customizable Dashboard** - Widget-based home view with skill stats, symlink health, agent coverage, and bookmarks — drag, resize, and arrange across multiple pages
- **54 Themes** - 34 OKLCH color themes (17 hues × light/dark) + 2 pure neutral + 18 tinted neutral
- **Background Opacity** - In Settings → Appearance, choose Entire or Section and adjust backgrounds from 0–100% while text and icons stay solid. Reset restores 100%; each mode keeps its own values. See the [opacity behavior](DESIGN.md#window-opacity) and [settings contract](SPEC.md#settings-window).
- **Background Gallery** - In Settings → Appearance → Choose background, choose from four [bundled photos](apps/desktop/resources/backgrounds/README.md), upload your own image, crop it, and apply Fill / Fit / Tile. Built-in photos and uploads work offline. Online Unsplash browsing requires [provider configuration](apps/website/README.md).
- **App Icon** - In Settings → Appearance, choose the default icon or one of 20 others. The Dock, the app switcher and Finder show it, also after you quit. If you put the app in your Dock with v0.42.1 or earlier, the Dock shows it after your next login; to get it at once, remove the app from the Dock and drag it in again from Applications
- **App Updates** - Checks GitHub Releases automatically; click Download to fetch an update, then Restart now to install it. Older automatic-download preferences do not bypass these actions. See the [update flow](SPEC.md#auto-update).

## Supported Agents

| Agent            | Path                          |
| ---------------- | ----------------------------- |
| Claude Code      | `~/.claude/skills/`           |
| Cursor           | `~/.cursor/skills/`           |
| OpenAI Codex     | `~/.codex/skills/`            |
| Gemini CLI       | `~/.gemini/skills/`           |
| GitHub Copilot   | `~/.copilot/skills/`          |
| Cline            | `~/.cline/skills/`            |
| Roo Code         | `~/.roo/skills/`              |
| Junie            | `~/.junie/skills/`            |
| Devin Desktop    | `~/.codeium/windsurf/skills/` |
| OpenCode         | `~/.config/opencode/skills/`  |
| Continue         | `~/.continue/skills/`         |
| _...and 62 more_ |                               |

## Installation

Download the latest release from [GitHub Releases](https://github.com/laststance/skills-desktop/releases).

Get `skills-desktop-x.x.x-arm64.dmg`. The app needs a Mac with Apple Silicon (M1
or later). [v0.39.1](https://github.com/laststance/skills-desktop/releases/tag/v0.39.1)
was the last version for Intel Macs.

## Security

Please report vulnerabilities through the process described in
[SECURITY.md](SECURITY.md), not through public issues.

Skills Desktop keeps local filesystem access behind Electron preload IPC. The
main and settings windows use sandboxed, context-isolated renderers with Node.js
integration disabled. Main-process handlers validate IPC arguments, restrict
file reads to known skills directories, and restrict external links to http(s).

The app connects to the network only to check for its own updates on GitHub
Releases and to browse Unsplash backgrounds. It never downloads skills. Version
0.37.0 could update skills and kept each replaced folder in
`~/.agents/skills/.skill-backups/`; the app never deletes that folder, so remove
it yourself when you no longer need those copies.

macOS releases are built with Developer ID signing, notarization, and the
hardened runtime enabled. The security posture tracked for
[issue #241](https://github.com/laststance/skills-desktop/issues/241) includes
CodeQL, dependency review, production dependency audit, Socket dependency
scanning, OpenSSF Scorecard, GitHub secret scanning, Dependabot security
updates, SHA-pinned least-privilege Actions, and branch protection.

## Browse installed skill files

In the skill list, click a skill’s bookmark button. Choose a category such as **Security**, or press Escape to leave it uncategorized. To find it again, filter **Bookmarks** in the sidebar by the category you chose and open the bookmark. Click the repository link to reopen its source. When the skill has no recorded repository, its details show **Local**. Click a saved card’s category button to rename, recolor, or create a category.

Use **List / Tree** above the skill list to choose cards or an expandable hierarchy. Tree opens skill folders on demand. Select a file to preview it on the right, or use arrow keys to navigate and Enter to open. While the panel on the right is hidden, skills and files open in a dialog instead. Space selects an eligible skill for bulk actions; files and folders never become delete targets. **Collapse all** closes the hierarchy without reloading it. Search and agent/source filters work in either view, and the view choice survives restart.

## Give a skill to another agent

Right-click a skill card, or open the `…` menu of a row in the Tree view:

- **Create symlink…** links the agents you tick to the folder of the skill. All of them see every change.
- **Copy…** puts a folder of its own in each agent you tick. Later changes to one do not reach the others.

Shift-F10 opens the menu of a card from the keyboard, while a button of the card has the focus. In the view of an agent, both use what this agent has. A skill that the agent only links offers **Create symlink…** alone, and it leads to the same folder as the link of the agent. An orphan, a link that cannot be followed, a skill that cannot be read and a source folder that is itself a symlink have no menu. Nothing that an agent already has is written over.

## Protect your own skills

A skill you wrote yourself cannot be downloaded again. Click the shield on its card, or **Protect…** in the Tree view menu, to protect it:

- **Deletion is blocked**, also outside this app: `rm -rf`, an AI agent and `npx skills remove` all fail, and every file stays. Finder asks for your password before it moves the skill to the Trash. The app takes the write permission from the skill's folders for this, so it also works while the app is closed.
- **Backups are kept on this Mac**: the first version and the 5 newest different ones. The app saves a new version when you open it or return to its window. Open the shield again to restore one. If the skill is gone, a notice above the list offers **Restore…**, which also brings back its agent links.
- **You can still edit its files** in Claude Code, VS Code, Cursor or Vim. Tools that replace a file instead of writing into it, such as `sed -i`, fail and leave the file as it was. To add, rename or remove a file, click **Unprotect** first.

Protect is there for skills with no recorded repository (the card says `Local`). It refuses a folder that holds a `.git` and one over 10 MB.

It prevents accidents. It does not stop `sudo`, a program that changes the folder permissions first, or moving the whole skills folder away. **Needs repair** on a card means that the permissions changed, or that a restore was cut off: click it, then **Repair**.

After **Unprotect** the backups stay for 30 days and come back when you protect the skill again. A copy that another program makes of a protected skill is read-only too: run `chmod -R u+w <folder>` on the copy. Before you remove this app, unprotect your skills, or run the same command on each of them.

## Development

### Prerequisites

- macOS (the app and its E2E suite are macOS-only)
- Node.js 26 (the exact version is pinned in [`.node-version`](.node-version))
- pnpm, pinned by the `packageManager` field (`corepack enable` or [pnpm/setup](https://pnpm.io/installation))
- [Bun](https://bun.com/docs/installation), only for the E2E suite (the version is in [`.bun-version`](.bun-version))

### Setup

```bash
# Install every workspace package from the single root lockfile
pnpm install --frozen-lockfile

# Start development
pnpm dev

# Type check
pnpm typecheck

# Lint
pnpm lint
```

### Testing

```bash
# Unit + browser tests (Vitest)
pnpm test

# Full fast gate, including Website and Electron bridge checks
pnpm validate

# Changed lines that no unit or browser test covers
pnpm coverage:patch

# E2E tests (Playwright Electron, macOS only)
# Run only after pnpm validate succeeds
pnpm test:e2e
```

| Suite | Command         | Runner                                                                     |
| ----- | --------------- | -------------------------------------------------------------------------- |
| Unit  | `pnpm test`     | Vitest (Node + browser mode via `*.browser.test.tsx`)                      |
| E2E   | `pnpm test:e2e` | Playwright Electron — boots the real app per spec, isolated HOME each test |

E2E specs live in `apps/desktop/e2e/spec/*.e2e.ts`. The suite uses `cp -al` hardlink snapshots so each test starts from a fresh, populated `~/.agents/skills/` (~50 ms reset). CI runs on `macos-latest` (`.github/workflows/e2e.yml`); failures upload `playwright-report/` and `test-results/` as artifacts (traces + videos retained on failure).

> **⚠️ Hardlink caveat for spec authors.** Hardlinked files share inodes
> across every working HOME, so in-place edits (`writeFileSync` over an
> existing `SKILL.md`, `appendFileSync`, etc.) corrupt the snapshot for
> every subsequent test. Safe ops only: `unlink`, `rmdir`, `mkdir` +
> `writeFile` of NEW paths. See `apps/desktop/e2e/fixtures/isolated-home.ts:82-85`
> for the canonical safe-ops list.

### Build

```bash
# Build for macOS (requires code signing)
APPLE_KEYCHAIN_PROFILE=skills-desktop pnpm build:mac

# Verify gallery assets, Sharp, shipped packages and licenses, upload ownership and CSP
# in the built package
# (the bundle path is relative to apps/desktop, where electron-builder writes dist/)
pnpm test:packaged:backgrounds -- --app 'dist/mac-arm64/Skills Desktop.app' --output /tmp/backgrounds.json

# The same app without a certificate, in dist/unsigned/. CI builds and checks it this way
pnpm --filter skills-desktop build:mac:unsigned

# Verify that the packaged window reaches the native compositor (requires Screen Recording)
pnpm test:release:macos-window
```

## Tech Stack

| Component | Technology                                           |
| --------- | ---------------------------------------------------- |
| Framework | Electron 44                                          |
| Frontend  | React 19 + TypeScript                                |
| State     | Redux Toolkit + @laststance/redux-storage-middleware |
| Styling   | Tailwind CSS + shadcn/ui                             |
| Build     | electron-vite                                        |

## Project Structure

A pnpm workspace with one lockfile. Dependencies used by more than one package
are declared once in the `catalog:` of [`pnpm-workspace.yaml`](pnpm-workspace.yaml),
and [sherif](https://github.com/QuiiBz/sherif) fails CI on version drift.

```
apps/
├── desktop/                 # Electron app (package name: skills-desktop)
│   ├── src/main/            #   Electron main process
│   ├── src/preload/         #   Context bridge (IPC)
│   ├── src/renderer/        #   React frontend
│   ├── src/shared/          #   Types and constants shared across processes
│   └── e2e/                 #   Playwright Electron suite
└── website/                 # Next.js site + Unsplash oRPC proxy (Vercel)
packages/
└── unsplash-contract/       # oRPC contract and limits shared by desktop and website
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for how the pieces fit together.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for setup,
the quality gates and the pull request checklist, and follow the
[Code of Conduct](CODE_OF_CONDUCT.md). Report vulnerabilities privately as
described in [SECURITY.md](SECURITY.md).

Every pull request runs these workflows: [Test](.github/workflows/test.yml),
[Build](.github/workflows/build.yml), [TypeCheck](.github/workflows/typecheck.yml),
[Lint](.github/workflows/lint.yml), [Format](.github/workflows/format.yml),
[Fallow](.github/workflows/fallow.yml), [E2E](.github/workflows/e2e.yml),
[Security](.github/workflows/security.yml) and [Socket](.github/workflows/socket.yml).
[Scorecard](.github/workflows/scorecard.yml) runs on `main`. Socket uses the
`SOCKET_SECURITY_API_TOKEN` secret and skips pull requests from forks.
The Pullfrog app starts [Pullfrog](.github/workflows/pullfrog.yml) to review a pull request.

## Related

- [Changelog](CHANGELOG.md) - Changes planned for the next release
- [Skills CLI](https://github.com/vercel-labs/skills) - Install skills via CLI
- [Skills宝](https://skilery.com) - Chinese search and install hub for skills
- [Agent Skills Spec](https://agentskills.io) - Skills specification

## License

[MIT](LICENSE) © [Laststance.io](https://github.com/laststance)
