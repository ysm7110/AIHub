// [custom] Settings modal: general, services, layout presets, shortcuts, usage, theme, API.
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDown, ArrowUp, Plus, TriangleAlert } from 'lucide-react'
import { isCliKind, type BackupInfo, type LayoutState, type ZoomInfo, type ServiceRow, type SettingsKey, type SettingsSnapshot } from '../../shared/ipc'
import type { CcAgyInfo, CcCliMode, CcCliSetupInfo, CcCliSetupState, CcCliTool } from '../../shared/ipc' // [cc] CLI 설치·로그인 줄
import { Fold, RoomCommonSettings } from '../ClaudeCode/CommonSettings'
import { useOverlay } from '../layout/overlay'
import { UpdatePanel } from '../Update/UpdatePanel'
import { useUpdateStatus } from '../Update/useUpdate'
import { AlertsSection } from './AlertsSection'
import { Modal } from './Modal'
import { QuickSettings } from './QuickSettings'
import { applyTheme, DARK_VARS, LIGHT_VARS, THEME_FIELDS, withDerived } from './theme'

const SECTIONS = [
  { id: 'general', label: '일반' },
  { id: 'services', label: '서비스' },
  { id: 'layout', label: '레이아웃 프리셋' },
  { id: 'shortcuts', label: '단축키' },
  { id: 'alerts', label: '알림·소리' },
  { id: 'usage', label: '사용량' },
  { id: 'theme', label: '테마' },
  { id: 'api', label: 'API' }
] as const
type SectionId = (typeof SECTIONS)[number]['id']

interface Props {
  initialSection?: string
  /** a folded line of the first section to show opened ('roomCommon': 방 설정의 [열기]) */
  initialOpen?: string
  onClose: () => void
}

export function SettingsPanel({ initialSection, initialOpen, onClose }: Props): React.JSX.Element {
  const [section, setSection] = useState<SectionId>(
    SECTIONS.some((s) => s.id === initialSection) ? (initialSection as SectionId) : 'general'
  )
  const [cfg, setCfg] = useState<SettingsSnapshot | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])

  useEffect(() => {
    void window.hub.invoke('custom:getSettings').then(setCfg)
  }, [])

  const save = useCallback(async (key: SettingsKey, value: Record<string, unknown>) => {
    const res = await window.hub.invoke('custom:setSettings', { key, value })
    setCfg(res.settings)
    setWarnings(res.warnings)
    return res
  }, [])

  return (
    <Modal title="설정" onClose={onClose}>
      <nav className="cx-nav">
        {SECTIONS.filter((s) => s.id !== 'api' || section === 'api' || cfg?.general.showApi).map((s) => (
          <button key={s.id} className={section === s.id ? 'on' : ''} onClick={() => setSection(s.id)}>
            {s.label}
          </button>
        ))}
      </nav>
      <div className="cx-section">
        {!cfg ? (
          <div className="cx-hint">불러오는 중…</div>
        ) : (
          <>
            {section === 'general' && <General cfg={cfg} save={save} openFold={initialOpen} />}
            {section === 'services' && <Services cfg={cfg} save={save} />}
            {section === 'layout' && <LayoutPresets />}
            {section === 'shortcuts' && <Shortcuts cfg={cfg} save={save} warnings={warnings} />}
            {section === 'alerts' && <AlertsSection />}
            {section === 'usage' && <Usage cfg={cfg} save={save} />}
            {section === 'theme' && <Theme cfg={cfg} save={save} />}
            {section === 'api' && <Api cfg={cfg} save={save} />}
          </>
        )}
      </div>
    </Modal>
  )
}

type Save = (key: SettingsKey, value: Record<string, unknown>) => Promise<{ warnings: string[] }>
interface SectionProps {
  cfg: SettingsSnapshot
  save: Save
}

