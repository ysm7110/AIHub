// [cc/ext] Blender on this PC: is it there, is AI Hub's add-on in it, and putting it in / taking it out with Blender's OWN
// command (`blender --command extension …`). Only with every Blender closed (it saves Blender's settings), never while a
// room runs or a review goes on, never by itself. The installed files are read and compared with the app's: that, not
// anything Blender says, is what `trusted` means.
import { app } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import words from '../../../../config/blender.default.json'
import { activeReviewCount } from '../../claudeCode/review'
import { runs } from '../../claudeCode/runCore'
import { atLeast } from './blenderCore'
import { markOfBytes, marks } from './blenderMarks'

export { marks }

const ADDON_ID = 'aihub_link'
const REPO = 'user_default'

export type BlenderReadyState = 'none' | 'old' | 'addon' | 'addonOld' | 'closed' | 'ready'
export interface BlenderReady {
  state: BlenderReadyState
  /** of the newest Blender found, "5.3" ('' = none) */
  version: string
  text: string
}

export interface SetupDeps {
  env: Record<string, string | undefined>
  /** the add-on's source folder in the app (real files on disk) */
  source: () => string
  /** the marks of the add-on's files fixed when the app was built (null = none: nothing is trusted or installed) */
  expected: () => Map<string, string> | null
  /** a folder of the app's own for the package that is built before installing */
  work: () => string
  /** runs a program with a time limit. Never throws */
  run: (exe: string, args: string[], timeoutMs: number) => Promise<{ ok: boolean; out: string }>
  /** why nothing may be installed right now ('' = it may) */
  busy: () => string
  /** Blender programs connected now */
  connected: () => number
}

const say = (text: string, version: string): string => text.replace('{version}', version).replace('{min}', words.minVersion)

