import laststanceReactNextPlugin from '@laststance/react-next-eslint-plugin'
import tsPrefixer from 'eslint-config-ts-prefixer'
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript'
import { createNodeResolver } from 'eslint-plugin-import-x'
import reactHooks from 'eslint-plugin-react-hooks'
import reactYouMightNotNeedAnEffect from 'eslint-plugin-react-you-might-not-need-an-effect'
import { defineConfig } from 'eslint/config'

/**
 * Rules intentionally enabled for @laststance/react-next-eslint-plugin v2.4.0.
 * Keeping the list explicit means dependency upgrades cannot silently turn on a
 * new rule without a focused lint-fix pass in the same PR.
 *
 * Memoization-related rules (all-memo, prefer-usecallback-*, prefer-usememo-*,
 * prefer-stable-context-value, no-deopt-use-callback/memo) are omitted because
 * React Compiler handles memoization automatically.
 * no-single-use-hook-file is configured separately with a complete typed project.
 */
const laststanceReactNextRuleNames = [
  'jsx-no-useless-fragment',
  'no-context-provider',
  'no-direct-use-effect',
  'no-duplicate-key',
  'no-forward-ref',
  'no-jsx-iife',
  'no-jsx-without-return',
  'no-missing-button-type',
  'no-missing-component-display-name',
  'no-missing-key',
  'no-nested-component-definitions',
  'no-prop-drilling',
  'no-react-context',
  'no-set-state-prop-drilling',
  'no-use-reducer',
]

const laststanceReactNextRules = Object.fromEntries(
  laststanceReactNextRuleNames.map((ruleName) => [
    `@laststance/react-next/${ruleName}`,
    'error',
  ]),
)

const nodeResolverExtensions = [
  '.mjs',
  '.js',
  '.cjs',
  '.mts',
  '.ts',
  '.jsx',
  '.tsx',
]

const importXResolverSettings = {
  'import-x/resolver-next': [
    createTypeScriptImportResolver({
      alwaysTryTypes: true,
      project: './tsconfig.json',
    }),
    createNodeResolver({
      extensions: nodeResolverExtensions,
    }),
  ],
}

/**
 * Rewrite `eslint-config-ts-prefixer`'s legacy import-x resolver setting.
 * @param config - One flat-config entry from the shared preset.
 * @returns Equivalent config with the current resolver-next API.
 * @example
 * tsPrefixer.map(withImportXResolverNext)
 */
function withImportXResolverNext(config) {
  if (!config.settings?.['import-x/resolver']) return config

  const { ['import-x/resolver']: _legacyResolver, ...settings } =
    config.settings

  // eslint-plugin-import-x now expects resolver objects from resolver-next;
  // keeping the legacy key makes every import rule fail before real linting.
  return {
    ...config,
    settings: {
      ...settings,
      ...importXResolverSettings,
    },
  }
}

/** A child process can run `npx skills add`, which is how early versions of the app installed skills. */
const childProcessModuleNames = ['child_process', 'node:child_process']
/** Modules that open a connection or start a process. ESLint compares exact names, so both forms are listed. */
const outboundModuleNames = [
  ...['http', 'https', 'http2', 'net', 'tls', 'dgram'].flatMap((name) => [
    name,
    `node:${name}`,
  ]),
  'undici',
  ...childProcessModuleNames,
  // Each of these three has one file that may import it, below.
  '@orpc/client/fetch',
  'electron-updater',
  'electron-devtools-installer',
]
/** Electron answers to each of these names with the same exports, `net` included. */
const electronModuleNames = [
  'electron',
  'electron/main',
  'electron/common',
  'electron/renderer',
  'electron/utility',
]

const outboundRequestMessage =
  'The app does not download skills, so this code opens no connection and starts no process. A new connection or process is a decision of the owner: ARCHITECTURE.md names the allowed ones.'

/**
 * Build the rules that keep network and process access out of code with full
 * access to the Mac. Applied to every main-process, preload and shared file,
 * then loosened for each file that needs one kind of access on purpose.
 * @param options.allowedModuleNames - Entries of `outboundModuleNames` this file may import.
 * @param options.allowFetch - True only for the Unsplash background client.
 * @returns Flat-config rules at error severity.
 * @example
 * outboundRequestRules({ allowedModuleNames: ['electron-updater'] })
 */
