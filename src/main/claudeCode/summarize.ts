// [cc] Short, human-readable summaries of tool inputs/results for the chat UI and permission cards.
import { basename } from 'node:path'
import { EXT_TOOL_PREFIX } from '../extTools/serverCore'

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const oneLine = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}
const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)}\n…(${s.length - max}자 더)` : s)

export function summarizeToolInput(name: string, input: Record<string, unknown>): { summary: string; detail?: string } {
  // 외부 도구: the values stand on the approval card only, never in the log, the saved tool line or a sub-agent's row
  if (name.startsWith(EXT_TOOL_PREFIX)) return { summary: '' }
  const file = str(input.file_path) || str(input.notebook_path) || str(input.path)
  switch (name) {
    case 'Bash':
    case 'PowerShell': {
      const cmd = str(input.command)
      // the model's own one-line note is shown only when it is in Korean (the person does not read English): an
      // English note gives way to the command itself
      // (judged on what is shown; a Korean file name inside an English sentence does not make it Korean)
      const note = oneLine(str(input.description), 100)
      const ko = (note.match(/[가-힣]/g) ?? []).length
      const en = (note.match(/[A-Za-z]/g) ?? []).length
      return { summary: (ko > 0 && ko * 2 >= en && note) || oneLine(cmd, 100) || note, detail: clip(cmd, 2000) }
    }
    case 'Write':
      return { summary: basename(file) || file, detail: `${file}\n\n${clip(str(input.content), 800)}` }
    case 'Edit':
    case 'MultiEdit':
      return {
        summary: basename(file) || file,
        detail: input.old_string !== undefined
          ? `${file}\n\n- ${clip(str(input.old_string), 400)}\n+ ${clip(str(input.new_string), 400)}`
          : file
      }
    case 'Read':
    case 'NotebookEdit':
      return { summary: basename(file) || file, detail: file }
    case 'Grep':
    case 'Glob':
      return { summary: oneLine(`${str(input.pattern)}${file ? `  (${file})` : ''}`, 120) }
    case 'WebFetch':
      return { summary: oneLine(str(input.url), 120) }
    case 'WebSearch':
      return { summary: oneLine(str(input.query), 120) }
    case 'Task':
    case 'Agent':
      return { summary: oneLine(str(input.description) || str(input.prompt), 100) }
    case 'TodoWrite':
      return { summary: `할 일 ${Array.isArray(input.todos) ? input.todos.length : 0}개` }
    // the CLI's newer to-do tools (one task per call; the whole list is on the 진행판)
    case 'TaskCreate':
      return { summary: oneLine(str(input.subject) || str(input.description), 100) }
    case 'TaskUpdate': {
      const state = { pending: '대기', in_progress: '하는 중', completed: '완료', deleted: '삭제' }[str(input.status)]
      const id = typeof input.taskId === 'string' || typeof input.taskId === 'number' ? `#${input.taskId}` : ''
      return { summary: oneLine([id, state && `→ ${state}`, str(input.subject)].filter(Boolean).join(' '), 100) }
    }
    case 'TaskList':
      return { summary: '' }
    case 'TaskGet':
      return { summary: typeof input.taskId === 'string' || typeof input.taskId === 'number' ? `#${input.taskId}` : '' }
    case 'ToolSearch':
      // "select:mcp__server__tool,…" (names the app's own log shows in Korean later) says nothing to the person
      return { summary: /^select:/i.test(str(input.query)) ? '' : oneLine(str(input.query), 100) }
    // 질문 카드 / 계획 카드 (shown as cards; this is only the one-line form for the progress log)
    case 'AskUserQuestion': {
      const qs = Array.isArray(input.questions) ? input.questions : []
      const first = qs[0] && typeof qs[0] === 'object' ? str((qs[0] as Record<string, unknown>).question) : ''
      return { summary: oneLine(first + (qs.length > 1 ? ` 외 ${qs.length - 1}개` : ''), 100) }
    }
    case 'ExitPlanMode':
      return { summary: '계획 보여 주기' }
    case 'EnterPlanMode':
      return { summary: '계획 세우기 시작' }
    default: {
      const first = file || str(input.url) || str(input.query) || str(input.description) || str(input.command)
      let json = ''
      try {
        json = JSON.stringify(input, null, 2)
      } catch {
        /* ignore */
      }
      return { summary: oneLine(first || json, 100), detail: clip(json, 1500) }
    }
  }
}

/** tool_result content (string or content blocks) -> one short line. */
export function summarizeToolResult(content: unknown, isError: boolean): string {
  let text = ''
  if (typeof content === 'string') text = content
  else if (Array.isArray(content)) {
    text = content
      .map((b) => (b && typeof b === 'object' && (b as { type?: string }).type === 'text' ? str((b as { text?: unknown }).text) : ''))
      .join('\n')
  }
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (isError) return oneLine(lines.join(' '), 300)
  if (!lines.length) return ''
  return oneLine(lines[0], 160) + (lines.length > 1 ? ` (+${lines.length - 1}줄)` : '')
}
