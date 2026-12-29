// [cc] AI 회의 (team chat): Claude Code / Codex / Antigravity answer in one meeting room, one at a time.
// Every participant is a hidden room of its engine (teamStore.ts) driven through the normal runner (startRun), so
// sessions, run logs, changed files, approval cards and token usage work as in the engine tabs. Each turn sends only
// the remarks that participant has not seen yet ("[Codex] …"); the meeting rules go with the first turn of a session.
// Turns never overlap (one speaker at a time, the writer is the only one with edit permission).
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, dialog } from 'electron'
import {
  AGY_OFF_MSG,
  TEAM_HANDLE,
  TeamChannels,
  type CcEngine,
  type CcPermission,
  type CcTeam,
  type CcTeamEvent,
  type CcTeamMember,
  type CcTeamMessage,
  type CcTeamMode,
  type CcTeamPhase,
  type CcTeamQueued,
  type CcTeamState
} from '../../shared/ipc'
import { remarkText } from '../../shared/teamText'
import { agyAllowed } from '../antigravity/exe'
import { hubEvents } from '../events'
import { handle } from '../ipc/handle'
import { settings } from '../storage/settings'
import { getLimits } from '../usage/limits'
import { getMainWindow } from '../windows/mainWindow'
import * as changes from './changes'
import { isInstalled } from './compare'
import { safeFileName } from './exportRoom'
import * as midrun from './midrun'
import { settingLabel } from './models'
import * as rooms from './rooms'
import { forgetComposedSoon } from '../codex/genImages'
import { killRun, startRun, stopRun } from './runner'
import * as store from './teamStore'
import { ENGINE_LABEL } from './teamStore'

const MAX_TEXT = 100_000
const QUEUE_MAX = 20
const LIMIT_SKIP_PCT = 95
/** one remark given to a participant is cut to this many characters; all new remarks together to TOTAL */
const REMARK_MAX = 4000
const NEWS_TOTAL_MAX = 14_000
/** character-trigram similarity with the same participant's previous remark that counts as "repeating" */
const REPEAT_SIMILARITY = 0.8

// ---------- turn runner (replaceable in dev tests: ./teamFake.ts) ----------

export interface TurnRunner {
  start: (roomId: string, prompt: string, permission: CcPermission) => Promise<{ ok: boolean; error?: string; runId?: string }>
  stop: (roomId: string) => Promise<void>
}
let runner: TurnRunner = {
  start: (roomId, prompt, permission) => startRun(roomId, prompt, null, { override: { permission } }),
  stop: (roomId) => stopRun(roomId)
}
export function setTurnRunner(r: TurnRunner): void {
  runner = r
}

// ---------- live meeting state (memory only; a meeting never survives an app restart) ----------

interface Remark {
  engine: CcEngine
  done: boolean
  approve: boolean
  repeat: boolean
  failed: boolean
}

interface Live {
  teamId: string
  phase: CcTeamPhase
  round: number
  maxRounds: number
  /** speakers still to come in this round */
  plan: CcEngine[]
  speaker: CcEngine | null
  speakerRoomId: string | null
  queue: CcTeamQueued[]
  skipped: { engine: CcEngine; reason: string }[]
  note: string
  stopReq: boolean
  looping: boolean
  /** this round's remarks */
  spoken: Remark[]
  /** mention mode: participants called in this round's answers (they speak next round) */
  nextMentions: CcEngine[]
  /** previous remark per participant (repetition check) */
  lastText: Partial<Record<CcEngine, string>>
  /** a user message went in after the last answer */
  unanswered: boolean
}

const lives = new Map<string, Live>()
store.setTeamRunningProbe((id) => {
  const p = lives.get(id)?.phase
  return p === 'running' || p === 'stopping'
})

const newLive = (team: CcTeam): Live => ({
  teamId: team.id,
  phase: 'idle',
  round: 0,
  maxRounds: team.maxRounds,
  plan: [],
  speaker: null,
  speakerRoomId: null,
  queue: [],
  skipped: [],
  note: '',
  stopReq: false,
  looping: false,
  spoken: [],
  nextMentions: [],
  lastText: {},
  unanswered: false
})

export function teamState(teamId: string): CcTeamState {
  const l = lives.get(teamId)
  const max = l?.maxRounds ?? store.getTeam(teamId)?.maxRounds ?? 3
  return {
    teamId,
    phase: l?.phase ?? 'idle',
    round: l?.round ?? 0,
    maxRounds: max,
    speaker: l?.speaker ?? null,
    speakerRoomId: l?.speakerRoomId ?? null,
    queue: l ? l.queue.map((q) => ({ ...q })) : [],
    skipped: l ? l.skipped.map((s) => ({ ...s })) : [],
    note: l?.note ?? ''
  }
}

// ---------- events ----------