function outboundRequestRules({
  allowedModuleNames = [],
  allowFetch = false,
} = {}) {
  const bannedModuleNames = outboundModuleNames.filter(
    (name) => !allowedModuleNames.includes(name),
  )
  const bannedMemberNames = [
    ...(allowFetch ? [] : ['fetch']),
    'downloadURL',
    'WebSocket',
  ]
  // `no-restricted-imports` reads static imports only. A dynamic import of
  // `electron` carries `net` with it, and a name that is not a plain string
  // cannot be checked.
  const bannedDynamicImports = [
    ...[...bannedModuleNames, ...electronModuleNames].flatMap((name) => [
      `ImportExpression[source.value="${name}"]`,
      `CallExpression[callee.name="require"][arguments.0.value="${name}"]`,
    ]),
    'ImportExpression[source.type!="Literal"]',
    'CallExpression[callee.name="require"][arguments.0.type!="Literal"]',
    // Both hand out any built-in module by name.
    'Identifier[name=/^(getBuiltinModule|createRequire)$/]',
  ]
  // Reaches `globalThis.fetch`, `session.defaultSession.fetch`, `globalThis['fetch']`
  // and `const { fetch } = globalThis`.
  const bannedMembers = bannedMemberNames.flatMap((name) => [
    `MemberExpression[property.name="${name}"]`,
    `MemberExpression[property.value="${name}"]`,
    `ObjectPattern > Property[key.name="${name}"]`,
  ])

  return {
    'no-restricted-globals': [
      'error',
      ...[
        ...(allowFetch ? [] : ['fetch']),
        'WebSocket',
        'XMLHttpRequest',
        'EventSource',
      ].map((name) => ({ name, message: outboundRequestMessage })),
    ],
    'no-restricted-imports': [
      'error',
      {
        paths: [
          ...bannedModuleNames.map((name) => ({
            name,
            message: outboundRequestMessage,
          })),
          // The default export carries `net` with it, and a utility process
          // is a child process that runs a Node script.
          ...electronModuleNames.map((name) => ({
            name,
            importNames: ['net', 'utilityProcess', 'default'],
            message: outboundRequestMessage,
          })),
        ],
      },
    ],
    'no-restricted-syntax': [
      'error',
      ...[...bannedDynamicImports, ...bannedMembers].map((selector) => ({
        selector,
        message: outboundRequestMessage,
      })),
    ],
  }
}

export default defineConfig([
  ...tsPrefixer.map(withImportXResolverNext),
  {
    languageOptions: {
      parserOptions: {
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    ignores: [
      'out/**',
      'dist/**',
      'node_modules/**',
      'coverage/**',
      '*.config.js',
      '*.config.ts',
      '*.config.mjs',
      '.storybook/**',
      'storybook-static/**',
      'scripts/**',
      // Plain CommonJS, outside every tsconfig, because Electron loads it with `-r`.
      'e2e/helpers/record-dock-icons.cjs',
      'e2e/helpers/record-outbound-requests.cjs',
      'website/**',
      // Local design trials have a separate runtime and are never shipped.
      '_trials/**',
      // Agent tooling (Claude Code skills), not app source — keep out of linting.
      '.claude/**',
      // Local agent skills are ignored by git but may exist while running skills.
      '.agents/**',
    ],
  },
  // React "You Might Not Need an Effect" rules (explicit instead of configs.recommended)
  {
    plugins: {
      'react-you-might-not-need-an-effect': reactYouMightNotNeedAnEffect,
    },
    rules: {
      'react-you-might-not-need-an-effect/no-adjust-state-on-prop-change':
        'error',
      'react-you-might-not-need-an-effect/no-reset-all-state-on-prop-change':
        'error',
      'react-you-might-not-need-an-effect/no-event-handler': 'error',
      'react-you-might-not-need-an-effect/no-pass-live-state-to-parent':
        'error',
      'react-you-might-not-need-an-effect/no-pass-data-to-parent': 'error',
      'react-you-might-not-need-an-effect/no-initialize-state': 'error',
      'react-you-might-not-need-an-effect/no-chain-state-updates': 'error',
      'react-you-might-not-need-an-effect/no-derived-state': 'error',
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
    },
  },
  {
    plugins: {
      '@laststance/react-next': laststanceReactNextPlugin,
    },
    rules: {
      ...laststanceReactNextRules,
      // Keep the stricter prop-drilling depth while still enforcing the rule at error severity.
      '@laststance/react-next/no-set-state-prop-drilling': ['error'],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: './tsconfig.json',
      },
    },
    rules: {
      '@laststance/react-next/no-single-use-hook-file': 'error',
    },
  },
  {
    files: ['src/{main,preload,shared}/**/*.{ts,mts,js,mjs}'],
    ignores: ['src/**/*.test.ts'],
    rules: outboundRequestRules(),
  },
  {
    // Downloads background images, never skills; its hosts are fixed in the file.
    files: ['src/main/services/backgroundsRemote.ts'],
    rules: outboundRequestRules({
      allowFetch: true,
      allowedModuleNames: ['@orpc/client/fetch'],
    }),
  },
  {
    // Runs macOS `open` to show a folder in the user's terminal.
    files: ['src/main/ipc/folder.ts'],
    rules: outboundRequestRules({
      allowedModuleNames: childProcessModuleNames,
    }),
  },
  {
    // Downloads app updates from GitHub Releases, never skills.
    files: ['src/main/updater.ts'],
    rules: outboundRequestRules({ allowedModuleNames: ['electron-updater'] }),
  },
  {
    // Downloads React and Redux DevTools in development; never in a packaged app.
    files: ['src/main/utils/installDevelopmentDevToolsExtensions.ts'],
    rules: outboundRequestRules({
      allowedModuleNames: ['electron-devtools-installer'],
    }),
  },
])
