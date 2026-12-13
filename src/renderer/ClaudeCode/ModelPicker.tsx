// [cc] Model picker (Claude Code / Codex): the models the installed CLI really offers, grouped by family, each row
// with its exact version, a short description, the full model id and badges (기본 / 최신 / 이전 버전).
// Older versions are folded under "이전 모델 보기". The list opens in place (no floating layer), so it works the
// same inside the room dialog, the header chip popover, the compare dialog and the AI 회의 dialog.
import { useMemo, useState } from 'react'
import type { CcEngine, CcModelCatalog, CcModelInfo } from '../../shared/ipc'
import { ccFindModel, ccIsLatest } from '../../shared/ccModels'
import { familyLabel, fmtWhen, modelDescKo } from './labels'
import { refreshCatalog } from './models'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { Ic } from './icons'

const CLI_NAME: Record<CcEngine, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'agy' }
const SOURCE_NOTE: Record<CcModelCatalog['source'], string> = {
  live: '실시간',
  cache: '저장된 목록',
  builtin: '기본 목록'
}
/** fold older versions only when there are more than this many */
const FOLD_MIN = 2

interface Row {
  /** '' = the default row, CUSTOM = 직접 입력 */
  value: string
  title: string
  desc: string
  idLine: string
  badges: Array<{ text: string; kind: 'def' | 'new' | 'old' }>
}

export const CUSTOM = '\u0000custom'

function rowOf(cat: CcModelCatalog, m: CcModelInfo, defaultId: string): Row {
  const latest = ccIsLatest(cat, m)
  const badges: Row['badges'] = []
  if (latest === true) badges.push({ text: '최신', kind: 'new' })
  if (latest === false) badges.push({ text: '이전 버전', kind: 'old' })
  if (m.isDefault || (defaultId && m.id === defaultId)) badges.push({ text: '기본', kind: 'def' })
  return {
    value: m.value,
    title: m.name || m.value,
    desc: modelDescKo(m.description),
    // an alias shows what it points to right now
    idLine: m.id && m.id !== m.value ? `${m.value} → ${m.id}` : m.id || m.value,
    badges
  }
}

interface Props {
  engine: CcEngine
  catalog: CcModelCatalog | undefined
  /** Distinguish the pickers when several helpers share a settings panel. */
  label?: string
  /** Keep the list source and refresh action visible even when the picker is closed. */
  showRefresh?: boolean
  /** catalog value; '' or 'default' = default model; anything not in the list = typed id */
  value: string
  /** the user is typing an id (직접 입력) */
  custom: boolean
  onPick: (value: string) => void
}

