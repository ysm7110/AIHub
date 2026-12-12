// [usage] 한도 안내: the ONE line above the chat input about usage limits. It only SUGGESTS (never switches a model or
// hands the chat over by itself). Two parts share the line and its [닫기]:
//  A) 한도 도우미 (can be switched off: advisor.ts useAdvisorPrefs)
//  - near the cap (>= settings usage.alertPct, or the forecast says < 30 min left): lighter model / lower effort / close
//  - cap reached: "초기화 뒤에 보내기" schedules the typed text as a one-time run at reset + 2 min (existing schedules)
//    Dismissed per room, per window, per reset period, per level (localStorage). Forecast numbers are estimates.
//  B) "다른 AI로 넘기기" (Handoff.tsx useHandoffOffer: not running, limit % reached or the last run ended with a limit
//     error, another AI is installed). Works with the 한도 도우미 switched off too: then the line is only this offer.
//     Dismissed per room until the fullest window resets.
// [닫기] writes BOTH memories, so neither part brings the line back for what was just closed. While part A shows
// the line, the handoff button is in it whenever it applies (also when B alone was closed earlier).
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { ccCompareVersion, ccModelFields, ccModelValue, ccParseModelId } from '../../shared/ccModels'
import type { CcEffort, CcEngine, CcMessage, CcModelInfo, CcRoom, LimitWindow } from '../../shared/ipc'
import { useLimits } from '../StatusBar'
import { clock, fmtSpan, useAdvisorPrefs } from './advisor'
import { startHandoff, useHandoffOffer } from './Handoff'
import { Ic } from './icons'
import {
  HANDOFF_BTN_TIP,
  HANDOFF_BUSY,
  HANDOFF_CLOSE_TIP,
  HANDOFF_ERROR_TEXT,
  HANDOFF_FAIL,
  HANDOFF_PICK,
  handoffAsk,
  handoffBtn,
  handoffLimitText
} from './labels'
import { useAlertPct } from './LimitsSection'
import { modelDisplay, useModelCatalogs } from './models'

const SOON_MS = 30 * 60_000
const AFTER_RESET_MS = 2 * 60_000
const HIGH_EFFORTS: CcEffort[] = ['high', 'xhigh', 'max', 'ultra']
const LIGHT_RE = /mini|nano|lite|spark|small/i

type Fields = ReturnType<typeof ccModelFields>
interface Undo extends Fields {
  effort: CcEffort
  /** catalog value that was switched to (undo is offered only while the room still has it) */
  toValue: string
}
/** room id -> how to go back (kept while the app runs) */
const undoOf = new Map<string, Undo>()

const keyOf = (roomId: string, w: LimitWindow, level: string): string =>
  `aihub.adv.${roomId}.${w.key}.${Math.round((w.resetsAt ?? 0) / 3_600_000)}.${level}`
const isDismissed = (k: string): boolean => {
  try {
    return localStorage.getItem(k) === '1'
  } catch {
    return false
  }
}

const isFull = (w: LimitWindow): boolean => w.usedPct >= 99.5

/** Is this window one the room's model is subject to? (model-scoped weekly windows only for that model family) */
function relevant(w: LimitWindow, family: string): boolean {
  if (w.key === 'seven_day_opus') return family === 'opus'
  if (w.key === 'seven_day_sonnet') return family === 'sonnet'
  if (w.key.startsWith('model:')) return !!family && w.key.toLowerCase().includes(family)
  return true
}

const modelOf = (m: CcModelInfo): string => m.id || m.value

/** Cheapest sensible step down from the current model, or null (unsure -> no button). */
function lighterModel(room: CcRoom, models: CcModelInfo[], family: string): CcModelInfo | null {
  const cur = ccModelValue(room)
  const shown = modelDisplay(room)
  const usable = models.filter((m) => m.value !== 'default' && m.value !== cur && (!shown.id || modelOf(m) !== shown.id))
  if (room.engine === 'claude') {
    if (!family || family === 'haiku') return null
    const target = family === 'sonnet' ? 'haiku' : 'sonnet'
    const list = usable
      .filter((m) => (m.family ?? ccParseModelId(m.id)?.family) === target)
      .sort((a, b) => ccCompareVersion(b.version, a.version))
    return list[0] ?? null
  }
  // Codex: only an explicit "mini"-like model, and only when the current one is not already one
  if (LIGHT_RE.test(`${shown.id} ${shown.name} ${cur}`)) return null
  return usable.find((m) => LIGHT_RE.test(`${m.id} ${m.name} ${m.value}`)) ?? null
}

