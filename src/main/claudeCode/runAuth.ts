// [cc] "Did this run lose its sign-in?" for every runner (Claude / Codex / Antigravity rooms, 검토, 방 도우미, the
// Antigravity 연결 시험 and model list). Plan: docs/plans/2026-12-21-login-status.md.
//  - the decision is ../cliSetup/setup.ts loginErrorIn (words of config/cli-setup.default.json "authWords"), given ONLY
//    what the tool itself reported as its error (result error / exception / stderr), never the AI's answer text
//  - the end of a run goes to the settings screen as 'cli:run-outcome' { tool, ok, login, startedAt }: no error text
//  - the room's error card says one sentence for it (config/error-explain.default.json notices.loginLost)
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { CcEngine } from '../../shared/ipc'
import noticeDefaults from '../../../config/error-explain.default.json'
import { loginErrorIn } from '../cliSetup/setup'
import { hubEvents } from '../events'
import { loginOverLimit } from './runAuthCore'

/** used when the config line is missing or empty */
const LOGIN_LOST_FALLBACK = '로그인이 풀렸어요. 설정 > 서비스에서 [로그인 창 열기]를 눌러 주세요.'

/** A notice line of config/error-explain.default.json "notices" (error-explain.user.json wins; "" there = no line). */
export function noticeText(key: string): string {
  try {
    const p = join(app.getPath('userData'), 'error-explain.user.json')
    const st = statSync(p)
    if (st.isFile() && st.size <= 512 * 1024) {
      const u = (JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as { notices?: Record<string, unknown> }).notices?.[key]
      if (typeof u === 'string') return u
    }
  } catch {
    /* no user file / broken JSON: the default line */
  }
  const d = (noticeDefaults as { notices?: Record<string, unknown> }).notices?.[key]
  return typeof d === 'string' ? d : ''
}

/** the one sentence every room / review / helper line uses for a lost sign-in (never empty) */
export function loginLostText(): string {
  return noticeText('loginLost').replace(/\s+/g, ' ').trim().slice(0, 200) || LOGIN_LOST_FALLBACK
}

/** the tool's own error pieces (never the AI's answer) -> did it say the sign-in is lost? A plan limit in the same
 *  pieces wins (./runAuthCore.ts loginOverLimit: the one rule for every path) */
export const loginLost = (tool: CcEngine, pieces: unknown): boolean => loginOverLimit(pieces, (p) => loginErrorIn(tool, p))

/**
 * One run of `tool` ended (not stopped by the person). ok = it worked; login = it failed AND the tool said the sign-in
 * is lost (ignored when ok). startedAt = when that run started (ms). Nothing else goes on the bus.
 */
export function reportRun(tool: CcEngine, startedAt: number, ok: boolean, login = false): void {
  try {
    hubEvents.emit('cli:run-outcome', { tool, ok, login: !ok && login, startedAt })
  } catch {
    /* the settings mark never touches a run */
  }
}
