// [activity] Settings > 알림·소리: mini window, toasts, taskbar, sounds (built-in or my own file).
import { useEffect, useRef, useState } from 'react'
import { Play } from 'lucide-react'
import type { AlertsPatch, AlertsSettings, BuiltinSound, SoundEvent } from '../../shared/ipc'

const BUILTIN_LABEL: Record<BuiltinSound, string> = {
  chime: '차임 (두 음 올라가기)',
  ding: '딩 (종소리)',
  pop: '톡 (짧은 클릭)',
  double: '딩딩 (두 번)',
  none: '소리 없음'
}
const EVENTS: { ev: SoundEvent; label: string }[] = [
  { ev: 'done', label: '답변 완료' },
  { ev: 'approval', label: '승인 필요' }
]

export function AlertsSection(): React.JSX.Element {
  const [a, setA] = useState<AlertsSettings | null>(null)
  const [msg, setMsg] = useState('')
  const volTimer = useRef<number | undefined>(undefined)

  useEffect(() => {
    void window.hub.invoke('activity:getAlerts').then(setA)
  }, [])

  const patch = async (p: AlertsPatch): Promise<void> => setA(await window.hub.invoke('activity:setAlerts', p))

  if (!a) return <div className="cx-hint">불러오는 중…</div>

  const toggle = (key: 'miniWindow' | 'notifyDone' | 'notifyApproval' | 'taskbar', label: string, hint?: string) => (
    <>
      <div className="cx-row">
        <label className="cx-check grow">
          <input type="checkbox" checked={a[key]} onChange={(e) => void patch({ [key]: e.target.checked } as AlertsPatch)} />
          {label}
        </label>
      </div>
      {hint && <p className="cx-hint">{hint}</p>}
    </>
  )

  const setVolume = (v: number): void => {
    setA({ ...a, sound: { ...a.sound, volume: v } })
    window.clearTimeout(volTimer.current)
    volTimer.current = window.setTimeout(() => void patch({ sound: { volume: v } }), 250)
  }

  const pick = async (ev: SoundEvent): Promise<void> => {
    const r = await window.hub.invoke('activity:pickSound', { event: ev })
    if (!r) return
    setA(r.alerts)
    setMsg(r.error ?? '소리 파일을 바꿨어요. ▶ 로 들어 보세요.')
  }

  return (
    <>
      <h3>알림·소리</h3>
      {toggle('miniWindow', '작은 상태 창 띄우기', '다른 프로그램을 보고 있을 때 화면 오른쪽 아래에 AI 작업 상태를 띄워요. 위쪽 막대를 끌어 옮길 수 있어요.')}
      {toggle('notifyDone', '답변이 끝나면 윈도우 알림 받기')}
      {toggle('notifyApproval', 'Claude Code 가 승인을 기다리면 알림 받기', '알림의 [허용]/[거절] 버튼으로 바로 답할 수 있어요. (개발 실행 중에는 버튼이 안 보일 수 있어요)')}
      {toggle('taskbar', '작업 표시줄에 표시 (진행 막대, 배지, 깜빡임)')}

      <h3 style={{ marginTop: 18 }}>소리</h3>
      <div className="cx-row">
        <label className="cx-check grow">
          <input type="checkbox" checked={a.sound.enabled} onChange={(e) => void patch({ sound: { enabled: e.target.checked } })} />
          소리 켜기
        </label>
      </div>
      <div className="cx-row">
        <span className="grow">음량 {Math.round(a.sound.volume * 100)}%</span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={a.sound.volume}
          aria-label="음량"
          onChange={(e) => setVolume(Number(e.target.value))}
        />
      </div>
      {EVENTS.map(({ ev, label }) => {
        const c = a.sound[ev]
        return (
          <div className="cx-row" key={ev}>
            <span className="grow">
              {label}
              {c.file && <p className="cx-hint">내 파일: {c.file}</p>}
            </span>
            <select
              className="cx-select"
              value={c.file ? '' : c.builtin}
              aria-label={`${label} 소리`}
              onChange={(e) => e.target.value && void patch({ sound: { [ev]: { builtin: e.target.value as BuiltinSound } } } as AlertsPatch)}
            >
              {c.file && <option value="">내 파일</option>}
              {(Object.keys(BUILTIN_LABEL) as BuiltinSound[]).map((b) => (
                <option key={b} value={b}>
                  {BUILTIN_LABEL[b]}
                </option>
              ))}
            </select>
            <button className="cx-btn cx-small" onClick={() => void pick(ev)}>
              내 파일 고르기…
            </button>
            <button className="cx-btn cx-small" title="미리 듣기" aria-label="미리 듣기" onClick={() => void window.hub.invoke('activity:testSound', { event: ev })}>
              <Play size={14} strokeWidth={1.75} aria-hidden />
            </button>
            <button
              className="cx-btn cx-small"
              onClick={async () => {
                setA(await window.hub.invoke('activity:resetSound', { event: ev }))
                setMsg('')
              }}
            >
              기본으로
            </button>
          </div>
        )
      })}
      {msg && <p className="cx-ok">{msg}</p>}
      <p className="cx-hint">
        내 소리 파일은 wav·mp3·ogg (5MB 이하)를 쓸 수 있어요. 고른 파일은 %APPDATA%\ai-hub\sounds 폴더에 복사돼요.
        settings.json 의 "alerts" 항목에서 직접 고칠 수도 있어요.
      </p>
    </>
  )
}
