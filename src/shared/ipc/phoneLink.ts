// [phoneLink] Settings > 알림·휴대폰 > "폰에서 방 쓰기" (src/main/phoneLink). The phone itself never uses these: see ../phoneApi.ts.

export interface PhoneDevice {
  id: string
  name: string
  createdAt: number
  /** 0 = not used yet */
  lastUsedAt: number
  /** the key may be copied to other devices of the same account */
  synced: boolean
}

export interface PhoneLinkStatus {
  /** false = this build does not have it (team installer): the settings show nothing */
  available: boolean
  /** off = the default. opening = being connected. failed = wanted, but not open (why) */
  state: 'off' | 'opening' | 'open' | 'failed'
  /** one line for the user */
  why?: string
  /** https://… while open */
  address: string
  devices: PhoneDevice[]
  /** "허락 없이 바꾸는 방도 폰에서 쓰기" */
  unasked: boolean
  /** the living register number ends then; 0 = there is none (used, given up after wrong tries, or over) */
  codeUntil: number
}

/** What [연결하기] would do; shown before the user agrees. */
export type PhoneLinkPlan = { ok: true; address: string; account: string } | { ok: false; error: string }
export type PhoneLinkDone = { ok: true } | { ok: false; error: string }

export interface PhoneLinkInvoke {
  'activity:phoneLinkStatus': { req: void; res: PhoneLinkStatus }
  /** changes nothing */
  'activity:phoneLinkLook': { req: void; res: PhoneLinkPlan }
  /** only when address and account are still what was shown */
  'activity:phoneLinkOn': { req: { address: string; account: string }; res: PhoneLinkDone }
  'activity:phoneLinkOff': { req: void; res: PhoneLinkDone }
  /** a new number: 5 minutes, one use; an earlier one stops working */
  'activity:phoneLinkCode': { req: void; res: { ok: true; code: string; until: number } | { ok: false; error: string } }
  'activity:phoneLinkKick': { req: { id: string }; res: PhoneLinkDone }
  'activity:phoneLinkUnasked': { req: { on: boolean }; res: PhoneLinkDone }
}

export interface PhoneLinkEvents {
  'activity:phoneLinkChanged': PhoneLinkStatus
}
