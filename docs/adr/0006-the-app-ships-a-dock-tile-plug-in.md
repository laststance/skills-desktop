# The app ships a Dock tile plug-in

The user can choose the app icon in Settings → Appearance. `app.dock.setIcon()` shows
it only while the app runs: after quit, a pinned Dock icon goes back to the icon of
the app bundle. People look for the app in the Dock mostly while it is closed.

So the app ships `Contents/PlugIns/AppIcon.docktileplugin`, a small Objective-C bundle
(`NSDockTilePlugIn`). macOS loads it into a process of the Dock. It reads one user
default, `appIconId`, and draws `Resources/app-icons/<id>.png`. A notification from
the app makes it draw again after a change.

This is the only native code of this repository that runs in a system process. It
stays that small: one value, one image, no network request, no child process, no
file written. It accepts only `^[a-z0-9_]+$` as id, so the value can never point
outside `app-icons`.

## Considered options

**Replace the icon of the app bundle (`NSWorkspace.setIcon`).** Rejected. It writes
Finder information into the signed bundle, and `codesign --verify --deep --strict`
then fails.

**Only `app.dock.setIcon()`.** Rejected. The Dock would show another icon each time the
app quits.

## Decision details

- **Source of truth.** `settings.json`. The user default is a copy for the plug-in,
  written again at every start. `Default` removes it, and the Dock draws the icon of
  the bundle.
- **Who writes the user default.** Only the installed app. Development, E2E and
  packaged runs with `E2E_USERDATA_DIR` share its domain and leave it alone.
- **Signing.** electron-builder never signs `Contents/PlugIns`, and then its own check
  of the app fails. `scripts/build-dock-tile.mjs` signs the plug-in after it compiled
  it. `pnpm release:prepare-assets` checks the architecture and the whole signature.
- **When it starts.** After the app was opened once. If an older version was already in
  the Dock, only after the Dock restarts, so at the next login. The app never restarts
  the Dock by itself.
- **Finder, Spotlight and the DMG** keep the default icon. They read the bundle.
