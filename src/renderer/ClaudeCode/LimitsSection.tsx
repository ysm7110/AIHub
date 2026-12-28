// [cc] "사용량 한도" (plan limit windows: 5-hour / weekly %) at the top of the token usage card. Data and formatting
// come from the usage area (StatusBar useLimits + format helpers, read-only); this file only lays it out.
import { useEffect, useState } from 'react'
import type { AgyLimitGroup, CcEngine, LimitSource } from '../../shared/ipc'
import { emitApp } from '../layout/appBus'
import { useLimits } from '../StatusBar'
import { History, RefreshCw, Timer } from 'lucide-react'
import { FORECAST_TIP, fmtSpanShort, forecastLine, setAdvisorEnabled, useAdvisorPrefs } from './advisor'
import { Ic } from './icons'
import { cellWindows, fmtRemain, limitClass, limitTooltip, limitTop } from '../StatusBar/format'

/** settings.usage.alertPct, read once for every pane */
let alertPctCache: number | null = null
let alertPctAsk: Promise<number> | null = null
export function useAlertPct(): number {
  const [v, setV] = useState(alertPctCache ?? 80)
  useEffect(() => {
    if (alertPctCache !== null) return
    alertPctAsk ??= window.hub
      .invoke('custom:getSettings')
      .then((s) => {
        const n = Number(s.usage?.alertPct)
        alertPctCache = Number.isFinite(n) && n > 0 && n <= 100 ? n : 80
        return alertPctCache
      })
      .catch(() => 80)
    let alive = true
    void alertPctAsk.then((n) => alive && setV(n))
    return () => {
      alive = false
    }
  }, [])
  return v
}

const NAME: Record<CcEngine, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }
const GROUP_NAME: Record<AgyLimitGroup, string> = { gemini: 'Gemini', other: 'Claude·GPT' }
/** which Antigravity limit a model uses; a room without a chosen model gets the Gemini one (the chip says which is shown) */
const groupOfModel = (slug: string | undefined): AgyLimitGroup => (!slug?.trim() || /gemini/i.test(slug) ? 'gemini' : 'other')
const remainText = (ms: number | null): string => {
  const r = fmtRemain(ms)
  return !r ? '' : r === '곧 초기화' ? r : `${r} 후 초기화`
}