const errMsg = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

interface Props {
  room: CcRoom
  /** the draft text (for 초기화 뒤에 보내기) */
  text: string
  /** attachments in the draft are not carried into a schedule */
  hasAttach: boolean
  /** the draft was handed to a schedule: clear the input */
  onScheduled: () => void
  /** for "다른 AI로 넘기기": the room's messages (limit error at the end?) and whether a run is going */
  messages: CcMessage[]
  running: boolean
}

/** The window this banner is about: full (cap reached) first, then near the cap (>= alertPct or soon used up). */
function limitPick(
  windows: LimitWindow[] | undefined,
  family: string,
  alertPct: number,
  now: number
): { w: LimitWindow; level: 'full' | 'warn' } | null {
  if (!windows) return null
  const live = windows.filter((w) => (w.resetsAt === null || w.resetsAt > now) && relevant(w, family))
  const full = live.filter(isFull)
  if (full.length) {
    const w = full.reduce((a, b) => ((b.resetsAt ?? 0) > (a.resetsAt ?? 0) ? b : a))
    return { w, level: 'full' }
  }
  const soon = (w: LimitWindow): boolean => w.confidence === 'ok' && !!w.exhaustAt && w.exhaustAt > now && w.exhaustAt - now <= SOON_MS
  const warn = live.filter((w) => w.usedPct >= alertPct || soon(w))
  if (!warn.length) return null
  const w = warn.find((x) => x.key === 'five_hour') ?? warn.reduce((a, b) => (b.usedPct > a.usedPct ? b : a))
  return { w, level: 'warn' }
}

/** 캐시 만료 전 안내: is this room's usage near / at the cap right now (same rule as the banner, also when the
 *  banner was dismissed or switched off)? Re-checked every 30 s. */
export function useLimitTight(room: CcRoom): boolean {
  const limits = useLimits()
  const alertPct = useAlertPct()
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(t)
  }, [])
  const shown = modelDisplay(room)
  const family = shown.entry?.family ?? ccParseModelId(shown.id)?.family ?? ''
  if (room.engine === 'antigravity') return false
  return !!limitPick(limits[room.engine]?.windows, family, alertPct, now)
}

/** Does the 한도 도우미 line offer [추론 낮추기] for this room? */
function canLowerEffort(room: CcRoom, entry: CcModelInfo | undefined): boolean {
  return HIGH_EFFORTS.includes(room.effort) && (!entry || !entry.efforts.length || entry.efforts.includes('medium'))
}

/** 모델 제안 (Composer): is the 한도 도우미 line (part A) up for this room right now AND does it already offer a
 *  lighter setting ([가벼운 모델로 바꾸기] / [추론 낮추기])? Then the 모델 제안 would be a second, different advice.
 *  A line with only the numbers does not count. Returned as a function so the answer is fresh when asked (closing
 *  the line is kept in localStorage). */
export function useLimitLineAdvises(room: CcRoom): (models: CcModelInfo[] | undefined) => boolean {
  const limits = useLimits()
  const adv = useAdvisorPrefs()
  const alertPct = useAlertPct()
  const shown = modelDisplay(room)
  const family = shown.entry?.family ?? ccParseModelId(shown.id)?.family ?? ''
  return (models) => {
    if (!adv.enabled || room.engine === 'antigravity') return false
    const pick = limitPick(limits[room.engine]?.windows, family, alertPct, Date.now())
    if (!pick || isDismissed(keyOf(room.id, pick.w, pick.level))) return false
    return canLowerEffort(room, shown.entry) || (!!models && !!lighterModel(room, models, family))
  }
}

