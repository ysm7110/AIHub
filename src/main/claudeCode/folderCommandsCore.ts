// [cc] Folder slash commands, pure part (no electron, no fs): reads the head (front matter) of a Claude Code
// skill / command file, cleans name + description, and merges what was found with the app commands.
// Tested without the app: node scripts/folder-commands.test.mjs
import type { CcCommand } from '../../shared/ipc'

/** one skill / command file found on disk (folderCommands.ts), not yet parsed */
export interface RawFound {
  kind: 'skill' | 'command'
  /** 'folder' = .claude of the work folder or a folder above it, 'user' = ~/.claude */
  source: 'folder' | 'user'
  /** 0 = the work folder, 1 = its parent ... (always 0 for 'user') */
  depth: number
  /** skill: folder name, command: file name without .md */
  fallbackName: string
  /** the first bytes of the file (limits.headBytes) */
  head: string
}

export interface FolderLimits {
  /** bytes read from the start of each file */
  headBytes: number
  /** entries looked at in one scan (all folders together) */
  maxEntries: number
  /** folder commands in one answer */
  maxResults: number
  /** folders climbed above the work folder */
  maxUp: number
  /** a scan of the same folder within this time is answered from memory */
  cacheMs: number
  /** description length (characters) */
  maxDesc: number
}

export const DEFAULT_LIMITS: FolderLimits = {
  headBytes: 16 * 1024,
  maxEntries: 500,
  maxResults: 300,
  maxUp: 8,
  cacheMs: 2000,
  maxDesc: 200
}

const LIMIT_RANGE: Record<keyof FolderLimits, [number, number]> = {
  headBytes: [1024, 64 * 1024],
  maxEntries: [1, 2000],
  maxResults: [1, 1000],
  maxUp: [0, 16],
  cacheMs: [0, 60_000],
  maxDesc: [20, 200]
}

/** config "limits": only whole numbers are taken, cut to a safe range; anything else = the default */
export function readLimits(raw: unknown): FolderLimits {
  const out = { ...DEFAULT_LIMITS }
  if (!raw || typeof raw !== 'object') return out
  const o = raw as Record<string, unknown>
  for (const k of Object.keys(LIMIT_RANGE) as (keyof FolderLimits)[]) {
    const v = o[k]
    if (typeof v !== 'number' || !Number.isFinite(v)) continue
    const [lo, hi] = LIMIT_RANGE[k]
    out[k] = Math.min(hi, Math.max(lo, Math.floor(v)))
  }
  return out
}

/** folder command names: longer than app commands and ':' '.' allowed (the app's own NAME_RE stays as it is) */
export const FOLDER_NAME_RE = /^[A-Za-z0-9가-힣_.:-]{1,64}$/

/** the app catches /compare itself (COMPARE_RE), so a folder command of that name is never listed */
const RESERVED = new Set(['compare'])

export function cleanName(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const name = v.trim().replace(/^\//, '')
  return FOLDER_NAME_RE.test(name) ? name : null
}

/** one line of plain text: no line breaks / control characters, at most `max` characters */
export function cleanDesc(v: unknown, max: number = DEFAULT_LIMITS.maxDesc): string {
  if (typeof v !== 'string') return ''
  const flat = v
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = Array.from(flat) // by character, so a cut never splits a surrogate pair
  return chars.length > max ? chars.slice(0, max).join('').trimEnd() : flat
}

export type Head =
  /** no front matter at all: listed with the folder / file name and no description */
  | { state: 'none' }
  /** front matter starts but does not end in what was read: the file is left out */
  | { state: 'broken' }
  | { state: 'ok'; name?: string; description?: string; userInvocable: boolean }

const KEY_RE = /^([A-Za-z0-9_-]+):(?:[ \t]+(.*))?$/
const BLOCK_RE = /^[|>][+-]?\d*$/

const DQ_RE = /^"((?:[^"\\]|\\.)*)"[ \t]*(?:#.*)?$/
const SQ_RE = /^'((?:[^']|'')*)'[ \t]*(?:#.*)?$/

