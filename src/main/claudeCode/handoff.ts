// [cc] 기능 B: continue a conversation in another engine ("다른 AI로 이어가기").
// 1) summary of the conversation: a short AI summary (Claude Code, cheapest model, no tools, no saved session) when
//    the conversation is long enough and Claude's limit is not exhausted; otherwise, or when that fails, a summary
//    built without AI from the latest messages + the files changed by recent runs.
// 2) a new room of the target engine: same work folder, section with the same name as the source room's section.
// 3) link messages in both rooms. The context is returned as a draft: the renderer fills the input box, nothing is
//    sent until the user presses send.
// (summarize.ts only shortens tool inputs/results for the UI, so its helpers aren't a conversation summarizer.)
import { tmpdir } from 'node:os'
import { query, type Options } from '@anthropic-ai/claude-agent-sdk'
import { AGY_OFF_MSG, type CcEffort, type CcEngine, type CcMessage, type CcModel, type CcRoom, type CcRoomInput } from '../../shared/ipc'
import { agyAllowed } from '../antigravity/exe'
import { extInherit, extProjectChanged } from '../extTools'
import { getLimits } from '../usage/limits'
import { isInstalled } from './compare'
import { exePath } from './exe'
import * as rooms from './rooms'
import { emitRoom, persist, send } from './runCore'
import { assertSafeOptions } from './runner'
import { beginSmallAsk, endSmallAsk } from './toolGate'

const ENGINE_NAME: Record<CcEngine, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }
/** latest messages kept in the no-AI summary */
const RECENT_N = 8
const RECENT_CLIP = 600
const FILES_MAX = 30
/** shorter conversations are passed as they are (an AI summary would not save anything) */
const AI_MIN_CHARS = 2500
const AI_INPUT_MAX = 24_000
const AI_TIMEOUT_MS = 90_000

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s)
const flat = (s: string): string => s.replace(/\s+\n/g, '\n').trim()

function childEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env }
  delete env.CLAUDECODE
  delete env.CLAUDE_CODE_ENTRYPOINT
  delete env.CLAUDE_CODE_SSE_PORT
  return env
}

/** Files changed by the room's runs (newest first, reverted ones left out). */
function changedFiles(msgs: CcMessage[]): string[] {
  const out: string[] = []
  for (const m of [...msgs].reverse()) {
    const ch = m.log?.changes
    if (!ch || ch.state !== 'ok') continue
    for (const f of ch.files) {
      if (ch.reverted?.includes(f.path) || out.includes(f.path)) continue
      out.push(f.path)
      if (out.length >= FILES_MAX) return out
    }
  }
  return out
}

const talk = (msgs: CcMessage[]): CcMessage[] =>
  msgs.filter((m) => (m.role === 'user' || m.role === 'assistant') && m.text.trim())

function recentSummary(source: CcRoom, msgs: CcMessage[]): string {
  const who = (m: CcMessage): string => (m.role === 'user' ? '사용자' : ENGINE_NAME[source.engine])
  const last = talk(msgs).slice(-RECENT_N)
  if (!last.length) return '(이전 대화 내용이 없어요)'
  return last.map((m) => `- ${who(m)}: ${clip(flat(m.text), RECENT_CLIP)}`).join('\n')
}

function claudeLimitOk(): boolean {
  const src = getLimits().claude
  // a one-model limit ("주간 Fable/Opus") does not block the small model; only the limits every model shares count
  // (same rule as ../usage/quotaNoteCore.ts oneModel). A window whose reset time has passed no longer counts.
  const now = Date.now()
  const shared = (src?.windows ?? []).filter(
    (w) => !w.key.startsWith('model:') && !w.key.startsWith('seven_day_') && (w.resetsAt === null || w.resetsAt > now)
  )
  if (!shared.length) return true // unknown: try, the fallback covers a failure
  return Math.max(...shared.map((w) => w.usedPct)) < 95
}

/**
 * One question to Claude Code's cheapest model (haiku): one turn, no tools, no settings / CLAUDE.md, nothing saved,
 * never in a work folder. Only the given prompt is sent. null = skipped (Claude's limit nearly used up, CLI not
 * installed) or failed / timed out. Used by the handoff summary and by the approval card's "쉬운 말로 풀어 줘".
 */
export async function askSmallModel(prompt: string, timeoutMs: number, model = 'haiku'): Promise<string | null> {
  return (await askSmallModelWhy(prompt, timeoutMs, model)).text
}

/** why askSmallModelWhy gave no answer ('' = answered) */
export type SmallAskWhy = '' | 'limit' | 'notInstalled' | 'busy' | 'noExe' | 'timeout' | 'empty' | 'error'

