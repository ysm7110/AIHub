// [cc] DEV TEST ONLY: fake AI 회의 participants (no CLI, no tokens). Installed only when the app is not packaged and
// AIHUB_TEAM_FAKE=1 (see initClaudeCode). Uses the real run state (runCore) so events, logs, changed files,
// approval cards and the activity area behave like a real run. Behaviour follows tags in the last user message:
//   #agree   every reply ends with [끝]          #approve  reviewers reply [승인]
//   #chain   replies @mention another member     #repeat   every reply is the same text
//   #slow    replies take ~5 s (stop / interject) #write    the writer edits team-fake.txt in the work folder
//   #perm    Claude (writer, 'ask') shows an approval card first and waits for it
import { randomUUID } from 'node:crypto'
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PermissionResult } from '@anthropic-ai/claude-agent-sdk'
import type { CcEngine, CcPermission } from '../../shared/ipc'
import { hubEvents } from '../events'
import { beginChanges } from './changes'
import * as rooms from './rooms'
import { emitRoom, endRun, flushDelta, logAdd, logEnd, newRun, persist, pushDelta, runs, send } from './runCore'
import { setTurnRunner } from './team'
import * as store from './teamStore'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const OTHER: Record<CcEngine, string> = { claude: '@codex', codex: '@claude', antigravity: '@claude' }

function reply(engine: CcEngine, teamId: string, prompt: string, author: boolean): { text: string; flags: Set<string> } {
  const msgs = store.listTeamMessages(teamId)
  const lastUser = [...msgs].reverse().find((m) => m.speaker === 'user')?.text ?? ''
  const flags = new Set((lastUser.match(/#[a-z]+/g) ?? []).map((f) => f.slice(1)))
  const news = (prompt.match(/^\[(사용자|Claude|Codex|Antigravity)\]/gm) ?? []).length
  const step = [...prompt.matchAll(/\(라운드 \d+\/\d+\)[^\n]*/g)].pop()?.[0] ?? ''
  if (flags.has('repeat')) return { text: '저는 같은 말을 되풀이합니다. 이 문장은 매번 똑같아요.', flags }
  const lines = [
    `가짜 ${engine} 답변이에요. 새 발언 ${news}개를 받았어요.`,
    step,
    `구분값 ${randomUUID()}`,
    prompt.includes('[AI 회의 안내]') ? '회의 안내를 받았어요.' : '회의 안내 없이 이어 가요.'
  ]
  if (flags.has('chain')) lines.push(`${OTHER[engine]} 이어서 의견 주세요.`)
  if (flags.has('approve') && !author) lines.push('[승인]')
  if (flags.has('agree')) lines.push('[끝]')
  return { text: lines.filter(Boolean).join('\n'), flags }
}

async function start(roomId: string, prompt: string, permission: CcPermission): Promise<{ ok: boolean; error?: string; runId?: string }> {
  if (runs.has(roomId)) return { ok: false, error: '아직 답변 중이에요.' }
  const room = rooms.getRoom(roomId)
  if (!room?.teamId) return { ok: false, error: '방을 찾을 수 없어요.' }
  const team = store.getTeam(room.teamId)
  const author = team?.mode === 'review' && team.members[0]?.engine === room.engine
  const run = newRun(roomId, room.engine, permission)
  runs.set(roomId, run)
  persist(roomId, 'user', prompt)
  rooms.touchRoom(roomId)
  run.startedAt = Date.now()
  send({ roomId, type: 'run-start', runId: run.runId, startedAt: run.startedAt })
  run.model = `fake-${room.engine}`
  logAdd(run, 'start', { status: 'running', target: run.model })
  hubEvents.emit('cc:run-start', { roomId, roomName: room.name, engine: room.engine })
  emitRoom(roomId)
  void (async () => {
    try {
      await beginChanges(run, room.cwd)
      logEnd(run, run.log[0], 'ok')
      if (!room.sessionId) rooms.setSessionId(roomId, `fake-${randomUUID()}`)
      const r = reply(room.engine, room.teamId!, prompt, author)
      if (r.flags.has('perm') && room.engine === 'claude' && permission === 'ask') {
        const requestId = randomUUID()
        const request = { requestId, toolName: 'Write', summary: 'team-fake.txt' }
        const le = logAdd(run, 'permission', { tool: 'Write', target: 'team-fake.txt', status: 'running' })
        if (le) run.permEntries.set(requestId, le)
        const answer = await new Promise<PermissionResult>((resolve) => {
          run.pending.set(requestId, { request, resolve })
          send({ roomId, type: 'permission', request })
          hubEvents.emit('cc:permission', { roomId, requestId, toolName: 'Write', summary: 'team-fake.txt' })
        })
        if (answer.behavior !== 'allow') r.text += '\n(승인 요청이 거절됐어요)'
      }
      if (r.flags.has('write') && permission !== 'read' && !run.stopping) {
        await appendFile(join(room.cwd, 'team-fake.txt'), `${room.engine} ${new Date().toISOString()}\n`, 'utf8')
      }
      const parts = r.text.match(/[\s\S]{1,12}/g) ?? []
      const wait = r.flags.has('slow') ? 5000 : 300
      for (const p of parts) {
        if (run.stopping) break
        pushDelta(run, p)
        await sleep(wait / parts.length)
      }
      flushDelta(run)
      run.live = ''
      if (run.stopping) persist(roomId, 'system', '중지했어요.')
      else {
        persist(roomId, 'assistant', r.text)
        run.ok = true
        run.tokensIn = prompt.length
        run.tokensOut = r.text.length
      }
    } catch (e) {
      run.ok = false
      run.error = String((e as Error)?.message ?? e)
      persist(roomId, 'error', run.error)
    } finally {
      await endRun(run)
    }
  })()
  return { ok: true, runId: run.runId }
}

export function installTeamFake(): void {
  setTurnRunner({
    start,
    stop: async (roomId) => {
      const run = runs.get(roomId)
      if (!run || run.stopping) return
      run.stopping = true
      for (const [id, p] of run.pending) {
        run.pending.delete(id)
        p.resolve({ behavior: 'deny', message: '중지' })
        send({ roomId, type: 'permission-resolved', requestId: id, decision: 'cancelled' })
        hubEvents.emit('cc:permission-resolved', { roomId, requestId: id })
      }
    }
  })
  console.log('[team] AIHUB_TEAM_FAKE=1: AI 회의 uses fake participants (dev test)')
}
