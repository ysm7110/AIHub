// [cc] Claude Code + Codex + Antigravity tabs: IPC handlers (cc:*) and lifecycle. engine selects the CLI where
// it matters.
import { dialog } from 'electron'
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { CC_ATTACH_LIMITS, CcChannels, type CcDecision } from '../../shared/ipc'
import { handle } from '../ipc/handle'
import { settings } from '../storage/settings'
import { getMainWindow } from '../windows/mainWindow'
import { getAgyStatus, listAgyModels, setAgyPath } from '../antigravity/exe'
import { getCodexStatus, setCodexExePath } from '../codex/exe'
import { getStatus, setConfiguredExePath } from './exe'
import * as attachments from './attachments'
import { listCommands } from './commands'
import * as rooms from './rooms'
import { answerPermission, killAllRuns, killRun, snapshot, startRun, stopRun } from './runner'

const MAX_TEXT = 100_000
const DECISIONS: CcDecision[] = ['allow', 'deny', 'allowAlways']

const sendRoom = (roomId: string): void => {
  const win = getMainWindow()
  if (win && !win.isDestroyed()) win.webContents.send('cc:event', { roomId, type: 'room', room: rooms.getRoom(roomId) })
}

export function registerClaudeCodeIpc(): void {
  handle(CcChannels.status, (req) => {
    const engine = rooms.checkEngine((req as { engine?: unknown } | undefined)?.engine)
    return engine === 'codex' ? getCodexStatus() : engine === 'antigravity' ? getAgyStatus() : getStatus()
  })
  handle(CcChannels.setExePath, async (req) => {
    const path = typeof req?.path === 'string' ? req.path : ''
    const engine = rooms.checkEngine(req?.engine)
    if (engine === 'codex') {
      setCodexExePath(path)
      return getCodexStatus()
    }
    if (engine === 'antigravity') {
      setAgyPath(path)
      return getAgyStatus()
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
    if (text.length > MAX_TEXT) return { ok: false, error: '메시지가 너무 길어요.' }
    let att: ReturnType<typeof attachments.prepare>
    try {
      att = attachments.prepare(id, req?.attachments)
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
    if (!text && !att.prepared) return { ok: false, error: '보낼 내용을 입력해 주세요.' }
    const r = await startRun(id, text, att.prepared)
    if (r.ok) attachments.consume(att.ids)
    return r
  })

  // ---- attachments: main opens/reads files; the renderer only gets names, sizes and thumbnails ----
  const roomOf = (v: unknown): string => {
    const id = rooms.checkId(v)
    if (!rooms.getRoom(id)) throw new Error('방을 찾을 수 없어요.')
    return id
  }
  handle(CcChannels.pickFiles, async (req) => {
    const id = roomOf(req?.roomId)
    const win = getMainWindow()
    const room = rooms.getRoom(id)
    const opts: Electron.OpenDialogOptions = {
      title: `첨부할 파일 고르기 (최대 ${CC_ATTACH_LIMITS.maxFiles}개)`,
      defaultPath: room?.cwd,
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '모든 파일', extensions: ['*'] },
        { name: '이미지', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }
      ]
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths.length) return { added: [], errors: [] }
    return attachments.attachPaths(id, req?.keep, r.filePaths)
  })
  handle(CcChannels.attachPaths, (req) => attachments.attachPaths(roomOf(req?.roomId), req?.keep, req?.paths))
  handle(CcChannels.attachData, (req) => attachments.attachData(roomOf(req?.roomId), req?.keep, req?.name, req?.data))
  handle(CcChannels.discardAttachments, (req) => attachments.discard(req?.ids))
  handle(CcChannels.commands, (req) => listCommands(rooms.checkEngine(req?.engine)))
  handle(CcChannels.models, (req) =>
    rooms.checkEngine(req?.engine) === 'antigravity' ? listAgyModels() : { models: [] }
  )
  handle(CcChannels.usageSummary, (req) => {
    if (req?.engine === undefined) throw new Error('엔진이 필요해요')
    const engine = rooms.checkEngine(req.engine)
    const s = req.since
    // since: epoch ms, from 2000-01-01 to one day ahead (anything else = all time)
    const since =
      typeof s === 'number' && Number.isFinite(s) && s >= 946_684_800_000 && s <= Date.now() + 86_400_000
        ? Math.floor(s)
        : undefined
    const rate = Number(settings().get('api')?.usdToKrw)
    return { ...rooms.usageSummary(engine, since), usdToKrw: Number.isFinite(rate) && rate > 0 ? rate : 0 }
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
  // runs are created on cc:send; only leftover pasted images from a previous session are removed
  attachments.clearPasteDir()
}

/** App quit: deny pending permission cards and kill every running CLI. */
export function disposeClaudeCode(): void {
  killAllRuns()
  attachments.clearPasteDir()
}
