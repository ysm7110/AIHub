// [cc] 작업실 drawing parts shared by the 작업실 view (Workroom.tsx), the "내 답 필요 · 문제" chip (WrAlert.tsx) and the
// room list marks (RoomList.tsx): the inline line icons and the AI marks (resources/ai-*.png).
import { useState } from 'react'
import type { CcEngine, CcWrNode } from '../../shared/ipc'
import './workroom.css'

export type T = (key: string, vars?: Record<string, string | number>) => string

// ---------- icons (inline line icons, as in docs/mockups/workroom.html) ----------

/** svg inner parts: p = path d, c = circle [cx, cy, r], r = rect [x, y, w, h, rx] */
interface Shape {
  p?: string[]
  c?: [number, number, number][]
  r?: [number, number, number, number, number][]
  /** thicker strokes (the three dots of 대기 중) */
  bold?: boolean
}
export const SHAPES = {
  // states
  work: { p: ['M21 12a9 9 0 1 1-6.2-8.6'] },
  wait: { p: ['M4 4h16v12H10l-6 5z', 'M9.8 8.5a2.2 2.2 0 1 1 3.4 1.8c-.7.5-1.2.9-1.2 1.6M12 13.9v.1'] },
  error: { p: ['M12 3l10 18H2z', 'M12 10v5M12 17.9v.1'] },
  ready: { p: ['M6 12v.1M12 12v.1M18 12v.1'], bold: true },
  done: { c: [[12, 12, 9]], p: ['M8 12.5l3 3 5-6'] },
  // view
  chev: { p: ['M9 6l6 6-6 6'] },
  folder: { p: ['M3 7h6l2 2h10v10H3z'] },
  todo: { p: ['M4 7l2 2 3-3M13 7h7M4 16l2 2 3-3M13 16h7'] },
  outside: { p: ['M14 4h6v6M20 4l-9 9', 'M18 14v6H4V6h6'] },
  // AI marks when resources/ai-*.png cannot be used
  aiClaude: { p: ['M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6L5.6 18.4'] },
  aiCodex: { p: ['M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9z', 'M12 9v6'] },
  aiAntigravity: { p: ['M4 20L12 4l8 16', 'M8.5 14h7'] },
  // agent icons a person may register (config/workroom.default.json agentIcons)
  compass: { c: [[12, 12, 9]], p: ['M15.5 8.5l-2 5-5 2 2-5z'] },
  palette: { p: ['M12 3a9 9 0 1 0 0 18c1.4 0 2-.9 2-2 0-1.4 1-2 2.4-2H18a3 3 0 0 0 3-3c0-5-4-9-9-9z', 'M7.5 11.5v.1M10 7.5v.1M14.5 7.5v.1'] },
  bars: { p: ['M5 20V11M12 20V4M19 20v-6'] },
  search: { c: [[11, 11, 6]], p: ['M16 16l4 4'] },
  bot: { r: [[5, 8, 14, 10, 2]], p: ['M12 8V5M9.5 12.5v1M14.5 12.5v1'] },
  window: { r: [[3, 5, 18, 14, 2]], p: ['M3 9h18'] },
  globe: { c: [[12, 12, 9]], p: ['M3 12h18', 'M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18'] },
  chat: { p: ['M4 5h16v11H10l-5 4v-4H4z'] },
  code: { p: ['M9 8l-4 4 4 4M15 8l4 4-4 4'] },
  list: { p: ['M8 7h12M8 12h12M8 17h12M4 7v.1M4 12v.1M4 17v.1'] },
  wrench: { p: ['M14.5 6.5a4 4 0 0 0-5 5L4 17l3 3 5.500-5.500a4 4 0 0 0 5-5l-2.500 2.500-2.500-2.500z'] },
  box: { p: ['M4 8l8-4 8 4v8l-8 4-8-4z', 'M4 8l8 4 8-4M12 12v8'] },
  coin: { c: [[12, 12, 9]], p: ['M14.500 9.500c-.500-1-1.500-1.500-2.500-1.500-1.500 0-2.500.800-2.500 2s1 1.700 2.500 2 2.500.800 2.500 2-1 2-2.500 2c-1 0-2-.500-2.500-1.500M12 6.500V8M12 16v1.500'] }
} satisfies Record<string, Shape>
export type IconName = keyof typeof SHAPES

export function WrIcon({ name }: { name: IconName }): React.JSX.Element {
  const s: Shape = SHAPES[name]
  return (
    <svg className={`wr-i${s.bold ? ' bold' : ''}`} viewBox="0 0 24 24" aria-hidden>
      {s.c?.map((c) => <circle key={c.join()} cx={c[0]} cy={c[1]} r={c[2]} />)}
      {s.r?.map((r) => <rect key={r.join()} x={r[0]} y={r[1]} width={r[2]} height={r[3]} rx={r[4]} />)}
      {s.p?.map((d) => <path key={d} d={d} />)}
    </svg>
  )
}

// ---------- AI marks ----------

// resources/ai-claude.png, ai-codex.png, ai-antigravity.png: picked up at build time when the files exist (Vite
// copies them into the renderer bundle, so the packaged app needs nothing else). A missing or unreadable file falls
// back to the inline line marks above.
const AI_FILES = import.meta.glob('../../../resources/ai-*.png', { eager: true, query: '?url', import: 'default' }) as Record<string, string>
const AI_IMG: Partial<Record<CcEngine, string>> = {}
for (const [path, url] of Object.entries(AI_FILES)) {
  const m = /ai-(claude|codex|antigravity)\.png$/.exec(path)
  if (m && typeof url === 'string') AI_IMG[m[1] as CcEngine] = url
}
const AI_SVG: Record<CcEngine, IconName> = { claude: 'aiClaude', codex: 'aiCodex', antigravity: 'aiAntigravity' }
/** pictures that failed to load in this session */
const brokenImg = new Set<string>()

export function Avatar({ node, t }: { node: Pick<CcWrNode, 'engine' | 'icon'>; t: T }): React.JSX.Element {
  const src = AI_IMG[node.engine]
  const [, redraw] = useState(0)
  if (node.icon && node.icon in SHAPES) {
    return (
      <span className="wr-av">
        <WrIcon name={node.icon as IconName} />
      </span>
    )
  }
  const name = t(`name.${node.engine}`)
  if (src && !brokenImg.has(src)) {
    return (
      <span className="wr-av img" title={name}>
        <img
          src={src}
          alt={name}
          draggable={false}
          onError={() => {
            brokenImg.add(src)
            redraw((n) => n + 1)
          }}
        />
      </span>
    )
  }
  return (
    <span className={`wr-av ai-${node.engine}`} title={name}>
      <WrIcon name={AI_SVG[node.engine]} />
    </span>
  )
}
