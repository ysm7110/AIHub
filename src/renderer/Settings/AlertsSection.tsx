// [activity] Settings > 알림·휴대폰: mini window, toasts, taskbar, sounds (built-in or my own file).
import { useEffect, useRef, useState } from 'react'
import { Copy, Eye, EyeOff, Play, QrCode, RefreshCw, Send, ShieldAlert, TriangleAlert } from 'lucide-react'
import type { AlertsPatch, AlertsSettings, BuiltinSound, SoundEvent } from '../../shared/ipc'
import { Fold } from '../ClaudeCode/CommonSettings'
import { PhoneLinkSection, QrSvg } from './PhoneLinkSection'

const BUILTIN_LABEL: Record<BuiltinSound, string> = {
  chime: '차임 (두 음 올라가기)',
  ding: '딩 (종소리)',
  pop: '톡 (짧은 클릭)',
  double: '딩딩 (두 번)',
  none: '소리 없음'
}
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
const EVENTS: { ev: SoundEvent; label: string }[] = [
  { ev: 'done', label: '답변 완료' },
  { ev: 'approval', label: '승인 필요' }
]

export function AlertsSection(): React.JSX.Element {
  const [a, setA] = useState<AlertsSettings | null>(null)
  const [msg, setMsg] = useState('')
  const [minutes, setMinutes] = useState('20')
  const [quietStart, setQuietStart] = useState('23:00')
  const [quietEnd, setQuietEnd] = useState('07:00')
  const volTimer = useRef<number | undefined>(undefined)
  const [openQr, setOpenQr] = useState<'link' | 'ntfy' | null>(null) // one QR at a time

  useEffect(() => {
    void window.hub.invoke('activity:getAlerts').then(setA)
  }, [])
  useEffect(() => {
    if (!a) return
    setQuietStart(a.quiet.start)
    setQuietEnd(a.quiet.end)
  }, [a?.quiet.start, a?.quiet.end]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (a) setMinutes(String(a.stall.minutes))
  }, [a?.stall.minutes]) // eslint-disable-line react-hooks/exhaustive-deps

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
      <h3>알림·휴대폰</h3>
      {toggle('miniWindow', '작은 상태 창 띄우기', '다른 프로그램을 보고 있을 때 화면 오른쪽 아래에 AI 작업 상태를 띄워요. 위쪽 막대를 끌어 옮길 수 있어요.')}
      {toggle('notifyDone', '답변이 끝나면 윈도우 알림 받기')}
      {toggle('notifyApproval', 'Claude Code 가 승인을 기다리면 알림 받기', '알림의 [허용]/[거절] 버튼으로 바로 답할 수 있어요. (개발 실행 중에는 버튼이 안 보일 수 있어요)')}
      {toggle('taskbar', '작업 표시줄에 표시 (진행 막대, 배지, 깜빡임)')}

      <div className="cx-row cx-stall">
        <label className="cx-check grow">
          <input type="checkbox" checked={a.stall.enabled} onChange={(e) => void patch({ stall: { enabled: e.target.checked } })} />
          작업이 멈추거나 계속 실패하면 알려 주기
        </label>
        <div className="cx-stall-min">
          <span>새 움직임이 없은 지</span>
          <input
            className="cx-input"
            type="number"
            min={2}
            max={720}
            style={{ width: 70 }}
            value={minutes}
            disabled={!a.stall.enabled}
            aria-label="멈춤 기준 시간 (분)"
            onChange={(e) => setMinutes(e.target.value)}
            onBlur={() => {
              const n = Math.round(Number(minutes))
              if (Number.isFinite(n) && n > 0) void patch({ stall: { minutes: n } })
              else setMinutes(String(a.stall.minutes))
            }}
          />
          <span>분</span>
        </div>
      </div>
      <p className="cx-hint">멈춤은 정한 시간 뒤에, 같은 오류는 여러 번 되풀이되면 알려 줘요.</p>

      <div className="cx-row">
        <label className="cx-check grow">
          <input type="checkbox" checked={a.quiet.enabled} onChange={(e) => void patch({ quiet: { enabled: e.target.checked } })} />
          조용한 시간 쓰기
        </label>
        <input
          className="cx-input"
          type="time"
          style={{ width: 120 }}
          value={quietStart}
          disabled={!a.quiet.enabled}
          aria-label="조용한 시간 시작"
          onChange={(e) => setQuietStart(e.target.value)}
          onBlur={() => (TIME_RE.test(quietStart) ? void patch({ quiet: { start: quietStart } }) : setQuietStart(a.quiet.start))}
        />
        <span>부터</span>
        <input
          className="cx-input"
          type="time"
          style={{ width: 120 }}
          value={quietEnd}
          disabled={!a.quiet.enabled}
          aria-label="조용한 시간 끝"
          onChange={(e) => setQuietEnd(e.target.value)}
          onBlur={() => (TIME_RE.test(quietEnd) ? void patch({ quiet: { end: quietEnd } }) : setQuietEnd(a.quiet.end))}
        />
        <span>까지</span>
      </div>
      <p className="cx-hint">
        이 시간에는 소리를 내지 않고, 휴대폰 알림도 보내지 않아요. 윈도우 알림과 작은 상태 창은 소리 없이 그대로 떠요.
        조용한 시간이 끝나면 휴대폰으로 "조용한 시간 동안 알림 N건" 한 줄만 보내요 (방 이름·내용 없이 개수만).
        밤을 넘겨도 돼요 (예: 23:00부터 07:00까지). 시작과 끝이 같으면 적용되지 않아요.
      </p>

      <PhoneLinkSection qrOpen={openQr === 'link'} onQr={(v) => setOpenQr((q) => (v ? 'link' : q === 'link' ? null : q))} />

      <PhoneAlerts
        a={a}
        patch={patch}
        setA={setA}
        showQr={openQr === 'ntfy'}
        setShowQr={(v) => setOpenQr((q) => (v ? 'ntfy' : q === 'ntfy' ? null : q))}
      />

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

