// [cc] Message rendering: markdown (rich/RichMarkdown: Streamdown, no raw HTML), compact tool lines, permission cards, sent attachment chips.
import { Fragment, lazy, memo, Suspense, useEffect, useState } from 'react'
import {
  CC_RULE_MATCH_MAX,
  type CcAiExplain,
  type CcAttachmentInfo,
  type CcDecision,
  type CcMessage,
  type CcPermissionDiff,
  type CcPermissionRequest,
  type CcRule,
  type CcRuleAction
} from '../../shared/ipc'
import { attachIcon, editPicture, fmtSize, setPrefill } from './drafts'
import { useCc } from './store'
import {
  AlarmClock,
  ArrowLeft,
  ArrowRight,
  Check,
  CornerDownRight,
  Download,
  ExternalLink,
  FolderInput,
  FolderOpen,
  PenLine,
  Hand,
  Hourglass,
  Languages,
  Timer,
  LockKeyhole,
  ScanSearch,
  Settings,
  TriangleAlert,
  Wrench,
  X
} from 'lucide-react'
import { Ic } from './icons'
import approvalCfg from './approval.config.json'
import { toolVerb } from './labels'
import { goToRoom } from './nav'
import { ReviewCard } from './Review'
import { UnityCheckCard } from './UnityCheck'
import blenderText from '../../../config/blender.default.json'
import extText from '../../../config/external-tools-text.default.json'

interface TextProps {
  text: string
  /** true = live bubble, false = finished message. Absent: detected from the text still changing. */
  streaming?: boolean
}

/** Shown for a moment until the rich renderer is loaded (and if it ever fails to load): the text as it is. */
function PlainText({ text }: TextProps): React.JSX.Element {
  return <div style={{ whiteSpace: 'pre-wrap' }}>{text}</div>
}

// The rich renderer (Streamdown) is a separate chunk, fetched once as soon as the app starts.
const richLoad = import('./rich/RichMarkdown').then(
  (m) => ({ default: m.RichMarkdown as React.ComponentType<TextProps> }),
  () => ({ default: PlainText as React.ComponentType<TextProps> })
)
const RichMarkdown = lazy(() => richLoad)

/**
 * Assistant text. Rendering lives in rich/RichMarkdown.tsx (diagrams, charts, math, tables, highlighted code;
 * links never navigate, images are never loaded).
 */
export const MarkdownText = memo(function MarkdownText({ text, streaming }: TextProps): React.JSX.Element {
  return (
    <Suspense fallback={<PlainText text={text} />}>
      <RichMarkdown text={text} streaming={streaming} />
    </Suspense>
  )
})

const STATUS_ICON = { running: Hourglass, ok: Check, error: X } as const

function ToolLine({ m }: { m: CcMessage }): React.JSX.Element | null {
  const t = m.tool
  if (!t) return null
  return (
    <details className={`cc-tool ${t.status}`}>
      <summary>
        <span className="cc-tool-icon">
          <Ic icon={Wrench} />
        </span>
        <b>{t.name.startsWith('mcp__aihub-tools__') ? toolVerb(t.name) : t.name}</b>
        <span className="cc-tool-sum">{t.summary}</span>
        <span className="cc-tool-status">
          <Ic icon={STATUS_ICON[t.status]} />
        </span>
      </summary>
      {t.result ? <div className="cc-tool-result">{t.result}</div> : <div className="cc-tool-result dim">결과 없음</div>}
    </details>
  )
}

/** Sent pictures (small copy kept with the message; click = bigger / smaller) + file-name chips of other files. */
function SentAttachments({ list, roomId }: { list: CcAttachmentInfo[]; roomId: string }): React.JSX.Element {
  const [big, setBig] = useState<number | null>(null)
  // [수정] only where the AI can draw (Codex rooms)
  const canDraw = useCc().rooms.find((r) => r.id === roomId)?.engine === 'codex'
  const pics = list.map((a, i) => ({ a, i })).filter(({ a }) => a.kind === 'image' && a.preview)
  return (
    <div className="cc-att-list cc-att-sent">
      {pics.length > 0 && (
        <div className="cc-att-pics">
          {pics.map(({ a, i }) => (
            <span key={i} className="cc-att-picwrap">
              <img
                className={`cc-att-pic${big === i ? ' big' : ''}`}
                src={a.preview}
                alt={a.name}
                title={`${a.name} · ${fmtSize(a.size)} (누르면 ${big === i ? '작게' : '크게'})`}
                onClick={() => setBig(big === i ? null : i)}
              />
              {canDraw && a.preview && (
                <button
                  className="cx-btn cc-att-edit"
                  title="이 그림을 입력창에 첨부해요 (작은 사본이에요. 선명하게 고치려면 원본 파일을 첨부하세요)"
                  onClick={() => void editPicture(roomId, { dataUrl: a.preview as string, name: a.name })}
                >
                  <Ic icon={PenLine} size="xs" />
                  수정
                </button>
              )}
            </span>
          ))}
        </div>
      )}
      {list.filter((a) => !(a.kind === 'image' && a.preview)).map((a, i) => (
        <span key={i} className={`cc-att-chip ${a.kind}`} title={`${a.name} · ${fmtSize(a.size)}`}>
          <span className="cc-att-icon">
            <Ic icon={attachIcon(a.kind)} />
          </span>
          <span className="cc-att-name">{a.name}</span>
        </span>
      ))}
    </div>
  )
}

