// [cc] 토큰 절약 settings: config/token-saver.default.json, each key overridable in
// %APPDATA%\ai-hub\token-saver.user.json (same idea as rulePresets.ts). Read when a run starts / a weight is asked
// for, so an edited user file applies from the next run without a restart.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import defaults from '../../../config/token-saver.default.json'
import type { CcModelHintConfig, CcSaverHints } from '../../shared/ipc'
import type { TrimOptions } from './trimOutput'
import { cleanCacheWarnConfig, type CacheWarnConfig } from './cacheWarnCore'

export interface TokenSaverConfig extends TrimOptions {
  /** appended to the system prompt of rooms with 간결 답변 on */
  conciseHint: string
  /** regex strings: Bash commands whose output is trimmed (rooms with 긴 명령 결과 줄이기 on) */
  trimPatterns: string[]
  /** 지침 파일 무게: estimated tokens above this show a warning */
  warnTokens: number
  /** 다시 읽기 안내 (ContextHint) */
  absoluteWarnTokens: number
  /** 모델 제안 (Composer) */
  modelHint: CcModelHintConfig
}

type Raw = Record<string, unknown>

const userPath = (): string => join(app.getPath('userData'), 'token-saver.user.json')

const isObj = (v: unknown): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v)

/** null = the file exists but is not a JSON object (broken) */
function readUserRaw(): Raw | null {
  const p = userPath()
  if (!existsSync(p)) return {}
  try {
    const j = JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as unknown
    return isObj(j) ? j : null
  } catch {
    return null
  }
}

// broken JSON: defaults only (the user fixes the file)
const readUser = (): Raw => readUserRaw() ?? {}

const str = (v: unknown, def: string, max: number): string => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : def)
const strs = (v: unknown, def: string[], maxEach: number): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim() && x.length <= maxEach).slice(0, 50) : def
const int = (v: unknown, def: number, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : def

const words = (v: unknown, def: string[]): string[] =>
  strs(v, def, 60)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean)
/** a regex the renderer compiles: kept only when it compiles here too */
function pattern(v: unknown, def: string): string {
  if (typeof v !== 'string' || v.length > 200) return def
  try {
    new RegExp(v, 'i')
    return v
  } catch {
    return def
  }
}

function modelHintOf(d: CcModelHintConfig, raw: unknown): CcModelHintConfig {
  const u = isObj(raw) ? raw : {}
  return {
    enabled: typeof u.enabled === 'boolean' ? u.enabled : d.enabled,
    maxChars: int(u.maxChars, d.maxChars, 10, 2000),
    maxLines: int(u.maxLines, d.maxLines, 1, 50),
    heavyKeywords: words(u.heavyKeywords, d.heavyKeywords),
    maxContextTokens: int(u.maxContextTokens, d.maxContextTokens, 0, 1_000_000),
    bigFamilies: words(u.bigFamilies, d.bigFamilies),
    bigEfforts: words(u.bigEfforts, d.bigEfforts),
    smallFamilies: words(u.smallFamilies, d.smallFamilies),
    smallNamePattern: pattern(u.smallNamePattern, d.smallNamePattern)
  }
}

export function tokenSaverConfig(): TokenSaverConfig {
  const d = defaults as unknown as TokenSaverConfig
  const u = readUser()
  return {
    conciseHint: str(u.conciseHint, d.conciseHint, 2000),
    trimPatterns: strs(u.trimPatterns, d.trimPatterns, 300),
    errorPatterns: strs(u.errorPatterns, d.errorPatterns, 100),
    maxErrorLines: int(u.maxErrorLines, d.maxErrorLines, 0, 200),
    tailLines: int(u.tailLines, d.tailLines, 1, 500),
    passLines: int(u.passLines, d.passLines, 1, 2000),
    warnTokens: int(u.warnTokens, d.warnTokens, 500, 1_000_000),
    absoluteWarnTokens: int(u.absoluteWarnTokens, d.absoluteWarnTokens, 10_000, 10_000_000),
    modelHint: modelHintOf(d.modelHint, u.modelHint)
  }
}

/** 캐시 만료 전 안내 (./cacheWarn.ts): "cacheWarn" of the defaults file, each key overridable in the user file */
export function cacheWarnConfig(): CacheWarnConfig {
  return cleanCacheWarnConfig((defaults as Raw).cacheWarn, readUser().cacheWarn)
}

/** cc:saverHints: the parts the input box needs */
export function saverHints(): CcSaverHints {
  const c = tokenSaverConfig()
  return { absoluteWarnTokens: c.absoluteWarnTokens, modelHint: c.modelHint }
}

/** cc:setModelHint: modelHint.enabled in the user file (other keys kept as they are; a broken file is not
 *  overwritten). */
export function setModelHintEnabled(enabled: boolean): CcSaverHints {
  const raw = readUserRaw()
  if (!raw) throw new Error('token-saver.user.json 을 읽을 수 없어요. 파일을 고친 뒤 다시 해 주세요.')
  const next = { ...raw, modelHint: { ...(isObj(raw.modelHint) ? raw.modelHint : {}), enabled } }
  const p = userPath()
  const tmp = `${p}.tmp`
  writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8')
  renameSync(tmp, p)
  return saverHints()
}
