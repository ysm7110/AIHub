// [cc] "Markdown으로 내보내기": room info + messages as one .md file, saved where the user picks (main save dialog).
// Attachments are listed by file name only; a run log becomes one summary line (tokens, changed files).
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, dialog } from 'electron'
import type { CcEngine, CcMessage, CcRoom, CcRunLog } from '../../shared/ipc'
import { getMainWindow } from '../windows/mainWindow'
import { idLabel, settingLabel } from './models'
import * as rooms from './rooms'

const ENGINE_NAME: Record<CcEngine, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }
const SPEAKER: Record<CcEngine, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }

const pad = (n: number): string => String(n).padStart(2, '0')
const day = (t: number): string => {
  const d = new Date(t)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const stamp = (t: number): string => {
  const d = new Date(t)
  return `${day(t)} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const fmtTok = (n: number): string => n.toLocaleString('ko-KR')
const dur = (ms: number): string => {
  const s = Math.round(ms / 1000)
  return s < 60 ? `${s}초` : `${Math.floor(s / 60)}분 ${s % 60}초`
}

/** Windows-safe file name part (no reserved characters / trailing dots), never empty. */
export function safeFileName(name: string): string {
  const s = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 60)
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s) || !s ? '대화' : s
}

function modelOf(room: CcRoom): string {
  // exact versioned name: "Opus 5.5 (opus → claude-opus-5-5)", "기본 모델 · 지금은 …", "Fable 5.2 (claude-fable-5-2)"
  const model = settingLabel(room, room.lastModel)
  return room.effort === 'default' ? model : `${model} · 추론 ${room.effort}`
}

function logLine(log: CcRunLog, engine?: CcEngine): string {
  const outcome = log.outcome === 'ok' ? '완료' : log.outcome === 'stopped' ? '중지' : '오류'
  const parts = [`실행 ${outcome}`, dur(log.durationMs)]
  if (log.model) parts.push(engine ? idLabel(engine, log.model) : log.model)
  if (log.effort) parts.push(`추론 ${log.effort}`)
  if (log.tokensIn !== undefined || log.tokensOut !== undefined)
    parts.push(`토큰 입력 ${fmtTok(log.tokensIn ?? 0)} · 출력 ${fmtTok(log.tokensOut ?? 0)}`)
  const c = log.changes
  if (c?.state === 'ok') parts.push(c.total ? `바뀐 파일 ${c.total}개 (+${c.add} −${c.del})` : '바뀐 파일 없음')
  return `> ⚙ ${parts.join(' · ')}`
}

/** Quote a block of plain text so it can't break the Markdown structure (user text, errors). */
const quote = (s: string): string =>
  s
    .split(/\r?\n/)
    .map((l) => `> ${l}`)
    .join('\n')

export function roomMarkdown(room: CcRoom, messages: CcMessage[]): string {
  const out: string[] = [
    `# ${room.name}`,
    '',
    `- 엔진: ${ENGINE_NAME[room.engine]}`,
    `- 모델: ${modelOf(room)}`,
    `- 작업 폴더: \`${room.cwd}\``,
    `- 내보낸 시각: ${stamp(Date.now())}`,
    ''
  ]
  // tool lines of a turn that has a run log are folded into that log's one-line summary (as in the chat)
  const turnOf: number[] = []
  const withLog = new Set<number>()
  let turn = -1
  for (const m of messages) {
    if (m.role === 'user') turn++
    turnOf.push(turn)
    if (m.role === 'log') withLog.add(turn)
  }
  messages.forEach((m, i) => {
    switch (m.role) {
      case 'user':
        out.push('---', '', `## 나 · ${stamp(m.createdAt)}`, '', m.text || '(내용 없음)')
        if (m.attachments?.length) out.push('', `첨부: ${m.attachments.map((a) => `\`${a.name}\``).join(', ')}`)
        out.push('')
        break
      case 'assistant':
        out.push(`## ${SPEAKER[room.engine]} · ${stamp(m.createdAt)}`, '', m.text, '')
        break
      case 'tool':
        if (m.tool && !withLog.has(turnOf[i])) out.push(`> 🔧 ${m.tool.name}${m.tool.summary ? `: ${m.tool.summary.replace(/\s+/g, ' ')}` : ''}`, '')
        break
      case 'log':
        if (m.log) out.push(logLine(m.log, room.engine), '')
        break
      case 'error':
        out.push(quote(`오류: ${m.text}`), '')
        break
      default:
        if (m.text) out.push(quote(m.text), '')
    }
  })
  return out.join('\n').replace(/\n{3,}/g, '\n\n')
}

export async function exportRoom(roomId: string): Promise<{ ok: boolean; cancelled?: boolean; path?: string; error?: string }> {
  const room = rooms.getRoom(roomId)
  if (!room) return { ok: false, error: '방을 찾을 수 없어요.' }
  const win = getMainWindow()
  const opts: Electron.SaveDialogOptions = {
    title: 'Markdown으로 내보내기',
    defaultPath: join(app.getPath('documents'), `${safeFileName(room.name)}-${day(Date.now())}.md`),
    filters: [{ name: 'Markdown', extensions: ['md'] }],
    properties: ['showOverwriteConfirmation']
  }
  const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
  if (r.canceled || !r.filePath) return { ok: false, cancelled: true }
  const path = /\.(md|markdown|txt)$/i.test(r.filePath) ? r.filePath : `${r.filePath}.md`
  try {
    await writeFile(path, roomMarkdown(room, rooms.allMessages(roomId)), 'utf8')
    return { ok: true, path }
  } catch (e) {
    return { ok: false, error: `저장하지 못했어요: ${String((e as Error).message).slice(0, 200)}` }
  }
}