/** ntfy app deep link (docs: ntfy://<server>/<topic> subscribes; https only here, so no ?secure=false). */
function ntfyLink(server: string, topic: string): string | null {
  try {
    const u = new URL(server)
    if (u.protocol !== 'https:' || !topic) return null
    return u.pathname.replace(/\/+$/, '') === '' ? `ntfy://${u.host}/${topic}` : `${u.origin}${u.pathname.replace(/\/+$/, '')}/${topic}`
  } catch {
    return null
  }
}

function PhoneAlerts({
  a,
  patch,
  setA,
  showQr,
  setShowQr
}: {
  a: AlertsSettings
  patch: (p: AlertsPatch) => Promise<void>
  setA: (v: AlertsSettings) => void
  showQr: boolean
  setShowQr: (v: boolean) => void
}): React.JSX.Element {
  const ph = a.phone
  const [server, setServer] = useState(ph.server)
  const [topic, setTopic] = useState(ph.topic)
  const [res, setRes] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const serverOk = /^https:\/\/[^\s/]+/i.test(server.trim())
  const shortTopic = topic.length > 0 && topic.length < 16

  useEffect(() => setTopic(ph.topic), [ph.topic])
  useEffect(() => setShowQr(false), [ph.topic, ph.server]) // eslint-disable-line react-hooks/exhaustive-deps
  const link = ntfyLink(ph.server, ph.topic)

  const check = (key: 'enabled' | 'onDone' | 'onApproval' | 'onError' | 'onStall' | 'includeRoomName' | 'onlyWhenAway', label: string, hint?: string) => (
    <div className="cx-row">
      <label className="cx-check grow">
        <input type="checkbox" checked={ph[key]} onChange={(e) => void patch({ phone: { [key]: e.target.checked } })} />
        {label}
        {hint && <p className="cx-hint">{hint}</p>}
      </label>
    </div>
  )

  const test = async (): Promise<void> => {
    setBusy(true)
    setRes(null)
    try {
      const r = await window.hub.invoke('activity:phoneTest')
      setRes(r.ok ? { ok: true, text: '보냈어요. 휴대폰에 "AI Hub · 시험 알림"이 떴는지 확인해 보세요.' } : { ok: false, text: r.error ?? '보내지 못했어요.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <h3 style={{ marginTop: 18 }}>휴대폰 알림 (ntfy)</h3>
      <p className="cx-hint">자리를 비웠을 때 작업이 끝나거나 멈추면 휴대폰으로 알려 줘요. 무료이고 가입이 필요 없어요.</p>
      <Fold id="cx-ntfy-how" label="처음 설정하는 법" tip="ntfy 앱 구독 방법, 서버로 보내는 내용, QR 설명이에요.">
        <ol className="cx-hint" style={{ paddingLeft: 18 }}>
          <li>휴대폰에 "ntfy" 앱을 설치해요 (안드로이드 Play 스토어, 아이폰 App Store).</li>
          <li>아래 "주제 이름"을 복사해서 앱의 [+] 버튼으로 구독해요. (서버는 기본값 그대로)</li>
          <li>아래 "시험 알림 보내기"를 눌러 휴대폰에 알림이 오는지 확인해요.</li>
        </ol>
        <p className="cx-hint">
          <ShieldAlert size={14} strokeWidth={1.75} aria-hidden /> 서버로 전송되는 것: "작업 끝남 / 승인 대기 중 / 오류로 멈춤 / 오래 멈춘 듯해요" 문구와 (켠 경우) 방 이름뿐이에요. 대화·답변·코드·명령·파일 경로는 보내지 않아요.
        </p>
        <p className="cx-hint">
          QR 로 구독하려면 휴대폰에 ntfy 앱을 먼저 설치하고, 카메라로 찍어 "ntfy 로 열기"를 눌러 주세요. QR 은 이 창 안에서만 만들어지고 어디로도 전송되지 않아요. 안드로이드용이라, 아이폰에서 안 열리면 "복사"한 이름을 메신저로 휴대폰에 보내서 붙여 넣어 주세요.
        </p>
      </Fold>

      {check('enabled', '휴대폰으로 알림 보내기')}
      <div className="cx-row">
        <span className="grow">서버 주소 (https만 가능)</span>
        <input
          className="cx-input"
          style={{ width: 240 }}
          value={server}
          aria-label="서버 주소"
          onChange={(e) => setServer(e.target.value)}
          onBlur={() => (serverOk ? void patch({ phone: { server: server.trim() } }) : setServer(ph.server))}
        />
      </div>
      <div className="cx-row has-warn">
        {/* 한 줄에: 이름은 줄이지 않고(글자가 세로로 쪼개지지 않게), 입력칸이 남는 자리를 쓴다 */}
        <span style={{ whiteSpace: 'nowrap', flex: '0 0 auto' }}>주제 이름 (비밀번호 역할)</span>
        <input
          className="cx-input"
          style={{ flex: '1 1 120px', minWidth: 120, width: 'auto' }}
          value={topic}
          aria-label="주제 이름"
          placeholder="새로 만들기를 눌러 주세요"
          onChange={(e) => setTopic(e.target.value.replace(/[^A-Za-z0-9_-]/g, ''))}
          onBlur={() => void patch({ phone: { topic } })}
        />
        <button className="cx-btn cx-small" onClick={async () => setA(await window.hub.invoke('activity:phoneNewTopic'))}>
          <RefreshCw size={14} strokeWidth={1.75} aria-hidden /> 새로 만들기
        </button>
        <button
          className="cx-btn cx-small"
          disabled={!ph.topic}
          onClick={() => {
            void navigator.clipboard.writeText(ph.topic).then(() => {
              setCopied(true)
              window.setTimeout(() => setCopied(false), 1500)
            })
          }}
        >
          <Copy size={14} strokeWidth={1.75} aria-hidden /> {copied ? '복사됨' : '복사'}
        </button>
        {shortTopic && (
          <p className="cx-row-warn">
            <TriangleAlert size={14} strokeWidth={1.75} aria-hidden />
            짧은 이름은 남이 맞힐 수 있어요. 맞히면 알림 내용(방 이름)을 볼 수 있으니 "새로 만들기"를 권해요.
          </p>
        )}
      </div>
      <p className="cx-hint">이 이름을 아는 사람은 누구나 알림을 볼 수 있어요. 남에게 알려 주지 마세요.</p>
      <div className="cx-row">
        <span className="grow">휴대폰 카메라로 구독하기 (이름을 손으로 치지 않아도 돼요)</span>
        <button className="cx-btn cx-small" disabled={!link} onClick={() => setShowQr(!showQr)}>
          {showQr ? <EyeOff size={14} strokeWidth={1.75} aria-hidden /> : <QrCode size={14} strokeWidth={1.75} aria-hidden />} {showQr ? 'QR 숨기기' : 'QR 보기'}
        </button>
      </div>
      {showQr && link && (
        <div style={{ margin: '4px 0 8px' }}>
          <QrSvg text={link} label="ntfy 구독 QR 코드" />
          <p className="cx-hint">
            <Eye size={14} strokeWidth={1.75} aria-hidden /> QR 에는 주제 이름이 들어 있으니 남에게 보여 주지 마세요.
          </p>
        </div>
      )}

      {check('onDone', '작업이 끝났을 때')}
      {check('onApproval', '승인을 기다리며 멈췄을 때')}
      {check('onError', '오류로 멈췄을 때')}
      {check('onStall', '오래 멈춘 듯할 때', '"작업이 멈추거나 계속 실패하면 알려 주기"를 켠 경우에만 가요. 문구는 "오래 멈춘 듯해요"뿐이에요.')}
      {check('includeRoomName', '방 이름 함께 보내기', '끄면 방 이름 없이 상태 문구만 가요.')}
      {check('onlyWhenAway', '자리에 없을 때만 보내기', `앱 창이 뒤에 있거나, 키보드·마우스를 ${ph.idleSeconds}초 이상 안 썼을 때만 보내요.`)}
      <p className="cx-hint">
        같은 방의 같은 알림은 {ph.dedupeSeconds}초 안에 한 번만, 하루 최대 {ph.dailyLimit}번까지 보내요. 값은 settings.json 의 alerts.phone 에서 바꿀 수 있어요.
      </p>

      <div className="cx-row">
        <button className="cx-btn primary" disabled={busy || !ph.topic} onClick={() => void test()}>
          <Send size={14} strokeWidth={1.75} aria-hidden /> {busy ? '보내는 중…' : '시험 알림 보내기'}
        </button>
        {res && <span className={res.ok ? 'cx-ok' : 'cx-warn'} role="status">{res.text}</span>}
      </div>
      {res?.ok && (
        <div className="cx-hint">
          <p>안 오면 확인할 것</p>
          <p>1. 휴대폰 ntfy 앱에서 이 주제를 열어 보세요. "시험 알림"이 목록에 있으면 구독은 맞아요. 그럼 휴대폰의 알림 권한이나 절전(배터리 최적화) 설정을 확인하세요.</p>
          <p>2. 목록에 없으면 휴대폰에 입력한 주제 이름이 달라요. 위의 QR 로 다시 구독해 보세요.</p>
        </div>
      )}
    </>
  )
}
