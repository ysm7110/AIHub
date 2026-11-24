// [cc/codex] 대화 용량 of a Codex thread. The SDK's turn.completed usage is the sum of every model call of the
// thread so far (it grows with each tool step), so it says little about how full the conversation is. The Codex
// CLI itself writes the real numbers into its session file:
//   %USERPROFILE%\.codex\sessions\YYYY\MM\DD\rollout-<time>-<thread id>.jsonl
//   {"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{...},"model_context_window":N}}}
// last_token_usage = the latest model call (what the conversation holds now), model_context_window = the limit.
// Read-only, only the tail of that one file, only after a turn; nothing is started for it.
import { open, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const THREAD_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TAIL_BYTES = 512 * 1024
/** thread id -> session file found earlier */
const found = new Map<string, string>()

export interface CodexContext {
  usedTokens: number
  windowTokens: number | null
}

const sessionsDir = (): string => join(process.env.CODEX_HOME?.trim() || join(homedir(), '.codex'), 'sessions')

const pad = (n: number): string => String(n).padStart(2, '0')

/** Day folders to look in first: the thread id is a UUIDv7, so it starts with its creation time. */
function likelyDays(threadId: string): string[] {
  const ms = parseInt(threadId.replace(/-/g, '').slice(0, 12), 16)
  if (!Number.isFinite(ms) || ms < 1_500_000_000_000 || ms > Date.now() + 86_400_000) return []
  return [0, -1, 1].map((d) => {
    const t = new Date(ms + d * 86_400_000)
    return join(String(t.getFullYear()), pad(t.getMonth() + 1), pad(t.getDate()))
  })
}

async function names(dir: string): Promise<string[]> {
  try {
    return await readdir(dir)
  } catch {
    return []
  }
}

async function findFile(threadId: string): Promise<string | null> {
  const hit = found.get(threadId)
  if (hit) return hit
  const root = sessionsDir()
  const suffix = `-${threadId.toLowerCase()}.jsonl`
  const inDay = async (day: string): Promise<string | null> => {
    const f = (await names(join(root, day))).find((n) => n.toLowerCase().endsWith(suffix))
    return f ? join(root, day, f) : null
  }
  for (const day of likelyDays(threadId)) {
    const p = await inDay(day)
    if (p) return found.set(threadId, p), p
  }
  // not a time-based id (or the clock was off): newest folders first, at most 120 day folders
  let looked = 0
  for (const y of (await names(root)).sort().reverse()) {
    for (const m of (await names(join(root, y))).sort().reverse()) {
      for (const d of (await names(join(root, y, m))).sort().reverse()) {
        if (++looked > 120) return null
        const p = await inDay(join(y, m, d))
        if (p) return found.set(threadId, p), p
      }
    }
  }
  return null
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

/** The thread's session file (null = not found / not a thread id). Read-only use. */
export async function codexSessionFile(threadId: string): Promise<string | null> {
  return THREAD_RE.test(threadId) ? findFile(threadId) : null
}

/** null = session file not found / no token record in it (the caller falls back to the SDK's usage). */
export async function readCodexContext(threadId: string | null | undefined): Promise<CodexContext | null> {
  if (!threadId || !THREAD_RE.test(threadId)) return null
  try {
    const path = await findFile(threadId)
    if (!path) return null
    const fh = await open(path, 'r')
    let text: string
    try {
      const { size } = await fh.stat()
      const len = Math.min(size, TAIL_BYTES)
      const buf = Buffer.alloc(len)
      await fh.read(buf, 0, len, size - len)
      text = buf.toString('utf8')
    } finally {
      await fh.close()
    }
    const lines = text.split('\n')
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]
      if (!line.includes('"token_count"')) continue
      let info: Record<string, unknown> | undefined
      try {
        const j = JSON.parse(line) as { payload?: { type?: string; info?: Record<string, unknown> | null } }
        if (j.payload?.type !== 'token_count' || !j.payload.info) continue
        info = j.payload.info
      } catch {
        continue // first line of the tail may be cut
      }
      const last = (info.last_token_usage ?? {}) as Record<string, unknown>
      // input_tokens already includes the cached part; the answer just written is part of the conversation too
      const used = num(last.total_tokens) || num(last.input_tokens) + num(last.output_tokens)
      if (!used) continue
      const win = num(info.model_context_window)
      return { usedTokens: used, windowTokens: win > 0 ? win : null }
    }
    return null
  } catch {
    return null
  }
}
