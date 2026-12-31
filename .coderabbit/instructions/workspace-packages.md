---
id: workspace-packages
name: Workspace packages
paths:
  - 'packages/**'
---

`apps/desktop` and `apps/website` both use these packages.

- They use no API that only Node.js or only the browser has.
- Relative imports have an explicit `.ts` extension, because Node.js loads the files directly.
- `apps/desktop` lists them as devDependencies, so electron-vite bundles them into `out/main`.
