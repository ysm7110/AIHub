// [cc/ext] 외부 도구 연동 (docs/plans/2026-12-25-external-tools.md). Channels start with cc: (preload allows only known
// areas). The renderer sends ids and switches only; folder, project, permission and commands are decided in main
// (src/main/extTools/).

/** built-in external programs. Main takes only what is added there (src/main/extTools/index.ts addExtProgram) */
export type ExtServerId = 'unity' | 'blender'

/** off = nobody uses it now (it starts when an AI needs it); that is not an error */
export type ExtLinkState = 'off' | 'connecting' | 'connected' | 'reconnecting' | 'failed'

/** why the switch cannot be turned on / tools are refused now */
export type ExtBlockReason =
  /** not a Unity project folder (Blender: the work folder is not there) */
  | 'no-project'
  /** the program or its package is not ready (steps ① ② of the Unity window; Blender: BlenderSetupView.state before 'closed') */
  | 'not-ready'
  /** this engine cannot use external tools yet (Antigravity) */
  | 'engine'
  /** a directly registered server for the same program cannot be turned off for our runs */
  | 'direct-server'

/**
 * What a room / an AI may do, from low to high. Shown as: none 접근 불가 · read 읽기 전용(보기만) · ask 실행 전 승인(매번 승인) · auto 일부 자동 허용
 * (making basic objects, and moving the ones this very run made, up to 30 per run; everything else still has its card).
 * The lowest of everything that has a say counts (main: gateCore.ts judge). 'auto' also needs the room's own permission 수정 허용.
 */
export type ExtLevel = 'none' | 'read' | 'ask' | 'auto'

/**
 * What keeps the room this low ('' = nothing to tell: it is 'auto', or 'ask' because its AI has no more). For 'ask' it is only
 * 'permission' or 'level', when its AI has 'auto' and this room does not get it. The first one in this order:
 * blocked 이 방 차단 · off 이 방에서 안 쓰기 · paused 모든 방 멈춤 · engine this AI cannot (Antigravity) · permission 방 권한이 읽기만 ·
 * plan 계획 승인 전 · level 이 방에서 "보기만" / "매번 승인" · ai 이 프로젝트의 AI별 권한 · program the program itself allows only looking in this room now
 * (Blender: 바꾸기 is not opened, the file was never saved, or the folder overlaps one that must be kept. `accessText` says which)
 */
export type ExtWhy = '' | 'blocked' | 'off' | 'paused' | 'engine' | 'permission' | 'plan' | 'level' | 'ai' | 'program'

/** the AIs with a permission of their own per project (Antigravity: not yet. The screen shows one line for it without a
 *  choice: 아직 쓸 수 없음 + why) */
export type ExtAi = 'claude' | 'codex'
export const EXT_AIS: ExtAi[] = ['claude', 'codex']
export const EXT_LEVELS: ExtLevel[] = ['none', 'read', 'ask', 'auto']

/** "이 방에서": off 안 쓰기 · read 보기만 · ask 매번 승인 (offered only while the room's AI has 'auto' in this project; else the same as
 *  project) · project 프로젝트 설정대로 */
export type ExtRoomUse = 'off' | 'read' | 'ask' | 'project'
export const EXT_ROOM_USES: ExtRoomUse[] = ['off', 'read', 'ask', 'project']

/** What is set for the project of this room: the same in every room of it. Blender: its "project" is the room's work folder. */
export interface ExtProjectView {
  /** folder name */
  name: string
  /** "이 프로젝트의 AI별 권한". Changing one counts for every switched-on room of that AI in the project */
  ai: Record<ExtAi, ExtLevel>
  /** how many rooms of that AI are switched on in this project ("켜 둔 방 n개에 적용") */
  rooms: Record<ExtAi, number>
  /** "새 방에도 켜기" as it really works now. problem = why it is off although it was switched on (another project lies in the
   *  folder now, or that could not be read): show it at the box; switching it on again settles it ('' = none) */
  newRooms: { on: boolean; problem: string }
  /** "일부 자동 허용도 새 방에 넘기기" (cc:extSetAutoNewRooms). null = not shown: 새 방에도 켜기 is off, or no AI has 'auto'. Off = a new
   *  room starts with 매번 승인 */
  autoNewRooms: boolean | null
}

// ---------- the open file a room works on (Blender) ----------

