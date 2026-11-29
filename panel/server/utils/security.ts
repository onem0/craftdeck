// Network-level and request-level protection.
//  - IP allowlist (CIDR) – second line of defence besides the bind addresses
//  - Host header check against DNS rebinding (a website must not talk to the panel through a hostname it controls)
//  - Authentication: API token (CLI) or, if a password is enabled, a session cookie
//  - CSRF: browser requests that change something must carry the x-craftdeck-csrf header matching the cookie
//    (double submit). Cross-site pages cannot read the cookie or send custom headers without CORS.
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { H3Event } from 'h3'

function ipv4ToBig (ip: string): bigint {
  return ip.split('.').reduce((a, p) => (a << 8n) + BigInt(Number(p)), 0n)
}

function ipv6ToBig (ip: string): bigint {
  let s = ip.split('%')[0]!
  if (s.includes('.')) { // embedded IPv4
    const idx = s.lastIndexOf(':')
    const v4 = ipv4ToBig(s.slice(idx + 1))
    s = s.slice(0, idx + 1) + ((v4 >> 16n) & 0xffffn).toString(16) + ':' + (v4 & 0xffffn).toString(16)
  }
  const [head, tail] = s.split('::') as [string, string | undefined]
  const h = head ? head.split(':') : []
  const t = tail !== undefined ? (tail ? tail.split(':') : []) : []
  const parts = tail !== undefined ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h
  return parts.reduce((a, p) => (a << 16n) + BigInt(parseInt(p || '0', 16)), 0n)
}

/** Normalises "::ffff:1.2.3.4" to "1.2.3.4". */
export function normaliseIp (ip: string): string {
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)
  return m ? m[1]! : ip
}

export function ipInCidr (ipRaw: string, cidr: string): boolean {
  const ip = normaliseIp(ipRaw)
  const [net, bitsStr] = cidr.split('/') as [string, string | undefined]
  const v = isIP(ip)
  if (v === 0 || isIP(net) !== v) return false
  const total = v === 4 ? 32 : 128
  const bits = bitsStr === undefined ? total : Number(bitsStr)
  const a = v === 4 ? ipv4ToBig(ip) : ipv6ToBig(ip)
  const b = v === 4 ? ipv4ToBig(net) : ipv6ToBig(net)
  const shift = BigInt(total - bits)
  return (a >> shift) === (b >> shift)
}

export function ipAllowed (ip: string): boolean {
  return getConfig().panel.allowlist.some(c => ipInCidr(ip, c))
}

/** Resolves bind entries (IP or interface name) to IP addresses. */
export function resolveBind (entries: string[]): string[] {
  const ifs = networkInterfaces()
  const out: string[] = []
  for (const e of entries) {
    if (isIP(e)) { out.push(e); continue }
    for (const a of ifs[e] || []) if (a.family === 'IPv4') out.push(a.address)
  }
  return [...new Set(out)]
}

export function allowedHostnames (): Set<string> {
  const c = getConfig()
  const hosts = new Set<string>(['localhost', '127.0.0.1', '[::1]', ...c.panel.allowedHosts.map(h => h.toLowerCase())])
  for (const ip of resolveBind(c.panel.bind)) hosts.add(ip)
  // all local addresses are fine as Host (direct IP access)
  for (const list of Object.values(networkInterfaces())) for (const a of list || []) hosts.add(a.family === 'IPv6' ? `[${a.address}]` : a.address)
  return hosts
}

export function hostAllowed (hostHeader: string | undefined): boolean {
  if (!hostHeader) return false
  const h = hostHeader.toLowerCase()
  const name = h.startsWith('[') ? h.slice(0, h.indexOf(']') + 1) : h.split(':')[0]!
  return allowedHostnames().has(name)
}

export function safeEqual (a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

// ---------------------------------------------------------------- sessions

export const SESSION_COOKIE = 'craftdeck_session'
export const CSRF_COOKIE = 'craftdeck_csrf'

export function createSession (ip: string): { id: string; expires: Date } {
  const id = randomBytes(32).toString('base64url')
  const hours = getConfig().panel.auth.sessionHours
  const expires = new Date(Date.now() + hours * 3600_000)
  useDb().prepare('INSERT INTO sessions(id, created, expires, ip) VALUES(?,?,?,?)').run(id, new Date().toISOString(), expires.toISOString(), ip)
  return { id, expires }
}

export function sessionValid (id: string | undefined): boolean {
  if (!id) return false
  const r = useDb().prepare('SELECT expires FROM sessions WHERE id = ?').get(id) as { expires: string } | undefined
  if (!r) return false
  if (new Date(r.expires).getTime() < Date.now()) {
    useDb().prepare('DELETE FROM sessions WHERE id = ?').run(id)
    return false
  }
  return true
}

export function deleteSession (id: string | undefined): void {
  if (id) useDb().prepare('DELETE FROM sessions WHERE id = ?').run(id)
}

export function deleteAllSessions (): void {
  useDb().prepare('DELETE FROM sessions').run()
}

export function ensureCsrfCookie (event: H3Event): string {
  let t = getCookie(event, CSRF_COOKIE)
  if (!t || t.length < 20) {
    t = randomBytes(24).toString('base64url')
    setCookie(event, CSRF_COOKIE, t, { httpOnly: false, sameSite: 'strict', path: '/', maxAge: 60 * 60 * 24 * 365 })
  }
  return t
}

/** Rejects anything that would be sent into a server console as more than one line. */
export function oneLine (s: unknown, max = 1000): string {
  const v = String(s ?? '')
  if (/[\r\n\u0000]/.test(v)) throw createError({ statusCode: 400, statusMessage: 'Line breaks are not allowed' })
  if (v.length > max) throw createError({ statusCode: 400, statusMessage: 'Too long' })
  return v
}
