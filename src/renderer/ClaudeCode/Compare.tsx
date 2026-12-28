// [cc] 기능 A: compare send. CompareSetup = which engines (installed ones only), model / effort per engine, permission
// (default read; edit shows the "same folder" warning). CompareView = answers side by side (tabs when narrow), live,
// with tokens / time / changed files per engine and "이 방으로 가기". Both cover the app: useOverlay(true).
import { useEffect, useMemo, useState } from 'react'
import {
  ccEnginesOn,
  type CcCompareTarget,
  type CcEngine,
  type CcMessage,
  type CcPermission,
  type CcRoom,
  type CcRunLog
} from '../../shared/ipc'
import { useOverlay } from '../layout/overlay'
import { EFFORT_SHORT, ENGINE_NAME, ENGINE_SPEAKER, fmtClock, fmtDuration } from './labels'
import { FileText, Timer, TriangleAlert, Type, X } from 'lucide-react'
import { Ic } from './icons'
import { modelChip, modelIdName, useModelCatalogs } from './models'
import { MarkdownText } from './Messages'
import { modelInput, ModelFields, modelProblem, type ModelValue } from './ModelFields'
import { goToRoom } from './nav'
import { openRoom, refreshStatus, setCompare, setCompareOpen, useCc, type RoomChat } from './store'
import { fmtTok } from './usage'
import '../Settings/settings.css'

const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')
const valueOf = (r: CcRoom | undefined): ModelValue => ({
  model: r?.model ?? 'default',
  modelSlug: r?.modelSlug ?? '',
  effort: r?.effort ?? 'default'
})

// ---------- setup ----------

interface SetupProps {
  origin: CcRoom
  initialText: string
  onClose: () => void
  /** sent: the composer clears its text */
  onSent: () => void
}

