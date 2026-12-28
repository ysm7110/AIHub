// 점검용: 시험 Blender 가 127.0.0.1 로 한 번 건네주는 번호를 앱의 번호 칸에 넣어요. 클립보드·파일·출력에 남기지 않아요.
// node bl-code.mjs <port>            번호를 칸에 넣고 [연결]
// node bl-code.mjs <port> ipc        칸 없이 cc:blenderConnect 를 불러 답만
// node bl-code.mjs <port> digits     Blender 의 확인 숫자와 화면의 숫자가 같은지만 true/false
import net from 'node:net'
const [port, mode] = process.argv.slice(2)
const secret = await new Promise((ok, no) => {
  let got = ''
  net.connect(+port, '127.0.0.1').on('data', (d) => (got += d)).on('end', () => ok(got)).on('error', no)
})
const list = await (await fetch('http://127.0.0.1:9333/json')).json()
const ws = new WebSocket(list.find((t) => t.type === 'page' && /index\.html$/.test(t.url)).webSocketDebuggerUrl)
await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)))
let id = 0
const wait = new Map()
ws.onmessage = (m) => {
  const d = JSON.parse(m.data)
  wait.get(d.id)?.(d)
}
const send = (method, params = {}) => new Promise((r) => (wait.set(++id, r), ws.send(JSON.stringify({ id, method, params }))))
const ev = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value
const click = async (expr) => {
  const p = await ev(`(()=>{const b=${expr};if(!b||b.disabled)return null;b.scrollIntoView({block:'nearest'});const r=b.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`)
  if (!p) return false
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: 'left', clickCount: 1 })
  return true
}
if (mode === 'digits') {
  console.log('same', (await ev(`document.querySelector('.cc-blender-digits')?.textContent.replace(/\\D/g,'')`)) === secret)
} else if (mode === 'ipc') {
  // 번호 칸이 없을 때(옛 추가 기능): 화면과 같은 IPC 로 불러 거절 글만 봐요
  const r = await send('Runtime.evaluate', { expression: `window.hub.invoke('cc:blenderConnect',{code:${JSON.stringify(secret)}}).then(r=>JSON.stringify({ok:r.ok,text:r.text,n:r.setup.connected.length}),e=>'ERR '+e.message)`, returnByValue: true, awaitPromise: true })
  console.log(r.result?.result?.value)
} else {
  const f = await ev(`(()=>{const e=document.querySelector('.cc-blender .cc-blender-code input');if(!e)return 'no field';e.scrollIntoView({block:'nearest'});e.focus();e.select();return document.activeElement===e?'ok':'not focused'})()`)
  if (f !== 'ok') {
    console.log(f)
    process.exit(1)
  }
  await send('Input.insertText', { text: secret })
  await new Promise((r) => setTimeout(r, 300))
  console.log('clicked', await click(`document.querySelector('.cc-blender-code button')`))
}
ws.close()
process.exit(0)