/** May this connection change its file? view 보기만: [바꾸기 준비] · checking the digits are compared, not pressed here yet ·
 *  waiting pressed here, Blender's button is still to be pressed · open 바꾸기 열림, until the connection ends */
export type BlenderEdit = 'view' | 'checking' | 'waiting' | 'open'

export interface ExtFileRow {
  /** names this very open file (opaque). Another one once it is opened again, or saved as another file */
  id: string
  /** 'robot.blend'; '' = not saved yet */
  name: string
  /** its folder inside the work folder ('' = right in it, or not saved) */
  place: string
  /** false = a new file that was never saved: only looking, also later on */
  saved: boolean
  edit: BlenderEdit
  /** 'Blender 5.3' */
  program: string
  /** may be picked. Else `text` says why in one line (outside the work folder, open in two Blenders, add-on changed) */
  usable: boolean
  text: string
}
/** "쓸 파일": only the person picks, never an AI. The only usable one is picked by itself when nothing was picked before. */
export interface ExtFilesView {
  /** id of the row the room works on; '' = none: nothing can be done, `text` says why and what to do */
  picked: string
  text: string
  /** every open file: saved ones first, then those never saved, each by name */
  list: ExtFileRow[]
}

export interface ExtRoomView {
  serverId: ExtServerId
  /** the most this program can do (Blender: 'ask'; 'auto' is not offered). Levels and "이 방에서" choices above it are not offered: main refuses them */
  max: ExtLevel
  /** null = the program has no such choice (Unity) */
  files: ExtFilesView | null
  /** goes up with every view main makes (this app start): an answer or event with a lower one than what is shown is an older one */
  rev: number
  /** the room's work folder this was made for: not for a room that has another one by now */
  cwd: string
  /** the room's switch (ext_rooms); applies from a message sent after the run that goes on. false = "안 쓰기" */
  on: boolean
  /** which of "이 방에서" is marked. 'ask' = never more than 매번 승인 (chosen, or a new room that did not take 'auto' over): shown as
   *  'project' unless project.ai[the room's AI] is 'auto'. 'unknown' = stored by a newer app, nothing is allowed: mark none, any choice settles it */
  level: 'project' | 'ask' | 'read' | 'unknown'
  /** why `access` is not higher */
  why: ExtWhy
  /** "지금 실제 권한" as one ready Korean line (level and reason) */
  accessText: string
  /** what the run that is going on may still do, when that is less than `access` (lowered at its start or since; what was raised
   *  counts for messages sent after that run: one sent into it keeps the old permission). null = no such run */
  runAccess: ExtLevel | null
  /** [모든 방 멈춤] is on: the button is [다시 쓰기] then. The rooms' own switches stay as they are */
  paused: boolean
  /** null = no Unity project here, or a room that cannot use it at all (`cannot`) */
  project: ExtProjectView | null
  /** [이 방의 Unity 연결 차단]: refuses at once, also in the current run. Kept until the user lifts it. */
  blocked: boolean
  /** null = the switch may be turned on */
  cannot: { reason: ExtBlockReason; text: string } | null
  /** what the room may really do now (from a message sent after the run that goes on): for the chip "일부 자동" / "매번 승인" / "보기만" / "차단됨" */
  access: ExtLevel
  link: ExtLinkState
  /** plain-Korean cause and what to do ('' = none) */
  problem: string
  /** real project folder (Blender: the room's work folder; '' = none). Sent back as `target` by what is set for this room or project, so that a click never lands in
   *  another project when the room's folder was changed meanwhile */
  target: string
  /** name of the room whose run is changing this project now ('' = nobody, or this room) */
  lockedBy: string
  /** a helper (수정 맡기기) edits files in or around this project, so nothing can be changed: one ready Korean line for the place of
   *  `lockedBy` ('' = none) */
  helperBusy: string
}

/** One line of "최근 기록": 시각 · 방 · AI · 한 일 · 결과. What was sent and what came back is never stored. */
export interface ExtCallView {
  id: number
  /** epoch ms */
  at: number
  room: string
  /** the room the window belongs to */
  here: boolean
  /** 'Claude' | 'Codex' */
  ai: string
  /** plain-Korean name of the tool */
  what: string
  /** name of the file it was about ('' = none, Unity) */
  file: string
  change: boolean
  /** "묻지 않음": this change was sent without a card (일부 자동 허용). Never for looking */
  auto: boolean
  /** ok 됐어요 · fail 실패 · refused 거절(실행하지 않음) · unsure 확인 필요 */
  result: 'ok' | 'fail' | 'refused' | 'unsure'
  /** plain-Korean reason ('' = none needed) */
  reason: string
}

