// 작업실 점검용: 켜져 있는 시험용 앱 창(원격 조작 포트 9333)을 조종해요.
// node cdp.mjs eval "<js>" | evalfile <file> | shot <png> | click <x> <y> | dbl <x> <y> | drag <x1> <y1> <x2> <y2> | key <Key> | type <text> | size <w> <h> | targets
import { readFileSync, writeFileSync } from 'node:fs'
const PORT = +(process.env.CDP_PORT ?? 9333)
const [cmd, ...a] = process.argv.slice(2)
const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
if (cmd === 'targets') {
  for (const t of list) console.log(t.type, t.title, t.url)
  process.exit(0)
}
const page = list.find((t) => t.type === 'page' && /index\.html$/.test(t.url))
if (!page) throw new Error('no page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)))
let id = 0
const wait = new Map()
ws.onmessage = (m) => {
  const d = JSON.parse(m.data)
  if (d.id && wait.has(d.id)) {
    wait.get(d.id)(d)
    wait.delete(d.id)
  }
}
const send = (method, params = {}) =>
  new Promise((r) => {
    const i = ++id
    wait.set(i, r)
    ws.send(JSON.stringify({ id: i, method, params }))
  })
const ev = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (r.result?.exceptionDetails) return 'EXC ' + JSON.stringify(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails)
  return r.result?.result?.value
}
const mouse = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x: +x, y: +y, button: 'left', clickCount: 1, ...extra })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let out
if (cmd === 'eval') out = await ev(a.join(' '))
else if (cmd === 'evalfile') out = await ev(readFileSync(a[0], 'utf8'))
else if (cmd === 'shot') {
  const r = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(a[0], Buffer.from(r.result.data, 'base64'))
  out = 'saved ' + a[0]
} else if (cmd === 'click' || cmd === 'dbl') {
  const n = cmd === 'dbl' ? 2 : 1
  await mouse('mouseMoved', a[0], a[1])
  for (let c = 1; c <= n; c++) {
    await mouse('mousePressed', a[0], a[1], { clickCount: c })
    await mouse('mouseReleased', a[0], a[1], { clickCount: c })
  }
  out = 'ok'
} else if (cmd === 'drag') {
  const [x1, y1, x2, y2] = a.map(Number)
  await mouse('mouseMoved', x1, y1)
  await mouse('mousePressed', x1, y1)
  for (let i = 1; i <= 8; i++) {
    await mouse('mouseMoved', x1 + ((x2 - x1) * i) / 8, y1 + ((y2 - y1) * i) / 8, { buttons: 1 })
    await sleep(30)
  }
  await mouse('mouseReleased', x2, y2)
  out = 'ok'
} else if (cmd === 'key') {
  for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: a[0], code: a[1] ?? a[0], windowsVirtualKeyCode: +(a[2] ?? 0) })
  out = 'ok'
} else if (cmd === 'type') {
  await send('Input.insertText', { text: a.join(' ') })
  out = 'ok'
} else if (cmd === 'size') {
  const w = await send('Browser.getWindowForTarget')
  await send('Browser.setWindowBounds', { windowId: w.result.windowId, bounds: { windowState: 'normal' } })
  await send('Browser.setWindowBounds', { windowId: w.result.windowId, bounds: { width: +a[0], height: +a[1] } })
  out = 'ok'
}
console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 1))
ws.close()
