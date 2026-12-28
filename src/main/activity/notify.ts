// [activity] Windows toast notifications: approval (with 허용/거절 buttons) and done (coalesced).
import { appendFileSync, existsSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app, Notification } from 'electron'
import iconPath from '../../../resources/icon.png?asset'

const DONE_COALESCE_MS = 30_000

/** Strong references so notifications are not garbage-collected while shown (events would be lost). */
const live = new Set<Notification>()
const approvals = new Map<string, Notification>()
/**
 * Approval requests still waiting, with what to do for each button. Kept until the request is answered
 * (closeApproval), NOT until the toast is closed: a toast that slid into the Action Center fires 'close',
 * but its buttons still work and then arrive only through Notification.handleActivation.
 */
const pending = new Map<string, { onDecision: (d: 'allow' | 'deny') => void; onClick: () => void }>()
let lastHandled = { at: 0, type: '' }
let onUnmatched: (() => void) | null = null
let onRepeatFail: ((roomId: string) => void) | null = null
/** Toast id (= Windows tag) of a repeat-failure toast: this prefix + the room id, nothing else. It comes back in the
 *  activation arguments, so a click still finds its room after the Notification object is gone. */
const REPEAT_FAIL_TAG = 'aihub-repeatfail-'
const REPEAT_FAIL_RE = /aihub-repeatfail-([A-Za-z0-9-]{1,64})(?![A-Za-z0-9-])/

// ---------- activation diagnostics (no room names, tool names or summaries: only type / button / result) ----------

const LOG_MAX = 100_000
function logActivation(line: string): void {
  try {
    const file = join(app.getPath('userData'), 'notify-activation.log')
    if (existsSync(file) && statSync(file).size > LOG_MAX) renameSync(file, `${file}.old`)
    appendFileSync(file, `${new Date().toISOString()} ${line}
`, 'utf8')
  } catch {
    /* diagnostics must never break notifications */
  }
}

function handleButton(requestId: string, idx: unknown, source: 'instance' | 'central'): string {
  const p = pending.get(requestId)
  if (!p) return 'not-found'
  if (idx === 0) p.onDecision('allow')
  else if (idx === 1) p.onDecision('deny')
  else return 'bad-index'
  lastHandled = { at: Date.now(), type: `action:${source}` }
  return 'handled'
}

/**
 * One central receiver for every toast click / button, also for toasts whose Notification object is gone
 * (Action Center, GC). Electron 45 documents this as the reliable path. Call once after app ready.
 */
export function initToastActivation(fallback: () => void, openRepeatFail: (roomId: string) => void): void {
  onUnmatched = fallback
  onRepeatFail = openRepeatFail
  if (process.platform !== 'win32' || typeof Notification.handleActivation !== 'function') return
  Notification.handleActivation((d) => {
    const type = String(d?.type ?? '')
    const idx = typeof d?.actionIndex === 'number' ? d.actionIndex : -1
    const argLen = typeof d?.arguments === 'string' ? d.arguments.length : 0
    // carries its own room: never goes on to the guessing below (opening the same room twice does no harm)
    const repeatRoom = typeof d?.arguments === 'string' ? REPEAT_FAIL_RE.exec(d.arguments)?.[1] : undefined
    if (repeatRoom) {
      if (type === 'click') onRepeatFail?.(repeatRoom)
      logActivation(`central type=${type} button=${idx} argLen=${argLen} result=repeat-fail-toast`)
      return
    }
    if (type !== 'action' && type !== 'click') {
      logActivation(`central type=${type} button=${idx} argLen=${argLen} result=ignored-type`)
      return
    }
    // Which request? Only an id found in the raw arguments identifies it. A button is NEVER applied to "the only
    // waiting request" by guesswork: an old toast left in the Action Center (answered in the app, or from an earlier
    // run) would then approve a different command than the one its text shows. The id is there because it is the
    // toast's own id (= Windows tag, see notifyApproval). Looked up before the "already handled" check below: that one
    // only knows the time, and would swallow a second toast answered right after the first.
    const ids = [...pending.keys()]
    const byArg = typeof d?.arguments === 'string' ? ids.filter((id) => d.arguments.includes(id)) : []
    const target = byArg.length === 1 ? byArg[0] : null
    if (target) {
      let result: string
      if (type === 'action') result = `request-found:${handleButton(target, idx, 'central')}`
      else {
        pending.get(target)?.onClick()
        result = 'request-found:click'
      }
      logActivation(`central type=${type} button=${idx} argLen=${argLen} pending=${ids.length} result=${result}`)
      return
    }
    // the instance event of a still-living toast may already have done the work
    if (Date.now() - lastHandled.at < 1500) {
      logActivation(`central type=${type} button=${idx} argLen=${argLen} result=already-handled-by-instance`)
      return
    }
    // Not identifiable here. A toast that is still alive gets its own instance event (which knows its request):
    // give that a moment, and only if it did not come, open the app at the waiting card so the user decides there.
    const at = Date.now()
    setTimeout(() => {
      const byInstance = lastHandled.at >= at - 1500
      if (!byInstance) onUnmatched?.()
      logActivation(
        `central type=${type} button=${idx} argLen=${argLen} pending=${ids.length} result=${byInstance ? 'handled-by-instance' : 'unidentified:opened-app'}`
      )
    }, 400)
  })
}
const lastDone = new Map<string, number>()

function keep(n: Notification, onGone?: () => void): void {
  live.add(n)
  const gone = (): void => {
    live.delete(n)
    onGone?.()
  }
  n.on('close', gone)
  n.on('failed', gone)
}

export interface ApprovalToast {
  requestId: string
  roomName: string
  toolName: string
  summary: string
  /** "조용한 시간": show the toast without the Windows sound */
  silent?: boolean
  onDecision: (d: 'allow' | 'deny') => void
  onClick: () => void
}

