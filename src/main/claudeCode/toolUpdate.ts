// [cc/toolUpdate] AI 도구 자동 업데이트 + 업데이트 소식 (IPC cc:toolUpd* / cc:toolNews*; 도구 점검 화면 and the
// 업데이트 소식 window, ../../renderer/ClaudeCode/ToolUpdate.tsx). Modeled on ./unityUpdate.ts.
//  - Claude Code: `claude --version` (the app's own lookup, ./exe.ts) vs the npm dist-tag of the channel
//    (~/.claude/settings.json autoUpdatesChannel, else config tools.claude.channel = stable). Native install:
//    `claude install <version>` (exactly the chosen version; rollback adds --force); otherwise `claude update`.
//    Claude Code's own autoUpdates:false (~/.claude.json) = no automatic install, button only (respectClaudeAutoUpdates).
//  - 0.8.7: automatic installs wait until a release is minAgeDays old (npm `time`; [지금 업데이트] does not wait),
//    [이전 버전으로 되돌리기] (version before the last update; the version rolled back from is skipped until a newer
//    one), SDK lag warning (node_modules package.json of the SDKs vs the CLI), cc:toolUpdRecent for the error card.
//  - Codex: only an npm global install (exe inside `npm root -g`, no path typed in settings) is installed:
//    `node <npm-cli.js> i -g @openai/codex@latest`. Anything else: "새 버전 있음" only (toast once per version).
//  - Antigravity (only while agyAllowed()): newest version from its own update manifest (fixed https address, only the
//    plain version is read); [지금 업데이트] runs `<agy.exe> update` (full path, no shell). Not automatic: auto = news
//    when the version changes. No rollback.
//  - startDelaySec after app start, then every intervalHours. An install runs only when nothing of the app uses
//    the tool (runs, reviews, small-model questions) and, for Codex, no codex.exe runs on the PC (Windows keeps a
//    running exe locked). Otherwise it waits (retryBusyMin, sooner when a run ends). A failed install is not tried
//    again by itself that day. While installing, new Claude / Codex runs are refused (./toolGate.ts).
//  - after a version change: change notes from GitHub (main only, fixed hosts, only on a change) -> a short Korean
//    summary by the small model (./handoff.ts askSmallModel: no tools, no settings, haiku) -> one toast + news.
//  - 0.8.8 [SDK 올리기]: no install here. A fixed request (config sdkUpgrade.prompt) goes to a Claude room in the AI Hub
//    source folder (dev: app folder; installed: sdkUpgrade.projectDir from main's dialog); the room's cards guard it.
//  - every command: fixed argument arrays, no shell, windowsHide, a time limit. The renderer sends only ids.
// State: userData/tool-update.json. Settings: config/tool-update.default.json + userData/tool-update.user.json.
// Pure parts: ./toolUpdateCore.ts
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, normalize } from 'node:path'
import { app, dialog } from 'electron'
import defaults from '../../../config/tool-update.default.json'
import type { CcRoom, ToolNews, ToolSdkPlan, ToolSdkUpgrade, ToolUpdId, ToolUpdTool, ToolUpdView } from '../../shared/ipc'
import { notifyDone } from '../activity/notify'
import { agyAllowed, agySpawn, getAgyStatus, resetAgyCache } from '../antigravity/exe'
import { configuredExePath as codexConfigured, getCodexStatus, resetCodexExeCache } from '../codex/exe'
import { hubEvents } from '../events'
import { handle } from '../ipc/handle'
import { getMainWindow, showMainWindow } from '../windows/mainWindow'
import { getStatus as getClaudeStatus, resetExeCache } from './exe'
import { askSmallModelWhy, type SmallAskWhy } from './handoff'
import { catalogAfterCliChange } from './models'
import { whereAll } from './proc'
import { activeReviewCount } from './review'
import * as rooms from './rooms'
import { emitRoom, runs } from './runCore'
import { startRun } from './runner'
import { releaseToolLock, smallAskCount, tryToolLock } from './toolGate'
import {
  SDK_PKG,
  okProjectDir,
  pickClaudeSdk,
  sameDir,
  sdkBranch,
  sdkProjectCheck,
  sdkUpgradePrompt,
  TOOL_IDS,
  TOOL_LABEL,
  addNews,
  ageText,
  capText,
  claudeSdkLag,
  claudeUserPrefs,
  codexSdkLag,
  compareVersions,
  isNativeClaude,
  isVersion,
  pickTarget,
  publishTimes,
  recentUpdate,
  rollbackTarget,
  sdkDaysLag,
  toolRollbackFlow,
  waitText,
  type TargetPick,
  type ToolState,
  changedVersion,
  changelogSection,
  agyChangelogSection,
  manualBusyText,
  channelOf,
  cleanSummary,
  countNpmCodex,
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
  agyManifestUrl,
  parseAgyManifest,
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
  const prev = readState()
  const next = structuredClone(prev)
  f(next)
  stCache = next
  for (const engine of ['claude', 'codex'] as const) {
    const version = next.tools[engine].current
    if (version && prev.tools[engine].current !== version) catalogAfterCliChange(engine)
  }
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
    const cap = (s: string, add: string): string => (s.length > 8_000_000 ? s : s + add) // npm `time` of Codex is ~400 KB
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

/** `npm root -g` now ('' = unknown). Not kept between checks: the npm folder may be changed while the app runs, and
 *  the install goes to wherever npm points at that moment. */
/** agy programs running now (-1 = could not ask) */
async function agyProcesses(): Promise<number> {
  const r = await runProc('tasklist.exe', ['/FO', 'CSV', '/NH'], 15_000)
  return r.code === 0 ? countTasks(r.stdout, 'agy.exe') : -1
}

/** what the app runs for agy (the real program: a .cmd shim is resolved by antigravity/exe.ts, never run by itself) */
async function agyCommand(): Promise<string> {
  const sp = await agySpawn()
  return sp && isAbsolute(sp.command) ? sp.command : ''
}

async function npmGlobalRoot(): Promise<string> {
  const root = await npm(['root', '-g'], 30_000)
  return root.code === 0 ? root.stdout.trim().split(/\r?\n/).pop()?.trim() ?? '' : ''
}

/** real place of a path (links / junctions resolved); the path itself when that fails */
const realOf = (p: string): string => {
  try {
    return realpathSync.native(p)
  } catch {
    return p
  }
}

/**
 * Those processes of the npm install on the PC (terminals, 도우미 MCP, other apps); -1 = could not tell.
 * Only programs started from the npm install folder count: the Codex app's own background program
 * (~/.codex/packages/app-server-daemon) is another copy and does not lock the files npm replaces.
 */
async function codexProcesses(): Promise<number> {
  const root = await npmGlobalRoot()
  if (root) {
    const filter = CODEX_IMAGES.map((i) => `Name='${i}'`).join(' OR ')
    // -ErrorAction Stop + an end mark: a query that failed quietly (empty output, exit 0) must not read as "none run"
    const r = await runProc(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$ErrorActionPreference='Stop'; Get-CimInstance Win32_Process -Filter "${filter}" | ForEach-Object { [string]$_.ExecutablePath + '|' }; 'AIHUB-END'`
      ],
      20_000
    )
    const lines = r.stdout.split(/\r?\n/).map((l) => l.trim())
    if (r.code === 0 && lines.includes('AIHUB-END')) {
      const paths = lines.filter((l) => l.endsWith('|')).map((l) => l.slice(0, -1))
      // either side may be reached through a link (junction): compare as written and by real place, both sides
      const roots = [...new Set([root, realOf(root)])]
      return paths.filter((p) => {
        const clean = p.replace(/^\\\\\?\\/, '')
        const forms = clean ? [...new Set([clean, realOf(clean)])] : ['']
        return roots.some((r) => countNpmCodex(forms, r) > 0)
      }).length
    }
  }
  // npm or PowerShell not usable: every codex program counts (the old, safe way)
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

/** Antigravity's newest version: its update manifest (fixed https address; only "version" is used) */
async function agyLatest(): Promise<string> {
  const url = agyManifestUrl(process.arch)
  if (!url) return ''
  const r = await fetch(url, { headers: { 'User-Agent': 'ai-hub-desktop', Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(30_000) })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  const t = await r.text()
  return parseAgyManifest(t.slice(0, 64 * 1024))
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
    // Antigravity: `<agy.exe> changelog` (fixed argument, no shell, time limit, output capped)
    const sp = await agySpawn()
    if (!sp) return { notes: '', url: '', versions: [to], error: '' }
    const r = await runProc(sp.command, [...sp.prefix, 'changelog'], 30_000)
    const s = r.code === 0 ? agyChangelogSection(r.stdout.slice(0, 2_000_000), from, to, 60_000) : { versions: [], text: '' }
    return { notes: s.text, url: '', versions: s.versions.length ? s.versions : [to], error: '' }
  } catch (e) {
    return { notes: '', url: '', versions: [], error: `변경 내역을 받지 못했어요: ${String((e as Error)?.message ?? e).slice(0, 150)}` }
  }
}

// ---------- in memory ----------

const appStart = Date.now()
const running: Record<ToolId, '' | 'check' | 'install' | 'rollback'> = { claude: '', codex: '', antigravity: '' }
const waiting: Record<ToolId, string> = { claude: '', codex: '', antigravity: '' }
const found: Record<ToolId, boolean | null> = { claude: null, codex: null, antigravity: null }
const installable: Record<InstallTool, { ok: boolean; note: string; exe: string; native: boolean }> = {
  claude: { ok: false, note: '', exe: '', native: false },
  codex: { ok: false, note: '', exe: '', native: false }
}
/** where agy.exe was found by the last check / panel look ('' = not found or Antigravity off) */
let agyExe = ''
/** SDK lag found by publish dates (only when the SDK has no claudeCodeVersion) */
const sdkDateLag: Record<InstallTool, string> = { claude: '', codex: '' }
let checking = false
let timer: NodeJS.Timeout | undefined
let nextAt: number | null = null
let quitting = false
let newsChain: Promise<void> = Promise.resolve()
const summarizing = new Set<string>()

const anyRunning = (): boolean => checking || TOOL_IDS.some((t) => running[t])

function busyFor(tool: InstallTool | 'antigravity', processes: number): string {
  if (tool === 'antigravity') {
    // runs of Antigravity rooms + any agy program on the PC (helper / terminal; Windows keeps a running exe locked)
    let a = 0
    for (const r of runs.values()) if (r.engine === 'antigravity') a++
    return toolBusyReason({ runs: a, reviews: 0, smallAsks: 0, processes })
  }
  let n = 0
  for (const r of runs.values()) if (r.engine === 'claude' || r.engine === 'codex') n++
  return toolBusyReason({ runs: n, reviews: activeReviewCount(), smallAsks: smallAskCount(), processes: tool === 'codex' ? processes : 0 })
}

const PLAIN = /^\d+\.\d+\.\d+$/

// ---------- Claude Code's own settings ----------

function claudeDir(): string {
  const d = process.env.CLAUDE_CONFIG_DIR
  return d && isAbsolute(d) ? d : join(homedir(), '.claude')
}

function claudeChannel(c: ToolUpdateConfig): string {
  const p = join(claudeDir(), 'settings.json')
  try {
    const own = existsSync(p) && statSync(p).size < 1024 * 1024 ? channelOf(readFileSync(p, 'utf8')) : ''
    return own || c.tools.claude.channel
  } catch {
    return c.tools.claude.channel
  }
}

/** ~/.claude.json (or <CLAUDE_CONFIG_DIR>/.claude.json): autoUpdates / installMethod only */
function claudePrefs(): { autoUpdatesOff: boolean; installMethod: string } {
  const d = process.env.CLAUDE_CONFIG_DIR
  const p = d && isAbsolute(d) ? join(d, '.claude.json') : join(homedir(), '.claude.json')
  // no file = Claude Code's defaults (updates on). A file we can't read or is huge = unknown -> safe side (off).
  const unknown = { autoUpdatesOff: true, installMethod: '' }
  try {
    if (!existsSync(p)) return { autoUpdatesOff: false, installMethod: '' }
    return statSync(p).size < 256 * 1024 * 1024 ? claudeUserPrefs(readFileSync(p, 'utf8')) : unknown
  } catch {
    return unknown
  }
}

// (the switch above these notes reads "자동 업데이트 켜짐": the notes say why the app still does not install by itself)
const AUTO_OFF_NOTE =
  'Claude Code 쪽 설정에서 자동 업데이트를 꺼 두었거나 그 설정을 읽지 못해서 알려만 줘요. [지금 업데이트]로 올려요.'
const NON_NATIVE_NOTE =
  'Claude Code 가 공식 설치판이 아니라 버전을 골라 설치할 수 없어서 알려만 줘요. [지금 업데이트]는 Claude Code 자체 최신 버전을 설치해요.'

function autoBlockedNote(tool: ToolId, c: ToolUpdateConfig): string {
  if (tool !== 'claude') return ''
  if (c.respectClaudeAutoUpdates && claudePrefs().autoUpdatesOff) return AUTO_OFF_NOTE
  // `claude update` can't pin a version, so it could install one we're still waiting on: never automatic
  if (installable.claude.ok && !installable.claude.native) return NON_NATIVE_NOTE
  return ''
}

// ---------- 연결 부품(SDK) ----------

const pkgCache = new Map<string, { version: string; claudeCodeVersion: string }>()

/** the SDK the app runs with: node_modules/<name>/package.json next to the app (inside app.asar when packaged) */
function sdkPkg(name: string): { version: string; claudeCodeVersion: string } {
  const hit = pkgCache.get(name)
  if (hit) return hit
  let r = { version: '', claudeCodeVersion: '' }
  try {
    const j = JSON.parse(readFileSync(join(app.getAppPath(), 'node_modules', ...name.split('/'), 'package.json'), 'utf8')) as Record<string, unknown>
    const s = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, 40) : '')
    r = { version: s(j.version), claudeCodeVersion: s(j.claudeCodeVersion) }
  } catch {
    /* not there: no warning */
  }
  pkgCache.set(name, r)
  return r
}

/** the lag sentence only; the renderer adds what to do ([SDK 올리기] / [소스 폴더 지정] / why not) */
function sdkWarn(tool: ToolId, current: string, c: ToolUpdateConfig): string {
  if (tool === 'claude') {
    const p = sdkPkg(SDK_PKG.claude)
    return p.claudeCodeVersion ? claudeSdkLag(p.claudeCodeVersion, p.version, current, c.claudeSdkMaxPatchBehind) : sdkDateLag.claude
  }
  if (tool === 'codex') return codexSdkLag(sdkPkg(SDK_PKG.codex).version, current, c.codexSdkMaxMinorBehind)
  return ''
}

// ---------- [SDK 올리기] (0.8.8) ----------
// The button never upgrades by itself: it sends a fixed request (config sdkUpgrade.prompt, values filled by main) to a
// Claude room in the AI Hub source folder. The room's own approval cards guard every change. The renderer sends only
// 'claude' | 'codex'; the folder comes from the app folder (dev) or main's folder dialog (installed app).

const isDirP = (p: string): boolean => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

function judgeProject(dir: string): { ok: boolean; note: string } {
  const isDir = isDirP(dir)
  let pkgText: string | null = null
  try {
    const p = join(dir, 'package.json')
    if (isDir && existsSync(p) && statSync(p).size < 1024 * 1024) pkgText = readFileSync(p, 'utf8')
  } catch {
    pkgText = null
  }
  return sdkProjectCheck({ isDir, pkgText, hasGit: isDir && existsSync(join(dir, '.git')) })
}

/** dev run: the repository root above the app path (electron-vite: the app path is the root itself) */
function devRoot(): string {
  let d = app.getAppPath()
  for (let i = 0; i < 4; i++) {
    if (judgeProject(d).ok) return d
    const up = dirname(d)
    if (up === d) break
    d = up
  }
  return app.getAppPath()
}

function sdkProject(c: ToolUpdateConfig): { dir: string; ok: boolean; needFolder: boolean; note: string } {
  const dir = app.isPackaged ? c.sdkUpgrade.projectDir : devRoot()
  if (!dir) return { dir: '', ok: false, needFolder: true, note: 'AI Hub 소스 폴더를 아직 지정하지 않았어요. [소스 폴더 지정]으로 골라 주세요.' }
  const j = judgeProject(dir)
  return { dir: normalize(dir), ok: j.ok, needFolder: false, note: j.note }
}

function sdkRoomOf(dir: string, c: ToolUpdateConfig): CcRoom | null {
  if (!dir) return null
  return rooms.listRooms('claude').find((r) => r.name === c.sdkUpgrade.roomName && sameDir(r.cwd, dir)) ?? null
}

function sdkView(c: ToolUpdateConfig): ToolSdkUpgrade {
  const p = sdkProject(c)
  let room: CcRoom | null = null
  try {
    room = p.ok ? sdkRoomOf(p.dir, c) : null
  } catch {
    /* database not ready */
  }
  return {
    packaged: app.isPackaged,
    dir: p.dir,
    ok: p.ok,
    needFolder: p.needFolder,
    note: p.note,
    roomName: c.sdkUpgrade.roomName,
    roomId: room?.id ?? '',
    running: !!room && runs.has(room.id)
  }
}

/** version of an SDK in the source folder (what the room will change): its node_modules, else its
 *  package-lock.json. Never the running app's own copy (it can differ from the source folder). '' = unknown. */
function sdkFromIn(dir: string, pkg: string): string {
  const readJson = (p: string, max: number): Record<string, unknown> | null => {
    try {
      if (!existsSync(p) || statSync(p).size >= max) return null
      const j = JSON.parse(readFileSync(p, 'utf8')) as unknown
      return j && typeof j === 'object' ? (j as Record<string, unknown>) : null
    } catch {
      return null
    }
  }
  const plain = (v: unknown): string => (typeof v === 'string' && PLAIN.test(v.trim()) ? v.trim() : '')
  const mod = plain(readJson(join(dir, 'node_modules', ...pkg.split('/'), 'package.json'), 1024 * 1024)?.version)
  if (mod) return mod
  const lock = readJson(join(dir, 'package-lock.json'), 64 * 1024 * 1024)
  const pkgs = lock?.packages
  const entry = pkgs && typeof pkgs === 'object' ? (pkgs as Record<string, unknown>)[`node_modules/${pkg}`] : null
  return entry && typeof entry === 'object' ? plain((entry as Record<string, unknown>).version) : ''
}

const planCache: Partial<Record<InstallTool, { at: number; plan: ToolSdkPlan }>> = {}

async function sdkPlan(tool: InstallTool, useCache: boolean): Promise<ToolSdkPlan> {
  const c = cfg()
  const proj = sdkProject(c)
  if (!proj.ok) throw new Error(proj.note)
  const hit = planCache[tool]
  if (useCache && hit && Date.now() - hit.at < 10 * 60_000 && sameDir(hit.plan.dir, proj.dir)) return hit.plan
  const label = TOOL_LABEL[tool]
  const cur = await readCurrent(tool)
  if (!cur.found || !PLAIN.test(cur.current)) throw new Error(`${label} 버전을 읽지 못했어요. 설치돼 있는지 확인해 주세요.`)
  const pkg = SDK_PKG[tool]
  const from = sdkFromIn(proj.dir, pkg)
  let to = ''
  let cc = ''
  if (tool === 'codex') {
    const r = await npm(['view', `${pkg}@${cur.current}`, 'version'], 60_000)
    if (r.startError) throw new Error(r.startError)
    if ((r.code === 0 ? parseNpmVersion(r.stdout) : '') !== cur.current) {
      throw new Error(`npm 에서 ${pkg} ${cur.current} 버전을 찾지 못했어요 (아직 안 나왔거나 인터넷 문제). 나중에 다시 눌러 주세요.`)
    }
    to = cur.current
  } else {
    const r = await npm(['view', `${pkg}@>=${from || '0.0.0'}`, 'version', 'claudeCodeVersion', '--json'], 90_000)
    if (r.startError) throw new Error(r.startError)
    const p = r.code === 0 ? pickClaudeSdk(r.stdout, cur.current) : { version: '', claudeCodeVersion: '' }
    if (!p.version) throw new Error(`Claude Code ${cur.current} 에 맞는 ${pkg} 버전을 npm 에서 찾지 못했어요.`)
    to = p.version
    cc = p.claudeCodeVersion
  }
  if (from && !isNewer(to, from)) throw new Error(`${pkg} 는 이미 ${from} 이라 올릴 게 없어요 (맞는 버전: ${to}).`)
  const plan: ToolSdkPlan = {
    tool,
    label,
    sdkPackage: pkg,
    from,
    to,
    cliVersion: cur.current,
    sdkCcVersion: cc,
    dir: proj.dir,
    roomName: c.sdkUpgrade.roomName,
    roomExists: !!sdkRoomOf(proj.dir, c),
    branch: sdkBranch(pkg, to)
  }
  planCache[tool] = { at: Date.now(), plan }
  return plan
}

let sdkStarting = false

async function sdkStart(tool: InstallTool): Promise<{ room: CcRoom }> {
  if (sdkStarting) throw new Error('이미 시작하는 중이에요.')
  sdkStarting = true
  try {
    if (running[tool] === 'install' || running[tool] === 'rollback') throw new Error(`${TOOL_LABEL[tool]} 를 업데이트하는 중이에요. 끝난 뒤 눌러 주세요.`)
    const plan = await sdkPlan(tool, true)
    const c = cfg()
    const text = sdkUpgradePrompt(c.sdkUpgrade.prompt, {
      tool,
      sdkPackage: plan.sdkPackage,
      sdkFrom: plan.from,
      sdkVersion: plan.to,
      cliVersion: plan.cliVersion,
      sdkCcVersion: plan.sdkCcVersion
    })
    if (!text) throw new Error('보낼 요청을 만들지 못했어요 (설정 파일 sdkUpgrade.prompt 를 확인해 주세요).')
    let room = sdkRoomOf(plan.dir, c)
    if (room && runs.has(room.id)) throw new Error(`'${room.name}' 방에서 이미 진행 중이에요.`)
    if (!room) {
      // the app's usual new-room defaults: 승인 카드 (ask), default model. Never a permission that skips cards.
      room = rooms.createRoom({ name: c.sdkUpgrade.roomName, cwd: plan.dir, model: 'default', permission: 'ask', engine: 'claude', effort: 'default', modelSlug: '' })
      emitRoom(room.id)
    }
    const r = await startRun(room.id, text)
    if (!r.ok) throw new Error(r.error ?? '방에 보내지 못했어요.')
    delete planCache[tool]
    return { room: rooms.getRoom(room.id) ?? room }
  } finally {
    sdkStarting = false
  }
}

async function sdkPickFolder(): Promise<void> {
  if (!app.isPackaged) throw new Error('개발 실행에서는 앱 폴더를 그대로 써요.')
  const win = getMainWindow()
  const cur = cfg().sdkUpgrade.projectDir
  const opts: Electron.OpenDialogOptions = {
    title: 'AI Hub 소스 폴더 고르기 (package.json 과 .git 이 있는 폴더)',
    properties: ['openDirectory'],
    defaultPath: cur && isDirP(cur) ? cur : undefined
  }
  const r = win && !win.isDestroyed() ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  const picked = r.canceled ? '' : okProjectDir(r.filePaths[0] ?? '')
  if (!picked) return
  const j = judgeProject(picked)
  if (!j.ok) throw new Error(j.note)
  const dir = normalize(picked)
  saveUser((u) => {
    const s = u.sdkUpgrade && typeof u.sdkUpgrade === 'object' && !Array.isArray(u.sdkUpgrade) ? (u.sdkUpgrade as Record<string, unknown>) : {}
    return { ...u, sdkUpgrade: { ...s, projectDir: dir } }
  })
  delete planCache.claude
  delete planCache.codex
}

// ---------- commands (fixed arguments; a version only when it is a plain x.y.z) ----------

function installCmd(tool: InstallTool, version: string, native: boolean, rollback: boolean): { args: string[]; npm: boolean; show: string } | null {
  if (tool === 'claude') {
    if (native && PLAIN.test(version)) {
      const args = ['install', version, ...(rollback ? ['--force'] : [])]
      return { args, npm: false, show: `claude ${args.join(' ')}` }
    }
    return rollback ? null : { args: ['update'], npm: false, show: 'claude update' }
  }
  if (!PLAIN.test(version)) return null
  const args = ['i', '-g', `@openai/codex@${version}`]
  return { args, npm: true, show: `npm ${args.join(' ')}` }
}

function rollbackInfo(tool: InstallTool, t: ToolState): { to: string; note: string; command: string } {
  const to = rollbackTarget(t)
  if (!to) return { to: '', note: '', command: '' }
  const inst = installable[tool]
  if (!inst.ok) return { to: '', note: '', command: '' }
  const cmd = installCmd(tool, to, inst.native, true)
  if (!cmd) {
    return {
      to: '',
      note: `Claude Code 가 공식 설치판(native)이 아니라 앱에서 되돌리지 않아요. 필요하면 처음 설치한 방법으로 ${to} 버전을 직접 설치해 주세요.`,
      command: ''
    }
  }
  return { to, note: '', command: cmd.show }
}

function newsView(n: NewsItem): ToolNews {
  return { ...n, label: TOOL_LABEL[n.tool] }
}

function view(): ToolUpdView {
  const st = readState()
  const c = cfg()
  const now = Date.now()
  const today = localDay(now)
  const tools: ToolUpdTool[] = TOOL_IDS.map((id) => {
    const t = st.tools[id]
    const agyOff = id === 'antigravity' && !agyAllowed()
    const inst = id === 'antigravity' ? { ok: !agyOff && !!agyExe, note: '' } : installable[id]
    const avail = !agyOff && isNewer(t.latest, t.current)
    const rb = id === 'antigravity' ? { to: '', note: '', command: '' } : rollbackInfo(id, t)
    const latestCmd = id === 'antigravity' ? (inst?.ok ? { show: 'agy update' } : null) : inst?.ok ? installCmd(id as InstallTool, t.latest, (inst as { native: boolean }).native, false) : null
    let targetNote = ''
    if (avail && c.tools[id].auto) {
      if (t.targetWhy === 'tooNew') targetNote = `나온 지 얼마 안 된 버전이라 ${waitText(t.latestAt ? t.latestAt + c.tools[id].minAgeDays * 86_400_000 - now : t.waitMs)} 자동으로 설치해요.`
      else if (t.targetWhy === 'skipped') targetNote = `되돌린 버전(${t.skipVersion})이라 자동으로 다시 깔지 않아요. 더 새 버전이 나오면 그때 올려요.`
      else if (t.target && t.target !== t.latest) targetNote = `자동 설치는 나온 지 ${c.tools[id].minAgeDays}일 지난 ${t.target} 까지만 해요.`
    }
    return {
      id,
      label: TOOL_LABEL[id],
      found: agyOff ? false : found[id] ?? !!t.current,
      disabled: agyOff,
      auto: c.tools[id].auto,
      canInstall: !!inst?.ok,
      installNote: inst?.note ?? '',
      current: t.current,
      latest: t.latest,
      updateAvailable: avail,
      lastCheckAt: t.lastCheckAt,
      checkError: t.checkError,
      waiting: avail ? waiting[id] : '',
      failedToday: !!t.failedDay && t.failedDay === today,
      running: running[id],
      lastResult: t.lastResult,
      command: latestCmd?.show ?? '',
      latestAge: ageText(t.latestAt, now),
      targetNote,
      autoNote: autoBlockedNote(id, c),
      channel: id === 'claude' ? claudeChannel(c) : '',
      rollbackTo: rb.to,
      rollbackCommand: rb.command,
      rollbackNote: rb.note,
      sdkWarn: t.current ? sdkWarn(id, t.current, c) : ''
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
    optionsFile: userPath(),
    sdkUpgrade: sdkView(c)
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
  const prompt = summaryPrompt(c.summaryPrompt, TOOL_LABEL[n.tool], n.from, n.to, capText(n.notes, c.summaryMaxInputChars), c.aihubFeatures)
  const r = await askSmallModelWhy(prompt, c.summaryTimeoutSec * 1000, c.summaryModel).catch((e) => ({
    text: null,
    why: 'error' as SmallAskWhy,
    error: String((e as Error)?.message ?? e).slice(0, 120)
  }))
  if (r.text) return { summary: cleanSummary(r.text), note: '' }
  return { summary: '', note: `요약을 만들지 못해 원문을 보여줘요 (${SUMMARY_WHY[r.why] ?? '알 수 없는 이유'}${r.why === 'error' && r.error ? `: ${r.error}` : ''}). [쉬운 말로 요약]으로 다시 해 볼 수 있어요.` }
}

const SUMMARY_WHY: Record<string, string> = {
  limit: 'Claude 사용량이 한도 근처예요',
  notInstalled: 'Claude Code 를 찾지 못했어요',
  noExe: 'Claude Code 실행 파일을 찾지 못했어요',
  busy: 'Claude Code 를 업데이트하는 중이라 건너뛰었어요',
  timeout: '시간이 오래 걸려 멈췄어요',
  empty: '작은 모델이 빈 답을 줬어요',
  error: '작은 모델 호출 오류'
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
      if (tool === 'antigravity' && !notes.notes) item.summaryNote = ''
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

async function npmTimes(pkg: string): Promise<Record<string, number>> {
  const r = await npm(['view', pkg, 'time', '--json'], 90_000)
  return r.code === 0 ? publishTimes(r.stdout) : {}
}

/** newest release + what an automatic install may use now (too new ones wait minAgeDays; a rolled-back one is skipped) */
async function latestOf(tool: InstallTool, c: ToolUpdateConfig, current: string, skipVersion: string): Promise<TargetPick & { error: string }> {
  const none: TargetPick = { latest: '', latestAt: null, target: '', why: '', waitMs: 0 }
  const fail = '최신 버전을 확인하지 못했어요 (인터넷 연결이나 npm 을 확인해 주세요).'
  if (tool === 'claude') {
    const r = await npm(['view', '@anthropic-ai/claude-code', 'dist-tags', '--json'], 60_000)
    let latest = r.code === 0 ? pickDistTag(r.stdout, claudeChannel(c)) : ''
    if (!latest) {
      try {
        latest = newestInChangelog(await claudeChangelog(c))
      } catch {
        /* below */
      }
    }
    if (!latest) return { ...none, error: fail }
    const times = await npmTimes('@anthropic-ai/claude-code')
    // fallback for an SDK without claudeCodeVersion: compare publish dates
    const p = sdkPkg('@anthropic-ai/claude-agent-sdk')
    if (!p.claudeCodeVersion && p.version && current) {
      const sdkTimes = await npmTimes('@anthropic-ai/claude-agent-sdk')
      sdkDateLag.claude = sdkDaysLag(sdkTimes[p.version] ?? null, times[current] ?? null, c.claudeSdkMaxDaysBehind, '앱 안 Claude')
    }
    return { ...pickTarget({ candidates: [latest], times, current, minAgeDays: c.tools.claude.minAgeDays, skipVersion, now: Date.now() }), error: '' }
  }
  const times = await npmTimes('@openai/codex')
  const pick = pickTarget({ candidates: Object.keys(times), times, current, minAgeDays: c.tools.codex.minAgeDays, skipVersion, now: Date.now() })
  if (pick.latest) return { ...pick, error: '' }
  const r = await npm(['view', '@openai/codex', 'version'], 60_000)
  const v = r.code === 0 ? parseNpmVersion(r.stdout) : ''
  // no publish dates: nothing counts as old enough while waiting is asked for
  return v
    ? { ...pickTarget({ candidates: [v], times: {}, current, minAgeDays: c.tools.codex.minAgeDays, skipVersion, now: Date.now() }), error: '' }
    : { ...none, error: r.startError || fail }
}

async function installNoteOf(tool: InstallTool, exe: string): Promise<{ ok: boolean; note: string; native: boolean }> {
  if (!exe) return { ok: false, note: `${TOOL_LABEL[tool]} 가 이 PC 에 없어요.`, native: false }
  if (tool === 'claude') return { ok: true, note: '', native: isNativeClaude(exe, homedir(), claudePrefs().installMethod) }
  if (codexConfigured()) return { ok: false, note: '설정에 codex.exe 경로를 직접 넣어서, 앱은 새 버전이 있다고 알려만 줘요.', native: false }
  const root = await npm(['root', '-g'], 30_000)
  const line = root.code === 0 ? root.stdout.trim().split(/\r?\n/).pop()?.trim() ?? '' : ''
  if (!line) return { ok: false, note: 'npm 을 찾지 못해 앱이 올릴 수 없어요. 새 버전이 있다고 알려만 줘요.', native: false }
  return isNpmGlobalExe(exe, line)
    ? { ok: true, note: '', native: false }
    : { ok: false, note: 'npm 전역 설치가 아니라서 앱이 올리지 않고 알려만 줘요.', native: false }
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

/**
 * "Can the app install this tool" is only known in memory (set by a check). The first check comes startDelaySec
 * after the app starts, so a panel opened before it showed "새 버전 있음" without its [지금 업데이트] button: the
 * first time the panel asks, the local part of the check (where the tool is, how it was installed; no network) is
 * done once.
 */
let primed: Promise<void> | null = null
function primeInstallable(): Promise<void> {
  if (primed) return primed
  primed = (async () => {
    for (const tool of ['claude', 'codex'] as InstallTool[]) {
      // a check / install of its own sets it
      const fresh = (): boolean => !running[tool] && !installable[tool].ok && !installable[tool].note
      if (!fresh()) continue
      try {
        const cur = await readCurrent(tool)
        const inst = cur.found ? await installNoteOf(tool, cur.exe) : { ok: false, note: `${TOOL_LABEL[tool]} 가 이 PC 에 없어요.`, native: false }
        // a check / install that ran meanwhile knows better: both values are written together, or neither
        if (!fresh()) continue
        found[tool] = cur.found
        installable[tool] = { ...inst, exe: cur.found ? cur.exe : '' }
      } catch {
        /* the next check sets it */
      }
    }
    if (agyAllowed() && !agyExe && !running.antigravity) {
      try {
        const cur = await readCurrent('antigravity')
        if (!running.antigravity && cur.found) agyExe = await agyCommand()
      } catch {
        /* the next check sets it */
      }
    }
  })()
  return primed
}

/**
 * "지금 버전" of the update cards is written by a check (once a day). A tool that updated itself in between (Claude
 * Code does, a person runs npm for Codex) left the card on the old number while the 프로그램 list above it showed
 * the real one. So when the panel asks, the installed version is read again (local only, no network; at most once
 * a minute) and the saved one follows it. Nothing else of a check is done: latest / target / news stay as they are.
 */
const CURRENT_REFRESH_MS = 60_000
let currentReadAt = 0
let currentReading: Promise<void> | null = null
function refreshCurrent(): Promise<void> {
  if (currentReading) return currentReading
  if (Date.now() - currentReadAt < CURRENT_REFRESH_MS) return Promise.resolve()
  const job = (async () => {
    // Antigravity too (only while allowed): an update from the login window or `agy update` left the card behind
    const tools: ToolId[] = agyAllowed() ? ['claude', 'codex', 'antigravity'] : ['claude', 'codex']
    for (const tool of tools) {
      if (running[tool]) continue // a check / install of its own writes it
      try {
        const before = readState().tools[tool].current
        const cur = await readCurrent(tool)
        if (running[tool] || !cur.found || !isVersion(cur.current)) continue
        // a check / install / rollback that ran while we were reading wrote a newer truth: ours may be the old one
        const now = readState().tools[tool].current
        if (now !== before || now === cur.current) continue
        writeState((s) => {
          s.tools[tool].current = cur.current
        })
      } catch {
        /* the next check sets it */
      }
    }
  })()
  // cleared only after the variable is set (the job can finish without ever waiting)
  currentReading = job.finally(() => {
    currentReadAt = Date.now()
    currentReading = null
  })
  return currentReading
}

async function checkTool(tool: ToolId, c: ToolUpdateConfig): Promise<boolean> {
  running[tool] = 'check'
  try {
    const cur = await readCurrent(tool)
    found[tool] = cur.found
    if (tool === 'antigravity') {
      agyExe = cur.found ? await agyCommand() : ''
      let latest = ''
      let error = ''
      if (cur.found) {
        try {
          latest = await agyLatest()
          if (!latest) error = '최신 버전을 확인하지 못했어요 (응답을 읽지 못했어요).'
        } catch (e) {
          error = `최신 버전을 확인하지 못했어요 (인터넷 연결을 확인해 주세요): ${String((e as Error)?.message ?? e).slice(0, 80)}`
        }
      }
      const st = writeState((s) => {
        Object.assign(s.tools.antigravity, { lastCheckAt: Date.now(), checkError: error, ...(cur.current ? { current: cur.current } : {}), ...(latest ? { latest } : {}) })
      }).tools.antigravity
      if (c.tools.antigravity.auto) noteVersion('antigravity', cur.current)
      // told once per version (the app does not install Antigravity by itself)
      if (cur.found && isNewer(st.latest, st.current) && st.toldLatest !== st.latest) {
        writeState((s) => {
          s.tools.antigravity.toldLatest = st.latest
        })
        toast('tool-new:antigravity', `Antigravity 새 버전 ${st.latest} 있음 (지금 ${st.current})`, () => openNews(''))
      }
      return false
    }
    if (!cur.found) {
      installable[tool] = { ok: false, note: `${TOOL_LABEL[tool]} 가 이 PC 에 없어요.`, exe: '', native: false }
      waiting[tool] = ''
      writeState((s) => {
        Object.assign(s.tools[tool], { lastCheckAt: Date.now(), checkError: '' })
      })
      return false
    }
    noteVersion(tool, cur.current)
    const inst = await installNoteOf(tool, cur.exe)
    installable[tool] = { ...inst, exe: cur.exe }
    const before = readState().tools[tool]
    const current = cur.current || before.current
    const l = await latestOf(tool, c, current, before.skipVersion)
    const st = writeState((s) => {
      const t = s.tools[tool]
      t.lastCheckAt = Date.now()
      t.current = current
      t.checkError = l.error
      if (l.latest) Object.assign(t, { latest: l.latest, latestAt: l.latestAt, target: l.target, targetWhy: l.why, waitMs: l.waitMs })
      // a version rolled back from stops mattering once the tool is past it
      if (t.skipVersion && isVersion(t.current) && compareVersions(t.current, t.skipVersion) >= 0) t.skipVersion = ''
    }).tools[tool]
    const blocked = autoBlockedNote(tool, c)
    const wantsInstall = c.tools[tool].auto && !blocked && isNewer(st.target, st.current)
    const busy = wantsInstall ? busyFor(tool, tool === 'codex' ? await codexProcesses() : 0) : ''
    const d = decideTool({
      auto: c.tools[tool].auto,
      canInstall: inst.ok,
      autoBlocked: !!blocked,
      current: st.current,
      latest: st.latest,
      target: st.target,
      targetWhy: st.targetWhy,
      failedDay: st.failedDay,
      today: localDay(Date.now()),
      busy
    })
    waiting[tool] = d === 'wait' ? busy : ''
    // told once per version: cannot install (Codex not from npm) / Claude Code's own updates are off
    if ((d === 'notifyOnly' || (d === 'notify' && blocked)) && st.toldLatest !== st.latest) {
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

/** take the tool lock (nothing may use it); '' = taken */
async function lockFor(tool: InstallTool): Promise<string> {
  const procs = tool === 'codex' ? await codexProcesses() : 0
  return tryToolLock(tool, () => busyFor(tool, procs))
}

function runCmd(tool: InstallTool, exe: string, cmd: { args: string[]; npm: boolean }, c: ToolUpdateConfig): Promise<ToolProc> {
  return cmd.npm ? npm(cmd.args, c.installTimeoutSec * 1000) : runProc(exe, cmd.args, c.installTimeoutSec * 1000)
}

/** install now. manual = [지금 업데이트]: the newest (no waiting, also on a day that failed / with auto off).
 *  automatic: the target (old enough, not a rolled-back version). */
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
  const before = readState().tools[tool]
  const version = manual ? before.latest : before.target
  const cmd = installCmd(tool, version, inst.native, false)
  if (!cmd || !isNewer(version, cur.current || before.current)) {
    waiting[tool] = ''
    if (manual) throw new Error('올릴 새 버전이 없어요. [지금 확인]을 먼저 눌러 주세요.')
    return
  }
  const why = await lockFor(tool)
  if (why) {
    if (manual) {
      let rooms = 0
      for (const r of runs.values()) if (r.engine === 'claude' || r.engine === 'codex') rooms++
      throw new Error(manualBusyText(why, rooms, cfg().tools[tool].auto && !autoBlockedNote(tool, cfg())))
    }
    waiting[tool] = why
    return
  }
  waiting[tool] = ''
  running[tool] = 'install'
  const c = cfg()
  const from = cur.current || before.current
  try {
    const r = await toolInstallFlow(
      { install: () => runCmd(tool, cur.exe, cmd, c), readVersionFresh: async () => (await readCurrent(tool)).current, now: () => Date.now(), manual },
      from,
      label
    )
    writeState((s) => {
      const t = s.tools[tool]
      t.lastResult = r
      t.failedDay = r.ok ? '' : localDay(Date.now())
      if (r.to) t.current = r.to
      if (r.ok) {
        t.lastSeen = r.to
        t.prevVersion = r.from
        if (t.skipVersion && compareVersions(r.to, t.skipVersion) >= 0) t.skipVersion = ''
      }
    })
    if (r.ok) queueNews(tool, r.from, r.to, true)
    else toast(`tool-fail:${tool}`, `${label} 업데이트 실패 · [도구]의 점검·업데이트에서 확인`, () => openNews(''))
  } finally {
    releaseToolLock()
    running[tool] = ''
    // the next run looks the exe up again (path / version)
    if (tool === 'claude') resetExeCache()
    else resetCodexExeCache()
  }
}

/** Antigravity [지금 업데이트] (manual only): `<agy.exe> update`, full path, no shell, nothing else as an argument.
 *  Refused while an Antigravity run / any agy program is running; new Antigravity starts wait (./toolGate.ts). */
async function installAgy(): Promise<void> {
  // running.antigravity = 'install' is set (and cleared) by the caller
  if (!agyAllowed()) throw new Error('설정에서 Antigravity 가 꺼져 있어요.')
  const cur = await readCurrent('antigravity')
  found.antigravity = cur.found
  const command = cur.found ? await agyCommand() : ''
  agyExe = command
  if (!command) throw new Error('Antigravity 를 이 PC 에서 실행할 수 있는 형태로 찾지 못했어요. 설정에서 agy.exe 경로를 확인해 주세요.')
  const before = readState().tools.antigravity
  // already new enough (updated outside the app, e.g. in a terminal): just follow it
  if (isVersion(cur.current) && !isNewer(before.latest, cur.current)) {
    writeState((s) => {
      s.tools.antigravity.current = cur.current
    })
    return
  }
  if (!isNewer(before.latest, cur.current || before.current)) throw new Error('올릴 새 버전이 없어요. [지금 확인]을 먼저 눌러 주세요.')
  const procs = await agyProcesses()
  // no await between the busy check and the lock
  const why = tryToolLock('antigravity', () => busyFor('antigravity', procs))
  if (why) throw new Error(`${why} 끝난 뒤 다시 눌러 주세요.`)
  const c = cfg()
  const from = cur.current || before.current
  try {
    const sp = await agySpawn()
    if (!sp || !isAbsolute(sp.command)) throw new Error('Antigravity 실행 파일을 찾지 못했어요.')
    const r = await toolInstallFlow(
      { install: () => runProc(sp.command, [...sp.prefix, 'update'], c.installTimeoutSec * 1000), readVersionFresh: async () => (await readCurrent('antigravity')).current, now: () => Date.now(), manual: true },
      from,
      'Antigravity'
    )
    writeState((s) => {
      const t = s.tools.antigravity
      t.lastResult = r
      t.failedDay = r.ok ? '' : localDay(Date.now())
      if (r.to) t.current = r.to
      if (r.ok) t.lastSeen = r.to
    })
    if (r.ok) queueNews('antigravity', r.from, r.to, true)
    else toast('tool-fail:antigravity', 'Antigravity 업데이트 실패 · [도구]의 점검·업데이트에서 확인', () => openNews(''))
  } finally {
    releaseToolLock()
    resetAgyCache()
  }
}

/** [이전 버전으로 되돌리기] (always a button: after a confirm box). The version rolled back from is skipped by the
 *  automatic install until a newer one comes out. */
async function rollback(tool: InstallTool): Promise<void> {
  const label = TOOL_LABEL[tool]
  const cur = await readCurrent(tool)
  found[tool] = cur.found
  const inst = await installNoteOf(tool, cur.exe)
  installable[tool] = { ...inst, exe: cur.exe }
  if (!inst.ok) throw new Error(inst.note)
  const st = readState().tools[tool]
  if (cur.current) st.current = cur.current
  const to = rollbackTarget(st)
  if (!to) throw new Error('되돌릴 이전 버전이 없어요 (앱이 올린 뒤에만 되돌릴 수 있어요).')
  const cmd = installCmd(tool, to, inst.native, true)
  if (!cmd) throw new Error(rollbackInfo(tool, st).note || '이 설치 방식은 앱에서 되돌릴 수 없어요.')
  const why = await lockFor(tool)
  if (why) throw new Error(`${why} 끝난 뒤 다시 눌러 주세요.`)
  waiting[tool] = ''
  running[tool] = 'rollback'
  const c = cfg()
  try {
    const r = await toolRollbackFlow(
      { install: () => runCmd(tool, cur.exe, cmd, c), readVersionFresh: async () => (await readCurrent(tool)).current, now: () => Date.now(), manual: true },
      cur.current || st.current,
      to,
      label
    )
    writeState((s) => {
      const t = s.tools[tool]
      if (r.to) {
        t.current = r.to
        t.lastSeen = r.to
      }
      if (r.ok) {
        t.lastResult = r
        t.skipVersion = r.from
        t.prevVersion = ''
        t.target = ''
        t.targetWhy = 'skipped'
      }
    })
    if (!r.ok) throw new Error(r.error)
  } finally {
    releaseToolLock()
    running[tool] = ''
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
      (t) => waiting[t] && c.tools[t].auto && isNewer(st.tools[t].target, st.tools[t].current) && st.tools[t].failedDay !== today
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
  handle('cc:toolUpdState', async () => {
    await primeInstallable()
    await refreshCurrent()
    return view()
  })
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
    if (anyRunning()) throw new Error('이미 확인하거나 업데이트하는 중이에요.')
    // taken before the first await: a second click (or a check) meanwhile sees "running"
    if (tool === 'antigravity') running.antigravity = 'install'
    try {
      if (tool === 'antigravity') await installAgy()
      else await install(tool, true)
    } finally {
      if (tool === 'antigravity') running.antigravity = ''
      schedule()
    }
    return view()
  })
  handle('cc:toolUpdRollback', async (req) => {
    const tool = checkTool_(req?.tool)
    if (tool === 'antigravity') throw new Error('Antigravity 는 앱에서 되돌리지 않아요.')
    if (anyRunning()) throw new Error('이미 확인하거나 업데이트하는 중이에요.')
    try {
      await rollback(tool)
    } finally {
      schedule()
    }
    return view()
  })
  handle('cc:toolUpdRecent', (req) => {
    const roomId = typeof req?.roomId === 'string' && req.roomId.length <= 100 ? req.roomId : ''
    const at = typeof req?.at === 'number' && Number.isFinite(req.at) ? req.at : 0
    const room = roomId ? rooms.getRoom(roomId) : null
    if (!room || (room.engine !== 'claude' && room.engine !== 'codex') || !at) return null
    const tool: InstallTool = room.engine
    const t = readState().tools[tool]
    const r = recentUpdate(t, at, cfg().recentUpdateHours)
    if (!r) return null
    return { tool, label: TOOL_LABEL[tool], from: r.from, to: r.to, at: r.at, rollbackTo: rollbackInfo(tool, t).to }
  })
  const sdkTool = (v: unknown): InstallTool => {
    if (v === 'claude' || v === 'codex') return v
    throw new Error('잘못된 도구')
  }
  handle('cc:toolUpdSdkPlan', (req) => sdkPlan(sdkTool(req?.tool), false))
  handle('cc:toolUpdSdkStart', (req) => sdkStart(sdkTool(req?.tool)))
  handle('cc:toolUpdSdkPickFolder', async () => {
    await sdkPickFolder()
    return view()
  })
  handle('cc:toolNewsSummarize', async (req) => {
    const id = typeof req?.id === 'string' ? req.id : ''
    if (!NEWS_ID_RE.test(id)) throw new Error('잘못된 소식')
    const n = readState().news.find((x) => x.id === id)
    if (!n) throw new Error('소식을 찾지 못했어요.')
    if (summarizing.has(id)) throw new Error('이미 요약하는 중이에요.')
    summarizing.add(id)
    try {
      const c = cfg()
      let notes = n.notes
      // an Antigravity news made before `agy changelog` was read: fill the notes now
      if (!notes.trim() && n.tool === 'antigravity') {
        const f = await fetchNotes('antigravity', n.from, n.to, c)
        notes = f.notes
        if (notes) {
          writeState((st) => {
            const x = st.news.find((y) => y.id === id)
            if (x) {
              x.notes = notes
              x.versions = f.versions
            }
          })
        }
      }
      if (!notes.trim()) throw new Error('요약할 변경 내역이 없어요.')
      const s = await summarize({ ...n, notes }, { ...c, summarize: true })
      if (!s.summary) {
        writeState((st) => {
          const x = st.news.find((y) => y.id === id)
          if (x) x.summaryNote = s.note
        })
        throw new Error(s.note || '요약을 만들지 못했어요.')
      }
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
