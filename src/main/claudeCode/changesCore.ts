// [cc] Pure helpers of the run change list (./changes.ts): no electron / fs / child_process, checkable with a plain
// script (scripts/changes-core.test.mjs).
//  1) HEAD moved during a run (`git pull`, checkout, merge, reset, rebase … while the AI worked). The HEAD reflog
//     (read only) tells what each move was: moves that brought changes in ("incoming": pull / merge / checkout /
//     switch / reset / rebase) and commits made in this folder ("local": commit, commit (amend), cherry-pick …).
//     Every move after the run's start counts (by reflog time), also when HEAD ends where it started.
//     For a path of the run's change list (start -> end snapshot) that an incoming move touched:
//       - start == old HEAD, end == new HEAD (blob + mode) and no local commit touched it -> excluded
//       - otherwise -> mixed (the AI changed it on top of someone else's change): stays in the list, its diff is
//         taken against the new HEAD, it is never reverted automatically
//     Paths no incoming move touched are the run's own work as before.
//     Anything unclear (no reflog, unknown move, chain not reaching the old HEAD, git failure, cut output, broken
//     stored JSON) = 'unknown': the list stays whole, every revert of the run is refused.
//  2) Files the AI wrote with its edit tools in git-ignored places (not in any snapshot): only their paths.
import { isAbsolute, relative, resolve, sep } from 'node:path'

/** blob ids + file modes of one path on both sides of a diff ('' = the path does not exist on that side) */
export interface RawSide {
  a: string
  b: string
  ma?: string
  mb?: string
}

const NULL_SHA = /^0+$/
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/

/**
 * `git diff --raw -z --no-renames --no-abbrev` output -> path -> blob ids + modes. null = a record could not be read
 * (the caller then cannot judge: never a silently shorter list).
 */
export function parseRawDiff(out: string): Map<string, RawSide> | null {
  const m = new Map<string, RawSide>()
  const s = String(out ?? '')
  if (!s) return m
  // every record ends with NUL: output without the last one was cut off
  if (!s.endsWith('\0')) return null
  const parts = s.split('\0')
  parts.pop()
  for (let i = 0; i < parts.length; i++) {
    const h = /^:(\d{6}) (\d{6}) ([0-9a-f]{40}|[0-9a-f]{64}) ([0-9a-f]{40}|[0-9a-f]{64}) [ADMT]$/.exec(parts[i])
    const path = parts[i + 1]
    if (!h || !path) return null
    i++
    m.set(path, { a: NULL_SHA.test(h[3]) ? '' : h[3], b: NULL_SHA.test(h[4]) ? '' : h[4], ma: h[1], mb: h[2] })
  }
  return m
}

// ---------- HEAD reflog ----------

export interface ReflogEntry {
  /** commit HEAD pointed at after this move */
  sha: string
  /** when the move happened (unix seconds) */
  at: number
  /** reflog subject, e.g. "pull origin main: Fast-forward", "commit: msg", "checkout: moving from a to b" */
  subject: string
}

/** `git log --walk-reflogs -z --date=unix --format=%H%x09%gd%x09%gs HEAD` output (%gd = "HEAD@{<unix time>}"),
 *  newest first. null = unreadable (also a missing time). */
export function parseReflog(out: string): ReflogEntry[] | null {
  const list: ReflogEntry[] = []
  for (const rec of String(out ?? '').split('\0')) {
    const r = rec.replace(/^\r?\n/, '')
    if (!r.trim()) continue
    const m = /^([0-9a-f]+)\t[^\t]*@\{(\d+)\}\t(.*)$/s.exec(r)
    if (!m || !SHA.test(m[1])) return null
    list.push({ sha: m[1], at: Number(m[2]), subject: m[3].trim() })
  }
  return list
}

/** what a reflog move is: local = a commit made in this folder, merge = a merge commit made here (conflicts solved by
 *  hand), incoming = changes brought in, null = unknown kind */
export type MoveKind = 'local' | 'merge' | 'incoming'

export function moveKind(subject: string): MoveKind | null {
  const s = subject.trim()
  if (/^commit \(merge\)/.test(s)) return 'merge'
  if (/^(commit( \((amend|initial)\))?|cherry-pick|revert|am)\s*:/.test(s)) return 'local'
  if (/^(pull|merge|checkout|switch|reset|rebase)\b/.test(s)) return 'incoming'
  return null
}

export interface HeadMove {
  from: string
  to: string
  kind: MoveKind
}

/**
 * Every move of HEAD made at or after sinceSec (the run's start), oldest first; [] = none (HEAD must then still be
 * oldHead). Walks back by time, not to the first sight of oldHead, so a round trip (away and back) is seen too.
 * null = cannot tell: an unreadable time, the newest entry is not newHead, more than max moves, the move before the
 * first one is missing or did not leave HEAD at oldHead, or a move of an unknown kind.
 */