export interface ExtTestResult {
  ok: boolean
  /** number of tools this room would get */
  tools: number
  /** plain-Korean result: what is connected, or the cause and what to do */
  text: string
}

/** kind 'external' approval card (CcPermissionRequest.ext). Values are fixed when the card is made. */
export interface ExtCardInfo {
  serverId: ExtServerId
  /** 'Unity' */
  program: string
  /** 'Claude' | 'Codex' */
  ai: string
  /** the room whose AI asks */
  roomName: string
  /** project name and folder */
  project: string
  target: string
  /** scene the change goes to ('' = unknown) */
  scene: string
  /** plain-Korean tool label, e.g. "기본 물체 만들기" */
  action: string
  /** the values in plain Korean, in order */
  values: { label: string; value: string }[]
  /** "묻는 이유": one ready Korean line, only when a change that went without a card before needs one now (30 used up, or a change
   *  whose result is not known) */
  why?: string
}

// ---------- picked menus ("AI 가 실행을 요청할 수 있는 메뉴", docs/plans/2026-12-26-unity-custom-menu.md) ----------
// They belong to the PROJECT: every room of it on this PC has the same ones. Picking one only lets an AI ask for it: each run
// still shows its card. How the screen uses this:
//  - unfolding the line = one cc:extMenus (it may take some seconds: Unity is asked and the scripts are read). Never polled.
//  - a check box = cc:extMenuPick with the `list` of the view on the screen; then show the `view` of the answer, whatever
//    `ok` is. While one is on its way the other boxes should wait (each answer carries a new `list`).
//  - how many are picked (the folded line) = menus.filter((m) => m.picked && m.state === 'ok').length, known once unfolded

/** Why the list looks as it does. The four cases must be told apart on the screen; `text` says cause and what to do. */
export type ExtMenusStatus =
  /** read just now. menus may be empty: that is "지금 고를 수 있는 메뉴가 없어요 …" (the screen's own words), no error */
  | 'ready'
  /** read just now, but what this room may do is not 매번 승인 (`text` says why): boxes that are on may be switched off, none on */
  | 'read-only'
  /** this room is blocked, all rooms are paused, or its AI has no access (`text` says which): Unity was not asked. Only what is
   *  picked is listed, it may be switched off */
  | 'blocked'
  /** Unity is not open: only what is picked is listed, it may be switched off ("새로 고르려면 Unity 를 열어 주세요") */
  | 'closed'
  /** Unity or the scripts could not be read now (compiling, a menu is running or a window is open, no package, too many scripts …): as 'closed',
   *  never to be shown as "no menus" */
  | 'unread'

export interface ExtMenuRow {
  /** as Unity lists it, e.g. "Tools/나무 심기". Unique in a view */
  path: string
  /** the script it is written in ("Assets/Editor/Trees.cs"); for 'missing' the one it was picked with */
  file: string
  /** it is on the list of the project. The box is on only when state is 'ok' too */
  picked: boolean
  /**
   * ok      = not picked: may be picked · picked: an AI may ask for it
   * changed = picked, but its script is another one since: stopped. Box off, "코드가 바뀌어 멈췄어요. 다시 고르면 허용돼요";
   *           on = picked with the new code (status 'ready' only). To take it off the list entirely: on: false
   * missing = picked, but not found any more (renamed, its path is written once more somewhere, not plain any more): stopped. Can only be taken off
   * unknown = picked, but its script could not be read now: an AI cannot use it either until it can. Can only be taken off
   */
  state: 'ok' | 'changed' | 'missing' | 'unknown'
}

