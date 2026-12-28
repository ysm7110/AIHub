// [cc/ext] Where an exported .fbx may be put, and putting it there. Blender never hears of the place: the app holds the bytes
// (./blenderLink.ts runExport) and writes one NEW file in the room's folder. A file that is there is never changed or removed.
// The place is looked at before the card and again right before writing; both must be the very same folders. Everything of the
// writing is one step (sync): nothing else of the app happens between the last look and the last byte.
// While it is written nobody else can open, move or remove it, nor move a folder above it (LOCKED).
// Not kept from: an empty file may appear for a moment where a folder was swapped for a link in that very instant. And to take a
// file of ours away it has to be let go first: another program would have to put its own there between two calls in a row.
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, realpathSync, statSync, unlinkSync, writeSync, type BigIntStats } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import more from '../../../../config/external-tools-blender-change.default.json'
import { exportParts } from './blenderCore'

const W = more.export

/** one place for one new file. Plain values only: it is part of the plan the card stands for */
export interface ExportPlace {
  /** the room's real folder, and which one that is */
  room: string
  roomId: string
  /** the real folder of the file, and which one that is */
  dir: string
  dirId: string
  name: string
  /** folder and name as the person reads them, from the room's folder on */
  file: string
}
export type FoundPlace = { ok: true; place: ExportPlace } | { ok: false; text: string }
/** left = a file of ours could not be taken away again */
export type Written = { did: 'yes' } | { did: 'no'; text: string } | { did: 'left' }

const code = (e: unknown): string | undefined => (e as NodeJS.ErrnoException).code
const idOf = (path: string): string => {
  const s = statSync(path, { bigint: true })
  return `${s.dev}:${s.ino}`
}
/** throws when it cannot be told */
const isFolder = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch (e) {
    if (code(e) === 'ENOENT' || code(e) === 'ENOTDIR') return false
    throw e
  }
}

const UNITY = ['assets', 'packages', 'library', 'projectsettings']
/** a folder Unity (or git) looks after by itself */
function keptBy(dir: string): string {
  for (let at = dir; dirname(at) !== at; at = dirname(at)) {
    const name = basename(at).toLowerCase()
    if (name === '.git') return W.git
    if (UNITY.includes(name) && isFolder(join(dirname(at), 'Assets')) && isFolder(join(dirname(at), 'ProjectSettings'))) return W.unity
  }
  return ''
}

/** a name like it that is free, only to propose it */
function freeName(name: string, taken: ReadonlySet<string>): string {
  const stem = name.slice(0, -4).replace(/_\d{2}$/, '')
  for (let i = 2; i < 100; i++) {
    const next = `${stem}_${String(i).padStart(2, '0')}${name.slice(-4)}`
    if (!taken.has(next.toLowerCase())) return next
  }
  return ''
}

/** folder = the room's; path = as the AI gave it */
export function findPlace(folder: string, path: string): FoundPlace {
  const no = (text: string): FoundPlace => ({ ok: false, text })
  const parts = exportParts(path)
  if ('why' in parts) return no(parts.why)
  const name = parts[parts.length - 1]
  try {
    const room = realpathSync.native(folder)
    let at = room
    for (const part of parts.slice(0, -1)) {
      at = join(at, part)
      let s
      try {
        s = lstatSync(at)
      } catch (e) {
        if (code(e) === 'ENOENT') return no(W.noFolder)
        throw e
      }
      // (a junction is one too)
      if (s.isSymbolicLink()) return no(W.link)
      if (!s.isDirectory()) return no(W.noFolder)
    }
    const dir = realpathSync.native(at)
    const below = relative(room, dir)
    const steps = below ? below.split(/[\\/]/) : []
    if (isAbsolute(below) || steps.includes('..') || steps.length !== parts.length - 1) return no(W.link)
    const kept = keptBy(dir)
    if (kept) return no(kept)
    const taken = new Set(readdirSync(dir).map((n) => n.toLowerCase()))
    if (taken.has(name.toLowerCase()) || exists(join(dir, name))) {
      const free = freeName(name, taken)
      return no(free ? W.taken.replace('{name}', () => name).replace('{free}', () => [...steps, free].join('/')) : W.takenAll.replace('{name}', () => name))
    }
    return { ok: true, place: { room, roomId: idOf(room), dir, dirId: idOf(dir), name, file: [...steps, name].join('/') } }
  } catch {
    return no(W.unknown)
  }
}
/** also a short name (ROBOT~1.FBX) and a link that leads nowhere */
function exists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch (e) {
    if (code(e) === 'ENOENT') return false
    throw e
  }
}

/** a new file only, and nobody else may have it open: libuv's UV_FS_O_EXLOCK (Windows; Node has no name for it) */
const LOCKED = constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (process.platform === 'win32' ? 0x10000000 : 0)

/** is what lies at the path the very file that was opened? */
function same(made: BigIntStats, path: string): boolean {
  try {
    const now = lstatSync(path, { bigint: true })
    return now.isFile() && now.dev === made.dev && now.ino === made.ino && now.birthtimeNs === made.birthtimeNs
  } catch {
    return false
  }
}

/** Never throws. step is for the tests: called after the last look, with the empty file there, with all of it written, and with it let go to be removed */
export function writeNew(place: ExportPlace, data: Buffer, step: (at: 'looked' | 'open' | 'written' | 'let go') => void = () => undefined): Written {
  const now = findPlace(place.room, place.file)
  if (!now.ok) return { did: 'no', text: now.text }
  if ((Object.keys(place) as (keyof ExportPlace)[]).some((k) => now.place[k] !== place[k])) return { did: 'no', text: W.moved }
  const path = join(place.dir, place.name)
  let fd: number
  step('looked')
  try {
    fd = openSync(path, LOCKED)
  } catch (e) {
    return { did: 'no', text: code(e) === 'EEXIST' ? W.appeared : W.write }
  }
  let made: BigIntStats | null = null
  const there = (): boolean => {
    try {
      return realpathSync.native(path) === path && idOf(place.dir) === place.dirId && idOf(place.room) === place.roomId && made !== null && same(made, path)
    } catch {
      return false
    }
  }
  const close = (): void => {
    try {
      closeSync(fd)
    } catch {
      /* the file is as it is */
    }
  }
  /** takes back only what this call made. Locked, it cannot be removed by us either */
  const giveUp = (text: string): Written => {
    close()
    try {
      step('let go')
      if (!made || !same(made, path)) return { did: 'left' }
      unlinkSync(path)
      return { did: 'no', text }
    } catch {
      return { did: 'left' }
    }
  }
  try {
    made = fstatSync(fd, { bigint: true })
    step('open')
    if (!there()) return giveUp(W.moved)
    for (let at = 0; at < data.length; ) at += writeSync(fd, data, at)
    step('written')
    if (!there()) return giveUp(W.moved)
    if (fstatSync(fd).size !== data.length) return giveUp(W.write)
  } catch {
    return giveUp(W.write)
  }
  close()
  return { did: 'yes' }
}
