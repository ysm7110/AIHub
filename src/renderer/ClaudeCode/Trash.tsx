// [cc] 휴지통: the rooms of one engine that were moved to the trash ([⋯] of the room list head → 휴지통), with
// [되살리기] / [완전히 지우기]. Main owns everything (src/main/claudeCode/trash.ts): when a room goes for good, which
// one is still stopping, and the wording (config/room-trash.default.json, sent along with the list).
// Same look as the schedule window; covers the app: useOverlay(true). Esc closes and the focus goes back.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Trash2, X } from 'lucide-react'
import type { CcEngine, CcTrashList, CcTrashResult, CcTrashRoom } from '../../shared/ipc'
import { useOverlay } from '../layout/overlay'
import { Ic } from './icons'
import { ENGINE_NAME, fillText, TRASH_LOAD_FAILED, trashLeftText, trashText } from './labels'
import { useCc } from './store'
import '../Settings/settings.css'

const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

export interface TrashData {
  /** null = not read yet (or it could not be read) */
  list: CcTrashList | null
  failed: boolean
  /** ask main again; null = it could not be read */
  reload: () => Promise<CcTrashList | null>
}

/** The engine's trash, read again on every 'trash' event. Only the answer to the newest question is kept. */
export function useTrash(engine: CcEngine): TrashData {
  const { trashTick } = useCc()
  const [state, setState] = useState<{ engine: CcEngine; list: CcTrashList | null; failed: boolean }>({ engine, list: null, failed: false })
  const seq = useRef(0)
  const reload = useCallback(async (): Promise<CcTrashList | null> => {
    const mine = ++seq.current
    try {
      const list = await window.hub.invoke('cc:trashList', { engine })
      if (mine === seq.current) setState({ engine, list, failed: false })
      return list
    } catch {
      if (mine === seq.current) setState((s) => ({ engine, list: s.engine === engine ? s.list : null, failed: true }))
      return null
    }
  }, [engine])
  useEffect(() => {
    void reload()
    return () => {
      seq.current++ // a late answer (another engine, closed pane) is dropped
    }
  }, [reload, trashTick])
  const mine = state.engine === engine
  return { list: mine ? state.list : null, failed: mine && state.failed, reload }
}

interface Props {
  engine: CcEngine
  trash: TrashData
  onClose: () => void
}

export function TrashDialog({ engine, trash, onClose }: Props): React.JSX.Element {
  useOverlay(true)
  const { list, failed, reload } = trash
  const t = (key: string): string => trashText(list, key)
  const boxRef = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null)

  // the focus comes in on open and goes back to where it was (the [⋯] button) on close
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    boxRef.current?.focus()
    return () => {
      if (before?.isConnected) before.focus()
    }
  }, [])
  // days left and "still stopping" are from when the list was last read
  useEffect(() => void reload(), [reload])

  useEffect(() => {
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.isComposing) onClose()
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])

  const act = async (run: () => Promise<CcTrashResult | null>, done: (r: CcTrashResult) => string): Promise<void> => {
    if (busy) return
    setBusy(true)
    setNote(null)
    try {
      const r = await run()
      if (!r) return // not confirmed
      const text = r.ok ? done(r) : r.error || t('failed')
      setNote(text ? { text, error: !r.ok } : null)
      await reload()
    } catch (e) {
      setNote({ text: errText(e), error: true })
    } finally {
      setBusy(false)
      boxRef.current?.focus() // the pressed button may be gone with its row
    }
  }

  const restore = (r: CcTrashRoom): Promise<void> =>
    act(
      () => window.hub.invoke('cc:trashRestore', { id: r.id }),
      (res) => [t('restored'), res.schedulesOff ? t('restoredSchedules') : ''].filter(Boolean).join(' ')
    )

  const purge = (r: CcTrashRoom): Promise<void> =>
    act(
      async () => {
        // still stopping: say so instead of asking first (read again, it may have ended since the list was read)
        const now = r.stopping ? await reload() : null
        if (now?.rooms.find((x) => x.id === r.id)?.stopping) return { ok: false, error: trashText(now, 'stopping') }
        if (!window.confirm(fillText(t('purgeConfirm'), { room: r.name }))) return null
        return window.hub.invoke('cc:trashPurge', { id: r.id })
      },
      () => ''
    )

  return (
    <div className="cx-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={boxRef} tabIndex={-1} className="cx-modal cc-dialog cc-sch cc-trash" role="dialog" aria-modal="true" aria-label={t('title')}>
        <div className="cx-head">
          <h2>
            <Ic icon={Trash2} size="md" className="lead" />
            {t('title')} · {ENGINE_NAME[engine]}
          </h2>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc)" onClick={onClose}>
            <Ic icon={X} size="md" />
          </button>
        </div>
        <div className="cc-dialog-body">
          {failed && !list && (
            <p role="alert" className="cx-warn">
              {TRASH_LOAD_FAILED}
            </p>
          )}
          {list && !list.rooms.length && <div className="cc-sch-empty">{t('empty')}</div>}
          <div className="cc-sch-list">
            {list?.rooms.map((r) => {
              // the settings could not be read: how long it stays is not known, so nothing is said
              const left = list.configError ? '' : trashLeftText(r.purgeAt, Date.now(), t('purgeIn'), t('purgeSoon'))
              return (
                <div key={r.id} className="cc-sch-item cc-trash-item">
                  <div className="cc-sch-main">
                    <b className="cc-trash-name" title={r.name}>
                      {r.name}
                    </b>
                    <div className="cc-trash-sub">
                      <span className="cc-trash-folder" title={r.folder}>
                        {r.folder}
                      </span>
                      {left && <span className="cc-trash-left">{left}</span>}
                    </div>
                  </div>
                  <div className="cc-sch-btns">
                    <button className="cx-btn" disabled={busy} onClick={() => void restore(r)}>
                      {t('restore')}
                    </button>
                    <button className="cx-btn danger" disabled={busy} onClick={() => void purge(r)}>
                      {t('purge')}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
        {note && (
          <p role={note.error ? 'alert' : 'status'} className={`cc-trash-note ${note.error ? 'cx-warn' : 'cx-hint'}`}>
            {note.text}
          </p>
        )}
        <div className="cc-dialog-foot">
          <span style={{ flex: 1 }} />
          <button className="cx-btn" onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
    </div>
  )
}
