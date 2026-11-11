// [shell] Top-level layout: tab bar / split panes / broadcast bar / status bar + area roots.
import { useActivityShell } from '../Activity/seen'
import { useActivitySounds } from '../Activity/sound'
import { BroadcastBar } from '../Broadcast'
import { CustomRoot, CustomToolbar } from '../Settings'
import { SplitView } from '../SplitView/SplitView'
import { TabBar } from '../TabBar/TabBar'
import { useAnyOverlayOpen } from './overlay'
import { StatusBarSlot } from './StatusBarSlot'
import { useShellState } from './useShellState'

export function AppLayout(): React.JSX.Element {
  const shell = useShellState()
  // While an app popover/dialog is open, web views must hide (native views always draw on top).
  const overlayOpen = useAnyOverlayOpen()
  useActivityShell(shell.layout)
  useActivitySounds()

  return (
    <div className="app">
      <TabBar shell={shell} toolbar={<CustomToolbar />} />
      {shell.ready && <SplitView shell={shell} overlayOpen={overlayOpen} />}
      <BroadcastBar />
      <StatusBarSlot />
      <CustomRoot />
    </div>
  )
}
