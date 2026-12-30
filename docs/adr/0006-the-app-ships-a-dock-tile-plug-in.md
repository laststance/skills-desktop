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

**Replace the icon of the app bundle (`NSWorkspace.setIcon`).** Rejected here, and
added later next to the plug-in:
[ADR 0007](0007-the-app-writes-its-icon-into-its-own-bundle.md). It writes Finder
information into the signed bundle, and `codesign --verify --deep --strict` then fails.
Alone it is not enough: the Dock reads the bundle only when it starts.

**Only `app.dock.setIcon()`.** Rejected. The Dock would show another icon each time the
app quits.

## Decision details

- **Source of truth.** `settings.json`. The user default is a copy for the plug-in,
  written again at every start. `Default` removes it, and the Dock draws the icon of
  the bundle.
- **Who writes the user default.** Only the installed app. Development, E2E and
  packaged runs with `E2E_USERDATA_DIR` share its domain and leave it alone.
- **Signing.** electron-builder never signs `Contents/PlugIns`, and then its own check
  of the app fails. `scripts/build-native-code.mjs` signs the plug-in after it compiled
  it. `pnpm release:prepare-assets` checks the architecture and the whole signature.
- **When it starts.** As soon as an app with the plug-in is put in the Dock. For every
  app in it, the Dock saves whether it has a plug-in (`dock-extra` in `com.apple.dock`)
  and does not look again. The plug-in of an app that was put there by v0.42.1 or
  earlier therefore never starts. Opening the new version, a new login,
  `lsregister -f` and Options > Keep in Dock do not change that. Removing the app from
  the Dock and dragging it in again from Applications does, at once. The app must not
  edit the settings of the Dock or restart it, so the release notes and a line below the
  picker say this. The owner decided on 2026-12-30 to ship it that way. Without the
  plug-in the Dock draws the icon of the bundle, which it reads when it starts. Since
  ADR 0007 that is the chosen icon, so it appears after the next login.
- **What macOS tells the user.** `Dock Tile Extension Added` appears after the
  update. The plug-in can be turned off in System Settings > General > Login Items &
  Extensions.
- **Finder and the About panel** read the bundle, see ADR 0007. The DMG keeps
  the default icon.
