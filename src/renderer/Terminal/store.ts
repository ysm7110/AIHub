// [terminal] Terminal sessions live here (outside React) so they survive switching tabs / panes:
// the xterm instances keep running while the pane is not on screen and are re-attached when it comes back.
// A session can be shown in one pane at a time (the pane that mounted last owns them).
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal, type ITheme } from '@xterm/xterm'
import type { TerminalShellId, TerminalShellInfo } from '../../shared/ipc'
import { emitApp, onApp } from '../layout/appBus'

export const TERMINAL_SERVICE_ID = 'terminal'
const SAVE_KEY = 'aihub.terminal.tabs'
export const MAX_SESSIONS = 10

interface Session {
  key: string
  /** pty id from main (null until terminal:create answered) */
  id: string | null
  title: string
  shell: TerminalShellId
  cwd: string
  term: Terminal
  fit: FitAddon
  el: HTMLDivElement
  exited: boolean
  /** output that arrived before terminal:create answered */
  early: string[]
  /** shown on the tab (e.g. requested folder missing). The shell clears the screen on start, so it is not written there. */
  note: string
}

export interface TabView {
  key: string
  title: string
  exited: boolean
  shell: TerminalShellId
  cwd: string
  note: string
}
export interface StoreSnapshot {
  tabs: TabView[]
  activeKey: string
  /** token of the pane that currently shows the sessions (null = none) */
  owner: object | null
  shells: TerminalShellInfo[]
}

interface OpenOpts {
  cwd?: string
  shell?: TerminalShellId
  title?: string
}

const sessions: Session[] = []
const byId = new Map<string, Session>()
const pending: OpenOpts[] = []
const listeners = new Set<() => void>()
let activeKey = ''
let owner: object | null = null
let host: HTMLElement | null = null
let shells: TerminalShellInfo[] = []
let restored = false
let counter = 0
let snapshot: StoreSnapshot = { tabs: [], activeKey: '', owner: null, shells: [] }

function emit(): void {
  snapshot = {
    tabs: sessions.map(({ key, title, exited, shell, cwd, note }) => ({ key, title, exited, shell, cwd, note })),
    activeKey,
    owner,
    shells
  }
  listeners.forEach((l) => l())
}

export const subscribe = (l: () => void): (() => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
export const getSnapshot = (): StoreSnapshot => snapshot

// ---------- theme (xterm colors follow the app's CSS variables) ----------

const DARK_ANSI = {
  black: '#3b3d4a', red: '#ef6b73', green: '#7fd48a', yellow: '#e5c07b',
  blue: '#6ea8fe', magenta: '#c792ea', cyan: '#5fd3e0', white: '#d4d4dc',
  brightBlack: '#6b6d7e', brightRed: '#ff8b92', brightGreen: '#9be8a5', brightYellow: '#f3d58f',
  brightBlue: '#8dbcff', brightMagenta: '#dcaaf5', brightCyan: '#82e4ef', brightWhite: '#ffffff'
}
const LIGHT_ANSI = {
  black: '#1c1d24', red: '#c4313b', green: '#1f8a3b', yellow: '#946200',
  blue: '#1f5fd0', magenta: '#9b3fb8', cyan: '#0f7f8f', white: '#9a9bab',
  brightBlack: '#6b6c7c', brightRed: '#d6454f', brightGreen: '#2aa14a', brightYellow: '#b07800',
  brightBlue: '#3b78e7', brightMagenta: '#b556d3', brightCyan: '#1798a9', brightWhite: '#3a3b46'
}

function cssVar(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback
}

function buildTheme(): ITheme {
  const light = document.documentElement.dataset.theme === 'light'
  const accent = cssVar('--accent', '#7c6cf2')
  return {
    ...(light ? LIGHT_ANSI : DARK_ANSI),
    background: cssVar('--bg', '#16171d'),
    foreground: cssVar('--text', '#e6e6ec'),
    cursor: accent,
    cursorAccent: cssVar('--bg', '#16171d'),
    selectionBackground: cssVar('--accent-weak', 'rgba(124,108,242,0.35)'),
    selectionInactiveBackground: cssVar('--accent-weak', 'rgba(124,108,242,0.2)')
  }
}

/** Monospace stack. Users can override with --term-font in a custom CSS. */
const fontFamily = (): string =>
  cssVar('--term-font', '"Cascadia Mono", "Cascadia Code", Consolas, "D2Coding", "Malgun Gothic", monospace')

// Theme changes set CSS variables / data-theme on <html>
new MutationObserver(() => {
  const theme = buildTheme()
  for (const s of sessions) s.term.options.theme = theme
}).observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-theme'] })

// ---------- sessions ----------

const hub = (): Window['hub'] => window.hub

function fitSession(s: Session): void {
  if (!host || s.key !== activeKey || host.clientWidth < 30 || host.clientHeight < 20) return
  try {
    s.fit.fit()
  } catch {
    /* not laid out yet */
  }
}

export function fitActive(): void {
  const s = sessions.find((x) => x.key === activeKey)
  if (s) fitSession(s)
}

function showActive(): void {
  for (const s of sessions) s.el.classList.toggle('on', s.key === activeKey)
  requestAnimationFrame(() => {
    fitActive()
    sessions.find((x) => x.key === activeKey)?.term.focus()
  })
}

function persist(): void {
  try {
    const list = sessions.map((s) => ({ title: s.title, shell: s.shell, cwd: s.cwd }))
    localStorage.setItem(SAVE_KEY, JSON.stringify(list))
  } catch {
    /* storage unavailable */
  }
}

function loadSaved(): OpenOpts[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '[]')
    if (!Array.isArray(raw)) return []
    return raw
      .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
      .slice(0, MAX_SESSIONS)
      .map((r) => ({
        title: typeof r.title === 'string' ? r.title.slice(0, 40) : undefined,
        shell: (['powershell', 'cmd', 'gitbash'] as const).find((x) => x === r.shell),
        cwd: typeof r.cwd === 'string' ? r.cwd : undefined
      }))
  } catch {
    return []
  }
}

