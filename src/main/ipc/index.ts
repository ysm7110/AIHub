// [shell] Registers every area's IPC handlers.
import { registerShellIpc } from './shell'
import { registerViewsIpc } from './views'
import { registerCustomIpc } from './custom'
import { registerWebviewIpc } from '../views/ipc'
import { registerUsageIpc } from '../usage'
import { registerClaudeCodeIpc } from '../claudeCode'
import { registerExtToolsIpc } from '../extTools'
import { registerBlenderIpc } from '../extTools/blenderIpc'
import { registerActivityIpc } from '../activity'
import { registerTerminalIpc } from '../terminal'
import { registerQuickIpc } from '../quickAsk'
import { registerUpdateIpc } from '../update'
import { registerBackupIpc } from '../storage/backup'
import { registerPhoneLinkIpc } from '../phoneLink'

export { trustSender } from './handle'

export function registerIpc(): void {
  registerShellIpc()
  registerViewsIpc()
  registerWebviewIpc()
  registerUsageIpc()
  registerCustomIpc()
  registerClaudeCodeIpc()
  registerExtToolsIpc()
  registerBlenderIpc()
  registerActivityIpc()
  registerTerminalIpc()
  registerQuickIpc()
  registerUpdateIpc()
  registerBackupIpc()
  registerPhoneLinkIpc()
}