export function movesSince(entries: ReflogEntry[], oldHead: string, newHead: string, sinceSec: number, max: number): HeadMove[] | null {
  if (!Number.isFinite(sinceSec)) return null
  if (!entries.length) return oldHead === newHead ? [] : null
  if (entries[0].sha !== newHead) return null
  const moves: HeadMove[] = []
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]
    if (!Number.isFinite(e.at)) return null
    if (e.at < sinceSec) {
      // the newest move before the run: it left HEAD where the run started
      return e.sha === oldHead ? moves.reverse() : null
    }
    if (moves.length >= max) return null
    const prev = entries[i + 1]
    if (!prev) return null
    const kind = moveKind(e.subject)
    if (!kind) return null
    moves.push({ from: prev.sha, to: e.sha, kind })
  }
  return null
}

export interface HeadJudgement {
  /** only what an incoming move brought: left out of the run */
  excluded: string[]
  /** an incoming move touched it and so did the AI (or a local commit): kept, diff against new HEAD, never reverted */
  mixed: string[]
}

/**
 * run = start -> end snapshot, head = old HEAD -> new HEAD, incoming / local = paths touched by those kinds of moves
 * (a merge made here counts its brought paths as incoming and its hand-solved paths as local).
 */
export function judgeHeadMove(
  run: Map<string, RawSide>,
  head: Map<string, RawSide>,
  incoming: ReadonlySet<string>,
  local: ReadonlySet<string>
): HeadJudgement {
  const excluded: string[] = []
  const mixed: string[] = []
  for (const [p, r] of run) {
    if (!incoming.has(p)) continue
    const h = head.get(p)
    if (h && !local.has(p) && r.a === h.a && r.b === h.b && r.ma === h.ma && r.mb === h.mb) excluded.push(p)
    else mixed.push(p)
  }
  return { excluded, mixed }
}

// ---------- what is stored per run (cc_run_changes, 0026) ----------

/** start_head of a run without a HEAD commit: a private snapshot folder or a repository with no commit yet */
export const NO_HEAD = 'none'
/** start_head when HEAD could not be read at the start (the run is then 'unknown') */
export const HEAD_UNREADABLE = '?'

/** head_check column: same = HEAD did not move, moved = judged (excluded / mixed hold the result), unknown = could
 *  not judge. NULL with a start_head = the run has not ended (or its end was never saved). */
export type HeadCheck = 'same' | 'moved' | 'unknown'

export interface RunMove {
  /** legacy = row from before this check, a private snapshot folder or a repository without commits: as before */
  state: 'legacy' | 'ok' | 'unknown'
  excluded: Set<string>
  mixed: Set<string>
}

/** strict string[] JSON (null = broken) */
function strictList(json: unknown): string[] | null {
  if (typeof json !== 'string') return null
  try {
    const a = JSON.parse(json)
    return Array.isArray(a) && a.every((x) => typeof x === 'string') ? (a as string[]) : null
  } catch {
    return null
  }
}

/** A stored row -> how its change list is to be read. A broken stored list is 'unknown', never "nothing". */
export function readRunMove(row: { start_head?: unknown; head_check?: unknown; excluded?: unknown; mixed?: unknown }): RunMove {
  const none = (state: RunMove['state']): RunMove => ({ state, excluded: new Set(), mixed: new Set() })
  // NULL only in rows from before 0026: new rows hold a commit, NO_HEAD or HEAD_UNREADABLE
  if (row.start_head === null || row.start_head === undefined) return none('legacy')
  if (row.head_check === 'same') return none('ok')
  if (row.head_check !== 'moved') return none('unknown')
  const ex = strictList(row.excluded)
  const mx = strictList(row.mixed)
  if (!ex || !mx) return none('unknown')
  return { state: 'ok', excluded: new Set(ex), mixed: new Set(mx) }
}

// ---------- revert plan (./changes.ts revert) ----------

export interface PlanRow<F extends { path: string }> {
  id: string
  /** start -> end change list of the run (before anything is left out) */
  files: F[]
  move: RunMove
  /** paths of this run already reverted */
  done: ReadonlySet<string>
  /** 'unknown' runs only: every path the run changed (they may hold someone else's change) */
  unsurePaths?: Iterable<string>
}

export interface RevertPlan<F> {
  path: string
  /** earliest run that changed it (index into rows): the file goes back to that run's start */
  first: { i: number; f: F }
  /** latest run that changed it */
  last: { i: number; f: F }
  runs: string[]
}