export function notifyApproval(a: ApprovalToast): void {
  if (!Notification.isSupported()) return
  closeApproval(a.requestId)
  const n = new Notification({
    id: a.requestId, // Windows tag: comes back in the activation arguments, so a button pressed in the Action Center finds its request
    title: `Claude Code 승인 필요 · ${a.roomName}`.slice(0, 120),
    body: `${a.toolName}: ${a.summary}`.slice(0, 250),
    icon: iconPath,
    timeoutType: 'never',
    silent: !!a.silent,
    actions: [
      { type: 'button', text: '허용' },
      { type: 'button', text: '거절' }
    ]
  })
  approvals.set(a.requestId, n)
  pending.set(a.requestId, { onDecision: a.onDecision, onClick: a.onClick })
  // `approvals` keeps the toast until the request is answered (not until 'close': that also fires when the toast
  // slides into the Action Center), so closeApproval() can still remove an answered toast from the Action Center.
  keep(n)
  n.on('failed', () => {
    if (approvals.get(a.requestId) === n) approvals.delete(a.requestId)
  })
  n.on('action', (e, legacyIndex) => {
    const idx = typeof e?.actionIndex === 'number' ? e.actionIndex : legacyIndex
    logActivation(`instance type=action button=${String(idx)} result=${handleButton(a.requestId, idx, 'instance')}`)
  })
  n.on('click', () => {
    lastHandled = { at: Date.now(), type: 'click' }
    logActivation(`instance type=click result=${pending.has(a.requestId) ? 'request-found' : 'not-found'}`)
    a.onClick()
  })
  n.show()
}

const ATTENTION = {
  question: { title: 'Claude 가 질문했어요', body: '질문에 답해 주세요. 눌러서 방으로 가기' },
  plan: { title: 'Claude 가 계획을 보여 줬어요', body: '계획을 확인해 주세요. 눌러서 방으로 가기' },
  external: { title: '외부 도구 승인을 기다려요', body: '방의 카드에서 확인해 주세요. 눌러서 방으로 가기' }
}

export interface AttentionToast {
  requestId: string
  roomName: string
  kind: 'question' | 'plan' | 'external'
  /** "조용한 시간": show the toast without the Windows sound */
  silent?: boolean
  onClick: () => void
}

/**
 * A question card / plan card / 외부 도구 card is waiting. No buttons (it can only be answered on the card in the room) and no
 * content: the toast says that Claude waits and leads to the room. It is not registered in `pending`, so no
 * button press can ever be routed to it; closeApproval() removes it once the card is answered.
 */
export function notifyAttention(a: AttentionToast): void {
  if (!Notification.isSupported()) return
  closeApproval(a.requestId)
  const n = new Notification({
    title: `${ATTENTION[a.kind].title} · ${a.roomName}`.slice(0, 120),
    body: ATTENTION[a.kind].body,
    icon: iconPath,
    timeoutType: 'never',
    silent: !!a.silent
  })
  approvals.set(a.requestId, n)
  keep(n)
  n.on('failed', () => {
    if (approvals.get(a.requestId) === n) approvals.delete(a.requestId)
  })
  n.on('click', () => {
    lastHandled = { at: Date.now(), type: 'click' }
    logActivation('instance type=click result=attention')
    a.onClick()
  })
  n.show()
}

/** The request was answered elsewhere: remove its toast. */
export function closeApproval(requestId: string): void {
  pending.delete(requestId)
  const n = approvals.get(requestId)
  if (!n) return
  approvals.delete(requestId)
  n.close()
}

/** title: full toast title (absent = "<label> 답변 완료"), e.g. "<회의> 회의 끝남" */
export function notifyDone(key: string, label: string, onClick: () => void, title?: string): void {
  if (!Notification.isSupported()) return
  const now = Date.now()
  if (now - (lastDone.get(key) ?? 0) < DONE_COALESCE_MS) return
  lastDone.set(key, now)
  const n = new Notification({ title: (title ?? `${label} 답변 완료`).slice(0, 120), body: '눌러서 바로 보기', icon: iconPath, silent: true })
  keep(n)
  n.on('click', () => {
    lastHandled = { at: Date.now(), type: 'click' }
    logActivation('instance type=click result=done-toast')
    onClick()
  })
  n.show()
}

/** One-time "looks stuck" toast (no sound, click opens the room). */
export function notifyStall(key: string, label: string, onClick: () => void): void {
  if (!Notification.isSupported()) return
  const n = new Notification({ title: `${label} 오래 멈춘 듯해요`.slice(0, 120), body: '한동안 새 움직임이 없어요. 눌러서 확인하기', icon: iconPath, silent: true })
  keep(n)
  n.on('click', () => {
    lastHandled = { at: Date.now(), type: 'click' }
    logActivation(`instance type=click result=stall-toast key=${key.split(':')[0]}`)
    onClick()
  })
  n.show()
}

/** "Same error again and again" toast, sent once per run (no sound, no command or error text, click opens the room). */
export function notifyRepeatFail(roomId: string, label: string, onClick: () => void): void {
  if (!Notification.isSupported()) return
  const n = new Notification({ id: `${REPEAT_FAIL_TAG}${roomId}`, title: `${label} 같은 오류를 되풀이해요`.slice(0, 120), body: '눌러서 확인하기', icon: iconPath, silent: true })
  keep(n)
  n.on('click', () => {
    lastHandled = { at: Date.now(), type: 'click' }
    logActivation('instance type=click result=repeat-fail-toast')
    onClick()
  })
  n.show()
}

export function closeAllToasts(): void {
  pending.clear()
  for (const n of new Set([...live, ...approvals.values()])) n.close()
  live.clear()
  approvals.clear()
}
