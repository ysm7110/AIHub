// [cc] 기능 C: schedule manager ("예약 실행…"): schedules of one room (or every room), editor, last results, history,
// and the daily cap of all scheduled runs. The scheduler itself runs in main (src/main/claudeCode/schedules.ts).
import { useCallback, useEffect, useState } from 'react'
import { AGY_OFF_MSG, type CcRoom, type CcSchedule, type CcScheduleRule, type CcScheduleRun, type CcScheduleStatus } from '../../shared/ipc'
import { useOverlay } from '../layout/overlay'
import { setScheduleDefer, useAdvisorPrefs } from './advisor'
import { ENGINE_NAME, permLabel } from './labels'
import { AlarmClock, Plus, X } from 'lucide-react'
import { Ic } from './icons'
import { goToRoom } from './nav'
import { useCc } from './store'
import '../Settings/settings.css'

const DAY = ['일', '월', '화', '수', '목', '금', '토']
const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

export function ruleText(r: CcScheduleRule): string {
  switch (r.type) {
    case 'once':
      return `한 번 · ${fmtWhen(r.at)}`
    case 'daily':
      return `매일 ${r.time}`
    case 'weekdays':
      return `평일 ${r.time}`
    case 'weekly':
      return `매주 ${r.days.map((d) => DAY[d]).join('·')} ${r.time}`
    case 'interval':
      return `${r.hours}시간마다`
  }
}

export function fmtWhen(ms: number | null): string {
  if (!ms) return '없음'
  const d = new Date(ms)
  const t = d.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })
  const today = new Date()
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)
  if (d.toDateString() === today.toDateString()) return `오늘 ${t}`
  if (d.toDateString() === tomorrow.toDateString()) return `내일 ${t}`
  return `${d.getMonth() + 1}/${d.getDate()} (${DAY[d.getDay()]}) ${t}`
}

export const STATUS_LABEL: Record<CcScheduleStatus, string> = {
  running: '실행 중',
  ok: '완료',
  error: '오류',
  stopped: '중지됨',
  'skipped-busy': '건너뜀 (실행 중)',
  'skipped-limit': '건너뜀 (한도)',
  'skipped-cap': '건너뜀 (하루 상한)',
  'failed-start': '시작 못 함'
}

/** next run of the room's enabled schedules (sidebar ⏰ tooltip) */
export function nextOfRoom(list: CcSchedule[], roomId: string): CcSchedule | null {
  let best: CcSchedule | null = null
  for (const s of list) {
    if (s.roomId !== roomId || !s.enabled || !s.nextRunAt) continue
    if (!best || s.nextRunAt < (best.nextRunAt ?? Infinity)) best = s
  }
  return best
}

type RuleType = CcScheduleRule['type']
interface Form {
  id?: string
  roomId: string
  prompt: string
  type: RuleType
  time: string
  days: number[]
  hours: number
  /** datetime-local value */
  at: string
  enabled: boolean
  /** 한도가 부족하면 초기화 뒤로 미루기 (default ON) */
  defer: boolean
}

const pad = (n: number): string => String(n).padStart(2, '0')
const localInput = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function formOf(roomId: string, s?: CcSchedule, deferOff: string[] = []): Form {
  const base: Form = {
    roomId,
    prompt: '',
    type: 'daily',
    time: '09:00',
    days: [1],
    hours: 6,
    at: localInput(Date.now() + 3_600_000),
    enabled: true,
    defer: true
  }
  if (!s) return base
  const r = s.rule
  return {
    ...base,
    id: s.id,
    roomId: s.roomId,
    prompt: s.prompt,
    enabled: s.enabled,
    defer: !deferOff.includes(s.id),
    type: r.type,
    ...(r.type === 'once' ? { at: localInput(r.at) } : {}),
    ...(r.type === 'daily' || r.type === 'weekdays' ? { time: r.time } : {}),
    ...(r.type === 'weekly' ? { time: r.time, days: r.days } : {}),
    ...(r.type === 'interval' ? { hours: r.hours } : {})
  }
}

