// [activity] Taskbar: progress (working), overlay badge (done/approval), flashing, thumbnail 허용/거절 buttons.
import { nativeImage, type BrowserWindow, type NativeImage } from 'electron'
import type { ActivitySnapshot, ActivityTarget } from '../../shared/ipc'
import approvalPng from '../../../resources/badge-approval.png?asset'
import donePng from '../../../resources/badge-done.png?asset'
import allowPng from '../../../resources/thumb-allow.png?asset'
import denyPng from '../../../resources/thumb-deny.png?asset'

let images: Record<'approval' | 'done' | 'allow' | 'deny', NativeImage> | null = null
const img = (): NonNullable<typeof images> =>
  (images ??= {
    approval: nativeImage.createFromPath(approvalPng),
    done: nativeImage.createFromPath(donePng),
    allow: nativeImage.createFromPath(allowPng),
    deny: nativeImage.createFromPath(denyPng)
  })

let lastBadge = ''
let lastThumb = ''

export interface TaskbarOptions {
  enabled: boolean
  onDecision: (t: ActivityTarget, d: 'allow' | 'deny') => void
}

export function updateTaskbar(win: BrowserWindow, snap: ActivitySnapshot, o: TaskbarOptions): void {
  if (win.isDestroyed()) return
  const states = snap.targets.map((t) => t.state)
  const working = o.enabled && states.includes('working')
  win.setProgressBar(working ? 1 : -1, { mode: working ? 'indeterminate' : 'none' })

  const badge = !o.enabled ? '' : states.includes('approval') ? 'approval' : states.includes('done') ? 'done' : ''
  if (badge !== lastBadge) {
    lastBadge = badge
    if (badge === 'approval') win.setOverlayIcon(img().approval, '승인 필요')
    else if (badge === 'done') win.setOverlayIcon(img().done, '답변 완료')
    else win.setOverlayIcon(null, '')
  }

  const approvals = snap.targets.filter((t) => t.state === 'approval' && t.roomId && t.approval)
  // question / plan cards are answered on the card in the room only: no thumbnail buttons for them
  const tool = approvals.length === 1 && (approvals[0].approval?.kind ?? 'tool') === 'tool'
  const one = o.enabled && tool ? approvals[0] : null
  const thumbKey = one ? `${one.key}/${one.approval?.requestId}` : ''
  if (thumbKey !== lastThumb) {
    lastThumb = thumbKey
    try {
      const ok = win.setThumbarButtons(
        one
          ? [
              { tooltip: `허용 · ${one.label}`, icon: img().allow, click: () => o.onDecision(one, 'allow') },
              { tooltip: `거절 · ${one.label}`, icon: img().deny, click: () => o.onDecision(one, 'deny') }
            ]
          : []
      )
      if (!ok) lastThumb = '?' // no taskbar button yet (hidden to tray): retry on the next update
    } catch {
      lastThumb = '?'
    }
  }
}

/** Blink the taskbar button until the window is focused. */
export function flash(win: BrowserWindow | null, on: boolean): void {
  if (win && !win.isDestroyed()) win.flashFrame(on)
}

/** Window was re-created or quit: forget cached state. */
export function resetTaskbar(): void {
  lastBadge = ''
  lastThumb = ''
}
