// [cc/ext] 외부 도구 연동 (docs/plans/2026-12-25-external-tools.md). Channels start with cc: (preload allows only known
// areas). The renderer sends ids and switches only; folder, project, permission and commands are decided in main
// (src/main/extTools/).

/** built-in external programs. Stage 1: unity only. */
export type ExtServerId = 'unity'
export const EXT_SERVER_IDS: ExtServerId[] = ['unity']

/** off = nobody uses it now (it starts when an AI needs it); that is not an error */
export type ExtLinkState = 'off' | 'connecting' | 'connected' | 'reconnecting' | 'failed'

/** why the switch cannot be turned on / tools are refused now */
export type ExtBlockReason =
  /** not a Unity project folder */
  | 'no-project'
  /** the program or its package is not ready (steps ① ② of the Unity window) */
  | 'not-ready'
  /** this engine cannot use external tools yet (Antigravity) */
  | 'engine'
  /** a directly registered server for the same program cannot be turned off for our runs */
  | 'direct-server'

export interface ExtRoomView {
  serverId: ExtServerId
  /** the room's switch (ext_rooms); applies from the next message */
  on: boolean
  /** [이 방의 Unity 연결 차단]: refuses at once, also in the current run. Kept until the user lifts it. */
  blocked: boolean
  /** null = the switch may be turned on */
  cannot: { reason: ExtBlockReason; text: string } | null
  /** what the room may do now: read = 보기만, ask = 보기는 바로·바꾸기는 매번 승인 */
  access: 'none' | 'read' | 'ask'
  link: ExtLinkState
  /** plain-Korean cause and what to do ('' = none) */
  problem: string
  /** real project folder ('' = unknown) */
  target: string
  /** name of the room whose run is changing this project now ('' = nobody, or this room) */
  lockedBy: string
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
  /** read just now, but this room only reads ('읽기만', or it is planning): boxes that are on may be switched off, none on */
  | 'read-only'
  /** the person blocked Unity in this room: Unity was not asked. Only what is picked is listed, it may be switched off */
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
  /** plain-Korean cause and what to do ('' for ready). Not needed for blocked / read-only: the screen has its own words */
  text: string
  /** names this very view for cc:extMenuPick (opaque, good for the last few views of this app start) */
  list: string
  /** sorted by path; picked ones are always all in it */
  menus: ExtMenuRow[]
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

export interface ExtInvoke {
  /** reads the list (runs nothing in the program) */
  'cc:extMenus': { req: { roomId: string; serverId: ExtServerId }; res: ExtMenusView }
  /** on: true = pick, only from a view with status 'ready'. on: false = take off the list: always possible, and takes back
   *  every open card for it. path / list as they came in the view; main reads code and list again and trusts neither */
  'cc:extMenuPick': { req: { roomId: string; serverId: ExtServerId; path: string; on: boolean; list: string }; res: ExtMenuPickResult }
  'cc:extState': { req: { roomId: string; serverId: ExtServerId }; res: ExtRoomView }
  'cc:extSetOn': { req: { roomId: string; serverId: ExtServerId; on: boolean }; res: ExtRoomView }
  'cc:extSetBlocked': { req: { roomId: string; serverId: ExtServerId; blocked: boolean }; res: ExtRoomView }
  /** connects and reads the state once (changes nothing in the program) */
  'cc:extTest': { req: { roomId: string; serverId: ExtServerId }; res: ExtTestResult }
}

export interface ExtEvents {
  /** switch, block, link or lock of a room changed */
  'cc:extChanged': { roomId: string; view: ExtRoomView }
}
