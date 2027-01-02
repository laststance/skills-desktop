/**
 * Records every icon the app gives to the Dock, for
 * `spec/app-icon-at-launch.e2e.ts`. Electron loads it with `-r`, before the
 * app's own code, so the icon of the launch is not missed. CommonJS, because
 * `-r` calls `require`.
 *
 * Each entry on `globalThis.dockIcons` is the image as a data URL.
 */
const { app } = require('electron')

const dockIcons = []
globalThis.dockIcons = dockIcons

app.dock.setIcon = (image) => {
  dockIcons.push(image.toDataURL())
}
