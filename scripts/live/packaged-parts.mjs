// 포장본(release/win-unpacked)의 부품만 따로 확인해요. 앱 창은 띄우지 않고 프로필도 열지 않아요.
// "AI Hub.exe" 를 ELECTRON_RUN_AS_NODE=1(노드처럼 실행)로만 켜요. node scripts/live/packaged-parts.mjs
// 앱 점검을 대신하지 않아요: 화면, 실제 창구(src/main/extTools), Unity, AI 실행은 보지 않아요.
import { spawn, execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import net from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const res = join(root, 'release', 'win-unpacked', 'resources')
const exe = join(root, 'release', 'win-unpacked', 'AI Hub.exe')
const relay = join(res, 'app.asar.unpacked', 'resources', 'aihub-tools-mcp.cjs')
const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 16)

console.log('relay outside asar:', existsSync(relay), '| same as source:', sha(relay) === sha(join(root, 'resources', 'aihub-tools-mcp.cjs')))

// 1) 네이티브 부품(DB, 터미널)이 포장 상태에서 읽히는지. DB 는 메모리에만 만들어요.
const native = `
const m = ${JSON.stringify(join(res, 'app.asar', 'node_modules'))};
const D = require(m + '/better-sqlite3'); const db = new D(':memory:');
console.log('better-sqlite3 open:', db.prepare('select 1 as v').get().v === 1); db.close();
const pty = require(m + '/@lydell/node-pty'); console.log('node-pty load:', typeof pty.spawn === 'function');
process.exit(0)`
console.log(execFileSync(exe, ['-e', native], { env, encoding: 'utf8', timeout: 20000 }).trim())

// 2) 전달 프로그램: 가짜 창구(파이프)에 붙여 초기화, 도구 목록, 호출 1번
const pipe = `\\\\.\\pipe\\aihub-qa-${randomUUID()}`
const seen = []
const server = net.createServer((s) => {
  let buf = ''
  s.on('data', (d) => {
    buf += d
    let at
    while ((at = buf.indexOf('\n')) >= 0) {
      const m = JSON.parse(buf.slice(0, at))
      buf = buf.slice(at + 1)
      seen.push(m.t)
      if (m.t === 'hello') s.write('{"t":"ready"}\n')
      if (m.t === 'list') s.write(JSON.stringify({ t: 'tools', tools: [{ name: 'qa_probe', inputSchema: { type: 'object' } }] }) + '\n')
      if (m.t === 'call') s.write(JSON.stringify({ t: 'result', id: m.id, text: 'ok' }) + '\n')
    }
  })
})
await new Promise((r) => server.listen(pipe, r))
const child = spawn(exe, [relay], { env: { ...env, AIHUB_EXT_PIPE: pipe, AIHUB_EXT_TOKEN: 'qa' }, stdio: ['pipe', 'pipe', 'pipe'] })
console.log('relay pid:', child.pid)
const answers = []
let out = ''
child.stdout.on('data', (d) => {
  out += d
  const parts = out.split('\n')
  out = parts.pop()
  for (const l of parts) answers.push(JSON.parse(l))
})
let err = ''
child.stderr.on('data', (d) => (err += d))
const ask = async (id, method, params) => {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  for (let i = 0; i < 100; i++) {
    const a = answers.find((x) => x.id === id)
    if (a) return a
    await new Promise((r) => setTimeout(r, 100))
  }
  return null
}
console.log('initialize:', (await ask(1, 'initialize', {}))?.result?.serverInfo?.name)
console.log('tools/list:', (await ask(2, 'tools/list', {}))?.result?.tools?.map((t) => t.name))
console.log('tools/call:', (await ask(3, 'tools/call', { name: 'qa_probe', arguments: {} }))?.result?.content?.[0]?.text)
const exit = new Promise((r) => child.on('exit', r))
child.stdin.end()
const code = await Promise.race([exit, new Promise((r) => setTimeout(() => r('timeout'), 5000))])
if (code === 'timeout') child.kill()
console.log('gate saw:', seen.join(','), '| relay exit:', code, '| stderr bytes:', err.length)
server.close()
