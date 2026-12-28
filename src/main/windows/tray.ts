// [shell] System tray icon (작업 표시줄 오른쪽 알림 영역).
import { Menu, Tray, app } from 'electron'
import iconPath from '../../../resources/icon.ico?asset'
import { showMainWindow, toggleMainWindow } from './mainWindow'

let tray: Tray | null = null

export function createTray(): Tray {
  // the .ico itself (never a resized picture): Windows picks the size drawn for this screen's scale
  tray = new Tray(iconPath)
  tray.setToolTip('AI Hub')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'AI Hub 열기', click: () => showMainWindow() },
      { type: 'separator' },
      { label: '종료', click: () => app.quit() }
    ])
  )
  tray.on('click', () => toggleMainWindow())
  return tray
}

export function destroyTray(): void {
  tray?.destroy()
  tray = null
}

/** [activity] e.g. "AI Hub · 일하는 중 2 · 승인 대기 1" */
export function setTrayTooltip(text: string): void {
  if (tray && !tray.isDestroyed()) tray.setToolTip(text)
}
