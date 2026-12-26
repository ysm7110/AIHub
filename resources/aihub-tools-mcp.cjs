// [cc/ext] AI Hub 외부 도구 relay (stdio MCP server "aihub-tools"), started by Claude Code / Codex for ONE room run:
//   <AI Hub.exe | electron.exe>  <this file>   env ELECTRON_RUN_AS_NODE=1, AIHUB_EXT_PIPE, AIHUB_EXT_TOKEN
// It carries requests to the gate in the AI Hub app (src/main/extTools) and the answers back. It decides NOTHING: tools,
// values, permission, approval and the project are all looked up by the app from the one-time ticket. Without a working
// ticket (used, expired, run ended, app closed) there are no tools. Nothing is logged.
'use strict'
const fs = require('node:fs')
const net = require('node:net')

const pipe = process.env.AIHUB_EXT_PIPE || ''
const ticket = process.env.AIHUB_EXT_TOKEN || ''
delete process.env.AIHUB_EXT_PIPE
delete process.env.AIHUB_EXT_TOKEN

const LINE_MAX = 4 * 1024 * 1024
/** the gate takes lines up to 256 KB (src/main/extTools/wire.ts) */
const CALL_MAX = 250 * 1024
const TOO_LONG = '[AI Hub: 실행하지 않음] 보낸 값이 너무 길어요.'
const READY_MS = 8000
/** requests of the AI that wait here at most (the gate itself works on 8 calls at once) */
const MAX_CALLS = 32
const MAX_LISTS = 8
/** bytes the gate has not taken yet: past this it does not read any more */
const MAX_WAITING_BYTES = 8 * 1024 * 1024
/** bytes the AI has not taken yet: past this a new call is refused; past twice this it surely does not read any more */
const MAX_UNREAD_BYTES = 8 * 1024 * 1024
/** … and past this nothing more is taken from the gate until all is read */
const PAUSE_BYTES = 64 * 1024
const UNREAD = '[AI Hub: 실행하지 않음] 앞에 보낸 답이 아직 읽히지 않아 새 요청을 받지 않았어요. 잠시 뒤 다시 해 주세요.'
const TOO_MANY = '[AI Hub: 실행하지 않음] 한꺼번에 너무 많이 요청했어요. 앞 요청이 끝난 뒤 다시 해 주세요.'
const LOST = '[AI Hub: 실행하지 않음] AI Hub 와의 연결이 없어요. (작업이 끝났거나 앱이 닫혔어요)'
/** a call the gate already had: a change may have been made (the relay does not know which tools change something) */
const UNSURE = '[AI Hub: 확인 필요] 요청을 넘긴 뒤 AI Hub 와의 연결이 끊겨 결과를 받지 못했어요. 바꾸는 요청이었다면 됐을 수도 있으니 다시 보내지 말고 먼저 조회해서 확인하세요.'

let sock = null
/** what the AI has not taken yet, in order; the first one is being written */
const unread = []
let unreadBytes = 0
/** … written in pieces, to see whether the AI still reads */
const PIECE = 16 * 1024
/** the AI's side closed: what is left is still handed over while it reads; not a piece taken for this long, or not done
 *  after the longest time = it does not read any more */
const END_IDLE_MS = 3000
const END_MAX_MS = 30_000
let idle
let ending = false
/** process.stdout is not used: on Windows it stops this whole program until the AI has read everything, and a cancel or the
 *  end of the run would not be seen meanwhile. fs.write waits outside of it. */
function writeNext() {
  const b = unread[0]
  fs.write(1, b, 0, Math.min(b.length, PIECE), null, (e, n) => {
    if (e && e.code === 'EAGAIN') return void setTimeout(writeNext, 20)
    if (e) return quit(1)
    unreadBytes -= n
    if (n < b.length) unread[0] = b.subarray(n)
    else unread.shift()
    if (ending) waitEnd()
    if (unread.length) return writeNext()
    if (ending) quit(0)
    else if (sock) sock.resume()
  })
}
/** While the AI does not read, nothing more is taken from the gate either (it has its own limit); requests, a cancel and the
 *  end of the run still come in. */
function out(m) {
  const b = Buffer.from(`${JSON.stringify(m)}\n`)
  unreadBytes += b.length
  if (unreadBytes > 2 * MAX_UNREAD_BYTES) return quit(1)
  unread.push(b)
  if (sock && unreadBytes > PAUSE_BYTES) sock.pause()
  if (unread.length === 1) writeNext()
}
/** (an ordinary exit waits for a write that nobody reads) */
function quit(code) {
  if (unread.length) process.kill(process.pid, 'SIGKILL')
  else process.exit(code)
}
function waitEnd() {
  clearTimeout(idle)
  idle = setTimeout(quit, END_IDLE_MS, 0)
}
/** the AI's side closed: the gate is told at once (it takes waiting cards back) */
function end() {
  if (ending) return
  ending = true
  if (sock) sock.destroy()
  if (!unread.length) return quit(0)
  waitEnd()
  setTimeout(quit, END_MAX_MS, 0)
}
const answer = (id, result) => out({ jsonrpc: '2.0', id, result })
const finish = (id, result) => {
  asked.delete(id)
  answer(id, result)
}
const textResult = (text, isError) => ({ content: [{ type: 'text', text }], isError })
/** a picture the gate checked and made small (base64 of a PNG) comes after its text */
const withPicture = (r, image) => {
  if (typeof image === 'string' && image) r.content.push({ type: 'image', data: image, mimeType: 'image/png' })
  return r
}

