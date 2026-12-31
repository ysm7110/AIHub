// [cc] Claude Code + Codex + Antigravity tabs: IPC handlers (cc:*) and lifecycle. engine selects the CLI where
// it matters.
import { app, dialog } from 'electron'
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import {
  AGY_OFF_MSG,
  CC_ATTACH_LIMITS,
  CC_COMPACT_NOTE_MAX,
  CC_SECTIONS_MAX,
  CC_SEND_MODES,
  CcChannels,
  type CcAiExplain,
  type CcDecision,
  type CcEffort,
  type CcModel,
  type CcSection,
  type CcSectionScope,
  type CcSendMode
} from '../../shared/ipc'
import { handle } from '../ipc/handle'
import { settings } from '../storage/settings'
import { getMainWindow } from '../windows/mainWindow'
import { agyAllowed, getAgyStatus, listAgyModels, resetAgyCache, setAgyPath } from '../antigravity/exe'
import { agyInfo, registerCliSetupIpc } from '../cliSetup/setup'
import { hubEvents } from '../events'
import { getCodexStatus, setCodexExePath } from '../codex/exe'
import { getStatus, setConfiguredExePath } from './exe'
import { safeStatus } from './proc'
import * as attachments from './attachments'
import { clearPhoneFiles } from './phoneFiles'
import * as changes from './changes'
import { listCommands, listRoomCommands } from './commands'
import { catalogAfterCliChange, catalogFor, onCatalogChange } from './models'
import { ccModelFields } from '../../shared/ccModels'
import { saverHints, setModelHintEnabled } from './tokenSaver'
import { checkCompare, compareSend } from './compare'
import { askSmallModel, handoff } from './handoff'
import { AI_EXPLAIN_TIMEOUT_MS, aiExplainPrompt, cleanAiExplain } from './explainAi'
import { errorExplainEntries } from './errorExplainRules'
import { instructionWeight } from './instructionWeight'
import { clearInterrupted, initInterrupted, interruptedOf, quitInterrupted, resumeText } from './interrupted'
import * as schedules from './schedules'
import { exportRoom } from './exportRoom'
import { dailyDays, dailySave, dailySummary } from './daily'
import { disposeMcp, registerMcpIpc } from './mcp'
import { registerHealthIpc } from './health'
import { registerMcpSyncIpc } from './mcpSync'
import { registerSubagentIpc } from './subagents'
import { registerRoomHelpers, writeLive } from './roomHelpers'
import { fromLegacyCollab } from '../codex/collabCore'
import { disposeReviews, registerReviewIpc, reviewLive } from './review'
import { registerUnityIpc } from './unity'
import { disposeExtTools, extFolderOff, extInherit, extProjectChanged, extRoomChanged, startExtTools } from '../extTools'
import { forgetComposedSoon, postCodexImages, postComposedImages, registerGenImageIpc } from '../codex/genImages'
import { registerLocalFileIpc } from './localFile'
import * as midrun from './midrun'
import * as rooms from './rooms'
import { cleanRules } from './rules'
import { listRulePresets } from './rulePresets'
import { listQuickActions } from './quickActions'
import { runs, send } from './runCore'
import { answerPermission, answerQuestion, compactRoom, killAllRuns, killRun, snapshot, startRun, stopRun } from './runner'
import { disposeTeams, emitAllTeams, registerTeamIpc } from './team'
import { searchTeams } from './teamStore'
import { cleanOldLogs } from './trimOutput'
import { installTeamFake } from './teamFake'
import { registerTemplateIpc } from './templates'
import { registerGalleryIpc } from './gallery'
import { disposeWatch, registerWatchIpc } from './watch'
import { registerWorkroomIpc } from './workroom'
import { registerFolderBusyIpc } from './folderBusy'
import { disposeTrash, initTrash, moveToTrash, registerTrashIpc } from './trash'
import { outsideUsage } from '../usage/ledger'
import { registerUnityCheckIpc } from './unityCheck'
import { registerUnityUpdateIpc } from './unityUpdate'
import { registerToolUpdateIpc } from './toolUpdate'
import { disposeCacheWarn, forgetCacheWarn, registerCacheWarnIpc } from './cacheWarn'

const MAX_TEXT = 100_000
const DECISIONS: CcDecision[] = ['allow', 'deny', 'allowAlways']
/** approval card ids are randomUUID() */
const REQUEST_ID_RE = /^[A-Za-z0-9-]{1,64}$/
/** "쉬운 말로 풀어 줘": one call per card, its result (also a failure) is remembered; oldest dropped past this */
const AI_EXPLAIN_KEEP = 200
const aiExplains = new Map<string, Promise<CcAiExplain>>()

const sendRoom = (roomId: string): void => {
  const win = getMainWindow()
  if (win && !win.isDestroyed()) win.webContents.send('cc:event', { roomId, type: 'room', room: rooms.getRoom(roomId) })
}

