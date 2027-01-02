import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'

import { _electron, expect } from '@playwright/test'
import { parse } from 'yaml'

const execFileAsync = promisify(execFile)
const APPLY_TIMEOUT_MS = 30_000
const CSP_IMAGE_PROBE_URL =
  'https://images.unsplash.com/photo-csp-fixture?ixid=fixture'
const CSP_RPC_PROBE_URL =
  'https://skills-desktop.vercel.app/api/rpc/unsplash/search'

/** Reads which packages the app ships whole, so that list lives in one file.
 * {@link verifyBundle} compares the archive with it.
 * @returns {Promise<string[]>} Folder names in `node_modules`, a scope counts as one.
 * @example await readShippedPackages() // => ['sharp', '@img', 'detect-libc', 'semver']
 */
async function readShippedPackages() {
  const config = join(import.meta.dirname, '../electron-builder.yml')
  const { files } = parse(await readFile(config, 'utf8'))
  const names = files.flatMap(
    (pattern) =>
      /^node_modules\/\{(.+)\}\/\*\*$/.exec(pattern)?.[1].split(',') ?? [],
  )
  assert.ok(names.length > 0, `No shipped packages found in ${config}`)
  return names
}

/** Probes actual packaged document CSP while substituting only HTTP fixture bytes; {@link verifyBundle} checks both windows.
 * @param {import('playwright').Page} rendererPage - Real packaged Main or Settings renderer, without CSP bypass.
 * @param {Buffer} fixturePng - Valid bytes created by this package's Sharp runtime.
 * @returns {Promise<object>} Script rejection and allowed image/proxy request evidence, independent of provider credentials.
 * @example await verifyRendererCsp(mainWindow, await readFile(validSource))
 */
async function verifyRendererCsp(rendererPage, fixturePng) {
  assert.equal(new URL(rendererPage.url()).protocol, 'file:')
  // Playwright evaluation can execute under CSP; an inserted script element must still be rejected by Chromium.
  await assert.rejects(
    rendererPage.addScriptTag({
      content:
        "document.documentElement.dataset.backgroundCspProbe = 'executed'",
    }),
    /content security policy/i,
  )
  assert.equal(
    await rendererPage.evaluate(() =>
      document.documentElement.getAttribute('data-background-csp-probe'),
    ),
    null,
  )
  const requests = []
  await rendererPage.route(CSP_IMAGE_PROBE_URL, async (route) => {
    requests.push({ kind: 'image' })
    await route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: fixturePng,
    })
  })
  await rendererPage.route(CSP_RPC_PROBE_URL, async (route) => {
    // Fixture responses exercise allowed CSP requests; intercepted headers do not prove wire CORS.
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': 'null',
          'Access-Control-Allow-Methods': 'POST',
          'Access-Control-Allow-Headers': 'content-type',
        },
      })
      return
    }
    requests.push({ kind: 'rpc' })
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'Access-Control-Allow-Origin': 'null' },
      body: JSON.stringify({ json: { items: [], nextPage: null } }),
    })
  })
  try {
    const result = await rendererPage.evaluate(
      async ({ imageUrl, rpcUrl }) => {
        const image = new Image()
        image.src = imageUrl
        await image.decode()
        const response = await fetch(rpcUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ json: { query: 'nature', page: 1 } }),
        })
        if (!response.ok) throw new Error('The allowed proxy fixture failed')
        return {
          imageWidth: image.naturalWidth,
          imageHeight: image.naturalHeight,
          rpcPayload: await response.json(),
        }
      },
      { imageUrl: CSP_IMAGE_PROBE_URL, rpcUrl: CSP_RPC_PROBE_URL },
    )
    assert.deepEqual(result, {
      imageWidth: 1920,
      imageHeight: 1080,
      rpcPayload: { json: { items: [], nextPage: null } },
    })
    assert.deepEqual(requests, [{ kind: 'image' }, { kind: 'rpc' }])
    return {
      inlineScriptBlocked: true,
      imageDecoded: true,
      proxyRequestAllowed: true,
      documentOrigin: await rendererPage.evaluate(() => location.origin),
      network:
        'fixture responses; wire CORS and provider availability checked separately',
    }
  } finally {
    await rendererPage.unroute(CSP_IMAGE_PROBE_URL)
    await rendererPage.unroute(CSP_RPC_PROBE_URL)
  }
}

