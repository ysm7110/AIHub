// [phone] Pure parts of the phone page (no DOM, no React): texts, plain-text reading of an answer, order of the rooms.
import type { PhoneMessage, PhoneRoom, PhoneRoomView } from '../../shared/phoneApi'

export const fill = (text: string, n: number | string): string => text.replace('{n}', () => String(n))

/** 답을 기다리는 방이 위. The rest keeps the order it came in. */
export const sortRooms = (rooms: PhoneRoom[]): PhoneRoom[] => [
  ...rooms.filter((r) => r.state === 'waiting'),
  ...rooms.filter((r) => r.state !== 'waiting')
]

/** Only the newest messages arrive each time. Older ones already on the page stay, so the text being read does not jump. */
export function mergeMessages(old: PhoneMessage[], view: PhoneRoomView): PhoneMessage[] {
  const first = view.messages[0]
  if (!view.more || !first) return view.messages
  return [...old.filter((m) => m.id < first.id), ...view.messages]
}

/** Characters that can make a command look different from what it is (direction marks, invisible ones) are written out. */
export const showHidden = (text: string): string =>
  text.replace(
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2800\p{Default_Ignorable_Code_Point}\p{Cf}\p{Zl}\p{Zp}\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/gu,
    (c) => `[U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`
  )

export type Block = { code: boolean; text: string }
/** ``` fences become code blocks, everything else stays as it is. An open fence (still being written) runs to the end. */
export function blocks(text: string): Block[] {
  const out: Block[] = []
  let lines: string[] = []
  let fence = ''
  const flush = (code: boolean): void => {
    const t = code ? lines.join('\n') : lines.join('\n').replace(/^\n+/, '').trimEnd()
    if (t) out.push({ code, text: t })
    lines = []
  }
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const mark = /^\s*(`{3,}|~{3,})(.*)$/.exec(line)
    if (!fence && mark && !(mark[1][0] === '`' && mark[2].includes('`'))) {
      flush(false)
      fence = mark[1]
    } else if (fence && mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) {
      flush(true)
      fence = ''
    } else lines.push(line)
  }
  flush(!!fence)
  return out
}

/** The address a tap would open, or null when it must stay plain text. https only; no "name@" part (it can hide the real site). */
export function safeUrl(raw: string): string | null {
  try {
    const u = new URL(raw)
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null
  } catch {
    return null
  }
}

export type Piece = { kind: 'text' | 'code' | 'link'; text: string }
// `code` | ![alt](target) | [label](target) | bare https address
const INLINE = /`([^`\n]+)`|(!?)\[([^\]\n]*)\]\(<?([^()\s>]+(?:\([^()\s]*\)[^()\s>]*)*)>?(?:\s+"[^"\n]*")?\)|https:\/\/[\x21\x23-\x3b\x3d\x3f-\x5f\x61-\x7e]+/g

/** Inline pieces. A link always shows its real address; files, pictures and http stay letters. */
export function pieces(text: string, picture: string): Piece[] {
  const out: Piece[] = []
  const add = (kind: Piece['kind'], t: string): void => {
    if (!t) return
    const last = out[out.length - 1]
    if (kind === 'text' && last?.kind === 'text') last.text += t
    else out.push({ kind, text: t })
  }
  let at = 0
  for (const m of text.matchAll(INLINE)) {
    add('text', text.slice(at, m.index))
    at = m.index + m[0].length
    if (m[1] !== undefined) add('code', m[1])
    else if (m[4] !== undefined) {
      const url = m[2] ? null : safeUrl(m[4])
      const label = m[2] ? `${picture}: ${m[3]}` : m[3]
      if (url && (label === m[4] || label === url || !label)) add('link', url)
      else {
        add('text', `${label} (`)
        add(url ? 'link' : 'text', url ?? m[4])
        add('text', ')')
      }
    } else {
      // punctuation after a bare address is not part of it
      const raw = m[0].replace(/[.,;:!?'*_)\]}]+$/, '')
      const url = safeUrl(raw)
      add(url ? 'link' : 'text', url ?? raw)
      add('text', m[0].slice(raw.length))
    }
  }
  add('text', text.slice(at))
  return out
}
