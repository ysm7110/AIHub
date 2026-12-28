// [cc] "오늘 한 일": one day's work across the CLI chat tabs, built from LOCAL data only (no model call, no network).
// Sources: cc_messages of the day (user / assistant / error rows and 'log' rows = finished runs with tokens, cost,
// changed files, approval steps), cc_rooms (name, folder, engine, last model), cc_teams (meeting name).
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, dialog } from 'electron'
import {
  CC_ENGINES,
  type CcDailyDay,
  type CcDailyEngine,
  type CcDailyRoom,
  type CcDailyRun,
  type CcDailySummary,
  type CcEngine
} from '../../shared/ipc'
import { getDb } from '../storage/db'
import { getMainWindow } from '../windows/mainWindow'
import { idLabel } from './models'
import { runCosts } from './rooms'

const MAX_ROWS = 5000
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토']

const pad = (n: number): string => String(n).padStart(2, '0')
export const dayKey = (t: number): string => {
  const d = new Date(t)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 'YYYY-MM-DD' (a real calendar day) -> [start, end) in local time. undefined/'' = today. Throws on bad input. */
export function dayRange(v: unknown): { date: string; start: number; end: number } {
  if (v === undefined || v === null || v === '') {
    const n = new Date()
    const s = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime()
    return { date: dayKey(s), start: s, end: new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1).getTime() }
  }
  const m = typeof v === 'string' ? DAY_RE.exec(v) : null
  if (!m) throw new Error('날짜 형식이 맞지 않아요')
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const s = new Date(y, mo - 1, d)
  if (y < 2000 || s.getFullYear() !== y || s.getMonth() !== mo - 1 || s.getDate() !== d) throw new Error('없는 날짜예요')
  return { date: dayKey(s.getTime()), start: s.getTime(), end: new Date(y, mo - 1, d + 1).getTime() }
}

export function checkDailyEngine(v: unknown): CcDailyEngine | undefined {
  if (v === undefined || v === null || v === '') return undefined
  if (v === 'team' || CC_ENGINES.includes(v as CcEngine)) return v as CcDailyEngine
  throw new Error('알 수 없는 엔진')
}

/** room filter on the joined cc_rooms alias r: never rooms in the trash. Engine tabs exclude meeting participants; 'team' = only those. */
const engineWhere = (e: CcDailyEngine | undefined): { sql: string; args: string[] } =>
  e === undefined
    ? { sql: ' AND r.deleted_at IS NULL', args: [] }
    : e === 'team'
      ? { sql: ' AND r.deleted_at IS NULL AND r.team_id IS NOT NULL', args: [] }
      : { sql: ' AND r.deleted_at IS NULL AND r.team_id IS NULL AND r.engine = ?', args: [e] }

