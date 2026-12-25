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

export interface ExtInvoke {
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
