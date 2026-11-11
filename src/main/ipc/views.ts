// [shell] Bridges the renderer's pane layout to the views manager (webview area).
import { ViewsChannels } from '../../shared/ipc'
import { applyLayout } from '../views'
import { handle } from './handle'

export function registerViewsIpc(): void {
  handle(ViewsChannels.setLayout, (payload) => applyLayout(payload))
}
