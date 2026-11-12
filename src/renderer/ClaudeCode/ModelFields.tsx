// [cc] "모델" + "추론 강도" fields for one engine (room dialog, header chip popover, compare dialog).
// Claude: alias list + 직접 입력 (full model id). Codex: 기본 + 직접 입력. Antigravity: slug + [목록 불러오기].
// Effort options come from CC_EFFORTS_OF (values the installed CLI / SDK version accepts).
import { useState } from 'react'
import { CC_EFFORTS_OF, CC_MODEL_ID_RE, CC_MODELS, type CcEffort, type CcEngine, type CcModel } from '../../shared/ipc'
import { effortOption, MODEL_LABEL } from './labels'

export interface ModelValue {
  model: CcModel
  modelSlug: string
  effort: CcEffort
}

/** null = ok, otherwise the problem (Korean) */
export function modelProblem(engine: CcEngine, v: ModelValue): string | null {
  const slug = v.modelSlug.trim()
  if (engine === 'claude' && v.model === 'custom' && !slug) return '모델 ID를 입력해 주세요.'
  if ((engine !== 'claude' || v.model === 'custom') && slug && !CC_MODEL_ID_RE.test(slug))
    return '모델 이름은 영문·숫자·.-_:/@+ 만 쓸 수 있어요.'
  return null
}

/** IPC shape (slug only where it is used) */
export const modelInput = (engine: CcEngine, v: ModelValue): ModelValue => ({
  model: engine === 'claude' ? v.model : 'default',
  modelSlug: engine === 'claude' && v.model !== 'custom' ? '' : v.modelSlug.trim(),
  effort: CC_EFFORTS_OF[engine].includes(v.effort) ? v.effort : 'default'
})

interface Props {
  engine: CcEngine
  value: ModelValue
  onChange: (v: ModelValue) => void
  /** compact = no hints (popover / compare columns) */
  compact?: boolean
  /** unique per mounted instance (datalist id) */
  idSuffix?: string
}

export function ModelFields({ engine, value, onChange, compact, idSuffix = '' }: Props): React.JSX.Element {
  const [agy, setAgy] = useState<{ list: string[]; note: string; busy: boolean }>({ list: [], note: '', busy: false })
  const set = (p: Partial<ModelValue>): void => onChange({ ...value, ...p })
  const problem = modelProblem(engine, value)
  const listId = `cc-models-${engine}${idSuffix}`

  const loadAgy = async (): Promise<void> => {
    setAgy((m) => ({ ...m, busy: true, note: '' }))
    try {
      const r = await window.hub.invoke('cc:models', { engine: 'antigravity' })
      setAgy({
        list: r.models,
        busy: false,
        note: r.error ?? (r.models.length ? `${r.models.length}개를 찾았어요. 입력칸을 눌러 고르세요.` : '목록이 비어 있어요.')
      })
    } catch (e) {
      setAgy({ list: [], busy: false, note: String((e as Error).message).replace(/^.*Error: /, '') })
    }
  }

  const slugInput = (placeholder: string): React.JSX.Element => (
    <input
      className="cx-input"
      value={value.modelSlug}
      maxLength={80}
      list={engine === 'antigravity' ? listId : undefined}
      placeholder={placeholder}
      spellCheck={false}
      onChange={(e) => set({ modelSlug: e.target.value })}
    />
  )

  return (
    <>
      {engine === 'claude' ? (
        <div className="cc-field">
          <span>모델</span>
          <select className="cx-select" value={value.model} onChange={(e) => set({ model: e.target.value as CcModel })}>
            {CC_MODELS.map((m) => (
              <option key={m} value={m}>
                {MODEL_LABEL[m]}
              </option>
            ))}
          </select>
          {value.model === 'custom' && slugInput('예: claude-haiku-4-5')}
        </div>
      ) : engine === 'codex' ? (
        <div className="cc-field">
          <span>모델 (비워 두면 Codex 기본 모델)</span>
          {slugInput('기본 (Codex 설정) · 예: gpt-5-codex')}
        </div>
      ) : (
        <div className="cc-field">
          <span>모델 (비워 두면 agy 기본 모델)</span>
          <div className="cc-folder-row">
            {slugInput('기본 (agy 설정)')}
            <button className="cx-btn" disabled={agy.busy} onClick={() => void loadAgy()}>
              {agy.busy ? '불러오는 중…' : '목록 불러오기'}
            </button>
          </div>
          <datalist id={listId}>
            {agy.list.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          {agy.note && <p className="cx-hint">{agy.note}</p>}
        </div>
      )}
      {problem && <p className="cx-warn">{problem}</p>}
      {!compact && (engine !== 'claude' || value.model === 'custom') && (
        <p className="cx-hint">없는 모델 이름이면 실행이 바로 실패해요. 모르면 비워 두세요.</p>
      )}
      <label className="cc-field">
        <span>추론 강도{compact ? '' : ' (높을수록 꼼꼼하지만 느리고 사용량이 늘어요)'}</span>
        <select className="cx-select" value={value.effort} onChange={(e) => set({ effort: e.target.value as CcEffort })}>
          {CC_EFFORTS_OF[engine].map((f) => (
            <option key={f} value={f}>
              {effortOption(engine, f)}
            </option>
          ))}
        </select>
      </label>
      {!compact && value.effort !== 'default' && (
        <p className="cx-hint">모델이 이 강도를 지원하지 않으면 {engine === 'claude' ? '가능한 단계로 낮춰 실행돼요.' : '실행이 실패할 수 있어요.'}</p>
      )}
    </>
  )
}