/**
 * Which files go back. rows[0] = the run asked for, then the later runs of the room, oldest first. through = every
 * file of those runs ("여기까지"), else only rows[0]'s files. Never planned ("모르면 막는다"):
 *  - excluded / mixed paths of ANY of these runs (the asked one or a later one): going back to an earlier snapshot
 *    would wipe the change someone else made in between (A -> B by the AI, a pull B -> C, C -> D: D -> A loses C)
 *  - paths of a later unknown run
 * error: 'this' = rows[0] is unknown, 'later' = through and a later run is unknown (nothing may be reverted).
 */
export function planRevert<F extends { path: string }>(
  rows: PlanRow<F>[],
  through: boolean
): { error?: 'this' | 'later'; plans: Map<string, RevertPlan<F>>; skipped: Set<string>; own: F[] } {
  const plans = new Map<string, RevertPlan<F>>()
  const skipped = new Set<string>()
  if (!rows.length) return { plans, skipped, own: [] }
  if (rows[0].move.state === 'unknown') return { error: 'this', plans, skipped, own: [] }
  if (through && rows.some((r) => r.move.state === 'unknown')) return { error: 'later', plans, skipped, own: [] }
  const blocked = new Set<string>()
  for (const r of rows) {
    for (const p of r.move.excluded) blocked.add(p)
    for (const p of r.move.mixed) blocked.add(p)
    if (r.move.state === 'unknown') for (const p of r.unsurePaths ?? []) blocked.add(p)
  }
  let own: F[] = []
  for (const [i, row] of rows.entries()) {
    const files = row.files.filter((f) => !row.move.excluded.has(f.path))
    if (i === 0) own = files
    for (const f of files) {
      if (row.done.has(f.path)) continue
      if (blocked.has(f.path)) {
        if (through || i === 0) skipped.add(f.path)
        continue
      }
      const p = plans.get(f.path)
      if (p) {
        p.last = { i, f }
        p.runs.push(row.id)
      } else if (through || i === 0) plans.set(f.path, { path: f.path, first: { i, f }, last: { i, f }, runs: [row.id] })
    }
  }
  return { plans, skipped, own }
}

/** The change list without the left-out paths, with its totals counted again. */
export function withoutPaths<T extends { path: string; add: number; del: number }>(
  files: T[],
  excluded: Iterable<string>
): { files: T[]; total: number; add: number; del: number } {
  const ex = new Set(excluded)
  const kept = ex.size ? files.filter((f) => !ex.has(f.path)) : files
  return {
    files: kept,
    total: kept.length,
    add: kept.reduce((s, f) => s + f.add, 0),
    del: kept.reduce((s, f) => s + f.del, 0)
  }
}

// ---------- files the AI wrote with its edit tools ----------

export const WRITE_TOOLS: readonly string[] = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit']
const MAX_PATH = 4096

/** The file a write tool call writes ('' = not a write tool / no path). */
export function writtenPath(name: string, input: Record<string, unknown> | null | undefined): string {
  if (!WRITE_TOOLS.includes(name) || !input) return ''
  const p = name === 'NotebookEdit' ? (input.notebook_path ?? input.file_path) : input.file_path
  return typeof p === 'string' && p && p.length <= MAX_PATH && !p.includes('\0') ? p : ''
}

/** true = rel (from path.relative) leads out of its base ('..', '../x', another drive); '..abc' is a normal name */
export const leavesBase = (rel: string): boolean => rel === '..' || rel.startsWith('..' + sep) || rel.startsWith('../') || isAbsolute(rel)

/**
 * Absolute paths of `paths` that lie strictly inside cwd (relative ones are taken from cwd), never inside a .git
 * folder; one per file (case-insensitive on Windows), at most max. (String check only: the caller also checks the
 * real path, for links / junctions.)
 */
export function insideCwd(cwd: string, paths: Iterable<string>, max = 200): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const fold = (s: string): string => (sep === '\\' ? s.toLowerCase() : s)
  for (const p of paths) {
    if (out.length >= max) break
    if (typeof p !== 'string' || !p || p.includes('\0') || p.length > MAX_PATH) continue
    const abs = resolve(cwd, p)
    const rel = relative(cwd, abs)
    if (!rel || leavesBase(rel)) continue
    if (hasGitSegment(rel)) continue
    const k = fold(abs)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(abs)
  }
  return out
}

/** true = a part of the path is a .git folder (any case) */
export const hasGitSegment = (rel: string): boolean => rel.split(/[\\/]/).some((s) => s.toLowerCase() === '.git')

/** 'a\\b.txt' -> 'a/b.txt' (git and the prompt use '/') */
export const slash = (p: string): string => p.split(sep).join('/')
