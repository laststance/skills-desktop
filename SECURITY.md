# Security Policy

## Supported Versions

Security fixes are provided for the latest released version of Skills Desktop.
Please update to the newest release before reporting a suspected vulnerability
unless the issue only affects the current development branch.

## Reporting a Vulnerability

Please do not report security vulnerabilities through public GitHub issues,
pull requests, or discussions. Report them privately through
[GitHub private vulnerability reporting](https://github.com/laststance/skills-desktop/security/advisories/new).
If you cannot use that form, use the contact options on the
[maintainer's GitHub profile](https://github.com/ryota-murakami) to arrange a
private channel, and include a short note that the report is
security-sensitive.

Include:

- affected Skills Desktop version or commit
- macOS version and architecture
- reproduction steps or proof of concept
- expected impact
- whether the issue requires local filesystem access, a malicious skill, or a
  compromised update channel

## Response Targets

- Initial acknowledgement: within 7 days
- Triage update: within 14 days when reproduction details are sufficient
- Coordinated disclosure: after a fix is available, or earlier if public risk
  requires it

These are targets, not guarantees, because this is an open-source project with
limited maintainer capacity.

## Scope

In scope:

- Electron main/preload/renderer privilege boundary issues
- IPC validation bypasses
- unintended filesystem access outside configured skills directories
- unsafe external link or skill file preview behavior
- outbound requests other than app updates and Unsplash backgrounds
- update, signing, notarization, or release artifact integrity issues
- the website's Unsplash proxy (`apps/website`) and the shared request contract
  (`packages/unsplash-contract`)
- CI/CD, dependency, and GitHub Actions supply-chain risks

Out of scope:

- issues requiring arbitrary local code execution before launching the app
- denial of service from intentionally corrupt local development checkouts
- social engineering against maintainers or users
- vulnerabilities in third-party services that are not controlled by this repo

## Security Posture

Skills Desktop is an Electron app that manages local skills directories. The app
keeps renderer filesystem access behind preload IPC, runs BrowserWindows with
sandboxing and context isolation, disables Node.js integration in renderers,
keeps every window on its own app page,
validates IPC arguments in the main process, validates filesystem paths against
allowed skills locations, restricts external links to http(s), and notarizes
macOS release builds with the hardened runtime enabled.

When you choose another app icon, the installed app writes that icon into its own
bundle, because Finder reads it there. `codesign --verify --deep --strict` then reports
"Finder information"; the check without `--strict` and Gatekeeper still pass. The
`Default` icon removes it again. Without a
chosen icon the strict check passes too, so that message then means that something else
changed the bundle, for example an icon pasted in Finder.

The app does not search for, download or update skills. Its only outbound
requests are the update check on GitHub Releases and Unsplash backgrounds. A lint
rule and an end-to-end test guard this.

GitHub security automation is tracked in issue #241. Every pull request runs:

- [CodeQL](.github/workflows/security.yml) static analysis
- [Dependency Review](.github/workflows/security.yml) of added dependencies
- a production dependency audit (`pnpm audit --prod`) across the workspace

[Socket](.github/workflows/socket.yml) supply-chain scanning of the lockfile runs
on pull requests from this repository, on every push to `main` and weekly. Pull
requests from forks and Dependabot never receive the Socket token, so the scan
after merge covers them.

[OpenSSF Scorecard](.github/workflows/scorecard.yml) runs on `main` and uploads
its results to code scanning. The repository also enables secret scanning and
Dependabot security updates, pins every GitHub Action to a full commit SHA with
least-privilege permissions, protects `main`, and installs dependencies from a
single frozen lockfile with a minimum release age for new versions.

[Pullfrog](.github/workflows/pullfrog.yml), an outside AI agent, reviews pull
requests. Its GitHub App starts the workflow. The workflow holds no secret and its own
token can only read, but the agent gets a second token from that app, which can post
reviews, comment and push. `push: restricted` limits it to feature branches, never
`main` and never a tag. The pinned commit loads the newest patch release of the agent
from npm.
