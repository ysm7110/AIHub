// [cc] Open a room in its engine's tab (Claude Code / Codex / Antigravity), the same way activity jumps do.
import type { CcEngine } from '../../shared/ipc'
import { emitApp } from '../layout/appBus'

/** default tab (service) id per engine, as in config/services.default.json */
export const SERVICE_OF: Record<CcEngine, string> = { claude: 'claude-code', codex: 'codex', antigravity: 'antigravity' }

export function goToRoom(roomId: string, engine: CcEngine): void {
  const serviceId = SERVICE_OF[engine]
  emitApp('tab:selectService', { serviceId })
  emitApp('cc:openRoom', { roomId, serviceId })
}
