// [custom] Prompt library: save/edit/delete, tags, search, {{variable}} fill-in, insert into tab or broadcast bar.
import { useCallback, useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import type { PromptItem, ServiceInfo } from '../../shared/ipc'
import { emitApp, getActiveServiceId } from '../layout/appBus'
import { Modal } from '../Settings/Modal'

interface Draft {
  id?: number
  title: string
  body: string
  tags: string
}

const EMPTY: Draft = { title: '', body: '', tags: '' }

/** Unique {{name}} placeholders in order of appearance. */
function findVars(body: string): string[] {
  return [...new Set([...body.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map((m) => m[1]))]
}
function fill(body: string, values: Record<string, string>): string {
  return body.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, n: string) => values[n] ?? '')
}

export function PromptLibrary({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<PromptItem[]>([])
  const [selected, setSelected] = useState<PromptItem | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [msg, setMsg] = useState('')

  const reload = useCallback(
    () => void window.hub.invoke('custom:promptList', { query }).then(setItems),
    [query]
  )
  useEffect(() => {
    const t = window.setTimeout(reload, 150)
    return () => window.clearTimeout(t)
  }, [reload])

  const select = (p: PromptItem): void => {
    setSelected(p)
    setDraft(null)
    setValues({})
    setMsg('')
  }

  const save = async (): Promise<void> => {
    if (!draft || !draft.title.trim() || !draft.body.trim()) return setMsg('제목과 내용을 입력해 주세요.')
    const tags = draft.tags.split(/[,#]/).map((t) => t.trim()).filter(Boolean)
    const saved = await window.hub.invoke('custom:promptSave', { id: draft.id, title: draft.title, body: draft.body, tags })
    setDraft(null)
    setSelected(saved)
    setMsg('')
    reload()
  }
  const remove = async (p: PromptItem): Promise<void> => {
    if (!window.confirm(`'${p.title}' 프롬프트를 삭제할까요?`)) return
    await window.hub.invoke('custom:promptDelete', { id: p.id })
    setSelected(null)
    reload()
  }

  const vars = selected ? findVars(selected.body) : []
  const text = selected ? fill(selected.body, values) : ''
  const activeId = getActiveServiceId()
  const [active, setActive] = useState<ServiceInfo | undefined>()
  useEffect(() => {
    void window.hub.invoke('shell:getState').then((s) => setActive(s.services.find((x) => x.id === activeId)))
  }, [activeId])
  // where "현재 ... 넣기" goes: a Claude Code / Codex / Antigravity room, a website tab, or nowhere (terminal, AI 회의)
  const kind = active?.kind
  const isRoom = kind === 'claude-code' || kind === 'codex' || kind === 'antigravity'
  const noTarget = kind === 'terminal' || kind === 'team'
  const targetLabel = isRoom ? `${active?.name} 방 입력창` : active ? `${active.name} 탭` : '현재 탭'

  const toTab = async (): Promise<void> => {
    if (isRoom) {
      const ev = { text, handled: false }
      emitApp('cc:insertText', ev)
      if (ev.handled) onClose()
      else setMsg(`${active?.name}에 열린 방이 없어요. 먼저 방을 만들거나 골라 주세요.`)
      return
    }
    const res = await window.hub.invoke('views:insertText', { serviceId: activeId, text })
    if (res.ok) onClose()
    else setMsg(res.reason ?? '입력창을 찾지 못했어요. 사이트 화면에서 새 대화를 열어 보세요.')
  }
  const toBroadcast = (): void => {
    emitApp('broadcast:insert', { text })
    onClose()
  }

  return (
    <Modal
      title="프롬프트 라이브러리"
      wide
      onClose={onClose}
      actions={
        <button className="cx-btn primary" onClick={() => { setSelected(null); setDraft({ ...EMPTY }); setMsg('') }}>
          <Plus size={14} strokeWidth={1.75} aria-hidden />
          새 프롬프트
        </button>
      }
    >
      <div className="cx-split">
        <div className="cx-list">
          <div className="cx-list-head">
            <input
              className="cx-input"
              autoFocus
              placeholder="제목·내용·태그 검색"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="cx-items">
            {items.length === 0 && <div className="cx-empty">{query ? '검색 결과가 없어요.' : '저장된 프롬프트가 없어요.'}</div>}
            {items.map((p) => (
              <button key={p.id} className={`cx-item${selected?.id === p.id ? ' on' : ''}`} onClick={() => select(p)}>
                <div className="t">{p.title}</div>
                <div className="b">{p.body.replace(/\s+/g, ' ')}</div>
                {p.tags.map((t) => (
                  <span className="cx-tag" key={t}>
                    {t}
                  </span>
                ))}
              </button>
            ))}
          </div>
        </div>

        <div className="cx-detail">
          {draft ? (
            <>
              <input
                className="cx-input"
                placeholder="제목"
                value={draft.title}
                maxLength={100}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              />
              <input
                className="cx-input"
                placeholder="태그 (쉼표로 구분: 번역, 업무)"
                value={draft.tags}
                onChange={(e) => setDraft({ ...draft, tags: e.target.value })}
              />
              <textarea
                className="cx-textarea"
                placeholder="내용. {{변수}} 를 넣으면 사용할 때 값을 물어봐요. 예: {{언어}}로 번역해줘: {{내용}}"
                value={draft.body}
                onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              />
              {msg && <p className="cx-warn">{msg}</p>}
              <div className="cx-actions">
                <button className="cx-btn primary" onClick={() => void save()}>
                  저장
                </button>
                <button className="cx-btn" onClick={() => setDraft(null)}>
                  취소
                </button>
              </div>
            </>
          ) : selected ? (
            <>
              <h3 style={{ margin: 0 }}>{selected.title}</h3>
              {vars.length > 0 && (
                <div className="cx-form" style={{ marginTop: 0 }}>
                  {vars.map((v) => (
                    <label key={v}>
                      {v}
                      <input
                        className="cx-input"
                        value={values[v] ?? ''}
                        onChange={(e) => setValues({ ...values, [v]: e.target.value })}
                      />
                    </label>
                  ))}
                </div>
              )}
              <textarea className="cx-textarea" readOnly value={text} aria-label="미리보기" />
              {msg && <p className="cx-warn">{msg}</p>}
              <div className="cx-actions">
                <button
                  className="cx-btn primary"
                  disabled={!activeId || noTarget}
                  onClick={() => void toTab()}
                  title={!activeId ? '선택된 탭이 없어요' : noTarget ? '이 탭에는 글을 넣을 수 없어요' : `${targetLabel}에 넣어요`}
                >
                  {isRoom ? '현재 방에 넣기' : '현재 탭에 넣기'}
                </button>
                <button className="cx-btn primary" onClick={toBroadcast}>
                  한 번에 보내기에 넣기
                </button>
                <button
                  className="cx-btn"
                  onClick={() => setDraft({ id: selected.id, title: selected.title, body: selected.body, tags: selected.tags.join(', ') })}
                >
                  수정
                </button>
                <button className="cx-btn danger" onClick={() => void remove(selected)}>
                  삭제
                </button>
              </div>
              <p className="cx-hint">
                {noTarget
                  ? `지금 보는 ${active?.name} 에는 넣을 수 없어요. 한 번에 보내기에는 넣을 수 있어요.`
                  : `넣을 곳: ${targetLabel}. 쓰던 글은 지우지 않고 이어 넣어요.`}{' '}
                넣기만 하고 보내지는 않아요. 내용을 확인한 뒤 직접 전송하세요.
              </p>
            </>
          ) : (
            <div className="cx-empty">왼쪽에서 프롬프트를 고르거나 &quot;새 프롬프트&quot;를 눌러 만드세요.</div>
          )}
        </div>
      </div>
    </Modal>
  )
}
