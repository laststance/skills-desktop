# Skills Desktop

macOS app (Electron) that shows and manages the skills of each AI agent. `ARCHITECTURE.md` maps the code, `CONTEXT.md` defines the words. Read `DESIGN.md` before you change the UI.

## Decisions of the owner

- **Release only with `/electron-release`.** It owns `"version"` in `apps/desktop/package.json`, the GitHub release and the download links of the website. `/gstack-ship` opens the pull request and leaves the version alone.
- **The app never downloads, searches for or updates skills.** Ask the owner before you add an outbound request or a child process. ESLint rejects both.
- **Never delete a skill in `~/.claude/skills/` or `~/.cursor/skills/`.** They are in daily use. Run QA with a temporary `HOME`. When it needs a real installed skill, add a throwaway one: `npx skills add --yes --global https://github.com/microsoft/azure-skills --skill azure-ai`.
- **Keep the package name `skills-desktop`.** Electron derives the folder with the settings of every user from it.
- **Compare a design with Linear, Notion, Dia and the Codex app**, not only with `DESIGN.md`. When a rule is missing there, add it.

## One Task per named step

When the owner names a chain of skills, create one Task per step and pull request with `TaskCreate` before the first step. Complete a Task when its skill ran on the final diff. When a step does not apply, write the reason into the Task and complete it. Copy each result or reason into the table `Review steps` of the pull request, also when you write its text yourself: `.github/pull_request_template.md` has the rows. The required check `review-steps` fails while a row is empty; try a draft with `node scripts/check-review-steps.mjs <body.md>`. Merge when no Task before the merge is open. The Tasks survive a compaction; its summary has dropped steps before.

## Checks

Run `pnpm validate` and `pnpm coverage:patch`, then `pnpm test:e2e`. The second one gives the number of the required check `codecov/patch` before the push: 80% of the changed lines, and E2E does not count.

- Inside the terminal of an Electron app, start E2E with `env -u ELECTRON_RUN_AS_NODE`.
- A protected skill has folders without write bits, so `rm -rf` fails on its test HOME. Clean up with `removeTestHome`.
