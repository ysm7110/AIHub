import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import { build as viteBuild } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import releaseRepoFile from './scripts/release-repo.json'
import { parseRepo } from './src/main/update/teamUpdateCore'
import { marks } from './src/main/extTools/servers/blenderMarks'

// [update] Which commit this build is made from + how the app updates itself (src/main/update).
//  - `npm run dev` / `npm run dist`  = mode "source": the in-app updater compares the source folder with GitHub (git pull + rebuild)
//  - `npm run dist:team` (--mode team) = mode "team": installer method. NO source folder is baked in, the release repository is FIXED here.
// The method is decided here, at build time. The app never guesses it from app.isPackaged or from a folder.
const root = resolve('.')
const git = (args: string[]): string => {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return ''
  }
}
// team build: if git cannot be read, stop the build (a lenient '' would make a dirty / unknown tree look clean)
const gitStrict = (args: string[]): string => {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch (e) {
    throw new Error(`team 빌드: git ${args.join(' ')} 를 읽지 못해 빌드를 멈춰요. (${(e as Error).message.split('\n')[0]})`)
  }
}

export default defineConfig(({ mode }) => {
  const team = mode === 'team'
  const defaultRepo = releaseRepoFile.repo
  // Test builds only: AIHUB_RELEASE_REPO=owner/repo (checked). Such a build is marked releaseTest and release:check refuses it.
  const wanted = team ? (process.env.AIHUB_RELEASE_REPO ?? '').trim() || defaultRepo : ''
  if (team && !parseRepo(wanted)) throw new Error(`AIHUB_RELEASE_REPO 형식이 올바르지 않아요(owner/repo): ${wanted}`)
  const g = team ? gitStrict : git
  const commit = g(['rev-parse', 'HEAD'])
  if (team && !/^[0-9a-f]{40}$/.test(commit)) throw new Error(`team 빌드: 현재 커밋(HEAD)을 알 수 없어 빌드를 멈춰요: "${commit}"`)
  const buildInfo = {
    mode: team ? 'team' : 'source',
    commit,
    commitDate: g(['log', '-1', '--format=%cI']),
    dirty: g(['status', '--porcelain']) !== '',
    sourceDir: team ? '' : root,
    releaseRepo: wanted,
    releaseTest: team && wanted !== defaultRepo
  }
  // [cc/ext] the Blender add-on as it is now: only these exact files are installed into Blender and trusted
  const addon = marks(resolve('resources/blender-addon/aihub_link'))
  if (!addon?.size) throw new Error('resources/blender-addon/aihub_link 를 읽지 못해 빌드를 멈춰요.')
  return {
    main: {
      define: { __BUILD_INFO__: JSON.stringify(buildInfo), __BLENDER_ADDON_MARKS__: JSON.stringify(Object.fromEntries(addon)) },
      // team build: also write the facts next to the bundle so release:check can read them from app.asar
      plugins: team
        ? [
            {
              name: 'aihub-build-info',
              generateBundle() {
                this.emitFile({ type: 'asset', fileName: 'build-info.json', source: JSON.stringify(buildInfo, null, 2) })
              }
            }
          ]
        : [],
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
      // [phoneLink] The phone page (src/renderer/phone.html) is built on its own after the app: it shares no file with the app,
      // so the entrance (src/main/phoneLink/page.ts) hands out phone.html + phone-assets/* and nothing of the app itself.
      // The team installer does not have it.
      // tailwindcss: only generates the utility classes of the rich message renderer (src/renderer/ClaudeCode/rich/rich.css)
      plugins: [
        react(),
        tailwindcss(),
        !team && {
          name: 'aihub-phone-page',
          apply: 'build',
          async writeBundle({ dir }) {
            await viteBuild({
              configFile: false,
              root: resolve('src/renderer'),
              base: './',
              logLevel: 'warn',
              plugins: [react()],
              build: {
                outDir: dir,
                emptyOutDir: false,
                assetsDir: 'phone-assets',
                assetsInlineLimit: 0,
                modulePreload: false,
                rollupOptions: { input: resolve('src/renderer/phone.html') }
              }
            })
          }
        }
      ]
    }
  }
})
