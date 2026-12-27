// [cc/ext] What a NEW room takes over of 외부 도구 (pure; docs/plans/2026-12-26-external-tools-stage2.md 4절 + 검토 반영). Called
// only for a room a person makes (./index.ts extInherit); meeting, compare and app-made rooms never come here.
import type { CcEngine } from '../../shared/ipc'
import { TOP, isLower, lower, type ExtAccess } from './gateCore'

/** unsaved = nothing was stored to compare with · unread = the project's own id could not be read now */
export type GuidState = 'same' | 'other' | 'unsaved' | 'unread'
export const guidState = (saved: string, now: string): GuidState => (!now ? 'unread' : !saved ? 'unsaved' : saved === now ? 'same' : 'other')

/** The lowest a run had since it was made, by what kept it there (run.extPast). */
export interface ExtPast {
  /** the room's own: its switch, level and permission, another folder */
  own: ExtAccess
  /** what the project gives this AI */
  ai: ExtAccess
  /** [모든 방 멈춤], and a block (a new room takes it over) */
  shared: ExtAccess
}
/**
 * The most a new room gets from one with this run. What is still in force for the new room by itself takes nothing more away, so
 * that it goes up again together with the others; what is only left in the run (lifted since) and what was the room's own does.
 */
export function heldBack(past: ExtPast, now: ExtPast, sameAi: boolean): ExtAccess {
  const left = (k: 'ai' | 'shared'): ExtAccess => (isLower(past[k], now[k]) ? past[k] : TOP)
  return lower(lower(past.own, now.own), lower(sameAi ? left('ai') : lower(past.ai, now.ai), left('shared')))
}

/** the room it goes on from */
export interface InheritFrom {
  sameAi: boolean
  /** its switch is on, for the project the new room works in */
  on: boolean
  blocked: boolean
  /** ext_rooms.level as stored */
  level: string
  /** what it can really do now, also in the run that goes on. Left out is what holds for the new room by itself (heldBack) */
  cap: ExtAccess
}
export interface InheritAsk {
  target: CcEngine
  /** the new room's folder is a project of the program */
  project: boolean
  /** "새 방에도 켜기" as stored */
  newRooms: boolean
  from: InheritFrom | null
  /** what the new room could do with the level of the same AI's room before (its own permission may be another one) */
  could: ExtAccess
  /** the new room's AI has 일부 자동 허용 in the project, and "일부 자동 허용도 새 방에 넘기기" is off: 매번 승인 at most */
  askOnly: boolean
  guid: () => GuidState
  /** every directly registered connection can be switched off for certain */
  directOff: () => boolean
}
/** low = the room before cannot use it itself now */
export type InheritNo = '' | 'low' | 'other' | 'unread' | 'direct'
export interface Inherited {
  on: boolean
  blocked: boolean
  level: string
  /** why the switch is off although it would have been on ('' = it would not) */
  no: InheritNo
}

/** a room's level for the most it may do. 'auto' is never stored in a room: it is what the project gives */
const levelFor = (cap: ExtAccess): string => (cap === 'auto' ? 'project' : cap === 'ask' ? 'ask' : 'read')

export function inherit(a: InheritAsk): Inherited {
  const f = a.from
  const blocked = !!f?.blocked
  // never more than the room before can do. The same AI keeps its level as it is where that is so anyway
  const top = !f ? 'project' : f.sameAi && !(f.cap !== 'none' && isLower(f.cap, a.could)) ? f.level : levelFor(f.cap)
  const level = top === 'project' && a.askOnly ? 'ask' : top
  // a new room that stays off has nothing to keep
  const off = (no: InheritNo = ''): Inherited => ({ on: false, blocked, level: f ? level : 'project', no })
  const wanted = !f ? a.newRooms : f.on && (f.sameAi || a.newRooms)
  if (!wanted || !a.project || a.target === 'antigravity') return off()
  if (f?.cap === 'none') return off('low')
  const guid = a.guid()
  if (guid === 'other' || guid === 'unread') return off(guid)
  // a room of the same AI may go on from one that was switched on before ids were stored
  if (guid === 'unsaved' && !f?.sameAi) return off('unread')
  // a blocked room does not start anyway while a direct way is open: the switch stays as it was
  if (!blocked && !a.directOff()) return off('direct')
  return { on: true, blocked, level, no: '' }
}
