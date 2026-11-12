// [activity] Windows toast notifications: approval (with 허용/거절 buttons) and done (coalesced).
import { Notification } from 'electron'
import iconPath from '../../../resources/icon.png?asset'

const DONE_COALESCE_MS = 30_000

/** Strong references so notifications are not garbage-collected while shown (events would be lost). */
const live = new Set<Notification>()
const approvals = new Map<string, Notification>()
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
  onDecision: (d: 'allow' | 'deny') => void
  onClick: () => void
}

export function notifyApproval(a: ApprovalToast): void {
  if (!Notification.isSupported()) return
  closeApproval(a.requestId)
  const n = new Notification({
    title: `Claude Code 승인 필요 · ${a.roomName}`.slice(0, 120),
    body: `${a.toolName}: ${a.summary}`.slice(0, 250),
    icon: iconPath,
    timeoutType: 'never',
    actions: [
      { type: 'button', text: '허용' },
      { type: 'button', text: '거절' }
    ]
  })
  approvals.set(a.requestId, n)
  keep(n, () => {
    if (approvals.get(a.requestId) === n) approvals.delete(a.requestId)
  })
  n.on('action', (e, legacyIndex) => {
    const idx = typeof e?.actionIndex === 'number' ? e.actionIndex : legacyIndex
    if (idx === 0) a.onDecision('allow')
    else if (idx === 1) a.onDecision('deny')
  })
  n.on('click', () => a.onClick())
  n.show()
}

/** The request was answered elsewhere: remove its toast. */
export function closeApproval(requestId: string): void {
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
  n.on('click', () => onClick())
  n.show()
}

export function closeAllToasts(): void {
  for (const n of live) n.close()
  live.clear()
  approvals.clear()
}
