// [cc] 방 공통 설정 → "도우미" 묶음 (CommonSettings.tsx): each AI's model · reasoning effort and 용도, used when another
// AI calls it (방 도우미, 앱 밖) and when it reviews (자동 교차 검토, unless review.user.json names its own model).
// Moved here from 도구 → 연결 (Mcp.tsx). Saved at once through cc:subagentSetModel / cc:subagentSetRole.
import { useEffect, useRef, useState } from 'react'
import {
  SUBAGENT_MODEL_RE,
  SUBAGENT_ROLE_MAX,
  SUBAGENT_ROLE_PRESETS,
  type CcEngine,
  type CcHelperEffort,
  type CcSubagentStatus
} from '../../shared/ipc'
import { ENGINE_NAME } from './labels'
import { useHelperCatalogs } from './models'
import { HelperModelField } from './HelperModelField'
import { helperWords } from './helperWords'

const errMsg = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')

/** One helper's 용도: quick picks + free text, saved with the button (not on every key). */
function RoleField({
  label,
  value,
  disabled,
  onSave
}: {
  label: string
  value: string
  disabled: boolean
  onSave: (role: string) => Promise<void>
}): React.JSX.Element {
  const [draft, setDraft] = useState(value)
  const [saving, setSaving] = useState(false)
  useEffect(() => setDraft(value), [value])
  const save = async (text: string): Promise<void> => {
    setSaving(true)
    try {
      await onSave(text.trim())
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="cc-sub-role">
      <div className="cc-sub-role-head">
        <span>{label}</span>
        <span style={{ flex: 1 }} />
        {SUBAGENT_ROLE_PRESETS.map((p) => (
          <button key={p.label} type="button" className="cx-btn" disabled={disabled || saving} title={p.text} onClick={() => setDraft(p.text)}>
            {p.label}
          </button>
        ))}
      </div>
      <textarea
        className="cx-input cc-sub-role-text"
        rows={2}
        value={draft}
        maxLength={SUBAGENT_ROLE_MAX}
        disabled={disabled || saving}
        aria-label={label}
        placeholder="예: 코드 리뷰어. 바뀐 코드의 버그와 보안 문제를 찾아 짧게 알려준다. (비우면 일반 도우미)"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => e.stopPropagation()}
      />
      <div className="cc-sub-role-head">
        <span style={{ flex: 1 }} />
        {value && (
          <button type="button" className="cx-btn" disabled={disabled || saving} onClick={() => void save('')}>
            비우기
          </button>
        )}
        <button type="button" className="cx-btn primary" disabled={disabled || saving || draft.trim() === value} onClick={() => void save(draft)}>
          {saving ? '저장 중…' : '저장'}
        </button>
      </div>
    </div>
  )
}

/** Antigravity model: its list is read only on demand (one agy call). */
function AgyModel({ st, disabled, onPick }: {
  st: CcSubagentStatus
  disabled: boolean
  onPick: (model: string) => void
}): React.JSX.Element {
  const [agy, setAgy] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [note, setNote] = useState('')
  const load = async (): Promise<void> => {
    setLoading(true)
    setNote('')
    try {
      const result = await window.hub.invoke('cc:models', { engine: 'antigravity' })
      const list = result.models.filter((id) => SUBAGENT_MODEL_RE.test(id))
      setAgy(list)
      setNote(result.error || (list.length ? '' : '선택할 수 있는 Antigravity 모델이 없어요.'))
    } catch (e) {
      setNote(errMsg(e))
    } finally {
      setLoading(false)
    }
  }
  return (
    <div className="cc-sub-role-head">
      <label>
        {ENGINE_NAME.antigravity}
        <select
          className="cx-select"
          aria-label="Antigravity 도우미 기본 모델"
          value={st.models.antigravity}
          disabled={disabled}
          onChange={(e) => onPick(e.target.value)}
        >
          <option value="">기본값 (Antigravity 설정 따름)</option>
          {st.models.antigravity && !agy.includes(st.models.antigravity) && (
            <option value={st.models.antigravity}>{st.models.antigravity} (저장된 값)</option>
          )}
          {agy.map((id) => <option key={id} value={id}>{id}</option>)}
        </select>
      </label>
      <button type="button" className="cx-btn" disabled={disabled || loading} onClick={() => void load()}>
        {loading ? '불러오는 중…' : '모델 목록 불러오기'}
      </button>
      {note && <span className="cx-warn">{note}</span>}
    </div>
  )
}

