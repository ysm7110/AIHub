// [cc] 승인 규칙 of Claude Code rooms: validation and matching. No Electron imports (storage: ./rooms.ts, use:
// ./runner.ts PreToolUse hook + canUseTool, presets: ./rulePresets.ts).
// A rule = { tool, match?, action }. Checked for every tool call: deny rules first, then ask, then allow; nothing
// matches = the room's permission level decides. Patterns are plain text where only * and ? are special (turned
// into an escaped regular expression here; the user never writes a regular expression).
import { randomUUID } from 'node:crypto'
import { isAbsolute, relative, resolve } from 'node:path'
import {
  CC_RULE_ACTIONS,
  CC_RULE_MATCH_MAX,
  CC_RULE_OUTSIDE,
  CC_RULE_TOOL_RE,
  CC_RULES_MAX,
  type CcRule,
  type CcRuleAction
} from '../../shared/ipc'

const ID_RE = /^[A-Za-z0-9-]{1,64}$/
const COMMAND_TOOLS = new Set(['Bash', 'PowerShell'])
const PATH_TOOLS = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const URL_TOOLS = new Set(['WebFetch'])

/**
 * Rules from IPC (strict: a bad entry throws) or from the database / a presets file (not strict: bad entries are
 * dropped). Ids are kept when valid and unique, otherwise replaced.
 */
export function cleanRules(v: unknown, strict: boolean): CcRule[] {
  if (!Array.isArray(v)) {
    if (strict) throw new Error('잘못된 규칙 목록')
    return []
  }
  if (v.length > CC_RULES_MAX) {
    if (strict) throw new Error(`규칙은 방마다 ${CC_RULES_MAX}개까지 만들 수 있어요.`)
    v = v.slice(0, CC_RULES_MAX)
  }
  const out: CcRule[] = []
  const ids = new Set<string>()
  for (const raw of v as unknown[]) {
    const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const tool = typeof o.tool === 'string' ? o.tool.trim() : ''
    const action = CC_RULE_ACTIONS.includes(o.action as CcRuleAction) ? (o.action as CcRuleAction) : null
    let match = ''
    let bad = !CC_RULE_TOOL_RE.test(tool) || !action
    if (o.match !== undefined && o.match !== null) {
      if (typeof o.match !== 'string') bad = true
      else {
        match = o.match.trim()
        // eslint-disable-next-line no-control-regex
        if (match.length > CC_RULE_MATCH_MAX || /[\u0000-\u001f\u007f]/.test(match)) bad = true
      }
    }
    if (bad || !action) {
      if (!strict) continue
      if (!CC_RULE_TOOL_RE.test(tool)) throw new Error('도구 이름은 영문·숫자·_.:- 만 쓸 수 있어요. (모든 도구는 *)')
      if (!action) throw new Error('규칙의 동작은 허용 · 묻기 · 거절 중 하나여야 해요.')
      throw new Error(`패턴은 ${CC_RULE_MATCH_MAX}자까지, 줄바꿈 없이 적어 주세요.`)
    }
    // "*" alone as a pattern = every call of the tool
    if (match === '*') match = ''
    let id = typeof o.id === 'string' && ID_RE.test(o.id) && !ids.has(o.id) ? o.id : randomUUID()
    while (ids.has(id)) id = randomUUID()
    ids.add(id)
    // the same rule twice is kept once
    if (out.some((r) => r.tool === tool && (r.match ?? '') === match && r.action === action)) continue
    out.push(match ? { id, tool, match, action } : { id, tool, action })
  }
  return out
}

/** Rules a room has when it only has the old "계속 허용" tool list. */
export const rulesFromTools = (tools: string[]): CcRule[] =>
  tools.map((tool) => ({ id: `tool-${tool}`.replace(/[^A-Za-z0-9-]/g, '-').slice(0, 64), tool, action: 'allow' as const }))

/** Whole-tool allow rules (what the allowed_tools column keeps holding). */
export const toolsFromRules = (rules: CcRule[]): string[] =>
  rules.filter((r) => r.action === 'allow' && !r.match && r.tool !== '*').map((r) => r.tool)

// ---------- matching ----------

type ArgKind = 'command' | 'path' | 'url'

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** The tool's main argument: what a rule's pattern is compared with. */
export function mainArg(tool: string, input: Record<string, unknown>): { kind: ArgKind; value: string } | null {
  if (COMMAND_TOOLS.has(tool)) return { kind: 'command', value: str(input.command) }
  if (PATH_TOOLS.has(tool)) return { kind: 'path', value: str(input.file_path) || str(input.notebook_path) }
  if (URL_TOOLS.has(tool)) return { kind: 'url', value: str(input.url) }
  return null
}

const globCache = new Map<string, RegExp>()
/** Safe glob -> RegExp: every character is escaped except * (anything) and ? (one character). Case is ignored. */
export function globToRegex(pattern: string): RegExp {
  let re = globCache.get(pattern)
  if (re) return re
  const body = [...pattern]
    .map((c) => (c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[\\^$.|+()[\]{}\-/]/g, '\\$&')))
    .join('')
  re = new RegExp(`^${body}$`, 'is')
  if (globCache.size > 500) globCache.clear()
  globCache.set(pattern, re)
  return re
}

