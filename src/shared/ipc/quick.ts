// [quick] Quick ask window (global shortcut) + screen capture question. Owner: customization-dev
import type { CcAttachResult, CcEngine, GlobalShortcutStatus } from './index'

/** The captured screenshot waiting in main memory (nothing is written to disk until it is sent). */
export interface QuickCapture {
  /** small data: URL thumbnail */
  preview: string
  width: number
  height: number
  /** encoded size in bytes */
  bytes: number
}

/** settings.quickAsk */
export interface QuickConfig {
  /** work folder for "새 방으로" ('' = not chosen yet) */
  defaultCwd: string
  /** show the main window on that room after sending */
  openAfterSend: boolean
  /** last target: a room id, or 'new:<engine>' */
  lastRoomId: string
}

export interface QuickInvoke {
  'quick:getConfig': { req: void; res: QuickConfig }
  /** partial update; defaultCwd must be an existing absolute folder */
  'quick:setConfig': { req: Partial<QuickConfig>; res: QuickConfig }
  /** folder dialog; picking saves defaultCwd. Cancel = config unchanged */
  'quick:pickFolder': { req: void; res: QuickConfig }
  /** hide the window (draft text stays in the window) */
  'quick:hide': { req: void; res: void }
  /** content height in px (window grows / shrinks, top edge stays) */
  'quick:resize': { req: { height: number }; res: void }
  /** capture currently attached (window just created / reloaded) */
  'quick:state': { req: void; res: { capture: QuickCapture | null } }
  /** remove the attached capture (frees the memory) */
  'quick:dropCapture': { req: void; res: void }
  /** 📷 button: hide this window, let the user select a screen region, come back with the image attached */
  'quick:startCapture': { req: void; res: void }
  /** save the attached capture as a staged attachment of that room (pass the ids to cc:send) */
  'quick:stage': { req: { roomId: string }; res: CcAttachResult }
  /** the message was sent: hide, forget the capture, maybe open the main window on that room */
  'quick:sent': { req: { roomId: string; engine: CcEngine }; res: void }
  /** both global shortcuts (Settings > 단축키) */
  'quick:shortcutStatus': { req: void; res: { quickAsk: GlobalShortcutStatus; quickCapture: GlobalShortcutStatus } }
  // ---- capture overlay window (#capture) ----
  'quick:captureInit': {
    req: void
    /** frozen screenshot of this display (data: URL) */
    res: { image: string; width: number; height: number } | null
  }
  /** rect in window (DIP) coordinates; whole = full screen; both absent = cancelled */
  'quick:captureDone': {
    req: { rect?: { x: number; y: number; width: number; height: number }; whole?: boolean }
    res: void
  }
}

export interface QuickEvents {
  /** main -> quick window: it was shown. error = why a capture failed (Korean) */
  'quick:shown': { capture: QuickCapture | null; error?: string }
}
