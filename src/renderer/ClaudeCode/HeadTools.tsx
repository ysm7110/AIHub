// [cc] Chat header chips (대화 용량, 모델, 권한 …) as one group. In a wide pane they sit in the header row as they
// are. In a narrow pane (2~3칸 분할; see "@container cc-chat" in claude-code.css) the group is folded behind a "⋯"
// button and opens as a second header row, so the room name stays readable and nothing overlaps.
// Display only: the chips themselves (and what they do) are the caller's children.
import { useState } from 'react'
import { Ellipsis } from 'lucide-react'
import { Ic } from './icons'

interface Props {
  /** shown as a dot on "⋯" while folded (대화 용량 warning) */
  level?: '' | 'warn' | 'danger'
  /** what is behind "⋯", for the tooltip (e.g. "모델 · 권한 · 대화 용량") */
  label: string
  children: React.ReactNode
}

export function HeadTools({ level = '', label, children }: Props): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        className={`cc-icon cc-head-more${open ? ' on' : ''}${level ? ` ${level}` : ''}`}
        title={`${label} ${open ? '접기' : '보기'}`}
        aria-label={`${label} ${open ? '접기' : '보기'}`}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Ic icon={Ellipsis} size="md" />
      </button>
      <div className={`cc-head-tools${open ? ' open' : ''}`}>{children}</div>
    </>
  )
}
