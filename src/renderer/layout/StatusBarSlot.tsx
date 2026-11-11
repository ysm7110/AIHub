// [shell] Reserved space for the usage status bar (content owned by usage-tracker-dev).
import { StatusBar } from '../StatusBar'

export function StatusBarSlot(): React.JSX.Element {
  return (
    <footer className="statusbar-slot">
      <StatusBar />
    </footer>
  )
}
