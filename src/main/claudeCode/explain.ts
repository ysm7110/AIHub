// [cc] Plain-Korean notes and a − / + view for approval cards. No Electron imports, no AI: pattern matching only.
// The wording and the patterns live in config/permission-explain.default.json (+ permission-explain.user.json,
// loaded by ./explainRules.ts); patterns are read by the same matcher as the 승인 규칙 (./rules.ts: only * and ?
// are special, chained commands are checked part by part).
// Nothing here decides anything: a card is allowed / refused exactly as before. There is no "safe" result: a call
// that fits no caution entry simply gets no caution mark.
import { existsSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import {
  CC_EXPLAIN_MAX_NOTES,
  CC_EXPLAIN_TEXT_MAX,
  CC_RULE_MATCH_MAX,
  CC_RULE_OUTSIDE,
  type CcPermissionDiff,
  type CcPermissionNote
} from '../../shared/ipc'
import { globToRegex, isOutside, mainArg, ruleMatches } from './rules'

/** special pattern: Write to a file that already exists (its whole content is replaced) */
export const EXPLAIN_EXISTING = '<existing-file>'
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/
const TOOL_RE = /^[A-Za-z0-9_.:*?-]{1,128}$/
const MAX_ENTRIES = 300
const MAX_PATTERNS = 60

export interface ExplainEntry {
  id: string
  /** tool names; * and ? allowed ("mcp__*") */
  tools: string[]
  /** patterns on the tool's main argument (any one fits); empty = every call of these tools */
  match: string[]
  text: string
  caution: boolean
}

type Raw = Record<string, unknown>

/** One entry of the JSON file -> checked entry, or null when it cannot be used. */
export function cleanExplainEntry(o: Raw): ExplainEntry | null {
  const id = typeof o.id === 'string' ? o.id.trim() : ''
  const text = typeof o.text === 'string' ? o.text.replace(/\s+/g, ' ').trim().slice(0, CC_EXPLAIN_TEXT_MAX) : ''
  if (!ID_RE.test(id) || !text) return null
  const tools = (Array.isArray(o.tools) ? o.tools : [])
    .filter((t): t is string => typeof t === 'string' && TOOL_RE.test(t.trim()))
    .map((t) => t.trim())
    .slice(0, 40)
  if (!tools.length) return null
  const match = (Array.isArray(o.match) ? o.match : [])
    // eslint-disable-next-line no-control-regex
    .filter((m): m is string => typeof m === 'string' && !!m.trim() && m.length <= CC_RULE_MATCH_MAX && !/[\u0000-\u001f\u007f]/.test(m))
    .map((m) => m.trim())
    .slice(0, MAX_PATTERNS)
  // a pattern list that was given but has nothing usable must not turn into "every call"
  if (Array.isArray(o.match) && o.match.length && !match.length) return null
  return { id, tools, match, text, caution: o.caution === true }
}

/** Default entries, then the user's: same id replaces, "hidden": true removes, new ids are checked first. */
export function mergeExplain(defaults: Raw[], user: Raw[]): ExplainEntry[] {
  const out: ExplainEntry[] = []
  const hidden = new Set<string>()
  const mine: ExplainEntry[] = []
  for (const o of user) {
    const id = typeof o?.id === 'string' ? o.id.trim() : ''
    if (o?.hidden === true) hidden.add(id)
    else {
      const e = cleanExplainEntry(o)
      if (e) mine.push(e)
    }
  }
  const replaced = new Map(mine.map((e) => [e.id, e]))
  const used = new Set<string>()
  for (const o of defaults) {
    const e = cleanExplainEntry(o)
    if (!e || hidden.has(e.id)) continue
    const r = replaced.get(e.id)
    if (r) used.add(e.id)
    out.push(r ?? e)
  }
  return [...mine.filter((e) => !used.has(e.id) && !hidden.has(e.id)), ...out].slice(0, MAX_ENTRIES)
}

// ---------- matching ----------

const HOME_RE = /^(~([\\/]|$)|\$HOME\b|\$env:(USERPROFILE|APPDATA|LOCALAPPDATA)\b|%(USERPROFILE|APPDATA|LOCALAPPDATA)%)/i

/**
 * Does a shell command name a path outside the work folder? A rough reading (words that look like absolute paths,
 * the home folder, or "..\" steps): good enough for a caution line, never used for a decision.
 */
export function commandLeavesFolder(cmd: string, cwd: string): boolean {
  const words = cmd.match(/"[^"]*"|'[^']*'|[^\s"'|;&<>()]+/g) ?? []
  for (const w of words.slice(0, 400)) {
    let t = w.replace(/^["']|["']$/g, '')
    // option=value: look at the value
    const eq = /^-{1,2}[\w-]+[=:](.+)$/.exec(t)
    if (eq) t = eq[1]
    if (!t || t.length > 1024) continue
    if (HOME_RE.test(t)) return true
    let p = ''
    if (/^[A-Za-z]:[\\/]/.test(t) || /^\\\\[^\\]/.test(t)) p = t
    // Git Bash style drive path: /c/Users/...
    else if (/^\/[A-Za-z]\/./.test(t)) p = `${t[1]}:${t.slice(2)}`
    else if (/(^|[\\/])\.\.([\\/]|$)/.test(t)) p = t
    if (!p) continue
    try {
      if (isOutside(cwd, p)) return true
    } catch {
      /* not a path */
    }
  }
  return false
}

function patternFits(
  pattern: string,
  tool: string,
  input: Record<string, unknown>,
  cwd: string,
  exists: (abs: string) => boolean
): boolean {
  const arg = mainArg(tool, input)
  if (pattern === EXPLAIN_EXISTING) {
    if (arg?.kind !== 'path' || !arg.value) return false
    try {
      return exists(isAbsolute(arg.value) ? arg.value : resolve(cwd, arg.value))
    } catch {
      return false
    }
  }
  // the rules only know <outside-cwd> for file paths; for a command the words of the command are read here
  if (pattern === CC_RULE_OUTSIDE && arg?.kind === 'command') return !!arg.value && commandLeavesFolder(arg.value, cwd)
  // 'ask' = the way a rule that only asks reads a command: the whole line or any chained part
  return ruleMatches({ id: '', tool, match: pattern, action: 'ask' }, tool, input, cwd)
}

const toolFits = (pattern: string, tool: string): boolean =>
  pattern === '*' || pattern === tool || (/[*?]/.test(pattern) && globToRegex(pattern).test(tool))

/**
 * Notes for one tool call: every caution entry that fits (file order, at most CC_EXPLAIN_MAX_NOTES); when no caution
 * fits, the first plain entry that fits (what this kind of call does), or nothing.
 */
export function explainCall(
  entries: ExplainEntry[],
  tool: string,
  input: Record<string, unknown>,
  cwd: string,
  exists: (abs: string) => boolean = existsSync
): CcPermissionNote[] {
  const cautions: CcPermissionNote[] = []
  let plain: CcPermissionNote | null = null
  for (const e of entries) {
    if (e.caution ? cautions.length >= CC_EXPLAIN_MAX_NOTES : !!plain) continue
    if (!e.tools.some((t) => toolFits(t, tool))) continue
    let fits = !e.match.length
    for (const p of e.match) {
      try {
        if (patternFits(p, tool, input, cwd, exists)) {
          fits = true
          break
        }
      } catch {
        /* a pattern that cannot be checked never fits */
      }
    }
    if (!fits) continue
    if (e.caution) {
      if (!cautions.some((c) => c.text === e.text)) cautions.push({ text: e.text, caution: true })
    } else plain = { text: e.text }
  }
  return cautions.length ? cautions : plain ? [plain] : []
}

// ---------- the CLI's own reason line (English) -> Korean ----------

export interface ReasonEntry {
  /** patterns on the CLI's reason text (* and ?; any one fits) */
  match: string[]
  text: string
}

export function cleanReasons(list: unknown): ReasonEntry[] {
  const out: ReasonEntry[] = []
  for (const o of Array.isArray(list) ? list : []) {
    if (!o || typeof o !== 'object') continue
    const r = o as Raw
    const text = typeof r.text === 'string' ? r.text.replace(/\s+/g, ' ').trim().slice(0, CC_EXPLAIN_TEXT_MAX) : ''
    const match = (Array.isArray(r.match) ? r.match : [])
      .filter((m): m is string => typeof m === 'string' && !!m.trim() && m.length <= CC_RULE_MATCH_MAX)
      .map((m) => m.trim())
      .slice(0, MAX_PATTERNS)
    if (text && match.length) out.push({ match, text })
  }
  return out.slice(0, MAX_ENTRIES)
}

/**
 * The reason the CLI gives for asking (English) as a Korean line: the first entry that fits, else the fallback
 * line. A reason that is mostly Korean already (a hook's or a rule's own words) is kept as it is.
 */
export function reasonKo(entries: ReasonEntry[], fallback: string, reason: string): string {
  const r = reason.replace(/\s+/g, ' ').trim()
  if (!r) return r
  for (const e of entries) {
    if (e.match.some((p) => globToRegex(p).test(r))) return e.text
  }
  // (a Korean file name inside an English sentence does not make it Korean)
  const ko = (r.match(/[\uac00-\ud7a3]/g) ?? []).length
  const en = (r.match(/[A-Za-z]/g) ?? []).length
  return ko > en ? r : fallback || r
}

// ---------- − / + view of a file edit ----------

const DIFF_MAX_LINES = 160
const DIFF_HUNK_LINES = 80
const DIFF_LINE_MAX = 400
const DIFF_CONTEXT = 2
const DIFF_MAX_HUNKS = 20

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const lines = (s: string): string[] => {
  const a = s.replace(/\r\n?/g, '\n').split('\n')
  if (a.length > 1 && a[a.length - 1] === '') a.pop() // final newline
  return a
}
const cut = (s: string): string => (s.length > DIFF_LINE_MAX ? `${s.slice(0, DIFF_LINE_MAX)}…` : s)

/**
 * Lines of `before` -> `after` as ' ' / '-' / '+' lines. Lines both sides share at the start and at the end are
 * left out (two of each kept for context), so only the part that really changes is colored.
 */
export function lineDiff(before: string, after: string, show: (l: string) => string = cut, context = DIFF_CONTEXT): string[] {
  const a = lines(before)
  const b = lines(after)
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const out: string[] = []
  for (const l of a.slice(Math.max(0, head - context), head)) out.push(` ${show(l)}`)
  for (const l of a.slice(head, a.length - tail)) out.push(`-${show(l)}`)
  for (const l of b.slice(head, b.length - tail)) out.push(`+${show(l)}`)
  for (const l of a.slice(a.length - tail, a.length - tail + context)) out.push(` ${show(l)}`)
  return out
}

/** What a − / + view does not say itself, for a phone (./phoneRoomsCore.ts); the card on the PC is not changed by it.
 *  whole = every changed line is in the view, in full · endings = for each edit what its line endings were and become ('' = as usual) ·
 *  mixed = a text holds several kinds of line ending: which line has which is not told by the view */
export interface DiffFacts {
  whole: boolean
  /** the same view with nothing left out (null = what the file holds now is not known, or an edit changes nothing that shows) */
  full: string[][] | null
  /** a file written over: the line where the change starts (0 = not such a call) */
  from: number
  /** a new file: what the view does not show of its line endings */
  noLastNewline: boolean
  crlf: boolean
  endings: string[]
  mixed: boolean
}
const diffFacts = new WeakMap<CcPermissionDiff, () => DiffFacts>()
/** null = nothing is known about this view */
export const diffFactsOf = (d: CcPermissionDiff): DiffFacts | null => diffFacts.get(d)?.() ?? null

/** the kinds of line ending in a text */
const endKinds = (s: string): Set<string> => new Set(s.match(/\r\n|\r|\n/g) ?? [])
const newKind = (before: string, after: string): boolean => {
  const had = endKinds(before)
  if (!had.size) had.add('\n')
  return [...endKinds(after)].some((k) => !had.has(k))
}
/** The view shows lines, not what stands between them. With one kind of ending per text, this and the view say everything.
 *  edit = the texts are pieces of a file: also when both end with a newline, or the one looked for has CRLF */
function endingsOf(before: string, after: string, edit: boolean): string {
  const last = (s: string): boolean => /[\r\n]$/.test(s)
  if (last(before) === last(after) && !newKind(before, after) && !(edit && (last(before) || before.includes('\r\n')))) return ''
  const say = (s: string): string => {
    const kind = [...endKinds(s)].map((k) => (k === '\n' ? 'LF' : k === '\r\n' ? 'CRLF' : 'CR')).join('·')
    return `${kind || '줄바꿈 없음'}${last(s) ? ', 끝에 줄바꿈 있음' : kind ? ', 끝에는 없음' : ''}`
  }
  return `${say(before)} → ${say(after)}`
}

const sameStart = (before: string, after: string): number => {
  const [a, b] = [lines(before), lines(after)]
  let n = 0
  while (n < a.length && n < b.length && a[n] === b[n]) n++
  return n
}

/** pairs = before / after of every edit; before undefined = it is not known what the file holds now */
function factsOf(d: CcPermissionDiff, path: string, write: boolean, pairs: readonly (readonly [string | null | undefined, string])[]): DiffFacts {
  const asIs = (l: string): string => l
  // an edit: all of the text it looks for is shown (it says which place is meant)
  const full = pairs.map(([a, b]) => (typeof a === 'string' ? lineDiff(a, b, asIs, write ? DIFF_CONTEXT : Infinity) : lines(b).map((l) => `+${l}`)))
  const told = d.path === path && full.length > 0 && pairs.every(([a]) => a !== undefined) && full.every((h) => h.some((l) => l[0] !== ' '))
  return {
    whole: told && !d.truncated && full.length === d.hunks.length && full.every((h, i) => h.length === d.hunks[i].length && h.every((l, j) => l === d.hunks[i][j])),
    full: told ? full : null,
    from: write && typeof pairs[0]?.[0] === 'string' ? sameStart(pairs[0][0], pairs[0][1]) + 1 : 0,
    noLastNewline: pairs.some(([a, b]) => a === null && !/[\r\n]$/.test(b)),
    crlf: pairs.some(([a, b]) => a === null && b.includes('\r\n')),
    endings: pairs.map(([a, b]) => (typeof a === 'string' ? endingsOf(a, b, !write) : '')),
    mixed: pairs.some((p) => p.some((s) => typeof s === 'string' && endKinds(s).size > 1))
  }
}

/**
 * The card's − / + view for Edit / MultiEdit / Write / NotebookEdit (undefined = another tool, or nothing to show).
 * current = the file's content now, for a Write over an existing file (null = no such file, undefined = not read:
 * too large / not text).
 */
export function editDiff(tool: string, input: Record<string, unknown>, current?: string | null): CcPermissionDiff | undefined {
  const path = str(input.file_path) || str(input.notebook_path)
  if (!path) return undefined
  const raw: string[][] = []
  /** the same edits, for factsOf (a cell of a notebook: what it replaces is not known) */
  const pairs: [string | null | undefined, string][] = []
  let created = false
  if (tool === 'Edit') {
    if (input.old_string === undefined) return undefined
    raw.push(lineDiff(str(input.old_string), str(input.new_string)))
    pairs.push([str(input.old_string), str(input.new_string)])
  } else if (tool === 'MultiEdit') {
    for (const e of Array.isArray(input.edits) ? input.edits : []) {
      const o = (e && typeof e === 'object' ? e : {}) as Record<string, unknown>
      raw.push(lineDiff(str(o.old_string), str(o.new_string)))
      pairs.push([str(o.old_string), str(o.new_string)])
    }
  } else if (tool === 'Write') {
    const next = str(input.content)
    // not UTF-8: letters were lost on reading, so what the file holds is not known
    pairs.push([current?.includes('\ufffd') ? undefined : current, next])
    if (typeof current === 'string') raw.push(lineDiff(current, next))
    else {
      created = current === null
      raw.push(lines(next).map((l) => `+${cut(l)}`))
    }
  } else if (tool === 'NotebookEdit') {
    if (input.new_source === undefined) return undefined
    raw.push(lines(str(input.new_source)).map((l) => `+${cut(l)}`))
    pairs.push([undefined, str(input.new_source)])
  } else return undefined

  const hunks: string[][] = []
  let total = 0
  let truncated = raw.length > DIFF_MAX_HUNKS
  for (const h of raw.slice(0, DIFF_MAX_HUNKS)) {
    if (!h.length) continue
    const room = Math.min(DIFF_HUNK_LINES, DIFF_MAX_LINES - total)
    if (room <= 0) {
      truncated = true
      break
    }
    if (h.length > room) truncated = true
    const part = h.slice(0, room)
    hunks.push(part)
    total += part.length
  }
  if (!hunks.length) return undefined
  const diff: CcPermissionDiff = { path: path.slice(0, 1024), ...(created ? { created: true } : {}), hunks, ...(truncated ? { truncated: true } : {}) }
  diffFacts.set(diff, () => factsOf(diff, path, tool === 'Write', pairs))
  return diff
}