/** Waits for a specific accepted Apply in {@link verifyBundle}; each IPC read finishes before checking completion.
 * @param {import('playwright').Page} rendererPage - Packaged renderer owning the IPC bridge.
 * @param {number} operationId - Accepted operation to await.
 * @returns {Promise<void>} Resolves after that operation leaves applying.
 * @example await waitForOperation(window, accepted.operationId)
 */
async function waitForOperation(rendererPage, operationId) {
  // Poll from Node so each IPC response resolves before the completion condition is checked.
  await expect
    .poll(
      async () => {
        const snapshot = await rendererPage.evaluate(() =>
          window.electron.backgrounds.getSnapshot(),
        )
        return (
          snapshot.operation?.operationId === operationId &&
          snapshot.operation.status !== 'applying'
        )
      },
      { timeout: APPLY_TIMEOUT_MS },
    )
    .toBe(true)
}

/** Runs packaged Sharp, bundled-gallery and upload IPC against the Apple Silicon app; {@link main} records the result.
 * @param {string} requestedBundle - Explicit app path; never falls back to a workspace Electron installation.
 * @returns {Promise<object>} Verified package identity, decoding and durable application evidence.
 * @example await verifyBundle('/tmp/mac-arm64/Skills Desktop.app')
 */
async function verifyBundle(requestedBundle) {
  const bundle = await realpath(resolve(requestedBundle))
  const { stdout } = await execFileAsync('/usr/libexec/PlistBuddy', [
    '-c',
    'Print :CFBundleExecutable',
    join(bundle, 'Contents', 'Info.plist'),
  ])
  const executablePath = join(bundle, 'Contents', 'MacOS', stdout.trim())
  const isolatedHome = await mkdtemp(
    join(tmpdir(), 'skills-packaged-backgrounds-'),
  )
  const userData = join(isolatedHome, 'userData')
  const validSource = join(isolatedHome, 'full-hd.png')
  const smallSource = join(isolatedHome, 'too-small.png')
  const corruptSource = join(isolatedHome, 'corrupt.png')
  const launchOptions = {
    executablePath,
    bypassCSP: false,
    env: {
      ...process.env,
      HOME: isolatedHome,
      E2E_USERDATA_DIR: userData,
      E2E_DISABLE_UPDATE: '1',
      E2E_BACKGROUND_LAUNCH: '1',
      ELECTRON_RUN_AS_NODE: '',
    },
  }
  let application
  let picker
  try {
    await mkdir(join(isolatedHome, '.agents', 'skills'), { recursive: true })
    application = await _electron.launch(launchOptions)
    const identity = await application.evaluate(
      async ({ app }, input) => {
        const path = process.getBuiltinModule('path')
        const fileSystem = process.getBuiltinModule('fs').promises
        const requirePackage = process
          .getBuiltinModule('module')
          .createRequire(path.join(app.getAppPath(), 'package.json'))
        const sharpPath = requirePackage.resolve('sharp')
        const modules = path.join(app.getAppPath(), 'node_modules')
        // Package identity and resolution must agree before exercising any app-owned files.
        for (const resolvedPath of [
          app.getAppPath(),
          process.execPath,
          sharpPath,
        ]) {
          const relative = path.relative(input.bundle, resolvedPath)
          if (relative.startsWith('..') || path.isAbsolute(relative))
            throw new Error(
              `Runtime module escaped the requested app: ${resolvedPath}`,
            )
        }
        if (!app.isPackaged || process.arch !== 'arm64')
          throw new Error('The requested packaged architecture did not launch')
        if (app.getPath('userData') !== input.userData)
          throw new Error(
            'Packaged smoke did not receive its isolated userData',
          )
        const sharp = requirePackage('sharp')
        await sharp({
          create: {
            width: 1920,
            height: 1080,
            channels: 3,
            background: '#305976',
          },
        })
          .png()
          .toFile(input.validSource)
        await sharp({
          create: {
            width: 1919,
            height: 1080,
            channels: 3,
            background: '#305976',
          },
        })
          .png()
          .toFile(input.smallSource)
        await fileSystem.writeFile(input.corruptSource, 'This is not an image.')
        const decoded = await sharp(input.validSource)
          .raw()
          .toBuffer({ resolveWithObject: true })
        return {
          packaged: app.isPackaged,
          architecture: process.arch,
          appPath: app.getAppPath(),
          packageEntries: (await fileSystem.readdir(app.getAppPath())).sort(),
          moduleFiles: (
            await fileSystem.readdir(modules, {
              recursive: true,
              withFileTypes: true,
            })
          )
            .filter((entry) => entry.isFile())
            .map(({ parentPath, name }) =>
              path.relative(modules, path.join(parentPath, name)),
            ),
          sharpDependencies: Object.keys(
            JSON.parse(
              await fileSystem.readFile(
                path.join(modules, 'sharp/package.json'),
                'utf8',
              ),
            ).dependencies,
          ),
          executablePath: process.execPath,
          sharpPath,
          sharpVersion: sharp.versions.sharp,
          vipsVersion: sharp.versions.vips,
          decoded: {
            width: decoded.info.width,
            height: decoded.info.height,
            bytes: decoded.data.length,
          },
        }
      },
      {
        bundle,
        userData,
        validSource,
        smallSource,
        corruptSource,
      },
    )
    const { moduleFiles, sharpDependencies, ...reportedIdentity } = identity
    assert.equal(identity.packaged, true)
    assert.equal(identity.architecture, 'arm64')
    // A fresh QA run must never make recordings, caches or source files distributable.
    // Icons and backgrounds are extraResources, next to app.asar and not inside it.
    assert.deepEqual(identity.packageEntries, [
      'node_modules',
      'out',
      'package.json',
    ])
    const shippedPackages = await readShippedPackages()
    // Sharp loads lazily, so a dependency that did not ship breaks only the backgrounds.
    for (const name of ['sharp', ...sharpDependencies])
      assert.ok(
        shippedPackages.includes(name.split('/')[0]) &&
          moduleFiles.includes(`${name}/package.json`),
        `${name} is missing in app.asar: add it under files in electron-builder.yml`,
      )
    // 88 MB of packages shipped that are bundled into `out/`. Only their notices stay.
    const bundledAgain = moduleFiles.filter(
      (file) =>
        !shippedPackages.includes(file.split('/')[0]) &&
        !/^(licen[cs]e|notice|copyrightnotice|copying|package\.json$)/i.test(
          basename(file),
        ),
    )
    assert.deepEqual(bundledAgain, [])
    // One package of each kind: a license, a notice beside it, and only a manifest.
    for (const file of [
      'react-dom/LICENSE',
      '@pierre/trees/NOTICE.md',
      'lazy-val/package.json',
    ])
      assert.ok(moduleFiles.includes(file), `${file} is missing in app.asar`)
    assert.deepEqual(identity.decoded, {
      width: 1920,
      height: 1080,
      bytes: 6220800,
    })
    const window = await application.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    const settingsOpened = application.waitForEvent('window')
    await window.getByRole('button', { name: 'Open settings' }).click()
    const settingsWindow = await settingsOpened
    await settingsWindow.waitForLoadState('domcontentloaded')
    await settingsWindow
      .getByRole('button', { name: 'Appearance', exact: true })
      .click()
    const fixturePng = await readFile(validSource)
    const csp = {
      main: await verifyRendererCsp(window, fixturePng),
      settings: await verifyRendererCsp(settingsWindow, fixturePng),
    }
    const catalog = await window.evaluate(() =>
      window.electron.backgrounds.list(),
    )
    assert.deepEqual(
      catalog.builtins.map((item) => item.source.builtinId).sort(),
      ['alpine-lake', 'misty-forest', 'pacific-coast', 'quiet-dunes'],
    )
    // Decode all bundled thumbnails in the real renderer so missing packaged files cannot pass a manifest-only check.
    const builtinThumbnails = await window.evaluate(async (builtins) => {
      return Promise.all(
        builtins.map(async (item) => {
          if (!item.thumbnail)
            throw new Error(`Bundled thumbnail missing: ${item.title}`)
          const image = new Image()
          image.src = item.thumbnail.url
          await image.decode()
          return {
            id: item.source.builtinId,
            width: image.naturalWidth,
            height: image.naturalHeight,
          }
        }),
      )
    }, catalog.builtins)
    assert.deepEqual(builtinThumbnails, [
      { id: 'alpine-lake', width: 480, height: 320 },
      { id: 'misty-forest', width: 480, height: 320 },
      { id: 'pacific-coast', width: 480, height: 320 },
      { id: 'quiet-dunes', width: 480, height: 270 },
    ])
    const builtinAccepted = await window.evaluate(
      (input) => window.electron.backgrounds.apply(input),
      {
        requestId: randomUUID(),
        source: { kind: 'builtin', builtinId: 'alpine-lake' },
        crop: { x: 0, y: 0, width: 100, height: 100 },
        aspect: 'original',
      },
    )
    await waitForOperation(window, builtinAccepted.operationId)
    const builtinApplied = await window.evaluate(async () => {
      const snapshot = await window.electron.backgrounds.getSnapshot()
      if (!snapshot.display)
        throw new Error(
          `The packaged built-in did not produce a display: ${JSON.stringify(snapshot.operation)}`,
        )
      const image = new Image()
      image.src = snapshot.display.image.url
      await image.decode()
      return {
        status: snapshot.operation?.status,
        source: snapshot.display.selection.source,
        width: image.naturalWidth,
        height: image.naturalHeight,
      }
    })
    assert.deepEqual(builtinApplied, {
      status: 'succeeded',
      source: { kind: 'builtin', builtinId: 'alpine-lake' },
      width: 3840,
      height: 2560,
    })
    // Substitute only the native chooser; validation, staging, processing, IPC and settings remain real.
    picker = await application.evaluateHandle(({ dialog }, source) => {
      const originalPicker = dialog.showOpenDialog
      let selectedPath = source
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [selectedPath],
      })
      return {
        select: (nextPath) => {
          selectedPath = nextPath
        },
        restore: () => {
          dialog.showOpenDialog = originalPicker
        },
      }
    }, validSource)
    const draft = await window.evaluate(() =>
      window.electron.backgrounds.importImage(),
    )
    assert.equal(draft?.source.kind, 'upload-draft')
    assert.equal(draft.width, 1920)
    assert.equal(draft.height, 1080)
    const accepted = await window.evaluate(
      (input) => window.electron.backgrounds.apply(input),
      {
        requestId: randomUUID(),
        source: draft.source,
        crop: { x: 0, y: 0, width: 100, height: 100 },
        aspect: 'original',
      },
    )
    await waitForOperation(window, accepted.operationId)
    const applied = await window.evaluate(() =>
      window.electron.backgrounds.getSnapshot(),
    )
    assert.equal(applied.operation?.status, 'succeeded')
    assert.equal(applied.display?.selection.source.kind, 'upload')
    const settingsPath = join(userData, 'settings.json')
    const committed = JSON.parse(await readFile(settingsPath, 'utf8'))
    assert.equal(committed.background.uploads.length, 1)
    assert.equal(committed.background.hasAppliedImage, true)
    // Mirrors {@link BACKGROUND_FIRST_APPLY_OPACITY_PERCENT} in src/shared/constants.ts: the first Apply's automatic opacity adjustment.
    assert.equal(committed.windowBackgroundOpacityPercent, 60)
    assert.equal(committed.background.selected.source.kind, 'upload')
    const displayPixels = await application.evaluate(
      async ({ app }, displayId) => {
        const path = process.getBuiltinModule('path')
        const requirePackage = process
          .getBuiltinModule('module')
          .createRequire(path.join(app.getAppPath(), 'package.json'))
        const sharp = requirePackage('sharp')
        const decoded = await sharp(
          path.join(
            app.getPath('userData'),
            'backgrounds',
            'displays',
            `${displayId}.webp`,
          ),
        )
          .raw()
          .toBuffer({ resolveWithObject: true })
        return {
          width: decoded.info.width,
          height: decoded.info.height,
          bytes: decoded.data.length,
        }
      },
      committed.background.selected.displayId,
    )
    assert.deepEqual(displayPixels, {
      width: 1920,
      height: 1080,
      bytes: 6220800,
    })
    await rename(validSource, join(isolatedHome, 'moved-original.png'))
    const ownedPreview = await window.evaluate(
      (source) => window.electron.backgrounds.preview(source),
      committed.background.selected.source,
    )
    assert.equal(ownedPreview.width, 1920)
    assert.equal(ownedPreview.height, 1080)
    const rejectedImages = []
    for (const source of [smallSource, corruptSource]) {
      await picker.evaluate(
        (nativePicker, path) => nativePicker.select(path),
        source,
      )
      const rejected = await window.evaluate(async () => {
        try {
          await window.electron.backgrounds.importImage()
          return { rejected: false, message: '' }
        } catch (error) {
          return {
            rejected: true,
            message: error instanceof Error ? error.message : String(error),
          }
        }
      })
      assert.equal(rejected.rejected, true)
      assert.notEqual(rejected.message, '')
      assert.deepEqual(
        JSON.parse(await readFile(settingsPath, 'utf8')).background,
        committed.background,
      )
      rejectedImages.push({
        fixture: source === smallSource ? '1919x1080' : 'corrupt',
        rejected: true,
      })
    }
    await picker.evaluate((nativePicker) => nativePicker.restore())
    picker = undefined
    await application.close()
    application = await _electron.launch(launchOptions)
    const reopenedWindow = await application.firstWindow()
    await reopenedWindow.waitForLoadState('domcontentloaded')
    await expect
      .poll(
        async () => {
          const snapshot = await reopenedWindow.evaluate(() =>
            window.electron.backgrounds.getSnapshot(),
          )
          return Boolean(snapshot.display)
        },
        { timeout: APPLY_TIMEOUT_MS },
      )
      .toBe(true)
    const restored = await reopenedWindow.evaluate(() =>
      window.electron.backgrounds.getSnapshot(),
    )
    assert.equal(restored.operation, null)
    assert.deepEqual(restored.display?.selection, committed.background.selected)
    return {
      ...reportedIdentity,
      csp,
      displayPixels,
      builtinThumbnails,
      builtinApplied,
      uploadApplied: true,
      movedOriginalPreserved: true,
      rejectedImages,
      restartRestored: true,
    }
  } finally {
    // These handles and directories belong only to this run; never discover or stop unrelated Electron processes.
    try {
      await picker
        ?.evaluate((nativePicker) => nativePicker.restore())
        .catch(() => undefined)
      await application
        ?.close()
        .catch(() => application?.process().kill('SIGTERM'))
    } finally {
      await rm(isolatedHome, { recursive: true, force: true })
    }
  }
}

