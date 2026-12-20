// [custom] Settings modal: general, services, layout presets, shortcuts, usage, theme, API.
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDown, ArrowUp, Plus, TriangleAlert } from 'lucide-react'
import { isCliKind, type BackupInfo, type LayoutState, type ZoomInfo, type ServiceRow, type SettingsKey, type SettingsSnapshot } from '../../shared/ipc'
import type { CcAgyInfo, CcAgyInstallState } from '../../shared/ipc' // [cc] Antigravity switch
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
          <label className="cx-check grow" title={r.url}>
            <input type="checkbox" checked={!r.hidden} onChange={() => toggle(i)} aria-label={`${r.name} 표시`} />
            {r.name}
            {r.userAdded && <span className="cx-tag">직접 추가</span>}
          </label>
          <button className="cx-btn cx-small" disabled={i === 0} onClick={() => move(i, -1)} aria-label="위로" title="위로">
            <ArrowUp size={14} strokeWidth={1.75} aria-hidden />
          </button>
          <button className="cx-btn cx-small" disabled={i === rows.length - 1} onClick={() => move(i, 1)} aria-label="아래로" title="아래로">
            <ArrowDown size={14} strokeWidth={1.75} aria-hidden />
          </button>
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
        </Fragment>
      ))}
      <p className="cx-hint">체크를 끄면 탭에서 숨겨져요. 기본 서비스는 삭제 대신 숨길 수 있어요.</p>
      <AntigravitySwitch onChanged={reload} />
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

// ---------- [cc] Antigravity switch (default off) ----------

/** While off the app never runs agy and the Antigravity tab / choices are hidden. Off = one [설치하고 켜기] button:
 *  terms dialog -> cc:agyAcceptTerms (records the terms, turns on) -> cc:agyInstall (main looks for agy first and
 *  opens the PowerShell window only when it is missing). Progress / failures show on the Antigravity tab, not here.
 *  On + terms: a small [로그인 창 열기] in the switch row (installed PC); its state shows in the note / warn lines.
 *  Texts and terms come from config/antigravity.default.json (cc:agyEnabled). */
function AntigravitySwitch({ onChanged }: { onChanged: () => void }): React.JSX.Element {
  const [info, setInfo] = useState<CcAgyInfo | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  /** the short line after the button (settings.opened / already installed); cleared when the window's state moves on */
  const [note, setNote] = useState('')
  const noteAt = useRef(0)
  /** set while a [로그인 창 열기] from here is being followed: later window states show in the note / warn lines */
  const loginAt = useRef(0)
  const textRef = useRef<Record<string, string>>({})
  textRef.current = info?.text ?? {}

  /** one login-window state -> the note line (open / done) or the warn line (failed; unknown reasons show message) */
  const showLogin = (s: CcAgyInstallState): void => {
    const tx = textRef.current
    noteAt.current = s.at
    if (s.phase === 'failed') {
      setNote('')
      setError(s.message || tx['fail.notFound'] || '')
    } else {
      setError('')
      setNote(s.phase === 'open' ? (tx['state.openLogin'] ?? '') : s.message || (tx['state.done'] ?? ''))
    }
  }

  useEffect(() => {
    void window.hub
      .invoke('cc:agyEnabled')
      .then((r) => setInfo(r))
      .catch(() => setInfo(null))
      .finally(() => setLoaded(true))
    const off = window.hub.on('cc:agyInstallEvent', (s: CcAgyInstallState) => {
      if (loginAt.current && s.mode === 'login' && s.at >= loginAt.current) {
        if (s.at > noteAt.current) showLogin(s)
        if (s.phase === 'done' || s.phase === 'failed') loginAt.current = 0
        return
      }
      if (s.at > noteAt.current) setNote('')
    })
    return off
    // showLogin reads refs / state setters only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const enabled = !!info?.enabled
  const t = info?.text ?? {}
  const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

  const turnOff = async (): Promise<void> => {
    setBusy(true)
    setError('')
    setNote('')
    loginAt.current = 0
    try {
      const r = await window.hub.invoke('cc:setAgyEnabled', { enabled: false })
      setInfo((cur) => (cur ? { ...cur, enabled: r.enabled } : cur))
      onChanged()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const installAndOn = async (): Promise<void> => {
    setBusy(true)
    setError('')
    setNote('')
    loginAt.current = 0
    try {
      const accepted = await window.hub.invoke('cc:agyAcceptTerms')
      setInfo(accepted)
      onChanged()
      const r = await window.hub.invoke('cc:agyInstall', { mode: 'install' })
      if (!r.ok) {
        if (r.error) setError(r.error)
        return
      }
      noteAt.current = r.state.at
      setNote(r.state.phase === 'open' ? (accepted.text['settings.opened'] ?? '') : r.state.message)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  /** [로그인 창 열기] (already installed PC): only a mode goes to main; refusals / failures show in the warn line */
  const openLogin = async (): Promise<void> => {
    setBusy(true)
    setError('')
    setNote('')
    loginAt.current = Date.now()
    try {
      const r = await window.hub.invoke('cc:agyInstall', { mode: 'login' })
      if (!r.ok) {
        loginAt.current = 0
        setError(r.error || r.state.message || t['fail.notFound'] || '')
        return
      }
      if (r.state.at > noteAt.current) showLogin(r.state)
      if (r.state.phase === 'done' || r.state.phase === 'failed') loginAt.current = 0
    } catch (e) {
      loginAt.current = 0
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  // switched on earlier without the terms record (before [설치하고 켜기]): the install starts from the terms again
  const showInstall = !enabled || !info?.termsAccepted

  return (
    <>
      <h3 style={{ marginTop: 18 }}>Antigravity</h3>
      {enabled && (
        <div className="cx-row">
          <label className="cx-check grow">
            <input type="checkbox" checked disabled={busy} onChange={() => void turnOff()} />
            Antigravity 사용 (기본 꺼짐)
          </label>
          {!showInstall && t['button.login'] && (
            <button className="cx-btn" disabled={busy} onClick={() => void openLogin()}>
              {t['button.login']}
            </button>
          )}
        </div>
      )}
      {showInstall && info && (
        <>
          <div className="cx-row">
            <button className="cx-btn primary" disabled={busy || !loaded} onClick={() => setAsking(true)}>
              {t['button.install']}
            </button>
          </div>
          {t['settings.hint'] && <p className="cx-hint">{t['settings.hint']}</p>}
        </>
      )}
      {loaded && !info && <p className="cx-warn">Antigravity 설정을 읽지 못했어요.</p>}
      {enabled && (
        <p className="cx-hint">
          꺼져 있으면 Antigravity 탭이 숨겨지고, AI Hub 는 agy 프로그램을 어떤 경우에도 실행하지 않아요. 끄면 실행 중인
          Antigravity 작업도 바로 멈춰요. 만들어 둔 방·예약·회의 참가 설정은 그대로 남아요.
        </p>
      )}
      {note && <p className="cx-hint">{note}</p>}
      {error && <p className="cx-warn">{error}</p>}
      {asking && info && (
        <AgyConfirm
          terms={info.terms}
          title={t['confirm.title'] ?? ''}
          yes={t['confirm.yes'] ?? ''}
          no={t['confirm.no'] ?? ''}
          onYes={() => {
            setAsking(false)
            void installAndOn()
          }}
          onNo={() => setAsking(false)}
        />
      )}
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
