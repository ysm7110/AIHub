// [usage] 토큰 가계부: reads ~/.claude/projects/**/*.jsonl READ-ONLY (path fixed here, never from the renderer),
// only when the UI asks. Per-file results are cached by mtime+size in userData/ledger.cache.json.
import { createReadStream, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { app } from 'electron'
import { handle } from '../ipc/handle'
import { getDb } from '../storage/db'
import type { LedgerResult } from '../../shared/ipc'
import defaults from '../../../config/ledger.default.json'
import { createFeeder, localDay, outsideTotals, summarize, type FileAgg, type Price, type Prices, type Weights } from './ledgerCore'

const CACHE_VERSION = 5 // 3: FileAgg.ep, 4: FileAgg.sub, 5: MsgRec cacheWrite1h
const MAX_FILES = 20_000
const root = (): string => join(homedir(), '.claude', 'projects')
const cacheFile = (): string => join(app.getPath('userData'), 'ledger.cache.json')

interface CacheEntry {
  m: number
  s: number
  agg: FileAgg
}
interface Cache {
  v: number
  files: Record<string, CacheEntry>
}

function loadCache(): Cache {
  try {
    const j = JSON.parse(readFileSync(cacheFile(), 'utf8')) as Cache
    if (j && j.v === CACHE_VERSION && j.files && typeof j.files === 'object') return j
  } catch {
    /* none / broken: rebuild */
  }
  return { v: CACHE_VERSION, files: {} }
}

function weights(): Weights {
  const w: Weights = { ...(defaults as { weights: Weights }).weights }
  try {
    const p = join(app.getPath('userData'), 'ledger.user.json')
    if (existsSync(p)) {
      const u = (JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as { weights?: Partial<Weights> }).weights ?? {}
      for (const k of ['input', 'cacheWrite', 'cacheRead', 'output'] as const) {
        const v = u[k]
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1000) w[k] = v
      }
    }
  } catch {
    /* broken user file: defaults */
  }
  return w
}

