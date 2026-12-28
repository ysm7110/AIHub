// [cc] Conversation search above the room list: user/assistant messages of every room of this tab's engine
// (cc:search, SQL in main). Esc closes; clicking a result opens the room and scrolls to the message.
import { useEffect, useRef, useState } from 'react'
import { Search as SearchIcon, X } from 'lucide-react'
import { Ic } from './icons'
import type { CcSearchHit, CcSectionScope } from '../../shared/ipc'
import { useCc } from './store'

const DEBOUNCE_MS = 250

const pad = (n: number): string => String(n).padStart(2, '0')
function fmtDate(t: number): string {
  const d = new Date(t)
  const now = new Date()
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  if (d.toDateString() === now.toDateString()) return hm
  const md = `${d.getMonth() + 1}/${d.getDate()}`
  return d.getFullYear() === now.getFullYear() ? `${md} ${hm}` : `${d.getFullYear()}/${md}`
}

interface Props {
  /** engine tab, or 'team' (AI 회의: meeting transcripts) */
  engine: CcSectionScope
  query: string
  onQuery: (q: string) => void
  onPick: (hit: CcSearchHit) => void
}

export function SearchBox({ engine, query, onQuery, onPick }: Props): React.JSX.Element {
  const input = useRef<HTMLInputElement>(null)
  const [hits, setHits] = useState<CcSearchHit[]>([])
  const [state, setState] = useState<'idle' | 'loading' | 'done' | 'error'>('idle')
  const [error, setError] = useState('')
  const q = query.trim()
  const { trashTick } = useCc() // a room went to 휴지통 or came back: its messages leave / join the results

  useEffect(() => {
    if (!q) {
      setHits([])
      setState('idle')
      return
    }
    let live = true
    setState('loading')
    const t = setTimeout(() => {
      window.hub
        .invoke('cc:search', { engine, query: q })
        .then((r) => {
          if (!live) return
          setHits(r)
          setState('done')
        })
        .catch((e) => {
          if (!live) return
          setError(String((e as Error).message).replace(/^.*Error: /, ''))
          setState('error')
        })
    }, DEBOUNCE_MS)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [q, engine, trashTick])

  const close = (): void => {
    onQuery('')
    input.current?.blur()
  }

  // Esc in the search box or the result list closes the search (IME composition keys are ignored)
  const onEsc = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
      e.stopPropagation()
      close()
    }
  }

  return (
    <>
      <div className="cc-search">
        <span className="cc-search-icon" aria-hidden>
          <Ic icon={SearchIcon} size="xs" />
        </span>
        <input
          ref={input}
          className="cc-search-input"
          value={query}
          maxLength={200}
          placeholder="대화 검색"
          aria-label="대화 검색"
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return // Korean IME: the key belongs to the composition
            if (e.key === 'Enter' && hits[0]) onPick(hits[0])
            else onEsc(e)
          }}
        />
        {query && (
          <button className="cc-search-x" title="검색 닫기 (Esc)" aria-label="검색 닫기" onClick={close}>
            <Ic icon={X} size="xs" />
          </button>
        )}
      </div>
      {q && (
        <div className="cc-rooms-list cc-search-results" onKeyDown={onEsc}>
          {state === 'loading' && hits.length === 0 && <div className="cc-rooms-empty">찾는 중…</div>}
          {state === 'error' && <div className="cc-rooms-empty">{error}</div>}
          {state === 'done' && hits.length === 0 && <div className="cc-rooms-empty">찾은 메시지가 없어요</div>}
          {hits.map((h) => (
            <button key={h.messageId} className="cc-hit" onClick={() => onPick(h)} title={`${h.roomName} · ${new Date(h.createdAt).toLocaleString()}`}>
              <div className="cc-hit-head">
                <span className="cc-hit-room">{h.roomName}</span>
                <span className="cc-hit-who">{h.role === 'user' ? '나' : 'AI'}</span>
                <span className="cc-hit-date">{fmtDate(h.createdAt)}</span>
              </div>
              <div className="cc-hit-text">
                {h.before}
                <mark>{h.match}</mark>
                {h.after}
              </div>
            </button>
          ))}
          {hits.length >= 50 && <div className="cc-rooms-empty">최근 50개까지만 보여요</div>}
        </div>
      )}
    </>
  )
}
