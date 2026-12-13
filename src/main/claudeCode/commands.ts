// [cc] Slash commands for the Claude Code / Codex / Antigravity chat input.
// config/commands.default.json merged with %APPDATA%\ai-hub\commands.user.json by name
// (same idea as services.default.json + services.user.json). Users edit the JSON file, not code.
import { existsSync, mkdirSync, readFileSync, watchFile, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { CC_ENGINES, type CcCommand, type CcEngine } from '../../shared/ipc'
import defaults from '../../../config/commands.default.json'
import { scanFolderCommands } from './folderCommands'
import { mergeCommands, readLimits } from './folderCommandsCore'

/** user entry: same fields; any subset overrides the default of the same name; "hidden": true removes it */
type UserCommand = Partial<CcCommand> & { name: string; hidden?: boolean }

const NAME_RE = /^[A-Za-z0-9가-힣_-]{1,32}$/
const MAX_DESC = 200
const MAX_TEMPLATE = 20_000
const MAX_COMMANDS = 200

const userPath = (): string => join(app.getPath('userData'), 'commands.user.json')

const USER_TEMPLATE = {
  version: 1,
  _help: [
    '여기에 나만의 / 명령어를 추가하세요. 저장하면 몇 초 안에 반영돼요.',
    'name: / 뒤에 칠 이름(영문·숫자·한글·_·-), description: 목록에 보일 설명,',
    'template: 입력창에 펼쳐질 문장({{input}} 자리에 명령어 뒤에 친 글이 들어가요),',
    'engines: ["claude"], ["codex"], ["antigravity"] 중 고르거나 여러 개 (빼면 모든 탭).',
    '기본 명령어와 같은 name 을 쓰면 덮어쓰고, "hidden": true 를 넣으면 목록에서 빠져요.'
  ],
  commands: [] as UserCommand[]
}

/** list = default + user file merged; userNames = the names that come from commands.user.json (made or changed by the user) */
let cache: { list: CcCommand[]; userNames: Set<string> } | null = null
let watching = false

function clean(v: unknown): CcCommand | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const name = typeof o.name === 'string' ? o.name.trim().replace(/^\//, '') : ''
  if (!NAME_RE.test(name)) return null
  const template = typeof o.template === 'string' ? o.template.slice(0, MAX_TEMPLATE) : ''
  if (!template.trim()) return null
  const description = typeof o.description === 'string' ? o.description.trim().slice(0, MAX_DESC) : ''
  const cmd: CcCommand = { name, description, template }
  if (Array.isArray(o.engines)) {
    const engines = CC_ENGINES.filter((e) => (o.engines as unknown[]).includes(e))
    if (engines.length) cmd.engines = engines
  }
  return cmd
}

function readUser(): UserCommand[] {
  const p = userPath()
  if (!existsSync(p)) {
    // leave an editable starter file with instructions (never overwrite an existing one)
    try {
      mkdirSync(app.getPath('userData'), { recursive: true })
      writeFileSync(p, JSON.stringify(USER_TEMPLATE, null, 2), 'utf8')
    } catch {
      /* read-only profile: fine */
    }
    return []
  }
  try {
    const j = JSON.parse(readFileSync(p, 'utf8').replace(/^﻿/, '')) as { commands?: unknown }
    return Array.isArray(j.commands)
      ? (j.commands.filter((c) => c && typeof c === 'object' && typeof (c as UserCommand).name === 'string') as UserCommand[])
      : []
  } catch {
    return [] // broken JSON: defaults only (the user fixes the file)
  }
}

function load(): { list: CcCommand[]; userNames: Set<string> } {
  const list: CcCommand[] = []
  const userNames = new Set<string>()
  for (const d of (defaults as { commands: unknown[] }).commands) {
    const c = clean(d)
    if (c && !list.some((x) => x.name === c.name)) list.push(c)
  }
  for (const u of readUser().slice(0, MAX_COMMANDS)) {
    const name = u.name.trim().replace(/^\//, '')
    const i = list.findIndex((c) => c.name === name)
    if (u.hidden === true) {
      if (i >= 0) list.splice(i, 1)
      continue
    }
    const merged = clean(i >= 0 ? { ...list[i], ...u, name } : { ...u, name })
    if (!merged) continue
    userNames.add(merged.name)
    if (i >= 0) list[i] = merged
    else list.push(merged)
  }
  return { list, userNames }
}

function startWatch(): void {
  if (watching) return
  watching = true
  // hand edits of commands.user.json apply without restart
  watchFile(userPath(), { interval: 3000, persistent: false }, (cur, prev) => {
    if (cur.mtimeMs !== prev.mtimeMs) cache = null
  })
}

function loaded(): { list: CcCommand[]; userNames: Set<string> } {
  if (!cache) {
    cache = load()
    startWatch()
  }
  return cache
}

export function listCommands(engine: CcEngine): CcCommand[] {
  return loaded().list.filter((c) => !c.engines || c.engines.includes(engine))
}

/**
 * The / list of a Claude room: app commands plus the Claude Code skills / command files found in the room's
 * folders (.claude of the work folder up to the git root, and ~/.claude), name clashes resolved
 * (folderCommandsCore.mergeCommands). `cwd` must come from the stored room, never from the renderer.
 * Files are only read. Any failure = the app commands alone. listCommands() itself is unchanged (schedules use it).
 * Note: this is "what the files say", not what the CLI will really offer (disabled skills, policy, plugins).
 */
export async function listRoomCommands(cwd: string): Promise<CcCommand[]> {
  // one loaded() result for both values: the file watcher may clear the cache while the folders are being read
  const { list, userNames } = loaded()
  const app = list.filter((c) => !c.engines || c.engines.includes('claude'))
  try {
    if (typeof cwd !== 'string' || !cwd.trim()) return app
    const limits = readLimits((defaults as { limits?: unknown }).limits)
    const found = await scanFolderCommands(cwd, homedir(), limits)
    return mergeCommands(app, userNames, found, limits)
  } catch {
    return app
  }
}
