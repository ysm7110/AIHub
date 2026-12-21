// [cc/subagents] 서로 도우미로 쓰기: register AI Hub's own MCP server (resources/aihub-agents-mcp.cjs) in the user's
// Claude Code / Codex config with one click, through the existing `claude mcp ...` / `codex mcp ...` wrapper.
//  - the renderer only sends an engine: the exe / script / data paths are decided here
//  - the script finds claude.exe / codex.exe only through <userData>/subagents.runtime.json, written here from
//    the app's own lookups (agy: only antigravity/exe.ts agySpawn, and only while Antigravity is on in Settings).
//  - Antigravity 도우미 (ask_antigravity): Google's terms allow the unmodified agy as a tool / subagent of another
//    program. Offered only while Antigravity is on (agyAllowed) AND subagents.json antigravityHelper is true
//    (default off); the script checks both live and runs one read-only `agy -p ... --settings <read-only>` per call.
//  - Codex: tool_timeout_sec is set on our own table in config.toml (its default 60 s is too short for a helper run)
import { execFile } from 'node:child_process'
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { app } from 'electron'
import { CcChannels, type CcMcpEngine, type CcMcpResult, type CcSubagentStatus, type CcSubagentTarget } from '../../shared/ipc'
import type { Helper } from '../codex/collabCore'
import { ccFindModel } from '../../shared/ccModels'
import subagentDefaults from '../../../config/subagents.default.json'
import cliDefaults from '../../../config/cli-setup.default.json'
import { parseAuthWords } from '../cliSetup/authCore'
import { loginLost, loginLostText, reportRun } from './runAuth'
import { handle } from '../ipc/handle'
import { codexExePath } from '../codex/exe'
import { exePath } from './exe'
import { agyAllowed, agySpawn, getAgyStatus } from '../antigravity/exe'
import { AGY_READ_ONLY_SETTINGS, assertSafeAgyFlags } from '../antigravity/flagsCore'
import { add, list, remove } from './mcp'
import { checkMcpEngine } from './mcpCore'
import { getCatalog } from './models'
import { toolStartBlock } from './toolGate'
import {
  SUBAGENT_NAME,
  helpersFor,
  cleanRole,
  helperModelPatch,
  mergeHelperText,
  mergeSubagentOptions,
  roleKey,
  subagentAddSpec,
  subagentState,
  withToolTimeout,
  type SubagentPaths
} from './subagentsCore'

/** config/cli-setup.default.json "authWords", cleaned the way the app reads them (for the helper script) */
const helperAuthWords = parseAuthWords((cliDefaults as { authWords?: unknown }).authWords)

const SCRIPT = 'aihub-agents-mcp.cjs'
const RUNTIME_FILE = 'subagents.runtime.json'
const USER_FILE = 'subagents.json'
const MAX_JSON_BYTES = 1024 * 1024

/** resources/ is asarUnpack-ed: a real file next to app.asar in the installed app, the project folder in dev. */
export function paths(): SubagentPaths {
  const script = join(app.getAppPath(), 'resources', SCRIPT).replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
  return { exe: process.execPath, script, data: app.getPath('userData') }
}

function readJson(p: string): unknown {
  try {
    if (!existsSync(p) || statSync(p).size > MAX_JSON_BYTES) return null
    return JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as unknown
  } catch {
    return null // broken user file: defaults (the user fixes the file)
  }
}

const userFile = (): string => join(app.getPath('userData'), USER_FILE)

function writeAtomic(p: string, text: string): void {
  const tmp = `${p}.${process.pid}.tmp`
  writeFileSync(tmp, text, 'utf8')
  renameSync(tmp, p)
}

/** Merge into the latest file. Only a missing file may start empty; never replace unreadable user settings. */
function saveOptions(patch: Record<string, string | boolean>): void {
  const file = userFile()
  const current = statSync(file, { throwIfNoEntry: false }) ? readJson(file) : {}
  if (!current || typeof current !== 'object' || Array.isArray(current)) {
    throw new Error('subagents.json을 읽을 수 없어 저장하지 않았어요. 파일 형식과 크기를 확인해 주세요.')
  }
  const text = `${JSON.stringify({ ...current, ...patch }, null, 2)}\n`
  if (Buffer.byteLength(text) > MAX_JSON_BYTES) throw new Error('subagents.json이 1MB를 넘어 저장하지 않았어요.')
  writeAtomic(file, text)
}

