// [cc] Claude Code + Codex tabs: IPC handlers (cc:*) and lifecycle. engine selects the CLI where it matters.
import { dialog } from 'electron'
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { CcChannels, type CcDecision } from '../../shared/ipc'
import { handle } from '../ipc/handle'
import { getMainWindow } from '../windows/mainWindow'
import { getCodexStatus, setCodexExePath } from '../codex/exe'
import { getStatus, setConfiguredExePath } from './exe'
import * as rooms from './rooms'
import { answerPermission, killAllRuns, killRun, snapshot, startRun, stopRun } from './runner'

const MAX_TEXT = 100_000
const DECISIONS: CcDecision[] = ['allow', 'deny', 'allowAlways']

const sendRoom = (roomId: string): void => {
  const win = getMainWindow()
  if (win && !win.isDestroyed()) win.webContents.send('cc:event', { roomId, type: 'room', room: rooms.getRoom(roomId) })
}

export function registerClaudeCodeIpc(): void {
  handle(CcChannels.status, (req) =>
    rooms.checkEngine((req as { engine?: unknown } | undefined)?.engine) === 'codex' ? getCodexStatus() : getStatus()
  )
  handle(CcChannels.setExePath, async (req) => {
    const path = typeof req?.path === 'string' ? req.path : ''
    if (rooms.checkEngine(req?.engine) === 'codex') {
      setCodexExePath(path)
      return getCodexStatus()
    }
    setConfiguredExePath(path)
    return getStatus()
  })

  handle(CcChannels.listRooms, (req) => {
    const engine = (req as { engine?: unknown } | undefined)?.engine
    return rooms.listRooms(engine === undefined ? undefined : rooms.checkEngine(engine))
  })
  handle(CcChannels.createRoom, (req) => {
    const room = rooms.createRoom(rooms.checkRoomInput(req, rooms.checkEngine(req?.engine)))
    sendRoom(room.id)
    return room
  })
  handle(CcChannels.updateRoom, (req) => {
    const id = rooms.checkId(req?.id)
    const prev = rooms.getRoom(id)
    if (!prev) throw new Error('방을 찾을 수 없어요.')
    // the engine is fixed at creation; input.engine is ignored here
    const { room, cwdChanged } = rooms.updateRoom(id, rooms.checkRoomInput(req, prev.engine))
    if (cwdChanged) {
      const m = rooms.addMessage(id, 'system', `작업 폴더가 바뀌어 새 대화로 시작해요: ${room.cwd}`)
      getMainWindow()?.webContents.send('cc:event', { roomId: id, type: 'message', message: m })
    }
    sendRoom(id)
    return room
  })
  handle(CcChannels.deleteRoom, (req) => {
    const id = rooms.checkId(req?.id)
    killRun(id)
    rooms.deleteRoom(id)
    sendRoom(id) // room: null => deleted
  })
  handle(CcChannels.pickFolder, async (req) => {
    const win = getMainWindow()
    const def = typeof req?.defaultPath === 'string' && isAbsolute(req.defaultPath) ? req.defaultPath : undefined
    const opts: Electron.OpenDialogOptions = { title: '작업 폴더 고르기', properties: ['openDirectory'], defaultPath: def }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths[0]) return null
    try {
      return statSync(r.filePaths[0]).isDirectory() ? r.filePaths[0] : null
    } catch {
      return null
    }
  })

  handle(CcChannels.messages, (req) => snapshot(rooms.checkId(req?.roomId)))
  handle(CcChannels.send, async (req) => {
    const id = rooms.checkId(req?.roomId)
    const text = typeof req?.text === 'string' ? req.text.trim() : ''
    if (!text) return { ok: false, error: '보낼 내용을 입력해 주세요.' }
    if (text.length > MAX_TEXT) return { ok: false, error: '메시지가 너무 길어요.' }
    return startRun(id, text)
  })
  handle(CcChannels.stop, (req) => stopRun(rooms.checkId(req?.roomId)))
  handle(CcChannels.answerPermission, (req) => {
    const id = rooms.checkId(req?.roomId)
    const requestId = typeof req?.requestId === 'string' ? req.requestId.slice(0, 64) : ''
    if (!requestId || !DECISIONS.includes(req.decision)) throw new Error('bad permission answer')
    answerPermission(id, requestId, req.decision)
  })
}

/** Called once after the main window exists. */
export function initClaudeCode(): void {
  /* nothing to start eagerly: runs are created on cc:send */
}

/** App quit: deny pending permission cards and kill every running CLI. */
export function disposeClaudeCode(): void {
  killAllRuns()
}