/** Same as askSmallModel, but also says why there was no answer (error = short text of the failure, if any). */
export async function askSmallModelWhy(
  prompt: string,
  timeoutMs: number,
  model = 'haiku'
): Promise<{ text: string | null; why: SmallAskWhy; error: string }> {
  if (!claudeLimitOk()) return { text: null, why: 'limit', error: '' }
  if (!(await isInstalled('claude'))) return { text: null, why: 'notInstalled', error: '' }
  // Claude Code is being replaced (./toolUpdate.ts): skip, the caller has its fallback
  if (!beginSmallAsk()) return { text: null, why: 'busy', error: '' }
  try {
    return await askSmallModelNow(prompt, timeoutMs, model)
  } finally {
    endSmallAsk()
  }
}

async function askSmallModelNow(
  prompt: string,
  timeoutMs: number,
  model: string
): Promise<{ text: string | null; why: SmallAskWhy; error: string }> {
  const exe = await exePath()
  if (!exe) return { text: null, why: 'noExe', error: '' }
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), timeoutMs)
  const options: Options = {
    cwd: tmpdir(), // never the work folder: this call needs no files
    pathToClaudeCodeExecutable: exe,
    model: /^(haiku|claude-haiku-[0-9a-z.-]{1,40})$/.test(model) ? model : 'haiku', // a cheap model only
    maxTurns: 1,
    tools: [],
    settingSources: [],
    persistSession: false,
    permissionMode: 'default',
    abortController: abort,
    env: childEnv(),
    canUseTool: async () => ({ behavior: 'deny', message: '여기서는 도구를 쓰지 않아요.' })
  }
  assertSafeOptions(options)
  try {
    let out = ''
    let resultError = ''
    for await (const m of query({ prompt, options })) {
      if (m.type === 'result') {
        const r = m as unknown as { subtype: string; is_error?: boolean; result?: string }
        if (r.subtype === 'success' && !r.is_error && r.result?.trim()) out = r.result.trim()
        else resultError = `${r.subtype}${r.result ? `: ${r.result}` : ''}`.slice(0, 120)
      }
    }
    if (out) return { text: out, why: '', error: '' }
    return abort.signal.aborted ? { text: null, why: 'timeout', error: '' } : { text: null, why: resultError ? 'error' : 'empty', error: resultError }
  } catch (e) {
    if (abort.signal.aborted) return { text: null, why: 'timeout', error: '' }
    return { text: null, why: 'error', error: String((e as Error)?.message ?? e).slice(0, 120) }
  } finally {
    clearTimeout(timer)
  }
}

/** Short AI summary with Claude Code (haiku, no tools, nothing saved). null = skipped / failed. */
async function aiSummary(source: CcRoom, msgs: CcMessage[]): Promise<string | null> {
  const lines = talk(msgs).map((m) => `[${m.role === 'user' ? '사용자' : 'AI'}] ${flat(m.text)}`)
  let transcript = lines.join('\n\n')
  if (transcript.length < AI_MIN_CHARS) return null
  if (transcript.length > AI_INPUT_MAX) transcript = `…(앞부분 생략)\n${transcript.slice(-AI_INPUT_MAX)}`
  const prompt =
    `다음은 작업 폴더 "${source.cwd}"에서 ${ENGINE_NAME[source.engine]}와 나눈 대화예요. ` +
    '다른 AI가 이어서 일할 수 있게 한국어로 15줄 이내로 요약해 주세요. 목표, 지금까지 한 일, 정해진 결정, 남은 할 일을 ' +
    '항목으로 적고, 대화에 없는 내용은 지어내지 마세요. 요약만 출력하세요.\n\n' +
    transcript
  const out = await askSmallModel(prompt, AI_TIMEOUT_MS)
  return out ? clip(out, 4000) : null
}

/** source rooms being handed over right now: a second press while the summary is made is refused
 *  (it used to make a second room and a second "이어갔어요" note) */
const inFlight = new Set<string>()

/** "X" → "X (이어감)", "X (이어감)" → "X (이어감 2)", "X (이어감 2)" → "X (이어감 3)" (no "(이어감) (이어감)" pile-up) */
export function continuedName(name: string): string {
  const m = /^(.*?) \(이어감(?: (\d{1,3}))?\)(?: \(이어감\))*$/.exec(name)
  const out = m ? `${m[1]} (이어감 ${m[2] ? Number(m[2]) + 1 : 2})` : `${name} (이어감)`
  return out.slice(0, 60)
}

/** sameOk: target may be the source's own engine ("요약해서 새 방으로 이어가기" when the conversation got full):
 *  the new room then keeps the source's model, effort, permission and section. pick (checked by the caller, same
 *  engine only): the new room's model / effort instead ("작은 모델로 새 방", the model suggestion). */