/** subagents.json merged over the defaults (read fresh every time) */
export const subagentOptions = (): ReturnType<typeof mergeSubagentOptions> => mergeSubagentOptions(subagentDefaults, readJson(userFile()))

/** Paths the script may run. Only what the app's own lookups found. agy: only while Antigravity is on in Settings
 *  (room helpers need just that; outside the app the script also wants the helper switch, re-checked every call). */
async function writeRuntime(): Promise<{ claudeExe: string | null; codexExe: string | null; agy: boolean }> {
  const wantAgy = agyAllowed()
  const [claudeExe, codexExe, agy] = await Promise.all([
    exePath().catch(() => null),
    codexExePath().catch(() => null),
    wantAgy ? agySpawn().catch(() => null) : Promise.resolve(null)
  ])
  const agyOk = wantAgy && agyAllowed() ? agy : null
  // authWords: the helper script judges a lost sign-in with the same words as the app (../cliSetup/authCore.ts)
  const data = { version: 1, claudeExe, codexExe, agy: agyOk, defaults: subagentDefaults, authWords: helperAuthWords }
  writeAtomic(join(app.getPath('userData'), RUNTIME_FILE), `${JSON.stringify(data, null, 2)}\n`)
  return { claudeExe, codexExe, agy: !!agyOk }
}

const runtimeQuiet = (): Promise<void> => writeRuntime().then(() => undefined, () => undefined)

/**
 * 방 도우미 (../codex/collabCore.ts): what a room run with helpers needs from here. The same exe / script / data paths
 * the registration uses, the runtime file freshly written (the script finds the programs only through it) and the
 * person's options. missing = chosen helpers whose program was not found (left out of this run). `problem` = why no
 * helper can be used in this run (Korean, shown in the room).
 */
export async function collabSetup(helpers: readonly Helper[]): Promise<
  | { ok: true; paths: SubagentPaths; claudeExe: string | null; missing: Helper[]; maxCalls: number; timeoutSec: number }
  | { ok: false; problem: string }
> {
  const p = paths()
  if (!existsSync(p.script)) return { ok: false, problem: '도우미 파일을 찾지 못했어요.' }
  let rt: Awaited<ReturnType<typeof writeRuntime>>
  try {
    rt = await writeRuntime()
  } catch {
    return { ok: false, problem: '도우미 설정 파일을 쓰지 못했어요.' }
  }
  const missing = helpers.filter((h) => (h === 'claude' ? !rt.claudeExe : h === 'codex' ? !rt.codexExe : !rt.agy))
  const opts = subagentOptions()
  return { ok: true, paths: p, claudeExe: rt.claudeExe, missing, maxCalls: opts.collabMaxCalls, timeoutSec: opts.timeoutMin * 60 + 60 }
}

/** screen words + the room approval card line (config/subagents.default.json "text", subagents.json "text" over it) */
export function helperText(): Record<string, string> {
  const u = readJson(userFile())
  return mergeHelperText(
    (subagentDefaults as { text?: unknown }).text,
    u && typeof u === 'object' ? (u as { text?: unknown }).text : undefined
  )
}

function codexConfigFile(): string {
  const h = process.env.CODEX_HOME
  return join(h && isAbsolute(h) ? h : join(homedir(), '.codex'), 'config.toml')
}

/** Codex's own default wait for one MCP tool is 60 s: give our table the helper timeout + 1 minute. */
function setCodexToolTimeout(): string | null {
  const opts = mergeSubagentOptions(subagentDefaults, readJson(userFile()))
  const file = codexConfigFile()
  try {
    const next = withToolTimeout(readFileSync(file, 'utf8'), opts.timeoutMin * 60 + 60)
    if (next === null) return 'Codex 설정에서 연결을 찾지 못해 기다리는 시간을 늘리지 못했어요.'
    writeAtomic(file, next)
    return null
  } catch {
    return 'Codex 설정 파일을 고치지 못해 기다리는 시간이 60초로 남았어요. 긴 질문은 중간에 끊길 수 있어요.'
  }
}

