// [cc] Short, human-readable summaries of tool inputs/results for the chat UI and permission cards.
import { basename } from 'node:path'

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const oneLine = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}
const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)}\n…(${s.length - max}자 더)` : s)

export function summarizeToolInput(name: string, input: Record<string, unknown>): { summary: string; detail?: string } {
  const file = str(input.file_path) || str(input.notebook_path) || str(input.path)
  switch (name) {
    case 'Bash':
    case 'PowerShell': {
      const cmd = str(input.command)
      return { summary: oneLine(str(input.description) || cmd, 100), detail: clip(cmd, 2000) }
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
