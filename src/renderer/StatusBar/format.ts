// [usage] Formatting helpers for status bar / panel.
import type { AgyLimitGroup, LimitSource, LimitWindow, UsageStatus } from '../../shared/ipc'

/** Antigravity counts these two apart, each with its own limits */
export const AGY_GROUPS: AgyLimitGroup[] = ['gemini', 'other']
export const AGY_GROUP_NAME: Record<AgyLimitGroup, string> = { gemini: 'Gemini', other: 'Claude·GPT' }

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1000) return `${Math.round(n / 1000)}k`
  return String(n)
}

export function fmtReset(s: UsageStatus, now = Date.now()): string {
  if (s.resetAt) {
    const m = Math.round((s.resetAt - now) / 60000)
    if (m <= 0) return '곧 초기화'
    if (m < 60) return `${m}분 뒤 초기화`
    if (m < 60 * 24) return `${Math.floor(m / 60)}시간 ${m % 60 ? (m % 60) + '분 ' : ''}뒤 초기화`.replace('  ', ' ')
    return `${Math.floor(m / 1440)}일 뒤 초기화`
  }
  return ''
}

export function fmtTime(ms?: number): string {
  if (!ms) return '없음'
  return new Date(ms).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export const CLAUDE_LOGIN_TIP = '한도는 Claude Code 로그인으로 확인해요. 터미널에서 claude 를 실행해 로그인해 주세요.'

/** One-line text for a service cell. */
export function cellText(s: UsageStatus): string {
  const parts: string[] = []
  if (s.mode === 'plan-limits') {
    if (s.status === 'unknown' && s.sessionPct === undefined && s.weeklyPct === undefined) return s.hint ?? 'Claude Code 로그인 필요'
    if (s.sessionPct !== undefined) parts.push(`세션 ${Math.round(s.sessionPct)}%`)
    if (s.weeklyPct !== undefined) parts.push(`주간 ${Math.round(s.weeklyPct)}%`)
    const r = fmtReset(s)
    if (r) parts.push(r)
    if (s.stale) parts.push('⟳ 오래됨')
  } else {
    parts.push(`오늘 ${s.todayMessages ?? 0}회`)
    if (s.exactTokensToday !== undefined) parts.push(`${fmtTokens(s.exactTokensToday)} 토큰`)
    else parts.push(`≈${fmtTokens(s.approxTokensToday ?? 0)}`)
    if (s.costTodayKrw !== undefined) parts.push(`₩${Math.round(s.costTodayKrw).toLocaleString('ko-KR')}`)
  }
  if (s.status === 'limit') parts.push('한도')
  return parts.join(' · ')
}

/** "오늘 오전 4:30" / "11월 16일 (일) 오후 11:59" */
export function fmtResetAbs(ms: number | null): string {
  if (!ms) return '알 수 없음'
  const d = new Date(ms)
  const t = d.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })
  if (d.toDateString() === new Date().toDateString()) return `오늘 ${t}`
  const wd = d.toLocaleDateString('ko-KR', { weekday: 'short' })
  return `${d.getMonth() + 1}월 ${d.getDate()}일 (${wd}) ${t}`
}

export function fmtRemain(ms: number | null, now = Date.now()): string {
  if (!ms) return ''
  const m = Math.round((ms - now) / 60000)
  if (m <= 0) return '곧 초기화'
  const d = Math.floor(m / 1440)
  const h = Math.floor((m % 1440) / 60)
  const mm = m % 60
  if (d > 0) return `${d}일 ${h}시간`
  if (h > 0) return `${h}시간 ${mm}분`
  return `${mm}분`
}

export function limitClass(pct: number, alertPct: number): '' | 'warn' | 'limit' {
  return pct >= 95 ? 'limit' : pct >= alertPct ? 'warn' : ''
}

export function limitTop(src: LimitSource): number {
  return Math.max(0, ...src.windows.map((w) => w.usedPct))
}

/** Windows shown in the cell itself (model-scoped extras stay in the tooltip/panel). */
export function cellWindows(src: LimitSource): LimitWindow[] {
  return src.windows.filter((w) => !w.key.startsWith('model:') && !/_(opus|sonnet)$/.test(w.key))
}

export function limitTooltip(name: string, src: LimitSource): string {
  const lines = [`${name} 요금제 한도${src.plan ? ` (${src.plan})` : ''} - 공식 수치`]
  for (const w of src.windows) {
    const rem = fmtRemain(w.resetsAt)
    lines.push(`${w.label} ${Math.round(w.usedPct)}% · 초기화: ${fmtResetAbs(w.resetsAt)}${rem ? ` · 남은 시간 ${rem}` : ''}`)
  }
  lines.push(`마지막 확인: ${fmtTime(src.updatedAt)}${src.stale ? ` (이후 읽기 실패: ${src.error ?? ''})` : ''}`)
  return lines.join('\n')
}