export function ModelPicker({ engine, catalog, label, showRefresh, value, custom, onPick }: Props): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [showOld, setShowOld] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refreshError, setRefreshError] = useState('')

  const isDefault = !custom && (!value || value === 'default')
  const view = useMemo(() => {
    const models = catalog?.models ?? []
    const def = ccFindModel(catalog, 'default')
    const defaultRow: Row = {
      value: '',
      title: def?.name ? `기본 (추천) · 지금은 ${def.name}` : `기본 (${CLI_NAME[engine]} 설정)`,
      desc: def?.description ? modelDescKo(def.description) : `${CLI_NAME[engine]} 가 정해 둔 모델을 써요.`,
      idLine: def?.id ?? '',
      badges: [{ text: '기본', kind: 'def' }]
    }
    const rest = models.filter((m) => m.value !== 'default')
    const old = catalog ? rest.filter((m) => ccIsLatest(catalog, m) === false) : []
    const fold = old.length > FOLD_MIN
    // family groups in the order the CLI lists them
    const groups: Array<{ family: string; rows: Array<Row & { old: boolean }> }> = []
    for (const m of rest) {
      const family = familyLabel(m.family)
      let g = groups.find((x) => x.family === family)
      if (!g) groups.push((g = { family, rows: [] }))
      g.rows.push({ ...rowOf(catalog as CcModelCatalog, m, def?.id ?? ''), old: fold && old.includes(m) })
    }
    const selectedOld = groups.some((g) => g.rows.some((r) => r.old && r.value === value))
    return { defaultRow, groups, oldCount: fold ? old.length : 0, selectedOld }
  }, [catalog, engine, value])

  const current: Row | undefined = custom
    ? undefined
    : isDefault
      ? view.defaultRow
      : view.groups.flatMap((g) => g.rows).find((r) => r.value === value)
  const oldShown = showOld || view.selectedOld

  const pick = (v: string): void => {
    onPick(v)
    setOpen(false)
  }

  const refresh = async (): Promise<void> => {
    setBusy(true)
    setRefreshError('')
    try {
      // Catalog errors live in the shared snapshot and clear on the next successful read.
      await refreshCatalog(engine)
    } catch (e) {
      setRefreshError(String((e as Error).message).replace(/^.*Error: /, ''))
    } finally {
      setBusy(false)
    }
  }

  const rowButton = (r: Row, on: boolean): React.JSX.Element => (
    <button
      key={r.value}
      type="button"
      role="option"
      aria-selected={on}
      className={`cc-mp-row${on ? ' on' : ''}`}
      onClick={() => pick(r.value)}
    >
      <span className="cc-mp-name">
        {r.title}
        {r.badges.map((b) => (
          <em key={b.text} className={`cc-mp-badge ${b.kind}`}>
            {b.text}
          </em>
        ))}
      </span>
      {r.desc && <span className="cc-mp-desc">{r.desc}</span>}
      {r.idLine && <code className="cc-mp-id">{r.idLine}</code>}
    </button>
  )

  const footer = (
    <>
      <div className="cc-mp-foot">
        <small>
          {catalog?.fetchedAt ? `마지막 확인: ${fmtWhen(catalog.fetchedAt)}` : '아직 확인하지 못했어요'} ·{' '}
          {SOURCE_NOTE[catalog?.source ?? 'builtin']}
          {catalog?.refreshing && !busy ? ' · 확인 중…' : ''}
        </small>
        <button
          type="button"
          className="cx-btn"
          disabled={busy}
          title={`${CLI_NAME[engine]} 에서 모델 목록을 다시 읽어요 (질문을 보내지 않아 사용량이 들지 않아요)`}
          onClick={() => void refresh()}
        >
          {busy ? '확인 중… (최대 30초)' : '모델 목록 새로고침'}
        </button>
      </div>
      {(refreshError || catalog?.error) && (
        <p className="cc-mp-error">
          목록을 새로 읽지 못해 {SOURCE_NOTE[catalog?.source ?? 'builtin']}을 보여 드려요: {refreshError || catalog?.error}
        </p>
      )}
    </>
  )

  return (
    <div className="cc-mp">
      <button
        type="button"
        className={`cc-mp-current${open ? ' open' : ''}`}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        title="눌러서 모델 목록을 펼쳐요"
        onClick={() => setOpen((o) => !o)}
      >
        <span className="cc-mp-name">
          {custom ? '직접 입력' : (current?.title ?? value)}
          {current?.badges.map((b) => (
            <em key={b.text} className={`cc-mp-badge ${b.kind}`}>
              {b.text}
            </em>
          ))}
        </span>
        {!custom && (current ? current.idLine : value) && <code className="cc-mp-id">{current ? current.idLine : value}</code>}
        <i className="cc-mp-caret" aria-hidden>
          <Ic icon={open ? ChevronUp : ChevronDown} />
        </i>
      </button>
      {open && (
        <div className="cc-mp-list" role="listbox" aria-label={label ?? '모델'}>
          {rowButton(view.defaultRow, isDefault)}
          {view.groups.map((g) => {
            const rows = g.rows.filter((r) => !r.old || oldShown)
            if (!rows.length) return null
            return (
              <div key={g.family} className="cc-mp-group">
                <div className="cc-mp-family">{g.family}</div>
                {rows.map((r) => rowButton(r, !custom && r.value === value))}
              </div>
            )
          })}
          {view.oldCount > 0 && !view.selectedOld && (
            <button type="button" className="cc-mp-more" onClick={() => setShowOld((s) => !s)}>
              {showOld ? '이전 모델 접기' : `이전 모델 보기 (${view.oldCount}개)`}
              <Ic icon={showOld ? ChevronUp : ChevronDown} size="xs" />
            </button>
          )}
          <button
            type="button"
            role="option"
            aria-selected={custom}
            className={`cc-mp-row${custom ? ' on' : ''}`}
            onClick={() => pick(CUSTOM)}
          >
            <span className="cc-mp-name">직접 입력</span>
            <span className="cc-mp-desc">목록에 없는 모델 ID를 직접 적어요.</span>
          </button>
          {!showRefresh && footer}
        </div>
      )}
      {showRefresh && footer}
    </div>
  )
}
