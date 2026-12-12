// [usage] 토큰 가계부 - pure parsing/aggregation (no electron, testable with node). Claude Code jsonl only.
export interface Weights {
  input: number
  cacheWrite: number
  cacheRead: number
  output: number
}

/** [input, cacheWrite, cacheRead, output, calls] */
export type TokRow = [number, number, number, number, number]
/** [resultChars, count] */
export type ToolRow = [number, number]

/** [day, session, cwd, model, input, cacheWrite, cacheRead, output, cacheWrite1h] - one record per message.id.
 *  cacheWrite1h = the part of cacheWrite kept for one hour (it costs more than the 5-minute kind) */
export type MsgRec = [string, string, string, string, number, number, number, number, number]

/** USD per 1,000,000 tokens of one model (config/ledger.default.json "prices") */
export interface Price {
  input: number
  output: number
  cacheRead: number
  /** absent = input x 1.25 */
  cacheWrite5m?: number
  /** absent = input x 2 */
  cacheWrite1h?: number
}
/** key = start of the model id ("claude-opus-5-5", "claude-opus"): the longest matching key is used */
export type Prices = Record<string, Price>

export function priceOf(model: string, prices: Prices): Price | undefined {
  let best = ''
  for (const k of Object.keys(prices)) if (k.length > best.length && model.startsWith(k)) best = k
  return best ? prices[best] : undefined
}

/** estimated API price (USD) of one record; 0 when the model has no price */
export function msgCost(m: MsgRec, prices: Prices): number {
  const p = priceOf(m[3], prices)
  if (!p) return 0
  const w1h = Math.min(m[8] ?? 0, m[5])
  return (
    (m[4] * p.input +
      (m[5] - w1h) * (p.cacheWrite5m ?? p.input * 1.25) +
      w1h * (p.cacheWrite1h ?? p.input * 2) +
      m[6] * p.cacheRead +
      m[7] * p.output) /
    1_000_000
  )
}

/** One jsonl file reduced to small records (this is what the cache stores). Duplicates across files are removed in summarize(). */
export interface FileAgg {
  msgs: Record<string, MsgRec>
  /** key: day TAB tool */
  tools: Record<string, ToolRow>
  /** how the conversation was started, as Claude Code records it ('sdk-ts' = an app built on the Agent SDK such as
   *  an AI Hub room, 'sdk-cli' = `claude -p`, 'cli' = the terminal); absent = not recorded */
  ep?: string
  /** true = a helper agent's record (<session>/subagents/*.jsonl), not the conversation's own file */
  sub?: boolean
}

