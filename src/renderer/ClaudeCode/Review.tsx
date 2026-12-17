// [cc/review] 자동 교차 검토 on screen: the "검토 중" line with [중지], the review card in the chat ([반영해 줘] /
// [무시]), the room's own switch in the room dialog and the reviewer models (app settings). Main decides everything (src/main/claudeCode/review.ts); this side
// only ever sends ids.
import { useEffect, useRef, useState } from 'react'
import {
  CC_COLLAB_MODES,
  CC_REVIEW_FOCUS_MAX,
  type CcCollabMode,
  type CcQuotaNoteMode,
  type CcMessage,
  type CcModelInfo,
  type CcReviewLive,
  type CcReviewMode,
  type CcReviewSettings,
  type CcReviewSettingsPatch,
  type CcRoom
} from '../../shared/ipc'
import { Check, ChevronDown, ChevronRight, ScanSearch, Send, Square, X } from 'lucide-react'
import { Ic } from './icons'
import {
  COLLAB_DEV_LOWERED,
  COLLAB_DEV_NEEDS_EDIT,
  COLLAB_MODE_LABEL,
  COLLAB_ROOM_HELP,
  COLLAB_ROOM_PICK,
  COLLAB_ROOM_TITLE,
  collabRoomState,
  COLLAB_QUOTA_NOTE,
  QUOTA_MODE_LABEL,
  QUOTA_ROOM_HELP,
  QUOTA_ROOM_TITLE,
  REVIEW_ROOM_PICK,
  REVIEW_ROOM_TITLE,
  reviewModeLabel,
  reviewRoomHelp,
  reviewRoomState
} from './labels'
import { useModelCatalogs } from './models'
import { upsertRoom } from './store'

const NAME = { claude: 'Claude', codex: 'Codex' } as const

export function canRequestClaudeReview(room: CcRoom): boolean {
  return room.engine === 'codex' && !room.teamId && !room.compareGroupId
}

/** One request only. This does not change the room's automatic review or tool permissions. */
export function confirmClaudeReview(target: string): boolean {
  return window.confirm(
    'Claude Code에 이번 한 번만 검토를 요청할까요?\n\n' +
      'Claude는 다른 대화나 도구에 접근하지 않고, Codex는 이 방에서 읽기 전용으로 결과를 정리해요.\n' +
      '두 계정의 사용량이 소모돼요. 계정에서 유료 추가 사용을 켜 뒀다면 비용이 발생할 수 있어요.\n\n' +
      '공유할 내용은 ' + target + '입니다.'
  )
}

