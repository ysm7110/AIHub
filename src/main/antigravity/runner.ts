// [cc/antigravity] One Antigravity CLI turn for an Antigravity room:
//   agy -p <prompt> --output-format stream-json [--conversation <id>] [--model <slug>]
//       (--mode accept-edits | --settings {"agentMode":""})
//       [--add-dir <folder of an attachment>]... [--add-dir <the room's sent videos>]
// spawned with shell:false, an argument array and cwd = the room's work folder (agy has no cwd flag).
// stdout is NDJSON ({"event": "init" | "step_update" | "result", ...}); it is mapped into the shared CcMessage /
// CcLogEntry shapes (see ../claudeCode/runCore.ts). Headless agy has no approval prompts: actions that need
// approval are soft-denied (stderr notice, exit 0). --dangerously-skip-permissions is never used.
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { dirname, isAbsolute, relative } from 'node:path'
import { createInterface } from 'node:readline'
import { AGY_OFF_MSG, type CcRoom } from '../../shared/ipc'
import { pathPrompt, type PreparedAttachments } from '../claudeCode/attachments'
import { sentVideoDir } from '../claudeCode/videoStore'
import { prepareHelpers } from '../claudeCode/roomHelpers'
import type { Helper } from '../codex/collabCore'
import * as rooms from '../claudeCode/rooms'
import {
  closeThink,
  emitRoom,
  endRun,
  flushDelta,
  gotModel,
  logAdd,
  logEnd,
  startRefused,
  persist,
  pushDelta,
  send,
  sendLog,
  startTarget,
  type Run
} from '../claudeCode/runCore'
import { agyAllowed, type AgySpawn } from './exe'
import { loginLost, loginLostText } from '../claudeCode/runAuth'

/** Windows command lines are limited to 32767 chars; leave room for the exe path and flags. */
export const AGY_MAX_PROMPT = 24_000
const MAX_ADD_DIRS = 10
const MAX_NOTICES = 30
/** conversation ids we pass back with --conversation (never something that looks like a flag) */
const CONV_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/

// ---------- safety guard ----------

import { agyRoomSettings, assertSafeAgyFlags, AGY_READ_ONLY_SETTINGS } from './flagsCore'
import { agyChildEnv } from './roomServerCore'
export { assertSafeAgyFlags, AGY_READ_ONLY_SETTINGS }

/** AI Hub's CLAUDECODE leftovers and every AIHUB_COLLAB_* removed; a run with helpers gets only its room id, run id
 *  and data folder (the helper server checks each call against rooms.live.json). */
function childEnv(collab: { room: string; run: string; data: string } | null): NodeJS.ProcessEnv {
  return agyChildEnv(process.env, collab) as NodeJS.ProcessEnv
}

/** Stop: kill the whole process tree on Windows (agy may start helpers / tool processes). */
function killTree(cp: ChildProcess): void {
  if (cp.exitCode !== null || cp.signalCode !== null || !cp.pid) return
  if (process.platform === 'win32') {
    execFile('taskkill.exe', ['/pid', String(cp.pid), '/T', '/F'], { windowsHide: true, timeout: 10_000 }, (err) => {
      if (err) cp.kill()
    })
  } else cp.kill('SIGTERM')
}

// ---------- event mapping ----------

const oneLine = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : JSON.stringify(v))

/** Short target for a tool call from its parameters (file path, command, query, ...). */
function toolTarget(params: unknown): string | undefined {
  if (!params || typeof params !== 'object') return typeof params === 'string' ? oneLine(params, 120) : undefined
  const o = params as Record<string, unknown>
  // call_mcp_tool: "server.tool" (the 작업실 knows a 방 도우미 call by it, ../claudeCode/workroomCore.ts helperOf)
  if (typeof o.ServerName === 'string' && typeof o.ToolName === 'string') return oneLine(`${o.ServerName}.${o.ToolName}`, 120)
  for (const k of ['command', 'CommandLine', 'path', 'file_path', 'AbsolutePath', 'TargetFile', 'query', 'Query', 'url', 'pattern']) {
    if (typeof o[k] === 'string' && o[k]) return oneLine(o[k] as string, 120)
  }
  const first = Object.values(o).find((v) => typeof v === 'string' && v)
  return typeof first === 'string' ? oneLine(first, 120) : undefined
}

interface AgyState {
  /** step_index -> accumulated agent_response text */
  texts: Map<number, string>
  /** agent_response text persisted this turn */
  persisted: boolean
  notices: number
  convId: string | null
}