/** API prices per model (USD per million tokens): config/ledger.default.json "prices", overridden per model by ledger.user.json */
function prices(): Prices {
  const out: Prices = {}
  const add = (src: unknown): void => {
    if (!src || typeof src !== 'object') return
    for (const [k, raw] of Object.entries(src as Record<string, Partial<Price>>)) {
      const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100_000
      if (!k || k.length > 80 || !raw || typeof raw !== 'object') continue
      // the user file may name only the prices that changed (e.g. just "output"): the rest come from the line above
      const v: Partial<Price> = { ...out[k] }
      for (const f of ['input', 'output', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h'] as const) if (ok(raw[f])) v[f] = raw[f]
      if (!ok(v.input) || !ok(v.output) || !ok(v.cacheRead)) continue
      out[k] = {
        input: v.input,
        output: v.output,
        cacheRead: v.cacheRead,
        ...(ok(v.cacheWrite5m) ? { cacheWrite5m: v.cacheWrite5m } : {}),
        ...(ok(v.cacheWrite1h) ? { cacheWrite1h: v.cacheWrite1h } : {})
      }
    }
  }
  add((defaults as { prices?: unknown }).prices)
  try {
    const p = join(app.getPath('userData'), 'ledger.user.json')
    if (existsSync(p)) add((JSON.parse(readFileSync(p, 'utf8').replace(/^\uFEFF/, '')) as { prices?: unknown }).prices)
  } catch {
    /* broken user file: defaults */
  }
  return out
}

/** dailyBudget in ledger.user.json, in millions of relative cost (0 / missing = off) */
function dailyBudget(): number {
  try {
    const p = join(app.getPath('userData'), 'ledger.user.json')
    if (existsSync(p)) {
      const v = (JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as { dailyBudget?: unknown }).dailyBudget
      if (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 1_000_000) return v * 1_000_000
    }
  } catch {
    /* broken user file: off */
  }
  const d = (defaults as { dailyBudget?: number }).dailyBudget
  return typeof d === 'number' && d > 0 ? d * 1_000_000 : 0
}

function listJsonl(dir: string, out: string[]): void {
  let ents
  try {
    ents = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of ents) {
    if (out.length >= MAX_FILES) return
    const p = join(dir, e.name)
    if (e.isDirectory()) listJsonl(p, out)
    else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p)
  }
}

/** <project>/<session>.jsonl, or <project>/<session>/subagents/agent-x.jsonl (counts toward the session). */
function sessionOf(file: string): { sid: string; cwd: string } {
  const rel = file.slice(root().length + 1).split(sep)
  const proj = rel[0] ?? ''
  const sid = rel.length > 2 ? rel[1] : basename(file, '.jsonl')
  return { sid, cwd: proj }
}

async function readFileAgg(file: string): Promise<FileAgg> {
  const { sid, cwd } = sessionOf(file)
  const f = createFeeder(sid, cwd)
  const rl = createInterface({ input: createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity })
  for await (const line of rl) f.feed(line)
  const agg = f.done()
  // <project>/<session>/subagents/agent-x.jsonl = a helper agent's record
  if (file.slice(root().length + 1).split(sep).length > 2) agg.sub = true
  return agg
}

let running: Promise<unknown> | null = null

/** every record file reduced to its small records; files that did not change come from the cache */
async function loadAggs(): Promise<FileAgg[]> {
  const cache = loadCache()
  const files: string[] = []
  listJsonl(root(), files)
  const seen = new Set<string>()
  const aggs: FileAgg[] = []
  let changed = false
  for (const f of files) {
    let st
    try {
      st = statSync(f)
    } catch {
      continue
    }
    seen.add(f)
    let e = cache.files[f]
    if (!e || e.m !== st.mtimeMs || e.s !== st.size) {
      try {
        e = { m: st.mtimeMs, s: st.size, agg: await readFileAgg(f) }
      } catch {
        continue
      }
      cache.files[f] = e
      changed = true
    }
    aggs.push(e.agg)
  }
  for (const k of Object.keys(cache.files)) {
    if (!seen.has(k)) {
      delete cache.files[k]
      changed = true
    }
  }
  if (changed) {
    try {
      writeFileSync(cacheFile(), JSON.stringify(cache))
    } catch {
      /* cache is optional */
    }
  }
  return aggs
}

/** session ids of the rooms' current conversations */
function roomSessionMap(): Map<string, { roomId: string; name: string }> {
  const rooms = new Map<string, { roomId: string; name: string }>()
  try {
    const rs = getDb().prepare('SELECT id, name, session_id FROM cc_rooms WHERE session_id IS NOT NULL').all() as Array<{
      id: string
      name: string
      session_id: string
    }>
    for (const r of rs) rooms.set(r.session_id, { roomId: r.id, name: r.name })
  } catch {
    /* no rooms table yet */
  }
  return rooms
}

const OUTSIDE_TTL_MS = 60_000
let aggsMemo: { at: number; aggs: FileAgg[] } | null = null

/**
 * 토큰 사용량 card: tokens used by Claude Code outside the app's rooms since `since` (epoch ms, a local midnight;
 * undefined = all time). The scan is shared for a minute: the card asks for three periods at once and again after
 * every run, and a running outside conversation changes its file all the time.
 */
export async function outsideUsage(
  since?: number
): Promise<ReturnType<typeof outsideTotals>> {
  while (running) await running.catch(() => undefined) // one scan at a time
  if (!aggsMemo || Date.now() - aggsMemo.at > OUTSIDE_TTL_MS) {
    const p = loadAggs()
    running = p
    try {
      aggsMemo = { at: Date.now(), aggs: await p }
    } finally {
      running = null
    }
  }
  const rooms = roomSessionMap()
  return outsideTotals(aggsMemo.aggs, since === undefined ? '' : localDay(since), (s) => rooms.has(s), prices())
}

async function compute(days: 1 | 7 | 30): Promise<LedgerResult> {
  const aggs = await loadAggs()
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  start.setDate(start.getDate() - (days - 1))
  const rooms = roomSessionMap()
  const weekFrom = new Date()
  weekFrom.setHours(0, 0, 0, 0)
  weekFrom.setDate(weekFrom.getDate() - 7)
  return summarize(aggs, localDay(start.getTime()), days, weights(), (s) => rooms.get(s), {
    today: localDay(Date.now()),
    weekFrom: localDay(weekFrom.getTime()),
    budget: dailyBudget()
  })
}

export function registerLedgerIpc(): void {
  handle('usage:ledger', async (req) => {
    const d = (req as { days?: unknown } | undefined)?.days
    if (d !== 1 && d !== 7 && d !== 30) throw new Error('usage:ledger: days must be 1, 7 or 30')
    while (running) await running.catch(() => undefined) // one scan at a time
    const p = compute(d)
    running = p
    try {
      return await p
    } finally {
      running = null
    }
  })
}
