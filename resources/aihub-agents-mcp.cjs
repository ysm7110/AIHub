// [cc/subagents] AI Hub "서로 도우미로 쓰기" MCP server (stdio, newline-delimited JSON-RPC 2.0).
// Registered by AI Hub (src/main/claudeCode/subagents.ts) as "aihub-agents" in the user's Claude Code / Codex config:
//   <AI Hub.exe | electron.exe>  <this file>  --for claude|codex  --data <AI Hub data folder>
//   env ELECTRON_RUN_AS_NODE=1 (the app's own exe runs this file as plain Node; works in the installed app too)
// Tools: --for claude -> ask_codex / --for codex -> ask_claude (never itself). Antigravity is not offered.
// Safety:
//  - children are spawned with shell:false and an argument array; prompts go through stdin (claude / codex)
//  - executable paths come only from <data>/subagents.runtime.json, written by AI Hub main (the model can't pick one)
//  - read-only by default: codex --sandbox read-only, claude --permission-mode default + edit/shell tools disallowed,
//    agy without --mode accept-edits. allowEdits (subagents.json) widens to workspace-write / acceptEdits / accept-edits.
//    No bypass / dangerous flag is ever used.
//  - recursion: AIHUB_SUBAGENT_DEPTH >= 1 -> no tools. Children get depth+1, claude runs with --strict-mcp-config
//    (no MCP at all), codex with mcp_servers.aihub-agents.enabled=false when that entry exists.
//  - Antigravity: only when AI Hub Settings antigravity.enabled === true (read live from <data>/settings.json)
//  - nothing is logged: stdout carries only JSON-RPC, stderr only short fixed messages (never prompts / answers)
'use strict'
const { spawn, execFile } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')

const SERVER_NAME = 'aihub-agents'
const VERSION = '1.0.0'
const AGY_MAX_PROMPT = 24000 // agy takes the prompt as an argument: Windows command lines are limited
const MAX_RUNNING = 2
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/
const AGY_OFF_TEXT =
  'Antigravity 가 꺼져 있어요. AI Hub 설정에서 Antigravity 를 켜야 해요. (Antigravity is turned off in AI Hub Settings; ask the user to turn it on there.)'

const DEFAULTS = {
  allowEdits: false,
  timeoutMin: 10,
  maxAnswerChars: 20000,
  maxPromptChars: 20000,
  claudeModel: '',
  codexModel: '',
  antigravityModel: '',
  /** what the user wants each helper for (free text, '' = general helper). Shown to the caller in the tool
   *  description and given to the helper as its role. */
  claudeRole: '',
  codexRole: ''
}
const MAX_ROLE = 1000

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

/** Tools this side gets. Never the caller itself; none at all inside a helper run. */
function toolNames(side, depth) {
  if (depth >= 1) return []
  // Antigravity is not offered as a helper (Google terms: another program driving agy). askAgy stays unreachable.
  if (side === 'claude') return ['ask_codex']
  if (side === 'codex') return ['ask_claude']
  return []
}

const clampInt = (v, lo, hi, dflt) => (Number.isInteger(v) && v >= lo && v <= hi ? v : dflt)

