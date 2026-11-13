// [cc] One way to draw an icon in the Claude Code / Codex / Antigravity / AI 회의 screens (lucide-react).
// Display only: strings that are stored or shared with main (labels.ts, exported Markdown, DB rows) keep their text.
//   <Ic icon={Paperclip} />          inside a button next to text, or a small mark  (14px)
//   <Ic icon={Settings} size="md" /> a button that is only an icon                   (16px)
// The colour follows the text (currentColor). Icons are decoration: the button itself carries title / aria-label.
import type { LucideIcon } from 'lucide-react'

const SIZE = { xs: 12, sm: 14, md: 16 } as const

interface Props {
  icon: LucideIcon
  size?: keyof typeof SIZE
  className?: string
}

export function Ic({ icon: Icon, size = 'sm', className }: Props): React.JSX.Element {
  return <Icon className={`cc-ic${className ? ` ${className}` : ''}`} size={SIZE[size]} strokeWidth={1.75} aria-hidden />
}
