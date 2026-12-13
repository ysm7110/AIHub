// [cc] Model catalog per engine: the exact models (with versions) each installed CLI offers.
// Claude: Agent SDK supportedModels() on a query whose prompt never yields (the CLI starts, no model call is made,
// nothing is spent; same trick as src/main/usage/limits.ts). Codex: `codex app-server` JSON-RPC model/list.
// Antigravity: no catalog here (its `agy models` list stays behind cc:models and the agyAllowed gate).
// Order of trust: live read (kept 6 h in memory) -> last good list saved in userData -> config/models.default.json.
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { query } from '@anthropic-ai/claude-agent-sdk'
import {
  CC_EFFORTS_OF,
  CC_MODEL_VALUE_RE,
  type CcEffort,
  type CcEngine,
  type CcModelCatalog,
  type CcModelInfo,
  type CcRoom
} from '../../shared/ipc'
import { ccBareId, ccFindModel, ccModelValue, ccNameOfId, ccParseModelId, ccParseModelName } from '../../shared/ccModels'
import { codexExePath } from '../codex/exe'
import { exePath } from './exe'
import defaults from '../../../config/models.default.json'

type Engine = 'claude' | 'codex'
const ENGINES: Engine[] = ['claude', 'codex']
const isEngine = (e: CcEngine): e is Engine => e === 'claude' || e === 'codex'

const FRESH_MS = 6 * 60 * 60_000
const TIMEOUT_MS = 30_000
/** after a failed background read: wait before trying again by itself (the refresh button always tries) */
const RETRY_MS = 10 * 60_000
const MAX_MODELS = 60
const EFFORT_SET = new Set<string>([...CC_EFFORTS_OF.codex, 'persistent'].filter((e) => e !== 'default'))

interface Slot {
  models: CcModelInfo[]
  fetchedAt: number
  /** read from the CLI in this app session */
  live: boolean
  error?: string
}

const mem: Partial<Record<Engine, Slot>> = {}
/** failure of the last live read while there is no slot to keep it in (built-in list in use) */
const errors: Partial<Record<Engine, string>> = {}
const inflight: Partial<Record<Engine, Promise<void>>> = {}
const lastTry: Record<Engine, number> = { claude: 0, codex: 0 }
let diskLoaded = false
let onChange: (c: CcModelCatalog) => void = () => {}

/** The IPC layer subscribes so a finished read reaches the renderer ('models' event). */
export function onCatalogChange(fn: (c: CcModelCatalog) => void): void {
  onChange = fn
}

// ---------- cleaning (everything from a CLI / a file goes through here) ----------

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')

function cleanEfforts(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  const out: string[] = []
  for (const e of v) {
    const s = typeof e === 'string' ? e : str((e as { reasoningEffort?: unknown } | null)?.reasoningEffort, 20)
    if (EFFORT_SET.has(s) && !out.includes(s)) out.push(s)
  }
  return out
}

function cleanEntry(v: unknown): CcModelInfo | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const value = str(o.value, 82)
  // the value is later passed to the CLI: anything outside the safe pattern is dropped here
  if (!CC_MODEL_VALUE_RE.test(value)) return null
  const rawId = str(o.id, 82)
  const id = rawId && CC_MODEL_VALUE_RE.test(rawId) ? ccBareId(rawId) : ''
  const name = str(o.name, 60)
  const parsed = (id && ccParseModelId(id)) || ccParseModelName(name) || ccParseModelId(value)
  const efforts = cleanEfforts(o.efforts)
  const def = str(o.defaultEffort, 20)
  const m: CcModelInfo = {
    value,
    id,
    name,
    description: str(o.description, 200),
    isDefault: o.isDefault === true,
    efforts
  }
  if (def && efforts.includes(def)) m.defaultEffort = def
  if (parsed) {
    m.family = parsed.family
    m.version = parsed.version
  }
  return m
}

function cleanList(v: unknown): CcModelInfo[] {
  if (!Array.isArray(v)) return []
  const out: CcModelInfo[] = []
  for (const x of v) {
    const m = cleanEntry(x)
    if (m && !out.some((o) => o.value === m.value)) out.push(m)
    if (out.length >= MAX_MODELS) break
  }
  return out
}