/** Data URLs of drawn pictures, kept while the app runs (key: message id + index; '' = file gone). */
const genImageCache = new Map<string, string>()

/** A picture the AI drew (Codex): shown in the chat with 저장 / 크게 보기 / 폴더. Main reads the file by message id. */
function GenImage({ m, index, name }: { m: CcMessage; index: number; name: string }): React.JSX.Element {
  const key = `${m.id}:${index}`
  const [src, setSrc] = useState<string | undefined>(genImageCache.get(key))
  const [note, setNote] = useState('')
  useEffect(() => {
    if (src !== undefined) return
    let alive = true
    window.hub
      .invoke('cc:genImage', { roomId: m.roomId, messageId: m.id, index })
      .then((r) => {
        genImageCache.set(key, r.dataUrl)
        if (alive) setSrc(r.dataUrl)
      })
      .catch(() => alive && setSrc(''))
    return () => {
      alive = false
    }
  }, [key, src, m.roomId, m.id, index])
  const req = { roomId: m.roomId, messageId: m.id, index }
  const engine = useCc().rooms.find((r) => r.id === m.roomId)?.engine
  const toProject = async (): Promise<void> => {
    setNote('')
    const r = await window.hub.invoke('cc:genImageToProject', req).catch(() => null)
    if (r?.ok && r.path) setNote(`프로젝트에 넣었어요: ${r.path}`)
    else if (r && !r.cancelled) setNote(r.error ?? '넣지 못했어요.')
  }
  // Codex room: attach and redraw there. Claude room: Claude asks its Codex helper again (it knows the path).
  const edit = (): void => {
    if (engine === 'codex') void editPicture(m.roomId, { messageId: m.id, index, generated: true })
    else setPrefill(m.roomId, `Codex 도우미에게 방금 그림(${name})을 이렇게 고쳐 달라고 해줘: `)
  }
  const save = async (): Promise<void> => {
    setNote('')
    const r = await window.hub.invoke('cc:genImageSave', req).catch(() => null)
    if (r?.ok && r.path) setNote(`저장했어요: ${r.path}`)
    else if (r && !r.cancelled) setNote(r.error ?? '저장하지 못했어요.')
  }
  const open = (folder: boolean): void => {
    void window.hub.invoke('cc:genImageOpen', { ...req, folder }).then((r) => {
      if (!r.ok) setNote('그림 파일을 찾지 못했어요 (지워졌을 수 있어요).')
    })
  }
  return (
    <figure className="cc-genimg">
      {src === undefined ? (
        <div className="cc-genimg-wait">그림 불러오는 중…</div>
      ) : src ? (
        <img src={src} alt={name} title="누르면 크게 보기" onClick={() => open(false)} />
      ) : (
        <div className="cc-genimg-wait">그림 파일을 찾지 못했어요 (지워졌을 수 있어요).</div>
      )}
      <figcaption>
        <button className="cx-btn" disabled={!src} onClick={() => void save()} title="원하는 위치에 그림 파일로 저장">
          <Ic icon={Download} size="xs" />
          저장
        </button>
        <button className="cx-btn" disabled={!src} onClick={() => open(false)} title="Windows 사진 앱으로 크게 보기">
          <Ic icon={ExternalLink} size="xs" />
          크게 보기
        </button>
        <button className="cx-btn" disabled={!src} onClick={() => open(true)} title="그림이 저장된 폴더 열기">
          <Ic icon={FolderOpen} size="xs" />
          폴더
        </button>
        <button
          className="cx-btn"
          disabled={!src}
          onClick={edit}
          title={
            engine === 'codex'
              ? '이 그림을 입력창에 첨부해요. 고칠 내용을 적어 보내면 Codex 가 새로 그려요'
              : '입력창에 수정 요청 문장을 넣어요. 고칠 내용을 적어 보내면 Claude 가 Codex 도우미에게 다시 부탁해요'
          }
        >
          <Ic icon={PenLine} size="xs" />
          수정
        </button>
        <button
          className="cx-btn"
          disabled={!src}
          onClick={() => void toProject()}
          title="방의 작업 폴더 안(Unity 면 Assets)에 그림 파일을 복사해요. 위치와 이름은 직접 정해요"
        >
          <Ic icon={FolderInput} size="xs" />
          프로젝트에 넣기
        </button>
        {note && <span className="cc-genimg-note">{note}</span>}
      </figcaption>
    </figure>
  )
}

