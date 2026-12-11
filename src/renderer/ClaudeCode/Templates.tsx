// [cc/templates] 방 만들기 템플릿 in the room dialog: pick a template (fills the fields; the person can still change
// them before [만들기]), save the dialog's current settings as a template, rename / delete templates. Main reads and
// checks the JSON file (src/main/claudeCode/templates.ts); this side never touches files.
import { useEffect, useState } from 'react'
import {
  CC_TEMPLATE_NAME_MAX,
  type CcEngine,
  type CcReviewMode,
  type CcRoom,
  type CcRoomTemplate,
  type CcRoomTemplateInput,
  type CcTemplateList
} from '../../shared/ipc'
import { BookmarkPlus, Check, LayoutTemplate, Pencil, Trash2, X } from 'lucide-react'
import { Ic } from './icons'
import { upsertRoom } from './store'
import './extras.css'

const errText = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

/** What a template sets that is not part of the create request (applied right after the room is made). */
export interface TemplateExtras {
  unityHint: boolean
  reviewMode: CcReviewMode
}

/**
 * After cc:createRoom: turn on Unity AI 안내 / set the review mode the template asked for. Best effort: a folder that
 * is not a Unity project just leaves AI 안내 off. Returns the room as it is now.
 */
export async function applyTemplateExtras(room: CcRoom, extras: TemplateExtras | null): Promise<CcRoom> {
  if (!extras) return room
  let cur = room
  const both = room.engine === 'claude' || room.engine === 'codex'
  if (both && extras.reviewMode !== 'auto') {
    cur = await window.hub.invoke('cc:setReviewMode', { roomId: room.id, mode: extras.reviewMode }).catch(() => cur)
  }
  if (both && extras.unityHint) {
    const det = await window.hub.invoke('cc:unityDetect', { roomId: room.id }).catch(() => null)
    if (det?.isUnity) cur = await window.hub.invoke('cc:unitySetHint', { roomId: room.id, on: true }).catch(() => cur)
  }
  if (cur !== room) upsertRoom(cur)
  return cur
}

const REVIEW_LABEL: Record<CcReviewMode, string> = { auto: '자동 검토: 기본값 따르기', on: '자동 검토: 항상', off: '자동 검토: 안 함' }

/** one-line summary of what a template sets */
function summary(t: CcRoomTemplate): string {
  const model = t.engine === 'claude' ? (t.model === 'custom' ? t.modelSlug : t.model === 'default' ? '기본 모델' : t.model) : t.modelSlug || '기본 모델'
  return [
    t.cwd ? `폴더 ${t.cwd}` : '폴더는 만들 때 고르기',
    model,
    t.effort !== 'default' && `추론 ${t.effort}`,
    { read: '읽기만', ask: '물어보고', edit: '바로 수정' }[t.permission],
    t.planFirst && '계획 먼저',
    t.concise && '간결 답변',
    t.trimOutput && '긴 결과 줄이기',
    t.unityHint && 'Unity 안내',
    (t.engine === 'claude' || t.engine === 'codex') && t.reviewMode !== 'auto' && REVIEW_LABEL[t.reviewMode]
  ]
    .filter(Boolean)
    .join(' · ')
}

interface Props {
  engine: CcEngine
  /** new room: show the picker */
  isNew: boolean
  /** the dialog's current settings (for [템플릿으로 저장]) */
  current: () => CcRoomTemplateInput
  onPick: (t: CcRoomTemplate) => void
}