// ---------- disk ----------

const cachePath = (): string => join(app.getPath('userData'), 'models.cache.json')

function loadDisk(): void {
  if (diskLoaded) return
  diskLoaded = true
  try {
    if (!existsSync(cachePath())) return
    const j = JSON.parse(readFileSync(cachePath(), 'utf8')) as Record<string, { fetchedAt?: unknown; models?: unknown }>
    for (const e of ENGINES) {
      const models = cleanList(j?.[e]?.models)
      const at = j?.[e]?.fetchedAt
      if (models.length && typeof at === 'number' && Number.isFinite(at) && at > 0 && !mem[e]) {
        mem[e] = { models, fetchedAt: at, live: false }
      }
    }
  } catch {
    /* broken file: ignored, rewritten at the next good read */
  }
}

function saveDisk(): void {
  try {
    const out: Record<string, unknown> = { version: 1 }
    for (const e of ENGINES) {
      const s = mem[e]
      if (s) out[e] = { fetchedAt: s.fetchedAt, models: s.models }
    }
    writeFileSync(cachePath(), JSON.stringify(out, null, 2), 'utf8')
  } catch {
    /* read-only profile: the list stays in memory */
  }
}

const builtin = (engine: Engine): CcModelInfo[] => cleanList((defaults as Record<string, unknown>)[engine])

// ---------- live reads ----------

async function readClaude(): Promise<CcModelInfo[]> {
  const exe = await exePath()
  if (!exe) throw new Error('Claude Code(claude.exe)를 찾지 못했어요.')
  const env: Record<string, string | undefined> = { ...process.env }
  delete env.CLAUDECODE
  delete env.CLAUDE_CODE_ENTRYPOINT
  delete env.CLAUDE_CODE_SSE_PORT
  const abort = new AbortController()
  // A prompt stream that never yields: the CLI starts but no model call is made.
  async function* never(): AsyncGenerator<never> {
    await new Promise<void>(() => {})
  }
  const q = query({
    prompt: never(),
    options: { pathToClaudeCodeExecutable: exe, env, settingSources: [], abortController: abort }
  })
  let timeout: NodeJS.Timeout | undefined
  try {
    const list = await Promise.race([
      q.supportedModels(),
      new Promise<never>((_, rej) => {
        timeout = setTimeout(() => rej(new Error('시간 초과')), TIMEOUT_MS)
      })
    ])
    const models = cleanList(
      (Array.isArray(list) ? list : []).map((m) => ({
        value: m.value,
        id: m.resolvedModel ?? (m.value === 'default' ? '' : m.value),
        name: m.displayName,
        description: m.description,
        isDefault: m.value === 'default',
        efforts: m.supportsEffort ? m.supportedEffortLevels : []
      }))
    )
    // the 'default' row is named after what it resolves to ("Default (recommended)" says nothing about the version)
    const def = models.find((m) => m.value === 'default')
    if (def) {
      const same = models.find((m) => m !== def && m.id && m.id === def.id)
      def.name = same?.name ?? (def.id ? (ccParseModelId(def.id)?.name ?? def.id) : '')
      def.description = def.description.replace(/^[^·]{1,40}·\s*/, '')
      const p = (def.id && ccParseModelId(def.id)) || ccParseModelName(def.name)
      def.family = p ? p.family : undefined
      def.version = p ? p.version : undefined
    }
    if (!models.length) throw new Error('모델 목록이 비어 있어요.')
    return models
  } finally {
    clearTimeout(timeout)
    try {
      q.close()
    } catch {
      /* ignore */
    }
    abort.abort()
  }
}