/** defaults <- runtime defaults (config/subagents.default.json) <- user file (subagents.json); every field checked */
function mergeOptions(...layers) {
  const o = { ...DEFAULTS }
  for (const l of layers) {
    if (!l || typeof l !== 'object') continue
    if (typeof l.allowEdits === 'boolean') o.allowEdits = l.allowEdits
    o.timeoutMin = clampInt(l.timeoutMin, 1, 60, o.timeoutMin)
    o.maxAnswerChars = clampInt(l.maxAnswerChars, 1000, 200000, o.maxAnswerChars)
    o.maxPromptChars = clampInt(l.maxPromptChars, 100, 100000, o.maxPromptChars)
    for (const k of ['claudeModel', 'codexModel', 'antigravityModel']) {
      if (l[k] === '') o[k] = ''
      else if (typeof l[k] === 'string' && MODEL_RE.test(l[k])) o[k] = l[k]
    }
    for (const k of ['claudeRole', 'codexRole']) {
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

/** Argument arrays (no prompt inside for claude / codex: it goes through stdin). */
function claudeArgs(opts) {
  const a = ['-p', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config']
  if (opts.allowEdits) a.push('--permission-mode', 'acceptEdits')
  else {
    a.push('--permission-mode', 'default')
    a.push('--disallowedTools', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell')
  }
  if (opts.claudeModel) a.push('--model', opts.claudeModel)
  return a
}

function codexArgs(opts, cwd, lastFile, hasSelfEntry) {
  const a = ['exec', '--sandbox', opts.allowEdits ? 'workspace-write' : 'read-only']
  a.push('-c', 'approval_policy="never"', '--skip-git-repo-check', '--ephemeral', '--color', 'never')
  if (hasSelfEntry) a.push('-c', `mcp_servers.${SERVER_NAME}.enabled=false`)
  if (opts.codexModel) a.push('-m', opts.codexModel)
  a.push('-C', cwd, '-o', lastFile, '-')
  return a
}

function agyArgs(opts, prompt) {
  const a = ['-p', prompt, '--output-format', 'stream-json']
  if (opts.antigravityModel) a.push('--model', opts.antigravityModel)
  if (opts.allowEdits) a.push('--mode', 'accept-edits')
  return a
}

/** Every flag (not the prompt) must stay away from permission skipping. */
function assertSafe(args, promptIndex) {
  args.forEach((x, i) => {
    if (i === promptIndex) return
    if (/danger|bypass|skip[-_]?permission|yolo|full[-_]?access|approve-for-me/i.test(x)) throw new Error('blocked flag')
  })
}

function parseClaudeJson(stdout) {
  const t = String(stdout || '').trim()
  const start = t.indexOf('{')
  if (start < 0) return null
  try {
    const j = JSON.parse(t.slice(start))
    if (!j || typeof j !== 'object') return null
    return { ok: j.is_error !== true && j.subtype !== 'error', text: typeof j.result === 'string' ? j.result : '' }
  } catch {
    return null
  }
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

/** ~/.codex/config.toml has an [mcp_servers.aihub-agents] table */
function codexHasSelf(toml) {
  return /^\s*\[\s*mcp_servers\s*\.\s*"?aihub-agents"?\s*\]/m.test(String(toml || ''))
}

function childEnv(env, depth) {
  const e = { ...env }
  for (const k of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT', 'ELECTRON_RUN_AS_NODE']) delete e[k]
  e.AIHUB_SUBAGENT_DEPTH = String(depth + 1)
  e.NO_COLOR = '1'
  return e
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

function toolDefs(names, opts) {
  const mode = opts.allowEdits ? 'It may edit files in the folder.' : 'Read-only: it cannot change files or run commands that modify anything.'
  const desc = {
    ask_codex: `Ask OpenAI Codex CLI (a separate coding agent) to do a task or answer a question, and get its final answer. ${mode} Takes up to ${opts.timeoutMin} min.`,
    ask_claude: `Ask Anthropic Claude Code CLI (a separate coding agent) to do a task or answer a question, and get its final answer. ${mode} Takes up to ${opts.timeoutMin} min.`,
    ask_antigravity: `Ask Google Antigravity CLI (Gemini coding agent) to do a task or answer a question, and get its final answer. ${mode} Only works when the user enabled Antigravity in AI Hub. Takes up to ${opts.timeoutMin} min.`
  }
  const role = { ask_codex: opts.codexRole, ask_claude: opts.claudeRole }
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
  const dataDir = cli.data && path.isAbsolute(cli.data) ? cli.data : ''
  const names = toolNames(cli.for, depth)
  const running = new Map() // request id -> cancel()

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
  const options = () => {
    const rt = runtime()
    return mergeOptions(rt.defaults, readJson('subagents.json'))
  }
  const agyOn = () => {
    const s = readJson('settings.json')
    return !!(s && s.antigravity && s.antigravity.enabled === true)
  }

  const write = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`)
  const reply = (id, result) => write({ jsonrpc: '2.0', id, result })
  const replyError = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } })
  const toolText = (id, text, isError) => reply(id, { content: [{ type: 'text', text }], isError: !!isError })

  /** Run one child; resolves { code, stdout, stderr, timedOut, cancelled }. */
  function runChild(id, command, args, { cwd, stdin, timeoutMs }) {
    return new Promise((resolve) => {
      let stdout = ''
      let stderr = ''
      let timedOut = false
      let cancelled = false
      let settled = false
      let child
      const finish = (code) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        running.delete(id)
        resolve({ code, stdout, stderr, timedOut, cancelled })
      }
      try {
        child = spawn(command, args, {
          cwd,
          env: childEnv(process.env, depth),
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe']
        })
      } catch {
        resolve({ code: -1, stdout: '', stderr: 'could not start the program', timedOut: false, cancelled: false })
        return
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
      running.set(id, () => {
        cancelled = true
        kill()
      })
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
    if (r.cancelled) return `${name} 실행을 취소했어요. (cancelled)`
    if (r.timedOut) return `${name} 가 ${opts.timeoutMin}분 안에 끝나지 않아 멈췄어요. (timed out; split the task into smaller parts)`
    const why = tail(r.stderr || r.stdout, 600)
    return `${name} 실행이 실패했어요. (failed${r.code !== null && r.code !== undefined ? `, exit ${r.code}` : ''})${why ? `\n${why}` : ''}`
  }

  async function askClaude(id, input, opts) {
    const exe = checkExe(runtime().claudeExe)
    if (!exe) return ['Claude Code(claude.exe)를 찾지 못했어요. AI Hub 에서 연결을 다시 해 주세요. (claude.exe not found)', true]
    const args = claudeArgs(opts)
    assertSafe(args, -1)
    const r = await runChild(id, exe, args, { cwd: input.cwd, stdin: withRole(input.prompt, opts.claudeRole), timeoutMs: opts.timeoutMin * 60000 })
    const j = parseClaudeJson(r.stdout)
    if (j && j.ok && !r.timedOut && !r.cancelled) return [cut(j.text, opts.maxAnswerChars) || '(빈 답변)', false]
    if (j && !j.ok && j.text) return [`Claude Code 오류: ${tail(j.text, 600)}`, true]
    return [failText('Claude Code', r, opts), true]
  }

  async function askCodex(id, input, opts) {
    const exe = checkExe(runtime().codexExe)
    if (!exe) return ['Codex(codex.exe)를 찾지 못했어요. AI Hub 에서 연결을 다시 해 주세요. (codex.exe not found)', true]
    const home = process.env.CODEX_HOME && path.isAbsolute(process.env.CODEX_HOME) ? process.env.CODEX_HOME : path.join(os.homedir(), '.codex')
    let toml = ''
    try {
      toml = fs.readFileSync(path.join(home, 'config.toml'), 'utf8')
    } catch {
      /* no config */
    }
    const lastFile = path.join(os.tmpdir(), `aihub-codex-${crypto.randomBytes(8).toString('hex')}.txt`)
    const args = codexArgs(opts, input.cwd, lastFile, codexHasSelf(toml))
    assertSafe(args, -1)
    try {
      const r = await runChild(id, exe, args, { cwd: input.cwd, stdin: withRole(input.prompt, opts.codexRole), timeoutMs: opts.timeoutMin * 60000 })
      let last = ''
      try {
        last = fs.readFileSync(lastFile, 'utf8')
      } catch {
        /* not written */
      }
      if (r.code === 0 && !r.timedOut && !r.cancelled) return [cut(last || r.stdout, opts.maxAnswerChars) || '(빈 답변)', false]
      return [failText('Codex', r, opts), true]
    } finally {
      fs.rm(lastFile, { force: true }, () => {})
    }
  }

  async function askAgy(id, input, opts) {
    if (!agyOn()) return [AGY_OFF_TEXT, true]
    const sp = checkAgySpawn(runtime().agy)
    if (!sp) {
      return ['Antigravity(agy)를 찾지 못했어요. AI Hub 의 MCP 화면을 한 번 열면 경로를 다시 찾아요. (agy not found)', true]
    }
    const flags = agyArgs(opts, input.prompt)
    assertSafe(flags, 1)
    if (!agyOn()) return [AGY_OFF_TEXT, true] // checked again right before the spawn
    const r = await runChild(id, sp.command, [...sp.prefix, ...flags], { cwd: input.cwd, stdin: '', timeoutMs: opts.timeoutMin * 60000 })
    const j = parseAgyStream(r.stdout)
    if (j && j.ok && !r.timedOut && !r.cancelled) return [cut(j.text, opts.maxAnswerChars) || '(빈 답변)', false]
    if (j && !j.ok) {
      const t = /authentication required/i.test(j.text) ? 'Antigravity 로그인이 필요해요. 터미널에서 agy 를 한 번 실행해 로그인해 주세요.' : j.text
      return [`Antigravity 오류: ${tail(t, 600)}`, true]
    }
    return [failText('Antigravity', r, opts), true]
  }

  async function callTool(id, params) {
    const name = params && params.name
    if (!names.includes(name)) {
      return toolText(id, depth >= 1 ? '도우미 안에서는 다른 도우미를 부를 수 없어요. (nested helper calls are not allowed)' : `unknown tool ${String(name).slice(0, 40)}`, true)
    }
    if (running.size >= MAX_RUNNING) return toolText(id, '도우미가 이미 실행 중이에요. 끝난 뒤 다시 해 주세요. (too many helper runs at once)', true)
    const opts = options()
    const input = checkInput(params.arguments, opts, fallbackCwd(), name === 'ask_antigravity' ? AGY_MAX_PROMPT : 0)
    if (input.error) return toolText(id, input.error, true)
    running.set(id, () => {}) // reserve before the first await
    try {
      const [text, isError] =
        name === 'ask_codex'
          ? await askCodex(id, input, opts)
          : name === 'ask_claude'
            ? await askClaude(id, input, opts)
            : ['이 도우미는 쓸 수 없어요. (not available)', true]
      toolText(id, text, isError)
    } catch {
      toolText(id, '도우미를 실행하지 못했어요. (internal error)', true)
    } finally {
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
        return reply(id, { tools: toolDefs(names, options()) })
      case 'tools/call':
        return void callTool(id, params || {})
      case 'notifications/cancelled': {
        const c = params && running.get(params.requestId)
        if (c) c()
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
    for (const c of running.values()) c()
    setTimeout(() => process.exit(0), 3500).unref()
  }
  process.stdin.on('end', shutdown)
  process.stdin.on('close', shutdown)
  if (!dataDir) process.stderr.write('aihub-agents: --data folder missing\n')
}

module.exports = {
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
  assertSafe,
  parseClaudeJson,
  parseAgyStream,
  codexHasSelf,
  childEnv
}

if (require.main === module) main()
