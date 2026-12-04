// [cc/toolUpdate] AI 도구 자동 업데이트 + 업데이트 소식 (IPC cc:toolUpd* / cc:toolNews*; 도구 점검 화면 and the
// 업데이트 소식 window, ../../renderer/ClaudeCode/ToolUpdate.tsx). Modeled on ./unityUpdate.ts.
//  - Claude Code: `claude --version` (the app's own lookup, ./exe.ts) vs the npm dist-tag of the user's channel
//    (~/.claude/settings.json autoUpdatesChannel). Install = `<claude.exe> update` (the CLI decides how: native
//    installer or package manager).
//  - Codex: only an npm global install (exe inside `npm root -g`, no path typed in settings) is installed:
//    `node <npm-cli.js> i -g @openai/codex@latest`. Anything else: "새 버전 있음" only (toast once per version).
//  - Antigravity: updates itself. Only while agyAllowed(): its version is recorded, a change becomes news.
//  - startDelaySec after app start, then every intervalHours. An install runs only when nothing of the app uses
//    the tool (runs, reviews, small-model questions) and, for Codex, no codex.exe runs on the PC (Windows keeps a
//    running exe locked). Otherwise it waits (retryBusyMin, sooner when a run ends). A failed install is not tried
//    again by itself that day. While installing, new Claude / Codex runs are refused (./toolGate.ts).
//  - after a version change: change notes from GitHub (main only, fixed hosts, only on a change) -> a short Korean
//    summary by the small model (./handoff.ts askSmallModel: no tools, no settings, haiku) -> one toast + news.
//  - every command: fixed argument arrays, no shell, windowsHide, a time limit. The renderer sends only ids.
// State: userData/tool-update.json. Settings: config/tool-update.default.json + userData/tool-update.user.json.
// Pure parts: ./toolUpdateCore.ts
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { app } from 'electron'
import defaults from '../../../config/tool-update.default.json'
import type { ToolNews, ToolUpdId, ToolUpdTool, ToolUpdView } from '../../shared/ipc'
import { notifyDone } from '../activity/notify'
import { agyAllowed, getAgyStatus, resetAgyCache } from '../antigravity/exe'
import { configuredExePath as codexConfigured, getCodexStatus, resetCodexExeCache } from '../codex/exe'
import { hubEvents } from '../events'
import { handle } from '../ipc/handle'
import { getMainWindow, showMainWindow } from '../windows/mainWindow'
import { getStatus as getClaudeStatus, resetExeCache } from './exe'
import { askSmallModel } from './handoff'
import { whereAll } from './proc'
import { activeReviewCount } from './review'
import { runs } from './runCore'
import { releaseToolLock, smallAskCount, tryToolLock } from './toolGate'
import {
  TOOL_IDS,
  TOOL_LABEL,
  addNews,
  capText,
  changedVersion,
  changelogSection,
  channelOf,
  cleanSummary,
  countTasks,
  decideTool,
  emptyToolState,
  isNewer,
  isNpmGlobalExe,
  localDay,
  mergeToolConfig,
  newestInChangelog,
  newsId,
  NEWS_ID_RE,
  okUrl,
  parseNpmVersion,
  parseToolState,
  pickDistTag,
  releaseBody,
  stableBetween,
  summaryPrompt,
  tagFor,
  toolBusyReason,
  toolInstallFlow,
  versionIn,
  type InstallTool,
  type NewsItem,
  type ToolId,
  type ToolProc,
  type ToolUpdateConfig,
  type ToolUpdateState
} from './toolUpdateCore'
import { nextDue } from './unityUpdateCore'

// ---------- settings ----------

const userPath = (): string => join(app.getPath('userData'), 'tool-update.user.json')

function readJson(p: string, max: number): unknown {
  try {
    if (!existsSync(p) || statSync(p).size > max) return null
    return JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as unknown
  } catch {
    return null
  }
}

