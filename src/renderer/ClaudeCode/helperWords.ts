// [cc] 도우미 설정 화면 글 (RoomOptions · CommonSettings · Mcp · Templates). The words live in
// config/subagents.default.json "text" (subagents.json "text" over it, merged in main and sent with cc:subagentStatus).
// The default file is read here too so a line shows before main answered (or when it could not).
import subagentDefaults from '../../../config/subagents.default.json'
import { ENGINE_NAME } from './labels'
import type { CcHelper } from '../../shared/ipc'

const DEFAULTS = (subagentDefaults as { text?: Record<string, string> }).text ?? {}

/** main's words over the defaults; a key nobody has becomes '' (never the key itself) */
export function helperWords(text?: Record<string, string>): (key: string) => string {
  return (key) => text?.[key] || DEFAULTS[key] || ''
}

/** the name a helper chip shows */
export const helperName = (h: CcHelper): string => ENGINE_NAME[h]
