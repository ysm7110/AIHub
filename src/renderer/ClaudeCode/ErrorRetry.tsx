// [cc] Under an error message in the chat: a plain-Korean "원인 한 줄" (config/error-explain.default.json, pattern
// matching only: nothing is added when no pattern fits) and, under the newest error only, [다시 시도], which sends
// the request that failed once more as a normal message (cc:send). The button is not shown while a run works or for
// a limit error (./errorExplain.ts decides); attached files are not kept, so they are not sent again.
import { memo, useEffect, useState } from 'react'
import { Lightbulb, RotateCw, TriangleAlert } from 'lucide-react'
import type { CcErrorExplain, CcMessage } from '../../shared/ipc'
import { matchError, type RetryTarget } from './errorExplain'
import { Ic } from './icons'
import { MessageItem } from './Messages'
import { RecentUpdateHint } from './ToolUpdate'

const REFRESH_MS = 60_000
// main's own login notice (config/error-explain.default.json notices.loginLost: "로그인이 풀렸어요…") plus raw CLI words
const LOGIN_LOST =
  /로그인이 풀렸|refresh token|sign in again|not logged in|log ?in required|please log in|unauthori[sz]ed|authentication failed|token has expired/i
let cached: CcErrorExplain[] = []
let cachedAt = 0
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()

function load(): void {
  if (loading || (cachedAt && Date.now() - cachedAt < REFRESH_MS)) return
  loading = window.hub
    .invoke('cc:errorExplain')
    .then((list) => {
      cached = Array.isArray(list) ? list : []
    })
    .catch(() => undefined) // no entries: error messages simply get no extra line
    .finally(() => {
      cachedAt = Date.now()
      loading = null
      for (const l of listeners) l()
    })
}

/** The "원인 한 줄" entries (shared by every chat pane; read again now and then so a changed user file is seen). */
export function useErrorExplain(): CcErrorExplain[] {
  const [, bump] = useState(0)
  useEffect(() => {
    const l = (): void => bump((n) => n + 1)
    listeners.add(l)
    load()
    return () => {
      listeners.delete(l)
    }
  }, [])
  return cached
}

const snippet = (s: string): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > 80 ? `${t.slice(0, 79)}…` : t
}

interface Props {
  m: CcMessage
  entries: CcErrorExplain[]
  /** set on the one error message that offers [다시 시도] */
  retry?: RetryTarget
  running: boolean
  /** called right before the send (scroll to the bottom) */
  onSend: () => void
}

export const ErrorItem = memo(function ErrorItem({ m, entries, retry, running, onSend }: Props): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const cause = matchError(entries, m.text)
  const again = async (): Promise<void> => {
    if (!retry || busy || running) return
    setBusy(true)
    setError('')
    onSend()
    try {
      const r = await window.hub.invoke('cc:send', { roomId: m.roomId, text: retry.text })
      if (!r.ok) setError(r.error ?? '보내지 못했어요.')
    } catch (e) {
      setError(String((e as Error)?.message ?? e).replace(/^.*Error: /, ''))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="cc-err">
      <MessageItem m={m} />
      {cause && (
        <div className="cc-err-cause">
          <Ic icon={Lightbulb} className="lead" />
          <span>{cause}</span>
        </div>
      )}
      {/* newest error only: was this room's CLI updated shortly before? (AI 도구 자동 업데이트, ToolUpdate.tsx) */}
      {/* a lost login is never caused by the update: the cause line above already says how to log in again */}
      {retry && !LOGIN_LOST.test(m.text) && <RecentUpdateHint roomId={m.roomId} at={m.createdAt} />}
      {retry && !running && (
        <div className="cc-err-retry">
          {retry.changed && (
            <div className="cc-err-warn">
              <Ic icon={TriangleAlert} className="lead" />
              <span>파일이 일부 바뀌었을 수 있어요. 바뀐 파일을 먼저 확인해 보세요.</span>
            </div>
          )}
          <button
            className="cx-btn"
            disabled={busy}
            title={
              `방금 실패한 요청을 같은 글로 다시 보내요: "${snippet(retry.text)}"` +
              (retry.hadAttachments
                ? '\n그때 붙였던 첨부 파일은 다시 실리지 않아요. 필요하면 입력창에서 다시 붙여 보내 주세요.'
                : '')
            }
            onClick={() => void again()}
          >
            <Ic icon={RotateCw} />
            다시 시도
          </button>
          {retry.hadAttachments && <small>첨부 파일은 다시 실리지 않아요</small>}
          {error && <div className="cc-revert-err">{error}</div>}
        </div>
      )}
    </div>
  )
})
