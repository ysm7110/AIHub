// 점검용: Blender 창의 번호 칸에 클립보드를 붙여넣고 [연결]을 눌러요. 번호는 어디에도 출력하지 않아요.
// node bl-paste.mjs [noconnect]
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
const focused = await ev(
  `(()=>{const e=document.querySelector('.cc-blender .cc-blender-code input');if(!e)return 'no field';e.scrollIntoView({block:'nearest'});e.focus();e.select();return document.activeElement===e?'ok':'not focused'})()`
)
if (focused !== 'ok') {
  console.log(focused)
  process.exit(1)
}
await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers: 2, key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, commands: ['paste'] })
await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86 })
await new Promise((r) => setTimeout(r, 300))
console.log('pasted length', await ev(`document.querySelector('.cc-blender-code input').value.trim().length`))
if (process.argv[2] !== 'noconnect') {
  const p = await ev(
    `(()=>{const b=document.querySelector('.cc-blender-code button');if(b.disabled)return null;const r=b.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`
  )
  if (!p) console.log('button disabled')
  else {
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: 'left', clickCount: 1 })
    console.log('clicked connect')
  }
}
ws.close()
