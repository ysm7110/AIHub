// [cc/ext] What the relay (resources/aihub-tools-mcp.cjs) and the gate say to each other: one JSON object per line.
//   relay -> gate: hello{ticket}  list  call{id, tool, args}  cancel{id}
//   gate -> relay: ready  tools{tools}  result{id, text, isError, image?}  refused{id, reason, text}  changed
// Anything else, a line that is too long or a call id that does not go up = the connection is closed.

export const LINE_MAX = 256 * 1024

export type RelayMsg =
  | { t: 'hello'; ticket: string }
  | { t: 'list' }
  | { t: 'call'; id: number; tool: string; args: unknown }
  | { t: 'cancel'; id: number }

export type GateMsg =
  | { t: 'ready' }
  | { t: 'tools'; tools: unknown[] }
  /** image = base64 of a PNG, checked by the gate */
  | { t: 'result'; id: number; text: string; isError: boolean; image?: string }
  | { t: 'refused'; id: number; reason: string; text: string }
  | { t: 'changed' }

const isId = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) <= 2 ** 31

/** One line from the relay, or null when it is nothing we know (exact keys only). */
export function parseRelay(line: string): RelayMsg | null {
  let j: unknown
  try {
    j = JSON.parse(line)
  } catch {
    return null
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null
  const o = j as Record<string, unknown>
  const keys = Object.keys(o).sort().join()
  if (o.t === 'hello' && keys === 't,ticket' && typeof o.ticket === 'string') return { t: 'hello', ticket: o.ticket }
  if (o.t === 'list' && keys === 't') return { t: 'list' }
  if (o.t === 'call' && keys === 'args,id,t,tool' && isId(o.id) && typeof o.tool === 'string' && o.tool.length <= 128) {
    return { t: 'call', id: o.id, tool: o.tool, args: o.args }
  }
  if (o.t === 'cancel' && keys === 'id,t' && isId(o.id)) return { t: 'cancel', id: o.id }
  return null
}

/** Splits a byte stream into lines; null = a line passed the limit (in bytes, finished or not). */
export class Lines {
  private rest: Buffer[] = []
  private size = 0
  private max: number
  constructor(max = LINE_MAX) {
    this.max = max
  }
  push(chunk: Buffer): string[] | null {
    const out: string[] = []
    let from = 0
    for (let at = chunk.indexOf(10); ; at = chunk.indexOf(10, from)) {
      const part = chunk.subarray(from, at < 0 ? undefined : at)
      this.size += part.length
      if (this.size > this.max) return null
      this.rest.push(part)
      if (at < 0) return out
      const line = Buffer.concat(this.rest).toString('utf8').trim()
      this.rest = []
      this.size = 0
      from = at + 1
      if (line) out.push(line)
    }
  }
}