const cfg = (): ToolUpdateConfig => mergeToolConfig(defaults, readJson(userPath(), 1024 * 1024))

function writeAtomic(p: string, text: string): void {
  const tmp = `${p}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, text, 'utf8')
    renameSync(tmp, p)
  } catch (e) {
    try {
      unlinkSync(tmp)
    } catch {
      /* no temp file */
    }
    throw e
  }
}

function saveUser(patch: (cur: Record<string, unknown>) => Record<string, unknown>): void {
  const p = userPath()
  let base: Record<string, unknown> = {}
  if (existsSync(p)) {
    const cur = readJson(p, 1024 * 1024)
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) {
      throw new Error(`${p} 파일 내용이 올바른 JSON 이 아니라 저장하지 않았어요. 파일을 고치거나 지워 주세요.`)
    }
    base = cur as Record<string, unknown>
  }
  try {
    writeAtomic(p, `${JSON.stringify(patch(base), null, 2)}\n`)
  } catch (e) {
    throw new Error(`설정을 저장하지 못했어요 (기존 설정은 그대로예요): ${String((e as Error).message).slice(0, 150)}`)
  }
}

// ---------- state file ----------

const stateFile = (): string => join(app.getPath('userData'), 'tool-update.json')
let stCache: ToolUpdateState | null = null

function readState(): ToolUpdateState {
  if (stCache) return stCache
  const raw = readJson(stateFile(), 4 * 1024 * 1024)
  stCache = raw ? parseToolState(raw) : emptyToolState()
  return stCache
}

function writeState(f: (s: ToolUpdateState) => void): ToolUpdateState {
  const next = structuredClone(readState())
  f(next)
  stCache = next
  try {
    writeAtomic(stateFile(), `${JSON.stringify(next, null, 2)}\n`)
  } catch {
    /* kept in memory; the next write tries again */
  }
  return next
}

// ---------- processes ----------

function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.CLAUDECODE
  delete env.CLAUDE_CODE_ENTRYPOINT
  delete env.CLAUDE_CODE_SSE_PORT
  return env
}

/** a program with a fixed argument array: no shell, no window, stdin closed, output capped, killed at the limit */
function runProc(file: string, args: string[], timeoutMs: number): Promise<ToolProc> {
  return new Promise((resolve) => {
    let out = ''
    let err = ''
    let done = false
    const cap = (s: string, add: string): string => (s.length > 200_000 ? s : s + add)
    const finish = (r: ToolProc): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(r)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(file, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], cwd: homedir(), env: childEnv() })
    } catch (e) {
      resolve({ code: null, stdout: '', stderr: '', timedOut: false, startError: String((e as Error)?.message ?? e) })
      return
    }
    const timer = setTimeout(() => {
      try {
        // the whole tree (npm starts more node processes)
        if (child.pid) spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        else child.kill()
      } catch {
        /* gone */
      }
      finish({ code: null, stdout: out, stderr: err, timedOut: true })
    }, timeoutMs)
    child.stdout?.setEncoding('utf8').on('data', (d: string) => (out = cap(out, d)))
    child.stderr?.setEncoding('utf8').on('data', (d: string) => (err = cap(err, d)))
    child.on('error', (e) => finish({ code: null, stdout: out, stderr: err, timedOut: false, startError: e.message }))
    child.on('close', (code) => finish({ code, stdout: out, stderr: err, timedOut: false }))
  })
}

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

/** npm without a shell: node.exe + npm's own npm-cli.js (npm.cmd can not be started without cmd.exe) */
let npmCache: { node: string; cli: string } | null = null
async function findNpm(): Promise<{ node: string; cli: string } | null> {
  if (npmCache && isFile(npmCache.node) && isFile(npmCache.cli)) return npmCache
  const cliIn = (dir: string): string => join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js')
  const nodes = (await whereAll('node')).filter((l) => isAbsolute(l) && /\.exe$/i.test(l) && isFile(l))
  for (const n of nodes) {
    if (isFile(cliIn(dirname(n)))) return (npmCache = { node: n, cli: cliIn(dirname(n)) })
  }
  for (const c of (await whereAll('npm.cmd')).filter((l) => isAbsolute(l))) {
    const dir = dirname(c)
    const node = isFile(join(dir, 'node.exe')) ? join(dir, 'node.exe') : nodes[0]
    if (node && isFile(cliIn(dir))) return (npmCache = { node, cli: cliIn(dir) })
  }
  return null
}

async function npm(args: string[], timeoutMs: number): Promise<ToolProc> {
  const n = await findNpm()
  if (!n) return { code: null, stdout: '', stderr: '', timedOut: false, startError: 'npm(Node.js) 을 찾지 못했어요.' }
  return runProc(n.node, [n.cli, ...args], timeoutMs)
}

/** programs of the npm Codex package (vendor folder) that keep its files locked while they run */
const CODEX_IMAGES = ['codex.exe', 'codex-code-mode-host.exe', 'codex-command-runner.exe']

/** those processes on the PC (terminals, 도우미 MCP, other apps); -1 = could not tell */
async function codexProcesses(): Promise<number> {
  const r = await runProc('tasklist.exe', ['/FO', 'CSV', '/NH'], 15_000)
  return r.code === 0 ? countTasks(r.stdout, CODEX_IMAGES) : -1
}

// ---------- network (main only, fixed hosts, rare) ----------

async function fetchText(url: string, accept: string, max = 4 * 1024 * 1024): Promise<string> {
  if (!okUrl(url)) throw new Error('허용되지 않은 주소예요.')
  const r = await fetch(url, {
    headers: { 'User-Agent': 'ai-hub-desktop', Accept: accept },
    redirect: 'error',
    signal: AbortSignal.timeout(30_000)
  })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  const t = await r.text()
  return t.length > max ? t.slice(0, max) : t
}

let changelogCache: { at: number; text: string } | null = null
async function claudeChangelog(c: ToolUpdateConfig): Promise<string> {
  if (changelogCache && Date.now() - changelogCache.at < 3_600_000) return changelogCache.text
  const text = await fetchText(c.claudeChangelogUrl, 'text/plain')
  changelogCache = { at: Date.now(), text }
  return text
}

/** change notes of from -> to: text (English, capped), the versions in it and where it came from */
async function fetchNotes(tool: ToolId, from: string, to: string, c: ToolUpdateConfig): Promise<{ notes: string; url: string; versions: string[]; error: string }> {
  try {
    if (tool === 'claude') {
      const s = changelogSection(await claudeChangelog(c), from, to, 60_000)
      return { notes: s.text, url: 'https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md', versions: s.versions, error: s.text ? '' : '변경 내역에서 이 버전을 찾지 못했어요.' }
    }
    if (tool === 'codex') {
      const v = await npm(['view', '@openai/codex', 'versions', '--json'], 60_000)
      const between = stableBetween(v.stdout, from, to, c.codexMaxReleases)
      const list = between.list.length ? between.list : /^\d+\.\d+\.\d+$/.test(to) ? [to] : []
      const parts: string[] = []
      for (const ver of list) {
        const tag = tagFor(c.codexTagPattern, ver)
        const url = tag ? c.codexReleaseUrl.replace('{tag}', encodeURIComponent(tag)) : ''
        if (!url || !okUrl(url)) continue
        try {
          const b = releaseBody(await fetchText(url, 'application/vnd.github+json', 1024 * 1024))
          if (b.body.trim()) parts.push(`## ${ver}\n\n${b.body.trim()}`)
        } catch {
          /* one missing release is skipped */
        }
      }
      if (between.skipped) parts.push(`(그 이전 ${between.skipped}개 버전의 내역은 생략했어요)`)
      return {
        notes: capText(parts.join('\n\n'), 60_000),
        url: 'https://github.com/openai/codex/releases',
        versions: list,
        error: parts.length ? '' : 'GitHub 에서 릴리스 내역을 받지 못했어요.'
      }
    }
    return { notes: '', url: '', versions: [to], error: '' }
  } catch (e) {
    return { notes: '', url: '', versions: [], error: `변경 내역을 받지 못했어요: ${String((e as Error)?.message ?? e).slice(0, 150)}` }
  }
}

