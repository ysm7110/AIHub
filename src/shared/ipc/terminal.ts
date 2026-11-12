// [terminal] Built-in terminal tab (xterm.js in the renderer, node-pty in main). Owner: electron-shell-dev

/** Shell ids the renderer may ask for. Main maps them to verified executable paths (never a path from the renderer). */
export type TerminalShellId = 'powershell' | 'cmd' | 'gitbash'

export interface TerminalShellInfo {
  id: TerminalShellId
  /** e.g. "PowerShell 7", "Windows PowerShell", "명령 프롬프트 (cmd)", "Git Bash" */
  label: string
}

export const TerminalChannels = {
  shells: 'terminal:shells',
  create: 'terminal:create',
  write: 'terminal:write',
  resize: 'terminal:resize',
  kill: 'terminal:kill'
} as const

export interface TerminalInvoke {
  /** Installed shells, default first (PowerShell: pwsh if present, else Windows PowerShell). */
  'terminal:shells': { req: void; res: TerminalShellInfo[] }
  /** Start a session. cwd missing / not an existing folder = user home (res.cwd is the real folder). Max 10 sessions. */
  'terminal:create': {
    req: { shell?: TerminalShellId; cwd?: string; cols: number; rows: number }
    res: { id: string; shell: TerminalShellId; cwd: string }
  }
  'terminal:write': { req: { id: string; data: string }; res: void }
  'terminal:resize': { req: { id: string; cols: number; rows: number }; res: void }
  'terminal:kill': { req: { id: string }; res: void }
}

export interface TerminalEvents {
  /** Output, batched (~16 ms) */
  'terminal:data': { id: string; data: string }
  'terminal:exit': { id: string; code: number }
}

/** Terminal tab inside the app window (React content like the CLI chat tabs, never a web view). */
export const TERMINAL_KIND = 'terminal'
export const isTerminalKind = (kind: string | undefined): boolean => kind === TERMINAL_KIND
