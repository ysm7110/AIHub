// [cc/gallery] 결과물 모아보기 (방 머리 [결과물]): this room's pictures (ones I sent = the small previews kept with
// the messages; ones the AI drew = loaded by message id with cc:genImage) as a thumbnail grid, and the files the AI
// changed (run logs' change lists) as a list. Clicking an item closes the panel and goes to that place in the chat.
// [한 폴더에 저장] sends only { messageId, index, kind } to main (src/main/claudeCode/gallery.ts).
import { useEffect, useMemo, useState } from 'react'
import type { CcChangeStatus, CcMessage, CcRoom } from '../../shared/ipc'
import { useOverlay } from '../layout/overlay'
import { FileCode, FolderDown, Images, X } from 'lucide-react'
import { Ic } from './icons'
import { requestJump } from './store'
import './extras.css'

interface Pic {
  key: string
  kind: 'sent' | 'gen'
  messageId: number
  index: number
  name: string
  /** sent: the stored preview */
  src?: string
  at: number
}

interface FileRow {
  path: string
  status: CcChangeStatus
  /** newest run that changed it */
  runId: string
  messageId: number
  at: number
  /** how many runs changed it */
  runs: number
  reverted: boolean
}

const STATUS: Record<CcChangeStatus, string> = { A: '새 파일', M: '수정', D: '삭제', T: '종류 바뀜' }

/** the chat loads at most this many newest messages (main rooms.ts MAX_MESSAGES); the gallery reads the same list */
const GALLERY_WINDOW = 500

/** Data URLs of drawn pictures, kept while the app runs ('' = file gone). */
const genCache = new Map<string, string>()

function collect(messages: CcMessage[]): { pics: Pic[]; files: FileRow[] } {
  const pics: Pic[] = []
  const files = new Map<string, FileRow>()
  for (const m of messages) {
    if (m.role === 'user') {
      m.attachments?.forEach((a, i) => {
        if (a.kind === 'image' && a.preview)
          pics.push({ key: `s:${m.id}:${i}`, kind: 'sent', messageId: m.id, index: i, name: a.name, src: a.preview, at: m.createdAt })
      })
    } else if (m.role === 'assistant') {
      m.images?.forEach((g, i) => pics.push({ key: `g:${m.id}:${i}`, kind: 'gen', messageId: m.id, index: i, name: g.name, at: m.createdAt }))
    } else if (m.role === 'log' && m.log?.changes?.state === 'ok') {
      const ch = m.log.changes
      const reverted = new Set(ch.reverted ?? [])
      for (const f of ch.files) {
        const prev = files.get(f.path)
        files.set(f.path, {
          path: f.path,
          status: f.status,
          runId: m.log.runId,
          messageId: m.id,
          at: m.createdAt,
          runs: (prev?.runs ?? 0) + 1,
          reverted: reverted.has(f.path)
        })
      }
    }
  }
  return { pics: pics.reverse(), files: [...files.values()].sort((a, b) => b.at - a.at) }
}

function Thumb({ roomId, p }: { roomId: string; p: Pic }): React.JSX.Element {
  const key = `${p.messageId}:${p.index}`
  const [src, setSrc] = useState<string | undefined>(p.src ?? genCache.get(key))
  useEffect(() => {
    if (src !== undefined || p.kind !== 'gen') return
    let alive = true
    window.hub
      .invoke('cc:genImage', { roomId, messageId: p.messageId, index: p.index })
      .then((r) => {
        genCache.set(key, r.dataUrl)
        if (alive) setSrc(r.dataUrl)
      })
      .catch(() => alive && setSrc(''))
    return () => {
      alive = false
    }
  }, [key, src, roomId, p.kind, p.messageId, p.index])
  if (src === undefined) return <div className="cx-gal-wait">불러오는 중…</div>
  if (!src) return <div className="cx-gal-wait">파일 없음</div>
  return <img src={src} alt={p.name} draggable={false} />
}

interface Props {
  room: CcRoom
  messages: CcMessage[]
  onClose: () => void
  /** scroll to a run's changed-files block in the chat (false = not on screen) */
  onShowChanges: (runId: string) => boolean
}