// ---------- in memory ----------

const appStart = Date.now()
const running: Record<ToolId, '' | 'check' | 'install'> = { claude: '', codex: '', antigravity: '' }
const waiting: Record<ToolId, string> = { claude: '', codex: '', antigravity: '' }
const found: Record<ToolId, boolean | null> = { claude: null, codex: null, antigravity: null }
const installable: Record<InstallTool, { ok: boolean; note: string; exe: string }> = {
  claude: { ok: false, note: '', exe: '' },
  codex: { ok: false, note: '', exe: '' }
}
let checking = false
let timer: NodeJS.Timeout | undefined
let nextAt: number | null = null
let quitting = false
let newsChain: Promise<void> = Promise.resolve()
const summarizing = new Set<string>()

const anyRunning = (): boolean => checking || TOOL_IDS.some((t) => running[t])

function busyFor(tool: InstallTool, processes: number): string {
  let n = 0
  for (const r of runs.values()) if (r.engine === 'claude' || r.engine === 'codex') n++
  return toolBusyReason({ runs: n, reviews: activeReviewCount(), smallAsks: smallAskCount(), processes: tool === 'codex' ? processes : 0 })
}

const COMMAND: Record<InstallTool, string> = { claude: 'claude update', codex: 'npm i -g @openai/codex@latest' }