/** Requires an explicit package path and writes its evidence; this is separate from visible macOS compositor QA.
 * @returns {Promise<void>} Records the outcome and fails the command if the app did not pass.
 * @example pnpm test:packaged:backgrounds -- --app '/tmp/mac-arm64/Skills Desktop.app' --output '/tmp/backgrounds.json'
 */
async function main() {
  const args = process.argv.slice(2)
  if (args[0] === '--') args.shift()
  const { values } = parseArgs({
    args,
    options: {
      app: { type: 'string' },
      output: { type: 'string' },
    },
    allowPositionals: false,
  })
  if (process.platform !== 'darwin' || !values.app || !values.output)
    throw new Error('Run on macOS with --app <app> --output <evidence.json>.')
  const output = resolve(values.output)
  await mkdir(dirname(output), { recursive: true })
  const evidence = {
    capturedAt: new Date().toISOString(),
    hostArchitecture: process.arch,
    complete: false,
    result: {},
  }
  try {
    evidence.result = {
      status: 'passed',
      ...(await verifyBundle(values.app)),
    }
    evidence.complete = true
  } catch (error) {
    evidence.result = {
      status: 'failed',
      message: error instanceof Error ? error.message : String(error),
    }
  }
  await writeFile(output, `${JSON.stringify(evidence, null, 2)}\n`)
  process.stdout.write(`${JSON.stringify(evidence, null, 2)}\n`)
  if (!evidence.complete) process.exitCode = 1
}

main().catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  )
  process.exitCode = 1
})