/** System line of a revert that can still be undone once: [되돌리기 취소] (main confirms and restores). */
function RevertLine({ m }: { m: CcMessage }): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const undo = async (): Promise<void> => {
    if (!m.undoId) return
    setBusy(true)
    setError('')
    try {
      const r = await window.hub.invoke('cc:revertUndo', { roomId: m.roomId, undoId: m.undoId })
      if (!r.cancelled && r.error) setError(r.error)
    } catch (e) {
      setError(String((e as Error)?.message ?? e).replace(/^.*Error: /, ''))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="cc-msg cc-system cc-revert-msg">
      {m.text}{' '}
      <button
        className="cx-btn"
        disabled={busy}
        title="방금 되돌린 파일을 되돌리기 전 상태로 다시 돌려놓아요 (한 번만, 다음 실행을 시작하기 전까지)"
        onClick={() => void undo()}
      >
        되돌리기 취소
      </button>
      {error && <div className="cc-revert-err">{error}</div>}
    </div>
  )
}

export const MessageItem = memo(function MessageItem({ m }: { m: CcMessage }): React.JSX.Element {
  switch (m.role) {
    case 'user':
      return (
        <div className={`cc-msg cc-user${m.scheduled || m.keepAlive ? ' scheduled' : ''}${m.midRun ? ' midrun' : ''}`} data-mid={m.id}>
          {m.scheduled && (
            <span className="cc-sched-tag" title="예약 실행으로 보낸 메시지">
              <Ic icon={AlarmClock} size="xs" />
              예약 실행
            </span>
          )}
          {m.keepAlive && (
            <span className="cc-sched-tag cc-midrun-tag" title="자리를 비운 동안 캐시가 사라지지 않게 앱이 자동으로 보낸 짧은 메시지 (캐시 만료 전 안내)">
              <Ic icon={Timer} size="xs" />
              캐시 유지
            </span>
          )}
          {m.reviewFix && (
            <span className="cc-sched-tag cc-midrun-tag" title="자동 교차 검토 카드의 [반영해 줘]로 보낸 메시지 (이 작업은 다시 검토하지 않아요)">
              <Ic icon={ScanSearch} size="xs" />
              검토 반영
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
              <Ic icon={m.midRun === 'deny' ? Hand : CornerDownRight} size="xs" />
              {m.midRun === 'deny' ? '거절하며 전달' : '작업 중 전송'}
            </span>
          )}
          {m.text}
          {m.attachments?.length ? <SentAttachments list={m.attachments} roomId={m.roomId} /> : null}
        </div>
      )
    case 'assistant':
      return (
        <div className="cc-msg cc-assistant" data-mid={m.id}>
          <MarkdownText text={m.text} streaming={false} />
          {m.images?.map((g, i) => <GenImage key={i} m={m} index={i} name={g.name} />)}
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
              {l.dir === 'from' && <Ic icon={ArrowLeft} />}
              {l.dir === 'to' ? '이어간 방 열기' : '원래 방 열기'}
              {l.dir === 'to' && <Ic icon={ArrowRight} />}
            </button>
          </div>
        )
      }
      if (m.undoId) return <RevertLine m={m} />
      if (m.review) return <ReviewCard m={m} />
      if (m.unityCheck) return <UnityCheckCard m={m} />
      // Claude 검토 결과 (/claude-review) and Claude / Antigravity 답변 (방 도우미, codex/runner.ts): long reports from
      // a helper, drawn like an assistant reply (left aligned, markdown without raw HTML) so they stay readable
      for (const head of ['Claude 검토 결과', 'Claude 답변', 'Antigravity 답변']) {
        if (m.text.startsWith(`${head}\n`)) {
          return (
            <div className="cc-msg">
              <b className="cc-review-head"><Ic icon={ScanSearch} />{head}</b>
              <MarkdownText text={m.text.slice(head.length + 1)} streaming={false} />
            </div>
          )
        }
      }
      return <div className="cc-msg cc-system">{m.text}</div>
  }
})

