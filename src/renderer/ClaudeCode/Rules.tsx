// [cc] 승인 규칙 of a Claude Code room: list (tool, pattern, 허용/묻기/거절), add, delete, one-click presets.
// Every change is saved at once (cc:setRules; main validates). RulesEditor sits in the room settings dialog,
// RulesDialog opens from the permission chip in the chat header.
import { useEffect, useState } from 'react'
import {
  CC_RULE_MATCH_MAX,
  CC_RULE_OUTSIDE,
  CC_RULE_TOOL_RE,
  CC_RULES_MAX,
  type CcRoom,
  type CcRule,
  type CcRuleAction,
  type CcRulePreset
} from '../../shared/ipc'
import { useOverlay } from '../layout/overlay'
import { useCc } from './store'
import { X } from 'lucide-react'
import { Ic } from './icons'
import '../Settings/settings.css'

export const RULE_ACTION_LABEL: Record<CcRuleAction, string> = { allow: '허용', ask: '묻기', deny: '거절' }
const ACTIONS: CcRuleAction[] = ['allow', 'ask', 'deny']

/** tools offered in the "규칙 추가" row ('' = typed by hand) */
const TOOL_CHOICES: { value: string; label: string; hint: string }[] = [
  { value: 'Bash', label: 'Bash (명령어)', hint: '예: npm test*' },
  { value: 'PowerShell', label: 'PowerShell (명령어)', hint: '예: Remove-Item*' },
  { value: 'Edit', label: 'Edit (파일 고치기)', hint: '예: src/*.ts' },
  { value: 'Write', label: 'Write (파일 쓰기)', hint: '예: *.env' },
  { value: 'Read', label: 'Read (파일 읽기)', hint: '예: *.env' },
  { value: 'WebFetch', label: 'WebFetch (웹 주소)', hint: '예: https://example.com/*' },
  { value: '*', label: '모든 도구', hint: '비워 두면 모든 요청' },
  { value: '', label: '직접 입력…', hint: '패턴 (비워 두면 이 도구 전체)' }
]

const errMsg = (e: unknown): string => String((e as Error)?.message ?? e).replace(/^.*Error: /, '')
const same = (a: Omit<CcRule, 'id'>, b: Omit<CcRule, 'id'>): boolean =>
  a.tool === b.tool && (a.match ?? '') === (b.match ?? '') && a.action === b.action

export const ruleMatchText = (match: string | undefined): string =>
  !match ? '(전체)' : match === CC_RULE_OUTSIDE ? '작업 폴더 밖 경로' : match