/** reread changes each time the 방 공통 설정 line is opened again. track: the line's save tracker (commonSettingsIdle). */
export function HelperCommon({ reread, track }: {
  reread: number
  track: <T>(p: Promise<T>) => Promise<T>
}): React.JSX.Element {
  const catalogs = useHelperCatalogs()
  const [st, setSt] = useState<CcSubagentStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const seq = useRef(0)
  useEffect(() => {
    const n = ++seq.current
    window.hub.invoke('cc:subagentStatus', { refresh: false }).then(
      (v) => { if (n === seq.current) setSt(v) },
      (e) => { if (n === seq.current) setMsg({ ok: false, text: errMsg(e) }) }
    )
  }, [reread])
  const w = helperWords(st?.text)

  const saveModel = async (helper: CcEngine, model: string, effort: CcHelperEffort): Promise<boolean> => {
    const n = ++seq.current
    setBusy(true)
    setMsg(null)
    try {
      const next = await track(window.hub.invoke('cc:subagentSetModel', { helper, model, effort }))
      if (n === seq.current) setSt(next)
      const reset = next.efforts[helper] !== effort ||
        (st && st.models[helper] !== model && st.efforts[helper] !== 'default' && effort === 'default')
      const info = reset ? ' 새 모델이 지원하지 않는 추론 강도는 기본값으로 바꿨어요.' : ''
      setMsg({ ok: true, text: `${ENGINE_NAME[helper]} 모델을 저장했어요.${info}` })
      return true
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) })
      return false
    } finally {
      setBusy(false)
    }
  }
  const saveRole = async (helper: CcEngine, role: string): Promise<void> => {
    const n = ++seq.current
    setBusy(true)
    setMsg(null)
    try {
      const next = await track(window.hub.invoke('cc:subagentSetRole', { helper, role }))
      if (n === seq.current) setSt(next)
      setMsg({ ok: true, text: `${ENGINE_NAME[helper]} 의 용도를 ${role ? '저장' : '비우기'}했어요.` })
    } catch (e) {
      setMsg({ ok: false, text: errMsg(e) })
    } finally {
      setBusy(false)
    }
  }

  const engines: CcEngine[] = st?.antigravityOn ? ['claude', 'codex', 'antigravity'] : ['claude', 'codex']
  return (
    <div className="cc-sub-roles cc-helper-common" role="group" aria-label={w('commonGroup')}>
      <b>{w('commonGroup')}</b>
      <p className="cx-hint">{w('commonModel')}. 고르면 바로 저장되고 모든 방에서 다음 호출부터 적용돼요.</p>
      {st && (
        <>
          <div className="cc-sub-models">
            {(['claude', 'codex'] as const).map((h) => (
              <HelperModelField
                key={h}
                helper={h}
                model={st.models[h]}
                effort={st.efforts[h]}
                catalog={catalogs[h]}
                disabled={busy}
                onSave={(model, effort) => saveModel(h, model, effort)}
              />
            ))}
          </div>
          {st.antigravityOn && (
            <AgyModel st={st} disabled={busy} onPick={(model) => void saveModel('antigravity', model, 'default')} />
          )}
          {engines.map((h) => (
            <RoleField
              key={h}
              label={`${ENGINE_NAME[h]} · ${w('commonRole')}`}
              value={st.roles[h] ?? ''}
              disabled={busy}
              onSave={(role) => saveRole(h, role)}
            />
          ))}
        </>
      )}
      {msg && <p role="status" className={msg.ok ? 'cx-hint' : 'cx-warn'}>{msg.text}</p>}
    </div>
  )
}