function General({ cfg, save, openFold }: SectionProps & { openFold?: string }): React.JSX.Element {
  const upd = useUpdateStatus()
  const dev = upd ? !upd.build.packaged : false // unknown yet = not shown
  return (
    <>
      <h3>일반</h3>
      <div className="cx-row">
        <label className="cx-check grow">
          <input
            type="checkbox"
            checked={cfg.general.startup}
            onChange={(e) => void save('general', { startup: e.target.checked })}
          />
          컴퓨터를 켤 때 AI Hub 자동 실행
        </label>
      </div>
      <p className="cx-hint">설치된 앱에서만 적용돼요. 개발 중에는 설정값만 저장됩니다.</p>
      <div className="cx-row">
        <label className="cx-check grow">
          <input
            type="checkbox"
            checked={cfg.general.closeToTray}
            onChange={(e) => void save('general', { closeToTray: e.target.checked })}
          />
          창을 닫으면 종료하지 않고 트레이(작업 표시줄 오른쪽 아래)로 보내기
        </label>
      </div>
      {dev && <p className="cx-hint">개발 모드(dev.bat)에서는 항상 창을 닫으면 종료돼요.</p>}
      <ZoomRow />
      <VersionRow />
      <BackupRow />
      <RoomCommonSettings startOpen={openFold === 'roomCommon'} />
      <Fold
        id="cx-advanced"
        label="고급 (문제 원인 찾기)"
        warn={cfg.general.focusDiag ? '켜져 있음' : undefined}
        tip="평소에는 건드리지 않아도 돼요. 문제 원인을 찾을 때만 열어 보세요."
      >
        <div className="cx-row">
          <label className="cx-check grow">
            <input type="checkbox" checked={!!cfg.general.focusDiag} onChange={(e) => void save('general', { focusDiag: e.target.checked })} />
            포커스 진단: 글을 치다가 입력창이 풀릴 때, 그 순간 어떤 프로그램이 앞에 나왔는지 기록하기
          </label>
          <button className="cx-btn" onClick={() => void window.hub.invoke('shell:focusDiagOpen')}>
            기록 파일 보기
          </button>
        </div>
        <p className="cx-hint">
          원인을 찾을 때만 켜 두세요. 이 PC의 기록 파일(focus-diag.log)에 프로그램 이름, 창 제목(앞 80자), 화면 요소 이름이 남아요. AI Hub 에 입력한 글은 읽지 않지만, 다른 프로그램의 창 제목에 문서 이름이나 검색어가 들어 있으면 그 부분은 기록돼요.
        </p>
        <div className="cx-row">
          <label className="cx-check grow">
            <input type="checkbox" checked={!!cfg.general.showApi} onChange={(e) => void save('general', { showApi: e.target.checked })} />
            API 설정 메뉴 보이기 (왼쪽 메뉴 맨 아래)
          </label>
        </div>
      </Fold>
      <QuickSettings />
    </>
  )
}

/** [shell] 앱 배율: remembered per monitor (main: windows/monitor.ts). Ctrl+= / Ctrl+- / Ctrl+0 too. */
function ZoomRow(): React.JSX.Element {
  const [z, setZ] = useState<ZoomInfo | null>(null)
  useEffect(() => {
    void window.hub.invoke('shell:zoomGet').then(setZ)
    return window.hub.on('shell:zoom', setZ)
  }, [])
  return (
    <>
      <div className="cx-row">
        <span className="grow">
          화면 배율 (이 모니터){z?.monitorLabel ? <span className="cx-hint"> · 지금 모니터 {z.monitorLabel}</span> : null}
        </span>
        <select
          className="cx-input"
          value={z?.pct ?? 100}
          aria-label="화면 배율"
          onChange={(e) => void window.hub.invoke('shell:zoomSet', { pct: Number(e.target.value) }).then(setZ)}
        >
          {(z?.steps ?? [100]).map((p) => (
            <option key={p} value={p}>
              {p}%{p === 100 ? ' (기본)' : ''}
            </option>
          ))}
        </select>
      </div>
      <p className="cx-hint">모니터마다 따로 기억해요. 단축키는 단축키 탭에서 바꿀 수 있어요. 웹사이트 화면(Claude·ChatGPT 등)은 포함되지 않아요.</p>
    </>
  )
}

/** The version and the update panel, also reachable from Settings (the tab bar chip is shortened on narrow screens). */
function VersionRow(): React.JSX.Element | null {
  const st = useUpdateStatus()
  const [open, setOpen] = useState(false)
  if (!st) return null
  const b = st.build
  return (
    <>
      <div className="cx-row">
        <span className="grow">
          앱 버전 · {b.packaged || b.mode === 'team' ? `v${b.version}` : '개발 모드'}
          {b.shortCommit && b.mode !== 'team' ? ` · ${b.shortCommit}` : ''}
        </span>
        <button className="cx-btn" onClick={() => setOpen(true)}>
          업데이트 확인
        </button>
      </div>
      {open && (
        <Modal title="앱 업데이트" onClose={() => setOpen(false)}>
          <UpdatePanel />
        </Modal>
      )}
    </>
  )
}