async function readCodex(): Promise<CcModelInfo[]> {
  const exe = await codexExePath()
  if (!exe) throw new Error('Codex(codex.exe)를 찾지 못했어요.')
  return new Promise<CcModelInfo[]>((resolve, reject) => {
    const cp = spawn(exe, ['app-server'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let buf = ''
    let done = false
    let page = 0
    const rows: unknown[] = []
    const finish = (err: Error | null, v?: CcModelInfo[]): void => {
      if (done) return
      done = true
      clearTimeout(to)
      try {
        cp.stdin.end()
      } catch {
        /* ignore */
      }
      cp.kill()
      if (err) reject(err)
      else resolve(v as CcModelInfo[])
    }
    const to = setTimeout(() => finish(new Error('시간 초과')), TIMEOUT_MS)
    const send = (o: object): void => {
      try {
        cp.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
      } catch {
        /* handled by timeout / error */
      }
    }
    const complete = (): void => {
      const models = cleanList(
        rows
          .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object' && (r as { hidden?: unknown }).hidden !== true)
          .map((r) => ({
            value: r.model ?? r.id,
            id: r.model ?? r.id,
            name: r.displayName,
            description: r.description,
            isDefault: r.isDefault === true,
            efforts: r.supportedReasoningEfforts,
            defaultEffort: r.defaultReasoningEffort
          }))
      )
      if (!models.length) return finish(new Error('모델 목록이 비어 있어요.'))
      finish(null, models)
    }
    cp.stdin.on('error', (e) => finish(e))
    cp.on('error', (e) => finish(e))
    cp.on('exit', () => finish(new Error('codex 가 먼저 종료됐어요.')))
    cp.stderr.on('data', () => {})
    cp.stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf8')
      if (buf.length > 2_000_000) return finish(new Error('응답이 너무 커요.'))
      let i: number
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        let m: { id?: number; result?: unknown; error?: unknown }
        try {
          m = JSON.parse(line)
        } catch {
          continue
        }
        if (m.id === 1) {
          if (m.error) return finish(new Error('Codex 초기화에 실패했어요.'))
          send({ method: 'initialized' })
          send({ id: 2, method: 'model/list', params: {} })
        } else if (typeof m.id === 'number' && m.id >= 2) {
          if (m.error) return finish(new Error('이 Codex 버전은 모델 목록을 알려 주지 않아요.'))
          const r = m.result as { data?: unknown; models?: unknown; nextCursor?: unknown } | unknown[] | null
          const data = Array.isArray(r) ? r : Array.isArray(r?.data) ? r.data : Array.isArray(r?.models) ? r.models : []
          rows.push(...(data as unknown[]))
          const next = Array.isArray(r) ? null : r?.nextCursor
          if (typeof next === 'string' && next && ++page < 5 && rows.length < MAX_MODELS) {
            send({ id: 2 + page, method: 'model/list', params: { cursor: next } })
          } else complete()
        }
      }
    })
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'ai-hub', version: app.getVersion() } } })
  })
}

// ---------- catalog ----------

function snapshot(engine: CcEngine): CcModelCatalog {
  if (!isEngine(engine)) return { engine, models: [], fetchedAt: null, source: 'builtin' }
  loadDisk()
  const s = mem[engine]
  const cat: CcModelCatalog = s
    ? {
        engine,
        models: s.models,
        fetchedAt: s.fetchedAt,
        source: s.live && !s.error && Date.now() - s.fetchedAt < FRESH_MS ? 'live' : 'cache'
      }
    : { engine, models: builtin(engine), fetchedAt: null, source: 'builtin' }
  const error = s ? s.error : errors[engine]
  if (error) cat.error = error
  if (inflight[engine]) cat.refreshing = true
  return cat
}

/** Current list without waiting (memory -> saved file -> built-in). Never starts a CLI. */
export const getCatalog = (engine: CcEngine): CcModelCatalog => snapshot(engine)

/** Already-open pickers share the result. Don't start unused tools just because one was updated. */
export function catalogAfterCliChange(engine: Engine): void {
  if (!lastTry[engine]) return
  // An outstanding read can still be from the previous executable.
  const pending = inflight[engine]
  if (pending) void pending.then(() => refresh(engine))
  else void refresh(engine)
}

