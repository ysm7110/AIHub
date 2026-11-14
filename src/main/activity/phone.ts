// [activity] Phone push through ntfy. PRIVACY: only a fixed status phrase and (optionally) the room name are sent.
// Never put conversation text, prompts, answers, code, commands, file paths or approval details here.
import { randomInt } from 'node:crypto'
import { powerMonitor } from 'electron'
import type { AlertsSettings, PhoneEvent, PhoneTestResult } from '../../shared/ipc'
import { readAlerts, write } from './alerts'

const TIMEOUT_MS = 8000
const TEST_GAP_MS = 5000

const STATUS: Record<PhoneEvent, { text: string; tag: string; priority: number }> = {
  done: { text: '작업 끝남', tag: 'white_check_mark', priority: 3 },
  approval: { text: '승인 대기 중', tag: 'raised_hand', priority: 4 },
  error: { text: '오류로 멈춤', tag: 'warning', priority: 4 },
  stall: { text: '오래 멈춘 듯해요', tag: 'hourglass', priority: 3 },
  // a question card / plan card is waiting: the phrase only, never the question, its choices or the plan
  question: { text: '질문에 답을 기다리는 중', tag: 'question', priority: 4 },
  plan: { text: '계획 확인을 기다리는 중', tag: 'clipboard', priority: 4 }
}

const lastSent = new Map<string, number>()
let lastTestAt = 0
let inFlight = false

/** Hard-to-guess topic: "aihub-" + 26 random chars of a 32-letter alphabet (130 bits). */
export function makeTopic(): string {
  const abc = 'abcdefghijklmnopqrstuvwxyz234567'
  let t = ''
  for (let i = 0; i < 26; i++) t += abc[randomInt(abc.length)]
  return `aihub-${t}`
}

export function newTopic(): AlertsSettings {
  const a = readAlerts()
  return write({ ...a, phone: { ...a.phone, topic: makeTopic() } })
}

const today = (): string => {
  const d = new Date()
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}

function away(idleSeconds: number, focused: boolean): boolean {
  if (!focused) return true
  try {
    return powerMonitor.getSystemIdleTime() >= idleSeconds
  } catch {
    return false
  }
}

async function post(server: string, topic: string, event: PhoneEvent | 'test', roomName: string): Promise<PhoneTestResult> {
  const st = event === 'test' ? { text: '시험 알림', tag: 'bell', priority: 3 } : STATUS[event]
  // JSON publish keeps Korean text intact (HTTP headers cannot carry it)
  const body = {
    topic,
    title: `AI Hub · ${st.text}`,
    message: roomName ? `${roomName} — ${st.text}` : st.text,
    tags: [st.tag],
    priority: st.priority
  }
  try {
    const res = await fetch(server, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
    if (res.ok) return { ok: true }
    if (res.status === 429) return { ok: false, error: '서버가 "너무 많이 보냈다"고 거절했어요. 잠시 뒤에 다시 해 보세요.' }
    if (res.status === 401 || res.status === 403) return { ok: false, error: '이 서버는 로그인이 필요해요. (ntfy.sh 기본 주소는 필요 없어요)' }
    return { ok: false, error: `서버가 오류를 돌려줬어요 (${res.status}).` }
  } catch (e) {
    const name = (e as Error)?.name
    if (name === 'TimeoutError' || name === 'AbortError') return { ok: false, error: '서버 응답이 너무 늦어요. 인터넷이나 서버 주소를 확인해 보세요.' }
    return { ok: false, error: '서버에 연결하지 못했어요. 인터넷이나 서버 주소를 확인해 보세요.' }
  }
}

export async function sendTest(): Promise<PhoneTestResult> {
  const ph = readAlerts().phone
  if (!ph.topic) return { ok: false, error: '주제 이름이 없어요. "새로 만들기"를 눌러 주세요.' }
  const now = Date.now()
  if (inFlight || now - lastTestAt < TEST_GAP_MS) return { ok: false, error: '방금 보냈어요. 몇 초 뒤에 다시 눌러 주세요.' }
  lastTestAt = now
  inFlight = true
  try {
    return await post(ph.server, ph.topic, 'test', '')
  } finally {
    inFlight = false
  }
}

/** Fire-and-forget; never throws, never retries. */
export function phoneNotify(event: PhoneEvent, key: string, roomName: string, windowFocused: boolean): void {
  try {
    const a = readAlerts()
    const ph = a.phone
    if (!ph.enabled || !ph.topic) return
    if (event === 'done' && !ph.onDone) return
    // question / plan cards follow the same switch as approvals ("승인을 기다리며 멈췄을 때")
    if ((event === 'approval' || event === 'question' || event === 'plan') && !ph.onApproval) return
    if (event === 'error' && !ph.onError) return
    if (event === 'stall' && !ph.onStall) return
    if (ph.onlyWhenAway && !away(ph.idleSeconds, windowFocused)) return
    const now = Date.now()
    const dk = `${key}:${event}`
    if (now - (lastSent.get(dk) ?? 0) < ph.dedupeSeconds * 1000) return
    const day = today()
    const count = ph.sentToday.date === day ? ph.sentToday.count : 0
    if (count >= ph.dailyLimit) return
    lastSent.set(dk, now)
    if (lastSent.size > 200) lastSent.clear()
    write({ ...a, phone: { ...ph, sentToday: { date: day, count: count + 1 } } })
    const name = ph.includeRoomName ? roomName.replace(/\s+/g, ' ').trim().slice(0, 40) : ''
    void post(ph.server, ph.topic, event, name).then((r) => {
      if (!r.ok) console.warn('[phone] send failed:', r.error)
    })
  } catch (e) {
    console.warn('[phone] error', (e as Error)?.message)
  }
}