const slash = (s: string): string => s.replace(/\\/g, '/')
const oneSpace = (s: string): string => s.replace(/\s+/g, ' ').trim()
/** characters that chain / substitute / redirect commands: an allow pattern with a wildcard never covers them */
const CHAIN_RE = /[;&|`\r\n<>]|\$\(/
const hasWildcard = (p: string): boolean => /[*?]/.test(p)
/** "a && b; c | d" -> ["a", "b", "c", "d"] (plain split; quoting is not parsed) */
const commandParts = (cmd: string): string[] =>
  cmd
    .split(/&&|\|\||[;|&\r\n]/)
    .map(oneSpace)
    .filter(Boolean)

const isRooted = (p: string): boolean => /^([A-Za-z]:)?\//.test(p) || p.startsWith('*')

/** true = the path (absolute, or relative to cwd) is outside cwd */
export function isOutside(cwd: string, path: string): boolean {
  const rel = relative(cwd, resolve(cwd, path))
  return rel.startsWith('..') || isAbsolute(rel)
}

function matches(rule: CcRule, tool: string, input: Record<string, unknown>, cwd: string): boolean {
  if (rule.tool !== '*' && rule.tool !== tool) return false
  if (!rule.match) return true
  const arg = mainArg(tool, input)
  if (!arg || !arg.value) return false // a pattern never matches a tool without a main argument
  if (rule.match === CC_RULE_OUTSIDE) return arg.kind === 'path' && isOutside(cwd, arg.value)
  if (arg.kind === 'command') {
    const re = globToRegex(oneSpace(rule.match))
    const full = oneSpace(arg.value)
    if (rule.action === 'allow') {
      // "npm test*" must not allow "npm test && del ..." : chained commands only match a pattern without wildcards
      return re.test(full) && (!hasWildcard(rule.match) || !CHAIN_RE.test(arg.value))
    }
    // ask / deny also look at each part of a chained command ("cd x && git push")
    return re.test(full) || commandParts(arg.value).some((p) => re.test(p))
  }
  if (arg.kind === 'path') {
    // a pattern that does not start at a drive / root / * is taken from the work folder
    const pat = slash(rule.match)
    const re = globToRegex(isRooted(pat) ? pat : `${slash(cwd).replace(/\/+$/, '')}/${pat}`)
    return re.test(slash(resolve(cwd, arg.value)))
  }
  return globToRegex(rule.match).test(arg.value)
}

/** Does this one rule's tool + pattern fit the call? Never throws. Read-only helper for the approval card's
 *  plain-language notes (./explain.ts): the same matcher as the rules, so both read patterns the same way. */
export function ruleMatches(rule: CcRule, tool: string, input: Record<string, unknown>, cwd: string): boolean {
  try {
    return matches(rule, tool, input, cwd)
  } catch {
    return false
  }
}

export interface RuleHit {
  action: CcRuleAction
  rule: CcRule
}

/** deny rules first, then ask, then allow; null = no rule says anything about this call. */
/** 도우미: the tool's name under the old server (mcp__aihub-room__ask_codex -> mcp__aihub-agents__ask_codex), or null.
 *  A deny rule written for the old name still refuses the new one; allow / ask rules are NOT carried over. */
export const legacyHelperTool = (tool: string): string | null => {
  const m = /^mcp__aihub-room__(ask_[a-z]{1,20})$/.exec(tool)
  return m ? `mcp__aihub-agents__${m[1]}` : null
}

export function evaluateRules(
  rules: CcRule[],
  tool: string,
  input: Record<string, unknown>,
  cwd: string
): RuleHit | null {
  const legacy = legacyHelperTool(tool)
  for (const action of ['deny', 'ask', 'allow'] as const) {
    for (const rule of rules) {
      if (rule.action !== action) continue
      try {
        if (matches(rule, tool, input, cwd)) return { action, rule }
        if (action === 'deny' && legacy && matches(rule, legacy, input, cwd)) return { action, rule }
      } catch {
        /* a rule that cannot be checked never matches */
      }
    }
  }
  return null
}

const ACTION_TEXT: Record<CcRuleAction, string> = { allow: '항상 허용', ask: '항상 묻기', deny: '항상 거절' }

/** "Bash git push* 는 항상 묻기" */
export function ruleLabel(r: CcRule): string {
  const tool = r.tool === '*' ? '모든 도구' : r.tool
  const match = !r.match ? '' : r.match === CC_RULE_OUTSIDE ? ' 작업 폴더 밖 경로' : ` ${r.match}`
  return `${tool}${match} 는 ${ACTION_TEXT[r.action]}`
}

/** Starting values of "규칙으로 저장…" for this call: e.g. Bash "npm test*". match '' = the whole tool. */
export function suggestRule(tool: string, input: Record<string, unknown>): { tool: string; match: string } {
  const arg = mainArg(tool, input)
  let match = ''
  if (arg?.value) {
    if (arg.kind === 'command') {
      const cmd = oneSpace(arg.value)
      if (CHAIN_RE.test(arg.value)) match = cmd // chained: only this exact command
      else {
        const w = cmd.split(' ')
        const head = w.length > 1 && !w[1].startsWith('-') && w[1].length <= 30 ? `${w[0]} ${w[1]}` : w[0]
        match = head === cmd ? cmd : `${head}*`
      }
    } else if (arg.kind === 'path') match = slash(arg.value)
    else {
      try {
        match = `${new URL(arg.value).origin}/*`
      } catch {
        match = arg.value
      }
    }
  }
  if (match.length > CC_RULE_MATCH_MAX || /[\r\n]/.test(match)) match = ''
  return { tool, match }
}
