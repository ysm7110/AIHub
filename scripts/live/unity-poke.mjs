// 점검용: "사람이 Unity 에서 바꿈"·치우기 흉내. 시험 프로젝트(AIHub-UnityTest)의 QA2B_ 물체만 옮기거나 지워요.
// node unity-poke.mjs <unity.exe> <프로젝트> [gameobject_set_transform|gameobject_delete JSON값]...
import { spawn } from 'node:child_process'
const READ = ['gameobject_set_transform', 'gameobject_delete']
const [exe, project, ...rest] = process.argv.slice(2)
const calls = []
for (let i = 0; i < rest.length; i += 2) {
  if (!READ.includes(rest[i])) throw new Error('not allowed: ' + rest[i])
  calls.push([rest[i], JSON.parse(rest[i + 1] ?? '{}')])
}
if (!/AIHub-UnityTest$/.test(project)) throw new Error('test project only')
for (const [, a] of calls) if (!/^\/QA2B_/.test(a.target ?? a.hierarchyPath ?? a.path ?? '')) throw new Error('QA2B_ objects only')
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
  await req('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'qa-poke', version: '1' } })
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  for (const [name, args] of calls) {
    const r = await req('tools/call', { name, arguments: args })
    console.log('##', name, r.result?.isError ? '(error)' : '')
    console.log((r.result?.content ?? []).map((c) => c.text).join('\n') || JSON.stringify(r.error))
  }
} finally {
  child.kill()
}
