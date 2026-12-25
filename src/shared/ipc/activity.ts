// [activity] "AI가 일하는 중" awareness: per-target state, mini status window, alerts, sounds.

export type ActivityState = 'idle' | 'working' | 'done' | 'approval'

export interface ActivityApproval {
  requestId: string
  toolName: string
  /** tool cards only; '' for question / plan cards (their content never leaves the room's chat) */
  summary: string
  /** absent / 'tool' = a tool approval (허용 / 거절 buttons). 'question' / 'plan' / 'external' = the AI waits for an answer
   *  that can only be given on the card in the room: no buttons anywhere else, the notice only leads to the room. */
  kind?: 'tool' | 'question' | 'plan' | 'external'
}

/**
 * One thing that can be working: a web tab (key = serviceId), a Claude Code room (key = claude-code:<roomId>)
 * or a Codex room (key = codex:<roomId>).
 */
export interface ActivityTarget {
  key: string
  serviceId: string
  roomId?: string
  label: string
  state: ActivityState
  /** ms timestamp when this state started */
  since: number
  approval?: ActivityApproval
  /** working but no new movement for a long time (state stays 'working'); cleared as soon as movement resumes */
  stalled?: boolean
  /** state is 'done' but the run ended with an error (shown as "오류로 멈춤") */
  failed?: boolean
}

export interface ActivitySnapshot {
  /** non-idle targets only */
  targets: ActivityTarget[]
  /** services whose aggregate state is 'done' and at least one done target of it failed (tab badge colour) */
  failedServices?: string[]
  /** per-service aggregate for tab badges: approval > working > done > idle (absent = idle) */
  services: Record<string, ActivityState>
}

export type SoundEvent = 'done' | 'approval'
export const SOUND_EVENTS: SoundEvent[] = ['done', 'approval']

export type BuiltinSound = 'chime' | 'ding' | 'pop' | 'double' | 'none'
export const BUILTIN_SOUNDS: BuiltinSound[] = ['chime', 'ding', 'pop', 'double', 'none']

export interface SoundChoice {
  builtin: BuiltinSound
  /** file name inside %APPDATA%\ai-hub\sounds\ ('' = use builtin) */
  file: string
}

/** settings.json alerts.phone: push to a phone through ntfy (only status words + optional room name leave the PC) */
export interface PhoneAlertsSettings {
  enabled: boolean
  /** https only */
  server: string
  /** acts as the password: long random name */
  topic: string
  onDone: boolean
  onApproval: boolean
  onError: boolean
  /** "오래 멈춘 듯해요" push */
  onStall: boolean
  includeRoomName: boolean
  onlyWhenAway: boolean
  /** "away" = no keyboard/mouse input for this many seconds (or app window not focused) */
  idleSeconds: number
  /** same room + same event within this many seconds is sent once */
  dedupeSeconds: number
  dailyLimit: number
  /** internal counter (not editable through the settings screen) */
  sentToday: { date: string; count: number }
}

export type PhoneAlertsPatch = Partial<Omit<PhoneAlertsSettings, 'sentToday'>>
/** question / plan / external = such a card is waiting (sent under the same switch as 'approval') */
export type PhoneEvent = 'done' | 'approval' | 'error' | 'stall' | 'question' | 'plan' | 'external'
export interface PhoneTestResult {
  ok: boolean
  /** easy Korean reason when !ok */
  error?: string
}

/** settings.json alerts.quiet: "조용한 시간". Inside it no sound plays, toasts are silent and phone pushes are held
 *  back; when it ends ONE phone push tells how many were held. Times are local "HH:MM"; start > end spans midnight. */
export interface QuietSettings {
  enabled: boolean
  start: string
  end: string
}

/** settings.json "alerts" */
export interface AlertsSettings {
  phone: PhoneAlertsSettings
  quiet: QuietSettings
  miniWindow: boolean
  notifyDone: boolean
  notifyApproval: boolean
  taskbar: boolean
  /** long-silence notice for working rooms */
  stall: { enabled: boolean; minutes: number }
  sound: { enabled: boolean; volume: number; done: SoundChoice; approval: SoundChoice }
  /** mini window top-left; null = bottom-right of the primary screen */
  miniPos: { x: number; y: number } | null
}

/** What the app renderer currently shows (main adds its own window-focus check). */
export interface ActivitySeen {
  /** serviceIds shown in visible panes */
  services: string[]
  /** Claude Code rooms open in a visible pane */
  ccRooms: string[]
}

export type AlertsPatch = Partial<Omit<AlertsSettings, 'sound' | 'miniPos' | 'phone' | 'stall' | 'quiet'>> & {
  stall?: Partial<AlertsSettings['stall']>
  quiet?: Partial<QuietSettings>
  phone?: PhoneAlertsPatch
  sound?: Partial<Pick<AlertsSettings['sound'], 'enabled' | 'volume'>> & {
    done?: { builtin?: BuiltinSound }
    approval?: { builtin?: BuiltinSound }
  }
}

export interface ActivityInvoke {
  'activity:get': { req: void; res: ActivitySnapshot }
  'activity:seen': { req: ActivitySeen; res: void }
  /** Answer a Claude Code permission request from outside the room (mini window) */
  'activity:approve': { req: { roomId: string; requestId: string; decision: 'allow' | 'deny' }; res: void }
  /** Show the main window at that target (mini window row click) */
  'activity:jump': { req: { key: string }; res: void }
  /** Same as the global "나를 기다리는 곳으로" shortcut */
  'activity:jumpNext': { req: void; res: void }
  'activity:getAlerts': { req: void; res: AlertsSettings }
  'activity:setAlerts': { req: AlertsPatch; res: AlertsSettings }
  /** Preview: plays even when sounds are turned off */
  'activity:testSound': { req: { event: SoundEvent }; res: void }
  /** Pick a .wav/.mp3/.ogg; copied into the sounds folder. null = cancelled */
  'activity:pickSound': { req: { event: SoundEvent }; res: { alerts: AlertsSettings; error?: string } | null }
  'activity:resetSound': { req: { event: SoundEvent }; res: AlertsSettings }
  /** data: URL of the custom sound file for that event (null = none / unreadable) */
  'activity:soundData': { req: { event: SoundEvent }; res: string | null }
  /** Replace the topic with a new random one (saved in settings) */
  'activity:phoneNewTopic': { req: void; res: AlertsSettings }
  /** Send a test push using the SAVED settings only (no address is taken from the renderer) */
  'activity:phoneTest': { req: void; res: PhoneTestResult }
  /** Mini window reports its content height (px) */
  'activity:miniResize': { req: { height: number }; res: void }
  /** Mini window × : hide until something new happens */
  'activity:miniDismiss': { req: void; res: void }
}

export interface ActivityEvents {
  'activity:update': ActivitySnapshot
  /** Main -> app renderer: play a sound. test = preview (ignores the on/off switch) */
  'activity:sound': { event: SoundEvent; test?: boolean }
  /** Main -> app renderer: select this tab (and Claude Code room) */
  'activity:focus': { serviceId: string; roomId?: string }
}
