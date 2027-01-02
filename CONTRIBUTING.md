# Contributing

Thank you for helping make Skills Desktop a clearer window into the skills your AI agents share.

## Before changing behavior

Search [existing issues](https://github.com/laststance/skills-desktop/issues) first. A bug report should include the Skills Desktop version or commit, macOS version and architecture, reproduction steps, expected behavior and actual behavior. Never include credentials, private skill contents or other personal data. For vulnerabilities, use [SECURITY.md](SECURITY.md) instead of a public issue.

Read the product and domain notes that apply to your change:

- [SPEC.md](SPEC.md): product behavior.
- [CONTEXT.md](CONTEXT.md): domain language.
- [ARCHITECTURE.md](ARCHITECTURE.md): process and package boundaries.
- [DESIGN.md](DESIGN.md): the visual source of truth for UI, layout, motion and design-token changes.

## Local setup

The app and its E2E suite run on macOS only. `pnpm build:mac` and one E2E test also need `clang` for the native code behind the app icon: install Xcode or run `xcode-select --install`. Install Node.js 26.12.1 (see [`.node-version`](.node-version)) and the pnpm version pinned in the root `package.json` `packageManager` field. Follow [pnpm's installation guide](https://pnpm.io/installation) or run `corepack enable`. The E2E suite also needs [Bun](https://bun.com/docs/installation) (see [`.bun-version`](.bun-version)).

```sh
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` launches the Electron app with hot reload and exposes Chrome DevTools Protocol on port 9222. If a previous run died uncleanly, free the port with `kill-port 9222` first.

## Workspace layout

This repository is a pnpm workspace with one root lockfile:

| Package                             | Path                         | Purpose                                                    |
| ----------------------------------- | ---------------------------- | ---------------------------------------------------------- |
| `skills-desktop`                    | `apps/desktop`               | The Electron app (main, preload, renderer) and E2E suite   |
| `skills-desktop-website`            | `apps/website`               | The Next.js site and the Unsplash oRPC proxy on Vercel     |
| `@skills-desktop/unsplash-contract` | `packages/unsplash-contract` | The oRPC contract and limits shared by desktop and website |

Run package scripts from the repository root. The root `package.json` delegates with `pnpm --filter`, so `pnpm test`, `pnpm lint` and `pnpm typecheck` target the desktop app. The contract package has `test:contract`, `lint:contract` and `typecheck:contract`. Website commands use `pnpm --filter skills-desktop-website <script>`.

### Dependencies

- A dependency used by more than one package is declared once in the `catalog:` section of [`pnpm-workspace.yaml`](pnpm-workspace.yaml). Each package then references it as `"catalog:"`. `catalogMode: strict` makes pnpm reject a direct version for a cataloged dependency.
- [sherif](https://github.com/QuiiBz/sherif) runs in the Lint workflow and fails on mismatched versions or misplaced dependencies across the workspace.
- Workspace packages ship TypeScript source. Keep them in the desktop app's **devDependencies** and retain `build.externalizeDeps: false` for main and preload so their source is bundled. Main uses an explicit ESM `out/main/index.mjs` entry through `rolldownOptions`; preload remains CommonJS. `pnpm check:bundled-workspace` guards against unresolved workspace imports after `pnpm build`.
- A dependency that Vite cannot bundle needs two entries: `external` in `electron.vite.config.ts` and `files` in `electron-builder.yml`. Without the second one it works in development and is missing in the packaged app.
- The workspace keeps a minimum release age for new versions. Only add a `minimumReleaseAgeExclude` entry with a reason.
- Type checks use TypeScript 7's `tsc` through the `@typescript/native` alias. Tools that import the compiler API use TypeScript 6 through the `typescript` alias to `@typescript/typescript6`, following the [TypeScript 7 side-by-side guide](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/#running-side-by-side-with-typescript-60). The compatibility package reports package version 6.0.2 but exposes the 6.0.3 API; `pnpm-workspace.yaml` limits the peer exception to the two tools that require `~6.0.3`.

## Make a change

1. Create a focused branch from `main`.
2. Add or update a regression test for the observable behavior.
3. Update the user documentation when configuration, supported behavior or installation changes.
4. Run the quality gates in this order:

   ```sh
   pnpm validate
   pnpm coverage:patch
   pnpm test:e2e
   ```

   `pnpm validate` runs sherif, lint, Prettier, type checks, the website checks, Fallow, the Storybook build, and then the unit and browser tests. It prints one line per check and the output of those that failed. On a slower machine, run one check and one test worker at a time: `VITEST_MAX_WORKERS=1 pnpm validate --max-parallel 1`.

   `pnpm coverage:patch` lists the changed lines that no unit or browser test covers. The required check `codecov/patch` wants 80%. Run the Electron E2E suite only after `validate` passes.

5. Open a pull request that fills in the template's Test Plan and Security Checklist. The table `Review steps` is for maintainers, you can delete it.

## Style

- Code and documentation use English.
- Prettier uses `singleQuote: true` and `semi: false`. `pnpm format:check` runs in CI; the pre-commit hook formats staged files.
- ESLint builds on `eslint-config-ts-prefixer`. Lint runs with `--max-warnings 0`.
- The desktop enables all 16 non-memoization rules from `@laststance/react-next-eslint-plugin` at error severity. The single-use Hook rule uses the complete desktop TSConfig; existing dedicated Hook modules document intentional inline exceptions.
- Never access `fs` from the renderer. Context isolation is on, so renderer code goes through the typed preload IPC bridge.
- Explain non-obvious functions with JSDoc covering why the function exists and when it runs. Refer to project symbols as `{@link Symbol}`.
- UI changes follow [DESIGN.md](DESIGN.md).

## Tests

- Name tests with `test`, not `it`, and describe the observable behavior that breaks when they fail.
- Compare against hard-coded expected values. Prefer independent, readable procedures over shared helpers, with `// Arrange`, `// Act` and `// Assert` comments.
- Use `toBeVisible()` to assert that something is displayed on screen.
- `*.browser.test.tsx` files run in real Chromium through Vitest browser mode. Other `*.test.ts(x)` files run in Node.
- E2E specs live in `apps/desktop/e2e/spec/*.e2e.ts` and launch the built Electron app with an isolated `HOME`. See [apps/desktop/e2e/README.md](apps/desktop/e2e/README.md).

## Releases

Maintainers release from `main` with a single pipeline. It bumps the version in `apps/desktop/package.json`, builds and notarizes the macOS app, publishes the GitHub release that auto-update reads, and updates the website download links. Do not bump the version, create GitHub releases or edit download URLs in a pull request.

See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for community expectations.