export interface Feeder {
  feed: (line: string) => void
  done: () => FileAgg
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
const pad = (n: number): string => String(n).padStart(2, '0')
export const localDay = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function resultChars(c: unknown): number {
  if (typeof c === 'string') return c.length
  if (!Array.isArray(c)) return 0
  let n = 0
  for (const b of c as Array<{ type?: string; text?: unknown }>) {
    if (b && b.type === 'text' && typeof b.text === 'string') n += b.text.length
    else if (b && typeof b === 'object') n += JSON.stringify(b).length // image / document blocks
  }
  return n
}

/** Reads one file line by line. Same message.id (streamed copies) counts once: the largest value of each field wins. */
export function createFeeder(sessionId: string, fallbackCwd: string): Feeder {
  const msgs = new Map<string, { day: string; cwd: string; model: string; t: [number, number, number, number, number] }>()
  const toolNames = new Map<string, string>()
  const tools: Record<string, ToolRow> = {}
  let cwd = fallbackCwd
  let ep = ''
  return {
    feed(line) {
      const isAsst = line.includes('"type":"assistant"')
      const isRes = line.includes('"tool_result"')
      if (!isAsst && !isRes) return
      let o: any
      try {
        o = JSON.parse(line)
      } catch {
        return
      }
      if (!o || typeof o !== 'object') return
      if (typeof o.cwd === 'string' && o.cwd) cwd = o.cwd
      if (!ep && typeof o.entrypoint === 'string') ep = o.entrypoint.slice(0, 40)
      const ts = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN
      if (!Number.isFinite(ts)) return
      const content = o.message?.content
      if (o.type === 'assistant') {
        if (Array.isArray(content)) {
          for (const b of content) {
            if (b?.type === 'tool_use' && typeof b.id === 'string') toolNames.set(b.id, String(b.name ?? '?').slice(0, 60))
          }
        }
        const u = o.message?.usage
        const id = o.message?.id
        if (!u || typeof id !== 'string') return
        const t: [number, number, number, number, number] = [
          num(u.input_tokens),
          num(u.cache_creation_input_tokens),
          num(u.cache_read_input_tokens),
          num(u.output_tokens),
          num(u.cache_creation?.ephemeral_1h_input_tokens)
        ]
        const prev = msgs.get(id)
        if (prev) for (let i = 0; i < 5; i++) prev.t[i] = Math.max(prev.t[i], t[i])
        else msgs.set(id, { day: localDay(ts), cwd, model: String(o.message?.model ?? '?').slice(0, 80), t })
      } else if (o.type === 'user' && Array.isArray(content)) {
        for (const b of content) {
          if (b?.type !== 'tool_result') continue
          const name = toolNames.get(String(b.tool_use_id)) ?? '기타'
          const k = `${localDay(ts)}\t${name}`
          const r = (tools[k] ??= [0, 0])
          r[0] += resultChars(b.content)
          r[1] += 1
        }
      }
    },
    done() {
      const out: Record<string, MsgRec> = {}
      for (const [id, m] of msgs) out[id] = [m.day, sessionId, m.cwd, m.model, m.t[0], m.t[1], m.t[2], m.t[3], m.t[4]]
      return { msgs: out, tools, ...(ep ? { ep } : {}) }
    }
  }
}

/** entrypoint of conversations run by an app on the Agent SDK (AI Hub rooms): their tokens are in the room logs already */
export const ROOM_ENTRYPOINT = 'sdk-ts'

/**
 * Tokens of conversations run OUTSIDE the app's rooms (`claude -p` loops, the terminal) from local day `fromDay`
 * ('' = all time). Counted the same way as a room's run log: in = input + cache write + cache read, out = output.
 * A file is "outside" when Claude Code recorded how it was started and that is not the Agent SDK, and it is not a
 * room's current conversation. Files without that record are left out (they cannot be told apart from room runs,
 * and counting them could count a room's tokens twice). The same message in several files counts once.
 *
 * helpers = tokens of helper agents (subagents) started inside Agent SDK conversations (the rooms): a room's run log
 * only has the main conversation's tokens, the helpers' are in their own record files.
 *
 * costUsd = what the outside conversations would cost at the API prices given (no cost is recorded for them).
 * The helpers have none: the CLI's cost of a room's run already covers them.
 */
export function outsideTotals(
  files: FileAgg[],
  fromDay: string,
  isRoomSession: (sessionId: string) => boolean,
  prices: Prices = {}
): { in: number; out: number; sessions: number; costUsd: number; helpers: { in: number; out: number } } {
  const seen = new Set<string>()
  const sessions = new Set<string>()
  let tin = 0
  let tout = 0
  const helpers = { in: 0, out: 0 }
  let costUsd = 0
  for (const f of files) {
    if (!f.ep) continue
    const room = f.ep === ROOM_ENTRYPOINT
    if (room && !f.sub) continue // a room's own conversation: in the room logs already
    for (const [id, m] of Object.entries(f.msgs)) {
      if (seen.has(id)) continue
      seen.add(id)
      if (fromDay && m[0] < fromDay) continue
      if (room) {
        helpers.in += m[4] + m[5] + m[6]
        helpers.out += m[7]
        continue
      }
      if (isRoomSession(m[1])) continue
      tin += m[4] + m[5] + m[6]
      tout += m[7]
      costUsd += msgCost(m, prices)
      sessions.add(m[1])
    }
  }
  return { in: tin, out: tout, sessions: sessions.size, costUsd, helpers }
}

export interface RoomRef {
  roomId: string
  name: string
}

export interface LedgerOut {
  days: 1 | 7 | 30
  from: string
  totals: { input: number; cacheWrite: number; cacheRead: number; output: number; calls: number }
  share: { input: number; cacheWrite: number; cacheRead: number; output: number }
  weights: Weights
  /** whole-period cache hit rate, 0..1 (null = no input at all) */
  cacheHit: number | null
  /** today's relative cost vs the budget line (budget 0 = use the average of the previous days that had usage, last 7 days) */
  daily: { today: number; line: number; lineKind: 'budget' | 'average' | 'none' }
  rooms: Array<{
    sessionId: string
    roomId: string | null
    name: string
    project: string
    calls: number
    avgCacheRead: number
    /** cacheRead / (input + cacheWrite + cacheRead), 0..1 */
    cacheHit: number
    cost: number
    costShare: number
  }>
  tools: Array<{ tool: string; chars: number; count: number; share: number }>
  files: number
  computedAt: number
}

const hit = (i: number, w: number, r: number): number | null => (i + w + r > 0 ? r / (i + w + r) : null)
const baseName = (p: string): string => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p

export function summarize(
  files: FileAgg[],
  from: string,
  days: 1 | 7 | 30,
  weights: Weights,
  roomOf: (sessionId: string) => RoomRef | undefined,
  daily: { today: string; weekFrom: string; budget: number } = { today: '', weekFrom: '', budget: 0 }
): LedgerOut {
  const tot = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, calls: 0 }
  const bySess = new Map<string, { cwd: string; t: TokRow; cost: number }>()
  const toolSum = new Map<string, ToolRow>()
  const cost = (t: TokRow): number =>
    t[0] * weights.input + t[1] * weights.cacheWrite + t[2] * weights.cacheRead + t[3] * weights.output
  // same message.id in several files (resumed / copied conversations) counts once: first file wins for day/session, largest value per field
  const all = new Map<string, MsgRec>()
  for (const f of files) {
    for (const [id, m] of Object.entries(f.msgs)) {
      const p = all.get(id)
      if (!p) all.set(id, [...m] as MsgRec)
      else for (let i = 4; i < 8; i++) p[i] = Math.max(p[i] as number, m[i] as number) as never
    }
  }
  const dayCost = new Map<string, number>()
  for (const m of all.values()) {
    const [day, sid, cwd] = m
    if (daily.weekFrom && day >= daily.weekFrom) {
      dayCost.set(day, (dayCost.get(day) ?? 0) + cost([m[4], m[5], m[6], m[7], 0]))
    }
    if (day < from) continue
    const r: TokRow = [m[4], m[5], m[6], m[7], 1]
    tot.input += r[0]
    tot.cacheWrite += r[1]
    tot.cacheRead += r[2]
    tot.output += r[3]
    tot.calls += 1
    const s = bySess.get(sid) ?? { cwd, t: [0, 0, 0, 0, 0] as TokRow, cost: 0 }
    for (let i = 0; i < 5; i++) s.t[i] += r[i]
    s.cost += cost(r)
    bySess.set(sid, s)
  }
  for (const f of files) {
    for (const [k, r] of Object.entries(f.tools)) {
      const [day, tool] = k.split('\t')
      if (day < from) continue
      const s = toolSum.get(tool) ?? [0, 0]
      s[0] += r[0]
      s[1] += r[1]
      toolSum.set(tool, s)
    }
  }
  const c = cost([tot.input, tot.cacheWrite, tot.cacheRead, tot.output, 0])
  const sh = (v: number, w: number): number => (c > 0 ? (v * w) / c : 0)
  const prev = [...dayCost.entries()].filter(([d, v]) => d < daily.today && v > 0)
  const avg = prev.length ? prev.reduce((a, [, v]) => a + v, 0) / prev.length : 0
  const line = daily.budget > 0 ? daily.budget : avg
  const rooms = [...bySess.entries()]
    .map(([sessionId, s]) => {
      const ref = roomOf(sessionId)
      return {
        sessionId,
        roomId: ref?.roomId ?? null,
        name: ref?.name ?? '(방 목록에 없는 대화)',
        project: baseName(s.cwd),
        calls: s.t[4],
        avgCacheRead: s.t[4] > 0 ? Math.round(s.t[2] / s.t[4]) : 0,
        cacheHit: hit(s.t[0], s.t[1], s.t[2]) ?? 0,
        cost: s.cost,
        costShare: c > 0 ? s.cost / c : 0
      }
    })
    .sort((a, b) => b.cost - a.cost)
    .slice(0, 5)
  const chars = [...toolSum.values()].reduce((a, r) => a + r[0], 0)
  const tools = [...toolSum.entries()]
    .map(([tool, r]) => ({ tool, chars: r[0], count: r[1], share: chars > 0 ? r[0] / chars : 0 }))
    .sort((a, b) => b.chars - a.chars)
    .slice(0, 8)
  return {
    days,
    from,
    totals: tot,
    share: {
      input: sh(tot.input, weights.input),
      cacheWrite: sh(tot.cacheWrite, weights.cacheWrite),
      cacheRead: sh(tot.cacheRead, weights.cacheRead),
      output: sh(tot.output, weights.output)
    },
    weights,
    cacheHit: hit(tot.input, tot.cacheWrite, tot.cacheRead),
    daily: { today: dayCost.get(daily.today) ?? 0, line, lineKind: daily.budget > 0 ? 'budget' : avg > 0 ? 'average' : 'none' },
    rooms,
    tools,
    files: files.length,
    computedAt: Date.now()
  }
}