function saveConversation(run: Run, id: unknown, st: AgyState): void {
  if (typeof id !== 'string' || !CONV_RE.test(id)) return
  st.convId = id
  try {
    if (rooms.getRoom(run.roomId)?.sessionId !== id) {
      rooms.setSessionId(run.roomId, id)
      emitRoom(run.roomId)
    }
  } catch {
    /* room deleted */
  }
}

function fail(run: Run, message: string): void {
  run.sawResult = true
  run.ok = false
  if (run.error) return
  const error = run.stopping ? '중지했어요.' : message.slice(0, 2000) || '알 수 없는 오류'
  run.error = error
  run.failedAt = run.failedAt ?? Date.now()
  persist(run.roomId, run.stopping ? 'system' : 'error', run.stopping ? error : `Antigravity 오류: ${error}`)
  send({ roomId: run.roomId, type: 'result', ok: false, error })
}

function finishText(run: Run, st: AgyState, idx: number): void {
  const t = st.texts.get(idx)
  st.texts.delete(idx)
  flushDelta(run)
  run.live = ''
  if (t?.trim()) {
    persist(run.roomId, 'assistant', t)
    st.persisted = true
  }
}

function onStep(run: Run, st: AgyState, s: Record<string, unknown>): void {
  const idx = typeof s.step_index === 'number' ? s.step_index : -1
  const done = s.state === 'DONE'
  const key = `step:${idx}`
  switch (s.step_type) {
    case 'agent_response': {
      let e = run.toolEntries.get(key) ?? null
      if (!e) {
        closeThink(run)
        e = logAdd(run, 'write', { status: 'running' })
        if (e) run.toolEntries.set(key, e)
      }
      if (typeof s.text_delta === 'string' && s.text_delta) {
        st.texts.set(idx, (st.texts.get(idx) ?? '') + s.text_delta)
        pushDelta(run, s.text_delta)
      }
      if (done) {
        logEnd(run, e, 'ok')
        finishText(run, st, idx)
      }
      return
    }
    case 'tool': {
      const info = (s.tool_info && typeof s.tool_info === 'object' ? s.tool_info : {}) as Record<string, unknown>
      const name = oneLine(str(s.tool_name) || str(info.name) || 'tool', 60)
      let e = run.toolEntries.get(key) ?? null
      if (!e) {
        closeThink(run)
        e = logAdd(run, 'tool', { tool: name, target: toolTarget(info.parameters), status: 'running' })
        if (e) run.toolEntries.set(key, e)
      } else if (!e.target && info.parameters !== undefined) {
        e.target = toolTarget(info.parameters)
        sendLog(run, e)
      }
      if (!done) return
      const err = info.error && typeof info.error === 'object' ? (info.error as Record<string, unknown>) : null
      const out = str(info.output).trim()
      const result = err
        ? [str(err.type), str(err.message)].filter(Boolean).join(': ')
        : out.length > 600
          ? `…${out.slice(-600)}`
          : out
      logEnd(run, e, err ? 'error' : 'ok', { result: result || undefined })
      return
    }
    case 'checkpoint': {
      // context checkpoint (similar to Claude's compaction): shown as one step
      let e = run.toolEntries.get(key) ?? null
      if (!e) {
        e = logAdd(run, 'compact', { status: 'running' })
        if (e) run.toolEntries.set(key, e)
      }
      if (done) logEnd(run, e, 'ok')
      return
    }
    default:
      // user_input: our own prompt echoed back
      return
  }
}

function onResult(run: Run, st: AgyState, r: Record<string, unknown>): void {
  flushDelta(run)
  saveConversation(run, r.conversation_id, st)
  // streamed text of steps that never reported DONE
  for (const idx of [...st.texts.keys()]) finishText(run, st, idx)
  const status = str(r.status)
  const u = (r.usage && typeof r.usage === 'object' ? r.usage : {}) as Record<string, unknown>
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  if (Object.keys(u).length) {
    run.tokensIn = num(u.input_tokens) + num(u.cache_read_tokens)
    run.tokensOut = num(u.output_tokens) + num(u.thinking_tokens)
  }
  if (status === 'SUCCESS') {
    run.sawResult = true
    run.ok = true
    const response = str(r.response)
    if (!st.persisted && response.trim()) {
      run.live = ''
      persist(run.roomId, 'assistant', response)
      st.persisted = true
    }
    send({ roomId: run.roomId, type: 'result', ok: true })
    return
  }
  if ((status === 'CANCELED' || status === 'INTERRUPTED') && run.stopping) return fail(run, '')
  const err = r.error
  const msg =
    (err && typeof err === 'object' ? str((err as Record<string, unknown>).message) || str(err) : str(err)) ||
    (status === 'WAITING' ? '승인이 필요한 작업에서 멈췄어요. (앱에서는 승인할 수 없어 자동으로 거절돼요)' : '') ||
    `실행이 ${status || '알 수 없는 상태'}(으)로 끝났어요.`
  // a lost sign-in: the result's error and agy's error output (never the answer: it is in the JSON lines, not there)
  if (loginLost('antigravity', [msg, run.stderr])) run.loginLost = true
  fail(run, run.loginLost ? loginLostText() : msg)
}

