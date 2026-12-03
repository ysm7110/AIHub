// [cc/codex] Pictures Codex put together itself (e.g. cropping and combining photos) and showed with
// generatedImage(...): the CLI keeps them only inside its session file, as data: URLs of the tool's output. Pure
// reader of session lines (no Electron, no disk), testable without the app. Disk / message side: ./composed.ts
import { createHash } from 'node:crypto'
import { sniffPicture } from '../claudeCode/localFileCore'

export interface ComposedPicture {
  data: Buffer
  ext: string
  sha: string
}

/** call ids whose script showed a composed picture (call and output are separate lines) */
export type OpenCalls = Set<string>

const EXT: Record<string, string> = { png: '.png', jpeg: '.jpg', gif: '.gif', webp: '.webp' }
const MAX_B64 = 56 * 1024 * 1024

/** image_gen results are left out: the CLI saves those itself (./genImages.ts shows them). */
const isComposing = (script: string): boolean => /\bgeneratedImage\s*\(/.test(script) && !/image_gen/.test(script)

interface Payload {
  type?: unknown
  call_id?: unknown
  input?: unknown
  output?: unknown
}

/** One session line -> pictures it holds ([] for nearly every line). */
export function readSessionLine(line: string, calls: OpenCalls): ComposedPicture[] {
  if (!line.includes('"custom_tool_call')) return []
  let p: Payload | undefined
  try {
    p = (JSON.parse(line) as { payload?: Payload }).payload
  } catch {
    return []
  }
  if (!p || typeof p.call_id !== 'string') return []
  if (p.type === 'custom_tool_call') {
    if (typeof p.input === 'string' && isComposing(p.input)) calls.add(p.call_id)
    return []
  }
  if (p.type !== 'custom_tool_call_output' || !calls.delete(p.call_id) || !Array.isArray(p.output)) return []
  const out: ComposedPicture[] = []
  for (const b of p.output as { type?: unknown; image_url?: unknown }[]) {
    if (b?.type !== 'input_image' || typeof b.image_url !== 'string' || b.image_url.length > MAX_B64) continue
    const m = /^data:image\/[a-z]+;base64,/.exec(b.image_url)
    if (!m) continue
    const data = Buffer.from(b.image_url.slice(m[0].length), 'base64')
    const kind = sniffPicture(data) // the content decides, not the label
    if (kind) out.push({ data, ext: EXT[kind], sha: createHash('sha256').update(data).digest('hex') })
  }
  return out
}

/** A line says what it is in its first bytes (type, then call_id, before any content). */
const HEAD = 1024
const MAX_LINE = 2 * MAX_B64

/** false = this line cannot matter (other records, outputs of calls that composed nothing): never kept in memory. */
function wanted(head: string, calls: OpenCalls): boolean {
  const type = /"type":\s*"(custom_tool_call(?:_output)?)"/.exec(head)?.[1]
  if (!type) return false
  if (type === 'custom_tool_call') return true
  const id = /"call_id":\s*"([^"]+)"/.exec(head)?.[1]
  return id ? calls.has(id) : calls.size > 0
}

/**
 * Splits a session file, given in chunks, into lines. Every byte is looked at once and copied at most once, and the
 * long lines that cannot matter (most pictures in a conversation) are dropped as soon as their first bytes are known.
 */
export class SessionScanner {
  private parts: Buffer[] = []
  private len = 0
  private head = ''
  private skip = false
  private decided = false
  /** bytes of complete lines so far: an unfinished last line is read again next time */
  done = 0

  constructor(private readonly calls: OpenCalls) {}

  push(chunk: Buffer): ComposedPicture[] {
    const out: ComposedPicture[] = []
    let from = 0
    for (let nl = chunk.indexOf(10, from); nl >= 0; nl = chunk.indexOf(10, from)) {
      this.add(chunk.subarray(from, nl))
      out.push(...this.finish())
      from = nl + 1
    }
    this.add(chunk.subarray(from))
    return out
  }

  private add(b: Buffer): void {
    this.len += b.length
    if (this.skip) return
    if (b.length) this.parts.push(b)
    if (this.decided) {
      if (this.len > MAX_LINE) this.drop()
      return
    }
    if (this.head.length < HEAD) this.head += b.toString('latin1', 0, HEAD - this.head.length)
    if (this.head.length >= HEAD) this.decide()
  }

  private decide(): void {
    this.decided = true
    if (!wanted(this.head, this.calls)) this.drop()
  }

  private drop(): void {
    this.skip = true
    this.parts = []
  }

  private finish(): ComposedPicture[] {
    if (!this.decided) this.decide()
    const line = this.skip ? '' : Buffer.concat(this.parts).toString('utf8')
    this.done += this.len + 1
    this.parts = []
    this.len = 0
    this.head = ''
    this.skip = false
    this.decided = false
    return line ? readSessionLine(line, this.calls) : []
  }
}

// ---------- tidying up the copies ----------

const COPY_RE = /^[0-9a-f]{32}\.(?:png|jpg|gif|webp)$/
const DIR_RE = /^[A-Za-z0-9-]{8,80}$/
export const isCopyDir = (name: string): boolean => DIR_RE.test(name)
export const isCopyName = (name: string): boolean => COPY_RE.test(name)

/** Windows picture paths in a reply (plain, markdown link target, file:/// link; %xx decoded), no repeats; the LAST
 *  `max` mentioned (the final answer's result counts most). No ':' inside a match, so it never runs on into the next
 *  path; brackets are allowed ("토끼 (최종).gif") — a match ends at the first picture extension, so a markdown link's
 *  closing ')' is never taken. */
const LINKED_RE = /[A-Za-z]:[\\/][^\r\n"'`<>|*?:]*?\.(?:png|jpe?g|webp|gif)(?!\.?\w)/gi
export function linkedPicturePaths(text: string, max = 10): string[] {
  const out: string[] = []
  for (const m of (text.match(LINKED_RE) ?? []).reverse()) {
    let p = m.trim()
    if (/%[0-9a-f]{2}/i.test(p)) {
      try {
        p = decodeURIComponent(p)
      } catch {
        /* keep as written */
      }
    }
    p = p.replace(/\//g, '\\')
    if (!out.some((o) => o.toLowerCase() === p.toLowerCase())) out.push(p)
    if (out.length >= max) break
  }
  return out.reverse()
}

/** file extension used for our copy of a picture (only names COPY_RE accepts) */
export const copyExt = (ext: string): string => EXT[ext.toLowerCase().replace(/^\./, '').replace(/^jpg$/, 'jpeg')] ?? ''

/** "<thread>/<file>" of a stored picture path inside codex-images ('' = some other picture). */
export function copyKey(path: string): string {
  const s = path.replace(/\\/g, '/').toLowerCase().split('/')
  return s.length >= 3 && s[s.length - 3] === 'codex-images' ? s.slice(-2).join('/') : ''
}
