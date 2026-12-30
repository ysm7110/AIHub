// [phoneLink] What `tailscale status --json` and `tailscale serve status --json` say, judged without running anything.
// Shapes: ipn/ipnstate/ipnstate.go and ipn/serve.go of tailscale v1.106. Anything unknown counts as "no".
import { isObj } from './core'
import type { SavedLink } from './store'
import { T } from './text'

export type Who = ({ ok: true } & SavedLink) | { ok: false; error: string }

const no = (error: string): Who => ({ ok: false, error })

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Address and account of this PC, only when Serve would work without changing anything in the Tailscale account. */
export function parseWho(v: unknown): Who {
  if (!isObj(v) || typeof v.BackendState !== 'string') return no(T.unread)
  if (v.BackendState === 'NeedsLogin' || v.BackendState === 'NeedsMachineAuth') return no(T.needLogin)
  if (v.BackendState !== 'Running') return no(T.notRunning)
  const self = v.Self
  if (!isObj(self) || typeof self.DNSName !== 'string') return no(T.unread)
  if (Array.isArray(self.Tags) && self.Tags.length) return no(T.tagged)
  if (isObj(v.CurrentTailnet) && v.CurrentTailnet.MagicDNSEnabled === false) return no(T.noDns)
  const host = self.DNSName.replace(/\.$/, '')
  if (!/^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})+\.ts\.net$/.test(host)) return no(self.DNSName ? T.unread : T.noDns)
  const user = isObj(v.User) ? v.User[String(self.UserID)] : undefined
  const account = isObj(user) ? user.LoginName : undefined
  // the header carries plain ASCII as it is; anything else would arrive encoded and never match
  if (typeof account !== 'string' || !/^[\x21-\x7e]{1,320}$/.test(account)) return no(T.unread)
  // without a certificate name `serve` would ask to switch HTTPS on for the whole account: the user does that, not the app
  if (!Array.isArray(v.CertDomains) || !v.CertDomains.includes(host)) return no(T.noCert)
  return { ok: true, host, account }
}

/** beside = 443 is fine, but another HTTPS (or unknown) listener shares the address */
export type Slot = 'free' | 'ours' | 'taken' | 'beside' | 'unread'

const usesPort = (c: Record<string, unknown>, port: string): boolean =>
  (isObj(c.TCP) && Object.hasOwn(c.TCP, port)) ||
  [c.Web, c.AllowFunnel].some((m) => isObj(m) && Object.keys(m).some((k) => k.endsWith(`:${port}`)))

/** Cookies do not look at the port: any other listener of this address that can speak HTTPS would be sent the login. Plain HTTP is not. */
const othersTls = (c: Record<string, unknown>): boolean =>
  isObj(c.TCP) && Object.entries(c.TCP).some(([p, h]) => p !== '443' && !(isObj(h) && h.HTTP === true && !h.HTTPS && !h.TCPForward))

/** Does anything in there still lead to our port? null = cannot tell. Keys (listening ports) do not count, only targets. */
export function leadsTo(v: unknown, port: number): boolean | null {
  if (v !== null && !isObj(v)) return null
  const re = new RegExp(`(^|[^0-9])${port}([^0-9]|$)`)
  const look = (x: unknown): boolean => (typeof x === 'string' ? re.test(x) : typeof x === 'object' && x !== null && Object.values(x).some(look))
  return look(v)
}

/** Who has port 443 of this PC's Tailscale address. ours = exactly one foreground session with only our own forward in it. */
export function slot443(v: unknown, host: string, port: number): Slot {
  if (v === null) return 'free'
  if (!isObj(v)) return 'unread'
  for (const k of ['TCP', 'Web', 'AllowFunnel', 'Foreground']) if (v[k] !== undefined && v[k] !== null && !isObj(v[k])) return 'unread'
  const sessions = isObj(v.Foreground) ? Object.values(v.Foreground) : []
  if (!sessions.every(isObj)) return 'unread'
  if (usesPort(v, '443')) return 'taken'
  const used = sessions.filter((s) => usesPort(s, '443'))
  if (used.length > 1) return 'taken'
  const beside = [v, ...sessions].some(othersTls)
  if (!used.length) return beside ? 'beside' : 'free'
  const s = used[0]
  const web = isObj(s.Web) ? s.Web : {}
  const site = web[`${host}:443`]
  const handlers = isObj(site) && isObj(site.Handlers) ? site.Handlers : {}
  const root = handlers['/']
  const tcp = isObj(s.TCP) ? s.TCP['443'] : undefined
  const ours =
    isObj(tcp) && tcp.HTTPS === true && !tcp.TCPForward &&
    Object.keys(web).length === 1 && Object.keys(handlers).length === 1 &&
    isObj(root) && typeof root.Proxy === 'string' && root.Proxy.replace(/\/$/, '') === `http://127.0.0.1:${port}` &&
    !(isObj(s.AllowFunnel) && Object.keys(s.AllowFunnel).length)
  return !ours ? 'taken' : beside ? 'beside' : 'ours'
}
