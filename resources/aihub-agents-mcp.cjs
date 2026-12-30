// [cc/subagents] AI Hub "서로 도우미로 쓰기" MCP server (stdio, newline-delimited JSON-RPC 2.0).
// Registered by AI Hub (src/main/claudeCode/subagents.ts) as "aihub-agents" in the user's Claude Code / Codex config:
//   <AI Hub.exe | electron.exe>  <this file>  --for claude|codex  --data <AI Hub data folder>
//   env ELECTRON_RUN_AS_NODE=1 (the app's own exe runs this file as plain Node; works in the installed app too)
// Tools: --for claude -> ask_codex / --for codex -> ask_claude (never itself). Both sides also get ask_antigravity
//   (Antigravity(Google) 도우미, 읽기 전용) only while AI Hub Settings antigravity.enabled === true AND subagents.json
//   antigravityHelper === true (default off). Both are read live: switching either off removes the tool from the next
//   tools/list and refuses calls at once.
//   Google's terms allow running the unmodified agy as a tool / subagent of another program; so each call is ONE
//   whole task in a fresh `agy -p <prompt> --output-format stream-json --settings <read-only>` run (no --conversation, nothing
//   continued) and only its final answer comes back. Never a turn-by-turn model relay (no raw model proxy).
// Safety:
//  - children are spawned with shell:false and an argument array; prompts go through stdin (claude / codex)
//  - executable paths come only from <data>/subagents.runtime.json, written by AI Hub main (the model can't pick one)
//  - read-only by default: codex --sandbox read-only, claude --permission-mode default + edit/shell tools disallowed.
//    allowEdits (subagents.json) widens to workspace-write / acceptEdits. agy is ALWAYS read-only (--settings deny write_file/command,
//    allowEdits does not apply) and its flags pass a whitelist (assertAgyHelperFlags, same mode rule as
//    src/main/antigravity/flagsCore.ts). No bypass / dangerous flag is ever used.
//  - recursion: AIHUB_SUBAGENT_DEPTH >= 1 -> no tools. Children get depth+1, claude runs with --strict-mcp-config
//    (no MCP at all), codex with mcp_servers.aihub-agents / aihub-room .enabled=false for each that a Codex config file
//    defines (read with a real TOML parser, smol-toml; a file that cannot be read or parsed = the Codex call is refused).
//  - Antigravity: only when AI Hub Settings antigravity.enabled === true (read live from <data>/settings.json)
//  - 방 도우미 (room mode = env AIHUB_COLLAB_MODE is set; AI Hub sets it only for a Claude / Codex room run whose
//    person chose helpers, as the server "aihub-room", src/main/codex/collabCore.ts): only the tools of
//    AIHUB_COLLAB_HELPERS (others are not listed and are refused); ask_antigravity only while Antigravity is on in
//    Settings (the antigravityHelper switch is for outside the app). The folder is pinned to AIHUB_COLLAB_CWD (a cwd
//    argument must be that folder or inside it). EVERY call reads <data>/rooms.live.json (written by AI Hub main):
//    it must be fresh (version, at) and list THIS run (AIHUB_COLLAB_RUN) as running, and the room must still list
//    that helper for the same folder, or the call is refused; 수정 맡기기 (mode dev) applies
//    only while the room is still 'edit' with delegate 'edit' AND no other running room may change files in that
//    folder, otherwise the call runs read-only with a note. review = read-only whatever allowEdits says; dev = Claude
//    acceptEdits with Bash / PowerShell still disallowed, Codex workspace-write; Antigravity always read-only. One
//    call at a time and at most AIHUB_COLLAB_MAX answers per process (= one turn; see mayCall); API key / other provider variables
//    are removed from the child's env (subscription login only). Bad room values = every call refused. Without that
//    env nothing here changes.
//  - 도우미와 부딪히지 않기 (room mode, ask_claude / ask_codex that may edit): right before it starts, the app is asked on the
//    pipe named in rooms.live.json (src/main/extTools/helperGuard.ts), one connection per call, kept until the helper is
//    really gone. No answer / a Unity change going on = the call is refused with the reason and not counted; an answer
//    never makes a read-only call an editing one. When that connection ends, the helper is stopped.
//  - Antigravity rooms (--for antigravity, registered ONCE by AI Hub in Antigravity's own MCP config through
//    `agy mcp add`, src/main/antigravity/roomServer.ts; no --data in it): tools ask_claude / ask_codex only, never
//    ask_antigravity. NO tools at all unless AI Hub gave this agy run AIHUB_COLLAB_ROOM + AIHUB_COLLAB_RUN +
//    AIHUB_COLLAB_DATA (a terminal agy, an agy that a helper started: nothing). Mode, folder, helpers and the call
//    limit are not taken from env: they are read from <AIHUB_COLLAB_DATA>/rooms.live.json (this very run must be
//    listed as running with them) for tools/list and again on every call, like the other sides (liveCheck).
//  - nothing is logged: stdout carries only JSON-RPC, stderr only short fixed messages (never prompts / answers)
//  - videos (room mode only): ask_antigravity may also open the folder of the videos THIS room has sent
//    (<data>/cc-video/<room id>), worked out and checked here (roomVideos), never taken from the prompt. Outside the app
//    and for videos that are attached but not sent (cc-video-staged) nothing is opened.
'use strict'
const { spawn, execFile } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
/** TOML parser for the Codex config files; missing = every Codex call is refused (fail closed) */
let parseToml = null
try {
  parseToml = require('smol-toml').parse
} catch {
  parseToml = null
}

const SERVER_NAME = 'aihub-agents'
const VERSION = '1.0.0'
const AGY_MAX_PROMPT = 24000 // agy takes the prompt as an argument: Windows command lines are limited
const MAX_RUNNING = 2
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/
// Match CC_MODEL_VALUE_RE and CC_EFFORTS_OF from shared/ipc/cc.ts. This script runs standalone.
const CATALOG_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:\-\[\]]{0,80}$/
const EFFORTS = {
  claude: ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
}
const CODEX_CONFIG_UNSURE =
  'Codex 설정 파일(config.toml)을 읽거나 해석하지 못해 이번에는 Codex 를 부르지 않았어요. 사용자에게 Codex 설정 파일을 확인해 달라고 알리세요. (codex config not readable)'
const AGY_OFF_TEXT =
  'Antigravity 도우미가 꺼져 있어요. AI Hub 설정에서 Antigravity 를 켜고, MCP 화면의 [서로 도우미로 쓰기]에서 Antigravity 도우미도 켜야 해요. (The Antigravity helper is off; ask the user to turn it on in AI Hub.)'

const DEFAULTS = {
  allowEdits: false,
  timeoutMin: 10,
  maxAnswerChars: 20000,
  maxPromptChars: 20000,
  claudeModel: '',
  codexModel: '',
  claudeEffort: 'default',
  codexEffort: 'default',
  antigravityModel: '',
  /** the Antigravity helper switch (also needs Antigravity on in AI Hub Settings) */
  antigravityHelper: false,
  /** what the user wants each helper for (free text, '' = general helper). Shown to the caller in the tool
   *  description and given to the helper as its role. */
  claudeRole: '',
  codexRole: '',
  antigravityRole: ''
}
const MAX_ROLE = 1000
/** room mode: which helper each side may call, and their tools */
const SIDE_HELPERS = { claude: ['codex', 'antigravity'], codex: ['claude', 'antigravity'], antigravity: ['claude', 'codex'] }
const HELPER_TOOL = { claude: 'ask_claude', codex: 'ask_codex', antigravity: 'ask_antigravity' }
const ROOM_ID_RE = /^[A-Za-z0-9-]{1,64}$/

/** A role text from a settings file: string, no control characters except newlines, at most MAX_ROLE. */
function cleanRole(v) {
  if (typeof v !== 'string') return null
  return v.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, MAX_ROLE)
}

// ---------- pure helpers (exported for tests) ----------

function parseArgs(argv) {
  const out = { for: '', data: '' }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--for') out.for = String(argv[++i] || '')
    else if (argv[i] === '--data') out.data = String(argv[++i] || '')
  }
  return out
}