async function target(engine: CcMcpEngine, refresh: boolean, agyHelper: boolean): Promise<CcSubagentTarget> {
  const base = { engine, helpers: helpersFor(engine, agyHelper) }
  const l = await list(engine, undefined, refresh)
  if (l.error) {
    const notFound = /찾지 못했어요/.test(l.error)
    return { ...base, state: 'unknown', cliFound: !notFound, error: l.error }
  }
  const s = subagentState(l.servers, paths())
  const error = s.server?.status === 'failed' ? '연결은 되어 있지만 시작 확인에 실패했어요. 다시 연결해 보세요.' : undefined
  return { ...base, state: s.state, cliFound: true, ...(error ? { error } : {}) }
}

export async function status(refresh = false): Promise<CcSubagentStatus> {
  await runtimeQuiet() // the screen opened: pick up a newly installed CLI
  const opts = mergeSubagentOptions(subagentDefaults, readJson(userFile()))
  const agyOn = agyAllowed()
  const [targets, agy] = await Promise.all([
    Promise.all((['claude', 'codex'] as CcMcpEngine[]).map((e) => target(e, refresh, agyOn && opts.antigravityHelper))),
    agyOn ? getAgyStatus() : Promise.resolve(null)
  ])
  return {
    targets,
    antigravityOn: agyOn,
    antigravityHelper: opts.antigravityHelper,
    antigravity: agy
      ? { found: agy.found, version: agy.version, ...(agy.error ? { error: agy.error } : {}), test: agyTest }
      : null,
    allowEdits: opts.allowEdits,
    timeoutMin: opts.timeoutMin,
    roles: { claude: opts.claudeRole, codex: opts.codexRole, antigravity: opts.antigravityRole },
    text: helperText(),
    models: opts.models,
    efforts: opts.efforts,
    optionsFile: userFile()
  }
}

/** Save one helper's role into the user's subagents.json, keeping every other key the user wrote there. */
export async function setRole(helper: unknown, role: unknown): Promise<CcSubagentStatus> {
  const key = roleKey(helper)
  const text = cleanRole(role)
  if (text === null) throw new Error('용도는 글자로 적어 주세요.')
  saveOptions({ [key]: text })
  return status(false)
}

/** The helper server reads subagents.json again on each tool call. */
export async function setModel(helper: unknown, model: unknown, effort?: unknown): Promise<CcSubagentStatus> {
  saveOptions(helperModelPatch(helper, model, effort, (engine, value) => ccFindModel(getCatalog(engine), value)?.efforts))
  return status(false)
}

// ---------- [연결 시험] (Antigravity) ----------

/** last test this app session (login can change outside the app, so it is never stored) */
let agyTest: { at: number; ok: boolean; text: string } | null = null
let agyTesting = false

/** One tiny read-only `agy -p` with the same pinned read-only settings as the helper. Never throws for a failed
 *  run: the result goes into status().antigravity.test. */
export async function testAgy(): Promise<CcSubagentStatus> {
  if (!agyAllowed()) throw new Error('먼저 설정 화면에서 Antigravity 를 켜 주세요.')
  if (agyTesting) throw new Error('이미 시험 중이에요.')
  const updBlock = toolStartBlock('antigravity') // ./toolUpdate.ts is replacing agy
  if (updBlock) throw new Error(updBlock)
  const sp = await agySpawn()
  if (!sp) throw new Error('agy 를 찾지 못했어요.')
  const flags = ['--output-format', 'json', '--settings', AGY_READ_ONLY_SETTINGS]
  assertSafeAgyFlags(flags)
  agyTesting = true
  const startedAt = Date.now()
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' }
    delete env.CLAUDECODE
    delete env.CLAUDE_CODE_ENTRYPOINT
    delete env.CLAUDE_CODE_SSE_PORT
    const r = await new Promise<{ failed: boolean; stdout: string; stderr: string }>((resolve) => {
      execFile(
        sp.command,
        [...sp.prefix, '-p', 'Reply with exactly: ok', ...flags],
        { cwd: tmpdir(), env, timeout: 120_000, windowsHide: true, maxBuffer: 1024 * 1024 },
        (err, stdout, stderr) => resolve({ failed: !!err, stdout: String(stdout), stderr: String(stderr) })
      )
    })
    let success = false
    let jsonError = ''
    let isJson = false
    try {
      const j = JSON.parse(r.stdout.trim()) as { status?: unknown; error?: unknown }
      isJson = true
      success = j.status === 'SUCCESS'
      const err = j.error
      jsonError = typeof err === 'string' ? err : err && typeof err === 'object' ? String((err as { message?: unknown }).message ?? '') : ''
    } catch {
      /* not JSON: failed below */
    }
    const errText = `${r.stderr}\n${r.stdout}`
    // sign-in check (./runAuth.ts): agy's error output and the result's error, never its answer (the JSON's response)
    const login = !success && loginLost('antigravity', [r.stderr, jsonError, isJson ? '' : r.stdout])
    reportRun('antigravity', startedAt, success, login)
    agyTest = success
      ? { at: Date.now(), ok: true, text: '시험 성공: Antigravity 가 답했어요.' }
      : {
          at: Date.now(),
          ok: false,
          text: login
            ? loginLostText()
            : `시험 실패: ${errText.trim().split(/\r?\n/).filter(Boolean).slice(0, 2).join(' ').slice(0, 200) || (r.failed ? '실행이 실패했어요.' : '답이 없었어요.')}`
        }
  } finally {
    agyTesting = false
  }
  return status(false)
}

