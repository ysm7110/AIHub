// [shell] 포커스 진단: "typing, and the message box loses focus now and then" - who took it?
// Off by default (설정 > 일반). While on, one line is written to %APPDATA%\ai-hub\focus-diag.log when
//  - the main window loses focus: the program that is in front right after (asked from Windows), or
//  - the window keeps focus but a text box of the app lost it: where the focus went inside the app
//    (another element, or a website view = another webContents).
// The log stays on this PC. It holds program names, window titles (first 80 characters) and element names. Text typed
// into the app is never read, but another program's window title may itself show a document name or a search.
// Asking Windows needs a helper: ONE hidden PowerShell is started while the diagnosis is on (it compiles the
// GetForegroundWindow call once and then answers a line per question), so nothing is started at the moment of the
// focus change itself. It is stopped when the diagnosis is switched off or the app quits.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { appendFileSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app, shell, webContents, type BrowserWindow } from 'electron'
import { hubEvents } from '../events'
import { handle } from '../ipc/handle'
import { settings } from '../storage/settings'
import { allViews } from '../views/registry'

const MAX_BYTES = 512 * 1024
const ASK_TIMEOUT_MS = 3000
/** Windows needs a moment to bring the other window to the front after ours lost focus */
const ASK_DELAY_MS = 120

const logPath = (): string => join(app.getPath('userData'), 'focus-diag.log')

const enabled = (): boolean => settings().get('general').focusDiag === true

