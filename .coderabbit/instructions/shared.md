---
id: shared
name: Shared layer
paths:
  - 'apps/desktop/src/shared/**'
---

Main, preload and renderer import this layer. It imports nothing from them.

- `AgentId` and `AgentName` derive from `AGENT_DEFINITIONS as const`. Flag a list kept by hand.
- `UNIVERSAL_AGENT_IDS` uses `satisfies readonly AgentId[]`.
- `IPC_CHANNELS`, `IpcInvokeContract` and `IpcEventContract` change together. A channel in only one of them fails at runtime.
- A saved value can be older than its type. Flag code that trusts `settings.json` or `localStorage` without a schema or a fallback.
