// [cc/extras] 방 만들기 템플릿 · 결과물 모아보기 · Unity 작업 후 자동 확인 (cc:* channels; main:
// src/main/claudeCode/templates.ts, gallery.ts, unityCheck.ts). The renderer only sends ids / plain values:
// paths are decided in main.
import type { CcCacheWarn, CcCacheWarnAction, CcDelegate, CcEffort, CcEngine, CcHelper, CcModel, CcPermission, CcReviewMode, CcRoom } from './cc'

// ---------- 방 만들기 템플릿 (%APPDATA%\ai-hub\room-templates.json) ----------

/** Settings picked when making a room, saved under a name. Only fields a room really has. */
export interface CcRoomTemplate {
  id: string
  name: string
  engine: CcEngine
  /** work folder ('' = pick each time) */
  cwd: string
  model: CcModel
  modelSlug: string
  effort: CcEffort
  permission: CcPermission
  /** Claude rooms only */
  planFirst: boolean
  concise: boolean
  trimOutput: boolean
  /** Claude + Codex rooms: Unity AI 안내 (applied after the room is made, only in a Unity folder) */
  unityHint: boolean
  /** Claude + Codex rooms: 자동 교차 검토 room setting */
  reviewMode: CcReviewMode
  /** Claude + Codex rooms: 도우미 (never the template's own engine; absent = none) */
  helpers?: CcHelper[]
  /** 'edit' only with permission 'edit' (absent = advice) */
  delegate?: CcDelegate
  /** Claude rooms: AI 잔여량 안내 */
  quotaNote?: boolean
}

export type CcRoomTemplateInput = Omit<CcRoomTemplate, 'id'>

export const CC_TEMPLATE_NAME_MAX = 40
export const CC_TEMPLATES_MAX = 50

export interface CcTemplateList {
  templates: CcRoomTemplate[]
  /** what was ignored while reading the file (missing folder, unknown model …), in plain Korean */
  notes: string[]
  /** the file the user can edit */
  file: string
  /** true = no user file yet: the built-in examples are shown */
  examples: boolean
}

// ---------- 결과물 모아보기 ----------

/** sent = a picture I sent (its small preview kept with the message); gen = a picture the AI drew */
export interface CcGalleryItem {
  messageId: number
  index: number
  kind: 'sent' | 'gen'
}

export interface CcGallerySaveResult {
  ok: boolean
  cancelled?: boolean
  /** folder the pictures went to */
  folder?: string
  saved: number
  /** of saved: small preview copies (sent pictures) */
  small: number
  errors: string[]
}

export const CC_GALLERY_SAVE_MAX = 200

// ---------- Unity 작업 후 자동 확인 ----------

/** Compile error card (role 'system' message, content JSON key "unityCheck"). */
export interface CcUnityCheckInfo {
  count: number
  errors: string[]
  runId: string
  state?: 'applied' | 'dismissed'
}

export interface CcUnityCheckSettings {
  autoCheck: boolean
  /** longest wait for the editor to finish compiling (seconds) */
  maxWaitSec: number
  /** where the user can change it (unity.user.json) */
  optionsFile: string
  /** asked with a roomId: this room is switched off on its own (unity.user.json autoCheckOffRooms) */
  roomOff?: boolean
}

export interface CcExtrasInvoke {
  'cc:templates': { req: void; res: CcTemplateList }
  /** id given = replace that template; else a template with the same name is replaced, or a new one added */
  'cc:templateSave': { req: { id?: string; template: CcRoomTemplateInput }; res: CcTemplateList }
  'cc:templateRename': { req: { id: string; name: string }; res: CcTemplateList }
  'cc:templateDelete': { req: { id: string }; res: CcTemplateList }
  /** main asks for a folder and copies the chosen pictures there */
  'cc:gallerySave': { req: { roomId: string; items: CcGalleryItem[] }; res: CcGallerySaveResult }
  /** [AI 에게 고쳐 달라고 하기]: main builds the message from the stored card and sends it (queued while running) */
  'cc:unityCheckApply': {
    req: { roomId: string; messageId: number }
    res: { ok: boolean; error?: string; how?: 'started' | 'steered' | 'denied' | 'queued' | 'restarting' }
  }
  'cc:unityCheckDismiss': { req: { roomId: string; messageId: number }; res: void }
  /** read; autoCheck given = save it first (unity.user.json) */
  /** autoCheck = all Unity rooms; roomId + roomOn = this room only (roomOn false = this room is skipped) */
  'cc:unityCheckSettings': { req: { autoCheck?: boolean; roomId?: string; roomOn?: boolean } | void; res: CcUnityCheckSettings }
  /** 캐시 만료 전 안내 (src/main/claudeCode/cacheWarn.ts): the room's banner now (null = none) */
  'cc:cacheWarnGet': { req: { roomId: string }; res: CcCacheWarn | null }
  /** a banner button: compact = 정리해 두기, keep = 2시간만 유지, stopKeep = 그만, dismiss = 그냥 두기 */
  'cc:cacheWarnAct': { req: { roomId: string; action: CcCacheWarnAction }; res: { ok: boolean; error?: string } }
  /** 방 설정: 캐시 만료 전 안내 on / off for this room (saved at once) */
  'cc:setCacheWarn': { req: { roomId: string; on: boolean }; res: CcRoom }
}
