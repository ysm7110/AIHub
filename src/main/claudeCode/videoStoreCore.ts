// [cc] Rules of the video attachments that need no Electron (./videoStore.ts does the work; scripts/video-attach.test.mjs
// tests these). Plan: docs/plans/2026-12-28-video-attach.md.
import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

export type VideoExt = 'mp4' | 'mov' | 'webm'

/** attached, not sent yet: never opened to any AI */
export const STAGED_DIR = 'cc-video-staged'
/** sent: the room's own folder in here is what an AI may open. Must equal VIDEO_DIR in resources/aihub-agents-mcp.cjs */
export const SENT_DIR = 'cc-video'
/** sent videos kept per room */
export const KEEP_SENT = 3
/** both folders together */
export const MAX_STORE_BYTES = 2 * 1024 ** 3
/** the disk keeps at least this much free */
export const MIN_FREE_BYTES = 1024 ** 3
/** bytes sniffVideo looks at */
export const HEAD_BYTES = 4096

const ROOM_RE = /^[A-Za-z0-9-]{1,64}$/
/** names main gives the copies */
export const VIDEO_FILE_RE = /^[A-Za-z0-9-]{1,64}\.(?:mp4|mov|webm)$/

/** 'ftyp' brands of mp4 video. Everything else (heic, avif, M4A …) is refused. */
const MP4_BRANDS = new Set([
  'isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'iso7', 'iso8', 'iso9', 'mp41', 'mp42', 'mp71', 'avc1', 'hvc1', 'av01',
  'dash', 'M4V ', 'M4VH', 'M4VP', 'MSNV', 'mmp4', 'f4v ', '3gp4', '3gp5', '3gp6', '3g2a', 'XAVC'
])
/** a file listing one of these beside a general first brand is a picture or sound only */
const OTHER_BRANDS = new Set(['mif1', 'msf1', 'heic', 'heix', 'hevc', 'hevx', 'avif', 'avis', 'M4A ', 'M4B ', 'M4P '])

function sniffFtyp(b: Buffer): VideoExt | null {
  const len = b.readUInt32BE(0)
  if (len < 16 || len > b.length || len % 4) return null
  const major = b.toString('latin1', 8, 12)
  if (major === 'qt  ') return 'mov'
  if (!MP4_BRANDS.has(major)) return null
  // an iTunes video says M4V first and lists M4A as well
  if (major.startsWith('M4V')) return 'mp4'
  for (let i = 16; i + 4 <= len; i += 4) if (OTHER_BRANDS.has(b.toString('latin1', i, i + 4))) return null
  return 'mp4'
}

/** EBML number at i (id = marker bits kept), or null when it does not fit */
function vint(b: Buffer, i: number, id: boolean): { value: number; next: number } | null {
  const first = b[i]
  if (!first) return null
  const n = Math.clz32(first) - 23
  if (n > (id ? 4 : 6) || i + n > b.length) return null
  let value = id ? first : first & (0xff >> n)
  for (let k = 1; k < n; k++) value = value * 256 + b[i + k]
  return { value, next: i + n }
}

function sniffWebm(b: Buffer): VideoExt | null {
  const head = vint(b, 4, false)
  if (!head) return null
  const end = head.next + head.value
  if (end > b.length) return null
  for (let i = head.next; i < end; ) {
    const id = vint(b, i, true)
    const size = id && vint(b, id.next, false)
    if (!id || !size || size.next + size.value > end) return null
    // DocType: 'webm' (Matroska says 'matroska')
    if (id.value === 0x4282) return b.toString('latin1', size.next, size.next + size.value).replace(/\0+$/, '') === 'webm' ? 'webm' : null
    i = size.next + size.value
  }
  return null
}

/** What the first bytes say this file is (the file name is never trusted), or null = not a video we take. */
export function sniffVideo(b: Buffer): VideoExt | null {
  if (b.length < 16) return null
  if (b.toString('latin1', 4, 8) === 'ftyp') return sniffFtyp(b)
  return b.readUInt32BE(0) === 0x1a45dfa3 ? sniffWebm(b) : null
}

/** May `size` more bytes be kept? used = both folders + copies going on; free = on the disk (without those copies) */
export const storeProblem = (size: number, used: number, free: number): 'store' | 'disk' | null =>
  used + size > MAX_STORE_BYTES ? 'store' : free - size < MIN_FREE_BYTES ? 'disk' : null

/** the sent videos of a room that go (newest `keep` stay) */
export const oldVideos = <T extends { at: number }>(list: readonly T[], keep = KEEP_SENT): T[] =>
  [...list].sort((a, b) => b.at - a.at).slice(keep)

const plainDir = (p: string): boolean => {
  const st = lstatSync(p)
  return st.isDirectory() && !st.isSymbolicLink()
}
const same = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)

/**
 * <data>/<kind>/<room id> with links resolved, or null: a bad room id, no such folder, one of the two is a link, or it is
 * not really right inside <data>/<kind>. make = create it. Same check in resources/aihub-agents-mcp.cjs roomVideos.
 */
export function roomVideoDir(data: string, kind: typeof STAGED_DIR | typeof SENT_DIR, roomId: string, make = false): string | null {
  if (!ROOM_RE.test(roomId)) return null
  try {
    const base = join(data, kind)
    if (make) mkdirSync(base, { recursive: true })
    if (!plainDir(base)) return null
    const dir = join(base, roomId)
    if (make) mkdirSync(dir, { recursive: true })
    if (!plainDir(dir)) return null
    const real = realpathSync.native(dir)
    return same(dirname(real), realpathSync.native(base)) && same(basename(real), roomId) ? real : null
  } catch {
    return null
  }
}
