import { useState } from 'react'
import { ccEffortsOf, ccFindModel } from '../../shared/ccModels'
import {
  CC_EFFORTS_OF,
  CC_MODEL_VALUE_RE,
  SUBAGENT_MODEL_RE,
  type CcEffort,
  type CcHelperEffort,
  type CcMcpEngine,
  type CcModelCatalog
} from '../../shared/ipc'
import { EFFORT_SHORT, ENGINE_NAME, effortOption } from './labels'
import { CUSTOM, ModelPicker } from './ModelPicker'

interface Props {
  helper: CcMcpEngine
  model: string
  effort: CcHelperEffort
  catalog: CcModelCatalog | undefined
  disabled: boolean
  onSave: (model: string, effort: CcHelperEffort) => Promise<boolean>
}

const shortEffort = (e: CcHelperEffort): string => e === 'persistent' ? '지속 (persistent)' : EFFORT_SHORT[e]

/** A helper setting is global. Keep manual ID edits local until the user commits them. */
export function HelperModelField({ helper, model, effort, catalog, disabled, onSave }: Props): React.JSX.Element {
  const [draft, setDraft] = useState<string | null>(null)
  const name = ENGINE_NAME[helper]
  const entry = ccFindModel(catalog, model)
  const allowed = CC_EFFORTS_OF[helper]
  const efforts = (value: string): CcHelperEffort[] =>
    ccEffortsOf(ccFindModel(catalog, value), allowed).filter(
      (v): v is CcHelperEffort => allowed.includes(v as CcEffort) || (helper === 'codex' && v === 'persistent')
    )
  const choices = efforts(model)
  const recommended = choices.find((f) => f === entry?.defaultEffort)
  const supported = choices.includes(effort)
  const typed = draft?.trim() ?? ''
  const valid = SUBAGENT_MODEL_RE.test(typed) || CC_MODEL_VALUE_RE.test(typed)

  const pick = async (value: string): Promise<void> => {
    if (value === CUSTOM) {
      setDraft((current) => current ?? (model || entry?.id || ''))
      return
    }
    const next = value === 'default' ? '' : value
    const level = efforts(next).includes(effort) ? effort : 'default'
    if ((next === model && level === effort) || await onSave(next, level)) setDraft(null)
  }

  return (
    <fieldset className="cc-sub-model" disabled={disabled}>
      <legend>{name}</legend>
      <ModelPicker
        engine={helper}
        label={`${name} 도우미 기본 모델`}
        showRefresh
        catalog={catalog}
        value={model}
        custom={draft !== null}
        onPick={(v) => void pick(v)}
      />
      {draft !== null && (
        <>
          <div className="cc-sub-model-input">
            <input
              className="cx-input"
              aria-label={`${name} 도우미 모델 ID`}
              value={draft}
              placeholder="전체 모델 ID"
              spellCheck={false}
              maxLength={81}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && valid) void pick(typed)
              }}
            />
            <button type="button" className="cx-btn primary" disabled={!valid} onClick={() => void pick(typed)}>저장</button>
            <button type="button" className="cx-btn" onClick={() => setDraft(null)}>취소</button>
          </div>
          {typed && !valid && <p className="cx-warn">공백이나 특수 문자가 있는지 확인해 주세요.</p>}
        </>
      )}
      <label className="cc-sub-effort">
        추론 강도
        <select
          className="cx-select"
          aria-label={`${name} 도우미 추론 강도`}
          value={supported ? effort : 'default'}
          disabled={draft !== null || choices.length < 2}
          onChange={(e) => void onSave(model, e.target.value as CcHelperEffort)}
        >
          {choices.map((f) => (
            <option key={f} value={f}>
              {f === 'default' && recommended ? `기본 (${shortEffort(recommended)})`
                : f === 'persistent' ? shortEffort(f) : effortOption(helper, f)}
            </option>
          ))}
        </select>
      </label>
      {draft === null && !entry && model && (
        <p className="cx-hint">저장된 모델이 목록에 없어요. 모델 ID와 지원하는 강도를 확인해 주세요.</p>
      )}
      {!supported && <p className="cx-hint">저장된 강도를 지원하지 않아 기본 강도로 표시해요.</p>}
      {supported && choices.length < 2 && <p className="cx-hint">이 모델은 추론 강도를 선택할 수 없어요.</p>}
    </fieldset>
  )
}