// ---------- text helpers ----------
function plain(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^[\s>#*\-+|]+/gm, '')
    .replace(/[*_`~]/g, '')
}
/** first meaningful line (markdown stripped), optionally cut at the first sentence end, ~max chars */
function firstLine(md: string, max = 120, sentence = false): string {
  const line = plain(md)
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .find((l) => l.length > 0)
  if (!line) return ''
  let s = line
  if (sentence) {
    const m = /^(.{8,}?[.!?。])(\s|$)/.exec(line)
    if (m) s = m[1]
  }
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}
const baseName = (p: string): string =>
  p
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() || p
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)

interface Row {
  id: number
  room_id: string
  role: string
  content: string
  created_at: number
}
interface RoomInfo {
  id: string
  name: string
  engine: string
  cwd: string
  last_model: string
  team_id: string | null
  team_name: string | null
}
interface Acc {
  room: CcDailyRoom
  models: Map<string, number>
  files: Map<string, string>
  firstUser: string
  firstUserSched: boolean
  lastAssist: string
}

const parse = (s: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(s)
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export function dailySummary(dateIn: unknown, engineIn: unknown): CcDailySummary {
  const { date, start, end } = dayRange(dateIn)
  const engine = checkDailyEngine(engineIn)
  const ew = engineWhere(engine)
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT m.id, m.room_id, m.role, m.content, m.created_at FROM cc_messages m JOIN cc_rooms r ON r.id = m.room_id
        WHERE m.created_at >= ? AND m.created_at < ? AND m.role IN ('user','assistant','log','error')${ew.sql}
        ORDER BY m.created_at, m.id LIMIT ?`
    )
    .all(start, end, ...ew.args, MAX_ROWS + 1) as Row[]
  const truncated = rows.length > MAX_ROWS
  if (truncated) rows.length = MAX_ROWS

  const ids = [...new Set(rows.map((r) => r.room_id))]
  const infos = new Map<string, RoomInfo>()
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200)
    const got = db
      .prepare(
        `SELECT r.id, r.name, r.engine, r.cwd, r.last_model, r.team_id, t.name AS team_name FROM cc_rooms r
           LEFT JOIN cc_teams t ON t.id = r.team_id WHERE r.id IN (${part.map(() => '?').join(',')})`
      )
      .all(...part) as RoomInfo[]
    for (const g of got) infos.set(g.id, g)
  }

  const totals = {
    questions: 0,
    runs: 0,
    ok: 0,
    error: 0,
    stopped: 0,
    ms: 0,
    tokensIn: 0,
    tokensOut: 0,
    costUsd: 0,
    files: 0,
    approvalsAsked: 0,
    approvalsAllowed: 0,
    approvalsDenied: 0,
    scheduled: 0,
    reverted: 0
  }
  const accs = new Map<string, Acc>()
  const filesAll = new Set<string>()
  const timeline: CcDailyRun[] = []
  const byHour = Array.from({ length: 24 }, () => ({ runs: 0, tokens: 0 }))
  const byModel = new Map<string, { label: string; tokens: number }>()
  const lastPrompt = new Map<string, string>()

  const accOf = (id: string): Acc | null => {
    let a = accs.get(id)
    if (a) return a
    const i = infos.get(id)
    if (!i) return null
    const eng = (CC_ENGINES.includes(i.engine as CcEngine) ? i.engine : 'claude') as CcEngine
    a = {
      room: {
        roomId: id,
        name: i.team_name ? `${i.team_name} · ${i.name}` : i.name,
        engine: eng,
        team: !!i.team_id,
        cwd: i.cwd,
        folder: baseName(i.cwd),
        models: [],
        questions: 0,
        runs: 0,
        ok: 0,
        error: 0,
        stopped: 0,
        ms: 0,
        tokensIn: 0,
        tokensOut: 0,
        startedWith: '',
        lastStatus: '',
        files: [],
        filesTotal: 0,
        errors: [],
        scheduled: 0
      },
      models: new Map(),
      files: new Map(),
      firstUser: '',
      firstUserSched: true,
      lastAssist: ''
    }
    accs.set(id, a)
    return a
  }

  for (const r of rows) {
    const a = accOf(r.room_id)
    if (!a) continue
    const room = a.room
    const c = parse(r.content)
    if (r.role === 'user') {
      const text = typeof c.text === 'string' ? c.text : ''
      const sched = c.scheduled === true
      if (sched) {
        totals.scheduled++
        room.scheduled++
      } else {
        totals.questions++
        room.questions++
      }
      const label = firstLine(text, 120)
      if (label) {
        lastPrompt.set(r.room_id, label)
        if (!a.firstUser || (a.firstUserSched && !sched)) {
          a.firstUser = label
          a.firstUserSched = sched
        }
      }
    } else if (r.role === 'assistant') {
      const t = typeof c.text === 'string' ? firstLine(c.text, 120, true) : ''
      if (t) a.lastAssist = t
    } else if (r.role === 'error') {
      const t = typeof c.text === 'string' ? firstLine(c.text, 80) : ''
      if (t && room.errors.length < 3 && !room.errors.includes(t)) room.errors.push(t)
    } else if (r.role === 'log') {
      const log = c.log as Record<string, unknown> | undefined
      if (!log || typeof log !== 'object') continue
      const outcome: 'ok' | 'error' | 'stopped' = log.outcome === 'ok' ? 'ok' : log.outcome === 'stopped' ? 'stopped' : 'error'
      const ms = num(log.durationMs)
      const tin = num(log.tokensIn)
      const tout = num(log.tokensOut)
      const startedAt = num(log.startedAt) || r.created_at - ms
      totals.runs++
      room.runs++
      totals[outcome]++
      room[outcome]++
      totals.ms += ms
      room.ms += ms
      totals.tokensIn += tin
      totals.tokensOut += tout
      room.tokensIn += tin
      room.tokensOut += tout
      const hour = startedAt >= start && startedAt < end ? new Date(startedAt).getHours() : startedAt < start ? 0 : 23
      byHour[hour].runs++
      byHour[hour].tokens += tin + tout
      const mid =
        typeof log.model === 'string' && log.model ? log.model.slice(0, 100) : (infos.get(r.room_id)?.last_model ?? '')
      if (mid) a.models.set(mid, (a.models.get(mid) ?? 0) + 1)
      const mkey = mid || '(알 수 없음)'
      const mm = byModel.get(mkey) ?? { label: mid ? idLabel(room.engine, mid) : '알 수 없음', tokens: 0 }
      mm.tokens += tin + tout
      byModel.set(mkey, mm)
      if (Array.isArray(log.entries)) {
        for (const e of log.entries as Array<Record<string, unknown>>) {
          if (!e || e.kind !== 'permission') continue
          if (e.status === 'ok') {
            totals.approvalsAsked++
            totals.approvalsAllowed++
          } else if (e.status === 'error') {
            totals.approvalsAsked++
            totals.approvalsDenied++
          }
        }
      }
      const ch = log.changes as Record<string, unknown> | undefined
      if (ch && ch.state === 'ok' && Array.isArray(ch.files)) {
        for (const f of ch.files as Array<Record<string, unknown>>) {
          if (!f || typeof f.path !== 'string') continue
          a.files.set(f.path, typeof f.status === 'string' ? f.status : 'M')
          filesAll.add(`${room.cwd.toLowerCase()}|${f.path}`)
        }
        if (Array.isArray(ch.reverted) && ch.reverted.length) totals.reverted++
      }
      timeline.push({
        roomId: room.roomId,
        roomName: room.name,
        engine: room.engine,
        at: startedAt,
        label: (lastPrompt.get(r.room_id) ?? '').slice(0, 60),
        ms,
        outcome
      })
    }
  }

  totals.files = filesAll.size
  // a log's costUsd is the conversation's running total: the day's cost is the sum of each run's rise (rooms.costDelta)
  for (const [id, c] of runCosts(start, end)) if (accs.has(id)) totals.costUsd += c
  const roomsOut: CcDailyRoom[] = [...accs.values()].map((a) => {
    const entries = [...a.files.entries()]
    return {
      ...a.room,
      models: [...a.models.entries()].sort((x, y) => y[1] - x[1]).map(([id]) => idLabel(a.room.engine, id)),
      startedWith: a.firstUser,
      lastStatus: a.lastAssist,
      files: entries.slice(0, 8).map(([path, status]) => ({ path, status: status as 'A' | 'M' | 'D' | 'T' })),
      filesTotal: entries.length
    }
  })
  roomsOut.sort((x, y) => y.runs + y.questions - (x.runs + x.questions) || y.ms - x.ms)
  timeline.sort((x, y) => x.at - y.at)

  const out: CcDailySummary = {
    date,
    engine: engine ?? null,
    totals,
    rooms: roomsOut,
    timeline,
    byHour,
    byModel: [...byModel.values()].filter((m) => m.tokens > 0).sort((x, y) => y.tokens - x.tokens),
    truncated,
    markdown: ''
  }
  out.markdown = dailyMarkdown(out)
  return out
}

