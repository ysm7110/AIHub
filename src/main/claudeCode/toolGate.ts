// [cc/toolUpdate] While ./toolUpdate.ts replaces Claude Code or Codex, new runs that may start either CLI wait
// (a Claude run can call Codex through the 도우미 MCP and the other way round, so both engines are held for the
// minute an install takes). Also counts the app's short small-model questions (./handoff.ts askSmallModel) so the
// updater knows claude.exe is in use. No imports: runner / review / handoff can all use it without a loop.

type Tool = 'claude' | 'codex' | 'antigravity'
const LABEL: Record<Tool, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }

let updating: Tool | null = null
let smallAsks = 0

/** Set synchronously by the updater right before the install command (no await between its busy check and this). */
export function tryToolLock(tool: Tool, busy: () => string): string {
  if (updating) return `${LABEL[updating]} 를 업데이트하는 중이에요.`
  const why = busy()
  if (why) return why
  updating = tool
  return ''
}

export function releaseToolLock(): void {
  updating = null
}

export const toolUpdating = (): Tool | null => updating

/** '' = fine to start; otherwise the Korean message shown instead of starting (runner, review). */
export function toolStartBlock(engine: string): string {
  if (!updating) return ''
  // Antigravity is replaced on its own: only Antigravity starts wait (Claude / Codex are not touched by it)
  if (updating === 'antigravity') return engine === 'antigravity' ? `${LABEL.antigravity} 를 업데이트하는 중이에요. 보통 1~2분 안에 끝나요. 끝난 뒤에 보내 주세요.` : ''
  if (engine !== 'claude' && engine !== 'codex') return ''
  return `${LABEL[updating]} 를 업데이트하는 중이에요. 보통 1~2분 안에 끝나요. 끝난 뒤에 보내 주세요.`
}

export function beginSmallAsk(): boolean {
  if (updating === 'claude') return false
  smallAsks++
  return true
}

export function endSmallAsk(): void {
  smallAsks = Math.max(0, smallAsks - 1)
}

export const smallAskCount = (): number => smallAsks
