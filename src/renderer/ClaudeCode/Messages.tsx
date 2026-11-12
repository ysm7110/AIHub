// [cc] Message rendering: markdown (no raw HTML), compact tool lines, permission cards, sent attachment chips.
import { memo } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { CcAttachmentInfo, CcDecision, CcMessage, CcPermissionRequest } from '../../shared/ipc'
import { fmtSize } from './drafts'

// Links must never navigate the app window; remote images are not loaded.
const mdComponents: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      title={href ? `${href}\n(앱 안에서는 열리지 않아요 · 우클릭으로 복사)` : undefined}
      onClick={(e) => e.preventDefault()}
    >
      {children}
    </a>
  ),
  img: ({ alt, src }) => <span className="cc-img">[이미지{alt ? `: ${alt}` : ''}{typeof src === 'string' ? ` ${src}` : ''}]</span>
}

export const MarkdownText = memo(function MarkdownText({ text }: { text: string }): React.JSX.Element {
  return (
    <div className="cc-md">
      <Markdown remarkPlugins={[remarkGfm]} components={mdComponents}>
        {text}
      </Markdown>
    </div>
  )
})

const STATUS_ICON = { running: '⏳', ok: '✓', error: '✗' } as const

function ToolLine({ m }: { m: CcMessage }): React.JSX.Element | null {
  const t = m.tool
  if (!t) return null
  return (
    <details className={`cc-tool ${t.status}`}>
      <summary>
        <span className="cc-tool-icon">🔧</span>
        <b>{t.name}</b>
        <span className="cc-tool-sum">{t.summary}</span>
        <span className="cc-tool-status">{STATUS_ICON[t.status]}</span>
      </summary>
      {t.result ? <div className="cc-tool-result">{t.result}</div> : <div className="cc-tool-result dim">결과 없음</div>}
    </details>
  )
}

/** File-name chips of a sent message (names only; the files themselves are not kept). */
function SentAttachments({ list }: { list: CcAttachmentInfo[] }): React.JSX.Element {
  return (
    <div className="cc-att-list cc-att-sent">
      {list.map((a, i) => (
        <span key={i} className={`cc-att-chip ${a.kind}`} title={`${a.name} · ${fmtSize(a.size)}`}>
          <span className="cc-att-icon">{a.kind === 'image' ? '🖼' : '📄'}</span>
          <span className="cc-att-name">{a.name}</span>
        </span>
      ))}
    </div>
  )
}

export const MessageItem = memo(function MessageItem({ m }: { m: CcMessage }): React.JSX.Element {
  switch (m.role) {
    case 'user':
      return (
        <div className="cc-msg cc-user">
          {m.text}
          {m.attachments?.length ? <SentAttachments list={m.attachments} /> : null}
        </div>
      )
    case 'assistant':
      return (
        <div className="cc-msg cc-assistant">
          <MarkdownText text={m.text} />
        </div>
      )
    case 'tool':
      return <ToolLine m={m} />
    case 'error':
      return <div className="cc-msg cc-error">{m.text}</div>
    default:
      return <div className="cc-msg cc-system">{m.text}</div>
  }
})

interface CardProps {
  req: CcPermissionRequest
  onAnswer: (decision: CcDecision) => void
}

export function PermissionCard({ req, onAnswer }: CardProps): React.JSX.Element {
  return (
    <div className="cc-perm-card" role="group" aria-label="도구 사용 허락 요청">
      <div className="cc-perm-title">
        🔐 Claude 가 <b>{req.toolName}</b> 도구를 쓰려고 해요
      </div>
      {req.summary && <div className="cc-perm-sum">{req.summary}</div>}
      {req.reason && <div className="cc-perm-reason">{req.reason}</div>}
      {req.detail && req.detail !== req.summary && <pre className="cc-perm-detail">{req.detail}</pre>}
      <div className="cc-perm-actions">
        <button className="cx-btn primary" onClick={() => onAnswer('allow')}>
          허용
        </button>
        <button className="cx-btn danger" onClick={() => onAnswer('deny')}>
          거절
        </button>
        <button className="cx-btn" onClick={() => onAnswer('allowAlways')} title="이 방에서는 이 도구를 다시 묻지 않아요">
          이 방에서 '{req.toolName}' 계속 허용
        </button>
      </div>
    </div>
  )
}
