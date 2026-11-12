// [quick] Quick ask window + screen capture question: IPC (quick:*) and lifecycle. Owner: customization-dev
import { statSync } from 'node:fs'
import { isAbsolute, normalize } from 'node:path'
import { dialog } from 'electron'
import { ccEngineOfKind, CC_ENGINES, type CcEngine, type QuickConfig } from '../../shared/ipc'
import * as attachments from '../claudeCode/attachments'
import { handle } from '../ipc/handle'
import { listServiceDefs } from '../services'
import { settings } from '../storage/settings'
import { getMainWindow, showMainWindow } from '../windows/mainWindow'
import { captureDone, captureInit, disposeCapture, startCapture } from './capture'
import { destroyQuick, getCapture, hideQuick, lockBlur, resizeQuick, setCapture } from './window'

export { toggleQuickAsk } from './window'

/** Global shortcut "화면 캡처 질문" / the 📷 button */
export const startQuickCapture = (): void => void startCapture(false)

const ROOM_REF_RE = /^[A-Za-z0-9:_-]{1,80}$/

function readConfig(): QuickConfig {
  const c = settings().get('quickAsk') as Partial<QuickConfig> | undefined
  return {
    defaultCwd: typeof c?.defaultCwd === 'string' ? c.defaultCwd : '',
    openAfterSend: c?.openAfterSend === true,
    lastRoomId: typeof c?.lastRoomId === 'string' ? c.lastRoomId : ''
  }
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

function patchConfig(v: unknown): QuickConfig {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const cur = readConfig()
  if (typeof o.defaultCwd === 'string') {
    const raw = o.defaultCwd.trim()
    if (raw === '') cur.defaultCwd = ''
    else if (raw.length <= 1024 && isAbsolute(raw) && isDir(normalize(raw))) cur.defaultCwd = normalize(raw)
    else throw new Error('폴더를 찾을 수 없어요.')
  }
  if (typeof o.openAfterSend === 'boolean') cur.openAfterSend = o.openAfterSend
  if (typeof o.lastRoomId === 'string' && (o.lastRoomId === '' || ROOM_REF_RE.test(o.lastRoomId))) cur.lastRoomId = o.lastRoomId
  settings().set('quickAsk', cur)
  return cur
}

/** Show the main window on that room (same route the mini status window uses: activity:focus). */
function openRoom(roomId: string, engine: CcEngine): void {
  const def = listServiceDefs().find((d) => ccEngineOfKind(d.kind) === engine && ['claude-code', 'codex', 'antigravity'].includes(d.kind ?? ''))
  showMainWindow()
  const win = getMainWindow()
  if (def && win && !win.isDestroyed()) win.webContents.send('activity:focus', { serviceId: def.id, roomId })
}

export function registerQuickIpc(): void {
  handle('quick:getConfig', () => readConfig())
  handle('quick:setConfig', (req) => patchConfig(req))
  handle('quick:pickFolder', async () => {
    lockBlur(120_000)
    try {
      const cur = readConfig().defaultCwd
      const r = await dialog.showOpenDialog({
        title: '새 방의 작업 폴더 고르기',
        properties: ['openDirectory'],
        defaultPath: cur && isDir(cur) ? cur : undefined
      })
      if (r.canceled || !r.filePaths[0] || !isDir(r.filePaths[0])) return readConfig()
      return patchConfig({ defaultCwd: r.filePaths[0] })
    } finally {
      lockBlur(600)
    }
  })
  handle('quick:hide', () => hideQuick())
  handle('quick:resize', (req) => {
    if (typeof req?.height === 'number' && Number.isFinite(req.height)) resizeQuick(req.height)
  })
  handle('quick:state', () => ({ capture: getCapture()?.info ?? null }))
  handle('quick:dropCapture', () => setCapture(null))
  handle('quick:startCapture', () => void startCapture(true))
  handle('quick:stage', (req) => {
    const cap = getCapture()
    if (!cap) return { added: [], errors: ['붙일 화면 캡처가 없어요.'] }
    const roomId = typeof req?.roomId === 'string' && ROOM_REF_RE.test(req.roomId) ? req.roomId : ''
    if (!roomId) return { added: [], errors: ['방을 찾을 수 없어요.'] }
    // written to the app's paste folder only now (deleted at app start / quit like pasted images)
    return attachments.attachData(roomId, [], '화면 캡처', cap.buf)
  })
  handle('quick:sent', (req) => {
    setCapture(null)
    hideQuick()
    const roomId = typeof req?.roomId === 'string' && ROOM_REF_RE.test(req.roomId) ? req.roomId : ''
    const engine = CC_ENGINES.includes(req?.engine) ? req.engine : 'claude'
    if (roomId && readConfig().openAfterSend) openRoom(roomId, engine)
  })
  // quick:shortcutStatus is answered in ../ipc/custom.ts (needs the shortcut registry)

  handle('quick:captureInit', () => captureInit())
  handle('quick:captureDone', (req) => captureDone(req?.rect, req?.whole))
}

export function disposeQuickAsk(): void {
  disposeCapture()
  destroyQuick()
}
