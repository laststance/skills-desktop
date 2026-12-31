---
id: preload
name: Preload bridge
paths:
  - 'apps/desktop/src/preload/**'
---

This is the preload script. It is the security boundary between the renderer and the Mac.

- Every call uses `typedInvoke()` from `apps/desktop/src/preload/typedInvoke.ts`. Flag a raw `ipcRenderer.invoke()`.
- `window.electron` exposes only what `IpcInvokeContract` and `IpcEventContract` define, and stays small.
- Flag `ipcRenderer`, `fs` or `shell` that reaches the renderer.