function copySelection(term: Terminal): void {
  const text = term.getSelection()
  if (!text) return
  void navigator.clipboard.writeText(text).catch(() => undefined)
  term.clearSelection()
}

function pasteInto(term: Terminal): void {
  void navigator.clipboard
    .readText()
    .then((t) => {
      if (t) term.paste(t)
    })
    .catch(() => undefined)
}

function write(s: Session, data: string): void {
  if (s.id) void hub().invoke('terminal:write', { id: s.id, data })
}

function uniqueTitle(base: string): string {
  const used = new Set(sessions.map((s) => s.title))
  if (!used.has(base)) return base
  for (let n = 2; ; n++) if (!used.has(`${base} ${n}`)) return `${base} ${n}`
}

async function createSession(opts: OpenOpts): Promise<void> {
  if (!host) return
  if (sessions.length >= MAX_SESSIONS) {
    return // the [+] buttons are disabled at the limit
  }
  const term = new Terminal({
    scrollback: 5000,
    cursorBlink: true,
    fontFamily: fontFamily(),
    fontSize: 13,
    allowProposedApi: false,
    theme: buildTheme()
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.loadAddon(
    new WebLinksAddon((_e, uri) => {
      // Open in the default browser; the app window itself never navigates (main denies popups)
      if (/^https?:\/\//i.test(uri)) window.open(uri)
    })
  )
  const el = document.createElement('div')
  el.className = 'term-screen'
  const shellLabel = shells.find((x) => x.id === (opts.shell ?? 'powershell'))?.label ?? 'PowerShell'
  const s: Session = {
    key: `s${++counter}`,
    id: null,
    title: opts.title || uniqueTitle(shellLabel),
    shell: opts.shell ?? 'powershell',
    cwd: opts.cwd ?? '',
    term,
    fit,
    el,
    exited: false,
    early: [],
    note: ''
  }
  sessions.push(s)
  activeKey = s.key
  host.appendChild(el)
  el.classList.add('on')
  for (const o of sessions) if (o !== s) o.el.classList.remove('on')
  term.open(el)
  try {
    fit.fit()
  } catch {
    /* default 80x24 */
  }

  term.attachCustomKeyEventHandler((ev) => {
    if (ev.type !== 'keydown') return true
    const ctrl = ev.ctrlKey && !ev.altKey && !ev.metaKey
    if (!ctrl) return true
    const k = ev.key.toLowerCase()
    // App shortcuts (menu accelerators): Ctrl+Shift+J / Ctrl+Shift+B / Ctrl+1..9 go to the app, not the shell
    if (ev.shiftKey && (k === 'j' || k === 'b')) return false
    if (!ev.shiftKey && /^[1-9]$/.test(ev.key)) return false
    if (k === 'c' && (ev.shiftKey || term.hasSelection())) {
      ev.preventDefault()
      copySelection(term)
      return false
    }
    if (k === 'v') {
      ev.preventDefault()
      pasteInto(term)
      return false
    }
    return true // Ctrl+C without a selection = ^C to the shell
  })
  el.addEventListener('contextmenu', (ev) => {
    ev.preventDefault()
    if (term.hasSelection()) copySelection(term)
    else pasteInto(term)
  })
  term.onData((d) => {
    // After the shell ended, Enter starts it again in the same tab
    if (s.exited && !s.id) {
      if (d === '\r') void restartSession(s.key)
      return
    }
    write(s, d)
  })
  term.onResize(({ cols, rows }) => {
    if (s.id) void hub().invoke('terminal:resize', { id: s.id, cols, rows })
  })

  emit()
  showActive()
  await startPty(s, opts.shell, opts.cwd)
}

/** Ask main for a pty and connect it to the session's xterm (used by new tabs and by restart). */
async function startPty(s: Session, shell: TerminalShellId | undefined, cwd: string | undefined): Promise<void> {
  const { term } = s
  const { cols, rows } = term
  try {
    const r = await hub().invoke('terminal:create', { shell, cwd, cols, rows })
    if (!sessions.includes(s)) {
      // closed while starting
      void hub().invoke('terminal:kill', { id: r.id })
      return
    }
    s.id = r.id
    s.shell = r.shell
    s.cwd = r.cwd
    byId.set(r.id, s)
    s.note = cwd && cwd !== r.cwd ? `폴더를 찾지 못해 홈 폴더에서 열었어요: ${cwd}` : ''
    for (const chunk of s.early) term.write(chunk)
    s.early = []
    if (term.cols !== cols || term.rows !== rows) {
      void hub().invoke('terminal:resize', { id: r.id, cols: term.cols, rows: term.rows })
    }
  } catch (e) {
    s.exited = true
    term.write(`\x1b[31m[터미널을 시작하지 못했어요] ${e instanceof Error ? e.message : String(e)}\x1b[0m\r\n`)
    term.write(`\x1b[90m[Enter 또는 탭의 ↻ 로 다시 시도할 수 있어요]\x1b[0m\r\n`)
  }
  persist()
  emit()
}

/** Restart: end the tab's shell (if still running), clear the screen, start the same shell in the same folder. */
export async function restartSession(key: string): Promise<void> {
  const s = sessions.find((x) => x.key === key)
  if (!s) return
  if (!s.id && !s.exited) return // already starting
  if (s.id) {
    byId.delete(s.id)
    void hub().invoke('terminal:kill', { id: s.id })
  }
  s.id = null
  s.exited = false
  s.early = []
  s.term.reset()
  emit()
  if (key === activeKey) showActive()
  await startPty(s, s.shell, s.cwd || undefined)
}

async function drain(): Promise<void> {
  if (!host) return
  if (!restored) {
    restored = true
    const saved = loadSaved()
    const list = saved.length || pending.length ? saved : [{}]
    for (const o of list) await createSession(o)
  }
  while (pending.length && host) await createSession(pending.shift() as OpenOpts)
  if (!sessions.length && host) await createSession({})
}

// ---------- pane API ----------

/** A pane mounted: it now owns the sessions. */
export function attach(token: object, el: HTMLElement): void {
  host = el
  owner = token
  for (const s of sessions) el.appendChild(s.el)
  showActive()
  emit()
  void hub()
    .invoke('terminal:shells', undefined)
    .then((list) => {
      shells = list
      emit()
    })
    .catch(() => undefined)
  void drain()
}

/** A pane unmounted: sessions keep running, their screens are just taken off the page. */
export function detach(token: object): void {
  if (owner !== token) return
  for (const s of sessions) s.el.remove()
  owner = null
  host = null
  emit()
}

export function openSession(opts: OpenOpts = {}): void {
  pending.push(opts)
  void drain()
}

export function selectSession(key: string): void {
  if (!sessions.some((s) => s.key === key)) return
  activeKey = key
  showActive()
  emit()
}

export function closeSession(key: string): void {
  const i = sessions.findIndex((s) => s.key === key)
  if (i < 0) return
  const s = sessions[i]
  sessions.splice(i, 1)
  if (s.id) {
    byId.delete(s.id)
    void hub().invoke('terminal:kill', { id: s.id })
  }
  s.term.dispose()
  s.el.remove()
  if (activeKey === key) activeKey = (sessions[i] ?? sessions[i - 1])?.key ?? ''
  persist()
  showActive()
  emit()
}

export function renameSession(key: string, title: string): void {
  const s = sessions.find((x) => x.key === key)
  const t = title.trim().slice(0, 40)
  if (!s || !t) return
  s.title = t
  persist()
  emit()
}

export function focusActive(): void {
  sessions.find((x) => x.key === activeKey)?.term.focus()
}

// ---------- events from main / other areas ----------

window.hub.on('terminal:data', ({ id, data }) => {
  const s = byId.get(id)
  if (s) s.term.write(data)
  else {
    // terminal:create may not have answered yet: keep the output for the session that is starting
    const starting = sessions.find((x) => !x.id && !x.exited)
    starting?.early.push(data)
  }
})

window.hub.on('terminal:exit', ({ id, code }) => {
  const s = byId.get(id)
  if (!s) return
  s.exited = true
  byId.delete(id)
  s.id = null
  s.term.write(`\r\n\x1b[90m[프로세스가 끝났어요 (코드 ${code}). Enter 또는 ↻ 로 다시 시작, × 로 닫기]\x1b[0m\r\n`)
  emit()
})

/** Other areas (e.g. a Claude Code room's "open terminal here" button): emitApp('terminal:open', { cwd, shell }) */
onApp('terminal:open', (p) => {
  const shell = (['powershell', 'cmd', 'gitbash'] as const).find((x) => x === p?.shell)
  pending.push({ cwd: typeof p?.cwd === 'string' ? p.cwd : undefined, shell })
  emitApp('tab:selectService', { serviceId: TERMINAL_SERVICE_ID })
  void drain()
})

// Dev only: a hot-reloaded copy of this module would run next to the live sessions (two stores). Reload instead;
// the main process ends the old shells when the page reloads.
if (import.meta.hot) import.meta.hot.accept(() => window.location.reload())
