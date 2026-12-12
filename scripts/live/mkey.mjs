// 수식키 포함 키 보내기: node mkey.mjs <Key> <windowsVirtualKeyCode> <modifiers: 1=Alt 2=Ctrl 4=Meta 8=Shift>
import { readFileSync } from 'node:fs'
const [key, vk, mod] = process.argv.slice(2)
const list = await (await fetch('http://127.0.0.1:9333/json')).json()
const page = list.find((t) => t.type === 'page' && /index\.html$/.test(t.url))
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => (ws.onopen = r))
let id = 0
const send = (method, params) => new Promise((r) => { const i = ++id; ws.onmessage = (m) => { if (JSON.parse(m.data).id === i) r() }; ws.send(JSON.stringify({ id: i, method, params })) })
const base = { key, code: key.length === 1 ? 'Key' + key.toUpperCase() : key, windowsVirtualKeyCode: +vk, modifiers: +(mod ?? 0) }
await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base })
await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
console.log('ok')
ws.close()
void readFileSync
