# Skills Desktop Design System

This file is the visual source of truth for Skills Desktop. It follows the
DESIGN.md convention popularized by Google Stitch and documented by
awesome-design-md: a plain Markdown design system that coding and design agents
can read before changing UI.

Use this document for UI polish, component sizing, color decisions, motion, and
visual QA. `CLAUDE.md` holds the rules for releases, QA and pull requests.

## Product Context

Skills Desktop is a macOS Electron app for developers who use multiple AI
coding agents. The core job is to visualize skill symlink health, manage the
skills already on the Mac, and recover missing links for a selected agent.

Users open the app for quick operational glances during active development.
They need confidence, control, and low-friction action. They do not need a
marketing surface, tutorial-heavy language, or decorative chrome.

## Visual Theme and Atmosphere

| Dimension       | Direction                                                         |
| --------------- | ----------------------------------------------------------------- |
| Personality     | Technical, minimal, sharp                                         |
| Primary mood    | Quiet control, terminal clarity, native macOS polish              |
| Density         | High information density, calm spacing                            |
| Default mode    | Dark-first, light-supported                                       |
| References      | Warp terminal, Linear, VS Code Dark+, restrained shadcn/ui        |
| Anti-references | AWS Console, Jira, marketing landing pages, decorative dashboards |

Design principle: every pixel should communicate state, hierarchy, or action.
Prefer precise structure over ornamental surfaces.

## Core Design Principles

1. Information density over decoration.
2. Status at a glance.
3. Native macOS feel.
4. Progressive disclosure through sidebars, tabs, and Inspector panels.
5. Developer respect: no obvious tooltips, no marketing copy, no noisy empty
   states.
6. Polish by subtraction first: tighten spacing, align baselines, simplify
   depth, and improve motion only when it clarifies state.

## Color System

The app uses OKLCH CSS variables, driven by `THEME_PRESETS` in
`apps/desktop/src/shared/constants.ts` and consumed through `apps/desktop/src/renderer/src/styles/globals.css`.

| Token            | Role                                                                 |
| ---------------- | -------------------------------------------------------------------- |
| `--theme-hue`    | OKLCH hue angle for active color preset                              |
| `--theme-chroma` | `0` for neutral, `0.05` for tinted neutral, `0.16` for color presets |
| `--background`   | App root canvas                                                      |
| `--card`         | Sidebar, Inspector, widgets, repeated item surfaces                  |
| `--popover`      | Floating menus and overlays                                          |
| `--primary`      | Main action and active theme accent                                  |
| `--secondary`    | Low-emphasis control surface                                         |
| `--muted`        | Subtle row, field, and disabled surfaces                             |
| `--border`       | Structural boundaries                                                |
| `--ring`         | Focus ring and active control outline                                |
| `--success`      | Theme-invariant linked/valid status                                  |
| `--destructive`  | Destructive/error status; text uses `--destructive-text-l`           |
| `--gstack`       | Theme-axis skill type accent                                         |

Status colors must remain semantically stable:

| Status                | Color                    |
| --------------------- | ------------------------ |
| Valid / linked        | `--success` fixed green  |
| Broken / inaccessible | `--needs-review`         |
| Missing               | `--muted-foreground`     |
| Orphan / destructive  | `--destructive`          |
| Local skill type      | `--local`                |
| G-Stack skill type    | `--gstack`               |
| Unique skill type     | Violet (theme-invariant) |

Each meaning has one token. Write the token, never the palette color:

| Token          | Meaning                                                                     | Hue           |
| -------------- | --------------------------------------------------------------------------- | ------------- |
| `needs-review` | Broken, inaccessible, a protection that needs repair: text, icons, bars     | `amber-400`   |
| `warning`      | Icon of a dialog that warns, and every amber tint (`bg-warning/{10,15,20}`) | `amber-500`   |
| `local`        | `Local` skill type                                                          | `emerald-400` |

A tint is always `warning`, also under `text-needs-review`. The one exception is
`text-amber-300` for badge text on a dense amber tint, where the lighter step is
needed for contrast. A color with a single use keeps its palette name, and
`designTokens.test.ts` lists each of them; a second use of the same meaning needs a
token. The test fails for any other palette color or fixed text size in the renderer.

Status text needs 4.5:1 in both themes, also on its own tint. The hues above are
picked for dark surfaces, so in the light theme `globals.css` caps their lightness
as text: `text-success`, `text-local` and `text-sky-300` at 0.38
(`--status-text-max-l`), `text-needs-review`, `text-warning` and `text-amber-300` at
0.45 (`--status-amber-text-max-l`).
Amber has its own cap because it turns dark brown at 0.38. Keep one class per
role: the caps need no `dark:` pair. Fills (`bg-*`) keep the full color.
`windowSurface.test.ts` checks every theme.

Rules:

- Do not make status colors follow user theme hue.
- Pair color with text, icon, position, or count; do not rely on color alone.
- **Amber semantic cap** — amber carries exactly two meanings: a state that `needs-review`, which includes a protection that needs repair or lost its folder, and a dialog that gives a `warning`. A third semantic (e.g. `Protected`, a state that works) must use a different hue — `text-foreground` is the safe default. Adding a third amber role degrades both existing meanings.
- Keep backgrounds low-chroma and accents high-chroma.
- In neutral themes, linked state must never collapse to gray.
- Avoid single-hue UIs. Theme presets can tint the app, but surfaces should
  still read as neutral operational UI.

### Tinted-neutral gray base

The nine shadcn-baseColor families (clay, stone, olive, sage, steel, slate,
zinc, mauve, plum) carry `--theme-chroma: 0.05` — the open band between pure
neutral (`0`) and full color (`0.16`). When that band is active the root gets a
`.tone-tinted` class that shifts the gray base in opposite directions per mode,
so the subtle tint reads without washing surfaces out:

| Mode  | Effect on the gray base                                |
| ----- | ------------------------------------------------------ |
| Light | **Deeper** gray surfaces (more contrast against white) |
| Dark  | **Lighter** gray surfaces (lifts the near-black base)  |

Implementation: the `.light.tone-tinted` / `.dark.tone-tinted` surface-lightness
overrides live in `globals.css`; the class is toggled at runtime by
`apps/desktop/src/renderer/src/redux/listener.ts` and pre-hydration (no FOUC) by
the byte-identical bootstrap IIFE in `apps/desktop/src/renderer/index.html` and
`apps/desktop/src/renderer/settings/index.html`. Pure-neutral (`0`) and
full-color (`0.16`) presets keep the crisp default ramp untouched, so the
default neutral-dark appearance never changes.

Rules:

- Apply the tinted gray base only inside the open `(0, 0.16)` chroma band; never
  to pure neutral or full color.
- Hold dark tinted `--secondary` / `--muted` lightness at or below `0.27` so the
  10px ThemeSelector family labels keep AA 4.5:1 contrast on `hover:bg-muted`.

## Typography

| Use              | Typeface            | Size guidance | Notes                                      |
| ---------------- | ------------------- | ------------- | ------------------------------------------ |
| App UI           | SF Pro (system-ui)  | 12-14px       | Default interface text                     |
| Dense labels     | SF Pro (system-ui)  | 11-12px       | Sidebar meta, counters, compact badges     |
| Section headings | SF Pro (system-ui)  | 13-16px       | Use weight and spacing, not oversized type |
| Dialog titles    | SF Pro (system-ui)  | 16-20px       | Keep compact and direct                    |
| Paths and code   | JetBrains Mono      | 11-13px       | Paths, previews, technical identifiers     |
| Numbers          | SF Pro tabular nums | inherit       | Counts, ratios, status metrics             |

Sizes below `text-xs`, and the 13px of controls, have names. They set no line height,
so a text keeps the one of its parent:

| Class          | Size | Use                                         |
| -------------- | ---- | ------------------------------------------- |
| `text-control` | 13px | Buttons, toggles, rows of the Tree          |
| `text-dense`   | 11px | Counts, widget labels, chips in a dialog    |
| `text-micro`   | 10px | Key hints, badges of a card, uppercase tags |

A new size also goes into the merge list of `cn()` (see Settings typography).

Rules:

- Keep letter spacing at `0` unless matching an existing local pattern.
- Do not use hero-scale type inside the app shell.
- Use mono only for technical values, file paths, code, and exact commands.
- Use sentence case for UI labels, titles and buttons. The names of the widgets
  (`Skill Stats`) and the items of the macOS menu bar keep title case.
- An ellipsis is one character, `…`. It ends a menu item or button that opens a
  dialog, and a label for work in progress. Counts agree with their noun
  (`pluralize`), never `agent(s)`.
- The UI face is the macOS system font (SF Pro), reached through `system-ui`
  at the head of `font-sans`. Do not put a web font ahead of it unless the
  font is bundled: an unbundled name renders only on machines that happen to
  have it installed, so screenshots and QA stop matching what users see.
  Inter was evaluated and not bundled: it measured about 1% wider than SF Pro
  at 13px, changed line breaks in skill descriptions and Settings help text,
  and adds a web font to a macOS-only app for no gain in legibility.
- JetBrains Mono is not bundled either; the app uses it only when the user has
  it installed. Otherwise `font-mono` falls back to Menlo. Keep a named
  fallback before the bare `monospace` keyword: Chromium maps bare `monospace`
  to Courier on macOS, which reads thin at 12px. `ui-monospace` and
  `SFMono-Regular` do not resolve in Chromium.
