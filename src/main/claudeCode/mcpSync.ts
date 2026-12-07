// [cc/mcp] MCP 양쪽 맞추기: compare the Claude Code, Codex (and, while it is on in Settings, Antigravity) MCP lists
// by name and add a server that a side is missing, through the official commands (./mcp.ts: `claude|codex mcp add`,
// `agy mcp add`). Antigravity servers can also be removed (`agy mcp remove`).
//  - the renderer sends only { to, name }: the server's command / URL is read here from the source program's own
//    config (Claude: ~/.claude.json, Codex: `codex mcp list --json`, Antigravity: ~/.gemini/config/mcp_config.json
//    read only); nothing else is accepted from the renderer
//  - Antigravity: only while agyAllowed(); off = not compared, nothing about it runs or is read
//  - a preset for the target wins over a plain copy (config/health.default.json mcpSync.presets,
//    e.g. serena -> 'serena-codex' for Codex)
//  - secret-looking env values and every header / bearer token are never copied: their names are listed instead
//  - aihub-agents (서로 도우미) and each CLI's bundled servers are never copied
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { AGY_OFF_MSG, type CcMcpPreset, type CcMcpResult, type McpSyncCompare, type McpSyncEngine, type McpSyncPreview } from '../../shared/ipc'
import { handle } from '../ipc/handle'
import { codexExePath } from '../codex/exe'
import { agyAllowed } from '../antigravity/exe'
import { add, agyMcpAdd, agyMcpList, agyMcpPreview, agyMcpRemove, list, listPresets, preview } from './mcp'
import { runQuick } from './proc'
import { healthConfig } from './health'
import {
  agySource,
  buildSyncSpec,
  claudeSource,
  compareMcp,
  parseCodexSources,
  pickSource,
  type McpSource,
  type SyncPlan
} from './healthCore'

const ENGINES: McpSyncEngine[] = ['claude', 'codex', 'antigravity']

function checkSyncEngine(v: unknown): McpSyncEngine {
  if (!ENGINES.includes(v as McpSyncEngine)) throw new Error('대상을 다시 골라 주세요.')
  if (v === 'antigravity' && !agyAllowed()) throw new Error(AGY_OFF_MSG)
  return v as McpSyncEngine
}

export async function compare(refresh = false): Promise<McpSyncCompare> {
  const agyOn = agyAllowed()
  const [claude, codex, agy] = await Promise.all([
    list('claude', undefined, refresh),
    list('codex', undefined, refresh),
    agyOn ? agyMcpList(refresh) : Promise.resolve(null)
  ])
  const rows = compareMcp(
    {
      claude: claude.error ? null : claude.servers,
      codex: codex.error ? null : codex.servers,
      ...(agy ? { antigravity: agy.error ? null : agy.entries } : {})
    },
    healthConfig().mcpSync
  )
  return {
    rows,
    agyOn: !!agy,
    ...(claude.error ? { claudeError: claude.error } : {}),
    ...(codex.error ? { codexError: codex.error } : {}),
    ...(agy?.error ? { antigravityError: agy.error } : {}),
    checkedAt: Date.now()
  }
}

const normPath = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

/** Claude user-wide config (and the home folder's local entries, which `claude mcp list` from home also shows). */
function claudeSourceOf(name: string): McpSource | null {
  const dir = process.env.CLAUDE_CONFIG_DIR
  const file = dir ? join(dir, '.claude.json') : join(homedir(), '.claude.json')
  let j: Record<string, unknown>
  try {
    if (!existsSync(file) || statSync(file).size > 32 * 1024 * 1024) return null
    j = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, '')) as Record<string, unknown>
  } catch {
    return null
  }
  const pick = (servers: unknown): unknown => {
    if (!servers || typeof servers !== 'object') return undefined
    const hit = Object.entries(servers as Record<string, unknown>).find(([k]) => k.toLowerCase() === name.toLowerCase())
    return hit?.[1]
  }
  let found: unknown
  const projects = j.projects
  if (projects && typeof projects === 'object') {
    const home = normPath(homedir())
    for (const [k, v] of Object.entries(projects as Record<string, unknown>)) {
      if (normPath(k) === home) found = pick((v as Record<string, unknown> | null)?.mcpServers)
    }
  }
  return claudeSource(found ?? pick(j.mcpServers))
}

async function codexSourceOf(name: string): Promise<McpSource | null> {
  const exe = await codexExePath()
  if (!exe) throw new Error('Codex 를 찾지 못했어요.')
  const r = await runQuick(exe, ['mcp', 'list', '--json'], 40_000)
  if (!r.ok) throw new Error(r.timedOut ? 'Codex 목록 확인이 40초 안에 끝나지 않았어요.' : 'Codex 목록을 읽지 못했어요.')
  return parseCodexSources(r.stdout).get(name.toLowerCase()) ?? null
}