function refresh(engine: Engine): Promise<void> {
  const running = inflight[engine]
  if (running) return running
  lastTry[engine] = Date.now()
  const p = (async () => {
    try {
      const models = engine === 'claude' ? await readClaude() : await readCodex()
      mem[engine] = { models, fetchedAt: Date.now(), live: true }
      delete errors[engine]
      saveDisk()
    } catch (e) {
      const msg = (e instanceof Error ? e.message : '읽기 실패').slice(0, 160)
      const s = mem[engine]
      if (s) s.error = msg
      else errors[engine] = msg
    }
  })().finally(() => {
    delete inflight[engine]
    onChange(snapshot(engine))
  })
  inflight[engine] = p
  return p
}

/** cc:modelCatalog. force = read from the CLI now and wait; otherwise answer at once and refresh in the background
 *  when the list is older than 6 hours (or was never read). */
export async function catalogFor(engine: CcEngine, force: boolean): Promise<CcModelCatalog> {
  if (!isEngine(engine)) return snapshot(engine)
  if (force) {
    await refresh(engine)
    return snapshot(engine)
  }
  if (snapshot(engine).source !== 'live' && !inflight[engine] && Date.now() - lastTry[engine] > RETRY_MS) void refresh(engine)
  return snapshot(engine)
}

// ---------- helpers for validation / runs / labels ----------

type ModelRef = Pick<CcRoom, 'engine' | 'model' | 'modelSlug'>

export const findEntry = (r: ModelRef): CcModelInfo | undefined =>
  isEngine(r.engine) ? ccFindModel(snapshot(r.engine), ccModelValue(r)) : undefined

/**
 * Effort a model can really take: the given one when the catalog row lists it (or the model is not in the
 * catalog), else 'default'. dropped = the effort that was not supported.
 */
export function supportedEffort(r: ModelRef, effort: CcEffort): { effort: CcEffort; dropped?: CcEffort } {
  if (effort === 'default') return { effort }
  if (!CC_EFFORTS_OF[r.engine].includes(effort)) return { effort: 'default', dropped: effort }
  const entry = findEntry(r)
  if (entry && !entry.efforts.includes(effort)) return { effort: 'default', dropped: effort }
  return { effort }
}

/** "Opus 5.5 (claude-opus-5-5)" for an id the CLI reported / the room asked for. */
export function idLabel(engine: CcEngine, id: string): string {
  const name = ccNameOfId(isEngine(engine) ? snapshot(engine) : null, id)
  return name === id ? id : `${name} (${id})`
}

const CLI_NAME: Record<CcEngine, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'agy' }

/** Room / member model for exports and the start line: exact versioned name, with what an alias points to.
 *  lastModel = the id the CLI reported at the last run (wins over the catalog for aliases). */
export function settingLabel(r: ModelRef, lastModel = ''): string {
  const v = ccModelValue(r)
  const entry = findEntry(r)
  const id = lastModel || entry?.id || ''
  if (v === 'default') return id ? `기본 모델 · 지금은 ${idLabel(r.engine, id)}` : `기본 모델 (${CLI_NAME[r.engine]} 설정)`
  if (entry && entry.value !== entry.id) {
    return id ? `${ccNameOfId(snapshot(r.engine), id)} (${v} → ${id})` : entry.name || v
  }
  return idLabel(r.engine, v)
}

/** Extra line for a failed run whose error says the model cannot be used (plan / account / wrong id). */
export function modelErrorHint(text: string): string | null {
  const t = text.slice(0, 4000)
  const hit =
    /model[^.\n]{0,80}(not (be )?(found|available|exist|supported|allowed)|does not exist|doesn't exist|unavailable|not have access|no access|is not enabled)/i.test(t) ||
    /(invalid|unknown|unsupported|unrecognized) model/i.test(t) ||
    /issue with the selected model|model_not_found|not_found_error[^\n]{0,60}model/i.test(t)
  return hit
    ? '이 모델을 지금 계정이나 요금제에서 쓸 수 없는 것 같아요. 위쪽의 모델 칩을 눌러 다른 모델(예: 기본)로 바꾼 뒤 다시 보내 보세요.'
    : null
}
