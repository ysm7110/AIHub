// 점검용(보기 전용): 시험 Unity 프로젝트에 직접 물어봐요. AI 를 거치지 않는 "재조회".
// node unity-peek.mjs <unity.exe> <프로젝트> [도구 JSON값]...  (조회 도구만 받아요)
import { spawn } from 'node:child_process'
const READ = ['editor_status', 'scene_list_open', 'scene_get_hierarchy', 'asset_find']
const [exe, project, ...rest] = process.argv.slice(2)
const calls = []
for (let i = 0; i < rest.length; i += 2) {
  if (!READ.includes(rest[i])) throw new Error('read only: ' + rest[i])
  calls.push([rest[i], JSON.parse(rest[i + 1] ?? '{}')])
}
const child = spawn(exe, ['mcp', '--project-path', project, '--tools', READ.join(','), '--no-banner', '--non-interactive'], {
  stdio: ['pipe', 'pipe', 'ignore'],
  env: { ...process.env, UNITY_NO_AGENT_HINTS: '1', CLAUDECODE: '' }
})
let buf = ''
let seq = 0
const wait = new Map()
child.stdout.on('data', (d) => {
  buf += d
  let n
  while ((n = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, n)
    buf = buf.slice(n + 1)
    try {
      const m = JSON.parse(line)
      wait.get(m.id)?.(m)
    } catch {}
  }
})
const req = (method, params) =>
  new Promise((ok, no) => {
    const id = ++seq
    wait.set(id, ok)
    setTimeout(() => no(new Error('timeout ' + method)), 30000)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
try {
  await req('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'qa-peek', version: '1' } })
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  for (const [name, args] of calls) {
    const r = await req('tools/call', { name, arguments: args })
    console.log('##', name, r.result?.isError ? '(error)' : '')
    console.log((r.result?.content ?? []).map((c) => c.text).join('\n') || JSON.stringify(r.error))
  }
} finally {
  child.kill()
}