export function createBlenderSetup(d: SetupDeps) {
  let installing = false

  /** the newest Blender of the official installer: its folder name says the version */
  const find = (): { exe: string; version: string } | null => {
    const roots = [d.env['ProgramFiles'] ?? 'C:\\Program Files', d.env['ProgramW6432']].filter((r): r is string => !!r)
    let best: { exe: string; version: string } | null = null
    for (const root of new Set(roots)) {
      const base = join(root, 'Blender Foundation')
      let names: string[]
      try {
        names = readdirSync(base)
      } catch {
        continue
      }
      for (const name of names) {
        const version = /^Blender (\d{1,2}\.\d{1,2})$/.exec(name)?.[1]
        const exe = join(base, name, 'blender.exe')
        if (version && existsSync(exe) && (!best || atLeast(version, best.version))) best = { exe, version }
      }
    }
    return best
  }

  const userDir = (version: string): string => d.env['BLENDER_USER_RESOURCES'] || join(d.env['APPDATA'] ?? '', 'Blender Foundation', 'Blender', version)
  const installed = (version: string): string => join(d.env['BLENDER_USER_EXTENSIONS'] || join(userDir(version), 'extensions'), REPO, ADDON_ID)

  /** the folder holds exactly the files the app was built with */
  const genuine = (dir: string): boolean => {
    const have = marks(dir)
    const want = d.expected()
    return !!have && !!want?.size && have.size === want.size && [...want].every(([name, mark]) => have.get(name) === mark)
  }

  /** 'none' = not installed for this Blender, 'other' = installed but not the app's files */
  const addon = (version: string): 'none' | 'other' | 'same' => {
    const dir = installed(version)
    if (!existsSync(dir)) return 'none'
    return genuine(dir) ? 'same' : 'other'
  }

  /** A copy of the source in the app's own folder, made of exactly the bytes that were checked: null = the source is not what
   *  the app was built with. Nothing of it has run at this point. */
  const staged = (to: string): boolean => {
    const want = d.expected()
    if (!want?.size) return false
    rmSync(to, { recursive: true, force: true })
    for (const [name, mark] of want) {
      const bytes = readFileSync(join(d.source(), ...name.split('/')))
      if (markOfBytes(bytes) !== mark) return false
      mkdirSync(dirname(join(to, ...name.split('/'))), { recursive: true })
      writeFileSync(join(to, ...name.split('/')), bytes)
    }
    return true
  }

  /** The add-on of this Blender (version "5.3.1" or "5.3") is exactly the app's: the one in `from`, where the running Blender
   *  says it loaded it, or else the installed one. (A changed add-on could name another folder: this catches another copy,
   *  not one that lies.) */
  const trusted = (version: string, from?: string): boolean => {
    const short = /^(\d{1,2}\.\d{1,2})(\.|$)/.exec(version)?.[1]
    if (!short) return false
    if (from === undefined) return addon(short) === 'same'
    return isAbsolute(from) && !/^[\\/]{2}/.test(from) && basename(from) === ADDON_ID && genuine(from)
  }

  const ready = (): BlenderReady => {
    const found = find()
    const of = (state: BlenderReadyState, version = found?.version ?? ''): BlenderReady => ({ state, version, text: say(words.states[state], version) })
    if (!found) return of('none')
    if (!atLeast(found.version, words.minVersion)) return of('old')
    const a = addon(found.version)
    if (a !== 'same') return of(a === 'none' ? 'addon' : 'addonOld')
    return of(d.connected() > 0 ? 'ready' : 'closed')
  }

  /** true = a Blender is open, null = could not be told */
  const open = async (): Promise<boolean | null> => {
    const r = await d.run(join(d.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tasklist.exe'), ['/FI', 'IMAGENAME eq blender.exe', '/FO', 'CSV', '/NH'], 15_000)
    return r.ok ? /"blender\.exe"/i.test(r.out) : null
  }

  type Done = { ok: boolean; text: string }
  const no = (text: string): Done => ({ ok: false, text })

  /** the checks every change needs; the Blender to use, or why not */
  const allowed = async (): Promise<{ exe: string; version: string } | Done> => {
    const found = find()
    if (!found || !atLeast(found.version, words.minVersion)) return no(words.install.noBlender)
    if (d.busy()) return no(words.install.busy)
    const running = await open()
    if (running !== false) return no(running ? words.install.open : words.install.unknown)
    // a first install would make this version's settings, and Blender would no longer offer to bring the old ones over
    const own = d.env['BLENDER_USER_RESOURCES']
    if (!own && !existsSync(join(userDir(found.version), 'config', 'userpref.blend'))) return no(words.install.firstRun)
    return found
  }

  const change = async (work: (blender: { exe: string; version: string }) => Promise<Done>): Promise<Done> => {
    if (installing) return no(words.install.running)
    installing = true
    try {
      const blender = await allowed()
      return 'exe' in blender ? await work(blender) : blender
    } finally {
      installing = false
    }
  }

  const install = (): Promise<Done> =>
    change(async ({ exe, version }) => {
      const dir = d.work()
      const zip = join(dir, `${ADDON_ID}.zip`)
      const copy = join(dir, 'source', ADDON_ID)
      try {
        mkdirSync(dir, { recursive: true })
        rmSync(zip, { force: true })
        let same = false
        try {
          same = staged(copy)
        } catch {
          /* a file is missing or cannot be read */
        }
        if (!same) return no(words.install.changed)
        const built = await d.run(exe, ['--factory-startup', '--offline-mode', '--command', 'extension', 'build', '--source-dir', copy, '--output-filepath', zip], words.installTimeoutMs)
        if (!built.ok || !existsSync(zip)) return no(words.install.fail)
        // asked again: building took a moment
        if ((await open()) !== false) return no(words.install.open)
        const put = await d.run(exe, ['--offline-mode', '--command', 'extension', 'install-file', '-r', REPO, '--enable', zip], words.installTimeoutMs)
        // the command's own word is not taken: the files are looked at
        return put.ok && addon(version) === 'same' ? { ok: true, text: words.install.done } : no(words.install.fail)
      } catch {
        return no(words.install.fail)
      } finally {
        rmSync(zip, { force: true })
        rmSync(join(dir, 'source'), { recursive: true, force: true })
      }
    })

  const remove = (): Promise<Done> =>
    change(async ({ exe, version }) => {
      const r = await d.run(exe, ['--offline-mode', '--command', 'extension', 'remove', ADDON_ID], words.installTimeoutMs)
      return r.ok && addon(version) === 'none' ? { ok: true, text: words.install.removed } : no(words.install.removeFail)
    })

  return { find, ready, trusted, install, remove, installedDir: installed }
}

const run: SetupDeps['run'] = (exe, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(exe, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => resolve({ ok: !error, out: String(stdout) }))
  })

let connected: () => number = () => 0
/** ./blenderLink.ts tells how many Blender programs are connected */
export const countConnected = (count: () => number): void => {
  connected = count
}

const setup = createBlenderSetup({
  env: process.env,
  source: () => join(app.getAppPath(), 'resources', 'blender-addon', ADDON_ID).replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'),
  expected: () => (typeof __BLENDER_ADDON_MARKS__ === 'undefined' ? null : new Map(Object.entries(__BLENDER_ADDON_MARKS__))),
  work: () => join(app.getPath('userData'), 'blender'),
  run,
  busy: () => (runs.size || activeReviewCount() ? 'busy' : ''),
  connected: () => connected()
})

export const blenderReady = (): BlenderReady => setup.ready()
export const installAddon = (): Promise<{ ok: boolean; text: string }> => setup.install()
export const removeAddon = (): Promise<{ ok: boolean; text: string }> => setup.remove()
export const trustedAddon = (version: string, from?: string): boolean => setup.trusted(version, from)
/** where the add-on lies for this Blender (to open the folder, and for the "work folder overlaps" rule) */
export const addonFolder = (version: string): string => setup.installedDir(version)