export function LimitsSection({ engine, modelSlug }: { engine: CcEngine; modelSlug?: string }): React.JSX.Element {
  const limits = useLimits()
  const alertPct = useAlertPct()
  const adv = useAdvisorPrefs()
  // a manual refresh returns fresh numbers right away; keep whichever copy is newer
  const [freshOf, setFresh] = useState<{ engine: CcEngine; src?: LimitSource } | undefined>()
  const fresh = freshOf?.engine === engine ? freshOf.src : undefined
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  useEffect(() => {
    if (!note) return
    const t = window.setTimeout(() => setNote(''), 8000)
    return () => window.clearTimeout(t)
  }, [note])

  const hooked = limits[engine]
  // (Antigravity can be switched off, so its numbers are only ever the ones main still has)
  const all = engine !== 'antigravity' && fresh && (!hooked || fresh.updatedAt > hooked.updatedAt) ? fresh : hooked
  // Antigravity: only the limits of the room's model are drawn; the other group is in the chip's tooltip
  const agy = engine === 'antigravity'
  const group = agy ? groupOfModel(modelSlug) : undefined
  const src = all && group ? { ...all, windows: all.windows.filter((w) => w.group === group) } : all
  const wins = src ? cellWindows(src) : []
  const name = NAME[engine]
  const top = src && wins.length ? limitClass(limitTop(src), alertPct) : ''

  const refresh = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const r = await window.hub.invoke('usage:limitsRefresh')
      setFresh({ engine, src: r.limits[engine] })
      setNote(r.throttled ? `방금 확인했어요. ${Math.ceil(r.nextInMs / 1000)}초 뒤에 다시 눌러 주세요.` : '')
    } catch (e) {
      setNote(`새로 고치지 못했어요: ${(e as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={`cc-lim${top ? ` ${top}` : ''}`}>
      <div className="cc-lim-head">
        <span className="cc-usage-title">사용량 한도</span>
        {src?.plan && (
          <span className="cc-lim-plan" title={`${name} 요금제: ${src.plan}`}>
            {src.plan}
          </span>
        )}
        {group && all && all.windows.length > 0 && (
          <span
            className="cc-lim-plan cc-lim-group"
            title={[
              modelSlug?.trim() ? '이 방의 모델이 쓰는 한도예요.' : '방에 모델을 정하지 않아 Gemini 한도를 보여 줘요.',
              ...(['gemini', 'other'] as const).map(
                (g) =>
                  `${GROUP_NAME[g]}: ${
                    all.windows
                      .filter((w) => w.group === g)
                      .map((w) => `${w.label} ${Math.round(w.usedPct)}% 사용`)
                      .join(' · ') || '정보 없음'
                  }`
              )
            ].join('\n')}
          >
            {GROUP_NAME[group]}
          </span>
        )}
        {src?.stale && (
          <span className="cc-lim-stale" title={`마지막으로 읽은 값이에요. 이후 읽기 실패: ${src.error ?? '알 수 없음'}`}>
            <Ic icon={History} size="xs" />
          </span>
        )}
        <button
          className="cc-lim-btn"
          disabled={busy}
          title={note || `${name} 한도 새로 고치기`}
          aria-label="한도 새로 고치기"
          onClick={() => void refresh()}
        >
          <Ic icon={RefreshCw} size="xs" />
        </button>
        {/* 상세 패널과 한도 도우미는 아직 Claude·Codex 만 다뤄요 */}
        {!agy && <button
          className="cc-lim-link"
          title="사용량 상세 패널 열기"
          onClick={() => emitApp('panel:open', { panel: 'usage' })}
        >
          상세
        </button>}
        {/* 낮은 목록에서만 보이는 한도 도우미 스위치 (아래 체크 줄 대신, claude-code.css) */}
        {!agy && <button
          className={`cc-lim-advbtn${adv.enabled ? ' on' : ''}`}
          aria-pressed={adv.enabled}
          title={`한도 도우미 ${adv.enabled ? '켜짐' : '꺼짐'} (눌러서 ${adv.enabled ? '끄기' : '켜기'})\n한도가 거의 찼을 때 입력창 위에 알려 주고, 가벼운 모델로 바꾸기·초기화 뒤에 보내기를 도와줘요. (자동으로 바꾸지는 않아요)`}
          aria-label="한도 도우미"
          onClick={() => void setAdvisorEnabled(!adv.enabled)}
        >
          <Ic icon={Timer} size="xs" />
        </button>}
      </div>

      <div className="cc-lim-rows">
      {src && wins.length > 0 ? (
        wins.map((w) => {
          const cls = limitClass(w.usedPct, alertPct)
          const pct = Math.max(0, Math.min(100, Math.round(w.usedPct)))
          const rem = remainText(w.resetsAt)
          // 한도 도우미: the forecast sentence lives in the tooltip; only a risky window (runs out before its
          // reset) gets a small mark on the row
          const fc = adv.enabled && !agy ? forecastLine(w) : null
          const risky = fc?.warn && fc.left !== undefined
          const tip = `${limitTooltip(group ? `${name} ${GROUP_NAME[group]}` : name, src)}${fc ? `

${w.label}: ${fc.text}
${FORECAST_TIP}` : ''}`
          return (
            <div key={w.key} className={`cc-lim-row${cls ? ` ${cls}` : ''}${risky ? ' risky' : ''}`} title={tip}>
              <span className="cc-lim-label">{w.label}</span>
              <span className="cc-lim-bar">
                <i style={{ width: `${pct}%` }} />
              </span>
              <span className="cc-lim-pct">{pct}%</span>
              {risky && (
                <span className="cc-lim-fc" aria-label={fc.text}>
                  <Ic icon={Timer} size="xs" />
                  {fmtSpanShort(fc.left ?? 0)}
                </span>
              )}
              {cls && rem && <span className="cc-lim-eta">{rem}</span>}
            </div>
          )
        })
      ) : (
        <div className="cc-lim-empty" title={src?.error ?? ''}>
          {agy && src?.error ? src.error : '한도 정보 없음(로그인/CLI 확인)'}
        </div>
      )}
      </div>
      {note && <div className="cc-lim-note">{note}</div>}
      {!agy && <label
        className="cc-lim-adv"
        title="한도가 거의 찼을 때 입력창 위에 알려 주고, 가벼운 모델로 바꾸기·초기화 뒤에 보내기를 도와줘요. (자동으로 바꾸지는 않아요)"
      >
        <input type="checkbox" checked={adv.enabled} onChange={(e) => void setAdvisorEnabled(e.target.checked)} />
        한도 도우미 {adv.enabled ? '켜짐' : '꺼짐'}
      </label>}
    </div>
  )
}