function depthOf(env) {
  const n = parseInt(String(env.AIHUB_SUBAGENT_DEPTH || '0'), 10)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** Tools this side gets. Never the caller itself; none at all inside a helper run. agyHelper = Antigravity on in
 *  Settings AND the Antigravity helper switched on (both read live by the caller). */
function toolNames(side, depth, agyHelper, collab) {
  if (depth >= 1) return []
  // room mode: the room's tools only (collab = that list, already checked for this side)
  if (collab) {
    const mine = (SIDE_HELPERS[side] || []).map((h) => HELPER_TOOL[h])
    return Array.isArray(collab) ? mine.filter((t) => collab.includes(t)) : []
  }
  const agy = agyHelper === true ? ['ask_antigravity'] : []
  if (side === 'claude') return ['ask_codex', ...agy]
  if (side === 'codex') return ['ask_claude', ...agy]
  return []
}

const clampInt = (v, lo, hi, dflt) => (Number.isInteger(v) && v >= lo && v <= hi ? v : dflt)

/** defaults <- runtime defaults (config/subagents.default.json) <- user file (subagents.json); every field checked */
function mergeOptions(...layers) {
  const o = { ...DEFAULTS }
  for (const l of layers) {
    if (!l || typeof l !== 'object') continue
    if (typeof l.allowEdits === 'boolean') o.allowEdits = l.allowEdits
    if (typeof l.antigravityHelper === 'boolean') o.antigravityHelper = l.antigravityHelper
    o.timeoutMin = clampInt(l.timeoutMin, 1, 60, o.timeoutMin)
    o.maxAnswerChars = clampInt(l.maxAnswerChars, 1000, 200000, o.maxAnswerChars)
    o.maxPromptChars = clampInt(l.maxPromptChars, 100, 100000, o.maxPromptChars)
    for (const engine of ['claude', 'codex', 'antigravity']) {
      const key = engine + 'Model'
      const model = l[key]
      const effortKey = engine + 'Effort'
      if (typeof model === 'string' && (model === '' || MODEL_RE.test(model) || (engine !== 'antigravity' && CATALOG_MODEL_RE.test(model)))) {
        if (engine !== 'antigravity' && model !== o[key]) o[effortKey] = 'default'
        o[key] = model
      }
      if (engine !== 'antigravity' && (l[effortKey] === 'default' || EFFORTS[engine].includes(l[effortKey]))) {
        o[effortKey] = l[effortKey]
      }
    }
    for (const k of ['claudeRole', 'codexRole', 'antigravityRole']) {
      const r = cleanRole(l[k])
      if (r !== null) o[k] = r
    }
  }
  return o
}

const isFile = (p) => {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}
const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

/** Only absolute existing .exe files (agy: node.exe + absolute .js script prefix). */
function checkExe(p) {
  return typeof p === 'string' && path.isAbsolute(p) && /\.exe$/i.test(p) && isFile(p) ? p : null
}
function checkAgySpawn(v) {
  if (!v || typeof v !== 'object') return null
  const command = checkExe(v.command)
  const prefix = Array.isArray(v.prefix) ? v.prefix : []
  if (!command || prefix.length > 2) return null
  for (const a of prefix) {
    if (typeof a !== 'string' || !path.isAbsolute(a) || !/\.(js|cjs|mjs)$/i.test(a) || !isFile(a)) return null
  }
  return { command, prefix: prefix.slice() }
}

/** The tool input: prompt (required) + optional cwd (an existing absolute folder). Returns { prompt, cwd } or { error }. */
function checkInput(args, opts, fallbackCwd, maxPrompt) {
  const a = args && typeof args === 'object' ? args : {}
  const prompt = typeof a.prompt === 'string' ? a.prompt.trim() : ''
  if (!prompt) return { error: 'prompt is required.' }
  const limit = Math.min(opts.maxPromptChars, maxPrompt || Infinity)
  if (prompt.length > limit) return { error: `prompt is too long (max ${limit} characters). Summarize it.` }
  if (/\u0000/.test(prompt)) return { error: 'prompt contains a NUL character.' }
  let cwd = fallbackCwd
  if (a.cwd !== undefined && a.cwd !== null && a.cwd !== '') {
    if (typeof a.cwd !== 'string' || a.cwd.length > 1024 || !path.isAbsolute(a.cwd) || !isDir(a.cwd)) {
      return { error: 'cwd must be an existing absolute folder path.' }
    }
    cwd = a.cwd
  }
  return { prompt, cwd }
}

function cut(text, max) {
  const t = String(text || '').trim()
  if (t.length <= max) return t
  return `${t.slice(0, max)}\n\n[... ${t.length - max}자 생략됨 (answer cut at ${max} characters)]`
}

/** Recheck after a model list update or a manual edit. Only the catalog can enable persistent. */
function helperEffort(engine, opts, cache) {
  const effort = opts[engine + 'Effort']
  if (!EFFORTS[engine].includes(effort)) return null
  const models = cache?.[engine]?.models
  const value = opts[engine + 'Model']
  const entry = Array.isArray(models) && (value && value !== 'default'
    ? models.find((m) => m?.value === value)
    : models.find((m) => m?.value === 'default') ?? models.find((m) => m?.isDefault === true))
  if (!entry) return effort === 'persistent' ? null : effort
  return Array.isArray(entry.efforts) && entry.efforts.includes(effort) ? effort : null
}

/** Argument arrays (no prompt inside for claude / codex: it goes through stdin). */
function claudeArgs(opts, cache, collabMode) {
  const a = ['-p', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config']
  // collab: the room's mode decides, never the global allowEdits (review = read-only, dev = edits but no commands)
  const edits = collabMode ? collabMode === 'dev' : opts.allowEdits
  if (edits) {
    a.push('--permission-mode', 'acceptEdits')
    if (collabMode) a.push('--disallowedTools', 'Bash', 'PowerShell')
  } else {
    a.push('--permission-mode', 'default')
    a.push('--disallowedTools', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell')
  }
  if (opts.claudeModel) a.push('--model', opts.claudeModel)
  const effort = helperEffort('claude', opts, cache)
  if (effort) a.push('--effort', effort)
  return a
}

// ---------- Codex on Windows: sandbox switch + 한글 깨짐 안내 ----------
// MUST stay the same as src/main/codex/winSandboxCore.ts (+ winSandbox.ts for the file reading): this script runs
// outside the app and cannot import it. scripts/codex-win-sandbox.test.mjs compares the two.
// On Windows, Codex with approval "never" refuses every command unless its Windows sandbox is on, so the helper
// could not read a single file. Exactly one value is passed, windows.sandbox="unelevated" - and nothing at all when
// a Codex config file (the person's, or .codex/config.toml in / above the work folder) already mentions a Windows
// sandbox or could not be read: "unelevated" is weaker than "elevated" and must never replace somebody's choice.

/** same as userSetsWinSandbox in winSandboxCore.ts (deliberately broad) */
function userSetsWinSandbox(toml) {
  for (const raw of String(toml).split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    // a table whose last name is "windows" ([windows], ["windows"], [profiles.work.windows]) - not an MCP server's
    if (/^\[[^\]]*["']?windows["']?\s*\]/i.test(line) && !/^\[\s*mcp_servers\b/i.test(line)) return true
    if (/windows/i.test(line) && /sandbox/i.test(line)) return true
  }
  return false
}

/** same as winSandboxCliArgs in winSandboxCore.ts: the two fixed arguments, or none */
function winSandboxArgs(platform, tomls, unreadable) {
  if (platform !== 'win32' || unreadable) return []
  if (tomls.some(userSetsWinSandbox)) return []
  return ['-c', 'windows.sandbox="unelevated"']
}

/** same as codexConfigTexts in src/main/codex/winSandbox.ts */
function codexConfigTexts(cwd, env) {
  const home = (env.CODEX_HOME || '').trim()
  // a relative CODEX_HOME could mean another folder for the child than for us: then nothing is passed
  if ((home && !path.isAbsolute(home)) || !path.isAbsolute(cwd)) return { tomls: [], unreadable: true }
  const files = [path.join(home || path.join(os.homedir(), '.codex'), 'config.toml')]
  // every folder up to the drive root (no depth limit: a config far above must not be missed)
  for (let dir = cwd; ; ) {
    files.push(path.join(dir, '.codex', 'config.toml'))
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  const tomls = []
  let unreadable = false
  for (const f of files) {
    try {
      tomls.push(fs.readFileSync(f, 'utf8'))
    } catch (e) {
      const code = e && e.code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') unreadable = true
    }
  }
  return { tomls, unreadable }
}

/** 한글 깨짐 안내: must equal codexWinReadOnlyHint in config/subagents.default.json (used when AI Hub's runtime file
 *  does not carry it yet). In a Windows read-only run PowerShell output arrives in CP949, so Korean is garbled. */
const WIN_HINT_KEY = 'codexWinReadOnlyHint'
const WIN_HINT_DEFAULT =
  '[AI Hub 안내] 이 실행은 Windows 읽기 전용이라 PowerShell 출력(Get-Content, dir, 오류 글 등)의 한글이 깨져 보여요. 파일 내용은 `cmd /c type <파일>` 이나 `rg` 로, 파일 목록과 검색은 `rg --files` / `rg <찾을 글>` 로 보세요. 깨진 글자를 추측해서 답하지 마세요.'

/** same as winReadOnlyHint in winSandboxCore.ts, except that the text starts from WIN_HINT_DEFAULT. '' = no note. */
function winReadOnlyHint(platform, sandboxMode, ...layers) {
  if (platform !== 'win32' || sandboxMode !== 'read-only') return ''
  let text = WIN_HINT_DEFAULT
  for (const l of layers) {
    if (!l || typeof l !== 'object' || Array.isArray(l)) continue
    if (typeof l[WIN_HINT_KEY] === 'string') text = l[WIN_HINT_KEY]
  }
  return text.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 1000)
}

/** same as withLead in winSandboxCore.ts */
const withLead = (text, lead) => (lead ? `${lead}\n\n---\n\n${text}` : text)

const codexSandboxMode = (opts) => (opts.allowEdits ? 'workspace-write' : 'read-only')

/** winSandbox: only the fixed pair from winSandboxArgs is taken (else nothing). reserved = codexReserved() (ok): each
 *  reserved name a config file defines is switched off for the helper run. */
function codexArgs(opts, cwd, lastFile, reserved, winSandbox, cache) {
  const a = ['exec', '--sandbox', codexSandboxMode(opts)]
  // events as JSON lines: Codex's own errors come apart from the AI's messages (sign-in check, codexJsonEvents)
  a.push('-c', 'approval_policy="never"', '--skip-git-repo-check', '--ephemeral', '--color', 'never', '--experimental-json')
  if (Array.isArray(winSandbox) && winSandbox.length === 2 && winSandbox[0] === '-c' && winSandbox[1] === 'windows.sandbox="unelevated"') {
    a.push('-c', 'windows.sandbox="unelevated"')
  }
  if (reserved && reserved.agents) a.push('-c', 'mcp_servers.aihub-agents.enabled=false')
  if (reserved && reserved.room) a.push('-c', 'mcp_servers.aihub-room.enabled=false')
  if (opts.codexModel) a.push('-m', opts.codexModel)
  const effort = helperEffort('codex', opts, cache)
  if (effort) a.push('-c', `model_reasoning_effort="${effort}"`)
  a.push('-C', cwd, '-o', lastFile, '-')
  return a
}

/** Read-only for one run; must equal AGY_READ_ONLY_SETTINGS in src/main/antigravity/flagsCore.ts. Tested on agy
 *  1.5.25: reads work, file create/edit and shell commands are refused, the answer still comes back. (--mode plan
 *  was dropped: headless plan runs returned an empty answer.) */
const AGY_READ_ONLY_SETTINGS = '{"agentMode":"","permissions":{"deny":["write_file(*)","command(*)"]}}'

/** One whole task in a fresh, read-only run: -p <prompt> --output-format stream-json --settings <read-only> [--model m]
 *  [--add-dir <the room's sent videos>].
 *  allowEdits never applies to Antigravity; no --conversation (nothing is continued). */
function agyArgs(opts, prompt, videoDir) {
  // `-p -foo` could be parsed as a flag: a leading space keeps it a value (same as antigravity/runner.ts)
  const p = String(prompt).startsWith('-') ? ` ${prompt}` : String(prompt)
  const a = ['-p', p, '--output-format', 'stream-json', '--settings', AGY_READ_ONLY_SETTINGS]
  if (opts.antigravityModel && MODEL_RE.test(opts.antigravityModel)) a.push('--model', opts.antigravityModel)
  if (videoDir) a.push('--add-dir', videoDir)
  return a
}

/** must equal SENT_DIR in src/main/claudeCode/videoStoreCore.ts */
const VIDEO_DIR = 'cc-video'
const VIDEO_FILE_RE = /^[A-Za-z0-9-]{1,64}\.(?:mp4|mov|webm)$/

/**
 * The videos this room has sent: { dir (links resolved), files } or null. Same check as roomVideoDir in
 * videoStoreCore.ts: neither folder is a link and the real place is right inside <data>/cc-video.
 */
function roomVideos(data, room) {
  if (typeof data !== 'string' || !path.isAbsolute(data) || typeof room !== 'string' || !ROOM_ID_RE.test(room)) return null
  const plain = (p) => {
    const st = fs.lstatSync(p)
    return st.isDirectory() && !st.isSymbolicLink()
  }
  try {
    const base = path.join(data, VIDEO_DIR)
    const dir = path.join(base, room)
    if (!plain(base) || !plain(dir)) return null
    const real = fs.realpathSync.native(dir)
    if (!sameFolder(path.dirname(real), fs.realpathSync.native(base)) || !sameFolder(path.basename(real), room)) return null
    if (AGY_UNSAFE_RE.test(real)) return null // the flag check would refuse every call
    const files = fs.readdirSync(real).filter((f) => VIDEO_FILE_RE.test(f) && fs.lstatSync(path.join(real, f)).isFile())
    return files.length ? { dir: real, files } : null
  } catch {
    return null
  }
}

/** does the request name one of the room's videos? */
function asksVideo(prompt, videos) {
  const asked = String(prompt).toLowerCase()
  return !!videos && videos.files.some((f) => asked.includes(f.toLowerCase()))
}

/** [동영상 보는 법] after a request that names one of the room's videos (videoHowTo in config/subagents.default.json,
 *  subagents.json over it); any other request stays as it is. */
function withVideoHowTo(prompt, videos, ...layers) {
  if (!asksVideo(prompt, videos)) return prompt
  let text = ''
  for (const l of layers) if (l && typeof l === 'object' && typeof l.videoHowTo === 'string') text = l.videoHowTo
  text = text.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 1000)
  return text ? `${prompt}\n\n${text}` : prompt
}

const AGY_UNSAFE_RE = /danger|bypass|skip[-_]?permission|yolo|full[-_]?access|approve-for-me/i
/** flag -> allowed values (null = any value that passes its own check) */
const AGY_HELPER_FLAGS = {
  '-p': null,
  '--output-format': ['json', 'stream-json'],
  '--settings': [AGY_READ_ONLY_SETTINGS],
  '--model': null,
  '--add-dir': null
}

/**
 * Whitelist for ask_antigravity: args = [-p, prompt, then flag/value pairs]. Only the flags above, each at most
 * once, --settings must be exactly the read-only settings (so the mode is always pinned: same rule as flagsCore.ts), the
 * model must look like a model slug, --add-dir must be exactly videoDir (the folder worked out by roomVideos),
 * nothing but the prompt may look like a permission skip. Throws on anything else.
 */
function assertAgyHelperFlags(args, videoDir) {
  if (!Array.isArray(args) || args[0] !== '-p' || typeof args[1] !== 'string') throw new Error('blocked agy args')
  const seen = new Set(['-p'])
  for (let i = 2; i < args.length; i += 2) {
    const f = args[i]
    const v = args[i + 1]
    if (typeof f !== 'string' || typeof v !== 'string') throw new Error('blocked agy args')
    if (!Object.prototype.hasOwnProperty.call(AGY_HELPER_FLAGS, f) || seen.has(f)) throw new Error(`blocked agy flag ${f}`)
    seen.add(f)
    const allowed = AGY_HELPER_FLAGS[f]
    if (allowed && !allowed.includes(v)) throw new Error(`blocked agy value ${f}`)
    if (f === '--model' && !MODEL_RE.test(v)) throw new Error('blocked agy model')
    if (f === '--add-dir' && (!videoDir || v !== videoDir)) throw new Error('blocked agy folder')
    if (AGY_UNSAFE_RE.test(f) || AGY_UNSAFE_RE.test(v) || v.startsWith('-')) throw new Error(`blocked agy flag ${f}`)
  }
  if (!seen.has('--settings')) throw new Error('agy mode not pinned')
}

/** Every flag (not the prompt) must stay away from permission skipping. */
function assertSafe(args, promptIndex) {
  args.forEach((x, i) => {
    if (i === promptIndex) return
    if (/danger|bypass|skip[-_]?permission|yolo|full[-_]?access|approve-for-me/i.test(x)) throw new Error('blocked flag')
  })
}

/** ok only for an explicit success (subtype 'success', not is_error); error = the failed result's result / error /
 *  errors joined. Must equal claudeJsonResult in src/main/claudeCode/runAuthCore.ts. */
function parseClaudeJson(stdout) {
  const t = String(stdout || '').trim()
  const start = t.indexOf('{')
  if (start < 0) return null
  let j
  try {
    j = JSON.parse(t.slice(start))
  } catch {
    return null
  }
  if (!j || typeof j !== 'object') return null
  const ok = j.subtype === 'success' && j.is_error !== true
  const text = typeof j.result === 'string' ? j.result : ''
  if (ok) return { ok, text, error: '' }
  const parts = []
  const add = (v) => {
    if (typeof v === 'string' && v) parts.push(v)
    else if (Array.isArray(v)) v.forEach(add)
    else if (v && typeof v === 'object') {
      try {
        parts.push(JSON.stringify(v))
      } catch {
        /* not kept */
      }
    }
  }
  add(j.result)
  add(j.error)
  add(j.errors)
  return { ok, text, error: parts.join('\n').slice(0, 200000) }
}

/** `codex exec --experimental-json` stdout -> the final answer and Codex's OWN error messages ('error' event,
 *  turn.failed). The AI's messages and command outputs never land in errors. Must equal codexJsonEvents in
 *  src/main/claudeCode/runAuthCore.ts. */
function codexJsonEvents(stdout) {
  const out = { answer: '', errors: [], completed: false }
  if (typeof stdout !== 'string' || !stdout) return out
  for (const line of stdout.split(/\r?\n/)) {
    const t = line.trim()
    if (!t.startsWith('{')) continue
    let ev
    try {
      ev = JSON.parse(t)
    } catch {
      continue
    }
    if (!ev || typeof ev !== 'object') continue
    if (ev.type === 'error' && typeof ev.message === 'string') out.errors.push(ev.message)
    else if (ev.type === 'turn.failed') {
      if (ev.error && typeof ev.error.message === 'string') out.errors.push(ev.error.message)
    } else if (ev.type === 'turn.completed') out.completed = true
    else if (ev.type === 'item.completed') {
      const it = ev.item
      if (it && it.type === 'agent_message' && typeof it.text === 'string' && it.text.trim()) out.answer = it.text
    }
  }
  return out
}

function parseAgyStream(stdout) {
  let res = null
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const t = line.trim()
    if (!t.startsWith('{')) continue
    try {
      const ev = JSON.parse(t)
      if (ev && ev.event === 'result' && ev.result && typeof ev.result === 'object') res = ev.result
    } catch {
      /* not JSON */
    }
  }
  if (!res) return null
  if (res.status === 'SUCCESS') return { ok: true, text: typeof res.response === 'string' ? res.response : '' }
  const e = res.error
  const msg = (e && typeof e === 'object' ? e.message : e) || `ended with ${res.status || 'unknown status'}`
  return { ok: false, text: String(msg) }
}

/** The two reserved server names in the Codex config texts (same as codexReserved in src/main/codex/collabCore.ts):
 *  { ok, agents, room }; ok false = a file could not be read or parsed (then nothing is certain). */
function codexReserved(tomls, unreadable, parse = parseToml) {
  const out = { ok: !unreadable && typeof parse === 'function', agents: false, room: false }
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
  const look = (servers) => {
    if (!isObj(servers)) return
    if (has(servers, 'aihub-agents')) out.agents = true
    if (has(servers, 'aihub-room')) out.room = true
  }
  if (typeof parse !== 'function') return out
  for (const t of tomls) {
    let doc
    try {
      doc = parse(String(t).replace(/^\uFEFF/, ''))
    } catch {
      out.ok = false
      continue
    }
    if (!isObj(doc)) continue
    look(doc.mcp_servers)
    if (isObj(doc.profiles)) for (const p of Object.values(doc.profiles)) if (isObj(p)) look(p.mcp_servers)
  }
  return out
}

function childEnv(env, depth, collab) {
  const e = { ...env }
  for (const k of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT', 'ELECTRON_RUN_AS_NODE']) delete e[k]
  if (collab) {
    // subscription login only (no API billing, no other provider); Windows env names are case-insensitive
    for (const k of Object.keys(e)) {
      const up = k.toUpperCase()
      if (COLLAB_ENV_STRIP.includes(up) || up.startsWith('AIHUB_COLLAB_')) delete e[k]
    }
  }
  // the 외부 도구 ticket and pipe of the room's own run are never a helper's
  for (const k of Object.keys(e)) if (k.toUpperCase().startsWith('AIHUB_EXT_')) delete e[k]
  e.AIHUB_SUBAGENT_DEPTH = String(depth + 1)
  e.NO_COLOR = '1'
  return e
}

// ---------- Claude 협업 (collab mode) ----------

/** removed from every helper's env in collab mode: API keys / other providers (subscription login only). The Claude
 *  part must match COLLAB_ENV_STRIP_RE in src/main/claudeCode/review.ts; the rest is OpenAI (Codex) and Google
 *  (Antigravity / Gemini). */
const COLLAB_ENV_STRIP = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY',
  'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'OPENAI_ORG_ID', 'OPENAI_PROJECT_ID', 'CODEX_API_KEY', 'AZURE_OPENAI_API_KEY',
  'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_APPLICATION_CREDENTIALS'
]
/** every room-mode error answer starts with this (must equal failMark in src/main/codex/collabCore.ts) */
const failMark = (tool) => `[${tool} 실패]`
const COLLAB_FAIL_MARK = failMark('ask_claude')
/** The English marks in parentheses are what src/main/codex/collabCore.ts collabFailKind looks for. */
const COLLAB_TEXT = {
  notAllowed: '이 실행에서는 이 도우미를 부르는 것이 허용되지 않았어요. 다시 부르지 말고 사용자에게 알리세요. (collab not allowed)',
  outside: 'cwd 는 이 방의 작업 폴더이거나 그 안의 폴더여야 해요. cwd 를 빼고 다시 요청하세요. (cwd outside the room folder)',
  busy: '도우미가 이미 일하는 중이에요. 끝난 뒤 한 번에 하나씩 요청하세요. (one call at a time)',
  limit: (max) => `이번 턴의 도우미 호출 한도(${max}번)에 닿았어요. 더 부르지 말고 지금까지의 결과와 남은 일을 사용자에게 보고하세요. (collab call limit reached)`,
  empty: (edit) => `도우미가 끝났지만 답이 비어 있어요.${edit ? ' 도우미가 고친 파일이 있을 수 있으니 확인하세요.' : ''} (empty answer)`,
  failing: (n) => `이 도우미가 이번 턴에 이어서 ${n}번 답하지 못해 더 부르지 않아요. 이 도우미를 다시 부르지 말고, 무엇을 확인받지 못했는지 사용자에게 알리세요. (helper keeps failing)`,
  /** its own block after an answer: how many more the turn has */
  left: (n) => n > 1
    ? `[AI Hub 안내] 이번 턴에 도우미 답을 ${n}번 더 받을 수 있어요.`
    : n === 1
      ? '[AI Hub 안내] 이번 턴에 도우미 답을 1번만 더 받을 수 있어요. 검토를 이어 가는 중이면 모두 고친 뒤의 마지막 확인에 쓰세요.'
      : '[AI Hub 안내] 이번 턴의 도우미 호출을 모두 썼어요. 이 답을 반영하며 고친 것이 있으면, 그 부분은 검토받지 못했다고 사용자에게 알리세요.',
  login: `Claude Code 로그인이 풀렸어요. 다시 부르지 말고 사용자에게 AI Hub 설정 > 서비스에서 [로그인 창 열기]를 눌러 달라고 하세요. (login required)`,
  unity: 'Unity 를 바꾸는 중이라 도우미에게 맡기지 않았어요. 끝난 뒤 다시 맡겨 주세요.',
  path: '이 방 폴더의 실제 위치를 확인하지 못해 도우미에게 고치기를 맡기지 않았어요. 사용자에게 방의 작업 폴더를 확인해 달라고 알리세요. (helper guard: folder)',
  offline: '지금 고쳐도 되는지 앱에 물어보지 못해 도우미에게 고치기를 맡기지 않았어요. 잠시 뒤 다시 해 보고, 그래도 같으면 사용자에게 AI Hub 를 껐다 켜 달라고 알리세요. (helper guard: no answer)',
  lost: '도우미가 일하는 중에 앱과의 연결이 끊겨 멈췄어요. 이미 바뀐 파일이 있을 수 있으니 확인하세요. (helper guard: connection lost)',
  cancelled: '도우미를 시작하기 전에 취소했어요. (cancelled)',
  usage: 'Claude 사용량 한도에 닿았어요. 다시 부르지 말고 사용자에게 알리세요. (usage limit)',
  /** put before the answer when 수정 맡기기 was lowered for one call */
  readOnly: {
    permission: '[AI Hub 안내] 방 설정이 바뀌어(작업 폴더 수정 허용 + 수정 맡기기가 아님) 이번 요청은 읽기 전용으로 실행했어요. 도우미는 파일을 바꾸지 않았어요.',
    busy: '[AI Hub 안내] 같은 폴더에서 다른 방이 일하는 중이라, 파일이 겹쳐 바뀌지 않게 이번 요청은 읽기 전용으로 실행했어요. 도우미는 파일을 바꾸지 않았어요.'
  }
}

/** a helper that gave no answer this many times in a row is not called again in this turn */
const COLLAB_FAILS_MAX = 3
/** must equal COLLAB_MAX_DEFAULT in src/main/codex/collabCore.ts */
const COLLAB_MAX_DEFAULT = 8
/** One turn's calls. Only answers count towards max; calls without one are held by COLLAB_FAILS_MAX, and all together by twice max. */
function collabCount() {
  let answers = 0
  let tries = 0
  const fails = new Map()
  return {
    /** why this helper may not be called now ('' = it may) */
    no: (name, max) =>
      answers >= max || tries >= max * 2 ? COLLAB_TEXT.limit(max) : (fails.get(name) || 0) >= COLLAB_FAILS_MAX ? COLLAB_TEXT.failing(COLLAB_FAILS_MAX) : '',
    begin: () => void tries++,
    end: (name, ok) => {
      if (ok) answers++
      fails.set(name, ok ? 0 : (fails.get(name) || 0) + 1)
    },
    left: (max) => Math.max(0, Math.min(max - answers, max * 2 - tries))
  }
}

/**
 * Room settings from the env AI Hub gave this process. null = not room mode (AIHUB_COLLAB_MODE absent).
 * { error: true } = room mode with a value that is not allowed (every call is refused): another side, a mode other
 * than review / dev, a folder that is not an existing absolute folder, a bad room id, a helper list with an unknown /
 * repeated / own name, or dev without a helper that can edit.
 */
function collabOf(env, side) {
  if (env.AIHUB_COLLAB_MODE === undefined) return null
  const mode = env.AIHUB_COLLAB_MODE
  const cwd = env.AIHUB_COLLAB_CWD
  const room = env.AIHUB_COLLAB_ROOM
  const mine = SIDE_HELPERS[side]
  if (!mine || (mode !== 'review' && mode !== 'dev')) return { error: true }
  if (typeof cwd !== 'string' || !cwd || cwd.length > 1024 || !path.isAbsolute(cwd) || !isDir(cwd)) return { error: true }
  if (typeof room !== 'string' || !ROOM_ID_RE.test(room)) return { error: true }
  const run = env.AIHUB_COLLAB_RUN
  if (typeof run !== 'string' || !ROOM_ID_RE.test(run)) return { error: true }
  const list = String(env.AIHUB_COLLAB_HELPERS || '').split(',')
  if (!list[0] || new Set(list).size !== list.length || list.some((h) => !mine.includes(h))) return { error: true }
  if (mode === 'dev' && !list.some((h) => h !== 'antigravity')) return { error: true }
  const raw = String(env.AIHUB_COLLAB_MAX === undefined ? '' : env.AIHUB_COLLAB_MAX)
  const max = /^(?:[1-9]|10)$/.test(raw) ? Number(raw) : COLLAB_MAX_DEFAULT
  return { mode, cwd, max, room, run, helpers: list, tools: list.map((h) => HELPER_TOOL[h]) }
}

/**
 * Antigravity side: the run AI Hub named in env. null = none of the three values (not an app run: no tools);
 * { error: true } = some but not all, or a bad value (no tools, every call refused).
 */
function agyCollabBase(env) {
  const room = env.AIHUB_COLLAB_ROOM
  const run = env.AIHUB_COLLAB_RUN
  const data = env.AIHUB_COLLAB_DATA
  if (room === undefined && run === undefined && data === undefined) return null
  if (typeof room !== 'string' || !ROOM_ID_RE.test(room) || typeof run !== 'string' || !ROOM_ID_RE.test(run)) return { error: true }
  if (typeof data !== 'string' || !data || data.length > 1024 || !path.isAbsolute(data) || !isDir(data)) return { error: true }
  return { room, run, data }
}

/**
 * Antigravity side: the room settings of this run NOW, from rooms.live.json (same freshness rules as liveCheck), in
 * the shape collabOf gives the other sides; null = refuse (no / old file, this run not running or without helpers,
 * no room entry, a bad folder). Tools = the helpers this run started with AND the room still lists.
 */
function agyCollabFrom(base, live, now = Date.now()) {
  if (!base || base.error) return null
  if (!live || typeof live !== 'object' || live.version !== LIVE_VERSION) return null
  if (typeof live.at !== 'number' || !Number.isFinite(live.at) || now - live.at > LIVE_MAX_AGE_MS || live.at - now > 60 * 1000) return null
  const running = Array.isArray(live.running) ? live.running : []
  const mine = running.find((r) => r && typeof r === 'object' && r.id === base.room && r.run === base.run)
  if (!mine || (mine.mode !== 'review' && mine.mode !== 'dev') || !Array.isArray(mine.helpers)) return null
  if (!Number.isInteger(mine.max) || mine.max < 1 || mine.max > 10) return null
  const rooms = Array.isArray(live.rooms) ? live.rooms : []
  const me = rooms.find((r) => r && typeof r === 'object' && r.id === base.room)
  if (!me || !Array.isArray(me.helpers)) return null
  if (typeof me.cwd !== 'string' || !me.cwd || me.cwd.length > 1024 || !path.isAbsolute(me.cwd) || !isDir(me.cwd)) return null
  // the folder this run started in must still be the room folder (a run never follows the room to another folder)
  if (typeof mine.cwd !== 'string' || !mine.cwd || !sameFolder(mine.cwd, me.cwd)) return null
  const helpers = SIDE_HELPERS.antigravity.filter((h) => mine.helpers.includes(h) && me.helpers.includes(h))
  if (!helpers.length) return null
  return { mode: mine.mode, cwd: me.cwd, max: mine.max, room: base.room, run: base.run, helpers, tools: helpers.map((h) => HELPER_TOOL[h]) }
}

/** same folder (Windows: upper / lower case does not matter) */
function sameFolder(a, b, platform = process.platform) {
  const n = (p) => path.resolve(String(p)).replace(/[\\/]+$/, '')
  return platform === 'win32' ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b)
}

/** one folder is the other one or inside it (same rule as foldersOverlap in collabCore.ts) */
function foldersOverlap(a, b) {
  const inside = (from, to) => {
    const r = path.relative(from, to)
    return r === '' || !(r === '..' || r.startsWith(`..${path.sep}`) || path.isAbsolute(r))
  }
  return inside(a, b) || inside(b, a)
}

/** rooms.live.json: must equal LIVE_VERSION / LIVE_MAX_AGE_MS in src/main/codex/collabCore.ts */
const LIVE_VERSION = 3
const LIVE_MAX_AGE_MS = 5 * 60 * 1000

/**
 * Checked on EVERY room-mode call, from <data>/rooms.live.json (AI Hub main writes it when a room is saved, when a
 * run starts / ends, and every minute while a run with helpers goes on). folder = the room folder with links resolved.
 *  { ok: false } = refuse: no / old (version, at older than LIVE_MAX_AGE_MS) file, THIS run (room id + run id) is not
 *    running, the room no longer lists this helper, or another folder
 *  { ok: true, edit, why } = run it; edit only for 수정 맡기기 still allowed now ('' / 'permission' / 'busy' = why not)
 */
function liveCheck(live, collab, helper, folder, now = Date.now()) {
  if (!live || typeof live !== 'object' || live.version !== LIVE_VERSION) return { ok: false }
  if (typeof live.at !== 'number' || !Number.isFinite(live.at) || now - live.at > LIVE_MAX_AGE_MS || live.at - now > 60 * 1000) {
    return { ok: false }
  }
  const running = Array.isArray(live.running) ? live.running : null
  const mine = running && running.find((r) => r && typeof r === 'object' && r.id === collab.room && r.run === collab.run)
  if (!mine) return { ok: false }
  const rooms = Array.isArray(live.rooms) ? live.rooms : null
  const me = rooms && rooms.find((r) => r && typeof r === 'object' && r.id === collab.room)
  if (!me || typeof me.cwd !== 'string' || !sameFolder(me.cwd, folder) || !Array.isArray(me.helpers) || !me.helpers.includes(helper)) {
    return { ok: false }
  }
  if (collab.mode !== 'dev' || helper === 'antigravity') return { ok: true, edit: false, why: '' }
  // the room AND this run may still edit (a run keeps the permission it started with)
  if (me.permission !== 'edit' || me.delegate !== 'edit' || mine.permission !== 'edit') return { ok: true, edit: false, why: 'permission' }
  const other = running.find(
    (r) => r && typeof r === 'object' && r.id !== collab.room && r.permission !== 'read' && typeof r.cwd === 'string' && foldersOverlap(r.cwd, folder)
  )
  return other ? { ok: true, edit: false, why: 'busy' } : { ok: true, edit: true, why: '' }
}

// ---------- 도우미와 부딪히지 않기: src/main/extTools/helperGuard.ts ----------

/** the only addresses the app makes */
const GUARD_RE = process.platform === 'win32' ? /^\\\\\.\\pipe\\aihub-guard-[0-9a-f]{32}$/ : /^\/.*\/aihub-guard-[0-9a-f]{32}\.sock$/
const GUARD_MS = 10 * 1000
const GUARD_NO = ['unity', 'busy', 'permission', 'ended', 'path']

/**
 * Asks the app for "this helper edits the room's folder now". slot = the call ({ cancelled, cancel }): cancel() while it waits
 * ends it. Resolves { why } ('offline' = no answer) or { hold }: kept until free(), which is called when the helper is gone
 * or was never started. onLost = the app wants it to end, or its side ended first.
 */
function askGuard(address, ask, slot, ms = GUARD_MS) {
  return new Promise((resolve) => {
    if (typeof address !== 'string' || !GUARD_RE.test(address)) return resolve({ why: 'offline' })
    const sock = net.connect(address)
    let over = false
    let freed = false
    let answered = false
    let stop = false // the app wants the helper to end; what is said to it still counts
    let buf = ''
    const waiting = []
    const hold = {
      onLost: null,
      started: false,
      there: () => !over && !stop,
      pid(n) {
        hold.started = true
        if (!over) sock.write(`${JSON.stringify({ t: 'pid', pid: n })}\n`)
      },
      free() {
        if (freed) return
        freed = true
        if (!over) sock.end('{"t":"free"}\n')
      },
      /** the app has heard that it is free (at most `most` ms); not waited for while the helper is still there */
      settled: (most) =>
        new Promise((done) => {
          if (over || !freed) return done()
          waiting.push(done)
          setTimeout(done, most).unref()
        })
    }
    const answer = (v) => {
      if (answered) return
      answered = true
      clearTimeout(timer)
      if (!v.hold && !over) {
        // the app may have said yes at this very moment: it must hear that nothing was started
        freed = true
        sock.end('{"t":"free"}\n')
        setTimeout(() => sock.destroy(), 2000).unref()
      }
      resolve(v)
    }
    const timer = setTimeout(() => answer({ why: 'offline' }), ms)
    slot.cancel = () => {
      slot.cancelled = true
      answer({ why: 'cancelled' })
    }
    sock.setEncoding('utf8')
    sock.on('error', () => {})
    sock.on('data', (s) => {
      buf += s
      for (let i; (i = buf.indexOf('\n')) >= 0; ) {
        let m = null
        try {
          m = JSON.parse(buf.slice(0, i))
        } catch {
          /* not an answer */
        }
        buf = buf.slice(i + 1)
        if (!answered) {
          if (m && m.t === 'ok') answer({ hold })
          else answer({ why: m && m.t === 'no' && GUARD_NO.includes(m.why) ? m.why : 'offline' })
        } else if (m && m.t === 'stop' && !stop) {
          stop = true
          if (!freed && hold.onLost) hold.onLost()
        }
      }
      if (buf.length > 1000) sock.destroy()
    })
    sock.on('close', () => {
      over = true
      answer({ why: 'offline' })
      for (const f of waiting) f()
      if (!freed && hold.onLost) hold.onLost()
    })
    sock.write(`${JSON.stringify({ t: 'ask', room: ask.room, run: ask.run, helper: ask.helper, by: process.pid })}\n`)
  })
}

/** The folder to run in, with links resolved (the very path that was checked, never the one as written), when
 *  `target` is the room folder or a folder inside it; else null. */
function collabCwd(base, target) {
  let b
  let t
  try {
    b = fs.realpathSync.native(base)
    t = fs.realpathSync.native(target)
  } catch {
    return null
  }
  const rel = path.relative(b, t) // case-insensitive on Windows; another drive comes back absolute
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null
  return t
}

// ---------- a lost sign-in (same rule as src/main/cliSetup/authCore.ts) ----------

/** a failed answer ends with exactly this when the tool said its sign-in is lost; AI Hub main reads only this mark
 *  (must equal LOGIN_MARK in src/main/codex/collabCore.ts) */
const LOGIN_MARK = '(login required)'
/** key of the result's _meta (must equal HELPER_META_KEY in src/main/claudeCode/runAuthCore.ts) */
const HELPER_META_KEY = 'aihub/helper'
const AUTH_TOOLS = ['claude', 'codex', 'antigravity']
const AUTH_MAX_WORDS = 30
const AUTH_MAX_WORD_LEN = 80
const AUTH_MAX_TEXT = 200000

/** The words per tool from the runtime file (AI Hub writes config/cli-setup.default.json "authWords" there), cleaned
 *  like parseAuthWords in authCore.ts. Anything odd = no words for that tool (never a lost sign-in). */
function authWordsOf(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const out = {}
  for (const t of AUTH_TOOLS) {
    const list = Array.isArray(src[t]) ? src[t] : []
    out[t] = list
      .filter((w) => typeof w === 'string')
      .map((w) => w.trim().toLowerCase())
      .filter((w) => w.length > 0 && w.length <= AUTH_MAX_WORD_LEN)
      .slice(0, AUTH_MAX_WORDS)
  }
  return out
}

/** A plan limit in the same error output wins over sign-in words (signing in again never lifts a limit). Must equal
 *  LIMIT_RE in src/main/claudeCode/runAuthCore.ts. */
const LIMIT_RE = /usage limit|rate[ _-]?limit|quota|limit reached|limit exceeded|hit your .*limit|out of extra usage|too many requests|\b429\b|한도/i
function isLimitText(pieces) {
  const list = Array.isArray(pieces) ? pieces : [pieces]
  return list.some((p) => typeof p === 'string' && p.length > 0 && LIMIT_RE.test(p.slice(-AUTH_MAX_TEXT)))
}

/** THE rule (same as loginOverLimit + isLoginError in the app): sign-in words there and no plan limit */
function loginFailure(tool, pieces, words) {
  return !isLimitText(pieces) && isLoginError(tool, pieces, words)
}

/** Same as isLoginError in authCore.ts: one of the tool's words is in its error output (case ignored, plain text). */
function isLoginError(tool, text, words) {
  const list = words && words[tool]
  if (!list || !list.length) return false
  const pieces = Array.isArray(text) ? text : [text]
  for (const p of pieces) {
    if (typeof p !== 'string' || !p) continue
    const low = p.slice(-AUTH_MAX_TEXT).toLowerCase()
    if (list.some((w) => low.includes(w))) return true
  }
  return false
}

/** Codex's own error lines of a `codex exec` stderr (the rest is the AI's transcript and command outputs, never
 *  looked at). Must equal codexErrorLines in src/main/claudeCode/reviewCore.ts. */
const CODEX_ERROR_LINE = /^\s*(?:\[[^\]\n]{1,40}\]\s*)?(?:(?:error|stream error|fatal)\s*:|\S+\s+ERROR\s+[\w:-]+:)/i
function codexErrorLines(stderr) {
  if (typeof stderr !== 'string' || !stderr) return ''
  return stderr
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
    .split(/\r?\n/)
    .filter((l) => CODEX_ERROR_LINE.test(l))
    .join('\n')
}

/** what the calling AI reads for a lost sign-in (fixed text, nothing the tool printed about the account) */
const loginText = (name) =>
  `${name} 로그인이 풀렸어요. 다시 부르지 말고 사용자에게 AI Hub 설정 > 서비스에서 [로그인 창 열기]를 눌러 달라고 하세요. ${LOGIN_MARK}`

/** any other failure never ends with the mark (a tool's last line could happen to say it) */
function withoutLoginMark(text) {
  const t = String(text || '')
  return t.trimEnd().toLowerCase().endsWith(LOGIN_MARK) ? `${t}\n(failed)` : t
}

/** Why a collab Claude run failed, from Claude Code's error output: 'login' | 'usage' | '' (anything else). */
function claudeFailKind(text, words) {
  // a limit first (the same rule as loginFailure)
  if (isLimitText(text)) return 'usage'
  if (isLoginError('claude', text, words)) return 'login'
  return ''
}

const tail = (s, n) => {
  const t = String(s || '').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').trim()
  return t.length > n ? `…${t.slice(-n)}` : t
}

// ---------- tool definitions ----------

const PROMPT_SCHEMA = {
  type: 'object',
  properties: {
    prompt: { type: 'string', description: 'Complete, self-contained task or question for the helper (it does not see this conversation).' },
    cwd: { type: 'string', description: 'Optional absolute folder the helper works in (default: the current project folder).' }
  },
  required: ['prompt'],
  additionalProperties: false
}

function toolDefs(names, opts, maxCalls) {
  const limit = maxCalls ? ` In this room: one call at a time, at most ${maxCalls} answers in this turn (a call that fails does not count). When a review goes back and forth, keep the last one for the final check.` : ''
  const mode = (opts.allowEdits ? 'It may edit files in the folder.' : 'Read-only: it cannot change files or run commands that modify anything.') + limit
  const desc = {
    ask_codex: `Ask OpenAI Codex CLI (a separate coding agent) to do a task or answer a question, and get its final answer. ${mode} Takes up to ${opts.timeoutMin} min.`,
    ask_claude: `Ask Anthropic Claude Code CLI (a separate coding agent) to do a task or answer a question, and get its final answer. ${mode} Takes up to ${opts.timeoutMin} min.`,
    ask_antigravity: `Antigravity(Google) 도우미, 읽기 전용. Hand one whole, self-contained task or question to Google Antigravity CLI (a separate Gemini coding agent) and get its final answer. Read-only: it can read files but cannot change files or run commands. Every call is a fresh run that does not remember earlier calls, so include everything it needs. Takes up to ${opts.timeoutMin} min.${limit}`
  }
  const role = { ask_codex: opts.codexRole, ask_claude: opts.claudeRole, ask_antigravity: opts.antigravityRole }
  return names.map((name) => ({
    name,
    description: role[name] ? `${desc[name]} The user set this helper's job: "${role[name]}". Use it for that kind of work.` : desc[name],
    inputSchema: PROMPT_SCHEMA
  }))
}

/** The helper's prompt: the user's role for it first (read live, so a change applies to the next call). */
function withRole(prompt, role) {
  return role ? `[Your role as a helper, set by the user: ${role}]\n\n${prompt}` : prompt
}

// ---------- server ----------

function main() {
  const cli = parseArgs(process.argv.slice(2))
  const depth = depthOf(process.env)
  // Antigravity side: the data folder and the room come from the app's env only (never --data)
  const agySide = cli.for === 'antigravity'
  const agyBase = agySide ? agyCollabBase(process.env) : null
  const dataDir = agySide
    ? agyBase && !agyBase.error ? agyBase.data : ''
    : cli.data && path.isAbsolute(cli.data) ? cli.data : ''
  const running = new Map() // request id -> { cancelled, cancel() }
  // 방 도우미: null = off (everything below is as before). Claude / Codex side: fixed from env. Antigravity side:
  // read from rooms.live.json again for tools/list and every call (refresh); its truthiness never changes.
  let collab = agySide ? (agyBase ? { error: true } : null) : collabOf(process.env, cli.for)
  const refresh = () => {
    if (agySide && agyBase) collab = (!agyBase.error && agyCollabFrom(agyBase, readJson('rooms.live.json'))) || { error: true }
  }
  const count = collabCount() // this process = one turn

  const readJson = (file) => {
    try {
      if (!dataDir) return null
      const p = path.join(dataDir, file)
      if (!isFile(p) || fs.statSync(p).size > 1024 * 1024) return null
      return JSON.parse(fs.readFileSync(p, 'utf8').replace(/^﻿/, ''))
    } catch {
      return null
    }
  }
  const runtime = () => readJson('subagents.runtime.json') || {}
  const authWords = () => authWordsOf(runtime().authWords)
  const options = () => {
    const rt = runtime()
    const o = mergeOptions(rt.defaults, readJson('subagents.json'))
    if (collab) o.allowEdits = collab.mode === 'dev' // the room's mode, never the global switch
    return o
  }
  const agyOn = () => {
    const s = readJson('settings.json')
    return !!(s && s.antigravity && s.antigravity.enabled === true)
  }
  /** both switches, read live. Room mode: the room chose it, so only Settings decides. */
  const agyHelperOn = (opts) => agyOn() && (collab ? true : opts.antigravityHelper === true)
  const roomTools = () => (collab && !collab.error ? collab.tools.filter((t) => t !== 'ask_antigravity' || agyOn()) : [])
  const names = (opts) => (collab ? toolNames(cli.for, depth, false, roomTools()) : toolNames(cli.for, depth, agyHelperOn(opts || options())))

  const write = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`)
  const reply = (id, result) => write({ jsonrpc: '2.0', id, result })
  const replyError = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } })
  /** meta = how the helper's tool run ended, beside the text (MCP _meta, read by AI Hub as runAuthCore.ts
   *  helperMetaOf): never mixed into the answer */
  const toolText = (id, text, isError, meta, after) =>
    reply(id, { content: [{ type: 'text', text }, ...(after ? [{ type: 'text', text: after }] : [])], isError: !!isError, ...(meta ? { _meta: { [HELPER_META_KEY]: meta } } : {}) })

  /** Run one child; resolves { code, stdout, stderr, timedOut, cancelled, lost }. slot = this call in `running`; hold = the app's
   *  leave to edit (askGuard), given back when the child is really gone, however the call itself ended. */
  function runChild(command, args, { cwd, stdin, timeoutMs }, { slot, hold }) {
    // asked right before the start: nothing is waited for after this
    if (slot.cancelled || (hold && !hold.there())) {
      return Promise.resolve({ code: -1, stdout: '', stderr: '', timedOut: false, cancelled: true, lost: !slot.cancelled })
    }
    return new Promise((resolve) => {
      let stdout = ''
      let stderr = ''
      let timedOut = false
      let cancelled = false
      let lost = false
      let settled = false
      let child
      const finish = (code) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ code, stdout, stderr, timedOut, cancelled: cancelled || lost, lost })
      }
      try {
        child = spawn(command, args, {
          cwd,
          env: childEnv(process.env, depth, !!collab),
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe']
        })
      } catch {
        resolve({ code: -1, stdout: '', stderr: 'could not start the program', timedOut: false, cancelled: false, lost: false })
        return
      }
      if (hold && child.pid) {
        hold.pid(child.pid)
        child.on('exit', () => hold.free())
      }
      const kill = () => {
        if (!child.pid || child.exitCode !== null) return
        if (process.platform === 'win32') {
          execFile('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10000 }, (err) => {
            if (err) child.kill()
          })
        } else child.kill('SIGTERM')
        setTimeout(() => finish(null), 3000) // a grandchild may hold the pipes open
      }
      const timer = setTimeout(() => {
        timedOut = true
        kill()
      }, timeoutMs)
      slot.cancel = () => {
        cancelled = true
        kill()
      }
      if (hold) {
        hold.onLost = () => {
          if (cancelled || timedOut || child.exitCode !== null || child.signalCode !== null) return
          lost = true
          kill()
        }
      }
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', (s) => {
        if (stdout.length < 4 * 1024 * 1024) stdout += s
      })
      child.stderr.on('data', (s) => {
        if (stderr.length < 256 * 1024) stderr += s
      })
      child.stdin.on('error', () => {})
      child.stdin.end(stdin || '')
      child.on('error', (e) => {
        stderr += `\n${e && e.code ? e.code : 'spawn error'}`
        finish(-1)
      })
      child.on('close', (code) => finish(code))
    })
  }

  const fallbackCwd = () => (isDir(process.cwd()) ? process.cwd() : os.homedir())

  function failText(name, r, opts) {
    if (r.lost) return COLLAB_TEXT.lost
    if (r.cancelled) return `${name} 실행을 취소했어요. (cancelled)`
    if (r.timedOut) return `${name} 가 ${opts.timeoutMin}분 안에 끝나지 않아 멈췄어요. (timed out; split the task into smaller parts)`
    const why = tail(r.stderr || r.stdout, 600)
    return `${name} 실행이 실패했어요. (failed${r.code !== null && r.code !== undefined ? `, exit ${r.code}` : ''})${why ? `\n${why}` : ''}`
  }

  async function askClaude(input, opts) {
    const exe = checkExe(runtime().claudeExe)
    if (!exe) return ['Claude Code(claude.exe)를 찾지 못했어요. AI Hub 에서 연결을 다시 해 주세요. (claude.exe not found)', true]
    // room mode: this call's own mode (opts.allowEdits was set from the live check)
    const args = claudeArgs(opts, opts.claudeEffort === 'default' ? null : readJson('models.cache.json'), collab ? (opts.allowEdits ? 'dev' : 'review') : undefined)
    assertSafe(args, -1)
    const r = await runChild(exe, args, { cwd: input.cwd, stdin: withRole(input.prompt, opts.claudeRole), timeoutMs: opts.timeoutMin * 60000 }, input)
    const j = parseClaudeJson(r.stdout)
    // a success = exit code 0 AND an explicit success result
    if (j && j.ok && r.code === 0 && !r.timedOut && !r.cancelled) return [cut(j.text, opts.maxAnswerChars), false]
    // the failed result's own error parts, stderr and a plain-text stdout: Claude Code's error output, not an answer
    const errOut = [j && !j.ok ? j.error : '', r.stderr, j ? '' : r.stdout]
    if (!r.timedOut && !r.cancelled && loginFailure('claude', errOut, authWords())) return [COLLAB_TEXT.login, true, true]
    if (collab && !r.timedOut && !r.cancelled) {
      // fixed texts only: what Claude Code printed about the account is not passed on
      const kind = claudeFailKind(errOut.join('\n'), authWords())
      if (kind) return [COLLAB_TEXT[kind], true]
    }
    if (j && !j.ok && (j.error || j.text)) return [`Claude Code 오류: ${tail(j.error || j.text, 600)}`, true]
    return [failText('Claude Code', r, opts), true]
  }

  async function askCodex(input, opts) {
    const exe = checkExe(runtime().codexExe)
    if (!exe) return ['Codex(codex.exe)를 찾지 못했어요. AI Hub 에서 연결을 다시 해 주세요. (codex.exe not found)', true]
    // the person's ~/.codex/config.toml and every .codex/config.toml in / above the folder: a server named
    // aihub-agents / aihub-room there is switched off for this run; not certain (unreadable / not parsed) = refused
    const cfgTexts = codexConfigTexts(input.cwd, process.env)
    const reserved = codexReserved(cfgTexts.tomls, cfgTexts.unreadable)
    if (!reserved.ok) return [CODEX_CONFIG_UNSURE, true]
    const lastFile = path.join(os.tmpdir(), `aihub-codex-${crypto.randomBytes(8).toString('hex')}.txt`)
    const args = codexArgs(
      opts, input.cwd, lastFile, reserved,
      winSandboxArgs(process.platform, cfgTexts.tomls, cfgTexts.unreadable),
      opts.codexEffort === 'default' ? null : readJson('models.cache.json')
    )
    assertSafe(args, -1)
    // 한글 깨짐 안내 (Windows read-only): the app's default text, the person's subagents.json over it, read live
    const hint = winReadOnlyHint(process.platform, codexSandboxMode(opts), runtime().defaults, readJson('subagents.json'))
    try {
      const r = await runChild(exe, args, { cwd: input.cwd, stdin: withLead(withRole(input.prompt, opts.codexRole), hint), timeoutMs: opts.timeoutMin * 60000 }, input)
      let last = ''
      try {
        last = fs.readFileSync(lastFile, 'utf8')
      } catch {
        /* not written */
      }
      const ev = codexJsonEvents(r.stdout)
      if (r.code === 0 && !r.timedOut && !r.cancelled) return [cut(last || ev.answer, opts.maxAnswerChars), false]
      // only Codex's own errors (its 'error' / turn.failed events, error lines of stderr), never the AI's messages
      const errOut = [...ev.errors, codexErrorLines(r.stderr)]
      if (!r.timedOut && !r.cancelled && loginFailure('codex', errOut, authWords())) return [loginText('Codex'), true, true]
      return [failText('Codex', { ...r, stdout: ev.errors.join('\n') }, opts), true]
    } finally {
      fs.rm(lastFile, { force: true }, () => {})
    }
  }

  async function askAgy(input, opts) {
    if (!agyHelperOn(opts)) return [AGY_OFF_TEXT, true]
    const sp = checkAgySpawn(runtime().agy)
    if (!sp) {
      return ['Antigravity(agy)를 찾지 못했어요. AI Hub 의 MCP 화면을 한 번 열면 경로를 다시 찾아요. (agy not found)', true]
    }
    // room mode only, and only for a request that names one of the room's videos; the folder itself comes from the data
    // folder and the room id, never from the request
    const videos = collab && !collab.error ? roomVideos(dataDir, collab.room) : null
    const videoDir = asksVideo(input.prompt, videos) ? videos.dir : null
    const prompt = withVideoHowTo(input.prompt, videos, runtime().defaults, readJson('subagents.json'))
    const flags = agyArgs(opts, withRole(prompt, opts.antigravityRole), videoDir)
    assertSafe(flags, 1)
    assertAgyHelperFlags(flags, videoDir)
    if (!agyHelperOn(options())) return [AGY_OFF_TEXT, true] // checked again right before the spawn
    const r = await runChild(sp.command, [...sp.prefix, ...flags], { cwd: input.cwd, stdin: '', timeoutMs: opts.timeoutMin * 60000 }, input)
    const j = parseAgyStream(r.stdout)
    if (j && j.ok && !r.timedOut && !r.cancelled) return [cut(j.text, opts.maxAnswerChars), false]
    // the result's error and agy's stderr (the answer is only in the JSON lines of stdout, never looked at)
    if (!r.timedOut && !r.cancelled && loginFailure('antigravity', [j && !j.ok ? j.text : '', r.stderr], authWords())) {
      return [loginText('Antigravity'), true, true]
    }
    if (j && !j.ok) return [`Antigravity 오류: ${tail(j.text, 600)}`, true]
    return [failText('Antigravity', r, opts), true]
  }

  async function callTool(id, params) {
    const name = params && params.name
    refresh()
    let opts = options()
    const mark = collab ? `${failMark(typeof name === 'string' && /^ask_[a-z]{1,20}$/.test(name) ? name : 'ask')} ` : ''
    if (collab) {
      // 방 도우미: refused values / tools the room did not choose, one call at a time, only as often as
      // count allows in this process (= one turn)
      if (collab.error || !collab.tools.includes(name) || depth >= 1) return toolText(id, `${mark}${COLLAB_TEXT.notAllowed}`, true)
      if (name === 'ask_antigravity' && !agyOn()) return toolText(id, `${mark}${AGY_OFF_TEXT}`, true)
      if (running.size >= 1) return toolText(id, `${mark}${COLLAB_TEXT.busy}`, true)
      const stop = count.no(name, collab.max)
      if (stop) return toolText(id, `${mark}${stop}`, true)
    } else if (!names(opts).includes(name)) {
      if (name === 'ask_antigravity' && depth < 1) return toolText(id, AGY_OFF_TEXT, true)
      return toolText(id, depth >= 1 ? '도우미 안에서는 다른 도우미를 부를 수 없어요. (nested helper calls are not allowed)' : `unknown tool ${String(name).slice(0, 40)}`, true)
    }
    if (running.size >= MAX_RUNNING) return toolText(id, '도우미가 이미 실행 중이에요. 끝난 뒤 다시 해 주세요. (too many helper runs at once)', true)
    const input = checkInput(params.arguments, opts, collab ? collab.cwd : fallbackCwd(), name === 'ask_antigravity' ? AGY_MAX_PROMPT : 0)
    if (input.error) return toolText(id, `${mark}${input.error}`, true)
    let note = ''
    // the place is taken before anything is waited for: another request finds it taken, and a cancel or the end finds this one
    const slot = { cancelled: false, cancel: () => (slot.cancelled = true) }
    input.slot = slot
    if (collab) {
      const cwd = collabCwd(collab.cwd, input.cwd)
      if (!cwd) return toolText(id, `${mark}${COLLAB_TEXT.outside}`, true)
      input.cwd = cwd
      // the room as it is NOW (helpers, permission, other rooms in the same folder): read for every call
      let folder = ''
      try {
        folder = fs.realpathSync.native(collab.cwd)
      } catch {
        return toolText(id, `${mark}${COLLAB_TEXT.notAllowed}`, true)
      }
      const helperName = Object.keys(HELPER_TOOL).find((h) => HELPER_TOOL[h] === name)
      let file = readJson('rooms.live.json')
      let live = liveCheck(file, collab, helperName, folder)
      if (!live.ok) return toolText(id, `${mark}${COLLAB_TEXT.notAllowed}`, true)
      // 'busy' is asked about as well: when that other room is changing Unity, the reason is Unity
      if (live.edit || live.why === 'busy') {
        const busy = !live.edit
        running.set(id, slot)
        const got = await askGuard(file.guard, { room: collab.room, run: collab.run, helper: helperName }, slot)
        const no = got.why === 'ended' ? COLLAB_TEXT.notAllowed : ['unity', 'path', 'offline', 'cancelled'].includes(got.why) ? COLLAB_TEXT[got.why] : ''
        if (no) {
          running.delete(id)
          return toolText(id, `${mark}${no}`, true)
        }
        // the room as it is after that wait. The answer only ever takes away: 'busy' / 'permission' = read-only
        refresh()
        file = readJson('rooms.live.json')
        live = collab.error || !collab.tools.includes(name) ? { ok: false } : liveCheck(file, collab, helperName, folder)
        if (got.why && live.ok && live.edit) live = { ok: true, edit: false, why: got.why }
        // that other room may be done by now: what was read-only at first stays so
        if (busy && live.ok && live.edit) live = { ok: true, edit: false, why: 'busy' }
        if (got.hold && !live.edit) got.hold.free()
        else input.hold = got.hold
        if (!live.ok) {
          running.delete(id)
          return toolText(id, `${mark}${COLLAB_TEXT.notAllowed}`, true)
        }
      }
      opts = { ...opts, allowEdits: live.edit }
      note = live.why ? COLLAB_TEXT.readOnly[live.why] || '' : ''
      count.begin()
    }
    running.set(id, slot) // before the first await
    const startedAt = Date.now()
    let ended = false
    try {
      let [text, isError, login] =
        name === 'ask_codex'
          ? await askCodex(input, opts)
          : name === 'ask_claude'
            ? await askClaude(input, opts)
            : name === 'ask_antigravity'
              ? await askAgy(input, opts)
              : ['이 도우미는 쓸 수 없어요. (not available)', true]
      if (!isError && !String(text).trim()) {
        // a room's AI must not take an empty answer for one (nor the app for a review)
        if (collab) [text, isError] = [`${COLLAB_TEXT.empty(opts.allowEdits && name !== 'ask_antigravity')}${note ? `\n${note}` : ''}`, true]
        else text = '(빈 답변)'
      }
      if (input.hold) {
        if (!input.hold.started) input.hold.free()
        await input.hold.settled(2000) // so that a Unity change right after this answer finds the project free
      }
      if (collab) count.end(name, !isError)
      ended = true
      // the sign-in mark only at the end of a real lost sign-in (AI Hub main reads nothing else)
      toolText(id, isError ? `${mark}${login ? text : withoutLoginMark(text)}` : note ? `${note}\n\n${text}` : text, isError, {
        ok: !isError,
        login: !!isError && !!login,
        startedAt
      }, collab && !collab.error && !isError ? COLLAB_TEXT.left(count.left(collab.max)) : '')
    } catch {
      if (collab && !ended) count.end(name, false)
      toolText(id, `${mark}도우미를 실행하지 못했어요. (internal error)`, true)
    } finally {
      if (input.hold && !input.hold.started) input.hold.free()
      running.delete(id)
    }
  }

  function onMessage(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return
    const { id, method, params } = msg
    const isRequest = id !== undefined && id !== null
    switch (method) {
      case 'initialize':
        return reply(id, {
          protocolVersion: (params && typeof params.protocolVersion === 'string' && params.protocolVersion) || '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: VERSION }
        })
      case 'ping':
        return isRequest && reply(id, {})
      case 'tools/list':
        refresh()
        return reply(id, { tools: toolDefs(names(), options(), collab && !collab.error ? collab.max : 0) })
      case 'tools/call':
        return void callTool(id, params || {})
      case 'notifications/cancelled': {
        const c = params && running.get(params.requestId)
        if (c) c.cancel()
        return
      }
      default:
        if (isRequest && !String(method || '').startsWith('notifications/')) replyError(id, -32601, 'Method not found')
    }
  }

  let buf = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    buf += chunk
    if (buf.length > 8 * 1024 * 1024) buf = '' // never grow without bound
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      if (!line) continue
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
        continue
      }
      try {
        onMessage(msg)
      } catch {
        if (msg && msg.id !== undefined) replyError(msg.id, -32603, 'Internal error')
      }
    }
  })
  const shutdown = () => {
    for (const c of running.values()) c.cancel()
    setTimeout(() => process.exit(0), 3500).unref()
  }
  process.stdin.on('end', shutdown)
  process.stdin.on('close', shutdown)
  // Antigravity side outside an app run: no tools, nothing to say (a terminal agy starts this too)
  if (!dataDir && !agySide) process.stderr.write('aihub-agents: --data folder missing\n')
}

module.exports = {
  COLLAB_MAX_DEFAULT,
  COLLAB_FAILS_MAX,
  collabCount,
  parseArgs,
  depthOf,
  toolNames,
  mergeOptions,
  checkInput,
  checkAgySpawn,
  cut,
  claudeArgs,
  codexArgs,
  agyArgs,
  assertAgyHelperFlags,
  roomVideos,
  withVideoHowTo,
  assertSafe,
  parseClaudeJson,
  parseAgyStream,
  codexReserved,
  childEnv,
  collabOf,
  agyCollabBase,
  agyCollabFrom,
  collabCwd,
  liveCheck,
  askGuard,
  LIVE_VERSION,
  LIVE_MAX_AGE_MS,
  sameFolder,
  foldersOverlap,
  failMark,
  HELPER_TOOL,
  claudeFailKind,
  isLoginError,
  isLimitText,
  loginFailure,
  codexJsonEvents,
  HELPER_META_KEY,
  authWordsOf,
  codexErrorLines,
  withoutLoginMark,
  loginText,
  LOGIN_MARK,
  COLLAB_ENV_STRIP,
  COLLAB_FAIL_MARK,
  COLLAB_TEXT,
  userSetsWinSandbox,
  winSandboxArgs,
  winReadOnlyHint,
  withLead,
  WIN_HINT_DEFAULT
}

if (require.main === module) main()