function newsView(n: NewsItem): ToolNews {
  return { ...n, label: TOOL_LABEL[n.tool] }
}

function view(): ToolUpdView {
  const st = readState()
  const c = cfg()
  const today = localDay(Date.now())
  const tools: ToolUpdTool[] = TOOL_IDS.map((id) => {
    const t = st.tools[id]
    const agyOff = id === 'antigravity' && !agyAllowed()
    const inst = id === 'antigravity' ? null : installable[id]
    const avail = id !== 'antigravity' && isNewer(t.latest, t.current)
    return {
      id,
      label: TOOL_LABEL[id],
      found: agyOff ? false : found[id] ?? !!t.current,
      disabled: agyOff,
      auto: c.tools[id].auto,
      canInstall: !!inst?.ok,
      installNote: id === 'antigravity' ? 'Antigravity 는 스스로 업데이트해요. 앱은 버전이 바뀐 것만 알려줘요.' : inst?.note ?? '',
      current: t.current,
      latest: id === 'antigravity' ? '' : t.latest,
      updateAvailable: avail,
      lastCheckAt: t.lastCheckAt,
      checkError: t.checkError,
      waiting: avail ? waiting[id] : '',
      failedToday: !!t.failedDay && t.failedDay === today,
      running: running[id],
      lastResult: t.lastResult,
      command: inst?.ok ? COMMAND[id as InstallTool] : ''
    }
  })
  return {
    enabled: c.enabled,
    tools,
    news: st.news.map(newsView),
    summarize: c.summarize,
    summaryModel: c.summaryModel,
    intervalHours: c.intervalHours,
    nextCheckAt: c.enabled ? nextAt : null,
    optionsFile: userPath()
  }
}

// ---------- news ----------

function openNews(id: string): void {
  try {
    showMainWindow()
    const w = getMainWindow()
    if (w && !w.isDestroyed()) w.webContents.send('cc:toolNewsOpen', { id })
  } catch {
    /* window gone */
  }
}

function toast(key: string, title: string, onClick: () => void): void {
  try {
    notifyDone(key, 'AI 도구', onClick, title)
  } catch {
    /* a toast never breaks the update */
  }
}