/** Antigravity 도우미 on / off (subagents.json antigravityHelper, other keys kept). On needs Antigravity on. */
export async function setAgyHelper(on: unknown): Promise<CcSubagentStatus> {
  if (typeof on !== 'boolean') throw new Error('켜기 / 끄기 값이 올바르지 않아요.')
  if (on && !agyAllowed()) throw new Error('먼저 설정 화면에서 Antigravity 를 켜 주세요.')
  saveOptions({ antigravityHelper: on })
  await runtimeQuiet() // agy path in (or out of) the runtime file
  return status(false)
}

export async function connect(engine: CcMcpEngine): Promise<CcMcpResult> {
  const p = paths()
  if (!existsSync(p.script)) return { ok: false, output: '', error: `도우미 파일이 없어요: ${p.script}` }
  await writeRuntime()
  // an old registration (other app folder / dev build) is replaced
  const l = await list(engine, undefined, true)
  if (l.error) return { ok: false, output: '', error: l.error }
  const old = l.servers.find((s) => s.name === SUBAGENT_NAME)
  if (old) {
    const r = await remove(engine, SUBAGENT_NAME, old.scope)
    if (!r.ok) return r
  }
  const r = await add(subagentAddSpec(engine, p))
  if (r.ok && engine === 'codex') {
    const warn = setCodexToolTimeout()
    if (warn) return { ...r, output: `${r.output}\n${warn}`.trim() }
  }
  return r
}

export async function disconnect(engine: CcMcpEngine): Promise<CcMcpResult> {
  const l = await list(engine, undefined, true)
  if (l.error) return { ok: false, output: '', error: l.error }
  const old = l.servers.find((s) => s.name === SUBAGENT_NAME)
  if (!old) return { ok: true, output: '이미 해제되어 있어요.' }
  return remove(engine, SUBAGENT_NAME, old.scope)
}

const safe = async (run: () => Promise<CcMcpResult>): Promise<CcMcpResult> => {
  try {
    return await run()
  } catch (e) {
    return { ok: false, output: '', error: String((e as Error)?.message ?? e).slice(0, 400) }
  }
}

export function registerSubagentIpc(): void {
  handle(CcChannels.subagentStatus, (req) => status((req as { refresh?: unknown } | undefined)?.refresh === true))
  handle(CcChannels.subagentConnect, (req) => safe(() => connect(checkMcpEngine(req?.engine))))
  handle(CcChannels.subagentDisconnect, (req) => safe(() => disconnect(checkMcpEngine(req?.engine))))
  handle(CcChannels.subagentSetRole, (req) => setRole(req?.helper, req?.role))
  handle(CcChannels.subagentSetModel, (req) => setModel(req?.helper, req?.model, req?.effort))
  handle(CcChannels.subagentSetAgy, (req) => setAgyHelper(req?.on))
  handle(CcChannels.subagentTestAgy, () => testAgy())
  // keep the script's paths fresh after start (only if the user ever connected)
  setTimeout(() => {
    if (existsSync(join(app.getPath('userData'), RUNTIME_FILE))) void runtimeQuiet()
  }, 8000).unref()
}