function fmtDur(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}초`
  const m = Math.floor(s / 60)
  return `${m}분${s % 60 ? ` ${s % 60}초` : ''}`
}

const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

/** "🔍 Codex 검토 중…" under the chat while a review runs (the room itself stays free to use). */
export function ReviewLiveLine({ roomId, live }: { roomId: string; live: CcReviewLive }): React.JSX.Element {
  const [now, setNow] = useState(Date.now())
  const [stopping, setStopping] = useState(false)
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  useEffect(() => setStopping(false), [live.runId])
  const stop = (): void => {
    setStopping(true)
    void window.hub.invoke('cc:reviewStop', { roomId }).catch(() => setStopping(false))
  }
  const plan = live.kind === 'plan'
  return (
    <div className={`cc-review-live${plan ? ' plan' : ''}`} role="status">
      <Ic icon={ScanSearch} className="lead" />
      <span>
        {plan
          ? `${NAME[live.reviewer]} 가 이 계획을 검토하는 중…`
          : `${NAME[live.reviewer]} 가 방금 작업(파일 ${live.files}개)을 검토하는 중…`}{' '}
        {fmtDur(now - live.startedAt)}
      </span>
      <small>{plan ? '기다리지 않고 바로 카드에 답해도 돼요.' : '검토 중에도 다음 메시지를 보낼 수 있어요.'}</small>
      <button className="cx-btn" disabled={stopping} onClick={stop} title={plan ? '이번 계획 검토를 멈춰요' : '이번 자동 검토를 멈춰요'}>
        <Ic icon={Square} size="xs" />
        {stopping ? '멈추는 중…' : '중지'}
      </button>
    </div>
  )
}

/**
 * 계획 검토 result inside the open plan card. [이 의견으로 고칠 점 보내기] asks main for the text and puts it into
 * the card's 고칠 점 box (onUse): the person reads / edits it and sends it with the card's own button.
 */
export function PlanReviewBox({ m, onUse }: { m: CcMessage; onUse: (text: string) => void }): React.JSX.Element | null {
  const r = m.review
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  if (!r) return null
  const who = NAME[r.reviewer]
  const use = async (): Promise<void> => {
    setBusy(true)
    setNote('')
    try {
      const res = await window.hub.invoke('cc:planReviewText', { roomId: m.roomId, messageId: m.id })
      if (res.ok && res.text) onUse(res.text)
      else setNote(res.error ?? '가져오지 못했어요.')
    } catch (e) {
      setNote(errText(e))
    } finally {
      setBusy(false)
    }
  }
  if (r.verdict === 'ok') {
    return (
      <div className="cc-plan-review ok" role="status">
        <Ic icon={Check} size="xs" className="lead" />
        {who} 계획 검토: 문제 없음 · {fmtDur(r.durationMs)}
        {r.items.length > 0 && (
          <button className="cc-review-link" onClick={() => setOpen((v) => !v)}>
            {open ? '접기' : `참고 ${r.items.length}개`}
          </button>
        )}
        {open && (
          <ul className="cc-review-items small">
            {r.items.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        )}
      </div>
    )
  }
  return (
    <div className="cc-plan-review" role="group" aria-label={`${who} 계획 검토 결과`}>
      <div className="cc-review-head">
        <Ic icon={ScanSearch} className="lead" />
        <b>
          {who} 계획 검토 · {r.verdict === 'issues' ? `확인 필요 ${r.items.length}건` : '검토 의견'}
        </b>
        <span className="cc-review-meta">{fmtDur(r.durationMs)}</span>
      </div>
      {r.verdict === 'issues' ? (
        <ul className="cc-review-items">
          {r.items.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      ) : (
        <div className={`cc-review-raw${open ? ' open' : ''}`}>{r.raw}</div>
      )}
      {r.verdict === 'raw' && (
        <button className="cc-review-link" onClick={() => setOpen((v) => !v)}>
          <Ic icon={open ? ChevronDown : ChevronRight} size="xs" />
          {open ? '접기' : '전체 보기'}
        </button>
      )}
      <div className="cc-review-actions">
        <button
          className="cx-btn"
          disabled={busy}
          title="검토 의견을 아래 '고칠 점' 칸에 채워 줘요. 고친 뒤 [계획 고쳐 달라고 보내기]를 누르면 보내져요"
          onClick={() => void use()}
        >
          <Ic icon={Send} size="xs" />
          이 의견으로 고칠 점 보내기
        </button>
      </div>
      {note && <div className="cc-review-note">{note}</div>}
    </div>
  )
}

/** A finished review (role 'system' message with review). "문제 없음" is a small line. */
export function ReviewCard({ m }: { m: CcMessage }): React.JSX.Element | null {
  const r = m.review
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  if (!r) return null
  const who = NAME[r.reviewer]
  if (r.kind === 'plan') {
    // record only: the plan card it belonged to was answered (its buttons lived inside that card)
    const title = r.verdict === 'ok' ? '문제 없음' : r.verdict === 'issues' ? `확인 필요 ${r.items.length}건` : '검토 의견'
    return (
      <div className="cc-msg cc-system cc-review-ok cc-review-plan" data-mid={m.id}>
        <Ic icon={r.verdict === 'ok' ? Check : ScanSearch} size="xs" className="lead" />
        {who} 계획 검토: {title} · {fmtDur(r.durationMs)}
        {(r.items.length > 0 || r.verdict === 'raw') && (
          <button className="cc-review-link" onClick={() => setOpen((v) => !v)}>
            {open ? '접기' : '보기'}
          </button>
        )}
        {open &&
          (r.verdict === 'raw' ? (
            <div className="cc-review-raw open">{r.raw}</div>
          ) : (
            <ul className="cc-review-items small">
              {r.items.map((x, i) => (
                <li key={i}>{x}</li>
              ))}
            </ul>
          ))}
      </div>
    )
  }
  const meta = `${fmtDur(r.durationMs)} · 파일 ${r.files}개`
  if (r.verdict === 'ok') {
    return (
      <div className="cc-msg cc-system cc-review-ok" data-mid={m.id} title={r.request ? `검토한 요청: ${r.request}` : undefined}>
        <Ic icon={Check} size="xs" className="lead" />
        {who} 검토: 문제 없음 · {meta}
        {r.items.length > 0 && (
          <button className="cc-review-link" onClick={() => setOpen((v) => !v)}>
            {open ? '접기' : `참고 ${r.items.length}개`}
          </button>
        )}
        {open && (
          <ul className="cc-review-items small">
            {r.items.map((x, i) => (
              <li key={i}>{x}</li>
            ))}
          </ul>
        )}
      </div>
    )
  }
  const apply = async (): Promise<void> => {
    setBusy(true)
    setNote('')
    try {
      const res = await window.hub.invoke('cc:reviewApply', { roomId: m.roomId, messageId: m.id })
      if (!res.ok) setNote(res.error ?? '보내지 못했어요.')
      else if (res.how === 'queued') setNote('지금 작업이 끝나면 이어서 보낼게요.')
    } catch (e) {
      setNote(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const dismiss = (): void => {
    void window.hub.invoke('cc:reviewDismiss', { roomId: m.roomId, messageId: m.id }).catch((e) => setNote(errText(e)))
  }
  const title = r.verdict === 'issues' ? `확인 필요 ${r.items.length}건` : '검토 의견'
  const shownItems = open ? r.items : r.items.slice(0, 3)
  return (
    <div className={`cc-review-card${r.state ? ` ${r.state}` : ''}`} data-mid={m.id} role="group" aria-label={`${who} 검토 결과`}>
      <div className="cc-review-head">
        <Ic icon={ScanSearch} className="lead" />
        <b>
          {who} 검토 · {title}
        </b>
        <span className="cc-review-meta">{meta}</span>
      </div>
      {r.request && <div className="cc-review-req">검토한 요청: {r.request}</div>}
      {r.verdict === 'issues' ? (
        <ul className="cc-review-items">
          {shownItems.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      ) : (
        <div className={`cc-review-raw${open ? ' open' : ''}`}>{r.raw}</div>
      )}
      {(r.verdict === 'raw' || r.items.length > 3 || (r.raw && r.verdict === 'issues')) && (
        <button className="cc-review-link" onClick={() => setOpen((v) => !v)}>
          <Ic icon={open ? ChevronDown : ChevronRight} size="xs" />
          {open ? '접기' : r.verdict === 'raw' ? '전체 보기' : '펼치기'}
        </button>
      )}
      {open && r.verdict === 'issues' && r.raw && (
        <details className="cc-review-orig">
          <summary>검토자가 쓴 원문</summary>
          <div className="cc-review-raw open">{r.raw}</div>
        </details>
      )}
      {r.state === 'applied' ? (
        <div className="cc-review-state">반영해 달라고 보냈어요.</div>
      ) : r.state === 'dismissed' ? (
        <div className="cc-review-state">무시했어요.</div>
      ) : (
        <div className="cc-review-actions">
          <button
            className="cx-btn primary"
            disabled={busy}
            title="이 검토 내용을 담은 메시지를 이 방에 보내서 고치게 해요 (작업 중이면 끝난 뒤에 보내요)"
            onClick={() => void apply()}
          >
            <Ic icon={Send} size="xs" />
            반영해 줘
          </button>
          <button className="cx-btn" disabled={busy} onClick={dismiss}>
            <Ic icon={X} size="xs" />
            무시
          </button>
        </div>
      )}
      {note && <div className="cc-review-note">{note}</div>}
    </div>
  )
}

const MODES: CcReviewMode[] = ['auto', 'on', 'off']

/** Room dialog: this room's override of the app-wide default (앱 설정 > 일반 > 방 공통 설정). Saved at once.
 *  reread changes when the app settings were closed: the default may have changed there. */
export function ReviewRoomOption({ room, reread }: { room: CcRoom; reread: number }): React.JSX.Element | null {
  const [s, setS] = useState<CcReviewSettings | null>(null)
  const [mode, setMode] = useState<CcReviewMode>(room.reviewMode ?? 'auto')
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    void window.hub.invoke('cc:reviewSettings').then((v) => alive && setS(v), () => undefined)
    return () => {
      alive = false
    }
  }, [reread])
  useEffect(() => setMode(room.reviewMode ?? 'auto'), [room.reviewMode])
  if (room.engine !== 'claude' && room.engine !== 'codex') return null
  const saveMode = (v: CcReviewMode): void => {
    setError('')
    setMode(v)
    window.hub.invoke('cc:setReviewMode', { roomId: room.id, mode: v }).then(upsertRoom, (e) => {
      setError(errText(e))
      setMode(room.reviewMode ?? 'auto')
    })
  }
  const effective = mode === 'on' || (mode === 'auto' && !!s?.enabled)
  // 계획 검토 exists in Claude rooms only (the plan card); same rule as main's planSkipReason
  const plan = room.engine === 'claude' ? mode === 'on' || (mode === 'auto' && !!s?.enabled && !!s?.planReview) : undefined
  return (
    <div className="cc-field cc-review-opts">
      <span>{REVIEW_ROOM_TITLE}</span>
      <small className="cx-hint">{reviewRoomHelp(room.engine === 'claude' ? 'Codex' : 'Claude')}</small>
      <label className="cc-review-mode">
        {REVIEW_ROOM_PICK}
        <select className="cx-select" value={mode} onChange={(e) => saveMode(e.target.value as CcReviewMode)}>
          {MODES.map((k) => (
            <option key={k} value={k}>
              {reviewModeLabel(k, s?.enabled)}
            </option>
          ))}
        </select>
        {s && <small>{reviewRoomState(effective, plan, s.timeoutMin)}</small>}
      </label>
      {error && <p className="cx-warn">{error}</p>}
    </div>
  )
}

/** Room dialog, Codex rooms only: may Codex call Claude by itself in this room (끔 / 검토만 / 개발 맡기기).
 *  Saved at once. room = the room as the store has it (its saved permission decides whether 개발 맡기기 can be
 *  picked; main checks the same and lowers dev to review while the room is read-only). */
export function CollabRoomOption({ room }: { room: CcRoom }): React.JSX.Element | null {
  const saved: CcCollabMode = room.collab === 'review' || room.collab === 'dev' ? room.collab : 'off'
  const [mode, setMode] = useState<CcCollabMode>(saved)
  const [error, setError] = useState('')
  useEffect(() => setMode(saved), [saved])
  if (room.engine !== 'codex') return null
  const canDev = room.permission === 'edit'
  const saveMode = (v: CcCollabMode): void => {
    setError('')
    setMode(v)
    window.hub.invoke('cc:setCollab', { roomId: room.id, mode: v }).then(upsertRoom, (e) => {
      setError(errText(e))
      setMode(saved)
    })
  }
  // 개발 맡기기 was picked, then the room went back to read-only: it runs as 검토만
  const lowered = mode === 'dev' && !canDev
  return (
    <div className="cc-field cc-review-opts">
      <span>{COLLAB_ROOM_TITLE}</span>
      <small className="cx-hint">
        {COLLAB_ROOM_HELP} {COLLAB_QUOTA_NOTE}
      </small>
      <label className="cc-review-mode">
        {COLLAB_ROOM_PICK}
        <select className="cx-select" value={mode} onChange={(e) => saveMode(e.target.value as CcCollabMode)}>
          {CC_COLLAB_MODES.map((k) => (
            <option key={k} value={k} disabled={k === 'dev' && !canDev}>
              {COLLAB_MODE_LABEL[k]}
            </option>
          ))}
        </select>
        <small>{lowered ? COLLAB_DEV_LOWERED : collabRoomState(mode)}</small>
      </label>
      {!canDev && !lowered && <small className="cx-hint">{COLLAB_DEV_NEEDS_EDIT}</small>}
      {error && <p className="cx-warn">{error}</p>}
    </div>
  )
}

/** Room dialog, Claude Code rooms only: tell Claude what is left of both subscriptions with every message. Saved at once. */
export function QuotaNoteOption({ room }: { room: CcRoom }): React.JSX.Element | null {
  const saved: CcQuotaNoteMode = room.collab === 'on' ? 'on' : 'off'
  const [mode, setMode] = useState<CcQuotaNoteMode>(saved)
  const [error, setError] = useState('')
  useEffect(() => setMode(saved), [saved])
  if (room.engine !== 'claude') return null
  const saveMode = (v: CcQuotaNoteMode): void => {
    setError('')
    setMode(v)
    window.hub.invoke('cc:setCollab', { roomId: room.id, mode: v }).then(upsertRoom, (e) => {
      setError(errText(e))
      setMode(saved)
    })
  }
  return (
    <div className="cc-field cc-review-opts">
      <span>{QUOTA_ROOM_TITLE}</span>
      <small className="cx-hint">{QUOTA_ROOM_HELP}</small>
      <label className="cc-review-mode">
        {COLLAB_ROOM_PICK}
        <select className="cx-select" value={mode} onChange={(e) => saveMode(e.target.value as CcQuotaNoteMode)}>
          <option value="off">{QUOTA_MODE_LABEL.off}</option>
          <option value="on">{QUOTA_MODE_LABEL.on}</option>
        </select>
      </label>
      {error && <p className="cx-warn">{error}</p>}
    </div>
  )
}

/** Pickable reviewer models of one engine (the CLI's own default row = ''). */
const modelRows = (list: CcModelInfo[] | undefined, engine: 'claude' | 'codex'): { value: string; name: string }[] =>
  (list ?? [])
    .filter((m) => !(engine === 'claude' && m.value === 'default'))
    .map((m) => ({ value: m.value, name: m.name || m.value }))

const EFFORT_LABEL: Record<string, string> = {
  minimal: '최소',
  low: '낮음 (빠름·절약)',
  medium: '보통',
  high: '높음',
  xhigh: '아주 높음',
  max: '최대'
}

/** 검토자 모델·추론 강도·검토 기준 (shared by every room; saved to review.user.json at once). Shown in the app
 *  settings (CommonSettings.tsx). */
export function ReviewModels({
  s,
  save
}: {
  s: CcReviewSettings
  /** resolves to false when the save failed (the caller shows why) */
  save: (p: CcReviewSettingsPatch) => Promise<boolean>
}): React.JSX.Element {
  const cats = useModelCatalogs(['claude', 'codex'])
  // 검토 기준 글: what is being typed (draft) is kept apart from what main last said is saved (s.focus). An answer
  // from main replaces the draft only when the box is not being used and held nothing unsaved.
  const [draft, setDraft] = useState(s.focus)
  const box = useRef({ draft, saved: s.focus, save, editing: false, sent: null as string | null, gone: false })
  box.current.draft = draft
  box.current.save = save
  useEffect(() => {
    const b = box.current
    if (!b.editing && b.draft.trim() === b.saved) setDraft(s.focus)
    b.saved = s.focus
  }, [s.focus])
  // the one place the text is sent from (leaving the box, and this going away: closing the window with Esc does
  // not leave the box). Not sent again while the same text is on its way or was the last one sent.
  const flush = useRef((): void => {
    const b = box.current
    const text = b.draft
    if (text.trim() === b.saved || text === b.sent) return
    b.sent = text
    void b.save({ focus: text }).then((ok) => {
      if (ok) return
      if (b.sent === text) b.sent = null // may be tried again
      if (b.gone) console.warn('[review] 검토 기준 글을 저장하지 못했어요 (창이 이미 닫혔어요)')
    })
  }).current
  useEffect(() => {
    box.current.gone = false
    return () => {
      box.current.gone = true
      flush()
    }
  }, [flush])
  const claudeRows = modelRows(cats.claude?.models, 'claude')
  const codexRows = modelRows(cats.codex?.models, 'codex')
  // a saved model the list does not show (yet): keep it pickable
  if (s.claudeModel && !claudeRows.some((r) => r.value === s.claudeModel)) claudeRows.push({ value: s.claudeModel, name: s.claudeModel })
  if (s.codexModel && !codexRows.some((r) => r.value === s.codexModel)) codexRows.push({ value: s.codexModel, name: s.codexModel })
  // efforts the chosen model really accepts. Unknown model / list not loaded: offer none (only "모델 기본"), but
  // keep showing a value that is already saved so the screen never hides what will be used.
  const infoOf = (value: string): CcModelInfo | undefined =>
    value ? cats.codex?.models.find((m) => m.value === value) : cats.codex?.models.find((m) => m.isDefault)
  // The separate review runner has no persistent mode.
  const effortsOf = (value: string): string[] => infoOf(value)?.efforts.filter((e) => e !== 'persistent') ?? []
  const codexInfo = infoOf(s.codexModel)
  const known = effortsOf(s.codexModel)
  const efforts = s.codexEffort && !known.includes(s.codexEffort) ? [...known, s.codexEffort] : known
  const effortBad = !!s.codexEffort && !known.includes(s.codexEffort)
  // changing the model drops an effort the new model does not accept (it would make the review fail)
  const pickCodexModel = (value: string): void =>
    void save(s.codexEffort && !effortsOf(value).includes(s.codexEffort) ? { codexModel: value, codexEffort: '' } : { codexModel: value })
  return (
    <div className="cc-review-models">
      <label className="cc-review-mode">
        Codex 가 검토할 때 (Claude 방):
        <select className="cx-select" value={s.codexModel} onChange={(e) => pickCodexModel(e.target.value)}>
          <option value="">Codex 기본 모델</option>
          {codexRows.map((r) => (
            <option key={r.value} value={r.value}>
              {r.name}
            </option>
          ))}
        </select>
        <select
          className="cx-select"
          value={s.codexEffort}
          onChange={(e) => void save({ codexEffort: e.target.value })}
          title="추론 강도: 높을수록 꼼꼼하지만 느리고 사용량을 더 써요"
        >
          <option value="">추론 강도: 모델 기본{codexInfo?.defaultEffort ? ` (${EFFORT_LABEL[codexInfo.defaultEffort] ?? codexInfo.defaultEffort})` : ''}</option>
          {efforts.map((k) => (
            <option key={k} value={k}>
              추론 강도: {EFFORT_LABEL[k] ?? k}
              {effortBad && k === s.codexEffort ? ' (이 모델에서 확인 안 됨)' : ''}
            </option>
          ))}
        </select>
        {effortBad && (
          <small className="cx-warn">
            이 추론 강도는 고른 모델이 지원하는지 확인되지 않았어요. 검토가 실패하면 "모델 기본"으로 바꿔 주세요.
          </small>
        )}
      </label>
      <label className="cc-review-mode">
        Claude 가 검토할 때 (Codex 방):
        <select className="cx-select" value={s.claudeModel} onChange={(e) => void save({ claudeModel: e.target.value })}>
          <option value="">Claude 기본 모델</option>
          {claudeRows.map((r) => (
            <option key={r.value} value={r.value}>
              {r.name}
            </option>
          ))}
        </select>
      </label>
      <label className="cc-review-focus">
        특히 봐 줬으면 하는 것 (선택):
        <textarea
          className="cx-input"
          rows={2}
          maxLength={CC_REVIEW_FOCUS_MAX}
          value={draft}
          placeholder="예: 보안 문제와 Unity 씬 파일을 실수로 지운 곳이 없는지 꼭 봐줘"
          onChange={(e) => setDraft(e.target.value)}
          onFocus={() => {
            box.current.editing = true
          }}
          onBlur={() => {
            box.current.editing = false
            flush()
          }}
        />
        <small>칸을 벗어나거나 창을 닫으면 저장돼요. 비우면 기본 검토 기준만 써요.</small>
      </label>
    </div>
  )
}