export function RoomTemplates({ engine, isNew, current, onPick }: Props): React.JSX.Element {
  const [list, setList] = useState<CcTemplateList | null>(null)
  const [picked, setPicked] = useState('')
  const [manage, setManage] = useState(false)
  const [saving, setSaving] = useState(false)
  const [name, setName] = useState('')
  const [withFolder, setWithFolder] = useState(true)
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void window.hub.invoke('cc:templates').then(setList, (e) => setError(errText(e)))
  }, [])

  const mine = (list?.templates ?? []).filter((t) => t.engine === engine)
  const run = async (job: () => Promise<CcTemplateList>, done: string): Promise<boolean> => {
    setBusy(true)
    setError('')
    setNote('')
    try {
      setList(await job())
      setNote(done)
      return true
    } catch (e) {
      setError(errText(e))
      return false
    } finally {
      setBusy(false)
    }
  }
  const pick = (id: string): void => {
    setPicked(id)
    setNote('')
    const t = mine.find((x) => x.id === id)
    if (t) onPick(t)
  }
  const save = async (): Promise<void> => {
    const n = name.trim()
    if (!n) return
    const cur = current()
    const exists = mine.some((t) => t.name.toLowerCase() === n.toLowerCase())
    const ok = await run(
      () => window.hub.invoke('cc:templateSave', { template: { ...cur, name: n, cwd: withFolder ? cur.cwd : '' } }),
      exists ? `'${n}' 템플릿을 지금 설정으로 바꿨어요.` : `'${n}' 템플릿으로 저장했어요.`
    )
    if (ok) {
      setSaving(false)
      setName('')
    }
  }
  const rename = async (): Promise<void> => {
    if (!renaming?.name.trim()) return
    const ok = await run(() => window.hub.invoke('cc:templateRename', { id: renaming.id, name: renaming.name }), '이름을 바꿨어요.')
    if (ok) setRenaming(null)
  }
  const remove = (t: CcRoomTemplate): void => {
    if (!window.confirm(`'${t.name}' 템플릿을 지울까요? (이미 만든 방은 그대로예요)`)) return
    void run(() => window.hub.invoke('cc:templateDelete', { id: t.id }), '지웠어요.').then((ok) => ok && picked === t.id && setPicked(''))
  }

  return (
    <div className="cc-field cx-tpl">
      <span>
        <Ic icon={LayoutTemplate} size="xs" className="lead" /> 템플릿
      </span>
      <div className="cx-tpl-row">
        {isNew && (
          <select
            className="cx-select"
            value={picked}
            disabled={!list || !mine.length}
            onChange={(e) => pick(e.target.value)}
            title="고르면 아래 칸이 채워져요. 바꾼 뒤 [만들기]를 누르면 돼요"
          >
            <option value="">{mine.length ? '템플릿 고르기 (선택)' : '저장된 템플릿 없음'}</option>
            {mine.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        )}
        <button className="cx-btn" disabled={busy} onClick={() => setSaving((v) => !v)} title="지금 이 창의 설정을 이름 붙여 저장해요">
          <Ic icon={BookmarkPlus} size="xs" />
          이 설정을 템플릿으로 저장
        </button>
        {mine.length > 0 && (
          <button className={`cx-btn${manage ? ' on' : ''}`} onClick={() => setManage((v) => !v)}>
            관리
          </button>
        )}
      </div>
      {isNew && picked && <small className="cx-hint">{summary(mine.find((t) => t.id === picked) ?? mine[0])}</small>}
      {saving && (
        <div className="cx-tpl-save">
          <input
            className="cx-input"
            value={name}
            maxLength={CC_TEMPLATE_NAME_MAX}
            placeholder="템플릿 이름 (예: Unity 게임 작업)"
            autoFocus
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
              e.preventDefault()
              void save()
            }}
          />
          <label className="cx-tpl-check">
            <input type="checkbox" checked={withFolder} onChange={(e) => setWithFolder(e.target.checked)} />
            작업 폴더도 저장
          </label>
          <button className="cx-btn primary" disabled={busy || !name.trim()} onClick={() => void save()}>
            저장
          </button>
          <small className="cx-hint">같은 이름이 있으면 지금 설정으로 바꿔요. 모델·권한·토큰 절약·Unity 안내·자동 검토 설정이 함께 저장돼요.</small>
        </div>
      )}
      {manage && (
        <ul className="cx-tpl-list">
          {mine.map((t) => (
            <li key={t.id}>
              {renaming?.id === t.id ? (
                <>
                  <input
                    className="cx-input"
                    value={renaming.name}
                    maxLength={CC_TEMPLATE_NAME_MAX}
                    autoFocus
                    onChange={(e) => setRenaming({ id: t.id, name: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.key !== 'Enter') return
                      e.preventDefault()
                      void rename()
                    }}
                  />
                  <button className="cx-btn" disabled={busy} title="이름 바꾸기" aria-label="이름 바꾸기" onClick={() => void rename()}>
                    <Ic icon={Check} size="xs" />
                  </button>
                  <button className="cx-btn" title="취소" aria-label="취소" onClick={() => setRenaming(null)}>
                    <Ic icon={X} size="xs" />
                  </button>
                </>
              ) : (
                <>
                  <span className="cx-tpl-name" title={summary(t)}>
                    <b>{t.name}</b>
                    <small>{summary(t)}</small>
                  </span>
                  <button
                    className="cx-btn"
                    disabled={busy}
                    title="이름 바꾸기"
                    aria-label={`${t.name} 이름 바꾸기`}
                    onClick={() => setRenaming({ id: t.id, name: t.name })}
                  >
                    <Ic icon={Pencil} size="xs" />
                  </button>
                  <button className="cx-btn danger" disabled={busy} title="지우기" aria-label={`${t.name} 지우기`} onClick={() => remove(t)}>
                    <Ic icon={Trash2} size="xs" />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {list?.notes.map((n, i) => (
        <small key={i} className="cx-warn cx-tpl-note">
          {n}
        </small>
      ))}
      {(manage || saving) && list?.file && (
        <small className="cx-hint">
          {list.examples ? '지금은 기본 예시예요. 처음 저장하면 ' : ''}템플릿 파일: {list.file} (직접 고쳐도 돼요)
        </small>
      )}
      {note && <small className="cx-hint">{note}</small>}
      {error && <small className="cx-warn">{error}</small>}
    </div>
  )
}