export interface ExtMenusView {
  status: ExtMenusStatus
  /** plain-Korean cause and what to do ('' for ready) */
  text: string
  /** names this very view for cc:extMenuPick (opaque, good for the last few views of this app start) */
  list: string
  /** sorted by path; picked ones are always all in it */
  menus: ExtMenuRow[]
  /** how many a project may have */
  max: number
  /** how many more there are that are not in `menus` (0 = all are) */
  more: number
  /** Unity has these and their code was found, but the same path is written once more, so they cannot be picked: the first few,
   *  with the scripts it is written in (one = twice in that one). Only for ready / read-only.
   *  Both already in 「」, with characters nobody sees written as their code: only to be shown */
  twice: { path: string; files: string[] }[]
  /** how many more of those */
  twiceMore: number
}

export interface ExtMenuPickResult {
  /** false = nothing was changed, `text` says why (e.g. the code is another one than the list on the screen stood for) */
  ok: boolean
  text: string
  /** the list as it is now: replaces the one on the screen */
  view: ExtMenusView
}
export interface ExtMenuAllResult {
  /** false = nothing was changed, `text` says why */
  ok: boolean
  /** what was done, in one plain-Korean line, also when ok */
  text: string
  /** some were left out: `text` says how many and why */
  part: boolean
  view: ExtMenusView
}

// ---------- [도구] → 외부 도구 ----------

/** One line per program: mark, name, one line, [관리]. */
export interface ExtListRow {
  serverId: ExtServerId
  /** 'Unity' | 'Blender' */
  name: string
  /** on = this room uses it and nothing is in the way · off = not used here · problem = switched on, but it cannot be used now */
  mark: 'on' | 'off' | 'problem'
  /** ready Korean line ("이 방: 매번 승인 · SkyVillage", "추가 기능을 설치해야 해요") */
  text: string
  /** the same as cc:extState: also for the chip and the window */
  view: ExtRoomView
}

// ---------- Blender: 연결 준비 ----------

/**
 * none Blender 없음 · old 버전 낮음 · addon 추가 기능 없음 · addonOld 추가 기능이 옛것 · closed 준비됨, Blender 꺼짐 · ready 준비됨.
 * Whether a Blender is connected is told by `connected`: after 'ready' the person copies the number in Blender's side panel
 * "AI Hub" and pastes it here (cc:blenderConnect).
 */
export type BlenderSetupState = 'none' | 'old' | 'addon' | 'addonOld' | 'closed' | 'ready'
export interface BlenderSetupView {
  state: BlenderSetupState
  /** '5.3' ('' = not known) */
  version: string
  /** ready Korean line: what it is and what to do */
  text: string
  /** the connected Blenders, for [연결 끊기]. id is opaque. text = '' or what is wrong with it */
  connected: { id: string; name: string; program: string; text: string; edit: BlenderEdit }[]
}
/** What was done, in one ready Korean line, and how things are now. */
export interface BlenderDone {
  ok: boolean
  text: string
  setup: BlenderSetupView
}
/** Answer to [바꾸기 준비]. digits = the six digits to compare with those in Blender ('' = it did not work, `text` says why). They come
 *  only here and are nowhere else: keep them only as long as they are shown. */
export interface BlenderEditAnswer extends BlenderDone {
  digits: string
}
/** page = the official download page (a fixed address) */
export type BlenderOpen = 'page'
export const BLENDER_OPENS: BlenderOpen[] = ['page']

