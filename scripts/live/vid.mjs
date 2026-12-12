// 웹 보기 점검용(탭 id 로 고르기): node vid.mjs <target id 앞부분> eval "<js>" | shot <png> | list
import { writeFileSync } from 'node:fs'
const [pre, cmd, ...a] = process.argv.slice(2)
const list = await (await fetch('http://127.0.0.1:9333/json')).json()
if (pre === 'list') { for (const x of list.filter((y) => y.type === 'page')) console.log(x.id.slice(0, 6), x.url.slice(0, 100)); process.exit(0) }
const t = list.find((x) => x.type === 'page' && x.id.startsWith(pre))
if (!t) { console.log('no target'); process.exit(1) }
const ws = new WebSocket(t.webSocketDebuggerUrl)
await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)))
let id = 0
const wait = new Map()
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && wait.has(d.id)) { wait.get(d.id)(d); wait.delete(d.id) } }
const send = (method, params = {}) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })) })
if (cmd === 'eval') { const r = await send('Runtime.evaluate', { expression: a.join(' '), returnByValue: true }); console.log(r.result?.result?.value ?? JSON.stringify(r.result)) }
else if (cmd === 'shot') { const r = await send('Page.captureScreenshot', { format: 'png' }); writeFileSync(a[0], Buffer.from(r.result.data, 'base64')); console.log('saved ' + a[0]) }
ws.close()