async function summarize(n: NewsItem, c: ToolUpdateConfig): Promise<{ summary: string; note: string }> {
  if (!n.notes.trim()) return { summary: '', note: '' }
  if (!c.summarize) return { summary: '', note: '요약이 꺼져 있어 원문을 보여줘요.' }
  const prompt = summaryPrompt(c.summaryPrompt, TOOL_LABEL[n.tool], n.from, n.to, capText(n.notes, c.summaryMaxInputChars))
  const out = await askSmallModel(prompt, c.summaryTimeoutSec * 1000, c.summaryModel).catch(() => null)
  return out ? { summary: cleanSummary(out), note: '' } : { summary: '', note: '요약을 만들지 못해 원문을 보여줘요 (Claude Code 가 없거나 사용량 한도 근처일 수 있어요).' }
}

/** one news item: notes -> summary -> saved -> one toast. Queued (one at a time), never throws. */
function queueNews(tool: ToolId, from: string, to: string, byApp: boolean): void {
  newsChain = newsChain.then(async () => {
    if (quitting) return
    try {
      const c = cfg()
      const at = Date.now()
      const notes = await fetchNotes(tool, from, to, c)
      const item: NewsItem = {
        id: newsId(tool, to, at),
        tool,
        from,
        to,
        at,
        summary: '',
        summaryNote: notes.error,
        notes: notes.notes,
        notesUrl: notes.url,
        versions: notes.versions,
        byApp
      }
      if (tool === 'antigravity') item.summaryNote = ''
      else {
        const s = await summarize(item, c)
        item.summary = s.summary
        if (!notes.error) item.summaryNote = s.note
      }
      writeState((s) => {
        s.news = addNews(s.news, item, c.newsKeep)
      })
      const what = byApp ? '업데이트함' : '업데이트됨'
      toast(`tool-news:${tool}`, `${TOOL_LABEL[tool]} ${from ? `${from} → ` : ''}${to} ${what} · 소식 보기`, () => openNews(item.id))
    } catch {
      /* next change */
    }
  })
}

// ---------- check / install ----------

function claudeChannel(): string {
  const base = process.env.CLAUDE_CONFIG_DIR && isAbsolute(process.env.CLAUDE_CONFIG_DIR) ? process.env.CLAUDE_CONFIG_DIR : join(homedir(), '.claude')
  const p = join(base, 'settings.json')
  try {
    return existsSync(p) && statSync(p).size < 1024 * 1024 ? channelOf(readFileSync(p, 'utf8')) : ''
  } catch {
    return ''
  }
}

/** current version (fresh lookup) + whether the app may install it */
async function readCurrent(tool: ToolId): Promise<{ found: boolean; current: string; exe: string }> {
  if (tool === 'claude') {
    resetExeCache()
    const s = await getClaudeStatus()
    return { found: s.found, current: versionIn(s.version ?? ''), exe: s.path ?? '' }
  }
  if (tool === 'codex') {
    resetCodexExeCache()
    const s = await getCodexStatus()
    return { found: s.found, current: versionIn(s.version ?? ''), exe: s.path ?? '' }
  }
  if (!agyAllowed()) return { found: false, current: '', exe: '' }
  resetAgyCache()
  const s = await getAgyStatus()
  return { found: s.found, current: versionIn(s.version ?? ''), exe: s.path ?? '' }
}

async function latestOf(tool: InstallTool, c: ToolUpdateConfig): Promise<{ latest: string; error: string }> {
  if (tool === 'claude') {
    const r = await npm(['view', '@anthropic-ai/claude-code', 'dist-tags', '--json'], 60_000)
    const v = r.code === 0 ? pickDistTag(r.stdout, claudeChannel()) : ''
    if (v) return { latest: v, error: '' }
    try {
      const top = newestInChangelog(await claudeChangelog(c))
      if (top) return { latest: top, error: '' }
    } catch {
      /* below */
    }
    return { latest: '', error: '최신 버전을 확인하지 못했어요 (인터넷 연결이나 npm 을 확인해 주세요).' }
  }
  const r = await npm(['view', '@openai/codex', 'version'], 60_000)
  const v = r.code === 0 ? parseNpmVersion(r.stdout) : ''
  return v ? { latest: v, error: '' } : { latest: '', error: r.startError || '최신 버전을 확인하지 못했어요 (인터넷 연결이나 npm 을 확인해 주세요).' }
}

