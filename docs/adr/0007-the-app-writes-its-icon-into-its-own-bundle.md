# The app writes its icon into its own bundle

Finder and the About panel read the icon of the app bundle. With only the
Dock plug-in of [ADR 0006](0006-the-app-ships-a-dock-tile-plug-in.md) they kept the
default icon, and people who chose another one took that for a bug.

So the installed app also calls `NSWorkspace.setIcon` for its own bundle. macOS then
writes one file, `Icon\r`, next to `Contents` and one attribute,
`com.apple.FinderInfo`. `Default` removes both, and the bundle is as it was before.

ADR 0006 rejected this because `codesign --verify --deep --strict` then fails. It
still does. Measured on 2026-12-31 with the signed app on macOS 27.3.1, that has no
effect for a user:

| Check, with a chosen icon             | Result                                    |
| ------------------------------------- | ----------------------------------------- |
| `codesign --verify --deep`            | passes                                    |
| `codesign --verify --deep --strict`   | fails, "Finder information … not allowed" |
| Gatekeeper, `spctl -a -t exec`        | accepted, Notarized Developer ID          |
| Quit and start again                  | works, no question from macOS             |
| Update through the updater of the app | works, the new version has the icon again |
| `--deep --strict` after `Default`     | passes                                    |

The updater checks the downloaded app strictly, not the installed one. Ghostty does
the same as this app: a Dock plug-in and `NSWorkspace.setIcon`.

## Considered options

**A child process, for example `osascript`.** Rejected. ADR 0004 allows no new one, and
macOS would ask about another program than Skills Desktop.

**Writing `Icon\r` with Node.** Rejected. Node cannot write the attribute
`com.apple.FinderInfo`, and without it Finder ignores the file.

## Decision details

- **Native addon.** Electron has no function for this. `native/app-icon-finder` is one
  Objective-C file with one function, loaded into the main process only when there is
  something to write. `scripts/build-native-code.mjs` compiles it with the headers of
  `node-api-headers`, so it does not depend on the version of Node or Electron.
- **When it writes.** After a change, and at a start when the icon is missing: an
  update replaces the bundle.
- **Remove first, write one second later.** An open Finder window reads the icon again
  only after it saw the old one go. When the app only replaced one icon by another, the
  window kept the old picture for good. With 0.3 s in between it did so in 2 of 6
  tries, with 0.5 s in 0 of 6, with 1 s in 0 of 12. `noteFileSystemChanged`, a new
  modification date and `LSRegisterURL` changed nothing. For a few seconds the window
  can show a folder or an empty icon.
- **Several quick choices** write only the last one. One write takes about 0.15 s and
  stops the main process.
- **An icon the user pasted in Finder > Get Info** stays as long as the app uses
  `Default` and has not set one itself.
- **Who writes.** Only the installed app, like the user default of ADR 0006. A build in
  `dist` must stay unchanged, because the release check runs `--strict` on it.
- **Not checked:** Spotlight, and macOS before 27.
- **No permission** (another user owns the app, or it runs from the DMG): the app logs
  a warning, and the Dock shows the icon anyway.
- **Apps put in the Dock by v0.42.1 or earlier.** The Dock reads the bundle again when
  it starts, so they show the chosen icon after the next login. Removing the app from
  the Dock and dragging it in again still helps at once.