function BackupRow(): React.JSX.Element {
  const [info, setInfo] = useState<BackupInfo | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    void window.hub.invoke('shell:backupInfo').then(setInfo)
  }, [])

  const backupNow = async (): Promise<void> => {
    setBusy(true)
    setError('')
    const r = await window.hub.invoke('shell:backupNow')
    setInfo(r)
    if (!r.ok) setError(r.error ?? '백업하지 못했어요.')
    setBusy(false)
  }

  const when = info?.lastAt ? new Date(info.lastAt).toLocaleString('ko-KR') : '아직 없음'
  return (
    <>
      <div className="cx-row">
        <span className="grow">
          자동 백업 · 마지막 {when} · 보관 {info?.count ?? 0}개
        </span>
        <button className="btn" disabled={busy} onClick={() => void backupNow()}>
          {busy ? '백업 중…' : '지금 백업'}
        </button>
        <button className="btn" onClick={() => void window.hub.invoke('shell:backupOpenFolder')}>
          폴더 열기
        </button>
      </div>
      <p className="cx-hint">방 기록과 설정을 하루 한 번 복사해 최근 7개를 보관해요. 로그인 정보는 들어가지 않아요.</p>
      {error && <p className="cx-hint">{error}</p>}
    </>
  )
}

function Services({ cfg, save }: SectionProps): React.JSX.Element {
  const [rows, setRows] = useState<ServiceRow[]>([])
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('https://')
  const [hosts, setHosts] = useState('')
  const [error, setError] = useState('')

  const reload = useCallback(() => void window.hub.invoke('custom:listServices').then(setRows), [])
  useEffect(reload, [reload])
  const cli = useCliSetup(reload)

  const persist = async (next: ServiceRow[]): Promise<void> => {
    setRows(next)
    await save('services', { order: next.map((r) => r.id), hidden: next.filter((r) => r.hidden).map((r) => r.id) })
  }
  const move = (i: number, d: -1 | 1): void => {
    const next = [...rows]
    const j = i + d
    if (j < 0 || j >= next.length) return
    ;[next[i], next[j]] = [next[j], next[i]]
    void persist(next)
  }
  const toggle = (i: number): void => void persist(rows.map((r, k) => (k === i ? { ...r, hidden: !r.hidden } : r)))
  const remove = async (r: ServiceRow): Promise<void> => {
    if (!window.confirm(`'${r.name}' 서비스를 삭제할까요?`)) return
    setRows(await window.hub.invoke('custom:removeService', { id: r.id }))
  }
  const setMode = async (r: ServiceRow, openMode: 'embedded' | 'external'): Promise<void> => {
    setRows(await window.hub.invoke('custom:setOpenMode', { id: r.id, openMode }))
  }
  const isGoogle = (u: string): boolean => {
    try {
      return /(^|\.)google\.com$/.test(new URL(u).hostname)
    } catch {
      return false
    }
  }
  const add = async (): Promise<void> => {
    const res = await window.hub.invoke('custom:addService', {
      name,
      url,
      allowedHosts: hosts.split(/[\s,]+/).filter(Boolean)
    })
    setRows(res.services)
    if (!res.ok) return setError(res.error ?? '추가하지 못했어요.')
    setError('')
    setAdding(false)
    setName('')
    setUrl('https://')
    setHosts('')
  }
  void cfg

  return (
    <>
      <h3>서비스</h3>
      {rows.map((r, i) => (
        <Fragment key={r.id}>
        <div className="cx-row">
          <label
            className={`cx-check grow${r.off ? ' cx-dim' : ''}`}
            title={r.url}
          >
            <input type="checkbox" checked={!r.hidden} disabled={r.off} onChange={() => toggle(i)} aria-label={`${r.name} 표시`} />
            {r.name}
            {r.userAdded && <span className="cx-tag">직접 추가</span>}
          </label>
          <button className="cx-btn cx-small" disabled={i === 0 || r.off} onClick={() => move(i, -1)} aria-label="위로" title="위로">
            <ArrowUp size={14} strokeWidth={1.75} aria-hidden />
          </button>
          <button className="cx-btn cx-small" disabled={i === rows.length - 1 || r.off} onClick={() => move(i, 1)} aria-label="아래로" title="아래로">
            <ArrowDown size={14} strokeWidth={1.75} aria-hidden />
          </button>
          {CLI_TOOL_OF[r.kind ?? ''] && <CliCell tool={CLI_TOOL_OF[r.kind ?? '']!} cli={cli} />}
          {!isCliKind(r.kind) && (
            <select
              className="cx-select"
              value={r.openMode ?? 'embedded'}
              onChange={(e) => void setMode(r, e.target.value as 'embedded' | 'external')}
              aria-label={`${r.name} 열기 방식`}
              title="열기 방식"
            >
              <option value="embedded">열기: 앱 안</option>
              <option value="external">열기: 기본 브라우저</option>
            </select>
          )}
          {r.userAdded && (
            <button className="cx-btn cx-small danger" onClick={() => void remove(r)}>
              삭제
            </button>
          )}
        </div>
        {!isCliKind(r.kind) && (r.loginHint || isGoogle(r.url)) && (
          <p className="cx-hint">{r.loginHint ?? 'Google 계정 로그인은 앱 안에서 막힐 수 있어요.'}</p>
        )}
        {CLI_TOOL_OF[r.kind ?? ''] && <CliLines tool={CLI_TOOL_OF[r.kind ?? '']!} cli={cli} />}
        </Fragment>
      ))}
      <p className="cx-hint">체크를 끄면 탭에서 숨겨져요. 기본 서비스는 삭제 대신 숨길 수 있어요.</p>
      {cli.asking && (
        <AgyConfirm
          terms={cli.asking.terms}
          title={cli.asking.text['confirm.title'] ?? ''}
          yes={cli.asking.text['confirm.yes'] ?? ''}
          no={cli.asking.text['confirm.no'] ?? ''}
          onYes={() => void cli.agree()}
          onNo={() => cli.setAsking(null)}
        />
      )}
      {!adding ? (
        <button className="cx-btn" style={{ marginTop: 10 }} onClick={() => setAdding(true)}>
          <Plus size={14} strokeWidth={1.75} aria-hidden />
          새 서비스 추가
        </button>
      ) : (
        <div className="cx-form">
          <label>
            이름
            <input className="cx-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="예: Perplexity" />
          </label>
          <label>
            주소 (https://…)
            <input className="cx-input" value={url} onChange={(e) => setUrl(e.target.value)} />
          </label>
          <label>
            허용할 사이트 주소 (선택, 띄어쓰기로 구분. 비우면 위 주소의 도메인만 허용)
            <input className="cx-input" value={hosts} onChange={(e) => setHosts(e.target.value)} placeholder="example.com *.example.com" />
          </label>
          <p className="cx-hint">사용량은 보낸 메시지 수로 셉니다.</p>
          {error && <p className="cx-warn">{error}</p>}
          <div className="cx-actions">
            <button className="cx-btn primary" onClick={() => void add()}>
              추가
            </button>
            <button className="cx-btn" onClick={() => setAdding(false)}>
              취소
            </button>
          </div>
        </div>
      )}
    </>
  )
}

// ---------- [cc] CLI 세 줄: 설치·로그인 (main 의 cc:cliSetup* 상태를 보여 주기만 함) ----------

const CLI_TOOL_OF: Record<string, CcCliTool | undefined> = {
  'claude-code': 'claude',
  codex: 'codex',
  antigravity: 'antigravity'
}
type Tone = 'wait' | 'ask' | 'ok' | 'problem'
const toneOf = (s: CcCliSetupState['status']): Tone =>
  s === 'ready' ? 'ok' : s === 'failed' ? 'problem' : s === 'loginNeeded' || s === 'open' ? 'ask' : 'wait'

/** the state of the three CLI rows. Reads once when the services screen opens, again after Antigravity on/off,
 *  and follows cc:cliSetupEvent only while this screen is open. The renderer sends only tool + mode. */
function useCliSetup(reloadRows: () => void) {
  const [info, setInfo] = useState<CcCliSetupInfo | null>(null)
  const [errors, setErrors] = useState<Partial<Record<CcCliTool, string>>>({})
  const [pending, setPending] = useState(false)
  const [asking, setAsking] = useState<CcAgyInfo | null>(null)
  const [fixing, setFixing] = useState<CcCliTool | null>(null)

  const load = useCallback(async (refresh: boolean, tool?: CcCliTool): Promise<void> => {
    try {
      setInfo(await window.hub.invoke('cc:cliSetupInfo', tool ? { refresh, tool } : { refresh }))
    } catch {
      /* 못 읽으면 줄에 아무것도 안 보여요 */
    }
  }, [])

  useEffect(() => {
    void load(true)
    const off = window.hub.on('cc:cliSetupEvent', (s: CcCliSetupState) => {
      // the old error of this program goes away when its state changes; the window lock owner comes from main (s.busy)
      setErrors((cur) => (cur[s.tool] ? { ...cur, [s.tool]: '' } : cur))
      setInfo((cur) => (cur ? { ...cur, tools: { ...cur.tools, [s.tool]: s }, busy: s.busy } : cur))
    })
    return off
  }, [load])

  const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')
  const setError = (tool: CcCliTool, msg: string): void => setErrors((cur) => ({ ...cur, [tool]: msg }))

  const run = async (tool: CcCliTool, mode: CcCliMode): Promise<void> => {
    setPending(true)
    setError(tool, '')
    try {
      const r = await window.hub.invoke('cc:cliSetup', { tool, mode })
      setInfo((cur) =>
        cur
          ? { ...cur, tools: { ...cur.tools, [tool]: r.state }, busy: r.state.busy }
          : cur
      )
      // a failed state already shows its message under the row: show the error only when it says something else
      if (!r.ok && r.error && r.error !== r.state.message) setError(tool, r.error)
    } catch (e) {
      setError(tool, errText(e))
    } finally {
      setPending(false)
    }
  }

  const recheck = async (tool: CcCliTool): Promise<void> => {
    setError(tool, '')
    await load(true, tool)
  }

  /** [경로 고치기]: the settings path has no file -> empty it (= find again by itself), then read again */
  const fixPath = async (tool: CcCliTool): Promise<void> => {
    setFixing(tool)
    setError(tool, '')
    try {
      await window.hub.invoke('cc:setExePath', { path: '', engine: tool })
      await load(true, tool)
    } catch (e) {
      setError(tool, errText(e))
    } finally {
      setFixing(null)
    }
  }

  /** [설치하고 켜기]: terms dialog first (texts from cc:agyEnabled) */
  const askTerms = async (): Promise<void> => {
    setError('antigravity', '')
    try {
      setAsking(await window.hub.invoke('cc:agyEnabled'))
    } catch (e) {
      setError('antigravity', errText(e))
    }
  }
  const agree = async (): Promise<void> => {
    setAsking(null)
    setPending(true)
    try {
      await window.hub.invoke('cc:agyAcceptTerms')
      reloadRows()
      await load(true)
    } catch (e) {
      setError('antigravity', errText(e))
      setPending(false)
      return
    }
    setPending(false)
    await run('antigravity', 'install')
  }
  const turnOff = async (): Promise<void> => {
    setPending(true)
    setError('antigravity', '')
    try {
      await window.hub.invoke('cc:setAgyEnabled', { enabled: false })
      reloadRows()
      await load(true)
    } catch (e) {
      setError('antigravity', errText(e))
    } finally {
      setPending(false)
    }
  }

  return { info, errors, pending, asking, setAsking, fixing, run, recheck, fixPath, askTerms, agree, turnOff }
}

type CliSetup = ReturnType<typeof useCliSetup>

/** the status word + one button that take the place of "열기 방식" */
function CliCell({ tool, cli }: { tool: CcCliTool; cli: CliSetup }): React.JSX.Element | null {
  const { info } = cli
  if (!info) return null
  const t = info.text
  const s = info.tools[tool]
  const lock = cli.pending || (!!info.busy && info.busy !== tool) || cli.fixing !== null
  const btn = (label: string | undefined, onClick: () => void, primary = false): React.JSX.Element | null =>
    label ? (
      <button className={`cx-btn cx-small${primary ? ' primary' : ''}`} disabled={lock} onClick={onClick}>
        {label}
      </button>
    ) : null

  let button: React.JSX.Element | null = null
  switch (s.status) {
    case 'missing':
      button = btn(t['button.install'], () => void cli.run(tool, 'install'))
      break
    case 'loginNeeded':
    case 'loginUnknown':
      button = btn(t['button.login'], () => void cli.run(tool, 'login'))
      break
    case 'ready':
      if (tool === 'antigravity') button = btn(t['button.login'], () => void cli.run(tool, 'login'))
      break
    case 'off':
      button = btn(t['button.installOn'], () => void cli.askTerms(), true)
      break
    case 'failed':
      if (s.reason === 'badPath') button = btn(t['button.fixPath'], () => void cli.fixPath(tool))
      else if (s.reason === 'lookup' || s.reason === 'otherUnknown') button = btn(t['button.recheck'], () => void cli.recheck(tool))
      else if (s.reason === 'notFound' || s.reason === 'spawn') button = btn(t['button.reopen'], () => void cli.run(tool, s.mode ?? 'install'))
      else if (s.reason === 'needInstall') button = btn(t['button.install'], () => void cli.run(tool, 'install'))
      break
    default:
      break
  }
  return (
    <>
      <span className="cx-cli-status" data-tone={toneOf(s.status)}>
        {t[`status.${s.status}`] ?? ''}
      </span>
      {button}
    </>
  )
}

/** the one line(s) under a CLI row: window open / failure message, Antigravity on-line + [끄기], refusal text */
function CliLines({ tool, cli }: { tool: CcCliTool; cli: CliSetup }): React.JSX.Element | null {
  const { info } = cli
  if (!info) return null
  const t = info.text
  const s = info.tools[tool]
  const agyOn = tool === 'antigravity' && info.agy.enabled && info.agy.termsAccepted
  const showMsg = (s.status === 'open' || s.status === 'failed') && !!s.message
  const err = cli.errors[tool] && !(showMsg && cli.errors[tool] === s.message) ? cli.errors[tool] : ''
  if (!showMsg && !agyOn && !err) return null
  return (
    <>
      {showMsg && <p className={s.status === 'failed' ? 'cx-warn' : 'cx-hint'}>{s.message}</p>}
      {agyOn && (
        <div className="cx-cli-line">
          <span className="cx-hint">{t['agy.onLine']}</span>
          {t['button.off'] && (
            <button className="cx-btn cx-small" disabled={cli.pending} onClick={() => void cli.turnOff()}>
              {t['button.off']}
            </button>
          )}
        </div>
      )}
      {err && <p className="cx-warn">{err}</p>}
    </>
  )
}

function AgyConfirm(p: {
  terms: string
  title: string
  yes: string
  no: string
  onYes: () => void
  onNo: () => void
}): React.JSX.Element {
  const { onYes, onNo } = p
  useOverlay(true)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const noRef = useRef(onNo)
  noRef.current = onNo
  useEffect(() => {
    cancelRef.current?.focus()
    // Esc closes only this dialog, not the settings window under it
    const esc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      noRef.current()
    }
    window.addEventListener('keydown', esc, true)
    return () => window.removeEventListener('keydown', esc, true)
  }, [])

  return createPortal(
    <div className="cx-backdrop" style={{ zIndex: 110 }} onMouseDown={(e) => e.target === e.currentTarget && onNo()}>
      <div className="cx-modal" style={{ width: 'min(480px, calc(100vw - 48px))', height: 'auto' }} role="alertdialog" aria-label={p.title}>
        <div className="cx-head">
          <h2>{p.title}</h2>
        </div>
        <div className="cx-body" style={{ padding: 16 }}>
          <p style={{ marginTop: 0, lineHeight: 1.6 }}>{p.terms}</p>
          <div className="cx-actions" style={{ justifyContent: 'flex-end' }}>
            <button className="cx-btn danger" onClick={onYes}>
              {p.yes}
            </button>
            <button ref={cancelRef} className="cx-btn" onClick={onNo}>
              {p.no}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}

function LayoutPresets(): React.JSX.Element {
  const [presets, setPresets] = useState<Record<string, LayoutState>>({})
  const [name, setName] = useState('')
  const [msg, setMsg] = useState('')
  useEffect(() => {
    void window.hub.invoke('shell:getState').then((s) => setPresets(s.presets ?? {}))
  }, [])

  const saveCurrent = async (): Promise<void> => {
    if (!name.trim()) return
    const s = await window.hub.invoke('shell:getState')
    setPresets(await window.hub.invoke('shell:savePreset', { name: name.trim(), layout: s.layout }))
    setName('')
  }
  const names = Object.keys(presets)
  return (
    <>
      <h3>레이아웃 프리셋</h3>
      <div className="cx-row">
        <input
          className="cx-input grow"
          value={name}
          maxLength={40}
          placeholder="현재 배치를 저장할 이름"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void saveCurrent()}
        />
        <button className="cx-btn" onClick={() => void saveCurrent()}>
          현재 배치 저장
        </button>
      </div>
      {names.length === 0 && <p className="cx-hint">저장된 프리셋이 없어요.</p>}
      {names.map((n) => (
        <div className="cx-row" key={n}>
          <span className="grow">
            {n} <span className="cx-ok">{presets[n].count}분할</span>
          </span>
          <button
            className="cx-btn cx-small"
            onClick={async () => setMsg((await window.hub.invoke('custom:applyPreset', { name: n })) ? `'${n}' 적용했어요.` : '적용하지 못했어요.')}
          >
            적용
          </button>
          <button
            className="cx-btn cx-small danger"
            onClick={async () => setPresets(await window.hub.invoke('shell:deletePreset', { name: n }))}
          >
            삭제
          </button>
        </div>
      ))}
      {msg && <p className="cx-ok">{msg}</p>}
    </>
  )
}