/** dates with activity in the last 60 days (runs = finished runs, questions = typed user messages) */
export function dailyDays(engineIn: unknown): CcDailyDay[] {
  const engine = checkDailyEngine(engineIn)
  const ew = engineWhere(engine)
  const n = new Date()
  const since = new Date(n.getFullYear(), n.getMonth(), n.getDate() - 59).getTime()
  const rows = getDb()
    .prepare(
      `SELECT date(m.created_at / 1000, 'unixepoch', 'localtime') AS d,
              sum(m.role = 'log') AS runs, sum(m.role = 'user') AS questions
         FROM cc_messages m JOIN cc_rooms r ON r.id = m.room_id
        WHERE m.created_at >= ? AND m.role IN ('log','user')${ew.sql}
        GROUP BY d ORDER BY d DESC`
    )
    .all(since, ...ew.args) as Array<{ d: string; runs: number; questions: number }>
  return rows.filter((r) => DAY_RE.test(r.d)).map((r) => ({ date: r.d, runs: r.runs, questions: r.questions }))
}

// ---------- Markdown report ----------
const fmtDur = (ms: number): string => {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}초`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m}분 ${s % 60}초` : `${Math.floor(m / 60)}시간 ${m % 60}분`
}
const fmtNum = (n: number): string => n.toLocaleString('ko-KR')
const hm = (t: number): string => `${pad(new Date(t).getHours())}:${pad(new Date(t).getMinutes())}`
const ENGINE_NAME: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }
const KIND: Record<string, string> = { A: '추가', M: '수정', D: '삭제', T: '변경' }
const OUT_ICON = { ok: '✅', error: '❌', stopped: '⏹' }
const cell = (s: string): string => s.replace(/\|/g, '\\|').replace(/\s+/g, ' ')