- Story content inherits these stacks from `globals.css`; do not load web fonts
  in `apps/desktop/.storybook/`, or stories render a face the app never shows.
  Two places copy the stacks by hand and must change with
  `apps/desktop/tailwind.config.ts`: `.skills-story-label` in
  `apps/desktop/.storybook/preview.css` and the manager theme in
  `apps/desktop/.storybook/theme.ts`.

### Settings typography

The Settings window is a reading surface: its rows carry sentence-long
descriptions, so its secondary text matches the row label size (14px) instead
of the main window's dense `text-xs`. Weight (`font-medium` labels) and color
(`text-muted-foreground` descriptions) carry the hierarchy.

| Role                                              | Class                                                         | Size / line-height |
| ------------------------------------------------- | ------------------------------------------------------------- | ------------------ |
| Pane title                                        | `text-xl font-semibold`                                       | 20/28px            |
| Pane description, row label, nav item             | `text-sm` (`font-medium` for labels/nav)                      | 14/20px            |
| Row description, help, status, errors             | `text-settings-description`                                   | 14/20px            |
| Nested sub-label (e.g. "Image layout")            | `text-settings-description font-medium text-muted-foreground` | 14/20px            |
| Compact chips, kbd hints, truncated grid captions | `text-xs`                                                     | 12/16px            |

- Never set Settings prose in `text-xs`. A sub-label must not render smaller
  than the description beside it.
- A nested sub-label must not match its row label in size, weight, and color
  at once, or it reads as a sibling row. Keep the size and mute the color.
- An inline link inside Settings prose (`Button variant="link"`) takes
  `text-[length:inherit]` so it matches the sentence, not the 13px button base.
- `text-settings-description` is defined in `fontSize` in
  `tailwind.config.ts`. A custom `text-*` size must also be registered in the
  `font-size` class group of the `cn()` tailwind-merge config in
  `apps/desktop/src/renderer/src/lib/utils.ts`. Otherwise tailwind-merge reads it as a text
  color and silently drops `text-muted-foreground`, or the size itself.

### Preview typography (user-adjustable)

The skill file preview has **two independent font-size anchors**, both surfaced
as sliders in Settings → Appearance and persisted via `settings.json`:

| Setting              | Governs                                                   | Default | Range   |
| -------------------- | --------------------------------------------------------- | ------- | ------- |
| `markdownFontSizePx` | The Markdown **Reading** view (`.markdown-reading-prose`) | 14px    | 12-22px |
| `codeFontSizePx`     | The Shiki **code** pane and the plain-text code fallback  | 13px    | 11-20px |

Anchoring rules — keep these straight, they are a common source of bugs:

- **The two anchors do not cross.** `codeFontSizePx` sizes the syntax-highlighted
  code pane only. `markdownFontSizePx` sizes the rendered Markdown. A fenced code
  block (` ``` `) **inside** a Markdown document scales with
  `markdownFontSizePx` (it is Markdown content), _not_ with `codeFontSizePx`.
- **Child sizes are `em`-relative to their anchor**, set with `text-[Nem]` (h1
  `1.714em`, h2 `1.429em`, h3 `1.143em`, block code `0.857em`, inline `0.85em`).
  The anchor is applied as an inline `style={{ fontSize }}` so the whole subtree
  scales from one number. Verify em-ratios in the **running app** — Tailwind
  arbitrary-value classes like `text-[1.714em]` do not JIT-generate in the
  vitest browser env, so computed-style assertions on them are false negatives;
  test the anchor wiring via inline-style assertions instead.
- **Code line-height is font-relative** (`min-height: 1.5em; line-height: 1.5`
  on `.skill-code-preview .line`), not a fixed px. This is required so lines
  grow with the font; the trade-off is ≈0.5px shorter per line at the 13px
  default than the old fixed 20px — imperceptible, and the correct call over
  breaking scalability.

### Code theme

`codeThemeId` selects one of five curated Shiki light/dark theme **pairs**
(`github` default, `vs`, `vitesse`, `one`, `catppuccin`); the active half is
chosen by the app's light/dark mode via Shiki's dual-theme `defaultColor: false`
output. Theme changes re-render the preview live across windows through the
`settings:changed` broadcast. Curated pairs are the only surface — do not expose
raw single-theme selection; a pair guarantees both light and dark legibility.

Re-highlighting is async (Shiki resolves off the render path). On a **theme-only**
change, keep the already-highlighted output mounted until the new render resolves,
then swap colored → colored — never blank the pane to the plain-text fallback
mid-swap. That blanking flash is the FOUC fixed in #221. Drop to the plain-text
fallback only on a genuine **content or language** change, where there is no prior
colored output worth preserving (and bleeding the previous file's colors would be
wrong). The same rule generalizes: see Motion.

## Spacing and Layout

The base grid is 4px. Keep spacing small but breathable.

| Token | Use                                         |
| ----- | ------------------------------------------- |
| 4px   | Icon/text micro gaps, tight row internals   |
| 8px   | Default control gap, compact card internals |
| 12px  | Dense panel padding, row groups             |
| 16px  | Standard panel padding                      |
| 24px  | Major section separation                    |

Layout structure:

- Sidebar: 272px in the main app until the user drags its edge, 240 to 480px.
- Settings sidebar: compact `w-50` (200px).
- Main content: the flexible, scan-first skill list. It has no tab bar.
- Detail Inspector: right panel for selected skill detail or dashboard widgets.
  The user can hide it; see "Hiding the Inspector" below.
- Dashboard widgets keep their width when the Inspector gets wider or narrower. A
  column is 64px with 8px gaps, so 2 to 5 columns are 136, 208, 280 and 352px. Six
  columns are as wide as the Inspector. A widget shrinks only in an Inspector that is
  narrower than the widget, and one that does not fit beside another goes below it.
  The width of the Inspector never changes the saved layout. The scrollbar lies in the
  12px beside the widgets, so it takes no width from them.
- A move in a narrow Inspector changes as little of the saved layout as it can: the
  other widgets keep their columns, or change columns with the moved one. A drop that
  changes nothing on the screen changes nothing in the saved layout.
- Widget content must not shift layout when loading, hovering, or changing state.
- In Edit mode every widget shows its resize corner. While the user pulls it, the
  widget takes the nearest size at once: what is on the screen is what stays. A pull
  of less than 16px sideways changes the height only, and a pull past the edge of the
  Inspector makes the widget as wide as the Inspector.

Panel resizing:

- Two edges can be dragged: between the sidebar and the list, and between the list
  and the Inspector. The sidebar is in an outer group, and the list and the
  Inspector are in a group inside it, so each edge moves only its own two panes.
- The list and the Inspector share a **pixel floor of 264px** each — the width the
  default 50/50 split gives them at the 800px minimum window. A percentage floor
  would shrink with the window and let the list header's compact tier and detail
  metrics get crushed; at
  exactly-minimum windows the floors consume the whole group, so the split is
  immovable there by design (there is no room to give). Never lower the floor;
  if either pane's floor is raised, keep `2 × floor ≤ window minWidth − 272px
default sidebar` or the library silently proportion-shrinks both below floor.
- The Inspector keeps the pixel width the user gave it, and a wider window gives
  the new space to the skills. Until the user drags the separator, the split is
  half and half at every window size. A double-click on the separator goes back
  to half.
- The sidebar gives way first. Its largest width is what the other open panes
  leave, at most 480px. A narrow window or an opened Inspector shows less of it,
  and the width the user chose comes back with the space. Only the user changes
  the saved width, never a window resize.
- Both edges share the line and the tooltip of `ResizeSeparator`: 8px wide over the
  pane on its right, without taking space, so it leaves the scrollbar on its left
  alone. It draws a 2px line on the border: `primary/50` on hover, `primary` while
  dragging, `ring` with the keyboard focus, nothing otherwise.
- Its tooltip says `Drag to resize, double-click to reset`. People do not find a
  double-click on their own, so `View > Reset Sidebar Width` does the same.
- While the Inspector is hidden, its edge is 0px wide: no line, no tooltip, no
  resize cursor at the right side of the window.
- An edge moves with `←` and `→` by 5% of its group, and with `Home` and `End` to its
  limits. `Enter` does nothing on the sidebar edge.

Hiding the Inspector:

- Four ways to hide it: the 28px icon button at the trailing end of the view
  strip, `View > Toggle Inspector` (⌃⌘I, the shortcut Apple documents for
  SwiftUI's `InspectorCommands`), a drag past half of its 264px floor, and `End`
  or `→` at the floor on the focused separator. A drag counts when it ends, so
  dragging back changes nothing. The first two also bring it back. The View menu
  command waits while another dialog or menu is open: one of the Dashboard would
  vanish and come back with the Inspector.
- Where the window is too small for both 264px floors (a zoomed-in one), both
  panes get half of the space, and hiding the Inspector still gives all of it to
  the list.
- The button stays in the list pane in both states, so it never moves away from
  the pointer's side of the window or loses the keyboard focus. When the
  separator or the Inspector itself had the focus, the button takes it.
- Open or hidden, and the width, survive a restart.
- While it is hidden, a skill or a file opens in a details modal with the same
  content: at most 960×720px, 32px from every window edge. The list behind it
  does not move, which a pane sliding back in would cause. Hiding the Inspector
  ends the inspection; showing it while the modal is open moves the skill into it.
- The list pane has its own 16px strip along its top edge that moves the window,
  because the strip above the Inspector is gone with it. It covers only the
  toolbar's top padding.

Skill columns:

- List and Tree show 1 to 4 columns, always the same number in both. The count
  follows the width of the list, not the window, and has no setting: a column is
  added only while every card keeps 336px. A single column still shrinks to the
  264px pane. The gap is 12px, the same as between rows.
- List reads left to right, then down. Cards of one line end together: the line
  is as tall as its tallest card.
- Tree reads top to bottom, then on in the next column. An open skill makes only
  its own column longer, so nothing beside it moves. `↓` on the last row of a
  column continues at the top of the next one.
- When the number of columns changes, the reader's place stays. A visible card or
  row with the keyboard focus goes to the first visible line; otherwise a list at
  the top stays at the top, and a scrolled one keeps its first visible skill.
- A card is never rebuilt when it moves to another place. Focus, an open menu
  and the failure flash stay with the skill.

Rules:

- Do not put cards inside cards.
- Do not turn whole page sections into floating cards.
- Keep repeated rows more compact than standalone cards.
- Favor borders, separators, and subtle surface shifts over extra padding.
- Add explicit bottom spacing inside scroll areas when content can be clipped.

### Container tiers

A pane, a card or a toolbar drops words by its own width, not by the width of the
window. Two tiers have names, so the same width means the same thing everywhere:

| Tier    | Below | What goes                                                    |
| ------- | ----- | ------------------------------------------------------------ |
| narrow  | 30rem | Second-rank words: `Copy…`, the words of the `+N` notes      |
| compact | 24rem | Icons beside words, or words beside icons; one meaning stays |

Write `@max-narrow:` and `@max-compact:` (`@max-compact/toolbar:` for a named
container), and `@container (width < theme(--container-compact))` in `globals.css`.
A tier that only one component needs, such as the 9rem of `HealthWidget`, stays a
number there.

## Shape and Radius

Current root radius is `--radius: 0.5rem` (8px).

| Element                          | Radius             |
| -------------------------------- | ------------------ |
| Dense buttons, inputs, rows      | 6px (`rounded-md`) |
| Cards, widgets, panels           | 8px (`rounded-lg`) |
| Dialogs, toasts, larger overlays | 8-12px             |
| Swatches, avatars, dots          | Fully circular     |

Rules:

- Default to 6-8px in the app shell.
- Avoid pill shapes except for filters, status chips, and color swatches.
- Avoid large 16-24px radii inside operational panels.
- Radius should clarify grouping, not soften every surface.

## Depth and Elevation

The app should feel layered, not shadow-heavy. Use Material-inspired elevation
as a mental model: surfaces higher in the interaction stack may receive more
separation, but ordinary panels should stay flat.

| Level     | Use                             | Treatment                                      |
| --------- | ------------------------------- | ---------------------------------------------- |
| Surface 0 | App background                  | Transparent Electron canvas / `--background`   |
| Surface 1 | Sidebar, Inspector, widgets     | `--card`, border, no heavy shadow              |
| Surface 2 | Hovered rows, active selections | Tint or border change                          |
| Surface 3 | Popovers, menus, dropdowns      | `--popover`, border, subtle shadow             |
| Surface 4 | Dialogs, toasts                 | Strongest shadow, backdrop or visual isolation |

Rules:

- Default cards should prefer border + surface color over `shadow`.
- Shadows should be soft and sparse, reserved for floating UI.
- Hovering a row should not "lift" like a marketing card.
- If introducing shadow tokens, keep them app-wide and named by elevation.
- Use inset highlights sparingly for macOS-style window polish.

### Window opacity

- Settings → Appearance offers **Entire / Section**. Entire applies one background
  percentage to all three panes; Section controls **Left**, **Center**, **Right**.
  Every range is **0–100%**, default / Reset **100%**. Preserve hidden mode values;
  each Reset changes only its own value. Show and announce the same percentage.
- Native window opacity is always **1**. Paint pane backgrounds on a clear root
  using inherited `--window-surface-opacity`; never fade a pane or window ancestor.
  Both modes use a transparent native canvas without vibrancy: desktop detail
  must stay sharp, not disappear behind a frosted material. Never change Electron's `contentView` background.
- Background, card, muted, secondary utilities apply the pane alpha to their
  background colors. Paint structural pane backgrounds once; Reading Mode
  inherits the inspector backplate rather than stacking full-size fills.
  Text / icons, borders, solid action fills, and inverse labels keep their opacity.
- Text-specific utilities strengthen muted, semantic, and fixed-color text as
  transparency increases: strength `min(1, (100 - percent) / 15)`, dark target OKLCH
  L ≥ 0.85, light target L ≤ 0.35. Never weaken an already stronger lightness.
  At 100%, preserve the existing palette exactly. Route new colored text through
  this common token path; do not add individual text correction components.
- At **85–100%**, normal and supporting text must clear **4.5:1** on white and
  black backdrops. Below 85%, foreground opacity and corrected colors stay fixed;
  contrast depends on the actual desktop. Do not clamp the slider to 85% to
  satisfy synthetic contrast checks. Verify 45–65% over a detailed wallpaper
  in a visible macOS window so transparency remains a real, usable effect.
  Semantic colors must retain AA where the opaque palette clears AA; where the
  existing palette falls below AA, do not lower its contrast. An arbitrary
  opaque ratio (e.g. bright yellow on black) cannot always be retained when
  white shows through, even with white text. Existing disabled / discovery
  opacity states retain their semantics and are not multiplied by this setting.
- Settings, portals (menus, dialogs, notifications), and code (including
  Markdown blocks and inline snippets) own opaque surfaces. Reset both background alpha and text
  correction at `.opaque-surface`. Keep sticky line-number backplates opaque.
- Register the background property for a **150ms** interruptible CSS transition.
  Respect reduced motion; text never fades during intermediate frames.
- Commit ranges on pointerup, keyup, and blur; debounce continuous changes only.
  Reset saves immediately. An external update cancels an obsolete pending draft.
  Delayed acknowledgements of this window's earlier saves must never cancel a
  newer draft; suppress superseded self-notifications while keeping other windows
  and the sender's latest save synchronized.
  Preload tags each save before IPC dispatch and filters self-notifications again
  on receipt, so an older notification already in transit cannot cancel a newer edit.
  Save failures show a themed toast in either window. Main sends its current
  canonical values to the sender of the latest failed request; superseded failures
  send no self-notification. Renderer fallback recovery applies only if no newer
  local edit or broadcast has arrived.
- Keep Section controls aligned in the standard 800 × 600 Settings window with
  a minimum 24px range hit area. Verify CSS color math separately from visible
  macOS compositing, and inspect recorded transition frames.

### Background Gallery

This is the implemented gallery contract. Keep the existing opacity rules above.

- Appearance owns the current preview, Choose background, Crop, Clear, layout and
  opacity. Browse in a dedicated opaque dialog with Built-in / Unsplash / Your
  images tabs. Do not duplicate opacity or layout controls inside the gallery.
- Bundle four credited photos. Local uploads accept static JPEG, PNG and WebP,
  at most 20 MiB and 80 megapixels. After orientation, both the source and accepted
  crop need a long edge of at least 1920 px and a short edge of at least 1080 px;
  never enlarge a small image merely to satisfy these limits.
- Separate focus, draft selection and Applied. Selecting a photo previews it;
  only Apply changes the workspace. Keep credits outside the selection button
  on opaque captions, with accessible photographer/Unsplash links.
- Before Apply is dispatched, Cancel discards the draft; cancelling a new upload
  restores the previous image/crop. During the acceptance handshake show Starting
  and Close, then application progress; closing Settings does not stop accepted
  work. Retain the
  previous image on failure and offer Retry. Do not show invented percentage
  progress or stale outcomes from superseded actions.
- At active-mode 100%, explain that the selected image is hidden and link to the
  opacity control. The first successful Apply changes Entire 100% to 60%, or all
  three Section values to 60% only when all were 100%. Preserve custom values and
  the hidden mode. Commit this one-time flag, opacity and image together;
  subsequent selections and Clear never silently change opacity.
- One image layer sits behind all three panes. Fill, Fit and Tile use only the
  accepted crop; Fit letterboxing and Tile repetition must not expose discarded
  pixels. Foreground opacity and opaque menus, code and dialogs keep the rules
  above.
- The main-window credit sits right-aligned in an in-flow footer of the rightmost
  visible pane, the Inspector or, while that is hidden, the list, so it owns the
  window's bottom-right corner. Never float it over panel content: that
  corner hosts panel controls. While the image fails to load, hide the credit and let the Retry
  notice own the corner.
- Crop uses a fixed ratio frame, image movement and zoom; show real source-pixel
  dimensions and an inline reason for invalid Apply. No nonfunctional resize
  handles. Reset restores the full image. Keep editor controls outside the image.
- Preserve the 600×400 Settings minimum. Clamp dialogs to the window, keep their
  header/footer reachable, and scroll central content. Avoid nested page/gallery
  scrolling. Restore focus and scroll when returning from Crop. Before a focused
  row leaves the virtual range, hand focus to the stable gallery container;
  keyboard navigation renders its destination first. Query, tab, view, resize or
  focus-owner changes cancel obsolete focus requests. Expose Load more / Retry.
- Online browsing starts when Unsplash is opened. Preserve loaded pages and
  selected drafts through crop return; Refresh starts a new first page. Keep
  existing photos after a later-page failure. Offline, quota and unconfigured
  provider states offer useful recovery and keep Built-in / Your images usable.
  An unavailable selected image retains its source and offers Retry image;
  ordinary operation updates do not repeatedly reload the current image.
- Reuse existing desktop tokens and components. Override scale/slide motion only
  for the crop surface to keep geometry stable; reduced motion removes the fade.
- Name removal scope before confirmation: app-owned copy, external original
  untouched, current background cleared if active. Clear and Remove remain
  distinct actions; no silent upload-library deletion.

### App icon picker

- The last row of Settings → Appearance: 21 native radio buttons in one group, each a
  tile with a 64px thumbnail and its name below in `text-xs`. A choice applies and
  saves at once.
- Tiles fill the row (`minmax(96px, 1fr)`, 12px gap). The checked tile has the primary
  border and ring, like a photo in the background gallery; the focused tile has the
  focus outline.
- The help line below the tiles says how to keep the icon after quit when an older
  version put the app in the Dock.
- A Dock image has a transparent margin: 412px of picture in 512px. Without it the
  icon is larger than its neighbours while the app runs. Thumbnails have no margin.

## Motion

Motion should clarify cause and effect without making the app feel animated.
Borrow Material's timing discipline, but tune for desktop: fast, simple,
interruptible.

| Motion                      | Duration  | Easing                         |
| --------------------------- | --------- | ------------------------------ |
| Hover/focus color           | 100-150ms | linear or standard             |
| Row state, badge, tab color | 120-180ms | `cubic-bezier(0.4, 0, 0.2, 1)` |
| Popover/dialog enter        | 150-200ms | decelerate / ease-out          |
| Popover/dialog exit         | 100-150ms | accelerate / ease-in           |
| Panel show/hide             | none      | instant; see below             |
| Progress width              | 250-350ms | ease-out                       |

Good motion candidates:

- Tab indicator and selected row color.
- Dashboard widget add/remove in edit mode.
- Undo toast entrance and countdown progress.

Showing and hiding the Inspector is instant. An animated width would pass through
every column count on the way and move the cards at each one.

Avoid:

- Decorative background movement.
- Hover scale on dense controls.
- Bouncy easing.
- Animations that delay destructive actions or bulk workflows.
- Flashing a plain or unstyled state while re-rendering already-styled content
  (theme swap, syntax re-highlight, re-fetch of a painted view); see Code theme (#221).

Respect `prefers-reduced-motion`; transitions should be removable without
changing layout or meaning.

## Component Styling

### Buttons

The size scale lives once in `button.tsx` (cva `size` variants); this table
mirrors it exactly. On a pointer-driven desktop the visual height **is** the hit
target. Use a token below. Never set a height outside this scale, by class or by
inline style (see Target sizing).

| Variant   | Class        | Height | Use                                            |
| --------- | ------------ | ------ | ---------------------------------------------- |
| `xs`      | `h-6 px-2`   | 24px   | Inline / metadata-dense actions (AA floor)     |
| `sm`      | `h-7 px-2.5` | 28px   | Row tools, toolbar buttons, filters            |
| `default` | `h-8 px-3`   | 32px   | Primary and secondary actions (Cleanup)        |
| `lg`      | `h-9 px-4`   | 36px   | Prominent / isolated hero CTAs                 |
| `icon`    | `size-7`     | 28px   | Icon-only buttons (close, settings, row tools) |

Base (all variants): `text-control`, `rounded-md`, 16px glyphs (`[&_svg]:size-4`),
`focus-visible:ring-1`.

Rules:

- **Filled buttons are flat** — no `shadow`/`shadow-sm` on default, secondary,
  outline, or destructive. Convey state with surface + border + hover tint, not
  drop shadow (see Depth and Elevation). "Chunky" = tall + heavily padded +
  raised; the refined scale removes all three. Shadow is reserved for floating UI
  (popovers, dialogs, toasts).
- An `outline` button takes the fill of the pane it sits on, so only its border
  sets it apart at 100% opacity. The variant's `bg-background` fits the Installed
  pane; on the sidebar and Inspector (`--card`) add `bg-card`. A `--background`
  fill there reads as a near-black box in dark mode.
- `default` (32px) is the baseline for text buttons. Reach for `lg` (36px) only
  for an isolated hero CTA; use `sm` (28px) in dense toolbars and row tools.
- Icon-only buttons are `icon` (28px) by default; drop to `size-6` (24px, the
  WCAG 2.5.8 AA floor) only for genuinely dense rows. Never go below 24px.
- Exception (owner decision, 2026-09-25): the Installed list header is a 36px
  (`h-9`) row that carries `xs` (24px) buttons, not `sm`. It sits directly on
  the list, so it keeps the list's row rhythm instead of a toolbar's; 24px is
  still the AA floor. Do not spread `xs` to other toolbars on this basis.
- If a button feels too tall, use the next size down in the table.
- Prefer lucide icons for tool buttons; glyphs stay 14-16px, not scaled to the
  button. Exception (owner decision, 2027-01-02): the corner buttons of a skill card
  carry an 18px glyph in their 28px box, because they are the main actions of the
  card. A 32px box would leave the name less than 60px on the narrowest card.
- Avoid multiple primary buttons in one region.
- Destructive buttons must be visually explicit and never rely on icon alone.

### Inputs and Search

- Height: 32px (`h-8`) for standard fields; 36px (`h-9`) only for a prominent,
  isolated field. Match the adjacent button scale so a field and its submit
  button align to the same height.
- Use border + muted background, not heavy inset shadows.
- Placeholder text must stay lower contrast than real values.
- Search should feel command-palette-adjacent: compact, keyboard-first,
  immediately scannable.
- Installed search uses one field for skill name, repository, and description.
  An exact name appears first in either sort direction. Repository suggestions
  complete the query, and the separate repository filter limits its scope.
- The repository filter has one set of ticks and two modes. `Include` shows only
  the ticked sources; `Exclude` hides them. Each mode row carries its short
  explanation, because the skill type menu uses the same two words for groups
  that are active together. Skills with no recorded repository are the last row,
  `Local`, and `Local` is never counted as a repo.
- An exclusion is one `FilterPill`, however many sources it holds:
  `Showing skills except … · N hidden`, with `Clear`. The names truncate; the
  hidden count and `Clear` never do. Below 24rem of the pill's own width the
  names become `sr-only`.
- Every other `FilterPill` drops the words `Showing skills` to `sr-only` below
  the same width, so what the filter is about, such as `for Claude Code`, stays
  readable. Text that repeats gives way before a name does.
- A menu whose list can outgrow the window takes
  `max-h-(--radix-dropdown-menu-content-available-height)` with `flex flex-col`.
  Only the list part scrolls (`min-h-0 overflow-y-auto`), so modes and actions
  stay on screen. A search field for that list sits directly above its rows, below
  the modes and actions, which it does not narrow. It has the focus when the menu
  opens and gets it back when the pointer leaves an item. Text goes to it from every
  item, ↑ and ↓ stop at it, and Tab goes from one part of the popup to the next. Its
  text starts in the column of the names. Without a match one muted line says so. The
  popup is a `dialog` and its lists are the `menu`s, because a `menu` must not hold a
  text field (`SourceRepositoryFilterMenu`).
- Inline suggestion lists (including Installed search) reuse the menu
  surface — `rounded-md border bg-popover p-1 shadow-md`, `max-h-60` with
  vertical scroll — anchored directly under the field with `mt-1`. Follow the
  ARIA combobox pattern: `role="combobox"` + `aria-expanded` on the input,
  `role="listbox"` / `role="option"` on the list, keyboard cursor via
  `aria-activedescendant` (ArrowUp/Down wrap, Enter picks, Escape closes the
  list before it clears the field). Highlight the active option with
  `bg-accent`, never a second focus ring; options stay unfocusable so focus
  never leaves the field.
- Reset native form chrome to the token palette. macOS Chromium renders the
  `type="search"` clear control (`::-webkit-search-cancel-button`) in the system
  accent (blue), which breaks the muted OKLCH surface. `globals.css` recolors the
  pseudo-element for every search field: `appearance: none` + a masked SVG in
  `--muted-foreground`, `--foreground` on hover. One click still clears.
- A native `<select>` in Settings is `SettingsSelect`: the menu stays native, the
  arrow is drawn 12px from the right border.
- A placeholder is never cut. The Installed search has 178px for it in an 800px
  window, so it is `Search skills or repos`; the accessible name and the `title`
  say that the search covers name, repository, and description.
- The filters of the Installed toolbar are one group: the same `outline` button,
  `FILTER_TRIGGER_CLASS`, in one box that never wraps inside, so no filter ever
  stands alone on a line. Below 24rem of the toolbar's own width they drop the icon
  and use the short name of the filter (`Category`, `Repo`, `Type`, `Orphan 2`). An
  icon alone would not say what the button filters.
- An unused filter says what it covers (`All types`, not `All`). An active one shows
  its value, truncated last, on the `bg-primary/20` tint of a selected segment, with
  `foreground` text: `text-primary` is gray in the neutral themes and looks disabled.
  In a narrow toolbar one shown repository keeps the word `Repo`, because the pill
  below names it and the category beside it needs the room.

### Tabs and Segmented Controls

- Tabs and segmented-control items are 32px (`min-h-8`, or ToggleGroup
  `default`); use the `sm` size (28px) only inside an already-dense popover or
  a pane-chrome view switcher (see the exception below).
- Tabs should be compact and stable.
- Use underline, border, or subtle background to communicate selection.
- A selected segment is a `bg-primary/20` tint with `text-foreground`; the others
  are `text-muted-foreground`. Border and dividers stay `border-input` in every
  state, with no shadow and no solid accent fill.
- Do not increase container height on hover or active state.
- **Mutually-exclusive single-select toggles use the connected (border-collapsed)
  style — render `SegmentedControl`
  (`apps/desktop/src/renderer/src/components/shared/segmented-control.tsx`), not a
  bare `ToggleGroup` with hand-rolled rounding.** Segments share one continuous
  border (`gap-0` + collapsed inner borders/corners) so 2, 3, or 4+ options read
  as a single control. Do not put gaps between segments, and do not wrap them in a
  separate padded "tray" (`p-0.5` + muted background) — the shared border is the
  grouping affordance. The component owns the Radix empty-string deselect guard
  so exactly one option stays selected. (Linear, macOS System Settings, Codex desktop.)
- A segmented control sits left-aligned under its own label, sized to its
  content — it does not stretch full-width or center in the row. Stretching reads
  as a primary tab bar; a secondary setting toggle should stay a compact,
  left-anchored affordance (`SegmentedControl` is left-aligned by default; pass
  `fullWidth` only when the control is the row's primary affordance and should
  fill it, e.g. a modal's full-width choice). (macOS System Settings, Linear
  preference toggles.)
- Exception for pane-chrome view switchers: a `SegmentedControl` that changes
  the presentation of the same content inside a pane (e.g. the file preview's
  Code/Reading mode — not a sort/filter scope toggle) may use `sm` and sit
  right-anchored in the pane's slim toolbar — it belongs to the view it
  switches, not to a labeled setting row. Prefer reusing chrome that already
  exists (e.g. a tab strip's trailing edge); when no existing row can host it,
  a dedicated single-purpose ≤40px strip may be introduced. Do not spread `sm`
  or right-anchoring to other controls sharing that strip on this basis.
  (Xcode / VS Code view toggles.)
- Keep Radix roles in mind when testing: some toggle groups expose `radio`.

### Lists and Rows

- Rows are the primary information surface.
- Use 36-44px row heights in content lists, depending on density and interaction
  complexity. This is reading density, not a target size.
- One-line sidebar rows, such as `AgentItem`, are 32px (`min-h-8`): the height
  AppKit gives a medium sidebar row on macOS 27, with room for the 24px row menu.
  The counts give way before the agent's name does, and the tooltip repeats them.
- An agent that is not installed has the same muted text as the counts, without an
  extra opacity: the list tells its state, and at half opacity the names fell to
  1.7:1. Many such agents share one closed line, `70 not installed`, in the sidebar
  and in Agent Coverage. Never repeat the state on every row.
- Status should be visible from peripheral vision through color, text, and
  spatial placement.
- Hover should clarify clickability through tint, not depth.
- Selected rows need stronger contrast than hover rows.
- Row and card corner actions follow a visibility asymmetry by intent — match
  the affordance to whether the action helps or harms:
  - Destructive actions (delete, unlink) stay hover/focus-revealed
    (`opacity-0 group-hover:opacity-100 focus-visible:opacity-100`). They must
    not advertise themselves at rest; a quiet corner avoids accidental clicks
    and visual noise. (Linear, Finder, VS Code, GitHub issue rows.)
  - Non-destructive value-add actions (bookmark, pin) keep a quiet
    always-visible rest state that lifts to full on hover/focus: `opacity-80` in the
    corner of a skill card, which can lie on a photo, and `opacity-40` elsewhere.
    For an action the user benefits from finding, discoverability outranks
    restraint — hidden-until-hover hurts it. (Notion, GitHub favorite/star.)
  - Reserve overlay space with padding so revealing a corner action never
    shifts the row's content (zero-layout-shift); align overlays to the title
    row, not the card's raw top edge. Only the title line reserves it, because
    only that line is as high as the buttons. The lines below use the full
    width of the card.
  - The corner row ends 8px from the border of the card. An action that is off for
    now keeps its place, so the others never move. The hint of a corner button opens
    above it: at its side it would lie on the next button and take its clicks.
- The corner of a skill card holds Protect, Bookmark and the X, and no button with a
  word. `Copy…` and `Create symlink…` are in the menu of the card, in the global view
  and in an agent view:
  - Copy needs a real folder. Create symlink needs a folder or a working link; on a
    linked card it repeats that link. Beside a source folder that is itself a symlink
    there is no Unlink, so there is no Create symlink either. A card that neither works
    for has no menu: a context menu hides what it cannot do (Apple HIG).
  - It opens at the pointer, or below the focused control with Shift-F10 and the
    ContextMenu key. The card keeps its hover look while the menu is open.
  - The Tree row has the same two items in its `…` menu.
  - The word for it is never `Add`: one action copies a folder, the other creates a
    symlink.
- A card reads as three groups: name and description, repository, status. The
  repository line is 6px below the description and 7px above the badges, both lines
  are 24px high, and the room below the last line equals the room above the name
  (within 4px). With a two-line description a card is 158px in the global view and
  130px in an agent view. The heights live in `globals.css` and `SkillCardGrid.tsx`;
  change them together.
- The Installed list is virtualized with computed row heights, so a card's
  height must not depend on its width. One-line metadata (the status badges,
  the `Not linked` note) stays on one line in a narrow column
  instead of wrapping. A line that holds a
  value of any length, like the source repository, truncates at the text
  column instead (its `title` keeps the whole value), since a long value
  would run past the card. Check these lines in the minimum window, where the
  row checkbox gutter leaves the text column narrowest. Space stacked blocks
  with padding where a margin could collapse into a neighbor's, since a
  collapsed margin quietly shortens the card against its row slot.
- A skill card is a `@container`, and its title row has a compact tier below
  24rem (384px) of card content width — `@max-` queries the content box, so
  the border-box trigger is ~386px. Cards that share a line are usually in this
  tier: 342px, 379px and 347px in a 1728px window with 2, 3 and 4 columns. The
  widest single column in it is a ~418px panel, and at the 264px panel floor the
  card is ~232px. In it the word badges
  (`inaccessible`, `orphan`, `unreadable`) and the
  `G-Stack` label collapse to icons — the words go `sr-only`, so accessible
  names and `title` tooltips carry the meaning, mirroring the list header's
  tier contract. The `Protected` and `Needs repair` badges go away instead: as an
  icon each would repeat the shield button of the same row, and at 232px that
  second shield cut the name `rex` to `r…`. A badge may never cost the name what
  another control in the row already says. Collapse horizontally only: the card's height must never
  depend on its width.
- In the compact tier the title line belongs to the name and the corner buttons.
  `G-Stack` stands at the end of the last line instead: the status line, or the
  source line where an agent view has no status. A bookmark without a category shows
  its tag icon only. So at the 264px panel floor a name keeps at least 60px beside
  three corner buttons.
- A skill name cut by a narrow card keeps the whole name in its `title`.

### Bulk Selection

Selection is modeless: there is no Select/Cancel mode. A 36px list header sits
above the list, outside its scroller, so it never scrolls away. (Linear, Gmail,
Finder list view.)

- The header shares the rows' columns. Its left inset is a card's 1px border
  plus 16px padding, so the master box sits on the row checkbox column and
  `N selected` / `Name` start on the title column. Its right edge reserves the
  list's scrollbar gutter plus the row inset, so it ends where the cards end.
  Inside a card, everything after the checkbox (title, description, source,
  and the global-view status badges) stays in the title column; nothing wraps
  back under the checkbox.

- The header's tri-state master checkbox (unchecked / mixed / checked, the W3C
  APG mixed checkbox) lines up with the row checkbox column and shares the row
  boxes' `border-primary` (3:1 at rest); mixed fills like checked. Unchecked or
  mixed selects every visible eligible row, dropping ticks the search hides;
  checked clears the whole selection. It is disabled when nothing is eligible
  (empty list, first scan, or load error) and while a bulk op settles. A
  refresh that keeps rows on screen leaves it enabled.
- Each row keeps its checkbox in a fixed 28px gutter (`size-7`), so the first
  tick never shifts the card's content. The gutter is a layout reservation, so
  the box follows the button scale.
- With nothing selected, row checkboxes stay quiet: hover or keyboard focus
  reveals them (`opacity-0 group-hover:opacity-100 focus-visible:opacity-100`).
  Once any row is ticked, every row shows its box, so the user can audit what
  the header will act on. At rest, a disabled box reveals on hover only.
- A ticked row tints `border-primary/40` with a 5% primary wash, so the batch
  reads at a glance without hovering. The inspected row keeps its full
  `border-primary`, which outranks the tint when a row is both.
- A tint on a card sits on top of its surface and never replaces it: layer the
  wash as a background image (`bg-linear-to-r from-primary/5 to-primary/5`).
  A `bg-primary/5` color would drop `bg-card` through tailwind-merge, and the
  ticked card would read as a hole in the list.
- The header swaps on the selection alone. At rest it shows the `Name` sort
  toggle and the visible count. Selected, it shows `N selected`, the `+N hidden by filter` / `+N not eligible` indicators,
  then Copy… (global view), the primary Delete/Unlink, and Clear with its
  `Esc` hint. The header tints `bg-primary/5` while anything is selected.
- When that swap removes the control that had keyboard focus (Clear, or ⌘A /
  Esc pressed from a header button), focus moves to the master checkbox, the
  one control both states share. Focus outside the header stays where it is.
- The header is an `@container` row that never wraps, in three tiers. From a
  30rem content width up (full) every label shows. Below 30rem (narrow), the primary
  shortens to `Delete N` / `Unlink N` as soon as an indicator is there, Copy
  turns into a 24px icon-only button and the indicators keep only their
  numbers, each led by a 10px glyph in place of the `+` — a funnel for
  hidden-by-filter, a ban for not-eligible — the words become `sr-only` and
  the `title` keeps the whole sentence.
  Below 24rem (compact) the summary becomes screen-reader-only, the primary
  label shortens to `Delete N` / `Unlink N`, and Clear becomes a 24px icon-only
  button. Accessible names stay the same in every tier, and a control that
  drops its visible label always has a tooltip naming the action. With every
  selected row hidden the primary says only its verb and is disabled; its tooltip,
  which also opens while it is disabled, says why.
- In every tier the `N selected` count and the indicators' `+N` numbers stay
  whole. When the row runs out of room, the indicator words give way first
  (their `title` keeps the sentence), then the primary label truncates (its
  tooltip keeps the whole action).
- The tiers key off the header's content box, not the window. At the default
  50/50 split that box is (window − 272px sidebar) / 2 − 57px, so the 1200px
  default launch window is narrow, 1100px and the 800px minimum are compact,
  and the full tier starts near a 1350px window. Check all three tiers when the
  header's contents change.
- Shortcuts: ⌘A selects every visible eligible row and Esc clears a non-empty
  selection (Esc at 0 selected is left to the rest of the app). Both stand down
  inside text fields, where the search box keeps native select-all, under open
  dialogs and menus, and while a bulk op settles. ⌘A also leaves the
  Inspector's text to native select-all, and an Esc that an overlay already
  handled (the one that dismisses a dialog or menu) never also clears the
  selection. A tooltip does not count: one Esc hides it and clears the
  selection. ⌘⇧A, Deselect All in other Mac apps, selects nothing.
  ⌘-click toggles a row and ⇧-click extends the range from the anchor over
  eligible rows; a plain click still opens the details, in the Inspector or, while
  that is hidden, in the details modal. Any click on a card
  or its checkbox takes the keyboard out of the search box and the Inspector,
  so the next ⌘A or Esc reaches the list.
- The master checkbox tooltip names the key that does what a click would do
  right now: ⌘A when unchecked or mixed, Esc when checked, and no key while it
  is disabled.
- After a header-started Delete or Unlink settles, only the rows the user can
  retry stay ticked. A card's own Delete leaves the other ticks alone. All bulk
  ops share one busy flag, so while one runs a card's Delete and Unlink do
  nothing and the Dashboard's symlink cleanup keeps its Clean button disabled.

### Empty States

- The **not installed** agent disclosure has a sibling overflow menu matching
  the hidden-agent section. Its cleanup reviews and trashes only empty,
  independently owned parent folders (for example `~/.cline`), with exact paths
  and skipped counts. Preserve folders containing files, settings, history, or
  a skills directory; disable the action when none qualify. Recheck emptiness
  at execution. Cancel returns focus to the menu; cleanup returns it to the
  Agents heading. The not-installed list remains a catalog of supported agents.

- Empty-state prominence scales with severity. Match the treatment to whether
  the empty is expected or a failure:
  - Expected / transient empties (a search with no matches, a freshly filtered
    list) stay to one quiet muted line. A zero-result search is a normal outcome
    — typos, narrow queries — not an error, so it must not look like one.
    (Spotlight, Linear, Raycast keep search misses understated.)
  - Rare / terminal failures (network error, skill list unavailable) earn the
    fuller icon + heading + description treatment, because they signal that
    something actually broke and may need user action.
- An empty state names the next step. An agent without skills offers
  `Cleanup missing skills…`; a skill type that leaves an agent view empty offers `Show all types`.
- Never dress an expected empty as a failure: no `h-12` icon or `text-lg`
  heading for a search miss. This is the operational reading of principle 5's
  "no noisy empty states."
- Search-miss empty state pattern: a small muted icon (`h-8 w-8
text-muted-foreground/40`), one `text-sm text-muted-foreground` line echoing
  the query in quotes, and an optional ghost "Clear search" CTA. The key
  constraint is `text-muted-foreground` (never `text-foreground` or
  `font-medium`) — the message must recede, not compete.
- When only the repository filter keeps the list empty, say so before any other
  cause: a second muted line, `1 match is hidden by the repository filter`, and
  a ghost `Show it` (`Show them` for more) ahead of `Clear search`. `Show it`
  turns that filter off and keeps the search, so the list shows exactly the
  announced number. This is the one empty state with two lines and two buttons.
- The empty list scrolls (`h-full overflow-y-auto`): in a short window the
  filter pills can leave less height than the message needs.

### Hover And Focus Fills

`accent` is a mid gray in the neutral themes. Only `accent-foreground` can be read
on it: `foreground` falls to 2.5:1 and `muted-foreground` to 1.2:1.

- `bg-accent` always comes with `text-accent-foreground` for the same state. The
  ghost and outline `Button` and the menu items bring both. Do not override their
  hover or focus text; set `text-muted-foreground` for rest only.
- Rows, tabs and swatches: `hover:bg-muted`.
- Small buttons on a row or card that has a tint of its own:
  `hover:bg-foreground/10 hover:text-foreground`. It shows on every surface.
- Destructive menu items: `focus:bg-destructive focus:text-destructive-foreground`.

`accentFill.test.ts` checks the first rule over all components.

### Keyboard Shortcut Hints

Inline `<kbd>` badges communicate keyboard shortcuts without changing behavior.
Use them on toolbar buttons where the shortcut is non-obvious:

- Typography: `text-micro font-mono leading-none`
- Surface: `rounded border border-current/25 px-1 py-0.5`, with no fill. The
  chip takes the control's text color, so it stays legible on the control's
  hover and pressed fills; a `bg-muted` chip turns into a dark smudge on a
  ghost button's `hover:bg-accent`
- Opacity: `opacity-60` — hints recede; they are not the action label
- Placement: after the button text label. A Button's own `gap-1.5` spaces it;
  add `ml-1.5` only where the parent has no gap
- Accessible name: always add `aria-label` on the parent button to pin the
  stable accessible name independently of the `<kbd>` text content, which would
  otherwise inflate the name and break `getByRole` queries
- Truthfulness: a hint names the key that does what a click on that control
  would do right now, so it changes with the control's state, and a disabled
  control shows no hint
- Inside a tooltip, which is always `bg-slate-700` with white text and never
  changes fill, the chip may take a faint fill: keep the typography and
  padding above, use `border border-white/20 bg-white/10` with `text-white/80`
  in place of the opacity, and `ml-1.5`, since tooltip content has no gap

### Loading and Skeletons

- A fixed-shape skeleton — not a single "Loading…" text line — is the default
  first-load placeholder for any list or panel whose populated layout is known.
  Mirror the populated layout (same row count, same chip / text / trailing
  structure) so the panel does not reflow when real data lands. (Linear, GitHub,
  Vercel load lists this way.)
- A skeleton is silent to assistive tech: the visible "Loading…" text it
  replaces was announced; pulsing bars are not. How to restore the announcement
  depends on whether the skeleton is a **primary loading surface** or a
  **decorative one in a dense grid**:
  - **Primary loading surface** — a main panel or list the user is actively
    waiting on (e.g. the skill list). The skeleton container MUST carry
    `role="status"` plus a descriptive `aria-label` (e.g. "Loading skills"),
    and the inner placeholder rows are `aria-hidden`. Swapping
    announced text for a bare skeleton here is an accessibility regression.
  - **Decorative skeleton in a dense widget grid** — many small widgets loading
    at once. It MAY instead be fully
    `aria-hidden`, because announcing each of N silhouettes would fire a burst of
    competing "Loading…" messages; the surrounding region's own status copy
    covers the wait. Pick one mode — never put `role="status"` and `aria-hidden`
    on the same element (they contradict).
- A panel that renders a skeleton must actually request its data. A skeleton with
  no fetch behind it is a permanent broken-looking spinner; own the fetch on
  mount (guarded by a cache TTL) wherever the populated state is the intended
  resting state.

### Cards and Widgets

- Removing an action must remove its trigger and explanatory copy together.
  Keep surviving actions in their existing layout, and preserve their accessible
  names, keyboard order and neutral visual weight.

- Use cards for repeated standalone items, dashboard widgets, dialogs, and
  genuinely framed tools.
- Keep cards at 8px radius unless a local component already establishes a
  different standard.
- Avoid marketing-card behavior: no hover scale, no large glow, no decorative
  gradient borders.
- Widget headers should stay compact and stable, typically 32-36px. Below 8rem the
  header drops its icon, so the name of the widget stays whole.
- A number says what it counts, on the screen and not only in a tooltip, wherever two
  numbers could be compared. Skill Stats says `skills in all folders`, because the
  sidebar and the list count `~/.agents/skills` only. Symlink Health gives the lock
  records a line of their own, `2 lock records to prune, 13 need attention`: they are
  not symlinks, and the percentage does not count them.
- A list that names the agents which hold a link names the source folder
  `~/.agents/skills`, as its card in the sidebar does. It comes first, because it is
  not an agent.
- Widgets that share a row of the first layout have the same height.

### Toggleable Protection Controls

Row-level controls (Protect, bookmark) that exist to guard or save state use a three-level opacity progression:

- **Rest (off):** `opacity-80` on a skill card, always visible — non-destructive value-add actions remain discoverable at rest per the visibility-asymmetry rule. Hover-only discovery is below the quality bar set by top-tier apps.
- **Hover (off):** `opacity-100` while the card is hovered, plus the fill of small buttons (`hover:bg-foreground/10`) on the button itself.
- **Active (on):** `opacity-100` + semantic color (`text-foreground` for Protected, `text-primary` for bookmark), which hover keeps — the engaged state must be unambiguous. Protected also adds a compact `Protected` badge beside the item name wherever its word fits; a shield alone is too easy to misread as a passive icon.
- **Broken (on, but not working):** `opacity-100` + `text-needs-review`, with an amber badge that names the problem (`Needs repair`).

One name per state, everywhere: `Protect` / `Unprotect` / `Protected`. Never `Lock`: the skill lock is another thing.

A control whose effect the user cannot see or guess opens an explanation first. The shield never changes anything by itself: it opens the Protect dialog, in every state. The dialog says what is blocked, what is not, and what still works, in that order, and names the folders. Show the control only where it can do something: a downloaded skill has no shield, and the corner closes the gap.

| State        | Icon          | Tooltip                                      |
| ------------ | ------------- | -------------------------------------------- |
| Not on       | `Shield`      | `Protect from deletion…`                     |
| Protected    | `ShieldCheck` | `Protected — open for backups and Unprotect` |
| Needs repair | `ShieldAlert` | `Needs repair — open to protect it again`    |

In the global Skills view and in an agent view, a protected row keeps its destructive action slot visible as a muted (`opacity-40`), focusable `aria-disabled` control with the accessible label `Delete ${skill.name} unavailable while protected` and the tooltip `Unprotect to delete`, or `Unprotect to unlink` for a link. Its styled tooltip must open on pointer hover and keyboard focus. Do not remove the control from the layout: disappearance makes users diagnose a missing action, while a stable disabled slot plus the `Protected` badge makes the cause and recovery path explicit. The active protection still blocks the handler and bulk-delete path; this treatment changes explanation, not safety.

### Notices Above the List

A strip above the list says something that no row can say, because the thing has no row: a protected skill whose folder is missing, or a backup record that cannot be read. It sits below the filter strips and shares their shape: `px-4 py-2`, one short sentence, its actions at the trailing edge.

- Amber (`bg-warning/10`, icon `text-needs-review`) for something that needs a decision. It stays until the cause is gone, so it has no close button.
- `bg-primary/5` for something to read once, such as the result of an upgrade. It has a close button.
- The skill lock notice of the Dashboard follows the same idea in the Inspector: below
  24rem its text gets the full line and the button goes below it.
- Several strips stack and scroll inside 40% of the window height, so the list stays usable. One accident can take ten skills, so keep a strip to two lines: in a pane under 24rem only the main action stays, and the dialog behind it holds the others.
- A strip never deletes anything by itself. An action that cannot be undone opens a question first.

### Dialogs, Popovers, and Toasts

- Dialogs should be narrow, task-specific, and action-oriented. Two are reading
  surfaces instead, at most 960×720px: the details modal, which stands in for the
  Inspector, and the skill lock (`SkillLockDialog`).
- A path in a dialog or the Inspector uses `PathText`: monospace, at full length,
  wrapping after a slash and never inside a folder or skill name.
- A question names its object: `Delete release-notes?` for one skill, `Delete 3 skills?`
  with the list of names (`SkillNameList`) for more. The list holds only what the
  action will touch; the text counts what it skips. The message afterwards names a
  single skill too.
- The button says what happens, `Create 27 symlinks` or `Remove 2 records`, not the
  name of the feature. An icon must not contradict it: an action that creates links
  has no eraser.
- A reason that holds for several rows stands once above their names.
- A button that opens a dialog gets the focus back. If it has a tooltip, that opens
  only for `:focus-visible`, so closing with the pointer does not leave it open.
- An open dialog blocks toasts. Only above the details modal do toasts take
  clicks, because a delete can still be undone there and nothing else is asked.
- Popovers should be visually above panels through shadow and border.
- Tooltips keep 8px from the window edge, so one on a control in the corner does
  not look cut.
- Toasts should stay compact, readable, and not shift as timers update.
- Every toast has a 24px close button, 8px from its top right corner.
  `AppToaster` sets it; a toast call never does.
- Use motion only for entrance/exit and progress continuity.
- A toast stays below an open result dialog. Sonner draws toasts above
  everything, but a modal dialog turns pointer events off for the rest of the
  page, so a toast over it hides a button and takes no click.

**Result dialogs.** When an action removes several things, its toast says how
many and has a `View` button that opens the list (`DeletedItemsDialog`). Beside
`Undo` it uses the outline style, so `Undo` stays the first choice.
The list never opens on its own.

- One row per path, in monospace, at full length. A path wraps after a slash and is never cut;
  its last part uses `--foreground`, the folders before it `--muted-foreground`.
- A deleted row has a `bg-destructive/13` surface and a `Minus` icon, like a
  removed line in a diff. No strikethrough: it makes paths hard to read.
- Color never stands alone. The icon changes with the state, and screen readers
  hear `Deleted` or `Restored` before the path.
- List only what the main process says it removed. Kept and failed paths follow
  below the red rows in neutral boxes, and a failure has its reason. A reason
  that holds for a whole group goes into the group header once.
- Say where the things are now, such as the macOS Trash, or that they are gone.
- After `Undo`, a row changes in place to `Check` and `Restored` and loses its
  red surface. Rows do not move or disappear.
- Focus starts on the title, so Return cannot undo by accident.

**Tooltips — styled vs native.** Use the shadcn `Tooltip` component (themed, fast, the app standard) for hints on standalone trigger elements: icon buttons, agent/skill rows, toggles. **Inside an open Radix menu** (`DropdownMenuItem` / `DropdownMenuRadioItem`), use the native `title` attribute instead — a Radix `Tooltip` nested inside a Radix menu fights the menu's focus/pointer trapping, and the app's `Tooltip` is only ever composed on triggers, never on items within open menu content. The skill-type filter's "Unique" radio item uses `title="Available to only one agent"` for this reason. Reserve hints for labels that aren't self-evident; never tooltip self-explanatory items (see Core Principle: "no obvious tooltips").

### Bulk Destructive Dialogs with Skipped Items

When a bulk destructive action will silently skip a subset of selected items (protected, ineligible, stale), surface the skip count as secondary muted copy _before_ the action description:

- Append as a separate sentence in `text-muted-foreground` style: _"N protected skills will be skipped."_ Singular/plural both required.
- If **all** selected items are skipped (e.g. all protected), disable the primary CTA and replace the description with an inline message: _"All selected skills are protected and cannot be deleted."_ Do not open a confirm dialog when the guaranteed outcome is no-op — that is noise (see Linear pattern: inline state, no modal).
- Never silently skip without surfacing a count. Silent skips erode user trust in bulk operations.

### Badges and Status Chips

- Badges are small state summaries, not decoration.
- Keep labels short.
- Do not use badge color without a readable text label.
- Avoid pill overload; repeated badges should feel like metadata.

## Accessibility and Interaction

Baseline:

- All interactive elements need accessible names.
- Keyboard focus must be visible.
- Preserve natural tab order.
- Avoid color-only communication.
- Maintain 4.5:1 contrast for normal text and 3:1 for UI components where
  feasible.
- Icon-only controls need `aria-label`.
- Use native controls before custom roles.
- Do not remove focus outlines without a visible replacement.

Focus indicators:

The shared `button.tsx` is the source of truth — every variant ships
`focus-visible:ring-1 ring-ring` (see Buttons). Use it for any standard button so
the focus treatment is inherited, not re-invented. For focusable elements that
genuinely can't use it (clickable rows, footer links, hand-rolled icon buttons):

- Always pair `focus-visible:outline-none` with a visible `focus-visible:ring-*
ring-ring`, and always use `focus-visible`, never bare `focus` — bare `focus`
  also fires on pointer click, flashing a ring at mouse users.
- Ring width tracks prominence, not a rigid tier: compact in-surface controls may
  match `button.tsx`'s `ring-1`; standalone hand-rolled controls commonly use
  `ring-2` (e.g. `BookmarkItem`, the sidebar gear). Both are fine as long as the
  ring reads clearly against `--ring`. Do not treat a single width as mandatory.
- Full-width or edge-adjacent controls add `focus-visible:ring-inset` so the ring
  renders inside the control instead of clipping against a container border —
  full-width rows (`AgentItem`) and underline-style tabs both use the inset ring. So
  do rows of a scrolling list (`WidgetPicker`), whose edge would cut an outer ring.
- Closing a dialog returns the focus to the control that opened it, or to the list
  area when that control is gone. Radix does this only for a `DialogTrigger`; a dialog
  opened from state spreads `useDialogFocusReturn()` on its `DialogContent`. For a menu
  item the focus goes to the button of the menu, for a row of the Tree to the Tree, and
  for the menu of a card to the control it was opened from, or to the list area after a
  right-click (`setMenuOpener`).
  A menu item opens its dialog in `onSelect`, while it still has the focus.
- A tooltip opens on hover and on keyboard focus, not when a closing dialog or menu
  returns the focus after a click.

Target sizing:

This is a pointer-driven macOS app (mouse and trackpad). Apple's 44pt control
size is the iOS default and is not a rule here, although its Buttons page repeats
it as a general rule. For macOS, Apple's Accessibility page lists 28x28pt as the
default control size and 20x20pt as the minimum. Our floor is WCAG 2.5.8 AA:
24x24 CSS px (`size-6`).

- Standalone icon buttons are 28px (`size-7`, the `icon` variant) by default.
  `size-6` (24px) is the AA floor, reserved for genuinely dense rows; only an
  isolated hero icon control sizes up toward 32px (`size-8`).
- Every control follows the button scale above, and so does any space reserved
  for it (e.g. the 28px row checkbox gutter). Width is scarce in the center list.
- A hidden control follows the scale too. `opacity-0` does not set
  `pointer-events: none`, so a gutter that keeps a neighbouring control
  clickable must clear the hidden box (see `getCardCornerSpaceClass`).
- Dense row controls may show a smaller glyph inside a 24px-or-larger target. An
  invisible `after:-inset-*` halo can extend the comfortable click area, but
  never over a row that is itself clickable: `opacity-0` controls stay
  pointer-active, so the halo would steal corner clicks meant for the row.
- Do not shrink destructive or confirmation controls below the 24px floor.

Quiet resting affordances:

When a non-destructive action uses a muted always-visible rest state (see Lists
and Rows), the resting treatment must not become an accessibility gap.

- Keep the resting opacity high enough that the control never reads as disabled;
  `opacity-40` is the practical floor for a muted-but-discoverable icon.
- Restore full strength on BOTH hover and `focus-visible` — never hover alone.
- The keyboard path must surface the control at full contrast (visible focus
  ring plus full-opacity glyph), so a muted rest state is never the only way a
  keyboard or low-vision user perceives the action.

## Responsive and Window Behavior

Skills Desktop is desktop-first. Optimize for macOS windows rather than mobile
web breakpoints.

Rules:

- Keep the main three-region model: sidebar, content, Inspector. The Inspector is
  the one region the user can hide.
- Panels must remain usable at narrow widths through truncation, wrapping,
  scrolling, or progressive disclosure.
- Text must not overlap icons, counters, badges, or adjacent actions.
- Use stable dimensions for toolbar buttons, counters, tabs, and widgets.
- Avoid viewport-scaled fonts.
- Reflow _inside_ a dashboard widget with a container query (`@container` plus
  `@min-[<rem>]:`), never a viewport breakpoint. The user resizes widgets in the
  grid, and a zoomed-in window can be narrower than a widget, so widget width is
  decoupled from window width: one 800px window can hand the same widget 136px or
  240px. A `md:` rule reads a number the widget never sees.
- A button in a narrow widget drops its icon first, then its second word, which
  stays for screen readers (`Scan issues` → `Scan`). It never becomes an icon
  alone when it can delete something. Below 6rem a headline number is `text-base`.
  The widget body has an 8px scrollbar, so leave room for it (see `HealthWidget`).

## Do and Don't

Do:

- Tighten spacing before adding new visual elements.
- Use one clear primary action per task surface.
- Use borders and tonal surfaces for hierarchy.
- Make hover/focus/selected states consistent across lists.
- Keep animations short and state-driven.
- Use existing shadcn/Radix/lucide patterns unless there is a clear reason.
- Validate UI changes with screenshots or Playwright when the change is visual.

Don't:

- Add decorative gradients, orbs, bokeh, or background effects to the app shell.
- Use marketing hero layouts inside the desktop app.
- Add nested cards.
- Add large shadows to ordinary panels.
- Use hover scale in dense operational UI.
- Change status colors to follow theme hue.
- Introduce a new palette outside the OKLCH token system.
- Make controls taller just to feel "premium"; density is part of the brand.

## Polish Backlog Guidance

When making small visual refinements, prefer this order:

1. Normalize button visual heights and icon-only hit areas.
2. Audit radius usage and bring dense UI back to 6-8px.
3. Replace default card shadows with border plus subtle surface contrast where
   the component is not floating.
4. Add motion tokens for common state transitions.
5. Improve selected, hover, and focus consistency across list rows.
6. Add screenshot-backed before/after notes for visual PRs.

Likely app-safe improvements:

- The refined button scale (xs 24 / sm 28 / default 32 / lg 36 / icon 28) is now
  codified in `button.tsx` and the Buttons table above; new surfaces inherit it.
  Remaining drift work is catching controls whose height is outside this scale.
- Keep standalone icon buttons at the 28px (`size-7`) default — 24px (`size-6`)
  AA floor for dense rows — with a smaller visible glyph and subtle hover
  background.
- Reduce ordinary card shadow intensity; reserve stronger shadows for toasts,
  dropdowns, and dialogs.
- Add 120-180ms color/opacity transitions to selected rows and tabs.
- Add 250-350ms width transitions to progress indicators only when they track
  real progress.

## Agent Prompt Guide

Before changing UI:

1. Read this file.
2. Preserve existing product direction unless explicitly asked to redesign.
3. Inspect the component being changed and match local density.
4. Prefer token-level changes over one-off class churn.
5. For visual changes, describe the intended effect in concrete terms:
   height, radius, contrast, shadow, motion, alignment, or state clarity.

Example prompt:

```text
Polish the Settings sidebar using DESIGN.md. Keep the current layout and dark
technical tone. Reduce visual button height if appropriate, keep icon hit
targets at or above the 24px WCAG AA floor, normalize radius to 6-8px, and
avoid decorative effects.
```

## References

- awesome-design-md: https://github.com/voltagent/awesome-design-md
- Stitch DESIGN.md: https://stitch.withgoogle.com/design.md
- Material Design duration and easing: https://m1.material.io/motion/duration-easing.html
- Material Design elevation and shadows: https://m1.material.io/material-design/elevation-shadows.html
- Apple HIG buttons: https://developer.apple.com/design/human-interface-guidelines/buttons
- Apple HIG control sizes by platform: https://developer.apple.com/design/human-interface-guidelines/accessibility

### Bookmark categories

A bookmark can have one user-defined category. Use its name alongside the full-card wash on Installed cards, Tree roots, sidebar rows and the dashboard widget. Files and directories use their usual surface. Use the theme selector’s 17 chromatic swatches. The light wash mixes 8% pigment at OKLCH lightness 0.65 with the card. The dark wash mixes 20% at lightness 0.28. Both use chroma 0.16 and the existing text, ring and status colors. Selection sits above the wash. An unavailable saved hue displays Blue until the user picks another swatch.

Keep a single category button beside the title. Below 30rem of card content width, move it to the right end of the source line: the title line would cut both the name and the category there. Preserve the source action, the row height and a 24px minimum target. Show full truncated names on hover and focus. Save before offering to classify. Escape leaves the bookmark saved. If a keyboard edit removes the current match, focus the next surviving category control, the preceding control at the end, or the Installed filter when none remain.

### Installed Tree presentation

Use a separate 36px view strip above the existing 36px bulk header. Place the compact connected List/Tree segmented control and, after it, the 28px Inspector button at the trailing edge; show a 24px Collapse all target at the leading edge in Tree only, with a tooltip that also opens while it is disabled. List is the default. The strip does not displace or duplicate the filter controls.

Tree roots are flat 44px rows; directories, files and status rows are 36px. Use 13px system-font labels, 12px supporting text, 12px indentation per level and a 28px checkbox gutter with at least a 24px pointer target. Preserve the 264px pane floor with truncation and no horizontal scrolling.

Keep inspected-root accent, checked-root background/checkbox, current-file highlight and keyboard-focus ring independent. No state moves the content of a row: reserve the width of the accent on every row. Row states are tints of `primary` over the pane: hover 5%, inspected and current file 10%, checked 15%. A row with a bookmark category keeps one 5% overlay for all three: 10% over the wash drops the agent count below 4.5:1 in some themes, so the filled checkbox and the 2px accent tell its states apart. Names keep 4.5:1 on every row, most of all on the rows a Delete takes. The tree has one keyboard tab stop; the active descendant must scroll into view. Root actions are available through a 24px overflow button and Shift-F10. Descendants expose navigation and preview only. Status copy must distinguish loading, successful empty discovery and failures without implying a complete file count for limited listings.