/** splits a stream into lines; a line past the limit (in bytes, finished or not) ends it */
function lines(onLine, onTooLong) {
  let rest = []
  let size = 0
  let over = false
  return (chunk) => {
    let from = 0
    while (!over) {
      const at = chunk.indexOf(10, from)
      const part = chunk.subarray(from, at < 0 ? undefined : at)
      size += part.length
      if (size > LINE_MAX) {
        over = true
        return onTooLong()
      }
      rest.push(part)
      if (at < 0) return
      const l = Buffer.concat(rest).toString('utf8').trim()
      rest = []
      size = 0
      from = at + 1
      if (l) onLine(l)
    }
  }
}

// ---------- the gate ----------

let ready = false
let lost = false
/** tools/list answers waiting, in order */
const lists = []
/** our call number -> the MCP request id */
const calls = new Map()
/** every tools/call that is not answered yet, known from the moment it is read: MCP request id -> { n, cancelled } */
const asked = new Map()
let seq = 0
let settle
const opened = new Promise((r) => (settle = r))

function lose() {
  if (lost) return
  lost = true
  settle()
  for (const f of lists.splice(0)) f([])
  for (const id of calls.values()) finish(id, textResult(UNSURE, true))
  calls.clear()
  if (sock) sock.destroy()
}
const send = (m) => {
  sock.write(`${JSON.stringify(m)}\n`)
  if (sock.writableLength > MAX_WAITING_BYTES) lose()
}
/** tools/list requests that are not answered yet */
let listing = 0

if (!pipe || !ticket) lose()
else {
  sock = net.connect(pipe)
  sock.on('connect', () => send({ t: 'hello', ticket }))
  sock.on('error', lose)
  sock.on('close', lose)
  setTimeout(() => ready || lose(), READY_MS).unref()
  sock.on('data', lines((l) => {
    let m
    try {
      m = JSON.parse(l)
    } catch {
      return lose()
    }
    if (m.t === 'ready') {
      ready = true
      settle()
    } else if (m.t === 'tools') {
      const f = lists.shift()
      if (f) f(Array.isArray(m.tools) ? m.tools : [])
    } else if (m.t === 'changed') out({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
    else if (m.t === 'result' || m.t === 'refused') {
      if (!calls.has(m.id)) return
      const id = calls.get(m.id)
      calls.delete(m.id)
      finish(id, withPicture(textResult(String(m.text), m.t === 'refused' || m.isError === true), m.t === 'result' ? m.image : undefined))
    }
  }, lose))
}

// ---------- the AI's side (MCP) ----------

async function request(m) {
  const p = m.params && typeof m.params === 'object' ? m.params : {}
  switch (m.method) {
    case 'initialize':
      return answer(m.id, {
        protocolVersion: typeof p.protocolVersion === 'string' ? p.protocolVersion : '2025-06-18',
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'aihub-tools', version: '1.0.0' }
      })
    case 'ping':
      return answer(m.id, {})
    case 'tools/list': {
      if (listing >= MAX_LISTS) return out({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'too many requests' } })
      listing++
      await opened
      const tools = lost ? [] : await new Promise((r) => {
        lists.push(r)
        send({ t: 'list' })
      })
      listing--
      return answer(m.id, { tools })
    }
    case 'tools/call': {
      // the same request number while the first one is still open: one of them could not be told from the other
      if (asked.has(m.id)) return out({ jsonrpc: '2.0', id: m.id, error: { code: -32600, message: 'duplicate request id' } })
      if (unreadBytes > MAX_UNREAD_BYTES) return answer(m.id, textResult(UNREAD, true))
      if (asked.size >= MAX_CALLS) return answer(m.id, textResult(TOO_MANY, true))
      const mine = { n: 0, cancelled: false }
      asked.set(m.id, mine)
      await opened
      // cancelled before it was sent (also when both lines came together): nothing happens, no answer
      if (mine.cancelled) return void asked.delete(m.id)
      if (lost) return finish(m.id, textResult(LOST, true))
      const call = { t: 'call', id: seq + 1, tool: String(p.name || '').slice(0, 128), args: p.arguments === undefined ? {} : p.arguments }
      if (Buffer.byteLength(JSON.stringify(call)) > CALL_MAX) return finish(m.id, textResult(TOO_LONG, true))
      mine.n = ++seq
      calls.set(mine.n, m.id)
      return send(call)
    }
    default:
      return out({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'method not found' } })
  }
}

process.stdin.on('data', lines((l) => {
  let m
  try {
    m = JSON.parse(l)
  } catch {
    return out({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })
  }
  if (!m || typeof m !== 'object' || typeof m.method !== 'string') return
  if (m.id !== undefined && m.id !== null) return void request(m)
  if (m.method === 'notifications/cancelled' && m.params) {
    const mine = asked.get(m.params.requestId)
    if (!mine) return
    mine.cancelled = true
    if (!mine.n) return
    asked.delete(m.params.requestId) // a cancelled request gets no answer
    calls.delete(mine.n)
    if (!lost) send({ t: 'cancel', id: mine.n })
  }
}, () => quit(1)))
process.stdin.on('end', end)
process.stdin.on('close', end)
