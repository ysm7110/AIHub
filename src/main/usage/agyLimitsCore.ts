// [usage] Antigravity plan limits: pure rules, no electron / fs (tested by scripts/agy-limits.test.mjs).
// Source: `agy usage --json` (official subcommand since CLI 1.5.22; no prompt is sent, no tokens are used).
// Its JSON is { status, command: { name: 'usage', data: { groups: [{ name, buckets: [{ id, window, remaining_fraction,
// reset_time }] }] } } }. The schema is not documented, so everything is checked and unknown parts are skipped.
import type { AgyLimitGroup, LimitWindow } from '../../shared/ipc'

/** `agy usage` exists from this version on; an older agy could take the word "usage" as something else */
const USAGE_SINCE = [1, 5, 22]

export function agyHasUsage(version: string | null): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? '')
  if (!m) return false
  for (let i = 0; i < 3; i++) {
    const d = Number(m[i + 1]) - USAGE_SINCE[i]
    if (d !== 0) return d > 0
  }
  return true
}

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {})
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

const WINDOWS: Record<string, { key: string; label: string; order: number }> = {
  '5h': { key: 'five_hour', label: '5시간', order: 0 },
  weekly: { key: 'seven_day', label: '주간', order: 1 }
}

function groupOf(bucketId: string, groupName: string): AgyLimitGroup | null {
  if (/^gemini-/i.test(bucketId)) return 'gemini'
  if (/^3p-/i.test(bucketId)) return 'other'
  if (/gemini/i.test(groupName)) return 'gemini'
  return /claude|gpt/i.test(groupName) ? 'other' : null
}

/** The windows of both model groups. Throws a short Korean message when nothing usable is in the output. */
export function parseAgyUsage(stdout: string): LimitWindow[] {
  let root: Obj
  try {
    root = obj(JSON.parse(stdout))
  } catch {
    throw new Error('응답 형식 오류')
  }
  if (root.status !== undefined && root.status !== 'SUCCESS') throw new Error('한도 조회 실패')
  const found = new Map<string, LimitWindow & { order: number }>()
  for (const g of arr(obj(obj(root.command).data).groups).map(obj)) {
    for (const b of arr(g.buckets).map(obj)) {
      const group = groupOf(str(b.id), str(g.name))
      const kind = Object.hasOwn(WINDOWS, str(b.window)) ? WINDOWS[str(b.window)] : null
      const left = b.remaining_fraction
      if (!group || !kind || typeof left !== 'number' || !Number.isFinite(left)) continue
      const key = `${group}:${kind.key}`
      if (found.has(key)) continue
      const reset = Date.parse(str(b.reset_time))
      found.set(key, {
        key,
        label: kind.label,
        group,
        usedPct: Math.min(100, Math.max(0, (1 - left) * 100)),
        resetsAt: Number.isFinite(reset) ? reset : null,
        order: (group === 'gemini' ? 0 : 10) + kind.order
      })
    }
  }
  if (!found.size) throw new Error('한도 값이 비어 있음')
  return [...found.values()].sort((a, b) => a.order - b.order).map(({ order: _order, ...w }) => w)
}
