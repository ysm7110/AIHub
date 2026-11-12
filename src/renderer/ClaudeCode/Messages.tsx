// [cc] Message rendering: markdown (no raw HTML), compact tool lines, permission cards, sent attachment chips.
import { memo } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { CcAttachmentInfo, CcDecision, CcMessage, CcPermissionRequest } from '../../shared/ipc'
import { fmtSize } from './drafts'
import { goToRoom } from './nav'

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
        <div className={`cc-msg cc-user${m.scheduled ? ' scheduled' : ''}${m.midRun ? ' midrun' : ''}`} data-mid={m.id}>
          {m.scheduled && (
            <span className="cc-sched-tag" title="예약 실행으로 보낸 메시지">
              ⏰ 예약 실행
            </span>
          )}
          {m.midRun && (
            <span
              className="cc-sched-tag cc-midrun-tag"
              title={
                m.midRun === 'deny'
                  ? '승인 요청을 거절하면서 이 메시지를 이유로 전달했어요'
                  : 'AI 가 작업하는 중에 보내 다음 단계에 반영된 메시지'
              }
            >
              {m.midRun === 'deny' ? '✋ 거절하며 전달' : '↪ 작업 중 전송'}
            </span>
          )}
          {m.text}
          {m.attachments?.length ? <SentAttachments list={m.attachments} /> : null}
        </div>
      )
    case 'assistant':
      return (
        <div className="cc-msg cc-assistant" data-mid={m.id}>
          <MarkdownText text={m.text} />
        </div>
      )
    case 'tool':
      return <ToolLine m={m} />
    case 'error':
      return <div className="cc-msg cc-error">{m.text}</div>
    default:
      if (m.link) {
        const l = m.link
        return (
          <div className="cc-msg cc-system cc-link-msg">
            {m.text}{' '}
            <button className="cx-btn" onClick={() => goToRoom(l.roomId, l.engine)}>
              {l.dir === 'to' ? '이어간 방 열기 →' : '← 원래 방 열기'}
            </button>
          </div>
        )
      }
      return <div className="cc-msg cc-system">{m.text}</div>
  }
})

interface CardProps {
  req: CcPermissionRequest
  onAnswer: (decision: CcDecision) => void
  /** show "sending a message refuses this card with it" (Claude, 바로 끼워 넣기) */
  replyHint?: boolean
}

export function PermissionCard({ req, onAnswer, replyHint }: CardProps): React.JSX.Element {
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
      {replyHint && (
        <div className="cc-perm-hint">💬 아래 입력창에 메시지를 보내면 이 요청을 거절하고, 그 메시지를 이유로 Claude 에게 전해요.</div>
      )}
    </div>
  )
}
