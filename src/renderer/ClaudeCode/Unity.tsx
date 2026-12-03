// [cc/unity] Unity 연결: a "Unity" chip in the room header (only when the room's work folder is a Unity project) and
// the checklist panel (① Unity CLI ② com.unity.pipeline ③ 에디터 상태 ④ AI 안내 ⑤ 승인 규칙).
// Every command runs in main (cc:unityAction) and only after the user pressed the confirm button here; the renderer
// sends nothing but the room id and a fixed action name.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { CcRoom, CcUnityAction, CcUnityActionResult, CcUnityDetect, CcUnityStatus } from '../../shared/ipc'
import { Boxes, X } from 'lucide-react'
import { useOverlay } from '../layout/overlay'
import { setPrefill } from './drafts'
import { Ic } from './icons'

// ---------- detection (files only; cached per room + folder) ----------

const detected = new Map<string, CcUnityDetect>()

export function useUnityDetect(room: CcRoom): CcUnityDetect | null {
  const key = `${room.id}|${room.cwd}`
  const [d, setD] = useState<CcUnityDetect | null>(detected.get(key) ?? null)
  useEffect(() => {
    if (room.engine !== 'claude' && room.engine !== 'codex') return setD(null)
    const hit = detected.get(key)
    if (hit) return setD(hit)
    setD(null)
    let alive = true
    window.hub
      .invoke('cc:unityDetect', { roomId: room.id })
      .then((r) => {
        detected.set(key, r)
        if (alive) setD(r)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [key, room.engine, room.id])
  return d
}

/** Header chip: shown only for a Unity project folder. */
/** chip light: the editor's real connection (checked on open, every minute and when the app window gets focus) */
type ChipState = CcUnityStatus['editor']['state'] | 'noCli'
const CHIP_STATE: Record<ChipState, { cls: string; text: string }> = {
  ready: { cls: ' on', text: '에디터 연결됨' },
  busy: { cls: ' warn', text: '에디터가 불러오는 중·컴파일 중' },
  pipelinePending: { cls: ' warn', text: '에디터가 연결 패키지를 불러오는 중' },
  dialog: { cls: ' warn', text: '에디터에 대화상자가 떠 있음' },
  safeMode: { cls: ' bad', text: '안전 모드 (컴파일 오류)' },
  closed: { cls: '', text: '에디터 꺼짐' },
  error: { cls: '', text: '상태 확인 실패' },
  unknown: { cls: '', text: '에디터 상태를 알 수 없음' },
  noCli: { cls: '', text: 'Unity CLI 없음 (눌러서 ① 에서 설치)' }
}

export function UnityChip({ room, onOpen }: { room: CcRoom; onOpen: () => void }): React.JSX.Element | null {
  const d = useUnityDetect(room)
  const [editor, setEditor] = useState<ChipState | null>(null)
  const isUnity = !!d?.isUnity
  useEffect(() => {
    setEditor(null) // another room: never show the previous room's light while this one is checked
    if (!isUnity) return
    let alive = true
    let busy = false
    const check = (): void => {
      if (busy || document.hidden) return
      busy = true
      window.hub
        .invoke('cc:unityStatus', { roomId: room.id, editor: true })
        .then((s) => alive && setEditor(s.cli.installed ? s.editor.state : 'noCli'))
        .catch(() => alive && setEditor('error'))
        .finally(() => {
          busy = false
        })
    }
    check()
    const t = setInterval(check, 60_000)
    window.addEventListener('focus', check)
    return () => {
      alive = false
      clearInterval(t)
      window.removeEventListener('focus', check)
    }
  }, [isUnity, room.id])
  if (!d?.isUnity) return null
  const st = editor ? CHIP_STATE[editor] : null
  return (
    <button
      className={`cc-chip cc-chip-btn cc-chip-unity${st?.cls ?? ''}`}
      title={`Unity: ${st?.text ?? '확인 중…'}${room.unityHint ? '\nAI 안내: 켜짐' : '\nAI 안내: 꺼짐 (눌러서 ④ 에서 켤 수 있어요)'}\n프로젝트: ${d.projectPath}${d.editorVersion ? ` (Unity ${d.editorVersion})` : ''}`}
      onClick={onOpen}
    >
      <Ic icon={Boxes} size="xs" />
      Unity
    </button>
  )
}

// ---------- panel ----------

type Mark = 'ok' | 'bad' | 'wait' | 'off'
const MARK_TEXT: Record<Mark, string> = { ok: '✓', bad: '✗', wait: '…', off: '–' }

const EDITOR_TEXT: Record<CcUnityStatus['editor']['state'], { mark: Mark; text: string }> = {
  ready: { mark: 'ok', text: '연결됨. AI 가 에디터에 명령을 보낼 수 있어요.' },
  closed: { mark: 'bad', text: '에디터가 꺼져 있어요. [에디터 열기]를 누르면 이 프로젝트에 맞는 Unity 버전으로 열어요.' },
  busy: { mark: 'wait', text: '에디터가 불러오는 중이거나 컴파일 중이에요. 잠시 뒤 [다시 확인]을 눌러 주세요.' },
  dialog: { mark: 'bad', text: 'Unity 에디터에 대화상자가 떠 있어서 기다리고 있어요. 에디터 창에서 대화상자를 닫아 주세요.' },
  safeMode: { mark: 'bad', text: '안전 모드예요. 코드에 컴파일 오류가 있어서 에디터가 기능을 막아 두었어요. 오류부터 고쳐야 해요.' },
  pipelinePending: { mark: 'wait', text: '에디터가 연결 패키지(com.unity.pipeline)를 불러오는 중이에요. 잠시 뒤 다시 확인해 주세요.' },
  error: { mark: 'bad', text: '상태를 확인하지 못했어요.' },
  unknown: { mark: 'off', text: '먼저 ① Unity CLI 가 있어야 확인할 수 있어요.' }
}

const ACTION_LABEL: Record<CcUnityAction, string> = {
  installCli: 'Unity CLI 설치',
  installPipeline: '연결 패키지 설치',
  openEditor: '에디터 열기',
  setupSkill: 'AI 용 Unity 안내서(skill) 설치',
  upgradePipeline: '연결 패키지 올리기'
}

const ACTION_NOTE: Record<CcUnityAction, string> = {
  installCli: 'Unity 공식 설치 스크립트를 인터넷에서 받아 PowerShell 로 실행해요. 몇 분 걸릴 수 있어요.',
  installPipeline: '프로젝트의 Packages/manifest.json 에 com.unity.pipeline 패키지를 추가해요. 에디터를 열기 전에 하는 게 좋아요.',
  openEditor: '이 프로젝트를 맞는 버전의 Unity 에디터로 열어요. 처음 열 땐 오래 걸릴 수 있어요.',
  setupSkill: 'Unity CLI 가 AI(Claude Code / Codex)용 Unity 사용 안내서를 설치해요. 정확히 어디에 무엇을 쓰는지는 Unity CLI 가 정해요.',
  upgradePipeline:
    '프로젝트의 com.unity.pipeline 패키지를 새 버전으로 올려요. 프로젝트 파일(Packages/manifest.json 등)이 바뀌어요. 에디터가 열려 있으면 패키지를 다시 불러와요.'
}

const POLL_MS = 5000
const POLL_MAX = 24

function Step({
  n,
  mark,
  title,
  children
}: {
  n: string
  mark: Mark
  title: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section className={`cc-unity-step ${mark}`}>
      <div className="cc-unity-step-head">
        <span className={`cc-unity-mark ${mark}`} aria-label={mark}>
          {MARK_TEXT[mark]}
        </span>
        <b>
          {n} {title}
        </b>
      </div>
      <div className="cc-unity-step-body">{children}</div>
    </section>
  )
}

export function UnityDialog({
  room,
  onClose,
  onOpenRules
}: {
  room: CcRoom
  onClose: () => void
  onOpenRules?: () => void
}): React.JSX.Element {
  useOverlay(true) // web views draw on top of app UI otherwise
  const [st, setSt] = useState<CcUnityStatus | null>(null)
  const [checking, setChecking] = useState(false)
  const [editorChecking, setEditorChecking] = useState(false)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState<CcUnityAction | null>(null)
  const [running, setRunning] = useState<CcUnityAction | null>(null)
  const [result, setResult] = useState<{ action: CcUnityAction; r: CcUnityActionResult } | null>(null)
  const [hintBusy, setHintBusy] = useState(false)
  const [polling, setPolling] = useState(false)
  const alive = useRef(true)
  const poll = useRef<{ timer: number; n: number } | null>(null)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (poll.current) window.clearTimeout(poll.current.timer)
    }
  }, [])

  useEffect(() => {
    const esc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (confirm) setConfirm(null)
      else onClose()
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose, confirm])

  /** files + CLI first (fast), then `unity status` */
  const check = useCallback(async (): Promise<CcUnityStatus | null> => {
    setChecking(true)
    setError('')
    try {
      const quick = await window.hub.invoke('cc:unityStatus', { roomId: room.id })
      if (!alive.current) return null
      setSt(quick)
      if (!quick.cli.installed) return quick
      setEditorChecking(true)
      const full = await window.hub.invoke('cc:unityStatus', { roomId: room.id, editor: true })
      if (alive.current) setSt(full)
      return full
    } catch (e) {
      if (alive.current) setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
      return null
    } finally {
      if (alive.current) {
        setChecking(false)
        setEditorChecking(false)
      }
    }
  }, [room.id])

  useEffect(() => {
    void check()
  }, [check])

  /** after [에디터 열기]: check again every 5 s until the editor answers (at most 2 minutes) */
  const startPoll = (): void => {
    if (poll.current) window.clearTimeout(poll.current.timer)
    poll.current = { timer: 0, n: 0 }
    setPolling(true)
    const tick = async (): Promise<void> => {
      if (!alive.current || !poll.current) return
      poll.current.n++
      const s = await check()
      const st = s?.editor.state
      if (!alive.current || !poll.current) return
      if (st === 'ready' || st === 'safeMode' || st === 'dialog' || poll.current.n >= POLL_MAX) {
        poll.current = null
        setPolling(false)
        return
      }
      poll.current.timer = window.setTimeout(() => void tick(), POLL_MS)
    }
    poll.current.timer = window.setTimeout(() => void tick(), POLL_MS)
  }

  const run = async (action: CcUnityAction): Promise<void> => {
    setConfirm(null)
    setRunning(action)
    setResult(null)
    try {
      const r = await window.hub.invoke('cc:unityAction', { roomId: room.id, action })
      if (!alive.current) return
      setResult({ action, r })
      if (action === 'openEditor' && r.ok) startPoll()
      else await check()
    } catch (e) {
      if (alive.current) setResult({ action, r: { ok: false, output: '', error: (e as Error).message } })
    } finally {
      if (alive.current) setRunning(null)
    }
  }

  const setHint = async (on: boolean): Promise<void> => {
    setHintBusy(true)
    try {
      await window.hub.invoke('cc:unitySetHint', { roomId: room.id, on })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      if (alive.current) setHintBusy(false)
    }
  }

  const askFix = (): void => {
    if (!st?.fixPrompt) return
    setPrefill(room.id, st.fixPrompt)
    onClose()
  }

  const btn = (action: CcUnityAction, label = ACTION_LABEL[action], primary = true): React.JSX.Element => (
    <button
      className={`cx-btn${primary ? ' primary' : ''}`}
      disabled={!!running || checking || !st}
      onClick={() => setConfirm(action)}
    >
      {running === action ? '진행 중…' : label}
    </button>
  )

  const resultFor = (action: CcUnityAction): React.JSX.Element | null =>
    result?.action === action ? (
      <div className={`cc-unity-result${result.r.ok ? ' ok' : ' bad'}`}>
        <p>{result.r.ok ? '끝났어요.' : result.r.error || '실패했어요.'}</p>
        {result.r.output && <pre>{result.r.output}</pre>}
      </div>
    ) : null

  const cliMark: Mark = !st ? 'wait' : st.cli.installed ? 'ok' : 'bad'
  const pipeMark: Mark = !st ? 'wait' : st.pipeline.installed ? 'ok' : 'bad'
  const ed = st?.editor
  const edInfo = ed ? EDITOR_TEXT[ed.state] : null
  const edMark: Mark = !st || editorChecking ? 'wait' : (edInfo?.mark ?? 'off')
  const hintOn = !!room.unityHint
  const codexReadOnly = room.engine === 'codex' && room.permission === 'read'
  const aiName = room.engine === 'codex' ? 'Codex' : 'Claude'

  return (
    <div className="cx-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cx-modal cc-dialog cc-unity" role="dialog" aria-label="Unity 연결">
        <div className="cx-head">
          <h2>Unity 연결 · {room.name}</h2>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc)" onClick={onClose}>
            <Ic icon={X} size="md" />
          </button>
        </div>
        <div className="cc-dialog-body">
          <p className="cx-hint">
            {aiName} 가 공식 Unity CLI(<code>unity</code> 명령)로 Unity 에디터를 직접 다룰 수 있게 준비해요. 위에서부터
            차례로 눌러 주세요. 버튼을 누르기 전에는 아무것도 실행하지 않아요.
          </p>
          {st && (
            <p className="cx-hint cc-unity-proj">
              프로젝트: <code>{st.projectPath}</code>
              {st.editorVersion && ` · Unity ${st.editorVersion}`}
            </p>
          )}
          {error && <p className="cx-warn">{error}</p>}

          <Step n="①" mark={cliMark} title="Unity CLI 설치">
            {st?.cli.installed ? (
              <p>설치돼 있어요{st.cli.version ? ` (${st.cli.version})` : ''}.</p>
            ) : (
              <>
                <p>Unity 를 명령으로 다루는 공식 프로그램이에요. 아직 이 PC 에서 찾지 못했어요.</p>
                {btn('installCli', '설치')}
              </>
            )}
            {resultFor('installCli')}
          </Step>

          <Step n="②" mark={pipeMark} title="연결 패키지 (com.unity.pipeline)">
            {st?.pipeline.installed ? (
              <>
                <p>프로젝트에 들어 있어요 ({st.pipeline.version}).</p>
                {st.pipeline.outdated && st.cli.installed && (
                  <div className="cc-unity-row">
                    <span>새 버전 {st.pipeline.latest} 있음</span>
                    {btn('upgradePipeline', '올리기', false)}
                  </div>
                )}
              </>
            ) : (
              <>
                <p>에디터가 CLI 의 명령을 받으려면 이 패키지가 프로젝트에 있어야 해요.</p>
                {st?.cli.installed ? btn('installPipeline', '설치') : <p className="cx-hint">① 을 먼저 해 주세요.</p>}
              </>
            )}
            {resultFor('installPipeline')}
            {resultFor('upgradePipeline')}
          </Step>

          <Step n="③" mark={edMark} title="에디터 상태">
            <p>{editorChecking ? '확인 중…' : edInfo?.text ?? '확인 중…'}</p>
            {ed && ed.state === 'error' && ed.message && <p className="cx-warn">{ed.message}</p>}
            {ed && ed.state === 'safeMode' && (
              <>
                <p>
                  컴파일 오류 {ed.compileErrorCount || ed.compileErrors.length}개
                  {ed.compileErrors.length === 0 && ' (목록은 받지 못했어요)'}
                </p>
                {ed.compileErrors.length > 0 && (
                  <ul className="cc-unity-errors">
                    {ed.compileErrors.slice(0, 8).map((x, i) => (
                      <li key={i}>{x}</li>
                    ))}
                    {ed.compileErrors.length > 8 && <li>… 그 밖에 {ed.compileErrors.length - 8}개</li>}
                  </ul>
                )}
                {st?.fixPrompt && (
                  <button className="cx-btn" onClick={askFix} title="오류 내용을 입력창에 넣어요. 보내기는 직접 눌러요.">
                    AI 에게 고쳐 달라고 하기
                  </button>
                )}
              </>
            )}
            <div className="cc-unity-row">
              {st?.cli.installed && (ed?.state === 'closed' || ed?.state === 'error') && btn('openEditor')}
              <button className="cx-btn" disabled={checking || !!running} onClick={() => void check()}>
                {checking ? '확인 중…' : '다시 확인'}
              </button>
              {polling && <span className="cx-hint">에디터가 열릴 때까지 5초마다 확인해요…</span>}
            </div>
            {resultFor('openEditor')}
          </Step>

          <Step n="④" mark={hintOn ? 'ok' : 'off'} title="AI 안내 켜기 (이 방만)">
            <p>
              켜면 이 방에서 {aiName} 에게 Unity 사용 규칙(먼저 상태 확인, unity command 로 조종, 에디터가 열려 있으면 장면
              파일을 손으로 고치지 않기 등)을 함께 보내요. 다음 메시지부터 적용돼요.
            </p>
            <label className="cc-unity-toggle">
              <input type="checkbox" checked={hintOn} disabled={hintBusy} onChange={(e) => void setHint(e.target.checked)} />
              AI 안내 {hintOn ? '켜짐' : '꺼짐'}
            </label>
            {codexReadOnly && (
              <p className="cx-warn">
                이 Codex 방은 '읽기만' 권한이에요. Unity 조종 명령은 막힐 수 있어요. 방 설정에서 '수정 가능'으로 바꿔 주세요.
              </p>
            )}
            <details className="cc-unity-more">
              <summary>더 하기 (선택): AI 용 Unity 안내서(skill) 설치</summary>
              <p className="cx-hint">{ACTION_NOTE.setupSkill} 실패해도 위 기능은 그대로 써요.</p>
              {st?.cli.installed ? btn('setupSkill', `안내서 설치 (${aiName})`, false) : <p className="cx-hint">① 을 먼저 해 주세요.</p>}
              {resultFor('setupSkill')}
            </details>
            {st?.optionsFile && <p className="cx-hint">안내 문구는 {st.optionsFile} 파일로 바꿀 수 있어요.</p>}
          </Step>

          {room.engine === 'claude' && (
            <Step n="⑤" mark="off" title="승인 규칙 (선택)">
              <p>
                Claude 가 unity 명령을 쓸 때마다 승인 카드가 떠요. 매번 묻지 않게 하려면 승인 규칙의 추천 묶음에서 'Unity 상태
                확인 허용' 또는 'Unity 조종 허용'을 추가하세요.
              </p>
              {onOpenRules && (
                <button
                  className="cx-btn"
                  onClick={() => {
                    onClose()
                    onOpenRules()
                  }}
                >
                  승인 규칙 열기
                </button>
              )}
            </Step>
          )}
        </div>
        <div className="cc-dialog-foot">
          <span style={{ flex: 1 }} />
          <button className="cx-btn primary" onClick={onClose}>
            닫기
          </button>
        </div>

        {confirm && st && (
          <div className="cc-unity-confirm" role="alertdialog" aria-label={`${ACTION_LABEL[confirm]} 확인`}>
            <div className="cc-unity-confirm-box">
              <b>{ACTION_LABEL[confirm]}</b>
              <p>{ACTION_NOTE[confirm]}</p>
              <p className="cx-hint">실행할 명령:</p>
              <pre>{st.commands[confirm]}</pre>
              <div className="cc-unity-row">
                <span style={{ flex: 1 }} />
                <button className="cx-btn" onClick={() => setConfirm(null)}>
                  취소
                </button>
                <button className="cx-btn primary" onClick={() => void run(confirm)}>
                  실행
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