export function dailyMarkdown(s: CcDailySummary): string {
  const [y, m, d] = s.date.split('-').map(Number)
  const wd = WEEKDAY[new Date(y, m - 1, d).getDay()]
  const t = s.totals
  const out: string[] = [`# 한 일 요약 · ${m}월 ${d}일 (${wd})`, '']
  if (s.engine) out.push(`범위: ${s.engine === 'team' ? 'AI 회의' : ENGINE_NAME[s.engine]}`, '')
  if (!t.runs && !t.questions && !t.scheduled) return [...out, '이 날은 기록이 없어요.', ''].join('\n')
  out.push('## 한눈에 보기', '', '| 항목 | 값 |', '| --- | --- |')
  out.push(`| 질문 | ${fmtNum(t.questions)}개 |`)
  out.push(`| 실행 | ${fmtNum(t.runs)}번 (완료 ${t.ok} · 오류 ${t.error} · 중지 ${t.stopped}) |`)
  out.push(`| 작업 시간 | ${fmtDur(t.ms)} |`)
  out.push(`| 토큰 | 입력 ${fmtNum(t.tokensIn)} · 출력 ${fmtNum(t.tokensOut)} |`)
  if (t.costUsd > 0) out.push(`| 추정 비용 (Claude, 참고용) | $${t.costUsd.toFixed(2)} |`)
  out.push(`| 바뀐 파일 | ${fmtNum(t.files)}개 |`)
  if (t.approvalsAsked)
    out.push(`| 승인 요청 | ${t.approvalsAsked}번 (허용 ${t.approvalsAllowed} · 거절 ${t.approvalsDenied}) |`)
  if (t.scheduled) out.push(`| 예약 실행 | ${t.scheduled}번 |`)
  if (t.reverted) out.push(`| 되돌리기 | ${t.reverted}번 |`)
  out.push('')
  out.push('## 방별 정리', '')
  for (const r of s.rooms) {
    out.push(`### ${r.name} (${r.team ? 'AI 회의' : ENGINE_NAME[r.engine]})`, '')
    out.push(`- 작업 폴더: \`${r.cwd}\``)
    if (r.models.length) out.push(`- 모델: ${r.models.join(', ')}`)
    out.push(
      `- 질문 ${r.questions} · 실행 ${r.runs} · 작업 시간 ${fmtDur(r.ms)} · 토큰 ${fmtNum(r.tokensIn)} / ${fmtNum(r.tokensOut)}`
    )
    if (r.startedWith) out.push(`- 시작한 일: ${r.startedWith}`)
    if (r.lastStatus) out.push(`- 마지막 상태: ${r.lastStatus}`)
    if (r.filesTotal) {
      out.push(`- 바뀐 파일 ${r.filesTotal}개:`)
      for (const f of r.files) out.push(`  - ${KIND[f.status] ?? '변경'} \`${f.path}\``)
      if (r.filesTotal > r.files.length) out.push(`  - 외 ${r.filesTotal - r.files.length}개`)
    }
    for (const e of r.errors) out.push(`- 오류: ${e}`)
    out.push('')
  }
  if (s.timeline.length) {
    out.push('## 시간순', '', '| 시각 | 방 | 한 일 | 걸린 시간 | 결과 |', '| --- | --- | --- | --- | --- |')
    for (const r of s.timeline)
      out.push(`| ${hm(r.at)} | ${cell(r.roomName)} | ${cell(r.label) || '-'} | ${fmtDur(r.ms)} | ${OUT_ICON[r.outcome]} |`)
    out.push('')
  }
  if (s.truncated) out.push('> 기록이 많아 앞쪽 5,000개만 계산했어요.', '')
  out.push('_AI Hub가 이 PC의 기록으로 만들었어요. 토큰은 CLI가 알려 준 값, 비용은 참고용 추정이에요._', '')
  return out.join('\n')
}

export async function dailySave(
  dateIn: unknown,
  engineIn: unknown
): Promise<{ ok: boolean; cancelled?: boolean; path?: string; error?: string }> {
  const s = dailySummary(dateIn, engineIn)
  const win = getMainWindow()
  const opts: Electron.SaveDialogOptions = {
    title: '한 일 요약 저장',
    defaultPath: join(app.getPath('documents'), `한일요약-${s.date}.md`),
    filters: [{ name: 'Markdown', extensions: ['md'] }],
    properties: ['showOverwriteConfirmation']
  }
  const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
  if (r.canceled || !r.filePath) return { ok: false, cancelled: true }
  const path = /\.(md|markdown|txt)$/i.test(r.filePath) ? r.filePath : `${r.filePath}.md`
  try {
    await writeFile(path, s.markdown, 'utf8')
    return { ok: true, path }
  } catch (e) {
    return { ok: false, error: `저장하지 못했어요: ${String((e as Error).message).slice(0, 200)}` }
  }
}