export function GalleryPanel({ room, messages, onClose, onShowChanges }: Props): React.JSX.Element {
  useOverlay(true) // web views draw on top of app UI otherwise
  const { pics, files } = useMemo(() => collect(messages), [messages])
  const [tab, setTab] = useState<'pics' | 'files'>(pics.length || !files.length ? 'pics' : 'files')
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<string[]>([])

  useEffect(() => {
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])

  const toggle = (k: string): void =>
    setChosen((s) => {
      const n = new Set(s)
      if (n.has(k)) n.delete(k)
      else n.add(k)
      return n
    })
  const allOn = pics.length > 0 && pics.every((p) => chosen.has(p.key))
  const picked = pics.filter((p) => chosen.has(p.key))
  const sentPicked = picked.filter((p) => p.kind === 'sent').length

  const save = async (): Promise<void> => {
    if (!picked.length) return
    setBusy(true)
    setNote('')
    setErrors([])
    try {
      const r = await window.hub.invoke('cc:gallerySave', {
        roomId: room.id,
        items: picked.map((p) => ({ messageId: p.messageId, index: p.index, kind: p.kind }))
      })
      if (r.cancelled) return
      if (r.saved) {
        setNote(
          `${r.folder} 에 ${r.saved}개 저장했어요.${r.small ? ` (내가 보낸 그림 ${r.small}개는 작은 미리보기 사본이에요)` : ''}`
        )
      }
      setErrors(r.errors)
    } catch (e) {
      setErrors([String((e as Error)?.message ?? e).replace(/^.*Error: /, '')])
    } finally {
      setBusy(false)
    }
  }
  const goMessage = (messageId: number): void => {
    onClose()
    requestJump(room.id, messageId)
  }
  const goFile = (f: FileRow): void => {
    onClose()
    // after the panel is gone (the chat list is visible again)
    requestAnimationFrame(() => {
      if (!onShowChanges(f.runId)) requestJump(room.id, f.messageId)
    })
  }

  return (
    <div className="cx-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cx-modal wide cx-gal" role="dialog" aria-label="결과물 모아보기">
        <div className="cx-head">
          <h2>
            <Ic icon={Images} size="md" className="lead" /> 결과물 · {room.name}
          </h2>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc)" onClick={onClose}>
            <Ic icon={X} size="md" />
          </button>
        </div>
        <div className="cx-gal-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'pics'} className={tab === 'pics' ? 'on' : ''} onClick={() => setTab('pics')}>
            그림 {pics.length}
          </button>
          <button role="tab" aria-selected={tab === 'files'} className={tab === 'files' ? 'on' : ''} onClick={() => setTab('files')}>
            AI 가 바꾼 파일 {files.length}
          </button>
          <span className="cx-gal-sp" />
          {tab === 'pics' && pics.length > 0 && (
            <>
              <button className="cx-btn" onClick={() => setChosen(allOn ? new Set() : new Set(pics.map((p) => p.key)))}>
                {allOn ? '모두 풀기' : '모두 고르기'}
              </button>
              <button
                className="cx-btn primary"
                disabled={busy || !picked.length}
                title="고른 그림을 한 폴더에 복사해요 (같은 이름이 있으면 번호를 붙여요)"
                onClick={() => void save()}
              >
                <Ic icon={FolderDown} size="xs" />
                {busy ? '저장하는 중…' : `한 폴더에 저장${picked.length ? ` (${picked.length})` : ''}`}
              </button>
            </>
          )}
        </div>
        {messages.length >= GALLERY_WINDOW && (
          <p className="cx-hint">
            대화가 길어서 최근 메시지 {GALLERY_WINDOW}개 안의 결과물만 보여요. 대화 화면도 같은 범위까지만 보여 줘요. 더 오래된 그림은
            Codex 그림 폴더(~\.codex\generated_images)나 방 [Markdown 으로 내보내기]로 찾을 수 있어요.
          </p>
        )}
        <div className="cx-gal-body">
          {tab === 'pics' ? (
            pics.length ? (
              <div className="cx-gal-grid">
                {pics.map((p) => (
                  <figure key={p.key} className={`cx-gal-item${chosen.has(p.key) ? ' on' : ''}`}>
                    <button className="cx-gal-img" title={`${p.name}\n누르면 대화의 그 위치로 가요`} onClick={() => goMessage(p.messageId)}>
                      <Thumb roomId={room.id} p={p} />
                    </button>
                    <figcaption>
                      <label title="저장할 그림으로 고르기">
                        <input type="checkbox" checked={chosen.has(p.key)} onChange={() => toggle(p.key)} />
                        <span className={`cx-gal-tag ${p.kind}`}>{p.kind === 'sent' ? '보낸 그림' : 'AI 그림'}</span>
                      </label>
                      <span className="cx-gal-name">{p.name}</span>
                    </figcaption>
                  </figure>
                ))}
              </div>
            ) : (
              <div className="cc-empty">이 방에는 아직 그림이 없어요.</div>
            )
          ) : files.length ? (
            <ul className="cx-gal-files">
              {files.map((f) => (
                <li key={f.path}>
                  <button title="누르면 대화에서 이 파일을 바꾼 작업의 '바뀐 파일' 목록으로 가요" onClick={() => goFile(f)}>
                    <Ic icon={FileCode} size="xs" className="lead" />
                    <span className="cx-gal-path">{f.path}</span>
                    <span className={`cx-gal-st st-${f.status}`}>{STATUS[f.status]}</span>
                    {f.runs > 1 && <small>작업 {f.runs}번</small>}
                    {f.reverted && <small>되돌림</small>}
                    <small>{new Date(f.at).toLocaleString()}</small>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="cc-empty">AI 가 바꾼 파일 기록이 없어요. (git 변경 추적이 된 작업만 보여요)</div>
          )}
        </div>
        <div className="cx-gal-foot">
          {tab === 'pics' && sentPicked > 0 && (
            <small className="cx-hint">내가 보낸 그림은 원본이 저장돼 있지 않아 작은 미리보기 사본으로 저장돼요.</small>
          )}
          {note && <small className="cx-hint">{note}</small>}
          {errors.map((e, i) => (
            <small key={i} className="cx-warn">
              {e}
            </small>
          ))}
          <small className="cx-hint">화면에 불러온 최근 대화(최대 500개)에서 모았어요.</small>
        </div>
      </div>
    </div>
  )
}
