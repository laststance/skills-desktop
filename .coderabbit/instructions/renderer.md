---
id: renderer
name: Renderer
paths:
  - 'apps/desktop/src/renderer/**'
---

This is the React renderer. It runs in a sandbox, with React Compiler.

- It imports no Node.js module. It reaches files through `window.electron.*`.
- A dialog that more than one place opens keeps its open state in a Redux slice. Otherwise the component that opens it may own the state. Do not ask to move an existing dialog.
- Conditional logic sits in a pure helper next to the component, for example `skillItemHelpers.ts`.
- UI uses Radix primitives and Tailwind CSS (shadcn/ui). Check `asChild` when two triggers are nested, such as a tooltip and a menu.
- A right-click menu opens in `handleContextMenu`. Its `onOpenChange` only closes it.
- The symlink badges of a skill card (`GlobalStatusBadges`) belong to the view of all agents, not to the view of one agent.
- Icons come from Lucide.
- Colors, sizes and spacing use the tokens of `DESIGN.md`. Flag a raw value that has a token.