export function LimitAdvisor({ room, text, hasAttach, onScheduled, messages, running }: Props): React.JSX.Element | null {
  const engine = room.engine
  const limits = useLimits()
  const adv = useAdvisorPrefs()
  const alertPct = useAlertPct()
  const cats = useModelCatalogs(engine === 'antigravity' ? [] : [engine])
  const [now, setNow] = useState(Date.now())
  const [, bump] = useState(0)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const offer = useHandoffOffer(room, messages, running)
  const [target, setTarget] = useState<CcEngine | null>(null)
  const [pickOpen, setPickOpen] = useState(false)
  const [handing, setHanding] = useState(false)
  const pickBtn = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(t)
  }, [])
  useEffect(() => {
    setMsg('')
    setErr('')
    setPickOpen(false)
  }, [room.id])
  useEffect(() => {
    if (!pickOpen) return
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.isComposing) {
        setPickOpen(false)
        pickBtn.current?.focus()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [pickOpen])
  useEffect(() => {
    if (!offer.due) setPickOpen(false) // a run started: the menu must not come back open when it ends
  }, [offer.due])

  const shown = modelDisplay(room)
  const family = shown.entry?.family ?? ccParseModelId(shown.id)?.family ?? ''
  const catalog = engine === 'antigravity' ? undefined : cats[engine]

  const pick = useMemo(
    () => (engine === 'antigravity' ? null : limitPick(limits[engine]?.windows, family, alertPct, now)),
    [limits, engine, family, alertPct, now]
  )

  // A) 한도 도우미 part: on, a window is near / at the cap, and that notice was not closed
  const dKey = pick ? keyOf(room.id, pick.w, pick.level) : ''
  const advShown = adv.enabled && !!pick && !isDismissed(dKey)
  // B) the handoff offer alone brings the line up only while it was not closed
  if (!advShown && !(offer.due && !offer.snoozed)) return null

  /** [닫기]: both memories, so the other part does not bring the same notice back */
  const dismiss = (): void => {
    if (dKey) {
      try {
        localStorage.setItem(dKey, '1')
      } catch {
        /* ignore */
      }
    }
    // only when the offer was part of this notice: closing a plain "near the cap" notice must not hide a later offer
    if (offer.due) offer.snooze()
    setPickOpen(false)
    bump((n) => n + 1)
  }

  const to = offer.due ? (target && offer.targets.includes(target) ? target : offer.targets[0]) : null
  const handTo = async (engine: CcEngine): Promise<void> => {
    setPickOpen(false)
    setHanding(true)
    setErr('')
    const r = await startHandoff(room, engine)
    setHanding(false)
    if (!r.ok) setErr(r.error ?? HANDOFF_FAIL)
  }
  const handoffBtns = to && (
    <>
      <button className={`cx-btn${advShown ? '' : ' primary'}`} disabled={handing || busy} title={HANDOFF_BTN_TIP} onClick={() => void handTo(to)}>
        {handing ? HANDOFF_BUSY : handoffBtn(to)}
      </button>
      {offer.targets.length > 1 && (
        <span className="cc-adv-pick">
          <button
            className="cx-btn"
            title={HANDOFF_PICK}
            aria-label={HANDOFF_PICK}
            aria-haspopup="menu"
            aria-expanded={pickOpen}
            ref={pickBtn}
            disabled={handing || busy}
            onClick={() => setPickOpen((m) => !m)}
          >
            <Ic icon={ChevronDown} />
          </button>
          {pickOpen && (
            <div
              className="cc-adv-menu"
              role="menu"
              onKeyDown={(ev) => {
                if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return
                ev.preventDefault()
                const items = [...ev.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
                const i = items.indexOf(document.activeElement as HTMLButtonElement)
                items[(i + (ev.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus()
              }}
            >
              {offer.targets.map((e, i) => (
                <button
                  key={e}
                  autoFocus={i === 0}
                  role="menuitem"
                  className={`cc-menu-item${e === to ? ' on' : ''}`}
                  onClick={() => {
                    setTarget(e)
                    void handTo(e)
                  }}
                >
                  {handoffBtn(e)}
                </button>
              ))}
            </div>
          )}
        </span>
      )}
    </>
  )

  // 한도 도우미 off (or its notice closed earlier): a short line with the handoff only
  if (!advShown || !pick) {
    if (!to) return null
    return (
      <div className="cc-adv warn handoff" role="status">
        <div className="cc-adv-text">
          {offer.byError || offer.pct === null ? HANDOFF_ERROR_TEXT : handoffLimitText(room.engine, offer.pct)} {handoffAsk(to)}
        </div>
        <div className="cc-adv-btns">
          {handoffBtns}
          <button className="cx-btn" disabled={handing} title={HANDOFF_CLOSE_TIP} onClick={dismiss}>
            닫기
          </button>
        </div>
        {err && <div className="cc-adv-note err">{err}</div>}
      </div>
    )
  }
  const { w, level } = pick

  const pct = Math.round(w.usedPct)
  const label = w.label.includes('한도') ? w.label : `${w.label} 한도`
  const exhaust =
    w.confidence === 'ok' && w.exhaustAt && w.exhaustAt > now && (w.resetsAt === null || w.exhaustAt < w.resetsAt)
      ? ` · 지금 속도면 ${fmtSpan(w.exhaustAt - now)} 뒤 소진`
      : ''

  const light = catalog ? lighterModel(room, catalog.models, family) : null
  const undo = undoOf.get(room.id)
  const canUndo = !!undo && undo.toValue === ccModelValue(room)
  const lowerEffort = canLowerEffort(room, shown.entry)

  const apply = async (f: Fields, effort: CcEffort): Promise<boolean> => {
    setBusy(true)
    setErr('')
    try {
      await window.hub.invoke('cc:setRoomModel', { roomId: room.id, model: f.model, modelSlug: f.modelSlug, effort })
      return true
    } catch (e) {
      setErr(errMsg(e))
      return false
    } finally {
      setBusy(false)
    }
  }

  const goLight = async (): Promise<void> => {
    if (!light) return
    const prev: Undo = { model: room.model, modelSlug: room.modelSlug, effort: room.effort, toValue: light.value }
    const effort: CcEffort = room.effort === 'default' || light.efforts.includes(room.effort) ? room.effort : 'default'
    if (await apply(ccModelFields(engine, light.value), effort)) {
      undoOf.set(room.id, prev)
      setMsg(`${light.name} 로 바꿨어요. 다음 메시지부터 적용돼요.`)
    }
  }
  const goBack = async (): Promise<void> => {
    if (!undo) return
    if (await apply({ model: undo.model, modelSlug: undo.modelSlug }, undo.effort)) {
      undoOf.delete(room.id)
      setMsg('원래 모델로 돌렸어요.')
    }
  }
  const goMedium = async (): Promise<void> => {
    if (await apply({ model: room.model, modelSlug: room.modelSlug }, 'medium')) setMsg('추론을 보통(medium)으로 낮췄어요.')
  }

  const after = w.resetsAt !== null ? w.resetsAt + AFTER_RESET_MS : null
  const sendLater = async (): Promise<void> => {
    if (after === null || !text.trim()) return
    setBusy(true)
    setErr('')
    try {
      await window.hub.invoke('cc:saveSchedule', {
        roomId: room.id,
        prompt: text.trim(),
        rule: { type: 'once', at: after },
        enabled: true
      })
      setMsg(`${clock(after)}에 보낼게요 (예약에서 취소할 수 있어요)`)
      onScheduled()
    } catch (e) {
      setErr(errMsg(e))
    } finally {
      setBusy(false)
    }
  }

  const sendTip = hasAttach
    ? '첨부 파일은 예약에 담을 수 없어요. 첨부를 빼고 눌러 주세요.'
    : !text.trim()
      ? '먼저 입력창에 보낼 말을 적어 주세요.'
      : `${after ? clock(after) : ''}에 이 메시지를 보내요.`

  return (
    <div className={`cc-adv ${level}`} role="status">
      <div className="cc-adv-text" title={level === 'full' ? undefined : '최근 사용 속도로 계산한 추정이에요. 공식 수치가 아니에요.'}>
        {level === 'full'
          ? `${label}를 다 썼어요${w.resetsAt ? ` · ${clock(w.resetsAt)} 초기화` : ''}`
          : `${label} ${pct}%${exhaust}`}
      </div>
      <div className="cc-adv-btns">
        {level === 'full' && after !== null && (
          <button className="cx-btn primary" disabled={busy || hasAttach || !text.trim()} title={sendTip} onClick={() => void sendLater()}>
            초기화 뒤에 보내기
          </button>
        )}
        {light && (
          <button className="cx-btn" disabled={busy} title={`${light.name} 로 바꿔요 (이 방만, 다음 메시지부터)`} onClick={() => void goLight()}>
            가벼운 모델로 바꾸기
          </button>
        )}
        {canUndo && (
          <button className="cx-btn" disabled={busy} onClick={() => void goBack()}>
            원래 모델로
          </button>
        )}
        {lowerEffort && (
          <button className="cx-btn" disabled={busy} title="추론 강도를 medium 으로 낮춰요 (이 방만)" onClick={() => void goMedium()}>
            추론 낮추기
          </button>
        )}
        {handoffBtns}
        <button className="cx-btn" disabled={handing} onClick={dismiss} title="이 초기화 주기 동안은 이 방에서 다시 안 보여요">
          닫기
        </button>
      </div>
      {(msg || err) && <div className={`cc-adv-note${err ? ' err' : ''}`}>{err || msg}</div>}
    </div>
  )
}