/** Build an Electron accelerator string from a key event, or '' while only modifiers are held. */
function acceleratorFromEvent(e: React.KeyboardEvent): string {
  const k = e.key
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(k)) return ''
  const names: Record<string, string> = { ' ': 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Escape: 'Escape' }
  const key = names[k] ?? (k.length === 1 ? k.toUpperCase() : k)
  const mods = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean)
  return [...mods, key].join('+')
}

function Shortcuts({ cfg, save, warnings }: SectionProps & { warnings: string[] }): React.JSX.Element {
  const [fail, setFail] = useState('')
  const [jumpFail, setJumpFail] = useState('')
  const [quickFail, setQuickFail] = useState('')
  const [capFail, setCapFail] = useState('')
  useEffect(() => {
    void window.hub.invoke('quick:shortcutStatus').then((s) => {
      setQuickFail(s.quickAsk.ok ? '' : (s.quickAsk.reason ?? '등록 실패'))
      setCapFail(s.quickCapture.ok ? '' : (s.quickCapture.reason ?? '등록 실패'))
    })
    void window.hub.invoke('custom:shortcutStatus').then((s) => setFail(s.ok ? '' : (s.reason ?? '등록 실패')))
    void window.hub.invoke('custom:jumpShortcutStatus').then((s) => setJumpFail(s.ok ? '' : (s.reason ?? '등록 실패')))
  }, [cfg.shortcuts.toggleWindow, cfg.shortcuts.jumpNext, cfg.shortcuts.quickAsk, cfg.shortcuts.quickCapture])

  // 경고는 해당 단축키 줄 안(입력칸 바로 아래)에 붙인다. 어느 줄 것인지는 경고 문장에 든 이름으로 찾는다.
  const NAMES = { toggleWindow: '창 호출', broadcast: '한 번에 보내기', jumpNext: '나를 기다리는 곳으로', quickAsk: '빠른 질문 창', quickCapture: '화면 캡처 질문', zoomIn: '화면 크게', zoomOut: '화면 작게', zoomReset: '화면 배율 100%' } as const
  const fails: Record<string, string> = { toggleWindow: fail, jumpNext: jumpFail, quickAsk: quickFail, quickCapture: capFail }
  const failText = (v: string): string => `단축키를 등록하지 못했어요: ${v} 다른 조합을 눌러 보세요.`
  const rowWarnings = (key: keyof typeof NAMES): string[] => {
    const own = warnings.filter((w) => w.includes(NAMES[key]))
    // 등록 실패는 저장 직후 경고에도 같은 내용이 있으니 겹치면 한 번만 보여 준다
    const showFail = fails[key] && !own.some((w) => w.includes('등록 실패'))
    return [...(showFail ? [failText(fails[key])] : []), ...own]
  }
  const claimed = new Set(Object.keys(NAMES).flatMap((k) => warnings.filter((w) => w.includes(NAMES[k as keyof typeof NAMES]))))
  const field = (key: keyof typeof NAMES, label: string, hint: string): React.JSX.Element => {
    const msgs = rowWarnings(key)
    return (
    <div className={`cx-row${msgs.length ? ' has-warn' : ''}`}>
      <div className="grow">
        {label}
        <p className="cx-hint">{hint}</p>
      </div>
      <input
        className="cx-input cx-kbd"
        readOnly
        value={cfg.shortcuts[key]}
        aria-label={label}
        title="클릭한 뒤 원하는 키 조합을 누르세요"
        onKeyDown={(e) => {
          e.preventDefault()
          const acc = acceleratorFromEvent(e)
          if (acc) void save('shortcuts', { [key]: acc })
        }}
      />
      {msgs.map((m) => (
        <p className="cx-row-warn" role="alert" key={m}>
          <TriangleAlert size={14} strokeWidth={1.75} aria-hidden />
          {m}
        </p>
      ))}
    </div>
    )
  }
  return (
    <>
      <h3>단축키</h3>
      {field('toggleWindow', '창 불러오기 / 숨기기', '다른 프로그램을 쓰는 중에도 동작하는 전체 단축키예요.')}
      {field('jumpNext', '나를 기다리는 곳으로', '승인을 기다리거나 답변이 끝난 AI로 바로 가요. 누를 때마다 다음 곳으로 넘어가요. (다른 프로그램에서도 동작)')}
      {field('quickAsk', '빠른 질문 창', '어디서든 작은 입력창을 열어 Claude Code / Codex 방으로 바로 질문해요. 한 번 더 누르면 닫혀요.')}
      {field('quickCapture', '화면 캡처 질문', '화면에서 영역을 골라 캡처한 뒤, 그 이미지를 붙여서 질문해요. 누를 때만 캡처하고 자동으로는 캡처하지 않아요.')}
      {field('broadcast', '한 번에 보내기 열기', '앱 안에서 쓰는 단축키예요.')}
      {field('zoomIn', '화면 크게', '앱 화면 배율을 한 단계 키워요. Ctrl + 숫자패드 + 도 같이 써요. 모니터마다 따로 기억해요.')}
      {field('zoomOut', '화면 작게', '앱 화면 배율을 한 단계 줄여요.')}
      {field('zoomReset', '화면 배율 100%', '배율을 기본(100%)으로 되돌려요.')}
      <div className="cx-row">
        <div className="grow">탭 이동</div>
        <span className="cx-ok">Ctrl + 1 ~ 9 (바꿀 수 없어요)</span>
      </div>
      {warnings
        .filter((w) => !claimed.has(w))
        .map((w) => (
          <p className="cx-warn with-icon" key={w}>
            <TriangleAlert size={14} strokeWidth={1.75} aria-hidden />
            {w}
          </p>
        ))}
      <p className="cx-hint">입력칸을 클릭한 뒤 원하는 키 조합을 누르면 바로 저장돼요.</p>
    </>
  )
}

