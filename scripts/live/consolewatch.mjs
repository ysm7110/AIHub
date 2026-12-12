// 점검용: 본 창의 콘솔 오류·경고를 N초 동안 모아 보여요. node consolewatch.mjs <초> [reload]
const PORT = 9333
const secs = +(process.argv[2] ?? 20)
const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
const page = list.find((t) => t.type === 'page' && /index\.html$/.test(t.url))
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)))
let n = 0
const send = (method, params = {}) => ws.send(JSON.stringify({ id: ++n, method, params }))
const counts = {}
ws.onmessage = (m) => {
  const d = JSON.parse(m.data)
  if (d.method === 'Runtime.consoleAPICalled' && ['error', 'warning', 'warn'].includes(d.params.type)) {
    const t = d.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200)
    counts[d.params.type + ': ' + t] = (counts[d.params.type + ': ' + t] ?? 0) + 1
  } else if (d.method === 'Runtime.exceptionThrown') {
    const t = 'EXC: ' + (d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text).slice(0, 200)
    counts[t] = (counts[t] ?? 0) + 1
  } else if (d.method === 'Log.entryAdded' && ['error', 'warning'].includes(d.params.entry.level)) {
    const t = 'log-' + d.params.entry.level + ': ' + d.params.entry.text.slice(0, 200)
    counts[t] = (counts[t] ?? 0) + 1
  }
}
send('Runtime.enable')
send('Log.enable')
if (process.argv[3] === 'reload') send('Page.reload')
await new Promise((r) => setTimeout(r, secs * 1000))
console.log(JSON.stringify(counts, null, 1))
process.exit(0)