function send(ev: CcTeamEvent): void {
  const win = getMainWindow()
  if (win && !win.isDestroyed()) win.webContents.send('cc:teamEvent', ev)
}
const emitState = (teamId: string): void => send({ teamId, type: 'state', state: teamState(teamId) })
export const emitTeam = (teamId: string): void => send({ teamId, type: 'team', team: store.getTeam(teamId) })

function say(teamId: string, speaker: CcTeamMessage['speaker'], text: string, extra: Parameters<typeof store.addTeamMessage>[3] = {}): CcTeamMessage | null {
  try {
    const m = store.addTeamMessage(teamId, speaker, text, extra)
    send({ teamId, type: 'message', message: m })
    return m
  } catch {
    return null // meeting deleted
  }
}

// ---------- text helpers ----------

const stripCode = (t: string): string => t.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ')
const MENTION_RE = /(^|[^\w@.])@(claude|codex|agy|antigravity)\b/gi
const HANDLE_ENGINE: Record<string, CcEngine> = { claude: 'claude', codex: 'codex', agy: 'antigravity', antigravity: 'antigravity' }

/** @mentioned participants of this meeting, in order of appearance */
export function mentionsIn(text: string, members: CcEngine[]): CcEngine[] {
  const out: CcEngine[] = []
  for (const m of stripCode(text).matchAll(MENTION_RE)) {
    const e = HANDLE_ENGINE[m[2].toLowerCase()]
    if (e && members.includes(e) && !out.includes(e)) out.push(e)
  }
  return out
}

