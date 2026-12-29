// [usage] AI Hub 잔여량 안내 — pure rules, no electron / fs (tested by scripts/quota-note.test.mjs).
// A short note about what is LEFT of the subscriptions (Codex, Claude, and Antigravity while it is switched on), put before the message a person sends in a
// room that has it on (or has helpers), whichever of the two AIs runs the room. Only the AI sees it: it is never stored in the room.
// The app only reports numbers it already read; how work is split is decided by the AI that runs the room.
import type { CcEngine, LimitSource, LimitWindow, UsageLimits } from '../../shared/ipc'

export interface QuotaTier {
  /** this line is used from this remaining % up */
  min: number
  text: string
  /** added when the AI that runs the room is in this tier */
  handoff?: string
}

export interface QuotaNoteConfig {
  /** highest min first; the last one has min 0 */
  tiers: QuotaTier[]
  footer: string
}

// ---------- config ----------

/** one line of text, 1..max characters, else '' */
const line = (v: unknown, max: number): string => {
  const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
  return t.length <= max ? t : ''
}

/** A tier list from a settings file, or null when anything in it is wrong (then the defaults are kept as a whole). */
export function cleanTiers(raw: unknown): QuotaTier[] | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > 10) return null
  const out: QuotaTier[] = []
  for (const v of raw) {
    const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
    const text = line(o.text, 100)
    if (typeof o.min !== 'number' || !Number.isFinite(o.min) || o.min < 0 || o.min > 100 || !text) return null
    if (out.some((t) => t.min === o.min)) return null
    const handoff = line(o.handoff, 300)
    out.push({ min: o.min, text, ...(handoff ? { handoff } : {}) })
  }
  out.sort((a, b) => b.min - a.min)
  return out[out.length - 1].min === 0 ? out : null
}

export function mergeQuotaNoteConfig(defaults: unknown, user: unknown): QuotaNoteConfig {
  const d = (defaults ?? {}) as Record<string, unknown>
  const u = (user && typeof user === 'object' ? user : {}) as Record<string, unknown>
  return { tiers: cleanTiers(u.tiers) ?? cleanTiers(d.tiers) ?? [], footer: line(u.footer, 300) || line(d.footer, 300) }
}

// ---------- which messages ----------

export interface QuotaNoteTarget {
  engine: CcEngine
  /** the room wants it: its 잔여량 안내 switch (Claude rooms, CcRoom.quotaNote) or any helper chosen (CcRoom.helpers:
   *  the note is for deciding what to hand to whom) */
  on: boolean
  /** a person sent it in the room's own chat */
  human: boolean
  /** a message the app made (정리하기, 캐시 유지, 반영해 줘, 단발 검토) */
  appMade: boolean
  teamRoom: boolean
  compareRoom: boolean
  /** what the CLI gets */
  prompt: string
}

export function wantsQuotaNote(t: QuotaNoteTarget): boolean {
  if (t.engine !== 'claude' && t.engine !== 'codex') return false
  if (!t.on) return false
  if (!t.human || t.appMade || t.teamRoom || t.compareRoom) return false
  // Claude reads "/…" as a command only at the very start of the message
  return !(t.engine === 'claude' && t.prompt.trimStart().startsWith('/'))
}

// ---------- the note ----------

const p2 = (n: number): string => String(n).padStart(2, '0')
const clock = (d: Date): string => `${p2(d.getHours())}:${p2(d.getMinutes())}`
const day = (d: Date): string => `${d.getMonth() + 1}월 ${d.getDate()}일`

/** today = "15:20", another day = "12월 17일 00:30" */
function when(ms: number, now: number): string {
  const d = new Date(ms)
  return d.toDateString() === new Date(now).toDateString() ? clock(d) : `${day(d)} ${clock(d)}`
}

/** a reset more than a day away needs no clock time */
const resetText = (ms: number, now: number): string => (ms - now > 24 * 3600_000 ? day(new Date(ms)) : when(ms, now))

/** whole % left, rounded down so the shown number and the tier always agree */
export const remainingPct = (usedPct: number): number => Math.min(100, Math.max(0, Math.floor(100 - usedPct + 1e-6)))

/** a limit of one model only ("주간 Opus"): shown, but the recommendation follows the limits every model shares */
const oneModel = (w: LimitWindow): boolean => w.key.startsWith('model:') || w.key.startsWith('seven_day_')

