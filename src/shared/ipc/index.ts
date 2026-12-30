// [shell] Re-exports every area's channels and builds the combined typed maps.
// To add a channel: edit only your area file (shell/views/usage/custom/api/cc.ts) and
// add an entry to its *Invoke or *Events interface. Nothing here needs to change.
import type { ShellInvoke, ShellEvents } from './shell'
import type { ViewsInvoke, ViewsEvents } from './views'
import type { UsageInvoke, UsageEvents } from './usage'
import type { CustomInvoke, CustomEvents } from './custom'
import type { ApiInvoke, ApiEvents } from './api'
import type { CcInvoke, CcEvents } from './cc'
import type { ActivityInvoke, ActivityEvents } from './activity'
import type { TerminalInvoke, TerminalEvents } from './terminal'
import type { TeamInvoke, TeamEvents } from './team'
import type { QuickInvoke, QuickEvents } from './quick'
import type { UpdateInvoke, UpdateEvents } from './update'
import type { HealthInvoke } from './health'
import type { CcExtrasInvoke } from './ccExtras'
import type { ToolUpdInvoke, ToolUpdEvents } from './toolUpdate'
import type { WorkroomInvoke } from './workroom'
import type { ExtInvoke, ExtEvents } from './ext'
import type { PhoneLinkInvoke, PhoneLinkEvents } from './phoneLink'

export * from './shell'
export * from './views'
export * from './usage'
export * from './custom'
export * from './api'
export * from './cc'
export * from './activity'
export * from './terminal'
export * from './team'
export * from './quick'
export * from './update'
export * from './health'
export * from './ccExtras'
export * from './toolUpdate'
export * from './workroom'
export * from './ext'
export * from './phoneLink'

/** renderer -> main request/response channels: { channel: { req, res } } */
export type InvokeMap = ShellInvoke & ViewsInvoke & UsageInvoke & CustomInvoke & ApiInvoke & CcInvoke & ActivityInvoke & TerminalInvoke & TeamInvoke & QuickInvoke & UpdateInvoke & HealthInvoke & CcExtrasInvoke & ToolUpdInvoke & WorkroomInvoke & ExtInvoke & PhoneLinkInvoke
export type InvokeChannel = keyof InvokeMap
export type InvokeReq<K extends InvokeChannel> = InvokeMap[K]['req']
export type InvokeRes<K extends InvokeChannel> = InvokeMap[K]['res']

/** main -> renderer notifications: { channel: payload } */
export type EventMap = ShellEvents & ViewsEvents & UsageEvents & CustomEvents & ApiEvents & CcEvents & ActivityEvents & TerminalEvents & TeamEvents & QuickEvents & UpdateEvents & ToolUpdEvents & ExtEvents & PhoneLinkEvents
export type EventChannel = keyof EventMap

/** Only these prefixes may cross the app preload bridge. */
export const IPC_AREA_PATTERN = /^(shell|views|usage|custom|api|cc|activity|terminal|quick|update):[A-Za-z0-9-]+$/