function ruleOf(f: Form): CcScheduleRule {
  switch (f.type) {
    case 'once':
      return { type: 'once', at: new Date(f.at).getTime() }
    case 'daily':
      return { type: 'daily', time: f.time }
    case 'weekdays':
      return { type: 'weekdays', time: f.time }
    case 'weekly':
      return { type: 'weekly', days: [...f.days].sort(), time: f.time }
    case 'interval':
      return { type: 'interval', hours: Math.max(1, Math.floor(f.hours)) }
  }
}

interface Props {
  /** null = every room's schedules */
  room: CcRoom | null
  onClose: () => void
}

export function ScheduleDialog({ room, onClose }: Props): React.JSX.Element {
  useOverlay(true)
  const cc = useCc()
  const adv = useAdvisorPrefs()
  const list = room ? cc.schedules.filter((s) => s.roomId === room.id) : cc.schedules
  const roomOf = (id: string): CcRoom | undefined => cc.rooms.find((r) => r.id === id)
  const [form, setForm] = useState<Form | null>(() => (room && !list.length ? formOf(room.id) : null))
  const [history, setHistory] = useState<{ title: string; runs: CcScheduleRun[] } | null>(null)
  const [cap, setCap] = useState<{ dailyMax: number; usedToday: number } | null>(null)
  const [capInput, setCapInput] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const loadCap = useCallback(() => {
    void window.hub
      .invoke('cc:scheduleLimit')
      .then((c) => {
        setCap(c)
        setCapInput(String(c.dailyMax))
      })
      .catch(() => undefined)
  }, [])
  useEffect(loadCap, [loadCap, cc.schedules])

  useEffect(() => {
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])

  const save = async (): Promise<void> => {
    if (!form) return
    setBusy(true)
    setError('')
    try {
      const saved = await window.hub.invoke('cc:saveSchedule', {
        id: form.id,
        roomId: form.roomId,
        prompt: form.prompt,
        rule: ruleOf(form),
        enabled: form.enabled
      })
      if (form.defer !== !adv.deferOff.includes(saved.id)) await setScheduleDefer(saved.id, form.defer).catch(() => undefined)
      setForm(null)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const toggle = async (s: CcSchedule): Promise<void> => {
    setError('')
    try {
      await window.hub.invoke('cc:saveSchedule', { id: s.id, roomId: s.roomId, prompt: s.prompt, rule: s.rule, enabled: !s.enabled })
    } catch (e) {
      setError(errText(e))
    }
  }

  const remove = async (s: CcSchedule): Promise<void> => {
    if (!window.confirm('이 예약을 삭제할까요? (방의 대화 기록은 남아요)')) return
    try {
      await window.hub.invoke('cc:deleteSchedule', { id: s.id })
      if (form?.id === s.id) setForm(null)
    } catch (e) {
      setError(errText(e))
    }
  }

  const showHistory = async (s?: CcSchedule): Promise<void> => {
    try {
      const runs = await window.hub.invoke('cc:scheduleRuns', s ? { scheduleId: s.id } : undefined)
      setHistory({ title: s ? ruleText(s.rule) : '모든 예약', runs })
    } catch (e) {
      setError(errText(e))
    }
  }

  const saveCap = async (): Promise<void> => {
    setError('')
    try {
      const c = await window.hub.invoke('cc:scheduleLimit', { dailyMax: Number(capInput) })
      setCap(c)
      setCapInput(String(c.dailyMax))
    } catch (e) {
      setError(errText(e))
    }
  }

  const set = (p: Partial<Form>): void => setForm((f) => (f ? { ...f, ...p } : f))
  const formRoom = form ? roomOf(form.roomId) : undefined

  return (
    <div className="cx-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cx-modal cc-dialog cc-sch" role="dialog" aria-label="예약 실행">
        <div className="cx-head">
          <h2>
            <Ic icon={AlarmClock} size="md" className="lead" />
            예약 실행{room ? ` · ${room.name}` : ' · 모든 방'}
          </h2>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc)" onClick={onClose}>
            <Ic icon={X} size="md" />
          </button>
        </div>
        <div className="cc-dialog-body">
          <p className="cx-hint">
            앱이 켜져 있을 때만 실행돼요. 꺼져 있어 놓친 예약은 앱을 켤 때 한 번만 실행해요. 예약 실행 중에는 승인해 줄 사람이
            없어서, 승인이 필요한 동작은 자동으로 거절하고 그 사실을 대화에 남겨요. 방이 이미 실행 중이거나 한도가 95% 이상이면
            건너뛰어요.
          </p>
          {cap && (
            <div className="cc-sch-cap">
              <span>
                오늘 예약 실행 <b>{cap.usedToday}</b> / {cap.dailyMax}회
              </span>
              <span style={{ flex: 1 }} />
              <label>
                하루 최대{' '}
                <input
                  className="cx-input cc-sch-num"
                  type="number"
                  min={1}
                  max={200}
                  value={capInput}
                  onChange={(e) => setCapInput(e.target.value)}
                />
                회
              </label>
              <button className="cx-btn" disabled={capInput === String(cap.dailyMax)} onClick={() => void saveCap()}>
                저장
              </button>
            </div>
          )}

          <div className="cc-sch-list">
            {!list.length && !form && <div className="cc-sch-empty">예약이 없어요.</div>}
            {list.map((s) => {
              const r = roomOf(s.roomId)
              return (
                <div key={s.id} className={`cc-sch-item${s.enabled ? '' : ' off'}`}>
                  <label className="cc-sch-toggle" title={s.enabled ? '끄기' : '켜기'}>
                    <input type="checkbox" checked={s.enabled} onChange={() => void toggle(s)} />
                  </label>
                  <div className="cc-sch-main">
                    <div className="cc-sch-rule">
                      <b>{ruleText(s.rule)}</b>
                      {s.enabled && s.nextRunAt && <span>다음: {fmtWhen(s.nextRunAt)}</span>}
                      {!room && r && (
                        <button className="cc-sch-room" title="이 방 열기" onClick={() => goToRoom(r.id, r.engine)}>
                          {ENGINE_NAME[r.engine]} · {r.name}
                        </button>
                      )}
                      {r?.engine === 'antigravity' && !cc.agyEnabled && <span>{AGY_OFF_MSG} · 실행하지 않아요</span>}
                    </div>
                    <div className="cc-sch-prompt" title={s.prompt}>
                      {s.prompt}
                    </div>
                    {s.lastStatus && (
                      <div className={`cc-sch-last st-${s.lastStatus}`} title={s.lastNote}>
                        마지막: {fmtWhen(s.lastRunAt)} · {STATUS_LABEL[s.lastStatus]}
                        {s.lastNote ? ` · ${s.lastNote}` : ''}
                      </div>
                    )}
                  </div>
                  <div className="cc-sch-btns">
                    <button className="cx-btn" onClick={() => setForm(formOf(s.roomId, s, adv.deferOff))}>
                      수정
                    </button>
                    <button className="cx-btn" onClick={() => void showHistory(s)}>
                      기록
                    </button>
                    <button className="cx-btn danger" onClick={() => void remove(s)}>
                      삭제
                    </button>
                  </div>
                </div>
              )
            })}
          </div>

          {form && (
            <div className="cc-sch-form">
              <div className="cc-sch-form-title">
                {form.id ? '예약 고치기' : '새 예약'}
                {formRoom && (
                  <small>
                    {' '}
                    · {formRoom.name} (권한: {permLabel(formRoom.engine, formRoom.permission)} — 방 설정을 그대로 써요)
                  </small>
                )}
              </div>
              <label className="cc-field">
                <span>보낼 메시지 (/ 명령어도 돼요. 예: /review 오늘 바뀐 부분)</span>
                <textarea
                  className="cx-input"
                  rows={3}
                  value={form.prompt}
                  maxLength={20000}
                  onChange={(e) => set({ prompt: e.target.value })}
                />
              </label>
              <div className="cc-sch-rulebox">
                <select className="cx-select" value={form.type} onChange={(e) => set({ type: e.target.value as RuleType })}>
                  <option value="once">한 번</option>
                  <option value="daily">매일</option>
                  <option value="weekdays">평일 (월~금)</option>
                  <option value="weekly">매주 고른 요일</option>
                  <option value="interval">N시간마다</option>
                </select>
                {form.type === 'once' && (
                  <input className="cx-input" type="datetime-local" value={form.at} onChange={(e) => set({ at: e.target.value })} />
                )}
                {(form.type === 'daily' || form.type === 'weekdays' || form.type === 'weekly') && (
                  <input className="cx-input" type="time" value={form.time} onChange={(e) => set({ time: e.target.value })} />
                )}
                {form.type === 'interval' && (
                  <label>
                    <input
                      className="cx-input cc-sch-num"
                      type="number"
                      min={1}
                      max={168}
                      value={form.hours}
                      onChange={(e) => set({ hours: Number(e.target.value) })}
                    />{' '}
                    시간마다 (최소 1시간)
                  </label>
                )}
              </div>
              {form.type === 'weekly' && (
                <div className="cc-sch-days">
                  {DAY.map((d, i) => (
                    <label key={d} className={form.days.includes(i) ? 'on' : ''}>
                      <input
                        type="checkbox"
                        checked={form.days.includes(i)}
                        onChange={() =>
                          set({ days: form.days.includes(i) ? form.days.filter((x) => x !== i) : [...form.days, i] })
                        }
                      />
                      {d}
                    </label>
                  ))}
                </div>
              )}
              <label className="cc-sch-enable">
                <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> 켜기
              </label>
              <label className="cc-sch-enable" title="한도가 95% 이상이면 이번 실행을 건너뛰지 않고, 한도가 초기화된 직후(+2분)로 한 번 미뤄요.">
                <input type="checkbox" checked={form.defer} onChange={(e) => set({ defer: e.target.checked })} /> 한도가 부족하면 초기화 뒤로 미루기
              </label>
              <div className="cc-sch-form-foot">
                <button className="cx-btn" onClick={() => setForm(null)}>
                  취소
                </button>
                <button className="cx-btn primary" disabled={busy || !form.prompt.trim()} onClick={() => void save()}>
                  저장
                </button>
              </div>
            </div>
          )}

          {history && (
            <div className="cc-sch-hist">
              <div className="cc-sch-form-title">
                실행 기록 · {history.title}
                <button className="cx-btn" onClick={() => setHistory(null)}>
                  닫기
                </button>
              </div>
              {!history.runs.length && <div className="cc-sch-empty">아직 기록이 없어요.</div>}
              {history.runs.map((h) => (
                <div key={h.id} className={`cc-sch-hrow st-${h.status}`}>
                  <span>{fmtWhen(h.at)}</span>
                  <b>{STATUS_LABEL[h.status]}</b>
                  {h.caughtUp && <span className="cc-sch-badge">놓친 실행을 따라잡음</span>}
                  <span className="cc-sch-note">{h.note}</span>
                </div>
              ))}
            </div>
          )}
          {error && <p className="cx-warn">{error}</p>}
        </div>
        <div className="cc-dialog-foot">
          <button className="cx-btn" onClick={() => void showHistory()}>
            전체 기록
          </button>
          <span style={{ flex: 1 }} />
          <button className="cx-btn" onClick={onClose}>
            닫기
          </button>
          {room && !form && (
            <button className="cx-btn primary" onClick={() => setForm(formOf(room.id))}>
              <Ic icon={Plus} />새 예약
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
