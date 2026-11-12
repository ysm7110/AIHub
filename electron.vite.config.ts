import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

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
      rollupOptions: {
        input: { index: resolve('src/renderer/index.html') }
      }
    },
    plugins: [react()]
  }
})
