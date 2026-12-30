// [cc/ext] Menus of the project itself ([MenuItem("Tools/…")] in a script under Assets) that the person picked and an AI may
// ask for (docs/plans/2026-12-26-unity-custom-menu.md). A menu runs any code without limits, so every call needs its card; what
// is here only makes sure the card is right about WHICH menu it is and which file it is written in:
//  - pickable(): never Unity's own menus, nor names that say build / upload / package / quit (a sieve of names, no more)
//  - scanMenus(): reads every .cs under Assets and Packages. One clean declaration of the path, which is written nowhere else as a
//    whole text (comments and constants count too): when in doubt the menu is not offered
//  - the file's fingerprint: another content than when it was picked = not allowed any more
// Not seen: that code this file calls has changed; that Unity still runs an older build of the file; a second menu of the same
// path in a downloaded package or a DLL, or one that puts its path together from pieces. The card says so.
// No electron here. Which ones are picked: ../store.ts, handed in as `picks`.
import { createHash } from 'node:crypto'
import { statSync, type BigIntStats } from 'node:fs'
import { open, readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { ExtCardInfo } from '../../../shared/ipc'
import type { Checked, ExtProgram } from '../hub'
import { MENU_PATH_MAX, menuPathProblem, parseMenus, parseSelection } from './unityCore'
import { hasUnseen, quoted, type ExtArgs } from './toolCore'
import { idOf, realAsset, within } from './unityCheck'

// ---------- names ----------

/** the menus Unity itself has; what a project or a package adds under them cannot be told from Unity's own */
const OWN_ROOTS = new Set(['assets', 'component', 'context', 'edit', 'file', 'gameobject', 'help', 'jobs', 'services', 'window'])
const NEVER = ['build', 'deploy', 'publish', 'upload', 'package', 'quit', 'exit', '빌드', '배포', '업로드', '패키지', '종료', '출시', '퍼블리시']

/** May this path be shown for picking at all? By its letters only: whether there is such a menu is looked up elsewhere. */
export function pickable(path: string): boolean {
  if (!path || path.length > MENU_PATH_MAX || menuPathProblem(path) || hasUnseen(path)) return false
  const plain = path.normalize('NFKC').toLowerCase()
  // one that ends like a shortcut ("Step #1") is told apart from one nowhere: never offered, never run
  return menuName(path) === path && !OWN_ROOTS.has(plain.split('/')[0].trim()) && !NEVER.some((w) => plain.includes(w))
}
/** Unity lists "Tools/A" for [MenuItem("Tools/A %g")]: the shortcut is a last word that begins with one of these (tried) */
export function menuName(raw: string): string {
  const at = raw.lastIndexOf(' ')
  if (at < 0 || !/^[%^#&_]\S*$/.test(raw.slice(at + 1, at + 200))) return raw
  let end = at
  while (raw[end - 1] === ' ') end--
  return raw.slice(0, end)
}

// ---------- one script ----------
// Two looks at the same text, and neither takes C# apart (what a comment, a text or an #if really covers is easy to get wrong):
//  - declarations(): narrow. Only one clean shape on a line of its own, and only where nothing before it could switch it off
//  - eachText(): wide. EVERYTHING between two neighbouring quotes, also behind #if, in constants and in comments (but for lines
//    that surely are one: notes()). A path that is
//    written once more as a whole text anywhere is not offered. A path inside a longer text or without quotes ("// Tools/A
//    does …", Debug.Log("Tools/A done")) does not count: only a whole text can name a menu, and people do write those.
// All of it takes time in proportion to the length, whatever the file holds.

/** a line ends here for C# */
const NL = '\\r\\n\\u0085\\u2028\\u2029'
const GAP = '[ \\t]{0,20}'
/** [MenuItem("…")], also with false / true (= only the check whether it is enabled) and a number */
const DECLARED = new RegExp(`\\[${GAP}(?:UnityEditor\\.)?MenuItem${GAP}\\(${GAP}"([^"\\\\${NL}]{1,400})"${GAP}(?:,${GAP}(?:(?:isValidateFunction${GAP}:${GAP}|validate${GAP}=${GAP})?(true|false)${GAP}(?:,${GAP}-?\\d{1,9}${GAP})?|priority${GAP}=${GAP}-?\\d{1,9}${GAP}))?\\)${GAP}\\]`, 'y')
const BEFORE = new RegExp(`(?:^|[${NL}])[ \\t]{0,200}\\[${GAP}(?:UnityEditor\\.)?$`)
const NEW_LINE = new RegExp(`^[${NL}]`)
const DIRECTIVE = new RegExp(`(?:^|[${NL}])[^\\S${NL}]{0,200}#[^\\S${NL}]{0,20}(if|elif|else|endif|undef)(?![\\w])([^${NL}]{0,200})`, 'g')
/** more of them in one script are not offered */
const DECLARED_MAX = 2000

interface Declared {
  /** as it is written, with the shortcut */
  raw: string
  /** where its text begins (the quote) */
  at: number
  /** only says whether the menu is enabled: never another menu */
  check: boolean
}
/** The clean ones. Whatever is not in here still counts as "this path is written there". */
function declarations(s: string): Declared[] {
  const out: Declared[] = []
  if (!s.includes('MenuItem') || s.includes('\ufffd')) return out // letters that could not be read: the card would be wrong
  // a text over several lines may begin here
  const raw3 = s.indexOf('"""')
  let open = -1
  let close = -1
  let nextOpen = s.indexOf('/*')
  let nextClose = s.indexOf('*/')
  /** open #if, and how many of them are not known to be on in the editor */
  const ifs: boolean[] = []
  let off = 0
  DIRECTIVE.lastIndex = 0
  let d = DIRECTIVE.exec(s)
  for (let w = s.indexOf('MenuItem'); w >= 0 && out.length < DECLARED_MAX; w = s.indexOf('MenuItem', w + 8)) {
    if (raw3 >= 0 && raw3 < w) break
    for (; nextOpen >= 0 && nextOpen < w; nextOpen = s.indexOf('/*', nextOpen + 1)) open = nextOpen
    for (; nextClose >= 0 && nextClose < w; nextClose = s.indexOf('*/', nextClose + 1)) close = nextClose
    for (; d && d.index < w; d = DIRECTIVE.exec(s)) {
      const on = d[1] === 'if' && d[2].replace(/\/\/.*/, '').trim() === 'UNITY_EDITOR'
      if (d[1] === 'undef' || (d[1] !== 'if' && !ifs.length)) return out // not to be followed any more
      if (d[1] !== 'if' && !ifs.pop()) off--
      if (d[1] !== 'endif') {
        ifs.push(on)
        if (!on) off++
      }
    }
    // the last comment that could be open here was not closed since: maybe this is a comment
    if (off || (open >= 0 && close < open + 2)) continue
    const line = BEFORE.exec(s.slice(Math.max(0, w - 300), w))
    if (!line || (line.index === 0 && w > 300 && !NEW_LINE.test(line[0]))) continue
    DECLARED.lastIndex = w - line[0].length + line[0].indexOf('[')
    const m = DECLARED.exec(s)
    if (m) out.push({ raw: m[1], at: DECLARED.lastIndex - m[0].length + m[0].indexOf('"'), check: m[2] === 'true' })
  }
  return out
}

/** What is written above a class is no second menu: the lines that begin with // (from, to), one after another. Only where such a
 *  line is a comment for certain: whatever an #if leaves out, only a comment of the other kind or a text over several lines could
 *  hold it, so with a sign of one of those anywhere in the file there are none. */
const NOTE = new RegExp(`(?:^|[${NL}])[^\\S${NL}]{0,200}//[^${NL}]*`, 'g')
function notes(s: string): (from: number, to: number) => boolean {
  if (/\/\*|\*\/|@\$*"|"""|\ufffd/.test(s)) return () => false
  const next = new RegExp(NOTE) // its own place in the text: several files are read at the same time
  let at = -1
  let end = -1
  let more = true
  // asked from front to back
  return (from, to) => {
    while (more && end <= from) {
      const m = next.exec(s)
      more = !!m
      if (!m) break
      at = m.index
      end = next.lastIndex
    }
    return at <= from && to < end
  }
}

/** Calls f with everything that stands between two quotes, once per pair (from = where the first quote is); gives way now and then. */
async function eachText(s: string, f: (text: string, from: number, to: number) => void, breathe: () => Promise<void>): Promise<void> {
  let n = 0
  for (let a = s.indexOf('"'); a >= 0; ) {
    const b = s.indexOf('"', a + 1)
    if (b < 0) return
    f(s.slice(a + 1, b), a, b)
    if ((++n & 1023) === 0) await breathe()
    a = b
  }
}
const ESCAPED = /\\(?:u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|x([0-9a-fA-F]{1,4})|([^]))/g
const plainOf = (s: string): string =>
  s.replace(ESCAPED, (_all, u?: string, U?: string, x?: string, c?: string) => {
    const code = parseInt(u ?? U ?? x ?? '', 16)
    return c !== undefined ? ('nrtvf'.includes(c) ? ' ' : c) : code <= 0x10ffff ? String.fromCodePoint(code) : ''
  })
/** longer than any path can be written, also with every letter as \U0000…. */
const LONG = 8000
/** 32 bits: two texts with the same number only means that a menu is left out for nothing */
function mark(s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return h >>> 0
}
/** The marks of all texts of one script that could name a menu. Very many are kept as a field of bits: never misses one, but may
 *  name some that are not there. */
class Marks {
  private static MANY = 65_536
  private static BITS = 1 << 21
  private list: number[] | Uint32Array = []
  private bits: Uint8Array | null = null
  note(text: string): void {
    if (!text.includes('/') && !text.includes('\\')) return
    let s = text.trim()
    if (s.length > LONG) s = menuName(s) // many spaces before a shortcut
    if (s.length > LONG) return
    if (s.includes('\\')) s = plainOf(s).trim()
    const name = menuName(s)
    this.add(name)
    if (name !== s) this.add(s)
  }
  private add(name: string): void {
    if (name.length > MENU_PATH_MAX || !name.includes('/')) return
    const m = mark(name)
    if (!this.bits && this.list.length >= Marks.MANY) {
      this.bits = new Uint8Array(Marks.BITS / 8)
      for (const x of this.list) this.set(x)
      this.list = []
    }
    if (this.bits) this.set(m)
    else (this.list as number[]).push(m)
  }
  private set(m: number): void {
    const b = m % Marks.BITS
    if (this.bits) this.bits[b >> 3] |= 1 << (b & 7)
  }
  /** nothing more is added: kept small */
  done(): this {
    this.list = Uint32Array.from(this.list)
    return this
  }
  /** what it takes in memory */
  get bytes(): number {
    return this.bits?.length ?? this.list.length * 4
  }
  /** those of `wanted` (mark -> anything) that are in here */
  find(wanted: ReadonlyMap<number, unknown>, hit: (m: number) => void): void {
    if (this.bits) {
      for (const m of wanted.keys()) if (this.bits[(m % Marks.BITS) >> 3] & (1 << (m % Marks.BITS & 7))) hit(m)
    } else for (const m of this.list) if (wanted.has(m)) hit(m)
  }
}

// ---------- every script of the project ----------

export interface MenuCode {
  path: string
  file: string
  hash: string
  /** this very state of the file */
  id: string
  /** as it is written, with the shortcut */
  raw: string
}
/** a menu that is only left out because its path is written again: in `also` */
export interface TwiceCode extends MenuCode {
  also: string
}
/** menus = the ones that are written once, in one clean declaration under Assets, by path */
export interface Found {
  menus: ReadonlyMap<string, MenuCode>
  twice: ReadonlyMap<string, TwiceCode>
}
export type Scan = Found | { problem: string }

export interface ScanLimits {
  /** files and folders looked at / scripts read / bytes of all of them */
  entries: number
  scripts: number
  bytes: number
  /** the menus of a bigger script are not offered; what is written in it still counts */
  clean: number
  /** bytes that are remembered of them */
  kept: number
}
const LIMITS: ScanLimits = { kept: 32 * 1024 * 1024, entries: 300_000, scripts: 30_000, bytes: 512 * 1024 * 1024, clean: 2 * 1024 * 1024 }
const AT_ONCE = 16
/** projects that are remembered */
const KNOWN_MAX = 3
/** so often at most it is looked again when something changed during a look */
const PASSES = 5
const PIECE = 1024 * 1024
/** the app does nothing else for this long at most (ms), but for one step */
const HOLD_MS = 10
const TOO_MANY = '프로젝트의 스크립트가 너무 많거나 커서 메뉴의 코드를 다 확인하지 못했어요. 다 확인하지 못하면 메뉴를 쓸 수 없어요.'
const NOT_READ = '프로젝트의 스크립트를 다 읽지 못해 메뉴의 코드를 확인하지 못했어요. 잠시 뒤 다시 해 주세요.'
class TooMuch extends Error {}

interface Known {
  id: string
  hash: string
  /** the raw paths it declares cleanly */
  raws: readonly string[]
  marks: Marks
}
interface Place {
  real: string
  shown: string
  /** a link or a package: Unity compiles it, but its menus are not shown as a file of the project */
  other: boolean
}
/** project -> what was read of each file (by its real path), and what came out of it for these very places */
const known = new Map<string, { files: Map<string, Known>; places: readonly Place[]; found: Found | null }>()
/** the ones used last stay */
function remember(project: string, k: { files: Map<string, Known>; places: readonly Place[]; found: Found | null }): void {
  known.delete(project)
  known.set(project, k)
  for (const p of known.keys()) if (known.size > KNOWN_MAX) known.delete(p)
}
const sizeOf = (k: Known): number => k.marks.bytes + k.raws.reduce((n, r) => n + 2 * r.length, 200)

async function readOne(file: string, was: Known | undefined, max: ScanLimits, room: (bytes: number) => void, breathe: () => Promise<void>): Promise<Known> {
  const s: BigIntStats = await stat(file, { bigint: true })
  const id = idOf(s)
  room(Number(s.size)) // also what was read before counts
  if (was?.id === id) return was
  if (!s.isFile()) throw new Error('not a file')
  const h = await open(file, 'r')
  try {
    const hash = createHash('sha256')
    const marks = new Marks()
    let raws: string[] = []
    if (s.size <= BigInt(max.clean)) {
      const b = await h.readFile()
      if (b.length !== Number(s.size)) throw new Error('changed while it was read')
      hash.update(b)
      const text = new TextDecoder(wideOf(b) || 'utf-8').decode(b)
      const found = declarations(text)
      const mine = new Set(found.map((d) => d.at))
      raws = found.filter((d) => !d.check).map((d) => d.raw)
      await breathe()
      const isNote = notes(text)
      await eachText(text, (t, from, to) => mine.has(from) || isNote(from, to) || marks.note(t), breathe)
      // not UTF-8: Unity reads it with the letters of this PC
      if (text.includes('\ufffd')) await eachText(new TextDecoder('euc-kr').decode(b), (t) => marks.note(t), breathe)
    } else {
      let readers: { d: InstanceType<typeof TextDecoder>; rest: string }[] = []
      for (let n = 0; ; n++) {
        const b = Buffer.allocUnsafe(PIECE)
        const { bytesRead } = await h.read(b, 0, PIECE, null)
        const piece = b.subarray(0, bytesRead)
        if (!n) readers = (wideOf(piece) ? [wideOf(piece)] : ['utf-8', 'euc-kr']).map((e) => ({ d: new TextDecoder(e), rest: '' }))
        hash.update(piece)
        for (const r of readers) {
          const text = r.rest + r.d.decode(piece, { stream: bytesRead > 0 })
          await eachText(text, (t) => marks.note(t), breathe)
          // from the last quote on; no quote for a whole piece: that is no path
          const last = text.lastIndexOf('"')
          r.rest = last < 0 || text.length - last > PIECE ? '' : text.slice(last)
        }
        if (!bytesRead) break
      }
    }
    if (idOf(await h.stat({ bigint: true })) !== id) throw new Error('changed while it was read')
    return { id, hash: hash.digest('hex'), raws, marks: marks.done() }
  } finally {
    await h.close()
  }
}
const wideOf = (b: Buffer): string => (b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : '')
const isGone = (e: unknown): boolean => (e as NodeJS.ErrnoException | null)?.code === 'ENOENT'
/** names Unity itself skips */
const skipped = (name: string): boolean => /^\.|~$|\.tmp$/i.test(name) || name.toLowerCase() === 'cvs'

/** Every .cs under Assets, and under Packages (the packages that lie in the project itself). want = other files than .cs; more = the
 *  real paths of other folders (./unityTests.ts). Only their names are read. */
export async function placesOf(project: string, go: () => void, max: Pick<ScanLimits, 'entries' | 'scripts'>, want = /\.cs$/i, more: readonly string[] = []): Promise<Place[]> {
  const base = await realpath(project)
  const assets = await realpath(join(base, 'Assets'))
  if (!within(assets, base)) throw new Error('Assets is somewhere else')
  const packages = await realpath(join(base, 'Packages')).catch((e: unknown) => {
    if (isGone(e)) return ''
    throw e
  })
  /** links and packages last: what lies in Assets itself is never taken for something else */
  const later: Place[] = packages ? [{ real: packages, shown: 'Packages', other: true }] : []
  for (const real of more) later.push({ real, shown: real, other: true })
  const dirs: Place[] = [{ real: assets, shown: 'Assets', other: false }]
  const seen = new Set([assets])
  const scripts: Place[] = []
  let entries = 0
  const next = (): Place | undefined => {
    let l = later.pop()
    while (l && seen.has(l.real)) l = later.pop()
    if (l) seen.add(l.real)
    return l
  }
  for (let d = dirs.pop(); d; d = dirs.pop() ?? next()) {
    go()
    const list = await readdir(d.real, { withFileTypes: true }).catch((e: unknown) => {
      if (isGone(e)) return [] // removed a moment ago
      throw e
    })
    if ((entries += list.length) > max.entries) throw new TooMuch()
    for (const e of list) {
      if (skipped(e.name)) continue
      let at: Place = { real: join(d.real, e.name), shown: `${d.shown}/${e.name}`, other: d.other }
      let dir = e.isDirectory()
      if (e.isSymbolicLink()) {
        // Unity follows links. A link that leads nowhere has no scripts
        const real = await realpath(at.real).catch((x: unknown) => {
          if (isGone(x)) return ''
          throw x
        })
        if (!real) continue
        at = { ...at, real, other: true }
        dir = (await stat(real)).isDirectory()
      }
      if (dir) {
        if (e.isSymbolicLink()) later.push(at)
        else if (!seen.has(at.real)) {
          dirs.push(at)
          seen.add(at.real)
        }
      } else if (want.test(e.name)) scripts.push(at)
    }
    if (scripts.length > max.scripts) throw new TooMuch()
  }
  return scripts
}

/** One look at all of them. same = every file is as the look before left it */
async function scan(project: string, signal: AbortSignal, max: ScanLimits): Promise<{ found: Found; same: boolean }> {
  const go = (): void => {
    if (signal.aborted) throw new Error('given up')
  }
  let since = performance.now()
  const breathe = async (): Promise<void> => {
    if (performance.now() - since < HOLD_MS) return
    await new Promise((r) => setImmediate(r))
    since = performance.now()
    go()
  }
  const places = await placesOf(project, go, max)
  const old = known.get(project)
  const now = new Map<string, Known>()
  let bytes = 0
  let kept = 0
  const room = (n: number): void => {
    if ((bytes += n) > max.bytes) throw new TooMuch()
  }
  let at = 0
  let fresh = false
  const worker = async (): Promise<void> => {
    while (at < places.length) {
      go()
      const { real } = places[at++]
      try {
        const was = old?.files.get(real)
        const k = await readOne(real, was, max, room, breathe)
        fresh ||= k !== was
        now.set(real, k)
        if ((kept += sizeOf(k)) > max.kept) throw new TooMuch()
      } catch (e) {
        if (isGone(e)) {
          fresh = true
          continue
        }
        at = places.length // the others need not go on
        throw e
      }
      await breathe()
    }
  }
  const all = await Promise.allSettled(Array.from({ length: AT_ONCE }, worker))
  const bad = all.find((r) => r.status === 'rejected')
  if (bad) {
    // what was read is not read again: the next try gets further. (Too much stays too much: nothing is kept)
    if (bad.reason instanceof TooMuch) known.delete(project)
    else {
      const files = places.flatMap(({ real }) => {
        const k = now.get(real) ?? old?.files.get(real)
        return k ? [[real, k] as const] : []
      })
      remember(project, { files: new Map(files), places: [], found: null })
    }
    throw bad.reason
  }
  if (!fresh && old?.found && old.places.length === places.length && places.every((p, i) => p.real === old.places[i].real && p.shown === old.places[i].shown && p.other === old.places[i].other)) {
    remember(project, old)
    return { found: old.found, same: true }
  }

  // one clean declaration, and its path written nowhere else
  /** code = its first clean declaration, also = where it is written again ('' = nowhere) */
  const wanted = new Map<number, { code: MenuCode | null; also: string }>()
  for (const p of places) {
    const k = now.get(p.real)
    for (const raw of k?.raws ?? []) {
      const path = menuName(raw)
      const m = mark(path)
      const code = k && !p.other && pickable(path) ? { path, raw, file: p.shown, hash: k.hash, id: k.id } : null
      const was = wanted.get(m)
      if (!was) wanted.set(m, { code, also: code ? '' : p.shown })
      else {
        was.also ||= p.shown
        was.code ??= code
      }
    }
    await breathe()
  }
  for (const p of places) {
    const again = (m: number): void => {
      const w = wanted.get(m)
      if (w) w.also ||= p.shown
    }
    now.get(p.real)?.marks.find(wanted, again)
    await breathe()
  }
  const ones = [...wanted.values()]
  const found: Found = {
    menus: new Map(ones.flatMap(({ code, also }) => (code && !also ? [[code.path, code] as const] : []))),
    twice: new Map(ones.flatMap(({ code, also }) => (code && also ? [[code.path, { ...code, also }] as const] : [])))
  }
  remember(project, { files: now, places, found })
  return { found, same: false }
}
/** Reading takes long, and what was read first may be another one at the end: good only when one more look (which only asks for
 *  the state of each file, so it is quick) finds everything as it was. */
async function steady(project: string, signal: AbortSignal, max: ScanLimits): Promise<Found> {
  for (let n = 0; n < PASSES; n++) {
    const got = await scan(project, signal, max)
    if (got.same) return got.found
  }
  throw new Error('they keep changing')
}

/** scans of one project run one after another: the second one finds nearly everything read */
const queues = new Map<string, Promise<unknown>>()
/** Never throws. All or nothing: with one script unread it is not known whether a path is declared twice. */
export function scanMenus(project: string, signal: AbortSignal, max: ScanLimits = LIMITS): Promise<Scan> {
  const mine = (queues.get(project) ?? Promise.resolve())
    .then(() => steady(project, signal, max))
    .then(
      (found): Scan => found,
      (e: unknown): Scan => ({ problem: e instanceof TooMuch ? TOO_MANY : NOT_READ })
    )
  queues.set(project, mine)
  void mine.then(() => queues.get(project) === mine && queues.delete(project))
  return mine
}

/** THE judgement which menus there are, for the screen, menu_list, the card and right before one is sent: Unity's own list (read
 *  just then) has the path exactly once. Written "A %g" it is "A" that Unity shows; when it also has "A %g" itself (no shortcut
 *  after all, or another menu), which one is meant is not known. */
export function menusIn<T extends MenuCode>(menus: ReadonlyMap<string, T>, listed: readonly string[]): Map<string, T> {
  const times = new Map<string, number>()
  for (const p of listed) times.set(p, (times.get(p) ?? 0) + 1)
  return new Map([...menus].filter(([path, m]) => times.get(path) === 1 && (m.raw === path || !times.has(m.raw))))
}

// ---------- the two tools ----------

export interface Picked {
  /** another one each time it is picked */
  id: number
  path: string
  file: string
  hash: string
}
/** ok = as it was picked; changed = the code is another one (or in another file); missing = not found, or not plain any more */
export type PickState = 'ok' | 'changed' | 'missing'
export const stateOf = (p: Picked, now: MenuCode | undefined): PickState => (!now ? 'missing' : now.file === p.file && now.hash === p.hash ? 'ok' : 'changed')

export type MenuCards = Record<'menuFile' | 'menuCode' | 'menuChanged' | 'menuTarget' | 'menuNone' | 'menuMore' | 'menuTargetUnsure' | 'menuDialog' | 'undoMenu' | 'code' | 'undo', string>
export type MenuWords = Record<'list' | 'none' | 'stopped' | 'stoppedChanged' | 'stoppedMissing' | 'stoppedMore' | 'unread' | 'notPicked' | 'changed' | 'missing', string>

/** how many of the selected things the card names */
const TARGETS = 5
/** how many of the stopped menus are named to the AI */
const STOPPED_MAX = 20

/** Adds menu_list and menu_run to the program. picks = the rows of a project (its real folder, letter by letter), read at that very moment */
export function withMenus(p: ExtProgram, w: MenuCards, say: MenuWords, picks: (project: string) => Picked[]): ExtProgram {
  /** the values of one request (always the same object) -> what its last look at the scripts found */
  const last = new WeakMap<ExtArgs, Scan>()
  return {
    ...p,
    prepare: async (def, args, place, signal) => {
      if (!def.calls) return p.prepare(def, args, place, signal)
      // what an earlier look found is not good any more, also when this one is given up
      last.delete(args)
      const got = await scanMenus(place.project, signal)
      if (!signal.aborted) last.set(args, got)
    },
    local: async (_def, place, signal, listed) => {
      const got = await scanMenus(place.project, signal)
      if ('problem' in got) return { text: got.problem, isError: true }
      const now = menusIn(got.menus, listed)
      const states = picks(place.project).map((x) => ({ path: x.path, state: stateOf(x, now.get(x.path)) }))
      const ok = states.filter((x) => x.state === 'ok')
      const stopped = states.filter((x) => x.state !== 'ok')
      const lines = ok.length ? [say.list.replace('{n}', String(ok.length)), ...ok.map((x) => `- ${x.path}`)] : [say.none]
      if (stopped.length) lines.push('', say.stopped.replace('{n}', String(stopped.length)), ...stopped.slice(0, STOPPED_MAX).map((x) => `- ${quoted(x.path, MENU_PATH_MAX)}: ${x.state === 'changed' ? say.stoppedChanged : say.stoppedMissing}`))
      if (stopped.length > STOPPED_MAX) lines.push(say.stoppedMore.replace('{n}', String(stopped.length - STOPPED_MAX)))
      return { text: lines.join('\n'), isError: false }
    },
    check: (def, args, targets, place, scene, got): Checked => {
      if (!def.calls) return p.check(def, args, targets, place, scene, got)
      const path = String(args.path)
      const row = picks(place.project).find((x) => x.path === path)
      if (!row || !pickable(path)) return { problem: say.notPicked }
      const seen = last.get(args)
      if (!seen || 'problem' in seen) return { problem: seen?.problem ?? say.unread }
      const listed = got[0] && !got[0].isError ? parseMenus(got[0].text) : null
      if (!listed) return { problem: say.unread }
      const now = menusIn(seen.menus, listed).get(path)
      const state = stateOf(row, now)
      if (!now || state !== 'ok') return { problem: state === 'changed' ? say.changed : say.missing }
      try {
        // the file is still in the very state that was read, and still where the card says
        if (idOf(statSync(realAsset(place.project, now.file), { bigint: true })) !== now.id) return { problem: say.changed }
      } catch {
        return { problem: say.missing }
      }
      const s = got[1] && !got[1].isError ? parseSelection(got[1].text) : null
      const notes: ExtCardInfo['values'] = [
        { label: w.menuFile, value: now.file },
        { label: w.code, value: w.menuChanged },
        { label: w.code, value: w.menuCode },
        { label: w.menuTarget, value: !s ? w.menuTargetUnsure : !s.count ? w.menuNone : `${s.names.slice(0, TARGETS).map((n) => quoted(n, 200)).join(', ')}${s.count > TARGETS ? w.menuMore.replace('{n}', String(s.count - TARGETS)) : ''}` },
        { label: w.undo, value: w.undoMenu },
        { label: w.code, value: w.menuDialog }
      ]
      const chosen = s ? createHash('sha256').update(s.key).digest('hex') : 'not known'
      return { key: [JSON.stringify([row.id, row.file, row.hash]), chosen], notes, send: { path } }
    }
  }
}
