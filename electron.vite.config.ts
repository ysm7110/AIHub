import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: { index: resolve('src/main/index.ts') },
        // Native / prebuilt binaries are loaded from node_modules at run time (asarUnpack in package.json)
        external: ['@lydell/node-pty', 'better-sqlite3']
      }
    }
  },
  preload: {
    build: {
      // Sandboxed preloads cannot load shared chunks or ESM: bundle each entry alone as CommonJS.
      isolatedEntries: true,
      externalizeDeps: false,
      rollupOptions: {
        input: {
          app: resolve('src/preload/app.ts'),
          site: resolve('src/preload/site.ts')
        },
        output: { format: 'cjs', entryFileNames: '[name].cjs' }
      }
    }
  },
  renderer: {
    root: 'src/renderer',
    build: {
      // KaTeX (math) fonts stay files: a font inlined as data: would be blocked by the CSP (no font-src data:)
      assetsInlineLimit: (file: string) => (/KaTeX_/.test(file) ? false : undefined),
      rollupOptions: {
        input: { index: resolve('src/renderer/index.html') }
      }
    },
    // tailwindcss: only generates the utility classes of the rich message renderer (src/renderer/ClaudeCode/rich/rich.css)
    plugins: [react(), tailwindcss()]
  }
})