/** AI 회의 participant rooms are driven only by their meeting (src/main/claudeCode/team.ts). */
const TEAM_ROOM = 'AI 회의 참가자 방은 회의 탭에서만 쓸 수 있어요.'
const notTeamRoom = (id: string): string => {
  if (rooms.isTeamRoom(id)) throw new Error(TEAM_ROOM)
  return id
}

/** Antigravity switch (settings antigravity.enabled, default off). Off = every agy run / lookup is refused. */
function setAgyEnabled(enabled: boolean): void {
  settings().set('antigravity.enabled', enabled)
  resetAgyCache() // a lookup made while on is never reused after a switch
  if (!enabled) {
    // nothing waits to start by itself, then stop what is running (kills the agy process tree)
    midrun.dropEngineQueues('antigravity')
    for (const r of [...runs.values()]) if (r.engine === 'antigravity') killRun(r.roomId)
  }
  hubEvents.emit('settings:changed', { key: 'antigravity' })
  hubEvents.emit('services:changed') // the Antigravity tab appears / disappears
}

export function registerClaudeCodeIpc(): void {
  registerTeamIpc()
  registerMcpIpc() // cc:mcp* (MCP 연결 관리, ./mcp.ts)
  registerHealthIpc() // cc:health* (도구 점검, ./health.ts)
  registerMcpSyncIpc() // cc:mcpSync* (MCP 양쪽 맞추기, ./mcpSync.ts)
  registerSubagentIpc() // cc:subagent* (서로 도우미로 쓰기, ./subagents.ts)
  registerRoomHelpers() // 방 도우미: one-time move of the person's registration + rooms.live.json (./roomHelpers.ts)
  registerReviewIpc() // cc:review* (자동 교차 검토, ./review.ts)
  registerUnityIpc() // cc:unity* (Unity 연결, ./unity.ts)
  registerLocalFileIpc() // cc:openLocalFile (답변 속 내 PC 파일 링크, ./localFile.ts)
  registerGenImageIpc() // cc:genImage* (Codex 가 그린 그림, ../codex/genImages.ts)
  registerTemplateIpc() // cc:template* (방 만들기 템플릿, ./templates.ts)
  registerGalleryIpc() // cc:gallerySave (결과물 모아보기, ./gallery.ts)
  registerWatchIpc() // cc:watch* (자동 실행 보기: 바깥에서 돌린 Claude Code 기록 읽기 전용, ./watch.ts)
  registerUnityCheckIpc() // cc:unityCheck* (Unity 작업 후 자동 확인, ./unityCheck.ts; after registerReviewIpc)
  registerUnityUpdateIpc() // cc:unityUpd* (Unity CLI·스킬 자동 업데이트, ./unityUpdate.ts)
  registerToolUpdateIpc() // cc:toolUpd* / cc:toolNews* (AI 도구 자동 업데이트 + 업데이트 소식, ./toolUpdate.ts)
  registerCacheWarnIpc() // cc:cacheWarn* / cc:setCacheWarn (캐시 만료 전 안내, ./cacheWarn.ts)
  registerWorkroomIpc() // cc:workroom* (작업실 옆 칸: 모든 방의 AI 가 지금 하는 일, ./workroom.ts)
  registerFolderBusyIpc() // cc:folderBusy (같은 프로젝트에서 다른 방이 작업 중, ./folderBusy.ts)
  registerTrashIpc() // cc:trash* (방 휴지통, ./trash.ts)
  handle(CcChannels.status, (req) => {
    const engine = rooms.checkEngine((req as { engine?: unknown } | undefined)?.engine)
    // never rejects / never hangs: a failed check comes back as { found: false, checkFailed: true, error }
    return safeStatus(engine, () =>
      engine === 'codex' ? getCodexStatus() : engine === 'antigravity' ? getAgyStatus() : getStatus()
    )
  })

  handle(CcChannels.listRooms, (req) => {
    const engine = (req as { engine?: unknown } | undefined)?.engine
    return rooms.listRooms(engine === undefined ? undefined : rooms.checkEngine(engine))
  })
  handle(CcChannels.agyEnabled, () => agyInfo()) // read only: the quick ask window uses it too
  // cc:cliSetup / cc:cliSetupInfo (세 프로그램 설치·로그인 창) + cc:setExePath / cc:setAgyEnabled / cc:agyAcceptTerms:
  // registered in ../cliSetup/setup.ts for the main window top frame only; what they do stays here
  registerCliSetupIpc({
    setExePath: (path, engine) => {
      if (engine === 'codex') {
        setCodexExePath(path)
        catalogAfterCliChange(engine)
        return getCodexStatus()
      }
      if (engine === 'antigravity') {
        setAgyPath(path)
        return getAgyStatus()
      }
      setConfiguredExePath(path)
      catalogAfterCliChange(engine)
      return getStatus()
    },
    setAgyEnabled
  })
  handle(CcChannels.createRoom, (req) => {
    const engine = rooms.checkEngine(req?.engine)
    if (engine === 'antigravity' && !agyAllowed()) throw new Error(AGY_OFF_MSG)
    const input = rooms.checkRoomInput(req, engine)
    const full = { ...input, sectionId: rooms.checkSectionRef(req?.sectionId, engine) ?? null }
    let room = null
    // a room a person makes takes over 외부 도구 as its project says (extInherit); rooms the app makes (compare, meeting,
    // SDK upgrade) call rooms.createRoom themselves and get none, and 빠른 질문 says so
    if (req?.quick !== undefined && typeof req.quick !== 'boolean') throw new Error('잘못된 값')
    if (req?.copyFrom === undefined) room = rooms.createRoomFrom(full, null, (r) => !req?.quick && extInherit(r, null))
    else {
      if (input.roomOptions) throw new Error('방 설정을 이어받을 때는 별도 옵션을 지정할 수 없어요.')
      // take over another room's own switches: that room must exist, same engine and same work folder
      const from = rooms.getRoom(notTeamRoom(rooms.checkId(req.copyFrom)))
      if (!from) throw new Error('방을 찾을 수 없어요.')
      if (!rooms.sameRoomPlace(from, engine, full.cwd)) throw new Error('같은 AI·같은 작업 폴더의 방 설정만 이어받을 수 있어요.')
      room = rooms.createRoomFrom(full, from.id, (r) => extInherit(r, from))
    }
    sendRoom(room.id)
    extProjectChanged(room.cwd)
    return room
  })
  handle(CcChannels.updateRoom, (req) => {
    const id = notTeamRoom(rooms.checkId(req?.id))
    const prev = rooms.getRoom(id)
    if (!prev) throw new Error('방을 찾을 수 없어요.')
    // the engine is fixed at creation; input.engine is ignored here
    const input = rooms.checkRoomInput(req, prev.engine)
    const sectionId = rooms.checkSectionRef(req?.sectionId, prev.engine)
    const { room, cwdChanged, collabReset, extReset } = rooms.updateRoom(id, { ...input, sectionId })
    if (input.roomOptions?.cacheWarnOff) forgetCacheWarn(id)
    writeLive() // a helper server of a running run checks the room as it is now
    if (cwdChanged) {
      const off = collabReset ? '\n도우미(다른 AI 부르기)는 이전 폴더에서만 허용한 것이라 껐어요. 새 폴더에서도 쓰려면 방 설정 → AI 협업에서 다시 골라 주세요.' : ''
      const m = rooms.addMessage(id, 'system', `작업 폴더가 바뀌어 새 대화로 시작해요: ${room.cwd}${off}${extReset.map((p) => `\n${extFolderOff(p)}`).join('')}`)
      getMainWindow()?.webContents.send('cc:event', { roomId: id, type: 'message', message: m })
    }
    sendRoom(id)
    extRoomChanged(prev, room)
    if (extReset.length) extProjectChanged(prev.cwd)
    return room
  })
  // OLD switch (screens not moved yet): Codex = Claude 도우미 off / 의견만 / 수정 맡기기, Claude = 잔여량 안내 on / off.
  // Turned into the new room fields (../codex/collabCore.ts fromLegacyCollab). Applies from the next run; a running
  // helper server sees it at its next call (rooms.live.json).
  handle(CcChannels.setCollab, (req) => {
    const id = notTeamRoom(rooms.checkId(req?.roomId))
    const room = rooms.getRoom(id)
    if (!room) throw new Error('방을 찾을 수 없어요.')
    if (room.engine !== 'claude' && room.engine !== 'codex') throw new Error('도우미는 Claude Code · Codex 방에서만 쓸 수 있어요.')
    const moved = fromLegacyCollab(room.engine, req?.mode)
    if (!moved) throw new Error('잘못된 값')
    if (room.engine === 'claude') rooms.setQuotaNote(id, !!moved.quotaNote)
    else {
      if (moved.delegate === 'edit' && room.permission !== 'edit') {
        throw new Error('수정 맡기기는 방 권한이 작업 폴더 수정 허용일 때만 고를 수 있어요. 방 권한을 먼저 바꿔 주세요.')
      }
      // other helpers of the room (Antigravity) stay; only Claude is switched
      const others = (room.helpers ?? []).filter((h) => h !== 'claude')
      rooms.setHelpers(id, [...others, ...moved.helpers], moved.delegate)
    }
    writeLive()
    sendRoom(id)
    return rooms.getRoom(id)!
  })
  handle(CcChannels.deleteRoom, (req) => {
    moveToTrash(notTeamRoom(rooms.checkId(req?.id))) // its rows go later (./trash.ts)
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

  handle(CcChannels.messages, async (req) => {
    const id = rooms.checkId(req?.roomId)
    // a Codex room that is not running: pictures drawn earlier (before this feature, or in a lost run) show up too
    if (rooms.getRoom(id)?.engine === 'codex' && !runs.has(id)) {
      await postCodexImages(id)
      void postComposedImages(id) // arrives as a message event
    }
    // no such room, or in the trash: nothing of it, also not what its run still says while it is being stopped
    if (!rooms.getRoom(id)) return { messages: [], pending: [], running: false, live: '', log: [], board: null, queue: [], queueHold: null, interrupted: null, review: null }
    return { ...snapshot(id), ...midrun.queueSnapshot(id), interrupted: interruptedOf(id), review: reviewLive(id) }
  })
  handle(CcChannels.send, async (req) => {
    const id = rooms.checkId(req?.roomId)
    if (rooms.isTeamRoom(id)) return { ok: false, error: TEAM_ROOM }
    const text = typeof req?.text === 'string' ? req.text.trim() : ''
    if (text.length > MAX_TEXT) return { ok: false, error: '메시지가 너무 길어요.' }
    const review = req.claudeReviewOnce === true
    if ((req.claudeReviewOnce !== undefined && !review) || (!review && req.reviewMessageId !== undefined) ||
        (review && req.mode !== undefined)) return { ok: false, error: '잘못된 검토 요청이에요.' }
    if (review && reviewLive(id)) return { ok: false, error: '진행 중인 검토가 끝난 뒤 요청해 주세요.' }
    let att: ReturnType<typeof attachments.prepare>
    try {
      att = attachments.prepare(id, req?.attachments, review)
    } catch (e) {
      return { ok: false, error: (e as Error).message }
    }
    if (!text && !att.prepared) return { ok: false, error: '보낼 내용을 입력해 주세요.' }
    if (req.mode !== undefined && !CC_SEND_MODES.includes(req.mode)) return { ok: false, error: '잘못된 보내기 방식' }
    // files are read now (queued messages keep the read copy)
    const r = review
      ? await midrun.sendClaudeReview(id, text, att.prepared, req.reviewMessageId)
      : await midrun.sendMessage(id, text, att.prepared, req.mode as CcSendMode | undefined)
    if (r.ok) attachments.consume(att.ids)
    return r
  })
  handle(CcChannels.queueEdit, (req) => {
    const id = notTeamRoom(roomOf(req?.roomId))
    const qid = typeof req.id === 'string' ? req.id.slice(0, 64) : ''
    const text = typeof req.text === 'string' ? req.text.trim() : ''
    if (!qid) throw new Error('잘못된 메시지')
    if (text.length > MAX_TEXT) return { ok: false, error: '메시지가 너무 길어요.' }
    return midrun.editQueued(id, qid, text)
  })
  handle(CcChannels.queueRemove, (req) => {
    const id = roomOf(req?.roomId)
    if (typeof req.id !== 'string' || !req.id || req.id.length > 64) throw new Error('잘못된 메시지')
    midrun.removeQueued(id, req.id)
  })
  handle(CcChannels.queueSendNow, (req) => midrun.sendQueuedNow(notTeamRoom(roomOf(req?.roomId))))
  // ---- 끊긴 작업 (./interrupted.ts): continued only from this click, never by itself ----
  handle(CcChannels.resumeInterrupted, async (req) => {
    const id = notTeamRoom(roomOf(req?.roomId))
    const text = resumeText(id)
    if (text === null) return { ok: false, error: '이어갈 작업이 없어요. (이미 닫았거나 새로 시작했어요)' }
    if (runs.has(id)) return { ok: false, error: '아직 실행 중이에요. 끝나거나 중지한 뒤 눌러 주세요.' }
    // a normal run in the same conversation (the room's session is resumed); starting it closes the notice
    const r = await startRun(id, text)
    return r.ok ? { ok: true } : { ok: false, error: r.error }
  })
  handle(CcChannels.dismissInterrupted, (req) => clearInterrupted(roomOf(req?.roomId)))

  // ---- attachments: main opens/reads files; the renderer only gets names, sizes and thumbnails ----
  const roomOf = (v: unknown): string => {
    const id = rooms.checkId(v)
    if (!rooms.getRoom(id)) throw new Error('방을 찾을 수 없어요.')
    return id
  }
  handle(CcChannels.pickFiles, async (req) => {
    const id = notTeamRoom(roomOf(req?.roomId))
    const born = attachments.deletionsOf(id)
    const win = getMainWindow()
    const room = rooms.getRoom(id)
    const opts: Electron.OpenDialogOptions = {
      title: `첨부할 파일 고르기 (최대 ${CC_ATTACH_LIMITS.maxFiles}개)`,
      defaultPath: room?.cwd,
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '모든 파일', extensions: ['*'] },
        { name: '이미지', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] },
        { name: '동영상', extensions: ['mp4', 'webm', 'mov'] }
      ]
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    // the room may have been deleted while the dialog was open
    if (r.canceled || !r.filePaths.length || !rooms.getRoom(id)) return { added: [], errors: [] }
    return attachments.attachPaths(id, req?.keep, r.filePaths, born)
  })
  handle(CcChannels.attachPaths, (req) => attachments.attachPaths(notTeamRoom(roomOf(req?.roomId)), req?.keep, req?.paths))
  handle(CcChannels.attachData, (req) =>
    attachments.attachData(notTeamRoom(roomOf(req?.roomId)), req?.keep, req?.name, req?.data)
  )
  handle(CcChannels.discardAttachments, (req) => attachments.discard(req?.ids))
  handle(CcChannels.commands, (req) => {
    const engine = rooms.checkEngine(req?.engine)
    if (engine === 'antigravity' && !agyAllowed()) return []
    // a Claude room also gets the skills / commands of its own folder. The folder comes from the stored room,
    // never from the renderer; an unknown or odd roomId simply means the plain app list.
    const roomId = typeof req?.roomId === 'string' && req.roomId.length <= 100 ? req.roomId : ''
    const room = engine === 'claude' && roomId ? rooms.getRoom(roomId) : null
    return room && room.engine === 'claude' ? listRoomCommands(room.cwd) : listCommands(engine)
  })
  handle(CcChannels.models, (req) =>
    rooms.checkEngine(req?.engine) === 'antigravity' ? listAgyModels() : { models: [] }
  )
  // model list with versions (Claude / Codex: read from the installed CLI, no prompt sent; Antigravity: empty,
  // agy is never run here)
  handle(CcChannels.modelCatalog, (req) => catalogFor(rooms.checkEngine(req?.engine), req?.refresh === true))
  handle(CcChannels.usageSummary, async (req) => {
    if (req?.engine === undefined) throw new Error('엔진이 필요해요')
    const engine = rooms.checkEngine(req.engine)
    const s = req.since
    // since: epoch ms, from 2000-01-01 to one day ahead (anything else = all time)
    const since =
      typeof s === 'number' && Number.isFinite(s) && s >= 946_684_800_000 && s <= Date.now() + 86_400_000
        ? Math.floor(s)
        : undefined
    const rate = Number(settings().get('api')?.usdToKrw)
    // Claude: what ran outside the rooms (autopilot loops, the terminal) is read from Claude Code's own records
    let outside: Awaited<ReturnType<typeof outsideUsage>> | undefined
    if (engine === 'claude') {
      try {
        outside = await outsideUsage(since)
      } catch {
        /* records unreadable: the card shows the rooms only */
      }
    }
    return { ...rooms.usageSummary(engine, since), ...(outside ? { outside } : {}), usdToKrw: Number.isFinite(rate) && rate > 0 ? rate : 0 }
  })
  // ---- changed files / search / export ----
  changes.setEmitter((roomId, message) => send({ roomId, type: 'message', message }))
  const key = (p: string): string => p.toLowerCase().replace(/[\\/]+$/, '')
  const within = (a: string, b: string): boolean => a === b || a.startsWith(`${b}\\`) || a.startsWith(`${b}/`)
  const revertDeps: changes.RevertDeps = {
    // this room, or any room whose run works in the same repository (snapshot taken or still being taken)
    busy: (roomId, repo) =>
      runs.has(roomId) ||
      [...runs.values()].some((r) => {
        const cwd = rooms.getRoom(r.roomId)?.cwd
        const top = r.snap?.top
        return !!((top && key(top) === key(repo)) || (cwd && (within(key(cwd), key(repo)) || within(key(repo), key(cwd)))))
      })
  }
  handle(CcChannels.runDiff, (req) =>
    changes.runDiff(roomOf(req?.roomId), changes.checkRunId(req?.runId), changes.checkPath(req?.path))
  )
  handle(CcChannels.revert, (req) => {
    const id = roomOf(req?.roomId)
    const runId = changes.checkRunId(req?.runId)
    let paths: string[] | undefined
    if (req?.paths !== undefined) {
      if (!Array.isArray(req.paths) || !req.paths.length || req.paths.length > 1000) throw new Error('잘못된 파일 목록')
      paths = [...new Set(req.paths.map(changes.checkPath))]
    }
    if (req.through !== undefined && typeof req.through !== 'boolean') throw new Error('잘못된 값')
    return changes.revert(id, runId, req.through ? undefined : paths, req.through === true, revertDeps)
  })
  handle(CcChannels.revertUndo, (req) => {
    const id = roomOf(req?.roomId)
    return changes.undoRevert(id, changes.checkRunId(req?.undoId), revertDeps)
  })
  // ---- 승인 규칙 (Claude rooms) ----
  handle(CcChannels.setRules, (req) => {
    const id = notTeamRoom(roomOf(req?.roomId))
    if (rooms.getRoom(id)?.engine !== 'claude') throw new Error('승인 규칙은 Claude Code 방에서만 쓸 수 있어요.')
    rooms.setRules(id, cleanRules(req.rules, true))
    sendRoom(id)
    return rooms.getRoom(id)!
  })
  handle(CcChannels.rulePresets, () => listRulePresets())
  // ---- 답변 아래 빠른 버튼 / 대화 정리 ----
  handle(CcChannels.quickActions, (req) => {
    const engine = (req as { engine?: unknown } | undefined)?.engine
    return listQuickActions(engine === undefined ? undefined : rooms.checkEngine(engine))
  })
  handle(CcChannels.compact, async (req) => {
    const id = notTeamRoom(roomOf(req?.roomId))
    const raw = req.instructions
    if (raw !== undefined && typeof raw !== 'string') throw new Error('잘못된 값')
    // one line, never a second command: it is appended to the CLI's /compact
    const note = (raw ?? '').replace(/\s+/g, ' ').trim()
    if (note.length > CC_COMPACT_NOTE_MAX) return { ok: false, error: `기억할 내용은 ${CC_COMPACT_NOTE_MAX}자까지 적을 수 있어요.` }
    return compactRoom(id, note)
  })
  handle(CcChannels.search, (req) => {
    if (req?.engine === undefined) throw new Error('엔진이 필요해요')
    const scope = rooms.checkScope(req.engine)
    const q = rooms.checkQuery(req.query)
    return scope === 'team' ? searchTeams(q) : rooms.searchMessages(scope, q)
  })
  handle(CcChannels.exportRoom, (req) => exportRoom(roomOf(req?.roomId)))
  handle(CcChannels.dailySummary, (req) => dailySummary(req?.date, req?.engine))
  handle(CcChannels.dailyDays, (req) => dailyDays(req?.engine))
  handle(CcChannels.dailySave, (req) => dailySave(req?.date, req?.engine))

  // ---- sections (user groups of rooms, per engine) ----
  const sendSections = (engine: CcSectionScope): void =>
    send({ roomId: '', type: 'sections', engine, sections: rooms.listSections(engine) })
  const sectionOf = (v: unknown): CcSection => {
    const s = rooms.getSection(rooms.checkId(v))
    if (!s) throw new Error('섹션을 찾을 수 없어요.')
    return s
  }
  handle(CcChannels.listSections, (req) => {
    const engine = (req as { engine?: unknown } | undefined)?.engine
    return rooms.listSections(engine === undefined ? undefined : rooms.checkScope(engine))
  })
  handle(CcChannels.saveSection, (req) => {
    if (req?.engine === undefined) throw new Error('엔진이 필요해요')
    const engine = rooms.checkScope(req.engine)
    const name = rooms.checkSectionName(req.name)
    let s: CcSection
    if (req.id === undefined) s = rooms.createSection(engine, name)
    else {
      const prev = sectionOf(req.id)
      if (prev.engine !== engine) throw new Error('다른 탭의 섹션이에요.')
      s = rooms.renameSection(prev.id, name)
    }
    sendSections(engine)
    return s
  })
  handle(CcChannels.deleteSection, (req) => {
    const s = sectionOf(req?.id)
    const moved = rooms.deleteSection(s.id)
    for (const id of moved) sendRoom(id)
    if (s.engine === 'team') emitAllTeams() // cc_teams.section_id is cleared by the foreign key
    sendSections(s.engine)
  })
  handle(CcChannels.collapseSection, (req) => {
    const s = sectionOf(req?.id)
    if (typeof req.collapsed !== 'boolean') throw new Error('잘못된 값')
    rooms.setSectionCollapsed(s.id, req.collapsed)
    sendSections(s.engine)
  })
  handle(CcChannels.reorderSections, (req) => {
    if (req?.engine === undefined) throw new Error('엔진이 필요해요')
    const engine = rooms.checkScope(req.engine)
    if (!Array.isArray(req.ids) || req.ids.length > CC_SECTIONS_MAX) throw new Error('잘못된 섹션 목록')
    const known = new Set(rooms.listSections(engine).map((s) => s.id))
    const ids = [...new Set(req.ids.map((v) => rooms.checkId(v)))]
    if (ids.some((id) => !known.has(id))) throw new Error('섹션을 찾을 수 없어요.')
    const list = rooms.reorderSections(engine, ids)
    sendSections(engine)
    return list
  })
  handle(CcChannels.moveRoom, (req) => {
    const id = notTeamRoom(roomOf(req?.roomId))
    const room = rooms.getRoom(id)!
    if (req.sectionId === undefined) throw new Error('섹션이 필요해요')
    rooms.moveRoom(id, rooms.checkSectionRef(req.sectionId, room.engine) ?? null)
    sendRoom(id)
    return rooms.getRoom(id)!
  })
  handle(CcChannels.setRoomModel, (req) => {
    const id = notTeamRoom(roomOf(req?.roomId))
    const room = rooms.getRoom(id)!
    const model = rooms.checkModel(req.model, room.engine)
    const m = rooms.checkModelEffort(req as unknown as Record<string, unknown>, room.engine, model)
    rooms.setRoomModel(id, m.model, m.modelSlug, m.effort)
    sendRoom(id)
    return rooms.getRoom(id)!
  })
  // ---- 기능 A: compare send ----
  handle(CcChannels.compareSend, async (req) => {
    // the screen refuses a video before this; one that still comes is not dropped silently
    if (attachments.hasVideo((req as { attachments?: unknown } | undefined)?.attachments)) throw new Error(attachments.attachText('videoNoCompare'))
    const c = checkCompare(req)
    notTeamRoom(c.origin.id)
    return compareSend(c)
  })

  // ---- 기능 B: hand over to another engine ----
  handle(CcChannels.handoff, async (req) => {
    const id = notTeamRoom(roomOf(req?.roomId))
    const target = rooms.checkEngine(req?.target)
    const same = req.same === true
    // 모델 제안 "작은 모델로 새 방": a model for the new room, only within the same engine
    let pick: { model: CcModel; modelSlug: string; effort: CcEffort } | undefined
    if (req.model !== undefined || req.effort !== undefined) {
      if (!same || rooms.getRoom(id)!.engine !== target) throw new Error('모델은 같은 AI의 새 방에서만 고를 수 있어요.')
      if (typeof req.model !== 'string' || req.model.length > 100) throw new Error('알 수 없는 모델')
      const f = ccModelFields(target, req.model)
      pick = rooms.checkModelEffort({ modelSlug: f.modelSlug, effort: req.effort }, target, rooms.checkModel(f.model, target))
    }
    return handoff(id, target, same, pick)
  })

  // ---- 기능 C: scheduled runs ----
  handle(CcChannels.listSchedules, (req) => {
    const r = (req as { roomId?: unknown } | undefined)?.roomId
    return schedules.listSchedules(r === undefined ? undefined : roomOf(r))
  })
  handle(CcChannels.saveSchedule, (req) => {
    const roomId = notTeamRoom(roomOf(req?.roomId))
    // existing Antigravity schedules stay as they are (and are skipped by the scheduler) while it is off
    if (rooms.getRoom(roomId)?.engine === 'antigravity' && !agyAllowed()) throw new Error(AGY_OFF_MSG)
    let id: string | undefined
    if (req.id !== undefined) {
      const prev = schedules.getSchedule(rooms.checkId(req.id))
      if (!prev || prev.roomId !== roomId) throw new Error('예약을 찾을 수 없어요.')
      id = prev.id
    }
    if (typeof req.enabled !== 'boolean') throw new Error('잘못된 값')
    return schedules.saveSchedule({
      id,
      roomId,
      prompt: schedules.checkPrompt(req.prompt),
      rule: schedules.checkRule(req.rule),
      enabled: req.enabled
    })
  })
  handle(CcChannels.deleteSchedule, (req) => {
    const s = schedules.getSchedule(rooms.checkId(req?.id))
    if (!s) throw new Error('예약을 찾을 수 없어요.')
    schedules.deleteSchedule(s.id)
  })
  handle(CcChannels.scheduleRuns, (req) => {
    const id = (req as { scheduleId?: unknown } | undefined)?.scheduleId
    return schedules.scheduleRuns(id === undefined ? undefined : rooms.checkId(id))
  })
  handle(CcChannels.scheduleLimit, (req) => {
    const n = (req as { dailyMax?: unknown } | undefined)?.dailyMax
    if (n !== undefined) schedules.setDailyMax(n)
    return { dailyMax: schedules.dailyMax(), usedToday: schedules.usedToday() }
  })
  handle(CcChannels.stop, (req) => stopRun(rooms.checkId(req?.roomId)))
  handle(CcChannels.answerPermission, (req) => {
    const id = rooms.checkId(req?.roomId)
    const requestId = typeof req?.requestId === 'string' ? req.requestId.slice(0, 64) : ''
    if (!requestId || !DECISIONS.includes(req.decision)) throw new Error('bad permission answer')
    answerPermission(id, requestId, req.decision, true) // true = from the card in the room's chat
  })
  // ---- 승인 카드 "쉬운 말로 풀어 줘" (./explainAi.ts): only from this click, a reading aid, never an answer ----
  handle(CcChannels.explainPermission, (req) => {
    const id = notTeamRoom(roomOf(req?.roomId))
    const requestId = typeof req?.requestId === 'string' && REQUEST_ID_RE.test(req.requestId) ? req.requestId : ''
    if (!requestId) throw new Error('잘못된 요청')
    const known = aiExplains.get(requestId)
    if (known) return known
    // what is explained is the card as main made it (never text from the renderer), and only while it is open
    const p = runs.get(id)?.pending.get(requestId)
    if (!p || p.kind || rooms.getRoom(id)?.engine !== 'claude' || p.request.explain?.length) return { ok: false as const }
    const { toolName, summary, detail } = p.request
    const job = askSmallModel(aiExplainPrompt(toolName, summary, detail), AI_EXPLAIN_TIMEOUT_MS).then(
      (out): CcAiExplain => {
        const text = cleanAiExplain(out)
        return text ? { ok: true, text } : { ok: false }
      },
      (): CcAiExplain => ({ ok: false })
    )
    if (aiExplains.size >= AI_EXPLAIN_KEEP) aiExplains.delete(aiExplains.keys().next().value as string)
    aiExplains.set(requestId, job)
    return job
  })
  handle(CcChannels.errorExplain, () => errorExplainEntries())
  // ---- 질문 카드 / 계획 먼저 받기 ----
  handle(CcChannels.answerQuestion, (req) => {
    const id = rooms.checkId(req?.roomId)
    const requestId = typeof req?.requestId === 'string' ? req.requestId.slice(0, 64) : ''
    if (!requestId) throw new Error('잘못된 요청')
    return answerQuestion(id, requestId, req.answers)
  })
  handle(CcChannels.setPlanFirst, (req) => {
    const id = notTeamRoom(roomOf(req?.roomId))
    if (typeof req.on !== 'boolean') throw new Error('잘못된 값')
    const room = rooms.getRoom(id)!
    if (room.engine !== 'claude') throw new Error('계획 먼저 받기는 Claude Code 방에서만 쓸 수 있어요.')
    if (req.on && room.permission === 'read') throw new Error('읽기만 하는 방에서는 계획을 따로 받을 필요가 없어요.')
    rooms.setPlanFirst(id, req.on)
    sendRoom(id)
    return rooms.getRoom(id)!
  })
  // ---- 토큰 절약: 간결 답변 / 긴 명령 결과 줄이기 / 지침 파일 무게 ----
  handle(CcChannels.setSaver, (req) => {
    const id = notTeamRoom(roomOf(req?.roomId))
    const { concise, trimOutput } = req
    if (concise !== undefined && typeof concise !== 'boolean') throw new Error('잘못된 값')
    if (trimOutput !== undefined && typeof trimOutput !== 'boolean') throw new Error('잘못된 값')
    if (rooms.getRoom(id)!.engine !== 'claude') throw new Error('토큰 절약 설정은 Claude Code 방에서만 쓸 수 있어요.')
    rooms.setSaver(id, concise, trimOutput)
    sendRoom(id)
    return rooms.getRoom(id)!
  })
  handle(CcChannels.instructionWeight, (req) => {
    // the path comes from the saved room only
    const room = rooms.getRoom(roomOf(req?.roomId))!
    return instructionWeight(room.cwd)
  })
  handle(CcChannels.saverHints, () => saverHints())
  handle(CcChannels.setModelHint, (req) => {
    if (typeof req?.enabled !== 'boolean') throw new Error('잘못된 값')
    return setModelHintEnabled(req.enabled)
  })
}

