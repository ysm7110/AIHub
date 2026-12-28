// [cc] DEV TEST ONLY: fake SDK messages for things that cannot be caused on purpose (a usage limit, the CLI moving
// to another model). On only when the app is NOT packaged, AIHUB_CC_FAKE=1 and the test
// profile (AIHUB_PROFILE=test): the fake limit goes into the real limit display, so never with a person's own data. A person types
// one of these as the whole message in a Claude room (#되풀이 also in a Codex room):
//   #한도      a 'rejected' rate_limit_event (5-hour limit, resets in 90 min) and a failed result
//   #모델바뀜  model_refusal_fallback twice for the same model + once with scope 'local', then an answer
//   #되풀이    the same command fails 5 times with the same error (about 8 seconds), then an answer
// No CLI is started, no tokens are spent, no tool runs and no file is written: the messages only go through the
// runner's own handleMessage (given as `feed`), so the chat and the limit line show what a real run would.
import { randomUUID } from 'node:crypto'
import { app } from 'electron'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ThreadEvent } from '@openai/codex-sdk'
import { endRun, logEnd, persist, send, type Run } from './runCore'

export type DevFakeKind = 'limit' | 'model' | 'repeat'

const TAGS: Record<string, DevFakeKind> = { '#한도': 'limit', '#모델바뀜': 'model', '#되풀이': 'repeat' }

/** Never in the installed app, whatever the environment says. */
export const devFakeOn = (): boolean =>
  !app.isPackaged && process.env.AIHUB_CC_FAKE === '1' && process.env.AIHUB_PROFILE === 'test'

/** Which fake this message asks for (the whole message must be the tag), or null = a normal run. */
export function devFakeKind(text: string, codex = false): DevFakeKind | null {
  if (!devFakeOn()) return null
  const key = text.trim()
  const kind = Object.hasOwn(TAGS, key) ? TAGS[key] : null
  return codex && kind !== 'repeat' ? null : kind
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const msg = (o: Record<string, unknown>): SDKMessage => ({ uuid: randomUUID(), session_id: '', ...o }) as unknown as SDKMessage

const REPEAT_STEP_MS = 1500
const REPEAT_ANSWER = '개발용 가짜 답변이에요. (#되풀이: 같은 실패를 5번 흘려 넣었고, 3번째 뒤에 회색 줄이 한 번만 보여야 해요)'

/** The same failure 5 times; only the time in its text differs. false = stopped on the way. */
async function repeatFailures(run: Run, feed: (m: SDKMessage) => void, feedCodex: (ev: ThreadEvent) => void): Promise<boolean> {
  const command = 'npm run build'
  for (let i = 1; i <= 5; i++) {
    const id = `fake-${run.runId}-${i}`
    const error = `error CS0246: 개발용 가짜 오류예요 (#되풀이)\nTime Elapsed 00:00:0${i}.40`
    if (run.engine === 'codex') {
      const item = { id, type: 'command_execution' as const, command }
      feedCodex({ type: 'item.started', item: { ...item, aggregated_output: '', status: 'in_progress' } })
      await sleep(REPEAT_STEP_MS)
      if (run.stopping) return false
      feedCodex({ type: 'item.completed', item: { ...item, aggregated_output: error, exit_code: 1, status: 'failed' } })
    } else {
      const input = { command, description: `빌드 ${i}번째` }
      feed(msg({ type: 'assistant', parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input }] } }))
      await sleep(REPEAT_STEP_MS)
      if (run.stopping) return false
      const result = { type: 'tool_result', tool_use_id: id, is_error: true, content: `Exit code 1\n${error}` }
      feed(msg({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [result] } }))
    }
  }
  return true
}

export async function driveFake(
  run: Run,
  kind: DevFakeKind,
  feed: (m: SDKMessage) => void,
  feedCodex: (ev: ThreadEvent) => void
): Promise<void> {
  try {
    if (!devFakeOn()) throw new Error('dev fake is off')
    logEnd(run, run.log[0]?.kind === 'start' ? run.log[0] : null, 'ok')
    await sleep(300)
    if (run.stopping) {
      persist(run.roomId, 'system', '중지했어요.')
      return
    }
    if (kind === 'repeat') {
      if (!(await repeatFailures(run, feed, feedCodex))) {
        persist(run.roomId, 'system', '중지했어요.')
      } else if (run.engine === 'codex') {
        feedCodex({ type: 'item.completed', item: { id: `fake-${run.runId}`, type: 'agent_message', text: REPEAT_ANSWER } })
        run.ok = true
        send({ roomId: run.roomId, type: 'result', ok: true })
      } else {
        feed(msg({ type: 'assistant', parent_tool_use_id: null, message: { role: 'assistant', content: [{ type: 'text', text: REPEAT_ANSWER }] } }))
        feed(msg({ type: 'result', subtype: 'success', is_error: false, result: '' }))
      }
      return
    }
    if (kind === 'limit') {
      feed(
        msg({
          type: 'rate_limit_event',
          // SDKRateLimitInfo; resetsAt in epoch seconds
          rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: Math.floor((Date.now() + 90 * 60_000) / 1000) }
        })
      )
      feed(msg({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Claude usage limit reached. (개발용 가짜 입력 #한도)'] }))
      return
    }
    const from = run.model || 'claude-fable-5-2'
    const to = from === 'claude-fable-5-1' ? 'claude-sonnet-5' : 'claude-fable-5-1'
    const notice = (scope: 'session' | 'local', model: string): SDKMessage =>
      msg({
        type: 'system',
        subtype: 'model_refusal_fallback',
        trigger: 'refusal',
        direction: 'retry',
        scope,
        original_model: from,
        fallback_model: model,
        request_id: null
      })
    feed(notice('session', to))
    feed(notice('session', to)) // same model again in this run: no second line
    feed(notice('local', 'claude-haiku-5')) // a sub-agent's fallback: nothing is shown
    feed(
      msg({
        type: 'assistant',
        parent_tool_use_id: null,
        message: { role: 'assistant', content: [{ type: 'text', text: '개발용 가짜 답변이에요. (#모델바뀜: 알림을 3번 흘려 넣었고, 위에 한 줄만 보여야 해요)' }] }
      })
    )
    feed(msg({ type: 'result', subtype: 'success', is_error: false, result: '' }))
  } catch (e) {
    run.ok = false
    run.error = String((e as Error)?.message ?? e).slice(0, 500)
    persist(run.roomId, 'error', run.error)
  } finally {
    await endRun(run)
  }
}