async function installNoteOf(tool: InstallTool, exe: string): Promise<{ ok: boolean; note: string }> {
  if (!exe) return { ok: false, note: `${TOOL_LABEL[tool]} 가 이 PC 에 없어요.` }
  if (tool === 'claude') return { ok: true, note: '' }
  if (codexConfigured()) return { ok: false, note: '설정에 codex.exe 경로를 직접 넣어서, 앱은 새 버전이 있다고 알려만 줘요.' }
  const root = await npm(['root', '-g'], 30_000)
  const line = root.code === 0 ? root.stdout.trim().split(/\r?\n/).pop()?.trim() ?? '' : ''
  if (!line) return { ok: false, note: 'npm 을 찾지 못해 앱이 올릴 수 없어요. 새 버전이 있다고 알려만 줘요.' }
  return isNpmGlobalExe(exe, line) ? { ok: true, note: '' } : { ok: false, note: 'npm 전역 설치가 아니라서 앱이 올리지 않고 알려만 줘요.' }
}

/** a version change seen at a check (outside the app, by itself): record it, news when it went up */
function noteVersion(tool: ToolId, current: string): void {
  if (!current) return
  const prev = readState().tools[tool].lastSeen
  if (prev === current) return
  writeState((s) => {
    s.tools[tool].lastSeen = current
  })
  if (changedVersion(prev, current) && (tool !== 'antigravity' || cfg().tools.antigravity.auto)) queueNews(tool, prev, current, false)
}

async function checkTool(tool: ToolId, c: ToolUpdateConfig): Promise<boolean> {
  running[tool] = 'check'
  try {
    const cur = await readCurrent(tool)
    found[tool] = cur.found
    if (tool === 'antigravity') {
      writeState((s) => {
        Object.assign(s.tools.antigravity, { lastCheckAt: Date.now(), checkError: '', ...(cur.current ? { current: cur.current } : {}) })
      })
      if (c.tools.antigravity.auto) noteVersion('antigravity', cur.current)
      return false
    }
    if (!cur.found) {
      installable[tool] = { ok: false, note: `${TOOL_LABEL[tool]} 가 이 PC 에 없어요.`, exe: '' }
      waiting[tool] = ''
      writeState((s) => {
        Object.assign(s.tools[tool], { lastCheckAt: Date.now(), checkError: '' })
      })
      return false
    }
    noteVersion(tool, cur.current)
    const inst = await installNoteOf(tool, cur.exe)
    installable[tool] = { ...inst, exe: cur.exe }
    const l = await latestOf(tool, c)
    const st = writeState((s) => {
      Object.assign(s.tools[tool], {
        lastCheckAt: Date.now(),
        current: cur.current || s.tools[tool].current,
        latest: l.latest || s.tools[tool].latest,
        checkError: l.error
      })
    }).tools[tool]
    const newer = isNewer(st.latest, st.current)
    const busy = newer ? busyFor(tool, tool === 'codex' ? await codexProcesses() : 0) : ''
    const d = decideTool({
      auto: c.tools[tool].auto,
      canInstall: inst.ok,
      current: st.current,
      latest: st.latest,
      failedDay: st.failedDay,
      today: localDay(Date.now()),
      busy
    })
    waiting[tool] = d === 'wait' ? busy : ''
    if (d === 'notifyOnly' && st.toldLatest !== st.latest) {
      writeState((s) => {
        s.tools[tool].toldLatest = st.latest
      })
      toast(`tool-new:${tool}`, `${TOOL_LABEL[tool]} 새 버전 ${st.latest} 있음 (지금 ${st.current})`, () => openNews(''))
    }
    return d === 'install'
  } finally {
    running[tool] = ''
  }
}