/** a window name as one short line (a model name comes from the service: never a second line in the note) */
const label = (w: LimitWindow): string => w.label.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/[\[\]]/g, '').trim().slice(0, 40) || '한도'

const usable = (w: LimitWindow): boolean => Number.isFinite(w.usedPct) && (w.resetsAt === null || Number.isFinite(w.resetsAt))

const passed = (w: LimitWindow, now: number): boolean => w.resetsAt !== null && w.resetsAt <= now

function tierOf(src: LimitSource | undefined, cfg: QuotaNoteConfig, now: number): QuotaTier | undefined {
  const known = (src?.windows ?? []).filter((w) => usable(w) && !passed(w, now))
  // the limits every model shares; a one-model limit alone says nothing about the AI as a whole
  const shared = known.filter((w) => !oneModel(w))
  if (!shared.length) return undefined
  const left = Math.min(...shared.map((w) => remainingPct(w.usedPct)))
  return cfg.tiers.find((t) => left >= t.min)
}

function section(name: string, src: LimitSource | undefined, cfg: QuotaNoteConfig, now: number): string[] {
  const windows = (src?.windows ?? []).filter(usable).slice(0, 8)
  if (!src || !src.updatedAt || !windows.some((w) => !passed(w, now))) return [`${name} (확인 불가)`]
  const out = [`${name} (${when(src.updatedAt, now)} 확인${src.stale ? ', 이후 갱신 실패' : ''})`]
  for (const w of windows) {
    if (passed(w, now)) out.push(`- ${label(w)} 잔여 확인 불가 (회복 시각이 지났고 아직 다시 읽지 못함)`)
    else out.push(`- ${label(w)} 잔여 ${remainingPct(w.usedPct)}%${w.resetsAt === null ? '' : ` / 회복 ${resetText(w.resetsAt, now)}`}`)
  }
  const tier = tierOf(src, cfg, now)
  if (tier) out.push(`- 권장: ${tier.text}`)
  return out
}

/** the same names as on the screen (renderer StatusBar/format.ts AGY_GROUP_NAME) */
const AGY_GROUPS = [
  ['gemini', 'Gemini 모델'],
  ['other', 'Claude·GPT 모델']
] as const

/** Antigravity: one line per model group (each has its own limits). Switched off / never read = nothing at all. */
function agySection(src: LimitSource | undefined, cfg: QuotaNoteConfig, now: number): string[] {
  if (!src) return []
  const lines: string[] = []
  let known = false
  for (const [group, name] of AGY_GROUPS) {
    const windows = src.windows.filter((w) => w.group === group && usable(w)).slice(0, 4)
    if (!windows.some((w) => !passed(w, now))) {
      lines.push(`- ${name}: 확인 불가`)
      continue
    }
    known = true
    const parts = windows.map((w) =>
      passed(w, now)
        ? `${label(w)} 잔여 확인 불가`
        : `${label(w)} 잔여 ${remainingPct(w.usedPct)}%${w.resetsAt === null ? '' : ` (회복 ${resetText(w.resetsAt, now)})`}`
    )
    const tier = tierOf({ ...src, windows }, cfg, now)
    lines.push(`- ${name}: ${parts.join(', ')}${tier ? ` / 권장: ${tier.text}` : ''}`)
  }
  if (!src.updatedAt || !known) return ['Antigravity (확인 불가)']
  return [`Antigravity (${when(src.updatedAt, now)} 확인${src.stale ? ', 이후 갱신 실패' : ''})`, ...lines]
}

/** own = the AI that runs this room */
export function quotaNote(limits: UsageLimits, own: 'claude' | 'codex', cfg: QuotaNoteConfig, now: number): string {
  const ownSrc = limits[own]
  const handoff = ownSrc?.updatedAt ? tierOf(ownSrc, cfg, now)?.handoff : undefined
  return [
    `[AI Hub 잔여량 안내 · 지금 ${clock(new Date(now))}]`,
    ...section('Codex', limits.codex, cfg, now),
    ...section('Claude', limits.claude, cfg, now),
    ...agySection(limits.antigravity, cfg, now),
    ...(handoff ? [handoff] : []),
    ...(cfg.footer ? [cfg.footer] : [])
  ].join('\n')
}
