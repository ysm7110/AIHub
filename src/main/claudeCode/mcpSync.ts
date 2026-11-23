// [cc/mcp] MCP 양쪽 맞추기: compare the Claude Code and Codex MCP lists by name and add a server that only one side
// has to the other side, through the existing add path (./mcp.ts preview / add = the official `mcp add` command).
//  - the renderer sends only { to, name }: the server's command / URL is read here from the source CLI's own config
//    (Claude: ~/.claude.json, Codex: `codex mcp list --json`); nothing else is accepted from the renderer
//  - a preset for the target engine wins over a plain copy (config/health.default.json mcpSync.presets,
//    e.g. serena -> 'serena-codex' for Codex)
//  - secret-looking env values and every header / bearer token are never copied: their names are listed instead
//  - aihub-agents (서로 도우미) and each CLI's bundled servers are never copied
import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { CcMcpEngine, CcMcpPreset, CcMcpResult, McpSyncCompare, McpSyncPreview } from '../../shared/ipc'
import { handle } from '../ipc/handle'
import { codexExePath } from '../codex/exe'
import { add, list, listPresets, preview } from './mcp'
import { checkMcpEngine } from './mcpCore'
import { runQuick } from './proc'
import { healthConfig } from './health'
import { buildSyncSpec, claudeSource, compareMcp, parseCodexSources, type McpSource, type SyncPlan } from './healthCore'

export async function compare(refresh = false): Promise<McpSyncCompare> {
  const [claude, codex] = await Promise.all([list('claude', undefined, refresh), list('codex', undefined, refresh)])
  const rows = compareMcp(claude.error ? [] : claude.servers, codex.error ? [] : codex.servers, healthConfig().mcpSync)
  // a side that could not be read: nothing is "only on one side" for sure
  if (claude.error || codex.error) for (const r of rows) r.copyTo = null
  return {
    rows,
    ...(claude.error ? { claudeError: claude.error } : {}),
    ...(codex.error ? { codexError: codex.error } : {}),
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

function presetFor(to: CcMcpEngine, name: string): CcMcpPreset | null {
  const id = healthConfig().mcpSync.presets[to][name.toLowerCase()]
  if (!id) return null
  return listPresets().find((p) => p.id === id) ?? null
}

/** Rebuilt on every preview AND apply from the CLIs' own data (never from what the renderer sent back). */
async function plan(toRaw: unknown, nameRaw: unknown): Promise<SyncPlan> {
  const to = checkMcpEngine(toRaw)
  const name = typeof nameRaw === 'string' ? nameRaw : ''
  const row = (await compare(false)).rows.find((r) => r.name === name)
  if (!row || row.copyTo !== to) throw new Error(row?.note || '옮길 수 있는 연결이 아니에요. [새로 고침] 뒤 다시 해 주세요.')
  const from: CcMcpEngine = to === 'claude' ? 'codex' : 'claude'
  const src = from === 'claude' ? claudeSourceOf(name) : await codexSourceOf(name)
  const preset = presetFor(to, name)
  if (!src && !preset) {
    throw new Error(
      from === 'claude'
        ? 'Claude 설정에서 이 연결의 내용을 찾지 못했어요. (이 프로젝트 전용 연결은 옮기지 않아요) [연결 추가]로 직접 넣어 주세요.'
        : 'Codex 설정에서 이 연결의 내용을 찾지 못했어요. [연결 추가]로 직접 넣어 주세요.'
    )
  }
  return buildSyncSpec(to, name, src ?? { transport: preset?.transport ?? 'unknown' }, preset)
}

export async function syncPreview(to: unknown, name: unknown): Promise<McpSyncPreview> {
  const p = await plan(to, name)
  return {
    to: p.spec.engine,
    name: p.spec.name,
    preview: preview(p.spec),
    preset: p.preset,
    secretsLeft: p.secretsLeft,
    notes: p.notes
  }
}

export async function syncApply(to: unknown, name: unknown): Promise<CcMcpResult> {
  try {
    const p = await plan(to, name)
    return await add(p.spec)
  } catch (e) {
    return { ok: false, output: '', error: String((e as Error)?.message ?? e).slice(0, 400) }
  }
}

export function registerMcpSyncIpc(): void {
  handle('cc:mcpSyncCompare', (req) => compare((req as { refresh?: unknown } | undefined)?.refresh === true))
  handle('cc:mcpSyncPreview', (req) => syncPreview(req?.to, req?.name))
  handle('cc:mcpSyncApply', (req) => syncApply(req?.to, req?.name))
}