function onLine(run: Run, st: AgyState, line: string): void {
  const t = line.trim()
  if (!t) return
  let ev: Record<string, unknown>
  try {
    ev = JSON.parse(t) as Record<string, unknown>
  } catch {
    run.stderr = `${run.stderr}${t}\n`.slice(-4000) // non-JSON stdout: keep for error messages
    return
  }
  if (!ev || typeof ev !== 'object') return
  switch (ev.event) {
    case 'init': {
      run.gotInit = true
      saveConversation(run, ev.conversation_id, st)
      const init = (ev.init && typeof ev.init === 'object' ? ev.init : {}) as Record<string, unknown>
      if (typeof init.model === 'string' && init.model) gotModel(run, init.model)
      else {
        const start = run.log[0]
        if (start?.kind === 'start') logEnd(run, start, 'ok', { target: startTarget(run, run.model) })
      }
      return
    }
    case 'step_update': {
      const s = ev.step_update
      if (!s || typeof s !== 'object') return
      run.gotInit = true
      const su = s as Record<string, unknown>
      if (!st.convId) saveConversation(run, su.conversation_id, st)
      return onStep(run, st, su)
    }
    case 'result': {
      const r = ev.result
      if (r && typeof r === 'object') onResult(run, st, r as Record<string, unknown>)
      return
    }
    default:
      return
  }
}

/** stderr: diagnostics (kept for error messages) + permission soft-deny notices (shown in the run log). */
function onStderr(run: Run, st: AgyState, chunk: string): void {
  run.stderr = `${run.stderr}${chunk}`.slice(-4000)
  for (const line of chunk.split(/\r?\n/)) {
    const t = line.trim()
    if (!t || st.notices >= MAX_NOTICES) continue
    if (!/denied|deny|not (?:allowed|permitted)|permission|approval/i.test(t)) continue
    st.notices++
    closeThink(run)
    const e = logAdd(run, 'tool', { tool: 'notice', target: oneLine(t, 120), status: 'running' })
    logEnd(run, e, 'error', { result: t.slice(0, 600) })
  }
}

// ---------- run ----------

/** Folders the attachments live in that agy can't see from the work folder (opened with --add-dir). */
function addDirs(cwd: string, att: PreparedAttachments | null): string[] {
  const out: string[] = []
  for (const f of att?.files ?? []) {
    const d = dirname(f.path)
    const rel = relative(cwd, d)
    const inside = rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
    if (inside || out.some((x) => x.toLowerCase() === d.toLowerCase())) continue
    out.push(d)
    if (out.length >= MAX_ADD_DIRS) break
  }
  return out
}

/** Prompt + flags for one turn (exported for the length check before the user message is saved). helpers = the
 *  room helpers this run really gets (../claudeCode/roomHelpers.ts prepareHelpers): their exact allow rules only.
 *  videoDir = the checked folder of the videos this room sent (../claudeCode/videoStore.ts sentVideoDir). */
export function agyArgs(
  room: CcRoom,
  text: string,
  att: PreparedAttachments | null,
  helpers: readonly Helper[] = [],
  videoDir: string | null = null
): { prompt: string; flags: string[] } {
  let prompt = pathPrompt(text, att)
  // `-p -foo` could be parsed as a flag: a leading space keeps it a value
  if (prompt.startsWith('-')) prompt = ` ${prompt}`
  const flags = ['--output-format', 'stream-json']
  if (room.sessionId && CONV_RE.test(room.sessionId)) flags.push('--conversation', room.sessionId)
  if (room.modelSlug) flags.push('--model', room.modelSlug)
  // agy --effort low|medium|high|xhigh|max ('minimal' is Codex-only and never stored for agy rooms)
  if (room.effort !== 'default' && room.effort !== 'minimal' && room.effort !== 'ultra') flags.push('--effort', room.effort)
  // always pin the mode (never agy's auto default): accept-edits for "edit" rooms, otherwise read-only
  // (agentMode "" alone still let headless agy write files — see flagsCore.ts). Helpers: allow rules in --settings.
  const edit = room.permission === 'edit'
  if (edit) flags.push('--mode', 'accept-edits')
  const settings = agyRoomSettings(edit ? 'edit' : 'read', helpers)
  if (settings) flags.push('--settings', settings)
  for (const d of addDirs(room.cwd, att)) flags.push('--add-dir', d)
  if (videoDir) flags.push('--add-dir', videoDir)
  return { prompt, flags }
}