interface CardProps {
  req: CcPermissionRequest
  onAnswer: (decision: CcDecision) => void
  /** "규칙으로 저장…": save a rule for this room (the caller then answers the card when the rule allows / denies).
   *  Absent = the option is not offered (AI 회의 participant rooms). Rejects with the reason when it cannot be saved. */
  onSaveRule?: (rule: Omit<CcRule, 'id'>) => Promise<void>
  /** "쉬운 말로 풀어 줘": asks the small model once what this call does (cc:explainPermission). Offered only on a
   *  card without a pattern note. Absent = not offered (other engines, AI 회의 participant rooms). */
  onExplain?: () => Promise<CcAiExplain>
}

/** readings already fetched, by card (a card drawn again, e.g. after switching rooms, keeps its reading) */
const aiReadings = new Map<string, CcAiExplain>()

/** File edit on a card: the lines that go away (−, red) and the lines that come in (+, green). */
function PermDiff({ diff }: { diff: CcPermissionDiff }): React.JSX.Element {
  return (
    <>
      <div className="cc-perm-file">
        {diff.path}
        {diff.created && <b>새 파일</b>}
      </div>
      <pre className="cc-diff cc-perm-diff" aria-label="바뀌는 줄">
        {diff.hunks.map((h, k) =>
          h.map((l, i) => {
            const sign = l[0] === '+' ? '+' : l[0] === '-' ? '−' : ' '
            const cls = `${sign === '+' ? 'add' : sign === '−' ? 'del' : ''}${k > 0 && i === 0 ? ' gap' : ''}`.trim()
            return (
              <span key={`${k}-${i}`} className={cls || undefined}>
                {sign} {l.slice(1)}
                {'\n'}
              </span>
            )
          })
        )}
        {diff.truncated && <span className="meta">… 길어서 앞부분만 보여 줘요</span>}
      </pre>
    </>
  )
}

// ---------- 외부 도구 승인 카드 (kind 'external') ----------

const EXT_CARD = extText.card

/** Characters that draw nothing or turn the reading direction could make a value look like another one on the card:
 *  they are shown as their code. Line breaks and tabs stay. */
const visible = (s: string): string =>
  s.replace(
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  )

/** A value from outside: plain text only (no Markdown, no links). Long ones are cut, with a button for the whole. */
function ExtValue({ text }: { text: string }): React.JSX.Element {
  const [all, setAll] = useState(false)
  const full = visible(text)
  const long = full.length > extText.valueMax
  return (
    <dd>
      <span className={all ? 'cc-ext-full' : undefined}>
        {!full ? EXT_CARD.empty : long && !all ? `${full.slice(0, extText.valueMax)}…` : full}
      </span>
      {long && (
        <button className="cc-perm-ai-btn" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? EXT_CARD.less : EXT_CARD.more.replace('{n}', () => String(full.length))}
        </button>
      )}
    </dd>
  )
}

/** Unity etc. is about to be changed: allow this once or refuse, nothing else (no 계속 허용, no rule, no AI 풀이).
 *  A card without its contents can only be refused. */
