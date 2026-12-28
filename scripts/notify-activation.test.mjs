// 알림 센터에서 승인 알림의 단추를 눌렀을 때: 그 승인만 처리되는지 (가짜 electron 으로 src/main/activity/notify.ts 를 그대로 돌려요)
// 실행: node scripts/notify-activation.test.mjs
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

// 신호 글자 모양은 Electron 45 가 실제로 만든 알림 XML 에서 본 것: 단추에는 tag(= 알림 id)가 있고, 본문 누르기에는 아무것도 없음
const button = (action, id) => ({ type: 'action', actionIndex: action, arguments: `type=action&action=${action}&tag=${id}` })
const body = { type: 'click', arguments: '' }

const shown = []
let activate
globalThis.__electron = {
  app: { getPath: () => 'Z:/none' },
  Notification: class {
    static isSupported = () => true
    static handleActivation = (cb) => (activate = cb)
    constructor(o) {
      this.o = o
      this.on = () => this
      this.show = () => shown.push(o)
      this.close = () => {}
    }
  }
}
Object.defineProperty(process, 'platform', { value: 'win32' })
const FAKE = {
  electron: 'export const { app, Notification } = globalThis.__electron',
  asset: 'export default ""'
}
registerHooks({
  resolve: (id, context, next) => {
    const src = id === 'electron' ? FAKE.electron : id.endsWith('?asset') ? FAKE.asset : null
    return src ? { url: `data:text/javascript,${encodeURIComponent(src)}`, shortCircuit: true } : next(id, context)
  }
})
const n = await import('../src/main/activity/notify.ts')

const log = []
n.initToastActivation(() => log.push('fallback'), (r) => log.push(`room:${r}`))
const ask = (id) =>
  n.notifyApproval({
    requestId: id,
    roomName: 'r',
    toolName: 'Write',
    summary: 's',
    // like the app: an answered request is closed at once
    onDecision: (d) => (log.push(`${id}:${d}`), n.closeApproval(id)),
    onClick: () => log.push(`${id}:click`)
  })
const take = () => log.splice(0)
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const OLD = '33333333-3333-4333-8333-333333333333'

ask(A)
ask(B)
assert.deepEqual(shown.map((o) => o.id), [A, B], '알림 번호 = 승인 번호')

activate(button(0, OLD))
await wait(500)
assert.deepEqual(take(), ['fallback'], '모르는(지난) 알림의 [허용]은 아무것도 허용하지 않고 앱만 열어요')

activate(button(1, B))
activate(button(0, A))
assert.deepEqual(take(), [`${B}:deny`, `${A}:allow`], '곧바로 이어 누른 두 알림이 각각 자기 승인에 가요')

activate(button(0, A))
await wait(500)
assert.deepEqual(take(), [], '같은 누름이 두 번 와도 한 번만')

await wait(1500)
ask(A)
activate(body)
await wait(500)
assert.deepEqual(take(), ['fallback'], '본문 누르기는 번호가 없어 기다리는 곳으로 보내요(허용은 안 함)')
console.log('notify-activation: ok')