/** check every tool; auto installs follow (one at a time). */
async function check(): Promise<void> {
  if (anyRunning()) return
  checking = true
  const toInstall: InstallTool[] = []
  try {
    const c = cfg()
    for (const t of TOOL_IDS) {
      try {
        if (await checkTool(t, c)) toInstall.push(t as InstallTool)
      } catch (e) {
        writeState((s) => {
          s.tools[t].checkError = `확인 중 오류: ${String((e as Error)?.message ?? e).slice(0, 150)}`
        })
      }
    }
    writeState((s) => {
      s.lastCheckAt = Date.now()
    })
  } finally {
    checking = false
  }
  for (const t of toInstall) await install(t, false).catch(() => undefined)
}

/** install now. manual = [지금 업데이트] (also on a day that failed / with auto off). */
async function install(tool: InstallTool, manual: boolean): Promise<void> {
  const label = TOOL_LABEL[tool]
  const cur = await readCurrent(tool)
  found[tool] = cur.found
  const inst = await installNoteOf(tool, cur.exe)
  installable[tool] = { ...inst, exe: cur.exe }
  if (!inst.ok) {
    waiting[tool] = ''
    if (manual) throw new Error(inst.note)
    return
  }
  const procs = tool === 'codex' ? await codexProcesses() : 0
  const why = tryToolLock(tool, () => busyFor(tool, procs))
  if (why) {
    if (manual) throw new Error(`${why} 끝난 뒤 다시 눌러 주세요.`)
    waiting[tool] = why
    return
  }
  waiting[tool] = ''
  running[tool] = 'install'
  const c = cfg()
  const from = cur.current || readState().tools[tool].current
  try {
    const r = await toolInstallFlow(
      {
        install: () => (tool === 'claude' ? runProc(cur.exe, ['update'], c.installTimeoutSec * 1000) : npm(['i', '-g', '@openai/codex@latest'], c.installTimeoutSec * 1000)),
        readVersionFresh: async () => (await readCurrent(tool)).current,
        now: () => Date.now(),
        manual
      },
      from,
      label
    )
    writeState((s) => {
      const t = s.tools[tool]
      t.lastResult = r
      t.failedDay = r.ok ? '' : localDay(Date.now())
      if (r.to) t.current = r.to
      if (r.ok) t.lastSeen = r.to
    })
    if (r.ok) queueNews(tool, r.from, r.to, true)
    else toast(`tool-fail:${tool}`, `${label} 업데이트 실패 · 도구 점검에서 확인`, () => openNews(''))
  } finally {
    releaseToolLock()
    running[tool] = ''
    // the next run looks the exe up again (path / version)
    if (tool === 'claude') resetExeCache()
    else resetCodexExeCache()
  }
}

// ---------- schedule ----------

const anyWaiting = (): boolean => TOOL_IDS.some((t) => waiting[t])

function schedule(soonMs?: number): void {
  clearTimeout(timer)
  if (quitting) return
  const c = cfg()
  if (!c.enabled) {
    nextAt = null
    return
  }
  const now = Date.now()
  nextAt = nextDue({
    now,
    appStart,
    startDelaySec: c.startDelaySec,
    intervalHours: c.intervalHours,
    lastCheckAt: readState().lastCheckAt,
    waiting: anyWaiting(),
    retryMin: c.retryBusyMin
  })
  if (soonMs !== undefined) nextAt = Math.min(nextAt, Math.max(now + soonMs, appStart + c.startDelaySec * 1000))
  timer = setTimeout(() => void tick(), Math.min(2 ** 31 - 1, Math.max(1000, nextAt - now)))
}