export function RulesEditor({ room }: { room: CcRoom }): React.JSX.Element {
  // the room in the store follows main (a rule saved from an approval card shows up here at once)
  const live = useCc().rooms.find((r) => r.id === room.id) ?? room
  const rules = live.rules ?? []
  const [presets, setPresets] = useState<CcRulePreset[]>([])
  const [toolSel, setToolSel] = useState('Bash')
  const [toolText, setToolText] = useState('')
  const [match, setMatch] = useState('')
  const [action, setAction] = useState<CcRuleAction>('ask')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    window.hub
      .invoke('cc:rulePresets')
      .then((p) => alive && setPresets(p))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  const save = async (next: CcRule[]): Promise<boolean> => {
    setBusy(true)
    setError('')
    try {
      await window.hub.invoke('cc:setRules', { roomId: room.id, rules: next })
      return true
    } catch (e) {
      setError(errMsg(e))
      return false
    } finally {
      setBusy(false)
    }
  }

  const tool = toolSel || toolText.trim()
  const toolOk = CC_RULE_TOOL_RE.test(tool)
  const full = rules.length >= CC_RULES_MAX
  const add = async (): Promise<void> => {
    if (!toolOk || full) return
    const m = match.trim()
    const rule: CcRule = { id: '', tool, action, ...(m ? { match: m } : {}) }
    if (rules.some((r) => same(r, rule))) return setError('같은 규칙이 이미 있어요.')
    if (await save([...rules, rule])) setMatch('')
  }
  const addPreset = (p: CcRulePreset): void => {
    const fresh = p.rules.filter((n) => !rules.some((r) => same(r, n)))
    if (!fresh.length) return
    if (rules.length + fresh.length > CC_RULES_MAX) return setError(`규칙은 방마다 ${CC_RULES_MAX}개까지 만들 수 있어요.`)
    void save([...rules, ...fresh.map((n) => ({ ...n, id: '' }))])
  }
  const hint = TOOL_CHOICES.find((t) => t.value === toolSel)?.hint ?? ''

  return (
    <div className="cc-field cc-rules">
      <span>승인 규칙 ({rules.length}개)</span>
      <p className="cx-hint">
        도구를 쓸 때마다 <b>거절 → 묻기 → 허용</b> 순서로 맞는 규칙을 찾아요(목록 순서와는 상관없어요). 맞는 규칙이
        없으면 이 방의 권한 단계대로 해요. '묻기' 규칙은 "계속 허용"이나 '수정 자동 허용' 단계보다 먼저예요. 패턴에서{' '}
        <code>*</code> 는 아무 글자나, <code>?</code> 는 한 글자예요. (대소문자 구분 없음)
      </p>
      {rules.length === 0 ? (
        <div className="cc-rules-empty">아직 규칙이 없어요. 승인 카드에서 "계속 허용"을 누르면 여기에 생겨요.</div>
      ) : (
        <div className="cc-rules-list">
          {rules.map((r) => (
            <div key={r.id} className={`cc-rule act-${r.action}`}>
              <b className="cc-rule-tool" title={r.tool === '*' ? '모든 도구' : r.tool}>
                {r.tool === '*' ? '모든 도구' : r.tool}
              </b>
              <span className={`cc-rule-match${r.match ? '' : ' dim'}`} title={r.match}>
                {ruleMatchText(r.match)}
              </span>
              <select
                className="cx-select cc-rule-act"
                value={r.action}
                disabled={busy}
                aria-label="이 규칙의 동작"
                onChange={(e) =>
                  void save(rules.map((x) => (x.id === r.id ? { ...x, action: e.target.value as CcRuleAction } : x)))
                }
              >
                {ACTIONS.map((a) => (
                  <option key={a} value={a}>
                    {RULE_ACTION_LABEL[a]}
                  </option>
                ))}
              </select>
              <button
                className="cx-btn cc-rule-del"
                disabled={busy}
                title="이 규칙 지우기"
                aria-label="이 규칙 지우기"
                onClick={() => void save(rules.filter((x) => x.id !== r.id))}
              >
                <Ic icon={X} size="md" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="cc-rule-add">
        <select className="cx-select" value={toolSel} aria-label="도구" onChange={(e) => setToolSel(e.target.value)}>
          {TOOL_CHOICES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
        {toolSel === '' && (
          <input
            className="cx-input cc-rule-toolname"
            value={toolText}
            maxLength={128}
            placeholder="도구 이름 (예: mcp__서버__도구)"
            onChange={(e) => setToolText(e.target.value)}
          />
        )}
        <input
          className="cx-input cc-rule-pattern"
          value={match}
          maxLength={CC_RULE_MATCH_MAX}
          placeholder={hint}
          onChange={(e) => setMatch(e.target.value)}
        />
        <select
          className="cx-select cc-rule-act"
          value={action}
          aria-label="동작"
          onChange={(e) => setAction(e.target.value as CcRuleAction)}
        >
          {ACTIONS.map((a) => (
            <option key={a} value={a}>
              {RULE_ACTION_LABEL[a]}
            </option>
          ))}
        </select>
        <button className="cx-btn" disabled={busy || !toolOk || full} onClick={() => void add()}>
          규칙 추가
        </button>
      </div>
      {toolSel === '' && toolText.trim() !== '' && !toolOk && (
        <p className="cx-warn">도구 이름은 영문·숫자·_ . : - 만 쓸 수 있어요.</p>
      )}

      {presets.length > 0 && (
        <details className="cc-rule-presets">
          <summary>추천 '항상 묻기' 규칙 (눌러서 추가)</summary>
          {presets.map((p) => {
            const have = p.rules.every((n) => rules.some((r) => same(r, n)))
            return (
              <div key={p.id} className="cc-rule-preset">
                <span>
                  <b>{p.label}</b>
                  {p.description && <small>{p.description}</small>}
                </span>
                <button className="cx-btn" disabled={busy || have} onClick={() => addPreset(p)}>
                  {have ? '추가됨' : '추가'}
                </button>
              </div>
            )
          })}
          <p className="cx-hint">추천 목록은 설정 폴더의 permission-presets.user.json 파일로 바꿀 수 있어요.</p>
        </details>
      )}
      {error && <p className="cx-warn">{error}</p>}
      <p className="cx-hint">
        알아 두기: 명령어는 Claude 가 보낸 글자 그대로 비교해요. '허용' 패턴은 <code>&amp;&amp;</code> <code>;</code>{' '}
        <code>|</code> <code>&gt;</code> 로 이어 붙인 명령에는 적용되지 않고(다시 물어봐요), '묻기 · 거절' 패턴은 이어 붙인
        명령의 각 부분도 살펴봐요. 그래도 모든 우회를 막아 주지는 못하니 안전장치가 아니라 편의 기능으로 써 주세요. 내
        Claude 설정(settings.json)에서 거절한 것은 여기서 허용해도 거절돼요.
      </p>
    </div>
  )
}

export function RulesDialog({ room, onClose }: { room: CcRoom; onClose: () => void }): React.JSX.Element {
  useOverlay(true) // web views draw on top of app UI otherwise
  useEffect(() => {
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])
  return (
    <div className="cx-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cx-modal cc-dialog" role="dialog" aria-label="승인 규칙">
        <div className="cx-head">
          <h2>승인 규칙 · {room.name}</h2>
          <button className="cx-x" aria-label="닫기" title="닫기 (Esc)" onClick={onClose}>
            <Ic icon={X} size="md" />
          </button>
        </div>
        <div className="cc-dialog-body">
          <RulesEditor room={room} />
        </div>
        <div className="cc-dialog-foot">
          <span style={{ flex: 1 }} />
          <button className="cx-btn primary" onClick={onClose}>
            닫기
          </button>
        </div>
      </div>
    </div>
  )
}