export async function handoff(
  sourceId: string,
  target: CcEngine,
  sameOk = false,
  pick?: { model: CcModel; modelSlug: string; effort: CcEffort }
): Promise<{ room: CcRoom; draft: string; summaryBy: 'ai' | 'recent' }> {
  const source = rooms.getRoom(sourceId)
  if (!source) throw new Error('방을 찾을 수 없어요.')
  const same = source.engine === target
  if (pick && !same) throw new Error('모델은 같은 AI의 새 방에서만 고를 수 있어요.')
  if (same && !sameOk) throw new Error('같은 AI로는 넘길 수 없어요.')
  if (target === 'antigravity' && !agyAllowed()) throw new Error(AGY_OFF_MSG)
  if (inFlight.has(source.id)) throw new Error('이 방은 지금 이어갈 새 방을 만드는 중이에요. 잠시만 기다려 주세요.')
  inFlight.add(source.id)
  try {
    return await handoffNow(source, target, same, pick)
  } finally {
    inFlight.delete(source.id)
  }
}

async function handoffNow(
  source: CcRoom,
  target: CcEngine,
  same: boolean,
  pick?: { model: CcModel; modelSlug: string; effort: CcEffort }
): Promise<{ room: CcRoom; draft: string; summaryBy: 'ai' | 'recent' }> {
  if (!(await isInstalled(target))) throw new Error(`${ENGINE_NAME[target]} 가 설치되어 있지 않아요.`)

  const msgs = rooms.allMessages(source.id)
  const ai = await aiSummary(source, msgs)
  const summary = ai ?? recentSummary(source, msgs)
  const files = changedFiles(msgs)
  // the summary can take a while: the new room follows the source as it is NOW (permission / model changed meanwhile)
  const before = source
  const fresh = rooms.getRoom(before.id)
  if (!fresh) throw new Error('방을 찾을 수 없어요.')
  source = fresh
  if (source.cwd.toLowerCase() !== before.cwd.toLowerCase()) {
    throw new Error('요약하는 동안 작업 폴더가 바뀌었어요. 다시 눌러 주세요.')
  }

  // same-named section in the target tab (sections belong to one engine)
  const srcSection = source.sectionId ? rooms.getSection(source.sectionId) : null
  const section = same ? srcSection : srcSection ? rooms.sectionByName(target, srcSection.name) : null
  if (section && !same) send({ roomId: '', type: 'sections', engine: target, sections: rooms.listSections(target) })
  const input: CcRoomInput = {
    name: continuedName(source.name),
    cwd: source.cwd,
    model: pick ? pick.model : same ? source.model : 'default',
    permission: same ? source.permission : target === 'claude' ? 'ask' : 'read',
    engine: target,
    effort: pick ? pick.effort : same ? source.effort : 'default',
    modelSlug: pick ? pick.modelSlug : same ? source.modelSlug : '',
    sectionId: section?.id ?? null
  }
  // within the same engine the room's own switches go along (Claude 협업, 자동 검토, 승인 규칙 ...), in one transaction;
  // 외부 도구 also to another AI, never with more than the source could really do
  const from = source
  const created = rooms.createRoomFrom(input, same ? source.id : null, (r) => extInherit(r, from))
  persist(created.id, 'system', `← ${ENGINE_NAME[source.engine]} '${source.name}' 방에서 이어왔어요.`, undefined, undefined, {
    link: { roomId: source.id, engine: source.engine, dir: 'from', name: source.name }
  })
  persist(source.id, 'system', `→ ${ENGINE_NAME[target]} '${created.name}' 방으로 이어갔어요.`, undefined, undefined, {
    link: { roomId: created.id, engine: target, dir: 'to', name: created.name }
  })
  emitRoom(created.id)
  extProjectChanged(created.cwd)

  const draft = [
    same
      ? '[이어받은 맥락] 대화가 길어져 새 방에서 이어가요. 같은 작업 폴더에서 하던 일을 이어서 부탁해요.'
      : `[이어받은 맥락] ${ENGINE_NAME[source.engine]}와 같은 작업 폴더에서 하던 일을 이어서 부탁해요.`,
    '',
    ai ? '## 지금까지의 요약' : `## 최근 대화 (마지막 ${Math.min(RECENT_N, talk(msgs).length)}개)`,
    summary,
    '',
    files.length ? `## 바뀐 파일\n${files.map((f) => `- ${f}`).join('\n')}\n` : '',
    '## 이어서 할 일',
    ''
  ]
    .filter((l, i, a) => !(l === '' && a[i - 1] === ''))
    .join('\n')
  return { room: rooms.getRoom(created.id)!, draft, summaryBy: ai ? 'ai' : 'recent' }
}
