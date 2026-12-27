// [quick] Quick ask window content (#quick). One input, a target (CLI room or a new room), optional screenshot.
// Enter = send, Shift+Enter = newline, Esc = hide. The draft stays here while the window is hidden.
import { Camera, Folder, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CcEngine, CcRoom, QuickCapture, QuickConfig } from '../../shared/ipc'
import { applyTheme } from '../Settings/theme'
import './quick.css'

const ENGINE_LABEL: Record<CcEngine, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }
const NEW = 'new:'

const roomName = (text: string, engine: CcEngine): string => {
  const t = text.replace(/\s+/g, ' ').trim().slice(0, 24)
  return `빠른 질문${t ? `: ${t}` : ''}`.slice(0, 60) || `빠른 질문 (${ENGINE_LABEL[engine]})`
}

export function QuickAsk(): React.JSX.Element {
  const [rooms, setRooms] = useState<CcRoom[]>([])
  const [agy, setAgy] = useState(false)
  const [cfg, setCfg] = useState<QuickConfig>({ defaultCwd: '', openAfterSend: false, lastRoomId: '' })
  const [target, setTarget] = useState('')
  const [text, setText] = useState('')
  const [capture, setCapture] = useState<QuickCapture | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const areaRef = useRef<HTMLTextAreaElement>(null)
  const composing = useRef(false)
  const targetRef = useRef(target)
  targetRef.current = target

  const reload = useCallback(async () => {
    const [list, a, c] = await Promise.all([
      window.hub.invoke('cc:listRooms'),
      window.hub.invoke('cc:agyEnabled'),
      window.hub.invoke('quick:getConfig')
    ])
    const visible = list.filter((r) => !r.teamId && (a.enabled || r.engine !== 'antigravity')).sort((x, y) => y.updatedAt - x.updatedAt)
    setRooms(visible)
    setAgy(a.enabled)
    setCfg(c)
    const cur = targetRef.current
    const valid = (v: string): boolean => v.startsWith(NEW) || visible.some((r) => r.id === v)
    if (!valid(cur)) setTarget(valid(c.lastRoomId) && c.lastRoomId ? c.lastRoomId : visible[0]?.id ?? `${NEW}claude`)
  }, [])

  useEffect(() => {
    document.documentElement.classList.add('quick-root')
    void window.hub.invoke('custom:getSettings').then((s) => applyTheme(s.theme))
    void reload()
    void window.hub.invoke('quick:state').then((s) => setCapture(s.capture))
    return window.hub.on('quick:shown', ({ capture: c, error }) => {
      setCapture(c)
      setMsg(error ?? '')
      void window.hub.invoke('custom:getSettings').then((s) => applyTheme(s.theme))
      void reload()
      window.setTimeout(() => areaRef.current?.focus(), 30)
    })
  }, [reload])

  // main sizes the window to the card
  useLayoutEffect(() => {
    const el = boxRef.current
    if (!el) return
    const ro = new ResizeObserver(() => void window.hub.invoke('quick:resize', { height: el.offsetHeight + 4 }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // auto-grow up to ~8 lines
  useLayoutEffect(() => {
    const a = areaRef.current
    if (!a) return
    a.style.height = 'auto'
    a.style.height = `${Math.min(160, a.scrollHeight)}px`
  }, [text])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') void window.hub.invoke('quick:hide')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const isNew = target.startsWith(NEW)
  const needFolder = isNew && !cfg.defaultCwd

  const send = async (): Promise<void> => {
    if (busy) return
    const body = text.trim()
    if (!body && !capture) return setMsg('보낼 내용을 입력해 주세요.')
    if (needFolder) return setMsg('새 방을 만들려면 먼저 작업 폴더를 골라 주세요.')
    setBusy(true)
    setMsg('')
    try {
      let roomId = target
      let engine: CcEngine
      if (isNew) {
        engine = target.slice(NEW.length) as CcEngine
        const room = await window.hub.invoke('cc:createRoom', {
          name: roomName(body, engine),
          cwd: cfg.defaultCwd,
          model: 'default',
          permission: engine === 'claude' ? 'ask' : 'read',
          engine,
          effort: 'default',
          quick: true
        })
        roomId = room.id
        setRooms((l) => [room, ...l])
        setTarget(room.id) // a retry after an error must not make a second room
      } else {
        const r = rooms.find((x) => x.id === target)
        if (!r) return setMsg('방을 찾을 수 없어요. 다시 골라 주세요.')
        engine = r.engine
      }
      let ids: string[] = []
      if (capture) {
        const st = await window.hub.invoke('quick:stage', { roomId })
        if (!st.added.length) return setMsg(st.errors[0] ?? '이미지를 붙이지 못했어요.')
        ids = st.added.map((a) => a.id)
      }
      const res = await window.hub.invoke('cc:send', { roomId, text: body, attachments: ids.length ? ids : undefined })
      if (!res.ok) {
        if (ids.length) void window.hub.invoke('cc:discardAttachments', { ids })
        return setMsg(res.error ?? '보내지 못했어요.')
      }
      void window.hub.invoke('quick:setConfig', { lastRoomId: roomId })
      setText('')
      setCapture(null)
      await window.hub.invoke('quick:sent', { roomId, engine })
    } catch (e) {
      setMsg((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      setBusy(false)
    }
  }

  const pickFolder = async (): Promise<void> => setCfg(await window.hub.invoke('quick:pickFolder'))

  const engines: CcEngine[] = agy ? ['claude', 'codex', 'antigravity'] : ['claude', 'codex']

  return (
    <div className="qa" ref={boxRef}>
      <textarea
        ref={areaRef}
        className="qa-input"
        rows={1}
        autoFocus
        value={text}
        placeholder="무엇이든 물어보세요  (Enter 보내기 · Shift+Enter 줄바꿈 · Esc 닫기)"
        onChange={(e) => setText(e.target.value)}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={() => (composing.current = false)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.shiftKey) return
          if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return // IME: Enter confirms the word
          e.preventDefault()
          void send()
        }}
      />
      {capture && (
        <div className="qa-row">
          <span className="qa-chip" title={`화면 캡처 ${capture.width}×${capture.height}`}>
            <img src={capture.preview} alt="화면 캡처" />
            <button
              aria-label="캡처 지우기"
              onClick={() => {
                void window.hub.invoke('quick:dropCapture')
                setCapture(null)
              }}
            >
              <X size={12} strokeWidth={1.75} aria-hidden />
            </button>
          </span>
          <span className="qa-meta">
            화면 캡처 {capture.width}×{capture.height}
          </span>
        </div>
      )}
      <div className="qa-row">
        <select value={target} onChange={(e) => setTarget(e.target.value)} aria-label="보낼 곳">
          {engines.map((eng) => (
            <optgroup key={eng} label={ENGINE_LABEL[eng]}>
              {rooms
                .filter((r) => r.engine === eng)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                    {r.running ? ' (답변 중)' : ''}
                  </option>
                ))}
              <option value={`${NEW}${eng}`}>+ 새 방으로 ({ENGINE_LABEL[eng]})</option>
            </optgroup>
          ))}
        </select>
        {isNew && (
          <button className="qa-btn" onClick={() => void pickFolder()} title={cfg.defaultCwd || '작업 폴더 고르기'}>
            <Folder size={14} strokeWidth={1.75} aria-hidden />
            {cfg.defaultCwd ? cfg.defaultCwd.split(/[\\/]/).filter(Boolean).pop() : '폴더 고르기'}
          </button>
        )}
        <button
          className="qa-btn"
          title="화면 일부를 캡처해서 붙여요"
          aria-label="화면 캡처"
          onClick={() => void window.hub.invoke('quick:startCapture')}
        >
          <Camera size={14} strokeWidth={1.75} aria-hidden />
        </button>
        <button className="qa-btn qa-send" disabled={busy || needFolder} onClick={() => void send()}>
          {busy ? '보내는 중…' : '보내기'}
        </button>
      </div>
      {needFolder && <div className="qa-hint">새 방을 만들려면 작업 폴더를 먼저 골라 주세요. (한 번만 고르면 기억해요)</div>}
      {msg && <div className="qa-msg">{msg}</div>}
    </div>
  )
}
