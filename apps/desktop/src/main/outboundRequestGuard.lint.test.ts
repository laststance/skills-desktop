import { resolve } from 'node:path'

import { ESLint, Linter } from 'eslint'
import { beforeAll, describe, expect, test } from 'vitest'

/**
 * Behavior spec for the lint rules in `eslint.config.mjs` that keep downloads
 * out of the main process. ESLint reports nothing when a selector stops
 * matching, so each way to open a connection has its own case here.
 */

const APP_ROOT = resolve(__dirname, '../..')
const GUARD_RULE_NAMES = [
  'no-restricted-globals',
  'no-restricted-imports',
  'no-restricted-syntax',
]

type GuardRules = Record<string, Linter.RuleEntry>

/** Guard rules the real config applies to one file, loaded once per path. */
const guardRulesByFile = new Map<string, GuardRules>()

/**
 * Read the guard rules the shipped config applies to a file. Asking ESLint,
 * rather than importing the rules, also covers the `files` globs.
 * @param filePath - Path relative to `apps/desktop`; the file need not exist.
 * @returns The three `no-restricted-*` entries, or an empty object when the guard does not apply.
 * @example
 * await loadGuardRules('src/main/services/newDownloader.ts')
 */
async function loadGuardRules(filePath: string): Promise<GuardRules> {
  const eslint = new ESLint({ cwd: APP_ROOT })
  const config = (await eslint.calculateConfigForFile(
    resolve(APP_ROOT, filePath),
  )) as { rules?: GuardRules }
  return Object.fromEntries(
    Object.entries(config.rules ?? {}).filter(([name]) =>
      GUARD_RULE_NAMES.includes(name),
    ),
  )
}

/**
 * Lint a snippet with the guard rules of one file.
 * @param filePath - A path passed to `loadGuardRules` in `beforeAll`.
 * @param code - JavaScript module source.
 * @returns Names of the rules that reported a problem.
 * @example
 * reportedRules('src/main/index.ts', "fetch('https://x.test')") // => ['no-restricted-globals']
 */
function reportedRules(filePath: string, code: string): (string | null)[] {
  return new Linter()
    .verify(code, [{ rules: guardRulesByFile.get(filePath) ?? {} }])
    .map((problem) => problem.ruleId)
}

beforeAll(async () => {
  const filePaths = [
    'src/main/services/newDownloader.ts',
    'src/preload/index.ts',
    'src/shared/constants.ts',
    'src/main/services/backgroundsRemote.ts',
    'src/main/ipc/folder.ts',
    'src/main/updater.ts',
    'src/main/utils/installDevelopmentDevToolsExtensions.ts',
    'src/main/services/newDownloader.mjs',
    'src/main/services/newDownloader.test.ts',
  ]
  await Promise.all(
    filePaths.map(async (filePath) => {
      guardRulesByFile.set(filePath, await loadGuardRules(filePath))
    }),
  )
}, 30_000)