export async function driveAgy(
  run: Run,
  room: CcRoom,
  exe: AgySpawn,
  text: string,
  att: PreparedAttachments | null = null
): Promise<void> {
  const st: AgyState = { texts: new Map(), persisted: false, notices: 0, convId: null }
  let cp: ChildProcess | null = null
  try {
    // 방 도우미: only a run a person sent in the room's own chat, only when everything is certain (else none)
    const h = await prepareHelpers(run, room).catch(() => undefined)
    // also without a new video: "다시 봐줘" means the last one sent here
    const videoDir = sentVideoDir(run.roomId) || null
    const { prompt, flags } = agyArgs(room, text, att, h?.helpers ?? [], videoDir)
    assertSafeAgyFlags(flags, videoDir)
    // last line of defence: never start agy while Antigravity is off (or the run was stopped meanwhile)
    if (run.stopping) throw new Error('중지했어요.')
    if (!agyAllowed()) throw new Error(AGY_OFF_MSG)
    if (startRefused(run)) throw new Error('중지했어요.')
    run.cliRan = true
    cp = spawn(exe.command, [...exe.prefix, '-p', prompt, ...flags], {
      cwd: room.cwd,
      env: childEnv(h ? { room: run.roomId, run: run.runId, data: h.paths.data } : null),
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const child = cp
    const onAbort = (): void => killTree(child)
    if (run.abort.signal.aborted) onAbort()
    else run.abort.signal.addEventListener('abort', onAbort, { once: true })

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (d: string) => onStderr(run, st, d))
    const rl = createInterface({ input: child.stdout!, crlfDelay: Infinity })
    rl.on('line', (line) => onLine(run, st, line))

    const exit = await new Promise<{ code: number | null; error?: Error }>((resolve) => {
      let spawnError: Error | undefined
      child.once('error', (e) => {
        spawnError = e
        // 'close' may not follow a failed spawn
        if (child.pid === undefined) resolve({ code: null, error: e })
      })
      child.once('close', (code) => resolve({ code, error: spawnError }))
    })
    run.abort.signal.removeEventListener('abort', onAbort)
    flushDelta(run)

    if (exit.error && !run.stopping) throw exit.error
    if (run.stopping) {
      if (!run.sawResult) persist(run.roomId, 'system', '중지했어요.')
      return
    }
    if (!run.sawResult) {
      const tail = run.stderr.trim().split(/\r?\n/).filter(Boolean).slice(-4).join('\n')
      if (loginLost('antigravity', run.stderr)) {
        run.loginLost = true
        fail(run, loginLostText())
      }
      else if (exit.code !== 0) fail(run, `agy 가 종료 코드 ${exit.code} 로 끝났어요.${tail ? `\n${tail}` : ''}`)
      else fail(run, `답변 없이 끝났어요.${tail ? `\n${tail}` : ''}`)
    }
  } catch (e) {
    flushDelta(run)
    if (run.stopping) {
      if (!run.sawResult) persist(run.roomId, 'system', '중지했어요.')
    } else if (!run.error) {
      const raw = (e as Error)?.message || String(e)
      if (loginLost('antigravity', [raw, run.stderr])) run.loginLost = true
      const msg = run.loginLost ? loginLostText() : raw.slice(0, 2000)
      run.ok = false
      run.error = msg
      run.failedAt = run.failedAt ?? Date.now()
      persist(run.roomId, 'error', `Antigravity 실행 오류: ${msg}`)
      send({ roomId: run.roomId, type: 'result', ok: false, error: msg })
    }
  } finally {
    if (cp) killTree(cp)
    // Resume target is gone (conversation deleted / unknown): start fresh next time
    if (
      room.sessionId &&
      !run.gotInit &&
      !run.stopping &&
      !run.ok &&
      /conversation/i.test(`${run.stderr}\n${run.error ?? ''}`)
    ) {
      try {
        rooms.setSessionId(run.roomId, null)
        persist(run.roomId, 'system', '이전 대화를 이어가지 못해 다음 메시지부터 새 대화로 시작해요.')
      } catch {
        /* room deleted */
      }
    }
    await endRun(run)
  }
}
