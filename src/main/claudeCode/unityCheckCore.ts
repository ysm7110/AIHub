// [cc/unity] Unity 작업 후 자동 확인: pure helpers (no Electron, no child_process, no database) so they can be
// tested without the app. Process / message side: ./unityCheck.ts
import type { CcEngine, CcFileChange, CcLogEntry, CcUnityCheckInfo, CcUnityEditorState } from '../../shared/ipc'

/** Files whose change makes Unity recompile scripts. */
const SCRIPT_RE = /(\.(cs|asmdef|asmref)|(^|[\\/])(csc|mcs)\.rsp)$/i
/** Log targets of editing tools (Claude Edit / Write / MultiEdit / NotebookEdit, Codex file changes). */
const EDIT_TOOL_RE = /^(Edit|Write|MultiEdit|NotebookEdit|apply_patch|file_change|fileChange|edit|write)$/

/** A changed file of the run (git / snapshot list), or an editing tool's target when the list is not there. */
export function scriptChanged(files: Pick<CcFileChange, 'path'>[] | undefined, log: Pick<CcLogEntry, 'kind' | 'tool' | 'target'>[] = []): boolean {
  if (files?.some((f) => SCRIPT_RE.test(f.path.trim()))) return true
  return log.some((e) => e.kind === 'tool' && !!e.tool && EDIT_TOOL_RE.test(e.tool) && !!e.target && /\.(cs|asmdef|asmref)\b/i.test(e.target))
}

export interface CheckConfig {
  autoCheck: boolean
  /** first look after this many seconds (the editor notices the changed files) */
  firstDelaySec: number
  /** while the editor is busy (compiling / loading), look again after this many seconds */
  pollSec: number
  /** give up after this many seconds in total */
  maxWaitSec: number
}