export function ExternalCard({
  req,
  onAnswer
}: {
  req: CcPermissionRequest
  onAnswer: (decision: 'allow' | 'deny') => Promise<void>
}): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const x = req.ext
  const blender = x?.serverId === 'blender'
  const answer = async (decision: 'allow' | 'deny'): Promise<void> => {
    setBusy(true)
    setFailed(false)
    try {
      await onAnswer(decision)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="cc-perm-card" role="group" aria-label="외부 도구 사용 허락 요청">
      {x ? (
        <>
          <div className="cc-perm-title">
            <Ic icon={LockKeyhole} className="lead" />
            {EXT_CARD.title.replace('{ai}', () => x.ai).replace('{program}', () => x.program)}
          </div>
          <dl className="cc-ext-dl">
            {x.why && (
              <>
                <dt>{EXT_CARD.why}</dt>
                <ExtValue text={x.why} />
              </>
            )}
            <dt>{EXT_CARD.action}</dt>
            <dd>
              <b>{x.action}</b>
            </dd>
            {x.values.map((v, i) => (
              <Fragment key={i}>
                <dt>{v.label}</dt>
                <ExtValue text={v.value} />
              </Fragment>
            ))}
            <dt>{EXT_CARD.room}</dt>
            <ExtValue text={x.roomName || EXT_CARD.unknown} />
            {/* Blender: file and scene are among the values, and its "project" is only the folder */}
            {!blender && (
              <>
                <dt>{EXT_CARD.scene}</dt>
                <ExtValue text={x.scene || EXT_CARD.unknown} />
                <dt>{EXT_CARD.project}</dt>
                <ExtValue text={x.project || EXT_CARD.unknown} />
              </>
            )}
            <dt>{blender ? blenderText.card.folder : EXT_CARD.target}</dt>
            <ExtValue text={x.target || EXT_CARD.unknown} />
          </dl>
          {blender && <div className="cc-perm-hint">{blenderText.card.save}</div>}
        </>
      ) : (
        <div className="cc-perm-reason">{EXT_CARD.broken}</div>
      )}
      <div className="cc-perm-actions">
        {x && (
          <button className="cx-btn primary" disabled={busy} onClick={() => void answer('allow')}>
            {EXT_CARD.allow}
          </button>
        )}
        <button className="cx-btn danger" disabled={busy} onClick={() => void answer('deny')}>
          {EXT_CARD.deny}
        </button>
      </div>
      {failed && <div className="cc-revert-err">{EXT_CARD.failed}</div>}
    </div>
  )
}

/** plain wording of the common tools (approval.config.json); any other tool keeps its own name in the title */
const toolWords = (tool: string): { title: string; action: string } | undefined =>
  Object.hasOwn(approvalCfg.tools, tool) ? approvalCfg.tools[tool as keyof typeof approvalCfg.tools] : undefined

const RULE_ACTIONS: { value: CcRuleAction; label: string }[] = [
  { value: 'allow', label: '앞으로 허용' },
  { value: 'ask', label: '앞으로 항상 묻기' },
  { value: 'deny', label: '앞으로 거절' }
]

