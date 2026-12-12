// 웹 보기(탭 안 사이트) 점검용: node vcdp.mjs <주소 정규식> eval "<js>" | shot <png> | click <x> <y> | nav <url>
import { writeFileSync } from 'node:fs'
const [re, cmd, ...a] = process.argv.slice(2)
const list = await (await fetch('http://127.0.0.1:9333/json')).json()
const t = list.find((x) => x.type === 'page' && new RegExp(re).test(x.url) && !/index\.html$/.test(x.url))
if (!t) { console.log('no target; have: ' + list.map((x) => x.url).join(' , ')); process.exit(1) }
const ws = new WebSocket(t.webSocketDebuggerUrl)
await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)))
let id = 0
const wait = new Map()
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && wait.has(d.id)) { wait.get(d.id)(d); wait.delete(d.id) } }
const send = (method, params = {}) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })) })
let out
if (cmd === 'eval') { const r = await send('Runtime.evaluate', { expression: a.join(' '), returnByValue: true, awaitPromise: true }); out = r.result?.result?.value ?? JSON.stringify(r.result) }
else if (cmd === 'shot') { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(a[0], Buffer.from(r.result.data, 'base64')); out = 'saved ' + a[0] + ' | ' + t.url + ' | ' + t.title }
else if (cmd === 'click') {
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: +a[0], y: +a[1], button: 'left', clickCount: 1 })
  out = 'ok'
}
console.log(out)
ws.close()
