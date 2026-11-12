// [cc] "모델" + "추론 강도" fields for one engine (room dialog, header chip popover, compare dialog, AI 회의 dialog).
// Claude / Codex: ModelPicker (the CLI's real model list with versions) + 직접 입력. Antigravity: slug + [목록 불러오기].
// Effort options are the chosen model's own list (catalog CcModelInfo.efforts); for a typed / unknown model, every
// value the engine accepts (CC_EFFORTS_OF).
import { useState } from 'react'
import { CC_EFFORTS_OF, CC_MODEL_ID_RE, CC_MODEL_VALUE_RE, type CcEffort, type CcEngine, type CcModel } from '../../shared/ipc'
import { ccEffortsOf, ccFindModel, ccModelFields, ccModelValue } from '../../shared/ccModels'
import { EFFORT_SHORT, effortOption } from './labels'
import { CUSTOM, ModelPicker } from './ModelPicker'
import { catalogOf, useModelCatalogs } from './models'

export interface ModelValue {
  model: CcModel
  modelSlug: string
  effort: CcEffort
}

/** null = ok, otherwise the problem (Korean) */
export function modelProblem(engine: CcEngine, v: ModelValue): string | null {
  const slug = v.modelSlug.trim()
  if (engine === 'claude' && v.model === 'custom' && !slug) return '모델 ID를 입력해 주세요.'
  if (engine === 'antigravity') return slug && !CC_MODEL_ID_RE.test(slug) ? '모델 이름은 영문·숫자·.-_:/@+ 만 쓸 수 있어요.' : null
  if ((engine !== 'claude' || v.model === 'custom') && slug && !CC_MODEL_VALUE_RE.test(slug))
    return '모델 ID는 영문·숫자·.-_:[] 만 쓸 수 있어요.'
  return null
}

/** Efforts the chosen model accepts ('default' first): its catalog row, or the engine's whole list when unknown. */
function effortsFor(engine: CcEngine, v: Pick<ModelValue, 'model' | 'modelSlug'>): CcEffort[] {
  const entry = ccFindModel(catalogOf(engine), ccModelValue({ engine, model: v.model, modelSlug: v.modelSlug.trim() }))
  const all = CC_EFFORTS_OF[engine]
  return ccEffortsOf(entry, all).filter((e): e is CcEffort => all.includes(e as CcEffort))
}

/** IPC shape (slug only where it is used; an effort the model does not have becomes 'default') */
export const modelInput = (engine: CcEngine, v: ModelValue): ModelValue => {
  const slug = v.modelSlug.trim()
  const m = engine === 'antigravity' ? { model: 'default' as CcModel, modelSlug: slug } : ccModelFields(engine, ccModelValue({ engine, model: v.model, modelSlug: slug }))
  return { ...m, effort: effortsFor(engine, m).includes(v.effort) ? v.effort : 'default' }
}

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
  const catalog = useModelCatalogs([engine])[engine]
  const [agy, setAgy] = useState<{ list: string[]; note: string; busy: boolean }>({ list: [], note: '', busy: false })
  /** null = decide from the value (typed id = not in the list) */
  const [typing, setTyping] = useState<boolean | null>(null)
  const [note, setNote] = useState('')
  const set = (p: Partial<ModelValue>): void => onChange({ ...value, ...p })
  const problem = modelProblem(engine, value)
  const listId = `cc-models-${engine}${idSuffix}`

  const picked = ccModelValue({ engine, model: value.model, modelSlug: value.modelSlug.trim() })
  const entry = ccFindModel(catalog, picked)
  const custom =
    engine !== 'antigravity' &&
    ((engine === 'claude' && value.model === 'custom' && !value.modelSlug.trim()) ||
      (typing ?? (picked !== 'default' && !!catalog && !entry)))
  const efforts = custom ? CC_EFFORTS_OF[engine] : effortsFor(engine, value)
  // a saved effort this model does not have: shown (and run) as the model's default
  const effortShown: CcEffort = efforts.includes(value.effort) ? value.effort : 'default'
  const noEffort = efforts.length <= 1

  const pickModel = (v: string): void => {
    setNote('')
    if (v === CUSTOM) {
      setTyping(true)
      // Claude keeps typed ids under 'custom'; start from the current choice so it can be edited
      if (engine === 'claude' && value.model !== 'custom') onChange({ ...value, model: 'custom', modelSlug: entry?.id ?? '' })
      return
    }
    setTyping(false)
    const next = { ...value, ...ccModelFields(engine, v) }
    const ok = effortsFor(engine, next)
    if (value.effort !== 'default' && !ok.includes(value.effort)) {
      const name = ccFindModel(catalog, v || 'default')?.name || '이 모델'
      setNote(`${name} 은(는) 추론 강도 '${EFFORT_SHORT[value.effort]}' 을(를) 지원하지 않아서 '기본'으로 바꿨어요.`)
      next.effort = 'default'
    }
    onChange(next)
  }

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
      {engine !== 'antigravity' ? (
        <div className="cc-field">
          <span>모델{compact ? '' : ' (버전까지 정확히 고를 수 있어요)'}</span>
          <ModelPicker engine={engine} catalog={catalog} value={picked} custom={custom} onPick={pickModel} />
          {custom && slugInput(engine === 'claude' ? '전체 모델 ID · 예: claude-opus-4-6' : '전체 모델 ID · 예: gpt-5.6-terra')}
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
      {!compact && (engine === 'antigravity' || custom) && (
        <p className="cx-hint">없는 모델 이름이면 실행이 바로 실패해요. 모르면 {engine === 'antigravity' ? '비워 두세요.' : '목록에서 골라 주세요.'}</p>
      )}
      {!compact && engine !== 'antigravity' && !custom && (
        <p className="cx-hint">요금제에 따라 일부 모델은 쓸 수 없을 수 있어요. 실행이 실패하면 다른 모델을 골라 주세요.</p>
      )}
      <label className="cc-field">
        <span>추론 강도{compact ? '' : ' (높을수록 꼼꼼하지만 느리고 사용량이 늘어요)'}</span>
        <select
          className="cx-select"
          value={effortShown}
          disabled={noEffort}
          onChange={(e) => {
            setNote('')
            set({ effort: e.target.value as CcEffort })
          }}
        >
          {efforts.map((f) => (
            <option key={f} value={f}>
              {f === 'default' && !custom && entry?.defaultEffort && entry.defaultEffort in EFFORT_SHORT
                ? `기본 (${EFFORT_SHORT[entry.defaultEffort as CcEffort]})`
                : effortOption(engine, f)}
            </option>
          ))}
        </select>
      </label>
      {note && <p className="cx-hint cc-mp-note">{note}</p>}
      {!note && effortShown !== value.effort && (
        <p className="cx-hint cc-mp-note">
          이 모델은 추론 강도 '{EFFORT_SHORT[value.effort]}' 을(를) 지원하지 않아서 모델의 기본 강도로 실행돼요.
        </p>
      )}
      {noEffort && !custom && <p className="cx-hint">이 모델은 추론 강도를 고를 수 없어요.</p>}
      {!compact && !noEffort && (engine === 'antigravity' || custom) && effortShown !== 'default' && (
        <p className="cx-hint">모델이 이 강도를 지원하지 않으면 {engine === 'claude' ? '가능한 단계로 낮춰 실행돼요.' : '실행이 실패할 수 있어요.'}</p>
      )}
    </>
  )
}