describe('lint guard against downloads in the main process', () => {
  test.each([
    ['the global fetch', "fetch('https://a.test')"],
    ['fetch read off globalThis', "globalThis.fetch('https://a.test')"],
    [
      'fetch taken out of globalThis',
      'const { fetch: get } = globalThis; get()',
    ],
    ['a computed fetch', "globalThis['fetch']('https://a.test')"],
    ['a WebSocket', "new WebSocket('wss://a.test')"],
    ['an https import', "import { get } from 'node:https'; get()"],
    [
      'an https import without the prefix',
      "import https from 'https'; https.get()",
    ],
    ['a dynamic https import', "await import('node:https')"],
    ['a required https module', "require('https').get()"],
    ['a raw socket', "import { connect } from 'node:net'; connect(443)"],
    [
      'a UDP socket',
      "import { createSocket } from 'node:dgram'; createSocket('udp4')",
    ],
    ['a dynamic UDP import', "await import('node:dgram')"],
    ['undici', "import { request } from 'undici'; request()"],
    [
      'the electron net module',
      "import { net } from 'electron'; net.request()",
    ],
    [
      'the electron net module under its other name',
      "import { net } from 'electron/main'; net.request()",
    ],
    ['a dynamic electron/main import', "await import('electron/main')"],
    ['a required electron/main module', "require('electron/main').net"],
    [
      'the electron default export',
      "import electron from 'electron'; electron.net",
    ],
    [
      'a session fetch',
      "import { session } from 'electron'; session.defaultSession.fetch('https://a.test')",
    ],
    [
      'a webContents download',
      "window.webContents.downloadURL('https://a.test')",
    ],
    [
      'the old npx installer',
      "import { spawn } from 'node:child_process'; spawn('npx', ['skills', 'add', 'a/b'])",
    ],
    [
      'an electron utility process',
      "import { utilityProcess } from 'electron'; utilityProcess.fork('a.js')",
    ],
    ['a dynamic electron import', "(await import('electron')).net.request()"],
    ['a required electron module', "require('electron').net.request()"],
    ['an import by template string', 'await import(`node:https`)'],
    [
      'a built-in module by name',
      "process.getBuiltinModule('node:https').get()",
    ],
    [
      'a second require',
      "import { createRequire } from 'node:module'; createRequire(import.meta.url)('https')",
    ],
    [
      'the app updater client',
      "import { autoUpdater } from 'electron-updater'; autoUpdater.downloadUpdate()",
    ],
    [
      'the DevTools extension installer',
      "await import('electron-devtools-installer')",
    ],
  ])('fails lint when a main-process file adds %s', (_label, code) => {
    // Act
    const reported = reportedRules('src/main/services/newDownloader.ts', code)

    // Assert
    expect(reported).not.toEqual([])
  })

  test.each([
    'src/preload/index.ts',
    'src/shared/constants.ts',
    'src/main/services/newDownloader.mjs',
  ])('covers %s, which also runs outside the renderer', (filePath) => {
    // Act
    const reported = reportedRules(filePath, "fetch('https://a.test')")

    // Assert
    expect(reported).toEqual(['no-restricted-globals'])
  })

  test('lets the background image client call fetch but not start a process', () => {
    // Arrange
    const filePath = 'src/main/services/backgroundsRemote.ts'

    // Act
    const fetchReport = reportedRules(
      filePath,
      "globalThis.fetch('https://a.test')",
    )
    const spawnReport = reportedRules(
      filePath,
      "import { spawn } from 'node:child_process'; spawn('npx')",
    )

    // Assert
    expect(fetchReport).toEqual([])
    expect(spawnReport).toEqual(['no-restricted-imports'])
  })

  test('lets Open in Terminal start a process but not call fetch', () => {
    // Arrange
    const filePath = 'src/main/ipc/folder.ts'

    // Act
    const spawnReport = reportedRules(
      filePath,
      "import { spawn } from 'node:child_process'; spawn('open')",
    )
    const fetchReport = reportedRules(filePath, "fetch('https://a.test')")

    // Assert
    expect(spawnReport).toEqual([])
    expect(fetchReport).toEqual(['no-restricted-globals'])
  })

  test.each([
    [
      'src/main/updater.ts',
      "import { autoUpdater } from 'electron-updater'; autoUpdater.checkForUpdates()",
    ],
    [
      'src/main/utils/installDevelopmentDevToolsExtensions.ts',
      "await import('electron-devtools-installer')",
    ],
  ])('lets %s use its own client but not call fetch', (filePath, code) => {
    // Act
    const clientReport = reportedRules(filePath, code)
    const fetchReport = reportedRules(filePath, "fetch('https://a.test')")

    // Assert
    expect(clientReport).toEqual([])
    expect(fetchReport).toEqual(['no-restricted-globals'])
  })

  test('leaves ordinary main-process code alone', () => {
    // Act
    const reported = reportedRules(
      'src/main/services/newDownloader.ts',
      "import { app } from 'electron/main'; import { shell } from 'electron'; import { readFile } from 'node:fs/promises'; shell.openExternal(await readFile(app.getPath('home')))",
    )

    // Assert
    expect(reported).toEqual([])
  })

  test('does not restrict test files, which start local servers', () => {
    // Assert
    expect(
      guardRulesByFile.get('src/main/services/newDownloader.test.ts'),
    ).toEqual({})
  })
})