async function agySourceOf(name: string): Promise<McpSource | null> {
  if (!agyAllowed()) throw new Error(AGY_OFF_MSG)
  const l = await agyMcpList(false)
  if (l.error) throw new Error(l.error)
  const e = l.entries.find((x) => x.name.toLowerCase() === name.toLowerCase())
  return e ? agySource(e) : null
}

function presetFor(to: McpSyncEngine, name: string): CcMcpPreset | null {
  const id = healthConfig().mcpSync.presets[to][name.toLowerCase()]
  if (!id) return null
  return listPresets().find((p) => p.id === id) ?? null
}

const FROM_MSG: Record<McpSyncEngine, string> = {
  claude: 'Claude 설정에서 이 연결의 내용을 찾지 못했어요. (이 프로젝트 전용 연결은 옮기지 않아요) [연결 추가]로 직접 넣어 주세요.',
  codex: 'Codex 설정에서 이 연결의 내용을 찾지 못했어요. [연결 추가]로 직접 넣어 주세요.',
  antigravity: 'Antigravity 설정 파일에서 이 연결의 내용을 찾지 못했어요.'
}

/** Rebuilt on every preview AND apply from the programs' own data (never from what the renderer sent back). */
async function plan(toRaw: unknown, nameRaw: unknown): Promise<SyncPlan & { from: McpSyncEngine | null }> {
  const to = checkSyncEngine(toRaw)
  const name = typeof nameRaw === 'string' ? nameRaw : ''
  const row = (await compare(false)).rows.find((r) => r.name === name)
  if (!row || !row.copyTo.includes(to)) {
    throw new Error(row?.cannot?.[to] || row?.note || '옮길 수 있는 연결이 아니에요. [새로 고침] 뒤 다시 해 주세요.')
  }
  const from = pickSource(row, to)
  const src = from === 'claude' ? claudeSourceOf(name) : from === 'codex' ? await codexSourceOf(name) : from ? await agySourceOf(name) : null
  const preset = presetFor(to, name)
  if (!src && !preset) throw new Error(from ? FROM_MSG[from] : '옮길 수 있는 연결이 아니에요.')
  return { ...buildSyncSpec(to, name, src ?? { transport: preset?.transport ?? 'unknown' }, preset, from), from }
}

export async function syncPreview(to: unknown, name: unknown): Promise<McpSyncPreview> {
  const p = await plan(to, name)
  const pv = p.agy ? agyMcpPreview(p.agy) : p.spec ? preview(p.spec) : null
  if (!pv) throw new Error('옮길 수 있는 연결이 아니에요.')
  return {
    to: p.to,
    name: p.agy?.name ?? p.spec?.name ?? String(name),
    from: p.from,
    preview: pv,
    preset: p.preset,
    secretsLeft: p.secretsLeft,
    notes: p.notes
  }
}

export async function syncApply(to: unknown, name: unknown): Promise<CcMcpResult> {
  try {
    const p = await plan(to, name)
    if (p.agy) return await agyMcpAdd(p.agy)
    if (p.spec) return await add(p.spec)
    return { ok: false, output: '', error: '옮길 수 있는 연결이 아니에요.' }
  } catch (e) {
    return { ok: false, output: '', error: String((e as Error)?.message ?? e).slice(0, 400) }
  }
}

/** [Antigravity 에서 빼기]: only a row the compare offered it for (agy listed it, not app-managed). */
export async function syncAgyRemove(name: unknown): Promise<CcMcpResult> {
  try {
    if (!agyAllowed()) throw new Error(AGY_OFF_MSG)
    const n = typeof name === 'string' ? name : ''
    const row = (await compare(false)).rows.find((r) => r.name === n)
    if (!row?.antigravity || !row.agyRemovable) throw new Error('Antigravity 에서 뺄 수 있는 연결이 아니에요. [새로 고침] 뒤 다시 해 주세요.')
    // the exact name Antigravity uses (the row may carry another program's spelling)
    const e = (await agyMcpList(false)).entries.find((x) => x.name.toLowerCase() === n.toLowerCase())
    if (!e) throw new Error('Antigravity 목록에서 찾지 못했어요. [새로 고침] 뒤 다시 해 주세요.')
    return await agyMcpRemove(e.name)
  } catch (e) {
    return { ok: false, output: '', error: String((e as Error)?.message ?? e).slice(0, 400) }
  }
}

export function registerMcpSyncIpc(): void {
  handle('cc:mcpSyncCompare', (req) => compare((req as { refresh?: unknown } | undefined)?.refresh === true))
  handle('cc:mcpSyncPreview', (req) => syncPreview(req?.to, req?.name))
  handle('cc:mcpSyncApply', (req) => syncApply(req?.to, req?.name))
  handle('cc:mcpSyncAgyRemove', (req) => syncAgyRemove(req?.name))
}