/** Called once after the main window exists. */
export function initClaudeCode(): void {
  // runs are created on cc:send; only leftover pasted images and videos from a previous session are removed
  attachments.clearPasteDir()
  clearPhoneFiles()
  // 긴 명령 결과 줄이기: logs from earlier days (%TEMP%\aihub-logs)
  cleanOldLogs()
  startExtTools() // 외부 도구: records older than 30 days
  forgetComposedSoon()
  // 끊긴 작업: runs and waiting messages the last session left behind become notices / held messages. Must come
  // before anything can start a run (the scheduler below); nothing is started from them.
  initInterrupted()
  midrun.restoreQueues()
  initTrash() // 휴지통: rooms whose time is over
  schedules.initScheduler()
  // a model list re-read in the background reaches every open picker / chip
  onCatalogChange((catalog) => send({ roomId: '', type: 'models', catalog }))
  // dev tests only: fake AI 회의 participants (never in a packaged app)
  if (!app.isPackaged && process.env.AIHUB_TEAM_FAKE === '1') installTeamFake()
}

/** App quit: deny pending permission cards and kill every running CLI. */
export function disposeClaudeCode(): void {
  // first, while the runs are untouched and the database is open: what is still working is marked as cut off
  quitInterrupted()
  schedules.disposeScheduler()
  disposeTrash()
  disposeWatch()
  disposeTeams()
  disposeMcp()
  disposeReviews()
  disposeCacheWarn()
  killAllRuns()
  disposeExtTools()
  attachments.clearPasteDir()
  clearPhoneFiles()
}