export function PermissionCard({ req, onAnswer, onSaveRule, onExplain }: CardProps): React.JSX.Element {
  // AI 풀이: a reading aid under the title. It changes nothing else on the card (no mark, no button emphasis) and
  // answers nothing; the user still decides with the same buttons.
  const [reading, setReading] = useState<CcAiExplain | undefined>(() => aiReadings.get(req.requestId))
  const [readingBusy, setReadingBusy] = useState(false)
  const explain = async (): Promise<void> => {
    if (!onExplain || readingBusy || reading) return
    setReadingBusy(true)
    let r: CcAiExplain
    try {
      r = await onExplain()
    } catch {
      r = { ok: false }
    }
    if (aiReadings.size >= 200) aiReadings.clear()
    aiReadings.set(req.requestId, r)
    setReading(r)
    setReadingBusy(false)
  }
  const [ruleOpen, setRuleOpen] = useState(false)
  const [match, setMatch] = useState(req.suggest?.match ?? '')
  const [action, setAction] = useState<CcRuleAction>('allow')
  const [ruleError, setRuleError] = useState('')
  const [saving, setSaving] = useState(false)
  const saveRule = async (): Promise<void> => {
    if (!onSaveRule) return
    setSaving(true)
    setRuleError('')
    try {
      const m = match.trim()
      await onSaveRule({ tool: req.suggest?.tool ?? req.toolName, action, ...(m ? { match: m } : {}) })
      setRuleOpen(false)
    } catch (e) {
      setRuleError(String((e as Error)?.message ?? e).replace(/^.*Error: /, ''))
    } finally {
      setSaving(false)
    }
  }
  // plain-Korean notes made in main by pattern matching (config/permission-explain.default.json). Only a 주의 mark
  // exists: a card without one is not thereby "safe".
  const notes = req.explain ?? []
  const caution = notes.some((n) => n.caution)
  // 방 도우미 (another AI called by this room's AI): asked every time, so no "계속 허용" and no rule (main ignores both)
  const helperCall = req.toolName.startsWith('mcp__aihub-room__')
  const words = toolWords(req.toolName)
  return (
    <div className={`cc-perm-card${caution ? ' caution' : ''}`} role="group" aria-label="도구 사용 허락 요청">
      <div className="cc-perm-title">
        <Ic icon={LockKeyhole} className="lead" />
        {words ? (
          <>
            {words.title} <small className="cc-perm-tool">{req.toolName}</small>
          </>
        ) : (
          <>
            Claude 가 <b>{req.toolName}</b> 도구를 쓰려고 해요
          </>
        )}
      </div>
      {notes.length > 0 && (
        <div className="cc-perm-notes">
          {notes.map((n, i) => (
            <div key={i} className={`cc-perm-note${n.caution ? ' caution' : ''}`}>
              {n.caution && (
                <span className="cc-perm-badge">
                  <Ic icon={TriangleAlert} size="xs" />
                  주의
                </span>
              )}
              <span>{n.text}</span>
            </div>
          ))}
        </div>
      )}
      {req.summary && <div className="cc-perm-sum">{req.summary}</div>}
      {notes.length === 0 && onExplain && (
        <div className="cc-perm-ai">
          {!reading ? (
            <button
              className="cc-perm-ai-btn"
              disabled={readingBusy}
              title="작은 AI 모델(haiku)에게 이 요청이 무엇을 하는지 한 번 물어봐요. 이 카드에 보이는 도구 이름과 요청 내용만 보내고, 대화 내용은 보내지 않아요. 토큰을 조금 써요."
              onClick={() => void explain()}
            >
              <Ic icon={Languages} size="xs" />
              {readingBusy ? '풀이하는 중…' : '쉬운 말로 풀어 줘'}
            </button>
          ) : reading.ok ? (
            <div className="cc-perm-ai-text">
              <b>AI 풀이 (틀릴 수 있어요)</b>
              <span>{reading.text}</span>
            </div>
          ) : (
            <div className="cc-perm-ai-text dim">풀이를 가져오지 못했어요.</div>
          )}
        </div>
      )}
      {req.rule && <div className="cc-perm-rule">규칙: {req.rule}</div>}
      {req.reason && <div className="cc-perm-reason">{req.reason}</div>}
      {req.diff ? (
        <PermDiff diff={req.diff} />
      ) : (
        req.detail && req.detail !== req.summary && <pre className="cc-perm-detail">{req.detail}</pre>
      )}
      <div className="cc-perm-actions">
        <button className="cx-btn primary" onClick={() => onAnswer('allow')}>
          허용
        </button>
        <button className="cx-btn danger" onClick={() => onAnswer('deny')}>
          거절
        </button>
        {!req.rule && !helperCall && (
          <button className="cx-btn cc-perm-lasting" onClick={() => onAnswer('allowAlways')} title="이 방에서는 이 도구를 다시 묻지 않아요">
            이 방에서 {words ? `${words.action}(${req.toolName})` : `'${req.toolName}'`} 계속 허용
          </button>
        )}
        {onSaveRule && !helperCall && (
          <button
            className={`cx-btn${ruleOpen ? ' on' : ''}`}
            title="도구 전체가 아니라 이런 모양의 요청만 허용 · 묻기 · 거절하도록 이 방의 규칙으로 저장해요"
            onClick={() => setRuleOpen((v) => !v)}
          >
            규칙으로 저장…
          </button>
        )}
      </div>
      {ruleOpen && onSaveRule && (
        <div className="cc-perm-ruleform">
          <b>{req.suggest?.tool ?? req.toolName}</b>
          <input
            className="cx-input"
            value={match}
            maxLength={CC_RULE_MATCH_MAX}
            placeholder="패턴 (비워 두면 이 도구 전체) · * 는 아무 글자나"
            aria-label="규칙 패턴"
            onChange={(e) => setMatch(e.target.value)}
          />
          <select
            className="cx-select"
            value={action}
            aria-label="규칙 동작"
            onChange={(e) => setAction(e.target.value as CcRuleAction)}
          >
            {RULE_ACTIONS.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
          <button className="cx-btn primary" disabled={saving} onClick={() => void saveRule()}>
            {action === 'allow' ? '저장하고 허용' : action === 'deny' ? '저장하고 거절' : '저장'}
          </button>
          {ruleError && <div className="cc-revert-err">{ruleError}</div>}
          <small>
            {action === 'ask' ? (
              "'항상 묻기' 규칙은 \"계속 허용\"보다 먼저예요. 이 요청은 위 버튼으로 따로 답해 주세요."
            ) : (
              <>
                이 방의 승인 규칙에 저장돼요. 방 설정(
                <Ic icon={Settings} size="xs" />
                )이나 위쪽 권한 표시를 눌러 지울 수 있어요.
              </>
            )}
          </small>
        </div>
      )}
    </div>
  )
}
