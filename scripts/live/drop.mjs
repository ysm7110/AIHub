// 점검용: 탐색기에서 파일을 끌어다 놓은 것처럼 보내요(원격 조작 포트 9333).
// node drop.mjs <x> <y> <파일 경로…>   (경로는 윈도우 경로)
const [x, y, ...files] = process.argv.slice(2)
const list = await (await fetch('http://127.0.0.1:9333/json')).json()
const page = list.find((t) => t.type === 'page' && /index\.html$/.test(t.url))
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)))
let id = 0
const wait = new Map()
ws.onmessage = (m) => {
  const d = JSON.parse(m.data)
  if (d.id && wait.has(d.id)) wait.get(d.id)(d)
}
const send = (method, params) =>
  new Promise((r) => {
    const i = ++id
    wait.set(i, r)
    ws.send(JSON.stringify({ id: i, method, params }))
  })
const data = { items: [], files, dragOperationsMask: 1 }
for (const type of ['dragEnter', 'dragOver', 'drop']) {
  const r = await send('Input.dispatchDragEvent', { type, x: +x, y: +y, data })
  if (r.error) console.log(type, JSON.stringify(r.error))
}
console.log('dropped', files.length)
ws.close()
