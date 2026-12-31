---
id: main-process
name: Main process
paths:
  - 'apps/desktop/src/main/**'
---

This is the Electron main process. It has full access to the Mac.

- An IPC handler uses `typedHandle()` from `apps/desktop/src/main/ipc/typedHandle.ts`. Flag a raw `ipcMain.handle()`.
- A new channel is in `IPC_CHANNELS` and in `IpcInvokeContract` or `IpcEventContract` (`apps/desktop/src/shared/ipc-contract.ts`).
- Arguments from the renderer are untrusted. The handler validates them, and it checks every path against the allowed skill folders.
- A channel that deletes or unlinks a skill goes through `assertNotProtected` or `findProtectedPaths`.
- A delete shows a preview first and runs after the user confirmed it. It removes only what the user reviewed. Flag a recursive `rm` that can reach anything else.
- Flag a new outbound request or child process, also when a lint rule was relaxed for it. The app never downloads skills; `SECURITY.md` names the allowed connections.
- Main code imports nothing from `apps/desktop/src/renderer/`.
