// [cc] "지난번 작업이 중간에 멈췄어요" strip above the chat: the room's last run was cut off because the app closed
// (quit, update, PC restart) or died. Main found it at app start (src/main/claudeCode/interrupted.ts) and wrote its
// progress log + changed files into the chat. Nothing continues by itself:
//   [이어서 하기]   cc:resumeInterrupted  - starts a run in the same conversation
//   [바뀐 파일 보기] scrolls to that run's "바뀐 파일" block (same list / revert buttons as any finished run)
//   [닫기]          cc:dismissInterrupted - only the strip goes away
import { useState } from 'react'
import { FileDiff, Play, TriangleAlert } from 'lucide-react'
import type { CcInterrupted } from '../../shared/ipc'
import { Ic } from './icons'
import { toolVerb } from './labels'

const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

const pad = (n: number): string => String(n).padStart(2, '0')
/** "14:05" today, "11/3 14:05" otherwise */
function when(t: number): string {
  const d = new Date(t)
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  return new Date().toDateString() === d.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}

/** "명령 실행: npm run build" */
function lastStep(last: CcInterrupted['last']): string {
  if (!last) return ''
  const label =
    last.kind === 'tool'
      ? toolVerb(last.tool)
      : last.kind === 'permission'
        ? `승인 기다림 (${toolVerb(last.tool)})`
        : last.kind === 'write'
          ? '답변 작성'
          : last.kind === 'think'
            ? '생각'
            : last.kind === 'compact'
              ? '대화 정리'
              : ''
  if (!label) return ''
  return last.target ? `${label}: ${last.target}` : label
}

interface Props {
  roomId: string
  info: CcInterrupted
  running: boolean
  /** number of messages restored on hold (shown as a hint; they are never sent by themselves) */
  held: number
  /** scroll the chat to the run's changed-files block; false = not on screen */
  onShowChanges: (runId: string) => boolean
}

export function InterruptedBanner({ roomId, info, running, held, onShowChanges }: Props): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const resume = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const r = await window.hub.invoke('cc:resumeInterrupted', { roomId })
      if (!r.ok) setError(r.error ?? '이어서 시작하지 못했어요.')
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const dismiss = (): void => {
    void window.hub.invoke('cc:dismissInterrupted', { roomId }).catch((e) => setError(errText(e)))
  }

  const c = info.changes
  const files = !info.ready
    ? '바뀐 파일 확인 중…'
    : !c
      ? ''
      : c.state === 'ok'
        ? c.total > 0
          ? `바뀐 파일 ${c.total}개`
          : '바뀐 파일 없음'
        : '바뀐 파일은 추적하지 못했어요'
  const step = lastStep(info.last)
  const sub = [
    `${when(info.at)}쯤 ${info.reason === 'quit' ? '앱을 끄면서' : '앱이 갑자기 꺼지면서'} 멈췄어요`,
    step && `마지막으로 하던 일: ${step}`,
    files
  ]
    .filter(Boolean)
    .join(' · ')
  const canShow = info.ready && !!c
  return (
    <div className="cc-cut" role="status">
      <span className="cc-cut-icon">
        <Ic icon={TriangleAlert} size="md" />
      </span>
      <span className="cc-cut-text">
        <b>지난번 작업이 중간에 멈췄어요.</b> 자동으로 이어서 하지 않아요.
        <small>
          {sub}
          {held > 0 && ` · 기다리던 메시지 ${held}개는 보내지 않고 아래에 그대로 뒀어요`}
        </small>
        {error && <em className="cc-cut-err"> {error}</em>}
      </span>
      <span className="cc-cut-btns">
        <button
          className="cx-btn primary"
          disabled={busy || running || !info.ready}
          title={
            running
              ? '지금 실행 중이에요. 끝난 뒤에 누를 수 있어요'
              : info.fresh
                ? '그때 보낸 요청이 시작도 못 하고 끊겼어요. 같은 요청을 다시 보내요'
                : '같은 대화에 이어서, 남은 일을 계속하라고 보내요'
          }
          onClick={() => void resume()}
        >
          <Ic icon={Play} />
          {busy ? '시작하는 중…' : '이어서 하기'}
        </button>
        <button
          className="cx-btn"
          disabled={!canShow}
          title={
            canShow
              ? '멈추기 전까지 바뀐 파일을 보여 줘요. 거기서 파일별로, 또는 한꺼번에 되돌릴 수 있어요'
              : '바뀐 파일을 확인하는 중이에요'
          }
          onClick={() => {
            if (!onShowChanges(info.runId)) setError('그 실행의 기록이 화면에 없어요. 대화를 위로 올려 찾아 주세요.')
            else setError('')
          }}
        >
          <Ic icon={FileDiff} />
          바뀐 파일 보기
        </button>
        <button className="cx-btn" title="이 안내만 닫아요. 진행 로그와 바뀐 파일은 대화에 그대로 남아요" onClick={dismiss}>
          닫기
        </button>
      </span>
    </div>
  )
}
