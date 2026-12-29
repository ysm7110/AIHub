// [cc/team] How a meeting remark reads on the screen and in the exported file. The stored text keeps the mark: main
// decides from it when the meeting ends (saysDone in main/claudeCode/team.ts).

/** with its own bold / italic marks, never those of the words before it */
const END_MARK_RE = /(\*\*|__|\*|_)?\[끝\]\1[.!]?$/

/** the remark without the closing "[끝]" the app asks the participants to write (only at the very end) */
export function remarkText(text: string): string {
  const t = text.trimEnd()
  const cut = t.replace(END_MARK_RE, '')
  if (cut === t) return text
  return cut.trimEnd() || '더 할 말이 없어요.'
}