export interface ExtInvoke {
  /** every program for this room, always in the same order */
  'cc:extList': { req: { roomId: string }; res: ExtListRow[] }
  /** "쓸 파일": file = ExtFileRow.id, target = view.target. What waits for the file before is taken back. Blender only */
  'cc:extPickFile': { req: { roomId: string; serverId: ExtServerId; target: string; file: string }; res: ExtRoomView }
  /** the state of this PC, not of a room. Asked when the window opens, by [다시 확인], and on cc:blenderChanged. Never polled */
  'cc:blenderSetup': { req: void; res: BlenderSetupView }
  /** [설치하기] / [새로 맞추기]. The window has asked first. Refused while a Blender is open */
  'cc:blenderInstall': { req: void; res: BlenderDone }
  /** The number copied in Blender, as it was pasted (spaces and case do not count). Good once, for 2 minutes. Empty the field as soon as
   *  it is sent, whatever the answer is, and never keep or show it elsewhere */
  'cc:blenderConnect': { req: { code: string }; res: BlenderDone }
  'cc:blenderDisconnect': { req: { id: string }; res: BlenderDone }
  /** Changing is opened for one connection (id = BlenderSetupView.connected[].id), once per connection. The person compares the digits
   *  and presses [숫자가 같아요] on both sides within 60 seconds. When it fails, is cancelled or takes longer, the whole connection
   *  ends and a new number is needed. How it goes on is `edit`, told by cc:blenderChanged */
  'cc:blenderEditStart': { req: { id: string }; res: BlenderEditAnswer }
  'cc:blenderEditConfirm': { req: { id: string }; res: BlenderDone }
  'cc:blenderEditCancel': { req: { id: string }; res: BlenderDone }
  'cc:blenderOpen': { req: { what: BlenderOpen }; res: { ok: boolean; text: string } }
  /** reads the list (runs nothing in the program) */
  'cc:extMenus': { req: { roomId: string; serverId: ExtServerId }; res: ExtMenusView }
  /** on: true = pick, only from a view with status 'ready'. on: false = take off the list: whatever the status is, and takes back
   *  every open card for it (ok false: the list was of another project, or too old). path / list as they came in the view; main reads code and list again and trusts neither */
  'cc:extMenuPick': { req: { roomId: string; serverId: ExtServerId; path: string; on: boolean; list: string }; res: ExtMenuPickResult }
  /** on: true = pick every menu that this list showed as not picked (ready only; stopped ones stay as they are; up to `max`).
   *  on: false = take every picked one of the project off, whatever the status is, as cc:extMenuPick does */
  'cc:extMenuPickAll': { req: { roomId: string; serverId: ExtServerId; on: boolean; list: string }; res: ExtMenuAllResult }
  'cc:extState': { req: { roomId: string; serverId: ExtServerId }; res: ExtRoomView }
  // Everything that sets something: lowering counts at once, also in a run that is going on (its open cards are taken back; a
  // change that was already sent to Unity stays), raising from a message sent after that run. The answer is the room's new view; every other
  // room it concerns gets cc:extChanged. When it cannot be done the call fails with a Korean sentence.
  /** "이 방에서" 안 쓰기 / 보기만 / 매번 승인 / 프로젝트 설정대로. While `cannot` is set a room that is off stays off (the view says why).
   *  target = view.target, also when it is '' */
  'cc:extSetRoom': { req: { roomId: string; serverId: ExtServerId; target: string; use: ExtRoomUse }; res: ExtRoomView }
  /** "이 프로젝트의 AI별 권한". target = view.target */
  'cc:extSetAi': { req: { roomId: string; serverId: ExtServerId; target: string; ai: ExtAi; level: ExtLevel }; res: ExtRoomView }
  /** "새 방에도 켜기". Rooms that are there already are not touched. target = view.target */
  'cc:extSetNewRooms': { req: { roomId: string; serverId: ExtServerId; target: string; on: boolean }; res: ExtRoomView }
  /** "일부 자동 허용도 새 방에 넘기기". on: true only while project.autoNewRooms is not null. target = view.target */
  'cc:extSetAutoNewRooms': { req: { roomId: string; serverId: ExtServerId; target: string; on: boolean }; res: ExtRoomView }
  /** [모든 방 멈춤] / [다시 쓰기]: every room of every project. roomId = the room the window belongs to. No target: this and
   *  cc:extSetBlocked always work */
  'cc:extSetPaused': { req: { roomId: string; serverId: ExtServerId; paused: boolean }; res: ExtRoomView }
  /** the last 20 calls in this room's project, newest first (show 5, [더 보기] all). Read when unfolded; it is not pushed */
  'cc:extCalls': { req: { roomId: string; serverId: ExtServerId }; res: ExtCallView[] }
  'cc:extSetBlocked': { req: { roomId: string; serverId: ExtServerId; blocked: boolean }; res: ExtRoomView }
  /** connects and reads the state once (changes nothing in the program). Blender: the picked file and how many objects it has */
  'cc:extTest': { req: { roomId: string; serverId: ExtServerId }; res: ExtTestResult }
}

export interface ExtEvents {
  /** something in the view of this room changed (its own settings, those of its project, the pause, link or lock). Sent for every
   *  room it concerns, one event each */
  'cc:extChanged': { roomId: string; view: ExtRoomView }
  /** a Blender connected, went away or has another file open: an open window asks cc:blenderSetup (and, for a room that is not switched
   *  on, cc:extState) again */
  'cc:blenderChanged': null
}