const int = (v: unknown, def: number, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : def

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** defaults (config/unity.default.json) + the user's file (unity.user.json): only the user's valid keys win. */
export function mergeCheckConfig(defaults: unknown, user: unknown): CheckConfig {
  const d = obj(defaults)
  const u = obj(user)
  const base: CheckConfig = {
    autoCheck: d.autoCheck !== false,
    firstDelaySec: int(d.autoCheckFirstDelaySec, 5, 0, 60),
    pollSec: int(d.autoCheckPollSec, 10, 3, 60),
    maxWaitSec: int(d.autoCheckMaxWaitSec, 90, 10, 300)
  }
  return {
    autoCheck: typeof u.autoCheck === 'boolean' ? u.autoCheck : base.autoCheck,
    firstDelaySec: int(u.autoCheckFirstDelaySec, base.firstDelaySec, 0, 60),
    pollSec: int(u.autoCheckPollSec, base.pollSec, 3, 60),
    maxWaitSec: int(u.autoCheckMaxWaitSec, base.maxWaitSec, 10, 300)
  }
}

export interface TriggerInput {
  engine: CcEngine
  autoCheck: boolean
  teamRoom: boolean
  compareRoom: boolean
  ok: boolean
  stopped: boolean
  isUnity: boolean
  scriptChanged: boolean
}

/** Why the check is skipped after a run (null = check). */
export function checkSkipReason(i: TriggerInput): string | null {
  if (!i.autoCheck) return 'off'
  if (i.engine !== 'claude' && i.engine !== 'codex') return 'engine'
  if (i.teamRoom) return 'team'
  if (i.compareRoom) return 'compare'
  if (!i.ok || i.stopped) return 'not-ok'
  if (!i.isUnity) return 'not-unity'
  if (!i.scriptChanged) return 'no-script'
  return null
}

export type CheckStep = 'wait' | 'ok' | 'errors' | 'closed' | 'dialog' | 'timeout' | 'fail'

/**
 * What to do with one `unity status` answer. elapsedMs = time since the first look; ready / safe mode end it at once,
 * busy / pipeline loading waits (until maxWaitSec), a closed editor is skipped quietly.
 */
export function nextStep(state: CcUnityEditorState, elapsedMs: number, cfg: CheckConfig): CheckStep {
  switch (state) {
    case 'ready':
      return 'ok'
    case 'safeMode':
      return 'errors'
    case 'closed':
    case 'unknown':
      return 'closed'
    case 'dialog':
      return 'dialog'
    case 'busy':
    case 'pipelinePending':
      return elapsedMs + cfg.pollSec * 1000 > cfg.maxWaitSec * 1000 ? 'timeout' : 'wait'
    default:
      return 'fail'
  }
}

export interface RecompileResult {
  /** 'ok' = compiled with no errors, 'errors' = compile errors listed, 'busy' = editor busy (try again),
   *  'closed' = no editor answered, 'unknown' = the answer could not be read (never shown as "no errors") */
  outcome: 'ok' | 'errors' | 'busy' | 'closed' | 'unknown'
  errors: string[]
  count: number
  message: string
}

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g

/** Compile-error lines anywhere in the answer's data (field names of the CLI are not fixed: look widely). */
function errorLines(v: unknown, out: string[], depth = 0): void {
  if (depth > 4 || out.length >= 30 || !v) return
  if (Array.isArray(v)) {
    for (const x of v) errorLines(x, out, depth + 1)
    return
  }
  if (typeof v !== 'object') return
  const o = v as Record<string, unknown>
  const text = [o.message, o.text, o.error, o.description].find((x): x is string => typeof x === 'string' && !!x.trim())
  const sev = String(o.severity ?? o.type ?? o.level ?? o.kind ?? '').toLowerCase()
  if (text && (!sev || /error/.test(sev))) {
    const file = [o.file, o.path, o.filePath].find((x): x is string => typeof x === 'string')
    const line = typeof o.line === 'number' ? o.line : undefined
    out.push(`${file ? `${file}${line ? `(${line})` : ''}: ` : ''}${text.replace(/\s+/g, ' ').trim()}`.slice(0, 300))
    return
  }
  for (const k of ['compileErrors', 'errors', 'messages', 'diagnostics', 'items', 'results']) errorLines(o[k], out, depth + 1)
}

/**
 * `unity recompile --project-path <p> --format json`: asks the running editor to refresh and compile now and answers
 * with the result. Exit 0 = compiled clean. 12 = no editor, 17 = busy. Anything else: errors when the answer lists
 * some, otherwise 'unknown' (shown as "could not confirm", never as "no errors").
 */
export function parseRecompile(stdout: string, code: number | null, timedOut: boolean): RecompileResult {
  const none: RecompileResult = { outcome: 'unknown', errors: [], count: 0, message: '' }
  if (timedOut) return { ...none, outcome: 'busy', message: '시간 초과' }
  let env: Record<string, unknown> | null = null
  const text = stdout.replace(ANSI, '').trim()
  for (const cand of [text, text.slice(text.indexOf('{'))]) {
    try {
      const j = JSON.parse(cand) as unknown
      if (j && typeof j === 'object' && !Array.isArray(j)) {
        env = j as Record<string, unknown>
        break
      }
    } catch {
      /* not JSON */
    }
  }
  const errs: string[] = []
  if (env) errorLines(env.data, errs)
  const envErrors = Array.isArray(env?.errors) ? (env?.errors as Record<string, unknown>[]) : []
  const firstCode = String(envErrors[0]?.code ?? '')
  const firstMsg = String(envErrors[0]?.message ?? '').slice(0, 200)
  if (code === 0 && (env?.success === true || !env) && !errs.length) return { outcome: 'ok', errors: [], count: 0, message: '' }
  if (code === 12 || /EDITOR_UNREACHABLE|EDITOR_NOT_RUNNING|NO_INSTANCES/.test(firstCode)) return { ...none, outcome: 'closed', message: firstMsg }
  if (code === 17 || code === 10 || /UNAVAILABLE|BUSY|COMPILING/.test(firstCode)) return { ...none, outcome: 'busy', message: firstMsg }
  if (!errs.length && /COMPILE/i.test(firstCode)) for (const e of envErrors) errorLines(e, errs)
  if (errs.length) {
    const n = typeof (env?.data as Record<string, unknown> | undefined)?.count === 'number' ? Number((env?.data as Record<string, unknown>).count) : errs.length
    return { outcome: 'errors', errors: errs.slice(0, 30), count: Math.max(n, errs.length), message: '' }
  }
  return { ...none, message: firstMsg || (code !== null ? `종료 코드 ${code}` : '') }
}

/** Grey line for the steps that end without a card ('' = nothing is written). */
export function stepLine(step: CheckStep, cfg: CheckConfig, message = ''): string {
  if (step === 'ok') return '✓ Unity 컴파일 확인: 다시 컴파일했고 오류 없음'
  if (step === 'timeout')
    return `Unity 에디터가 ${cfg.maxWaitSec}초 넘게 바쁜 상태(컴파일·불러오기 중)라 컴파일 확인을 마치지 못했어요. Unity 창에서 직접 확인해 주세요.`
  if (step === 'dialog') return 'Unity 에디터에 대화상자가 떠 있어 컴파일 확인을 하지 못했어요. 창을 닫은 뒤 Unity 연결 도우미에서 다시 확인해 주세요.'
  if (step === 'fail') return `Unity 컴파일 확인을 하지 못했어요${message ? `: ${message.slice(0, 160)}` : '.'}`
  return ''
}

/** The card's first line. */
export function cardTitle(count: number): string {
  return `⚠ Unity 컴파일 오류 ${count}개`
}

const ID_RE = /^[A-Za-z0-9-]{1,64}$/

/** Stored card (content JSON) -> safe shape (null = not a card). */
export function cleanUnityCheck(v: unknown): CcUnityCheckInfo | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  const errors = Array.isArray(o.errors) ? o.errors.filter((x): x is string => typeof x === 'string').slice(0, 30).map((x) => x.slice(0, 300)) : []
  const count = typeof o.count === 'number' && Number.isFinite(o.count) ? Math.max(0, Math.min(100_000, Math.round(o.count))) : errors.length
  return {
    count: Math.max(count, errors.length),
    errors,
    runId: typeof o.runId === 'string' && ID_RE.test(o.runId) ? o.runId : '',
    ...(o.state === 'applied' || o.state === 'dismissed' ? { state: o.state } : {})
  }
}