function Usage({ cfg, save }: SectionProps): React.JSX.Element {
  const u = cfg.usage
  return (
    <>
      <h3>사용량</h3>
      <div className="cx-row">
        <span className="grow">사용량 확인 간격 (분, 최소 2)</span>
        <input
          className="cx-input"
          type="number"
          min={2}
          style={{ width: 80 }}
          defaultValue={u.intervalMin}
          key={u.intervalMin}
          onBlur={(e) => void save('usage', { intervalMin: Number(e.target.value) })}
        />
      </div>
      <div className="cx-row">
        <span className="grow">알림 기준 (%)</span>
        <input
          className="cx-input"
          type="number"
          min={1}
          max={100}
          style={{ width: 80 }}
          defaultValue={u.alertPct}
          key={u.alertPct}
          onBlur={(e) => void save('usage', { alertPct: Number(e.target.value) })}
        />
      </div>
      <div className="cx-row">
        <label className="cx-check grow">
          <input type="checkbox" checked={u.notify} onChange={(e) => void save('usage', { notify: e.target.checked })} />
          기준을 넘으면 알림 받기
        </label>
      </div>
    </>
  )
}

function Theme({ cfg, save }: SectionProps): React.JSX.Element {
  const { mode, vars } = cfg.theme
  const [draft, setDraft] = useState<Record<string, string>>({ ...DARK_VARS, ...vars })

  const setMode = (m: 'dark' | 'light' | 'custom', v: Record<string, string> = draft): void => {
    applyTheme({ mode: m, vars: v })
    void save('theme', { mode: m, vars: v })
  }
  const edit = (key: string, value: string): void => {
    const next = withDerived({ ...draft, [key]: value })
    setDraft(next)
    applyTheme({ mode: 'custom', vars: next })
    void save('theme', { mode: 'custom', vars: next })
  }
  return (
    <>
      <h3>테마</h3>
      <div className="cx-seg" role="group" aria-label="테마 선택">
        <button className={mode === 'dark' ? 'on' : ''} onClick={() => setMode('dark')}>
          다크
        </button>
        <button className={mode === 'light' ? 'on' : ''} onClick={() => setMode('light')}>
          라이트
        </button>
        <button className={mode === 'custom' ? 'on' : ''} onClick={() => setMode('custom')}>
          내 색상
        </button>
      </div>
      {mode === 'custom' && (
        <>
          <div className="cx-swatches">
            {THEME_FIELDS.map((f) => (
              <label key={f.key}>
                <input
                  type="color"
                  value={/^#[0-9a-f]{6}$/i.test(draft[f.key] ?? '') ? draft[f.key] : '#000000'}
                  onChange={(e) => edit(f.key, e.target.value)}
                />
                {f.label}
              </label>
            ))}
          </div>
          <div className="cx-actions" style={{ marginTop: 12 }}>
            <button className="cx-btn" onClick={() => { setDraft({ ...DARK_VARS }); setMode('custom', { ...DARK_VARS }) }}>
              다크에서 다시 시작
            </button>
            <button className="cx-btn" onClick={() => { setDraft({ ...LIGHT_VARS }); setMode('custom', { ...LIGHT_VARS }) }}>
              라이트에서 다시 시작
            </button>
          </div>
        </>
      )}
      <p className="cx-hint">바꾸는 즉시 앱 전체에 적용돼요. (각 AI 사이트의 화면 색은 바뀌지 않아요.)</p>
    </>
  )
}

function Api({ cfg, save }: SectionProps): React.JSX.Element {
  return (
    <>
      <h3>API</h3>
      <div className="cx-row">
        <label className="cx-check grow">
          <input type="checkbox" checked={cfg.api.enabled} onChange={(e) => void save('api', { enabled: e.target.checked })} />
          API 채팅 기능 사용
        </label>
      </div>
      <p className="cx-hint">API 채팅 탭은 나중에 추가되는 선택 기능이에요. 지금은 켜도 화면에 달라지는 것이 없어요.</p>
    </>
  )
}