const lastLine = (t: string): string =>
  stripCode(t)
    .split(/\r?\n/)
    .map((l) => l.replace(/[*_>#\s]+/g, ' ').trim())
    .filter(Boolean)
    .pop() ?? ''
export const saysDone = (t: string): boolean =>
  /\[(끝|동의|합의|done|agreed?)\]/i.test(stripCode(t)) || /^(끝|동의(합니다)?|이상입니다)[.!]?$/.test(lastLine(t))
export const saysApprove = (t: string): boolean =>
  /\[(승인|approved?|lgtm)\]/i.test(stripCode(t)) || /^승인(합니다)?[.!]?$/.test(lastLine(t))

const grams = (t: string): Set<string> => {
  const s = t.toLowerCase().replace(/\[(끝|동의|승인)\]/g, '').replace(/\s+/g, ' ').trim()
  const g = new Set<string>()
  for (let i = 0; i + 3 <= s.length; i++) g.add(s.slice(i, i + 3))
  if (!g.size && s) g.add(s)
  return g
}
export function similarity(a: string, b: string): number {
  const x = grams(a)
  const y = grams(b)
  if (!x.size && !y.size) return 1
  let both = 0
  for (const g of x) if (y.has(g)) both++
  return both / (x.size + y.size - both)
}

// ---------- prompts ----------

const MODE_TEXT: Record<CcTeamMode, string> = {
  discuss: '차례대로 토론 — 참가자가 정해진 순서로 한 명씩 답하고, 앞사람의 발언에 동의·반박·보완해요.',
  review: '만들고 검토 — 첫 참가자(작성자)가 작업하고, 나머지가 검토 의견을 내면 작성자가 반영해요.',
  mention: '지목 — 사용자나 다른 참가자가 @로 부른 참가자만 답해요.'
}

const who = (s: CcTeamMessage['speaker']): string =>
  s === 'user' ? '사용자' : s === 'system' ? '안내' : ENGINE_LABEL[s as CcEngine] ?? s

function roleText(team: CcTeam, engine: CcEngine): string {
  if (team.mode === 'review') return team.members[0]?.engine === engine ? '작성자 (작업하고, 검토 의견을 반영해요)' : '검토자 (작성자의 결과를 검토해요)'
  if (team.mode === 'mention') return '불렸을 때 답하는 참가자'
  return '토론 참가자'
}

const othersText = (team: CcTeam, engine: CcEngine): string =>
  team.members
    .filter((m) => m.engine !== engine)
    .map((m) => `${ENGINE_LABEL[m.engine]}(@${TEAM_HANDLE[m.engine]})`)
    .join(', ')

const permText = (team: CcTeam, engine: CcEngine): string =>
  team.writer === engine
    ? '당신은 이 회의의 작성자라 작업 폴더의 파일을 고칠 수 있어요. 다른 참가자는 읽기만 해요.'
    : team.writer
      ? `파일은 작성자(${ENGINE_LABEL[team.writer]})만 고쳐요. 당신은 읽기만 할 수 있으니 파일을 고치지 말고 의견만 내세요.`
      : '이 회의에서는 모두 읽기만 해요. 파일을 고치지 말고 의견만 내세요.'

/** Told to a participant whose session already heard the old rules (settings changed mid-meeting). */
function settingsUpdate(team: CcTeam, engine: CcEngine): string {
  return [
    '[회의 설정 변경]',
    '사용자가 회의 설정을 바꿨어요. 처음 안내받은 내용과 다르면 아래가 지금 기준이에요.',
    `함께 있는 참가자: ${othersText(team, engine)}, 그리고 사용자.`,
    `진행 방식: ${MODE_TEXT[team.mode]}`,
    `당신의 역할: ${roleText(team, engine)}`,
    permText(team, engine)
  ].join('\n')
}

function rules(team: CcTeam, engine: CcEngine): string {
  const others = othersText(team, engine)
  const perm = permText(team, engine)
  // examples name another participant, never the reader itself
  const ex = team.members.find((m) => m.engine !== engine)?.engine ?? 'codex'
  return [
    '[AI 회의 안내]',
    `당신은 'AI 회의'에 참가한 ${ENGINE_LABEL[engine]} 예요. 함께 있는 참가자: ${others}, 그리고 사용자.`,
    `진행 방식: ${MODE_TEXT[team.mode]}`,
    `당신의 역할: ${roleText(team, engine)}`,
    perm,
    '규칙:',
    '- 짧게 핵심만 말하세요 (보통 15줄 이내). 앞사람이 한 말을 되풀이하지 마세요.',
    `- 다른 참가자의 발언은 "[${ENGINE_LABEL[ex]}] …" 처럼 이름표를 붙여 전해 드려요. 당신 답에는 이름표를 붙이지 마세요.`,
    team.mode === 'mention'
      ? `- 다른 참가자에게 묻거나 넘기려면 @${TEAM_HANDLE[ex]} 처럼 부르세요. 부른 참가자가 이어서 답해요. 필요할 때만 부르세요.`
      : `- 다른 참가자에게 물을 때는 @${TEAM_HANDLE[ex]} 처럼 부르세요.`,
    '- 더 할 말이 없거나 결론에 동의하면 마지막 줄에 [끝] 이라고 쓰세요.',
    ...(team.mode === 'review' ? ['- 검토자는 고칠 것이 없으면 마지막 줄에 [승인] 이라고 쓰세요.'] : [])
  ].join('\n')
}

function instruction(team: CcTeam, live: Live, engine: CcEngine): string {
  const r = `라운드 ${live.round}/${live.maxRounds}`
  if (team.mode === 'review') {
    if (team.members[0]?.engine === engine) {
      return live.round <= 1
        ? `(${r}) 작성자로서 사용자의 요청을 작업하고, 한 일을 짧게 정리해 주세요.`
        : `(${r}) 검토 의견을 반영해 고치고, 바꾼 점을 짧게 알려 주세요.`
    }
    return `(${r}) 작성자의 결과를 검토해 주세요. 고칠 점을 구체적으로 말하고, 문제가 없으면 마지막 줄에 [승인] 이라고 쓰세요.`
  }
  if (team.mode === 'mention') return `(${r}) 당신이 불렸어요. 물어본 것에 답해 주세요.`
  return live.round <= 1 && !live.spoken.some((s) => !s.failed)
    ? `(${r}) 당신이 먼저 답할 차례예요. 사용자의 질문에 답해 주세요.`
    : `(${r}) 당신 차례예요. 위 발언들을 보고 동의·반박·보완해 주세요.`
}

function newsText(news: CcTeamMessage[]): string {
  const lines = news.map((m) => {
    const t = m.text.length > REMARK_MAX ? `${m.text.slice(0, REMARK_MAX)}\n…(길어서 줄였어요)` : m.text
    return `[${who(m.speaker)}] ${t}`
  })
  // keep the newest remarks when everything together is too long
  const out: string[] = []
  let size = 0
  let cut = 0
  for (let i = lines.length - 1; i >= 0; i--) {
    if (size + lines[i].length > NEWS_TOTAL_MAX && out.length) {
      cut = i + 1
      break
    }
    out.unshift(lines[i])
    size += lines[i].length
  }
  return [cut ? `(앞의 발언 ${cut}개는 길어서 뺐어요)` : '', ...out].filter(Boolean).join('\n\n')
}

// ---------- the meeting loop ----------

const limitPct = (engine: CcEngine): number | null => {
  if (engine === 'antigravity') return null
  const src = getLimits()[engine]
  if (!src || !src.windows.length) return null
  return Math.max(...src.windows.map((w) => w.usedPct))
}

async function skipReason(engine: CcEngine): Promise<string | null> {
  if (!(await isInstalled(engine))) return '설치되어 있지 않아요'
  const pct = limitPct(engine)
  if (pct !== null && pct >= LIMIT_SKIP_PCT) return `사용량 한도 ${Math.round(pct)}%`
  return null
}

function planFor(team: CcTeam, live: Live, mentions: CcEngine[]): CcEngine[] {
  if (team.mode !== 'mention') return team.members.map((m) => m.engine)
  return mentions.length ? [...mentions] : [...live.nextMentions]
}

function startRound(team: CcTeam, live: Live, mentions: CcEngine[] = []): void {
  live.round++
  live.plan = planFor(team, live, mentions)
  live.nextMentions = []
  live.spoken = []
}

/** user messages sent while someone was speaking go into the transcript now */
function flushQueue(team: CcTeam, live: Live): void {
  if (!live.queue.length) return
  const items = live.queue.splice(0)
  const members = team.members.map((m) => m.engine)
  for (const q of items) {
    say(team.id, 'user', q.text)
    if (team.mode === 'mention') {
      // called participants answer right away (before the rest of this round)
      const called = mentionsIn(q.text, members).filter((e) => !live.plan.includes(e))
      live.plan.unshift(...called)
    }
  }
  live.unanswered = true
  emitState(team.id)
}

function waitRunEnd(roomId: string): { done: Promise<{ ok: boolean; stopped: boolean }>; cancel: () => void } {
  let off: () => void = () => undefined
  const done = new Promise<{ ok: boolean; stopped: boolean }>((resolve) => {
    off = hubEvents.on('cc:run-end', (p) => {
      if (p.roomId !== roomId) return
      off()
      resolve({ ok: p.ok, stopped: p.stopped })
    })
  })
  return { done, cancel: () => off() }
}

async function turn(team: CcTeam, live: Live, member: CcTeamMember): Promise<void> {
  const engine = member.engine
  const room = rooms.getRoom(member.roomId)
  if (!room) {
    live.spoken.push({ engine, done: false, approve: false, repeat: false, failed: true })
    return
  }
  // a new CLI session (first turn, folder changed, session lost) gets the rules and the transcript again
  const fresh = !room.sessionId
  const seen = fresh ? 0 : store.seenOf(team.id, engine)
  const lastId = store.lastTeamMessageId(team.id)
  const unseen = store.teamMessagesAfter(team.id, seen)
  const news = unseen.filter((m) => m.speaker !== engine && m.speaker !== 'system')
  // settings changed since this participant last spoke: its session still believes the old rules
  const changed = !fresh && unseen.some((m) => m.notice)
  const prompt = [
    fresh ? rules(team, engine) : changed ? settingsUpdate(team, engine) : '',
    news.length ? `[새 발언]\n${newsText(news)}` : '(새 발언 없음)',
    '---',
    instruction(team, live, engine)
  ]
    .filter(Boolean)
    .join('\n\n')
  // only the writer may edit (Claude asks with approval cards; Codex / agy: workspace-write / accept-edits)
  const permission: CcPermission = team.writer === engine ? (engine === 'claude' ? 'ask' : 'edit') : 'read'

  live.speaker = engine
  live.speakerRoomId = member.roomId
  emitState(team.id)
  const before = store.lastRoomMessageId(member.roomId)
  const wait = waitRunEnd(member.roomId)
  const r = await runner.start(member.roomId, prompt, permission)
  if (!r.ok) {
    wait.cancel()
    say(team.id, 'system', `${ENGINE_LABEL[engine]} 차례를 건너뛰었어요: ${r.error ?? '시작하지 못했어요.'}`, { error: true })
    live.spoken.push({ engine, done: false, approve: false, repeat: false, failed: true })
    live.speaker = null
    live.speakerRoomId = null
    emitState(team.id)
    return
  }
  store.setSeen(team.id, engine, lastId)
  // [멈춤] pressed while the CLI was still starting (the run was not registered yet)
  if (live.stopReq) void runner.stop(member.roomId)
  const end = await wait.done

  const msgs = rooms.messagesAfter(member.roomId, before)
  const texts = msgs.filter((m) => m.role === 'assistant').map((m) => m.text.trim()).filter(Boolean)
  const errors = msgs.filter((m) => m.role === 'error').map((m) => m.text)
  const log = msgs.find((m) => m.role === 'log' && m.log?.runId === r.runId)?.log
  const stopped = end.stopped || live.stopReq
  let text = texts.join('\n\n')
  const failed = !text
  if (failed) text = stopped ? '(멈춰서 답하지 못했어요)' : errors.join('\n').slice(0, 2000) || '(답이 비어 있어요)'
  say(team.id, engine, text, {
    round: live.round,
    ...(r.runId ? { ref: { roomId: member.roomId, runId: r.runId } } : {}),
    ...(log ? { log } : {}),
    ...(failed && !stopped ? { error: true } : {})
  })
  store.touchTeam(team.id)
  emitTeam(team.id)

  const prev = live.lastText[engine]
  live.lastText[engine] = text
  live.spoken.push({
    engine,
    done: !failed && saysDone(text),
    approve: !failed && saysApprove(text),
    repeat: !failed && !!prev && similarity(prev, text) >= REPEAT_SIMILARITY,
    failed: failed || !end.ok
  })
  if (!failed) live.unanswered = false
  if (!failed && team.mode === 'mention') {
    for (const e of mentionsIn(text, team.members.map((m) => m.engine))) {
      if (e !== engine && !live.plan.includes(e) && !live.nextMentions.includes(e)) live.nextMentions.push(e)
    }
  }
  live.speaker = null
  live.speakerRoomId = null
  emitState(team.id)
}

/** Why the meeting ends after this round (null = go on). */
function verdict(team: CcTeam, live: Live): string | null {
  const spoke = live.spoken.filter((r) => !r.failed)
  if (!spoke.length) return live.spoken.length ? '이번 라운드에 답할 수 있는 참가자가 없어 회의를 멈췄어요.' : null
  if (live.unanswered) return null
  if (spoke.every((r) => r.repeat)) return '같은 이야기가 되풀이돼서 회의를 마쳤어요.'
  if (team.mode === 'review') {
    const author = team.members[0]?.engine
    const reviewers = spoke.filter((r) => r.engine !== author)
    if (reviewers.length && reviewers.every((r) => r.approve)) return '검토자가 모두 승인해서 회의를 마쳤어요. ✅'
    return null
  }
  if (spoke.every((r) => r.done)) return '모두 동의해서 회의를 마쳤어요. ✅'
  return null
}

type LoopEnd = { reason: 'done' | 'paused' | 'stopped'; note: string }

async function loop(live: Live): Promise<LoopEnd> {
  for (;;) {
    const team = store.getTeam(live.teamId)
    if (!team) return { reason: 'stopped', note: '' }
    if (live.stopReq) return { reason: 'stopped', note: '회의를 멈췄어요.' }
    flushQueue(team, live)
    if (!live.plan.length) {
      const v = verdict(team, live)
      if (v) return { reason: 'done', note: v }
      const max = live.maxRounds
      if (team.mode === 'mention' && !live.nextMentions.length) {
        return { reason: 'done', note: live.unanswered ? '불린 참가자가 없어요. @로 불러 주세요.' : '더 불린 참가자가 없어 대화를 마쳤어요.' }
      }
      if (live.round >= max) {
        return {
          reason: 'done',
          note:
            team.mode === 'mention'
              ? `최대 라운드(${max})에 닿아 자동으로 이어 부르기를 멈췄어요.`
              : `최대 라운드(${max})에 닿아 회의를 마쳤어요.`
        }
      }
      if (team.pauseEachRound) {
        const next = team.mode === 'mention' ? ` (다음: ${live.nextMentions.map((e) => ENGINE_LABEL[e]).join(', ')})` : ''
        return { reason: 'paused', note: `라운드 ${live.round}/${max} 끝${next}` }
      }
      startRound(team, live)
      emitState(team.id)
      continue
    }
    const engine = live.plan.shift()!
    const member = team.members.find((m) => m.engine === engine)
    if (!member) continue
    // Antigravity switched off: its seat stays, but it never runs (one short note per meeting)
    if (engine === 'antigravity' && !agyAllowed()) {
      if (!live.skipped.some((s) => s.engine === engine)) {
        live.skipped.push({ engine, reason: AGY_OFF_MSG })
        say(team.id, 'system', AGY_OFF_MSG)
      }
      live.spoken.push({ engine, done: false, approve: false, repeat: false, failed: true })
      emitState(team.id)
      continue
    }
    const skip = await skipReason(engine)
    if (live.stopReq) continue
    if (skip) {
      if (!live.skipped.some((s) => s.engine === engine)) live.skipped.push({ engine, reason: skip })
      say(team.id, 'system', `${ENGINE_LABEL[engine]} 은(는) 건너뛰었어요: ${skip}`)
      live.spoken.push({ engine, done: false, approve: false, repeat: false, failed: true })
      emitState(team.id)
      continue
    }
    await turn(team, live, member)
  }
}

async function drive(teamId: string): Promise<void> {
  const live = lives.get(teamId)
  if (!live || live.looping) return
  live.looping = true
  live.phase = 'running'
  live.stopReq = false
  live.note = ''
  const name = store.getTeam(teamId)?.name ?? 'AI 회의'
  emitState(teamId)
  emitTeam(teamId)
  hubEvents.emit('cc:team-start', { teamId, name })
  let end: LoopEnd
  for (;;) {
    try {
      end = await loop(live)
    } catch (e) {
      end = { reason: 'done', note: `회의 중 오류가 나서 멈췄어요: ${String((e as Error)?.message ?? e).slice(0, 300)}` }
    }
    // a message typed during the last remark that nobody answered: the meeting goes on with it as a new question
    const team = store.getTeam(teamId)
    if (end.reason !== 'done' || !live.unanswered || live.stopReq || !team || team.mode === 'mention') break
    say(teamId, 'system', `${end.note} 마지막에 보낸 메시지로 회의를 이어 가요.`)
    live.round = 0
    live.lastText = {}
    live.unanswered = false
    startRound(team, live)
    emitState(teamId)
  }
  live.looping = false
  live.speaker = null
  live.speakerRoomId = null
  if (!store.teamExists(teamId)) {
    lives.delete(teamId)
    return
  }
  if (end.reason === 'paused') {
    live.phase = 'paused'
    live.note = end.note
  } else {
    // messages typed while the last remark was being written are kept in the transcript
    const team = store.getTeam(teamId)
    if (team && live.queue.length) flushQueue(team, live)
    live.phase = 'idle'
    live.note = end.note
    live.plan = []
    live.stopReq = false
    if (end.note) say(teamId, 'system', end.note)
  }
  emitState(teamId)
  emitTeam(teamId)
  hubEvents.emit('cc:team-end', { teamId, name, reason: end.reason })
}

// ---------- public actions ----------

export async function sendTeam(teamId: string, text: string): Promise<{ ok: boolean; error?: string; how?: 'started' | 'queued' | 'continued' }> {
  const team = store.getTeam(teamId)
  if (!team) return { ok: false, error: '회의방을 찾을 수 없어요.' }
  if (team.members.length < 2) return { ok: false, error: '참가자가 2명 이상 있어야 해요. ⚙ 에서 참가자를 골라 주세요.' }
  let live = lives.get(teamId)
  if (live && (live.phase === 'running' || live.phase === 'stopping')) {
    if (live.phase === 'stopping') return { ok: false, error: '멈추는 중이에요. 끝난 뒤에 보내 주세요.' }
    if (live.queue.length >= QUEUE_MAX) return { ok: false, error: `기다리는 메시지는 ${QUEUE_MAX}개까지예요.` }
    live.queue.push({ id: randomUUID(), text, createdAt: Date.now() })
    emitState(teamId)
    return { ok: true, how: 'queued' }
  }
  const members = team.members.map((m) => m.engine)
  const agyOff = !agyAllowed()
  // @agy while Antigravity is off: never called (a short note answers instead)
  const mentions = mentionsIn(text, members).filter((e) => !(agyOff && e === 'antigravity'))
  const calledAgy = agyOff && mentionsIn(text, ['antigravity']).length > 0
  const paused = live?.phase === 'paused'
  if (team.mode === 'mention' && !mentions.length && calledAgy && !(paused && live?.nextMentions.length)) {
    say(teamId, 'user', text)
    say(teamId, 'system', AGY_OFF_MSG)
    store.touchTeam(teamId)
    emitTeam(teamId)
    return { ok: true }
  }
  if (team.mode === 'mention' && !mentions.length && !(paused && live?.nextMentions.length)) {
    const handles = team.members.map((m) => `@${TEAM_HANDLE[m.engine]}`).join(', ')
    const other = /(^|[^\w@.])@\w/.test(stripCode(text))
    return { ok: false, error: other ? `그 참가자는 이 회의방에 없어요. (${handles})` : `${handles} 처럼 답할 참가자를 불러 주세요.` }
  }
  if (!live) {
    live = newLive(team)
    lives.set(teamId, live)
  }
  say(teamId, 'user', text)
  store.touchTeam(teamId)
  if (paused) {
    if (live.round >= live.maxRounds) live.round = 0 // settings changed meanwhile: start counting again
    startRound(team, live, mentions)
    void drive(teamId)
    return { ok: true, how: 'continued' }
  }
  // a new meeting
  const fresh = newLive(team)
  fresh.queue = live.queue
  lives.set(teamId, fresh)
  startRound(team, fresh, mentions)
  void drive(teamId)
  return { ok: true, how: 'started' }
}

export function continueTeam(teamId: string): { ok: boolean; error?: string } {
  const team = store.getTeam(teamId)
  const live = lives.get(teamId)
  if (!team || !live || live.phase !== 'paused') return { ok: false, error: '이어서 할 회의가 없어요.' }
  if (team.mode === 'mention' && !live.nextMentions.length) return { ok: false, error: '다음에 답할 참가자가 없어요. @로 불러 주세요.' }
  startRound(team, live)
  void drive(teamId)
  return { ok: true }
}

export function endTeam(teamId: string): void {
  const live = lives.get(teamId)
  if (!live || live.phase !== 'paused') return
  live.phase = 'idle'
  live.plan = []
  live.nextMentions = []
  live.note = '회의를 끝냈어요.'
  say(teamId, 'system', live.note)
  emitState(teamId)
  emitTeam(teamId)
  hubEvents.emit('cc:team-end', { teamId, name: store.getTeam(teamId)?.name ?? 'AI 회의', reason: 'stopped' })
}

export async function stopTeam(teamId: string): Promise<void> {
  const live = lives.get(teamId)
  if (!live) return
  if (live.phase === 'paused') return endTeam(teamId)
  if (live.phase !== 'running') return
  live.stopReq = true
  live.phase = 'stopping'
  emitState(teamId)
  emitTeam(teamId)
  const roomId = live.speakerRoomId
  if (roomId) await runner.stop(roomId)
}

function removeQueued(teamId: string, id: string): void {
  const live = lives.get(teamId)
  if (!live) return
  const n = live.queue.length
  live.queue = live.queue.filter((q) => q.id !== id)
  if (live.queue.length !== n) emitState(teamId)
}

/** stop and forget a participant room (meeting deleted / participant removed) */
function dropRoom(roomId: string): void {
  midrun.forgetRoom(roomId)
  killRun(roomId)
  changes.forgetRoom(roomId)
}

// ---------- export ----------

const pad = (n: number): string => String(n).padStart(2, '0')
const stamp = (t: number): string => {
  const d = new Date(t)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const MODE_NAME: Record<CcTeamMode, string> = { discuss: '차례대로 토론', review: '만들고 검토', mention: '지목' }

export function teamMarkdown(team: CcTeam, messages: CcTeamMessage[]): string {
  const memberLine = (m: CcTeamMember): string => {
    const model = settingLabel(m, m.lastModel)
    return `${ENGINE_LABEL[m.engine]} (${model}${m.effort !== 'default' ? ` · 추론 ${m.effort}` : ''})${team.writer === m.engine ? ' — 작성자' : ''}`
  }
  const out: string[] = [
    `# ${team.name}`,
    '',
    `- AI 회의 · 진행 방식: ${MODE_NAME[team.mode]} · 최대 라운드 ${team.maxRounds}`,
    `- 참가자: ${team.members.map(memberLine).join(', ')}`,
    `- 작업 폴더: \`${team.cwd}\``,
    `- 내보낸 시각: ${stamp(Date.now())}`,
    ''
  ]
  for (const m of messages) {
    if (m.speaker === 'system') {
      out.push(...m.text.split(/\r?\n/).map((l) => `> ${l}`), '')
      continue
    }
    const name = m.speaker === 'user' ? '나' : ENGINE_LABEL[m.speaker as CcEngine]
    const round = m.round ? ` · 라운드 ${m.round}` : ''
    out.push(`## ${name}${round} · ${stamp(m.createdAt)}`, '', (m.speaker === 'user' ? m.text : remarkText(m.text)) || '(내용 없음)', '')
    const l = m.log
    if (l) {
      const parts = [l.outcome === 'ok' ? '완료' : l.outcome === 'stopped' ? '중지' : '오류']
      if (l.model) parts.push(l.model)
      if (l.tokensIn !== undefined || l.tokensOut !== undefined)
        parts.push(`토큰 입력 ${(l.tokensIn ?? 0).toLocaleString('ko-KR')} · 출력 ${(l.tokensOut ?? 0).toLocaleString('ko-KR')}`)
      if (l.changes?.state === 'ok' && l.changes.total) parts.push(`바뀐 파일 ${l.changes.total}개 (+${l.changes.add} −${l.changes.del})`)
      out.push(`> ⚙ ${parts.join(' · ')}`, '')
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n')
}

async function exportTeam(teamId: string): Promise<{ ok: boolean; cancelled?: boolean; path?: string; error?: string }> {
  const team = store.getTeam(teamId)
  if (!team) return { ok: false, error: '회의방을 찾을 수 없어요.' }
  const win = getMainWindow()
  const d = new Date()
  const opts: Electron.SaveDialogOptions = {
    title: 'Markdown으로 내보내기',
    defaultPath: join(app.getPath('documents'), `${safeFileName(team.name)}-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.md`),
    filters: [{ name: 'Markdown', extensions: ['md'] }],
    properties: ['showOverwriteConfirmation']
  }
  const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
  if (r.canceled || !r.filePath) return { ok: false, cancelled: true }
  const path = /\.(md|markdown|txt)$/i.test(r.filePath) ? r.filePath : `${r.filePath}.md`
  try {
    await writeFile(path, teamMarkdown(team, store.allTeamMessages(teamId)), 'utf8')
    return { ok: true, path }
  } catch (e) {
    return { ok: false, error: `저장하지 못했어요: ${String((e as Error).message).slice(0, 200)}` }
  }
}

// ---------- IPC ----------

const teamOf = (v: unknown): CcTeam => {
  const t = store.getTeam(store.checkTeamId(v))
  if (!t) throw new Error('회의방을 찾을 수 없어요.')
  return t
}

async function checkInstalled(engines: CcEngine[]): Promise<void> {
  if (engines.includes('antigravity') && !agyAllowed()) throw new Error(AGY_OFF_MSG)
  for (const e of engines) if (!(await isInstalled(e))) throw new Error(`${ENGINE_LABEL[e]} 가 설치되어 있지 않아요.`)
}

const isBusy = (teamId: string): boolean => {
  const p = lives.get(teamId)?.phase
  return !!p && p !== 'idle'
}

export function registerTeamIpc(): void {
  handle(TeamChannels.list, () => store.listTeams())
  handle(TeamChannels.create, async (req) => {
    const input = store.checkTeamInput(req)
    await checkInstalled(input.members.map((m) => m.engine))
    const team = store.createTeam(input, rooms.checkSectionRef(req?.sectionId, 'team') ?? null)
    emitTeam(team.id)
    return team
  })
  handle(TeamChannels.update, async (req) => {
    const prev = teamOf(req?.id)
    if (isBusy(prev.id)) throw new Error('회의 중에는 바꿀 수 없어요. 멈추거나 끝낸 뒤에 바꿔 주세요.')
    const input = store.checkTeamInput(req)
    const added = input.members.map((m) => m.engine).filter((e) => !prev.members.some((m) => m.engine === e))
    await checkInstalled(added)
    const sectionId = rooms.checkSectionRef(req?.sectionId, 'team')
    for (const m of prev.members) if (!input.members.some((x) => x.engine === m.engine)) dropRoom(m.roomId)
    const { team, removed } = store.updateTeam(prev.id, input, sectionId)
    for (const id of removed) store.deleteMemberRoom(id)
    if (removed.length) forgetComposedSoon()
    const live = lives.get(team.id)
    if (live) live.maxRounds = team.maxRounds
    if (prev.cwd.toLowerCase() !== team.cwd.toLowerCase()) say(team.id, 'system', `작업 폴더가 바뀌어 참가자들이 새 대화로 시작해요: ${team.cwd}`)
    // participants heard the rules once, when their session started: tell them what changed on their next turn
    const notes: string[] = []
    if (prev.writer !== team.writer) notes.push(team.writer ? `작성자: ${ENGINE_LABEL[team.writer]} (파일을 고칠 수 있어요)` : '작성자 없음 (모두 읽기만)')
    if (prev.mode !== team.mode) notes.push(`진행 방식: ${MODE_TEXT[team.mode]}`)
    const names = (t: CcTeam): string => t.members.map((m) => m.engine).join(',')
    if (names(prev) !== names(team)) notes.push(`참가자: ${team.members.map((m) => ENGINE_LABEL[m.engine]).join(', ')}`)
    if (notes.length) say(team.id, 'system', `회의 설정이 바뀌었어요. 참가자들에게 다음 차례에 알려요. ${notes.join(' · ')}`, { notice: true })
    emitTeam(team.id)
    emitState(team.id)
    return team
  })
  handle(TeamChannels.remove, async (req) => {
    const team = teamOf(req?.id)
    const live = lives.get(team.id)
    if (live) live.stopReq = true
    for (const m of team.members) dropRoom(m.roomId)
    store.deleteTeam(team.id)
    forgetComposedSoon()
    lives.delete(team.id)
    send({ teamId: team.id, type: 'team', team: null })
    hubEvents.emit('cc:team-end', { teamId: team.id, name: team.name, reason: 'stopped' })
  })
  handle(TeamChannels.messages, (req) => {
    const team = teamOf(req?.teamId)
    return { messages: store.listTeamMessages(team.id), state: teamState(team.id) }
  })
  handle(TeamChannels.send, async (req) => {
    const team = teamOf(req?.teamId)
    const text = typeof req?.text === 'string' ? req.text.trim() : ''
    if (!text) return { ok: false, error: '보낼 내용을 입력해 주세요.' }
    if (text.length > MAX_TEXT) return { ok: false, error: '메시지가 너무 길어요.' }
    return sendTeam(team.id, text)
  })
  handle(TeamChannels.stop, (req) => stopTeam(teamOf(req?.teamId).id))
  handle(TeamChannels.next, (req) => continueTeam(teamOf(req?.teamId).id))
  handle(TeamChannels.end, (req) => endTeam(teamOf(req?.teamId).id))
  handle(TeamChannels.queueRemove, (req) => {
    const team = teamOf(req?.teamId)
    if (typeof req.id !== 'string' || !req.id || req.id.length > 64) throw new Error('잘못된 메시지')
    removeQueued(team.id, req.id)
  })
  handle(TeamChannels.move, (req) => {
    const team = teamOf(req?.teamId)
    if (req.sectionId === undefined) throw new Error('섹션이 필요해요')
    store.moveTeam(team.id, rooms.checkSectionRef(req.sectionId, 'team') ?? null)
    emitTeam(team.id)
    return store.getTeam(team.id)!
  })
  handle(TeamChannels.exportMd, (req) => exportTeam(teamOf(req?.teamId).id))
  handle(TeamChannels.usage, (req) => {
    const s = (req as { since?: unknown } | undefined)?.since
    const since =
      typeof s === 'number' && Number.isFinite(s) && s >= 946_684_800_000 && s <= Date.now() + 86_400_000 ? Math.floor(s) : undefined
    const rate = Number(settings().get('api')?.usdToKrw)
    return { ...store.teamUsage(since), usdToKrw: Number.isFinite(rate) && rate > 0 ? rate : 0 }
  })
}

/** Sections of the team tab were deleted: their meetings now have no section. */
export function emitAllTeams(): void {
  for (const t of store.listTeams()) emitTeam(t.id)
}

/** App quit: meetings end with their runs (killAllRuns stops the CLIs). */
export function disposeTeams(): void {
  for (const l of lives.values()) l.stopReq = true
  lives.clear()
}