async function tick(): Promise<void> {
  if (quitting) return
  try {
    if (anyRunning()) return
    const c = cfg()
    const st = readState()
    const today = localDay(Date.now())
    const retry = (['claude', 'codex'] as InstallTool[]).filter(
      (t) => waiting[t] && c.tools[t].auto && isNewer(st.tools[t].latest, st.tools[t].current) && st.tools[t].failedDay !== today
    )
    if (retry.length) {
      // the check is still fresh: only try the waiting installs again
      for (const t of TOOL_IDS) if (!retry.includes(t as InstallTool)) waiting[t] = ''
      for (const t of retry) await install(t, false)
    } else {
      for (const t of TOOL_IDS) waiting[t] = ''
      await check()
    }
  } catch {
    /* next time */
  } finally {
    schedule()
  }
}

// ---------- IPC ----------

const checkTool_ = (v: unknown): ToolUpdId => {
  if (v === 'claude' || v === 'codex' || v === 'antigravity') return v
  throw new Error('잘못된 도구')
}

export function registerToolUpdateIpc(): void {
  app.once('before-quit', () => {
    quitting = true
    clearTimeout(timer)
  })
  // waiting for a run to end: look again a minute after the last one ended (not 30 minutes later)
  hubEvents.on('cc:run-end', () => {
    if (!anyWaiting() || quitting) return
    setTimeout(() => {
      if (anyWaiting() && runs.size === 0 && !anyRunning()) schedule(60_000)
    }, 1000)
  })
  schedule()
  handle('cc:toolUpdState', () => view())
  handle('cc:toolUpdSettings', (req) => {
    const r = req as Record<string, unknown> | undefined
    if (r && typeof r.summarize === 'boolean' && r.tool === undefined) {
      const on = r.summarize
      saveUser((u) => ({ ...u, summarize: on }))
    } else {
      const tool = checkTool_(r?.tool)
      if (typeof r?.auto !== 'boolean') throw new Error('잘못된 값')
      const auto = r.auto
      saveUser((u) => {
        const tools = u.tools && typeof u.tools === 'object' && !Array.isArray(u.tools) ? (u.tools as Record<string, unknown>) : {}
        const cur = tools[tool] && typeof tools[tool] === 'object' && !Array.isArray(tools[tool]) ? (tools[tool] as Record<string, unknown>) : {}
        return { ...u, tools: { ...tools, [tool]: { ...cur, auto } } }
      })
      if (!auto) waiting[tool] = ''
    }
    schedule()
    return view()
  })
  handle('cc:toolUpdCheck', async () => {
    if (anyRunning()) throw new Error('이미 확인하거나 업데이트하는 중이에요.')
    try {
      for (const t of TOOL_IDS) waiting[t] = ''
      await check()
    } finally {
      schedule()
    }
    return view()
  })
  handle('cc:toolUpdInstall', async (req) => {
    const tool = checkTool_(req?.tool)
    if (tool === 'antigravity') throw new Error('Antigravity 는 스스로 업데이트해요.')
    if (anyRunning()) throw new Error('이미 확인하거나 업데이트하는 중이에요.')
    try {
      await install(tool, true)
    } finally {
      schedule()
    }
    return view()
  })
  handle('cc:toolNewsSummarize', async (req) => {
    const id = typeof req?.id === 'string' ? req.id : ''
    if (!NEWS_ID_RE.test(id)) throw new Error('잘못된 소식')
    const n = readState().news.find((x) => x.id === id)
    if (!n) throw new Error('소식을 찾지 못했어요.')
    if (!n.notes.trim()) throw new Error('요약할 변경 내역이 없어요.')
    if (summarizing.has(id)) throw new Error('이미 요약하는 중이에요.')
    summarizing.add(id)
    try {
      const c = cfg()
      const s = await summarize(n, { ...c, summarize: true })
      if (!s.summary) throw new Error(s.note || '요약을 만들지 못했어요.')
      writeState((st) => {
        const x = st.news.find((y) => y.id === id)
        if (x) {
          x.summary = s.summary
          x.summaryNote = ''
        }
      })
    } finally {
      summarizing.delete(id)
    }
    return view()
  })
}