/** a quoted value (a " # comment" may follow the closing quote) or a plain one (a trailing " # comment" is cut) */
function unquote(v: string): string {
  const dq = DQ_RE.exec(v)
  if (dq) return dq[1].replace(/\\(["\\])/g, '$1')
  const sq = SQ_RE.exec(v)
  if (sq) return sq[1].replace(/''/g, "'")
  return v.replace(/\s+#.*$/, '')
}

/** Reads the front matter (--- ... ---) at the start of a SKILL.md / command file. Only the three keys the list
 *  needs are understood (name, description, user-invocable); everything else is skipped, never thrown on. */
export function parseHead(text: string): Head {
  const lines = String(text ?? '')
    .replace(/^\ufeff/, '')
    .split(/\r?\n/)
  if (lines[0]?.trimEnd() !== '---') return { state: 'none' }
  const end = lines.findIndex((l, i) => i > 0 && l.trimEnd() === '---')
  if (end < 0) return { state: 'broken' }
  const vals: Record<string, string> = {}
  for (let i = 1; i < end; i++) {
    const m = KEY_RE.exec(lines[i])
    if (!m) continue
    const key = m[1].toLowerCase()
    const first = (m[2] ?? '').trim()
    // the lines that belong to this key: indented or empty ones right after it
    const more: string[] = []
    while (i + 1 < end && (/^[ \t]+\S/.test(lines[i + 1]) || lines[i + 1].trim() === '')) more.push(lines[++i].trim())
    if (key in vals) continue // the first one wins
    if (BLOCK_RE.test(first)) {
      // "description: |" (or ">"): the first paragraph line is the summary, the rest (when to use ...) is detail
      vals[key] = first.startsWith('>') ? paragraph(more) : (more.find((l) => l) ?? '')
    } else {
      vals[key] = [unquote(first), ...(first.startsWith('"') || first.startsWith("'") ? [] : more.filter((l) => l))]
        .join(' ')
        .trim()
    }
  }
  const head: Head = { state: 'ok', userInvocable: !/^(false|no|off)$/i.test(vals['user-invocable'] ?? '') }
  if (vals.name) head.name = vals.name
  if (vals.description) head.description = vals.description
  return head
}

/** folded block (">"): lines up to the first empty one are one sentence */
function paragraph(lines: string[]): string {
  const start = lines.findIndex((l) => l)
  if (start < 0) return ''
  const stop = lines.findIndex((l, i) => i > start && !l)
  return lines.slice(start, stop < 0 ? undefined : stop).join(' ')
}

export interface FoundCommand {
  name: string
  description: string
  kind: RawFound['kind']
  source: RawFound['source']
  depth: number
}

/** A found file as a list entry, or null when it must not be listed (unfinished head, user-invocable: false,
 *  a name outside the rule). A head name that breaks the rule falls back to the folder / file name. */
export function toFound(raw: RawFound, maxDesc: number = DEFAULT_LIMITS.maxDesc): FoundCommand | null {
  const head = parseHead(raw.head)
  if (head.state === 'broken') return null
  if (head.state === 'ok' && !head.userInvocable) return null
  // a command file is always called by its file name; a skill by the name in its head when it has one
  const named = raw.kind === 'skill' && head.state === 'ok' ? cleanName(head.name) : null
  const name = named ?? cleanName(raw.fallbackName)
  if (!name) return null
  return {
    name,
    description: head.state === 'ok' ? cleanDesc(head.description, maxDesc) : '',
    kind: raw.kind,
    source: raw.source,
    depth: raw.depth
  }
}

const key = (name: string): string => name.toLowerCase()

/** which of two same-name entries wins: skill > command file, user folder > project, nearer folder > farther */
function rank(f: FoundCommand): number {
  return (f.kind === 'skill' ? 0 : 1) * 1000 + (f.source === 'user' ? 0 : 1) * 100 + Math.min(99, Math.max(0, f.depth))
}

/**
 * The list for a Claude room: app commands -> folder commands -> user-folder commands, one line per name.
 * - app: listCommands('claude') (default + commands.user.json, already merged)
 * - userMade: names that come from commands.user.json. Those stay and the folder one is dropped;
 *   an app default of the same name as a folder command is dropped instead (the folder one is what really runs).
 * Names are compared without upper / lower case.
 */
export function mergeCommands(
  app: CcCommand[],
  userMade: Iterable<string>,
  raws: RawFound[],
  limits: FolderLimits = DEFAULT_LIMITS
): CcCommand[] {
  const best = new Map<string, FoundCommand>()
  for (const raw of raws) {
    let f: FoundCommand | null = null
    try {
      f = toFound(raw, limits.maxDesc)
    } catch {
      f = null // one odd file never takes the list down
    }
    if (!f || RESERVED.has(key(f.name))) continue
    const old = best.get(key(f.name))
    if (!old || rank(f) < rank(old)) best.set(key(f.name), f)
  }
  const kept = new Set([...userMade].map(key))
  const appKeys = new Set(app.map((c) => key(c.name)))
  const all = [...best.values()]
    .filter((f) => !(kept.has(key(f.name)) && appKeys.has(key(f.name))))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  // decided before the cut: an app default stays hidden even when the folder command of that name fell off the
  // end of a very long list (sending /name in that room still runs the folder one)
  const hide = new Set(all.map((f) => key(f.name)))
  const found = all.slice(0, limits.maxResults)
  const toCmd = (f: FoundCommand): CcCommand => ({
    name: f.name,
    description: f.description,
    template: `/${f.name} {{input}}`,
    engines: ['claude'],
    source: f.source
  })
  return [
    ...app.filter((c) => !hide.has(key(c.name))),
    ...found.filter((f) => f.source === 'folder').map(toCmd),
    ...found.filter((f) => f.source === 'user').map(toCmd)
  ]
}
