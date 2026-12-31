---
id: tests
name: Tests
paths:
  - '**/*.test.ts'
  - '**/*.test.tsx'
  - 'apps/desktop/e2e/**/*.ts'
---

Unit tests use Vitest. `*.browser.test.tsx` renders components in Chromium with `vitest-browser-react`. E2E uses Playwright with Electron.

- Tests use `test()`. The name says what the user sees or which bug comes back, not which function runs.
- The body has `// Arrange`, `// Act` and `// Assert`, and hard-coded expected values.
- Something on screen is asserted with `toBeVisible()`.
- A mock of `fs` uses the specifier that the module under test imports: `node:fs/promises` or `fs/promises`.
- A renderer test stubs the bridge with `vi.stubGlobal('electron', ...)`.
- A test that makes a temporary folder removes it. Flag a real `HOME`.
- Flag a test that was removed, skipped or loosened without a reason in the pull request.