export function CompareSetup({ origin, initialText, onClose, onSent }: SetupProps): React.JSX.Element {
  useOverlay(true)
  const cc = useCc()
  const linked = useMemo(
    () => (origin.compareGroupId ? cc.rooms.filter((r) => r.compareGroupId === origin.compareGroupId) : [origin]),
    [cc.rooms, origin]
  )
  const roomOf = (e: CcEngine): CcRoom | undefined => (e === origin.engine ? origin : linked.find((r) => r.engine === e))
  const [text, setText] = useState(initialText)
  // Antigravity is offered only while it is switched on in Settings
  const engines = ccEnginesOn(cc.agyEnabled)
  const [picked, setPicked] = useState<Set<CcEngine>>(() => new Set(engines))
  const [values, setValues] = useState<Record<CcEngine, ModelValue>>(() => ({
    claude: valueOf(roomOf('claude')),
    codex: valueOf(roomOf('codex')),
    antigravity: valueOf(roomOf('antigravity'))
  }))
  const [permission, setPermission] = useState<CcPermission>('read')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // installed engines only (asked again here: another tab may never have checked)
  useEffect(() => {
    for (const e of engines) if (!cc.status[e]) void refreshStatus(e).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cc.agyEnabled])
  const usable = (e: CcEngine): boolean => engines.includes(e) && !!cc.status[e]?.found
  const chosen = engines.filter((e) => picked.has(e) && usable(e))
  const problem = chosen.map((e) => modelProblem(e, values[e])).find(Boolean)

  useEffect(() => {
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])

  const toggle = (e: CcEngine): void =>
    setPicked((p) => {
      const n = new Set(p)
      if (n.has(e)) n.delete(e)
      else n.add(e)
      return n
    })

  const sendNow = async (): Promise<void> => {
    if (!text.trim() || !chosen.length || problem) return
    setBusy(true)
    setError('')
    try {
      const targets: CcCompareTarget[] = chosen.map((e) => ({ engine: e, ...modelInput(e, values[e]) }))
      const r = await window.hub.invoke('cc:compareSend', { roomId: origin.id, text: text.trim(), permission, targets })
      setCompare({ groupId: r.groupId, text: text.trim(), startedAt: Date.now(), columns: r.columns, targets })
      onSent()
      onClose()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="cx-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cx-modal cc-dialog cc-cmp-setup" role="dialog" aria-label="비교 보내기">
        <div className="cx-head">
          <h2>비교 보내기 · 같은 질문을 여러 AI에</h2>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc)" onClick={onClose}>
            <Ic icon={X} size="md" />
          </button>
        </div>
        <div className="cc-dialog-body">
          <label className="cc-field">
            <span>질문</span>
            <textarea
              className="cx-input cc-cmp-text"
              value={text}
              rows={4}
              placeholder="모든 AI에 보낼 질문"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter' && e.ctrlKey) {
                  e.preventDefault()
                  void sendNow()
                }
              }}
            />
          </label>
          <p className="cx-hint">작업 폴더: {origin.cwd} · 다른 AI는 이 폴더의 연결된 방(없으면 '비교' 섹션에 새로 만듦)을 써요.</p>

          <div className="cc-cmp-engines">
            {engines.map((e) => {
              const st = cc.status[e]
              const ok = usable(e)
              const on = ok && picked.has(e)
              return (
                <div key={e} className={`cc-cmp-eng${on ? ' on' : ''}${ok ? '' : ' off'}`}>
                  <label className="cc-cmp-eng-head">
                    <input type="checkbox" checked={on} disabled={!ok} onChange={() => toggle(e)} />
                    <b>
                      {ENGINE_SPEAKER[e].avatar} {ENGINE_NAME[e]}
                    </b>
                    {!st ? <small>확인 중…</small> : !ok ? <small>설치 안 됨</small> : roomOf(e) ? null : <small>새 방</small>}
                  </label>
                  {on && (
                    <ModelFields
                      engine={e}
                      value={values[e]}
                      onChange={(v) => setValues((all) => ({ ...all, [e]: v }))}
                      compact
                      idSuffix="-cmp"
                    />
                  )}
                </div>
              )
            })}
          </div>

          <div className="cc-field">
            <span>권한 (이번 비교 보내기에만 적용)</span>
            <label className={`cc-perm-opt${permission === 'read' ? ' on' : ''}`}>
              <input type="radio" name="cc-cmp-perm" checked={permission === 'read'} onChange={() => setPermission('read')} />
              <span>
                <b>읽기만 (추천)</b>
                <small>파일을 읽고 찾기만 해요. 여러 AI가 동시에 일해도 서로 부딪치지 않아요.</small>
              </span>
            </label>
            <label className={`cc-perm-opt${permission === 'edit' ? ' on' : ''}`}>
              <input type="radio" name="cc-cmp-perm" checked={permission === 'edit'} onChange={() => setPermission('edit')} />
              <span>
                <b>수정 허용</b>
                <small>각 AI가 작업 폴더의 파일을 고칠 수 있어요.</small>
              </span>
            </label>
            {permission === 'edit' && (
              <p className="cx-warn">
                <Ic icon={TriangleAlert} className="lead" />
                여러 AI 의 수정이 겹칠 수 있어요. 중요한 파일은 먼저 백업해 주세요.
              </p>
            )}
          </div>
          {problem && <p className="cx-warn">{problem}</p>}
          {error && <p className="cx-warn">{error}</p>}
        </div>
        <div className="cc-dialog-foot">
          <small className="cx-hint">Ctrl+Enter 로 보내기</small>
          <span style={{ flex: 1 }} />
          <button className="cx-btn" onClick={onClose}>
            취소
          </button>
          <button
            className="cx-btn primary"
            disabled={busy || !text.trim() || !chosen.length || !!problem}
            onClick={() => void sendNow()}
          >
            {chosen.length ? `${chosen.length}개 AI에 보내기` : 'AI를 골라 주세요'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ---------- result view ----------

interface RunView {
  running: boolean
  answer: CcMessage[]
  errors: CcMessage[]
  live: string
  log?: CcRunLog
  startedAt?: number
}

/** The compare run's part of a room chat: messages after its user message, up to its log. */
function runView(chat: RoomChat | undefined, runId: string | undefined, sentAt: number): RunView {
  const empty: RunView = { running: false, answer: [], errors: [], live: '' }
  if (!chat || !runId) return empty
  const msgs = chat.messages
  const li = msgs.findIndex((m) => m.role === 'log' && m.log?.runId === runId)
  const running = chat.running && chat.runId === runId
  const end = li >= 0 ? li : running ? msgs.length : -1
  if (end < 0) {
    // not loaded yet / older than the list: nothing to show
    return { ...empty, running }
  }
  let u = end - 1
  // messages sent during the run (midRun) belong to the same run
  while (u >= 0 && (msgs[u].role !== 'user' || msgs[u].midRun)) u--
  if (u >= 0 && msgs[u].createdAt < sentAt - 60_000 && li < 0) return { ...empty, running }
  const part = msgs.slice(u + 1, end)
  return {
    running,
    answer: part.filter((m) => m.role === 'assistant'),
    errors: part.filter((m) => m.role === 'error'),
    live: running ? chat.live : '',
    log: li >= 0 ? msgs[li].log : undefined,
    startedAt: running ? chat.runStartedAt : undefined
  }
}

function changesText(log?: CcRunLog): string {
  const c = log?.changes
  if (!c) return '—'
  if (c.state === 'ok') return `${c.total}개`
  return c.state === 'nogit' ? 'git 아님' : c.state === 'nogitbin' ? 'git 없음' : c.state === 'toobig' ? '폴더가 너무 큼' : '확인 실패'
}

export function CompareView(): React.JSX.Element | null {
  const cc = useCc()
  const cmp = cc.compare
  useOverlay(!!cmp && cc.compareOpen)
  useModelCatalogs(cmp ? cmp.columns.map((c) => c.engine) : [])
  const [tab, setTab] = useState(0)
  const [narrow, setNarrow] = useState(() => window.innerWidth < 900)
  const [, setNow] = useState(0)

  useEffect(() => {
    const r = (): void => setNarrow(window.innerWidth < 900)
    window.addEventListener('resize', r)
    return () => window.removeEventListener('resize', r)
  }, [])
  useEffect(() => {
    if (!cmp || !cc.compareOpen) return
    for (const c of cmp.columns) if (c.roomId) void openRoom(c.roomId).catch(() => undefined)
  }, [cmp, cc.compareOpen])
  useEffect(() => {
    if (!cmp || !cc.compareOpen) return
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setCompareOpen(false)
    }
    window.addEventListener('keydown', esc)
    return () => {
      window.clearInterval(t)
      window.removeEventListener('keydown', esc)
    }
  }, [cmp, cc.compareOpen])

  if (!cmp || !cc.compareOpen) return null
  const cols = cmp.columns
  const tabAt = Math.min(tab, cols.length - 1) // a column may have gone (its room went to 휴지통)
  const shown = narrow ? cols.filter((_, i) => i === tabAt) : cols

  const column = (c: (typeof cols)[number]): React.JSX.Element => {
    const room = cc.rooms.find((r) => r.id === c.roomId)
    const t = cmp.targets.find((x) => x.engine === c.engine)
    const v = runView(cc.chats[c.roomId], c.runId, cmp.startedAt)
    const status = !c.ok ? '실패' : v.running ? '답변 중' : v.log ? (v.log.outcome === 'ok' ? '완료' : v.log.outcome === 'stopped' ? '중지' : '오류') : '대기'
    const time = v.log ? fmtDuration(v.log.durationMs) : v.startedAt ? fmtClock(Date.now() - v.startedAt) : '—'
    const tok = v.log && (v.log.tokensIn !== undefined || v.log.tokensOut !== undefined)
      ? `입력 ${fmtTok(v.log.tokensIn ?? 0)} · 출력 ${fmtTok(v.log.tokensOut ?? 0)}`
      : '—'
    return (
      <div key={c.engine} className={`cc-cmp-col${!c.ok ? ' failed' : ''}`}>
        <div className="cc-cmp-col-head">
          <b>
            {ENGINE_SPEAKER[c.engine].avatar} {ENGINE_NAME[c.engine]}
          </b>
          {t && (
            <small title="이번 비교 보내기에서 고른 모델 · 추론 강도">
              {modelChip({ engine: c.engine, model: t.model, modelSlug: t.modelSlug ?? '' })} · 추론 {EFFORT_SHORT[t.effort]}
            </small>
          )}
          <span className={`cc-cmp-status s-${status}`}>{status}</span>
        </div>
        <div className="cc-cmp-stats">
          <span title="걸린 시간">
            <Ic icon={Timer} size="xs" />
            {time}
          </span>
          <span title="토큰">
            <Ic icon={Type} size="xs" />
            {tok}
          </span>
          <span title="바뀐 파일 수">
            <Ic icon={FileText} size="xs" />
            {changesText(v.log)}
          </span>
          {v.log && (v.log.model || v.log.effort) && (
            <span title={`실제로 실행한 모델 · 추론 강도 (진행 로그 기준)${v.log.model ? `\n${v.log.model}` : ''}`}>
              {[v.log.model && modelIdName(c.engine, v.log.model), v.log.effort && `추론 ${v.log.effort}`].filter(Boolean).join(' · ')}
            </span>
          )}
        </div>
        <div className="cc-cmp-body">
          {!c.ok && <div className="cc-msg cc-error">{c.error ?? '보내지 못했어요.'}</div>}
          {v.answer.map((m) => (
            <div key={m.id} className="cc-msg cc-assistant">
              <MarkdownText text={m.text} />
            </div>
          ))}
          {v.live && (
            <div className="cc-msg cc-assistant streaming">
              <MarkdownText text={v.live} streaming={v.running} />
            </div>
          )}
          {v.errors.map((m) => (
            <div key={m.id} className="cc-msg cc-error">
              {m.text}
            </div>
          ))}
          {c.ok && v.running && !v.live && !v.answer.length && <div className="cc-cmp-wait">생각하는 중…</div>}
        </div>
        <div className="cc-cmp-foot">
          <button
            className="cx-btn"
            disabled={!room}
            onClick={() => {
              if (!room) return
              setCompareOpen(false)
              goToRoom(room.id, room.engine)
            }}
          >
            이 방으로 가기
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="cx-backdrop" onMouseDown={(e) => e.target === e.currentTarget && setCompareOpen(false)}>
      <div className="cx-modal cc-cmp-view" role="dialog" aria-label="비교 결과">
        <div className="cx-head">
          <h2 title={cmp.text}>비교 결과 · {cmp.text.length > 60 ? `${cmp.text.slice(0, 60)}…` : cmp.text}</h2>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc) · 답변은 각 방에 계속 쌓여요" onClick={() => setCompareOpen(false)}>
            <Ic icon={X} size="md" />
          </button>
        </div>
        {narrow && cols.length > 1 && (
          <div className="cc-cmp-tabs" role="tablist">
            {cols.map((c, i) => (
              <button
                key={c.engine}
                role="tab"
                aria-selected={i === tabAt}
                className={`cc-cmp-tab${i === tabAt ? ' on' : ''}`}
                onClick={() => setTab(i)}
              >
                {ENGINE_SPEAKER[c.engine].avatar} {ENGINE_NAME[c.engine]}
              </button>
            ))}
          </div>
        )}
        <div className="cc-cmp-cols" style={{ gridTemplateColumns: `repeat(${shown.length}, minmax(0, 1fr))` }}>
          {shown.map(column)}
        </div>
      </div>
    </div>
  )
}

// ---------- one result window for the whole app ----------

/** Every Claude Code / Codex / Antigravity pane mounts a host; only the first one draws the window. */
let host: symbol | null = null
const hostListeners = new Set<() => void>()
const notifyHosts = (): void => hostListeners.forEach((l) => l())

export function CompareHost(): React.JSX.Element | null {
  const [me] = useState(() => Symbol('compare-host'))
  const [, force] = useState(0)
  useEffect(() => {
    const l = (): void => {
      if (!host) host = me
      force((n) => n + 1)
    }
    hostListeners.add(l)
    if (!host) {
      host = me
      notifyHosts()
    }
    return () => {
      hostListeners.delete(l)
      if (host === me) {
        host = null
        notifyHosts()
      }
    }
  }, [me])
  return host === me ? <CompareView /> : null
}
