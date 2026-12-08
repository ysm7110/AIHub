// [shell] Top-level layout: tab bar / split panes / broadcast bar / area roots.
import { useFocusDiag } from './focusDiag'
import { useActivityShell } from '../Activity/seen'
import { useActivitySounds } from '../Activity/sound'
import { BroadcastBar } from '../Broadcast'
import { ToolNewsHost } from '../ClaudeCode/ToolUpdate'
import { UsagePanelHost } from '../StatusBar'
import { CustomRoot, CustomToolbar } from '../Settings'
import { SplitView } from '../SplitView/SplitView'
import { TabBar } from '../TabBar/TabBar'
import { UpdateBadge } from '../Update/UpdateBadge'
import { useAnyOverlayOpen } from './overlay'
import { useShellState } from './useShellState'
import { useAppZoom } from './zoom'



export function AppLayout(): React.JSX.Element {
  const shell = useShellState()
  // While an app popover/dialog is open, web views must hide (native views always draw on top).
  const overlayOpen = useAnyOverlayOpen()
  useActivityShell(shell.layout)
  useActivitySounds()
  useFocusDiag()
  const { notice } = useAppZoom()

  return (
    <div className="app">
      <TabBar shell={shell} notice={notice} toolbar={
          <>
            <UpdateBadge />
            <CustomToolbar />
          </>
        } />
      {shell.ready && <SplitView shell={shell} overlayOpen={overlayOpen} />}
      <BroadcastBar />
      <UsagePanelHost />
      <CustomRoot />
      <ToolNewsHost />
    </div>
  )
}