function write(line: string): void {
  try {
    const p = logPath()
    try {
      if (statSync(p).size > MAX_BYTES) renameSync(p, `${p}.old`)
    } catch {
      /* no log yet */
    }
    const t = new Date()
    const pad = (n: number, w = 2): string => String(n).padStart(w, '0')
    const stamp = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}.${pad(t.getMilliseconds(), 3)}`
    appendFileSync(p, `${stamp} ${line.replace(/[\r\n]+/g, ' ').slice(0, 600)}\n`, 'utf8')
  } catch {
    /* a diagnosis must never break the app */
  }
}

// ---------- helper: which program is in front? ----------

const HELPER = `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -Namespace AiHub -Name Fg -MemberDefinition @'
[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint pid);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(System.IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(System.IntPtr h, System.Text.StringBuilder s, int n);
'@
[Console]::Out.WriteLine('READY')
while ($true) {
  $l = [Console]::In.ReadLine()
  if ($null -eq $l) { break }
  $h = [AiHub.Fg]::GetForegroundWindow()
  $procId = 0
  [void][AiHub.Fg]::GetWindowThreadProcessId($h, [ref]$procId)
  $t = New-Object System.Text.StringBuilder 256
  [void][AiHub.Fg]::GetWindowText($h, $t, 256)
  $c = New-Object System.Text.StringBuilder 128
  [void][AiHub.Fg]::GetClassName($h, $c, 128)
  $n = ''
  $p = Get-Process -Id $procId
  if ($p) { $n = $p.ProcessName }
  $o = @{ id = $l.Trim(); pid = [int]$procId; name = $n; title = $t.ToString(); cls = $c.ToString() } | ConvertTo-Json -Compress
  [Console]::Out.WriteLine($o)
}
`

let helper: ChildProcessWithoutNullStreams | null = null
let helperReady = false
let buf = ''
/** open questions by their id: an answer that comes after its question timed out matches nothing and is dropped */
const waiters = new Map<string, (line: string | null) => void>()
let askSeq = 0

function stopHelper(): void {
  const h = helper
  helper = null
  helperReady = false
  buf = ''
  const open = [...waiters.values()]
  waiters.clear()
  for (const w of open) w(null)
  if (!h) return
  try {
    h.stdin.end()
    h.kill()
  } catch {
    /* already gone */
  }
}

function startHelper(): void {
  if (helper || process.platform !== 'win32') return
  try {
    // -EncodedCommand keeps the script free of quoting problems; -WindowStyle Hidden + windowsHide: no window, no focus
    const encoded = Buffer.from(HELPER, 'utf16le').toString('base64')
    const h = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], {
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    helper = h
    h.stdout.setEncoding('utf8')
    h.stdout.on('data', (d: string) => {
      buf += d
      let i: number
      while ((i = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (line === 'READY') {
          helperReady = true
          write('helper ready (앞에 나온 프로그램을 물어볼 준비 됨)')
        } else if (line) {
          let id = ''
          try {
            id = String((JSON.parse(line) as { id?: unknown }).id ?? '')
          } catch {
            /* not an answer */
          }
          const w = waiters.get(id)
          if (w) {
            waiters.delete(id)
            w(line)
          }
        }
      }
    })
    h.stderr.resume()
    const gone = (): void => {
      if (helper === h) stopHelper()
    }
    h.on('error', gone)
    h.stdin.on('error', gone) // EPIPE when it exited before a question was written
    h.stdout.on('error', gone)
    h.on('exit', gone)
  } catch {
    helper = null
  }
}

interface Front {
  pid: number
  name: string
  title: string
  cls: string
}

function askFront(): Promise<Front | null> {
  return new Promise((resolve) => {
    const h = helper
    if (!h || !helperReady) return resolve(null)
    let done = false
    const finish = (line: string | null): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      try {
        resolve(line ? (JSON.parse(line) as Front) : null)
      } catch {
        resolve(null)
      }
    }
    const id = String(++askSeq)
    const timer = setTimeout(() => {
      waiters.delete(id)
      finish(null)
    }, ASK_TIMEOUT_MS)
    waiters.set(id, finish)
    try {
      if (h.stdin.destroyed || !h.stdin.writable) throw new Error('closed')
      h.stdin.write(`${id}\n`)
    } catch {
      waiters.delete(id)
      finish(null)
    }
  })
}

// ---------- what is written ----------

const cutTitle = (s: string): string => (s.length > 80 ? `${s.slice(0, 79)}…` : s)

/** who holds the keyboard inside the app: the app's own page, a website view (its service id), or another window */
function focusedInside(win: BrowserWindow): string {
  const f = webContents.getFocusedWebContents()
  if (!f) return 'none'
  if (f.id === win.webContents.id) return 'app-ui'
  for (const [id, v] of allViews()) if (v.webContents.id === f.id) return `web-view:${id}`
  let host = ''
  try {
    host = new URL(f.getURL()).host || f.getURL().slice(0, 40)
  } catch {
    /* no URL */
  }
  return `other-webcontents:${f.id}${host ? `(${host})` : ''}`
}

let seq = 0
let lastBlurAt = 0

function onBlur(win: BrowserWindow): void {
  if (!enabled()) return
  const n = ++seq
  lastBlurAt = Date.now()
  write(`#${n} WINDOW-BLUR 창이 포커스를 잃음 (visible=${win.isVisible()} minimized=${win.isMinimized()})`)
  setTimeout(() => {
    void askFront().then((f) => {
      if (!f) return write(`#${n}   앞에 나온 프로그램: (알 수 없음 - 도우미가 준비 안 됨)`)
      const mine = f.pid === process.pid // by process number only: another Electron app has the same program name
      write(`#${n}   앞에 나온 프로그램: ${f.name || '?'} (pid ${f.pid}${mine ? ', AI Hub 자신의 창' : ''}) 창 종류=${f.cls} 제목="${cutTitle(f.title)}"`)
    })
  }, ASK_DELAY_MS)
}

function onFocus(): void {
  if (!enabled()) return
  const away = lastBlurAt ? Date.now() - lastBlurAt : 0
  write(`WINDOW-FOCUS 창이 포커스를 되찾음${away ? ` (${away}ms 만에)` : ''}`)
}

function apply(): void {
  if (enabled()) {
    if (!helper) {
      write('--- 포커스 진단 켜짐 ---')
      startHelper()
    }
  } else if (helper) {
    write('--- 포커스 진단 꺼짐 ---')
    stopHelper()
  }
}

const NOTE_RE = /^[\w .:#\-\[\]=>(),/가-힣]{1,300}$/

export function initFocusDiag(win: BrowserWindow): void {
  win.on('blur', () => onBlur(win))
  win.on('focus', onFocus)
  hubEvents.on('settings:changed', ({ key }) => {
    if (key === 'general') apply()
  })
  // renderer: a text box of the app lost focus (element names only, checked against a plain-character pattern)
  handle('shell:focusNote', (req) => {
    if (!enabled()) return
    const what = typeof req?.what === 'string' && NOTE_RE.test(req.what) ? req.what : '(잘못된 값)'
    write(`INPUT-BLUR 입력창이 포커스를 잃음: ${what} | 창 포커스=${win.isFocused()} 키보드 가진 곳=${focusedInside(win)}`)
  })
  handle('shell:focusDiagOpen', async () => {
    write('(기록 파일 열기)')
    shell.showItemInFolder(logPath())
  })
  apply()
}

export function disposeFocusDiag(): void {
  stopHelper()
}
