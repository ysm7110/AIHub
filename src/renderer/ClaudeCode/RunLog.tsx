// [cc] Progress log (진행 로그): live status line while a run works, and a folded timeline per turn.
import { memo, useEffect, useState } from 'react'
import type { CcLogEntry, CcPermissionRequest, CcRunLog } from '../../shared/ipc'
import { fmtAt, fmtClock, fmtDuration, toolDoing, toolVerb } from './labels'
import { Check, ChevronRight, Square, X } from 'lucide-react'
import { BoardSummary } from './Board'
import { Ic } from './icons'

/** Live view shows only the newest steps; the full list is in the folded log after the run. */
const LIVE_MAX = 8
const EDGE_KINDS = new Set(['start', 'done', 'error', 'stop'])
/** its result (how many tests passed) is what the person waits for: shown on the row also when all went well */
const TEST_TOOL = 'mcp__aihub-tools__test_start'

const stepCount = (entries: CcLogEntry[]): number => entries.filter((e) => !EDGE_KINDS.has(e.kind)).length

function entryLabel(e: CcLogEntry): { label: string; target?: string } {
  switch (e.kind) {
    case 'start':
      return { label: '시작', target: e.target }
    case 'think':
      return { label: '생각 중' }
    case 'write':
      return { label: '답변 작성' }
    case 'tool':
      return { label: toolVerb(e.tool), target: e.target }
    case 'permission':
      if (e.tool === 'AskUserQuestion') return { label: '질문 카드', target: e.target }
      if (e.tool === 'ExitPlanMode') return { label: '계획 카드' }
      return { label: `승인 요청: ${toolVerb(e.tool)}`, target: e.target }
    case 'compact':
      return { label: '대화 정리(압축)' }
    case 'input':
      return { label: '내 메시지 전달', target: e.target }
    case 'done':
      return { label: '완료' }
    case 'error':
      return { label: '오류' }
    case 'stop':
      return { label: '중지' }
    default:
      return { label: String(e.kind) }
  }
}

const ICON = { ok: Check, error: X } as const

const LogRow = memo(function LogRow({ e }: { e: CcLogEntry }): React.JSX.Element {
  const { label, target } = entryLabel(e)
  const status = e.status ?? 'ok'
  const end = EDGE_KINDS.has(e.kind)
  return (
    <div className={`cc-log-row ${status} k-${e.kind}`} title={e.result || undefined}>
      <span className="cc-log-at">{fmtAt(e.at)}</span>
      <span className="cc-log-icon">{status === 'running' ? <span className="cc-spin" /> : <Ic icon={ICON[status]} size="xs" />}</span>
      <span className="cc-log-label">{label}</span>
      {target && <span className="cc-log-target">{target}</span>}
      {e.result && (end || e.kind === 'permission' || e.kind === 'input' || status === 'error' || e.tool === TEST_TOOL) && (
        <span className="cc-log-result">{e.result}</span>
      )}
      {e.durationMs !== undefined && !end && <span className="cc-log-dur">{fmtDuration(e.durationMs)}</span>}
      {e.durationMs !== undefined && end && <span className="cc-log-dur">총 {fmtDuration(e.durationMs)}</span>}
    </div>
  )
})

/** Tool rows carry the tool result (tool lines are folded into the log), shown when the row is opened. */
function LogList({ entries }: { entries: CcLogEntry[] }): React.JSX.Element {
  return (
    <div className="cc-log-list">
      {entries.map((e) =>
        e.kind === 'tool' && e.result ? (
          <details key={e.id} className="cc-log-item">
            <summary>
              <LogRow e={e} />
            </summary>
            <div className="cc-log-detail">{e.result}</div>
          </details>
        ) : (
          <LogRow key={e.id} e={e} />
        )
      )}
    </div>
  )
}

/** Finished turn: folded "진행 로그 (n단계 · 12초)". */
export const RunLogBlock = memo(function RunLogBlock({ log }: { log: CcRunLog }): React.JSX.Element {
  const icon = log.outcome === 'ok' ? Check : log.outcome === 'stopped' ? Square : X
  return (
    <details className={`cc-log ${log.outcome}`}>
      <summary className="cc-log-head">
        <span className="cc-log-caret" aria-hidden>
          <Ic icon={ChevronRight} size="xs" />
        </span>
        <span>
          진행 로그 ({stepCount(log.entries)}단계 · {fmtDuration(log.durationMs)})
        </span>
        {log.interrupted && (
          <span
            className="cc-log-cut"
            title={
              log.interrupted === 'quit'
                ? '앱을 끄면서 이 실행이 중간에 멈췄어요. 그때까지 저장된 기록이에요.'
                : '앱이 갑자기 꺼지면서 이 실행이 중간에 멈췄어요. 마지막으로 저장된 기록까지만 보여요.'
            }
          >
            · 중간에 끊김
          </span>
        )}
        <span className="cc-log-outcome">
          <Ic icon={icon} size="xs" />
        </span>
      </summary>
      <LogList entries={log.entries} />
      {log.board && <BoardSummary board={log.board} />}
    </details>
  )
})

function currentStep(entries: CcLogEntry[], pending: CcPermissionRequest[], live: string): string {
  if (pending[0]?.kind === 'question') return '내 답을 기다리는 중 (위 질문 카드)'
  if (pending[0]?.kind === 'plan') return '계획 확인을 기다리는 중 (위 계획 카드)'
  if (pending.length) return `승인 기다리는 중: ${pending[0].toolName}`
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]
    if (e.status !== 'running') continue
    switch (e.kind) {
      case 'tool':
        return e.target ? `${toolDoing(e.tool)}: ${e.target}` : `${toolDoing(e.tool)}`
      case 'write':
        return '답변 쓰는 중'
      case 'think':
        return '생각하는 중'
      case 'compact':
        return '대화 정리하는 중'
      case 'permission':
        return `승인 기다리는 중: ${e.tool ?? ''}`
      case 'start':
        return '시작하는 중'
    }
  }
  return live ? '답변 쓰는 중' : '생각하는 중'
}

interface LiveProps {
  entries: CcLogEntry[]
  startedAt?: number
  pending: CcPermissionRequest[]
  live: string
}

/** While running: the newest steps + a ticking status line pinned under them. */
export function LiveRunLog({ entries, startedAt, pending, live }: LiveProps): React.JSX.Element {
  const [now, setNow] = useState(() => Date.now())
  const [open, setOpen] = useState(true)
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const elapsed = startedAt ? now - startedAt : 0
  const hidden = Math.max(0, entries.length - LIVE_MAX)
  const step = currentStep(entries, pending, live)
  return (
    <div className="cc-live" aria-live="polite">
      {open && entries.length > 0 && (
        <div className="cc-log live">
          {hidden > 0 && <div className="cc-log-more">… 앞의 {hidden}단계는 끝나면 진행 로그에서 볼 수 있어요</div>}
          <LogList entries={entries.slice(-LIVE_MAX)} />
        </div>
      )}
      <button
        className="cc-status"
        title={open ? '진행 로그 숨기기' : '진행 로그 보기'}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="cc-spin" />
        <span className="cc-status-time">{fmtClock(elapsed)}</span>
        <span className="cc-status-sep">·</span>
        <span className="cc-status-step">{step}</span>
        <span className="cc-status-toggle">{open ? '로그 접기' : '로그 보기'}</span>
      </button>
    </div>
  )
}
