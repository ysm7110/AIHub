// [shell] Main-process event bus between areas (webview -> usage, shell -> usage, ...).
// Add new events here (one line each) instead of importing other areas' internals.
import { EventEmitter } from 'node:events'
import type { CcEngine } from '../shared/ipc'

export interface HubEventMap {
  /** webview: user sent a message in a site (typed by hand or via broadcast). text = the question if known */
  'site:message-sent': { serviceId: string; text?: string; at: number }
  /** webview: an assistant answer finished (best effort). text = answer text if known */
  'site:response': { serviceId: string; text: string; at: number }
  /** webview: the site is no longer answering and no finished answer was seen (stopped, gave up, page reloaded) */
  'site:idle': { serviceId: string; at: number }
  /** webview: the site shows a usage-limit message */
  'site:limit-hit': { serviceId: string; text: string; at: number }
  /** webview: custom CSS/JS or selector failure, shown as ⚠ in the status bar */
  'site:inject-error': { serviceId: string; message: string; at: number; source?: 'custom' | 'detect' }
  /** shell: main window shown/hidden/minimized (usage polls slower when hidden) */
  'window:visibility': { visible: boolean }
  /** webview/custom: registry or visibility/order changed */
  'services:changed': void
  /** custom: settings.json changed by the settings screen. key = top-level settings key */
  'settings:changed': { key: string }
  /** cc: a Claude Code / Codex / Antigravity run started in a room (engine = which CLI) */
  'cc:run-start': { roomId: string; roomName: string; engine: CcEngine }
  /** cc: a Claude run a person started has answered and now only waits for background work (./claudeCode/runner.ts) */
  'cc:run-waiting': { roomId: string }
  /** cc: run finished. ok = success result, stopped = user stopped / room deleted */
  'cc:run-end': { roomId: string; runId: string; engine: CcEngine; ok: boolean; stopped: boolean; quiet?: boolean }
  /** cc: a running room showed progress (new step or answer text). Throttled by the sender: at most once per 15 s per room */
  'cc:run-activity': { roomId: string; at: number }
  /** cc: the same call failed with the same error N times in this run (once per run; ./claudeCode/repeatFailCore.ts). No command or error text. */
  'cc:run-repeat-fail': { roomId: string; runId: string }
  /** cc: a card is waiting for the user. kind absent / 'tool' = tool permission (summary = short input summary);
   *  'question' / 'plan' / 'external' = question / plan / 외부 도구 card: summary is '' (their content is never put on this bus) and
   *  they can only be answered on the card in the room */
  'cc:permission': { roomId: string; requestId: string; toolName: string; summary: string; kind?: 'tool' | 'question' | 'plan' | 'external' }
  /** cc: that permission card was answered or cancelled */
  'cc:permission-resolved': { roomId: string; requestId: string }
  /** cc: an AI 회의 meeting started speaking (activity: working dot on the team tab) */
  'cc:team-start': { teamId: string; name: string }
  /** cc: the meeting ended (done), waits for the next round (paused) or was stopped / closed by the user (stopped) */
  'cc:team-end': { teamId: string; name: string; reason: 'done' | 'paused' | 'stopped' }
  /** cc -> usage: Claude Code rate_limit_event (utilization raw as sent; resetsAt epoch seconds) */
  'limits:claude-hint': { rateLimitType?: string; utilization?: number; resetsAt?: number; status?: string }
  /** cc -> cliSetup: how one run of a CLI ended, for the settings sign-in state (see src/main/cliSetup/authCore.ts).
   *  login = the tool itself said the sign-in is lost. startedAt = ms when that run STARTED. No error text. */
  'cli:run-outcome': { tool: CcEngine; ok: boolean; login: boolean; startedAt: number }
  /** cc/watch (자동 실행 보기): news about a Claude Code run started OUTSIDE the app, only for folders with 소식 받기 on.
   *  folderKey = folder name under ~/.claude/projects, name = last part of the work folder path. Never carries
   *  conversation or file content. started = a new session file, finished = a running session ended,
   *  stalled = running but the record did not grow for stallMinutes (once), journal = the journal file grew */
  'watch:event': { folderKey: string; name: string; kind: 'started' | 'finished' | 'stalled' | 'journal'; at: number }
}

type Key = keyof HubEventMap
type Listener<K extends Key> = HubEventMap[K] extends void ? () => void : (p: HubEventMap[K]) => void

const emitter = new EventEmitter()
emitter.setMaxListeners(50)

export const hubEvents = {
  on<K extends Key>(event: K, fn: Listener<K>): () => void {
    emitter.on(event, fn as (...a: unknown[]) => void)
    return () => emitter.off(event, fn as (...a: unknown[]) => void)
  },
  emit<K extends Key>(event: K, ...payload: HubEventMap[K] extends void ? [] : [HubEventMap[K]]): void {
    emitter.emit(event, ...payload)
  }
}
