// [cc] DEV TEST ONLY: fake SDK messages for things that cannot be caused on purpose (a usage limit, the CLI moving
// to another model). On only when the app is NOT packaged, AIHUB_CC_FAKE=1 and the test
// profile (AIHUB_PROFILE=test): the fake limit goes into the real limit display, so never with a person's own data. A person types
// one of these as the whole message in a Claude room:
//   #한도      a 'rejected' rate_limit_event (5-hour limit, resets in 90 min) and a failed result
//   #모델바뀜  model_refusal_fallback twice for the same model + once with scope 'local', then an answer
// No CLI is started, no tokens are spent, no tool runs and no file is written: the messages only go through the
// runner's own handleMessage (given as `feed`), so the chat and the limit line show what a real run would.
import { randomUUID } from 'node:crypto'
import { app } from 'electron'
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { endRun, logEnd, persist, type Run } from './runCore'

export type DevFakeKind = 'limit' | 'model'

const TAGS: Record<string, DevFakeKind> = { '#한도': 'limit', '#모델바뀜': 'model' }

/** Never in the installed app, whatever the environment says. */
export const devFakeOn = (): boolean =>
  !app.isPackaged && process.env.AIHUB_CC_FAKE === '1' && process.env.AIHUB_PROFILE === 'test'

/** Which fake this message asks for (the whole message must be the tag), or null = a normal run. */
export function devFakeKind(text: string): DevFakeKind | null {
  if (!devFakeOn()) return null
  const key = text.trim()
  return Object.hasOwn(TAGS, key) ? TAGS[key] : null
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const msg = (o: Record<string, unknown>): SDKMessage => ({ uuid: randomUUID(), session_id: '', ...o }) as unknown as SDKMessage

export async function driveFake(run: Run, kind: DevFakeKind, feed: (m: SDKMessage) => void): Promise<void> {
  try {
    if (!devFakeOn()) throw new Error('dev fake is off')
    logEnd(run, run.log[0]?.kind === 'start' ? run.log[0] : null, 'ok')
    await sleep(300)
    if (run.stopping) {
      persist(run.roomId, 'system', '중지했어요.')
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
