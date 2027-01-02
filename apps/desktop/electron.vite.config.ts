import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import { codeInspectorPlugin } from 'code-inspector-plugin'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import babel from '@rolldown/plugin-babel'
import tailwindcss from '@tailwindcss/vite'
import pkg from './package.json'
import { injectRendererContentSecurityPolicy } from './src/main/utils/injectRendererContentSecurityPolicy'

const srcAlias = {
  '@': resolve(__dirname, 'src'),
}

export default defineConfig({
  main: {
    resolve: { alias: srcAlias },
    build: {
      // Preserve bundled CommonJS interop; native dependencies remain explicitly external below.
      externalizeDeps: false,
      rolldownOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
        },
        // Sharp resolves native @img packages from its own installed directory; bundling moves that lookup into out/main.
        // A new entry needs a line under `files` in electron-builder.yml, or the packaged app cannot find the package.
        external: ['electron', 'sharp'],
        // Keep package.json and native launches pointed at the existing ESM entry.
        output: {
          format: 'es',
          entryFileNames: '[name].mjs',
          chunkFileNames: 'chunks/[name]-[hash].mjs',
        },
      },
    },
  },
  preload: {
    resolve: { alias: srcAlias },
    define: {
      __E2E_BUILD__: JSON.stringify(process.env.E2E_BUILD === '1'),
    },
    build: {
      // Sandboxed preload keeps its dependencies bundled and exposes only the Electron bridge.
      externalizeDeps: false,
      rolldownOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
        },
        external: ['electron'],
        output: {
          format: 'cjs',
          entryFileNames: '[name].js',
        },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    resolve: { alias: srcAlias },
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
      __E2E_BUILD__: JSON.stringify(process.env.E2E_BUILD === '1'),
    },
    build: {
      rolldownOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          settings: resolve(__dirname, 'src/renderer/settings/index.html'),
        },
      },
    },
    plugins: [
      codeInspectorPlugin({
        bundler: 'vite',
        hotKeys: ['altKey'],
      }),
      tailwindcss(),
      react(),
      // React Compiler (stable): auto-memoizes components/hooks so manual
      // useMemo / useCallback / memo can be removed from renderer source.
      babel({ presets: [reactCompilerPreset()] }),
      {
        name: 'renderer-content-security-policy',
        transformIndexHtml: {
          order: 'post',
          handler: (html, context) =>
            injectRendererContentSecurityPolicy(
              html,
              context.server?.resolvedUrls?.local[0] ??
                context.server?.resolvedUrls?.network[0],
            ),
        },
      },
    ],
  },
})
