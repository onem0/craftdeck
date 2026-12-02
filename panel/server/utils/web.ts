// Web pages of the servers through the panel's web port (docs/web.md).
//
//   http(s)://<host>:<web port>/<server or task>/<port>/…  →  the server's own process on that port
//
// Only TCP ports the server's java process itself listens on are reachable (never its game or RCON port, never
// anything else on the machine). Services on remote nodes are reached through the node's SSH tunnel: the agent opens
// the connection on the node (CONNECT, agent token) and only to a port of one of its services.
//
// The web port is another origin than the panel. Scripts of a proxied page can therefore neither read the panel nor
// use its API: the panel refuses requests with a foreign Origin, answers no CORS, and the CSRF header cannot be sent
// cross-origin. Cookies of the panel are never passed on to a page, and pages cannot set cookies with panel names.
//
// Who may open a page is set per port (web.ports in config.json): the panel password (default), an own password,
// everybody, or nobody. Logins are kept in HttpOnly cookies of the web port.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, request, type IncomingMessage, type OutgoingHttpHeaders, type Server, type ServerResponse } from 'node:http'
import { connect, isIP, type Socket } from 'node:net'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import bcrypt from 'bcryptjs'

export const WEB_PREFIX_RE = /^\/([A-Za-z][\w-]{0,40})\/(\d{1,5})(\/[^?]*)?(\?.*)?$/
export const WEB_PANEL_COOKIE = 'cdweb_panel'
const RESERVED_COOKIE = /^(craftdeck_|cdweb_)/i
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade'])

// ---------------------------------------------------------------- settings

/** The web port: CRAFTDECK_WEB_PORT, web.port, or the panel port + 1. */
export function webPort (): number {
  const c = getConfig()
  return Number(process.env.CRAFTDECK_WEB_PORT) || c.web.port || ((Number(process.env.CRAFTDECK_PORT) || c.panel.port) + 1)
}

export function webAllowlist (): string[] {
  const c = getConfig()
  return c.web.allowlist?.length ? c.web.allowlist : c.panel.allowlist
}

/** Host of web.publicUrl (lower case, without port), or null. */
export function webPublicHost (): string | null {
  const u = getConfig().web.publicUrl
  if (!u) return null
  try { return new URL(u).hostname.toLowerCase() } catch { return null }
}

function webHostAllowed (hostHeader: string | undefined): boolean {
  if (hostAllowed(hostHeader)) return true
  const pub = webPublicHost()
  if (!pub || !hostHeader) return false
  const h = hostHeader.toLowerCase()
  const name = h.startsWith('[') ? h.slice(0, h.indexOf(']') + 1) : h.split(':')[0]!
  return name === pub
}

export interface WebSettingView { key: string; setting: WebPortSetting; from: 'server' | 'task' | 'default' }

/** The setting of a port: the server's own, else its task's, else the default (panel password). */
export function webSetting (s: ServerEntry, port: number): WebSettingView {
  const ports = getConfig().web.ports
  const own = `${s.id}/${port}`
  if (ports[own]) return { key: own, setting: ports[own]!, from: 'server' }
  if (s.task) {
    const k = `${s.task.toLowerCase()}/${port}`
    if (ports[k]) return { key: k, setting: ports[k]!, from: 'task' }
  }
  return { key: own, setting: { auth: 'panel' }, from: 'default' }
}

export function validWebAuth (v: unknown): v is WebAuth {
  return v === 'panel' || v === 'password' || v === 'public' || v === 'off'
}

// ---------------------------------------------------------------- which ports a server has

/** Ports a server's java process listens on, without its game and RCON port. */
export function webPortsOfPid (s: ServerEntry, pid: number): { address: string; port: number }[] {
  const skip = new Set<number>([s.port])
  if (s.rconPort) skip.add(s.rconPort)
  try { const r = rconInfo(s); if (r.enabled) skip.add(r.port) } catch {}
  return processListening(pid).filter(p => !skip.has(p.port)).map(p => ({ address: normalAddress(p.address), port: p.port }))
}

/** "0:0:0:0:0:FFFF:7F00:1" → "127.0.0.1", all zeros → "::" (as /proc/net/tcp6 shows them). */
function normalAddress (a: string): string {
  const w = a.toLowerCase().split(':')
  if (w.length === 8 && w.slice(0, 5).every(x => /^0+$/.test(x)) && w[5] === 'ffff') {
    const hi = parseInt(w[6]!, 16)
    const lo = parseInt(w[7]!, 16)
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
  }
  if (w.length === 8 && w.every(x => /^0+$/.test(x))) return '::'
  if (w.length === 8 && w.slice(0, 7).every(x => /^0+$/.test(x)) && /^0*1$/.test(w[7]!)) return '::1'
  return a.toLowerCase()
}

const portCache = new Map<string, { t: number; pid: number | null; ports: { address: string; port: number }[] | null }>()

/** Web ports of a server (cached for 3 s); null: unknown (node not connected, or its agent is too old). */
export function webPortsOf (s: ServerEntry): { pid: number | null; ports: { address: string; port: number }[] | null } {
  const hit = portCache.get(s.id)
  if (hit && Date.now() - hit.t < 3000) return hit
  let v: { pid: number | null; ports: { address: string; port: number }[] | null }
  if (isRemote(s)) {
    const r = remoteService(s)
    v = { pid: r?.pid ?? null, ports: r ? (r.pid ? r.webPorts ?? null : []) : null }
  } else {
    const pid = javaPid(s.dir)
    v = { pid, ports: pid ? webPortsOfPid(s, pid) : [] }
  }
  portCache.set(s.id, { t: Date.now(), ...v })
  return v
}

/** The server behind the first path segment: a server id, or a task (then its first running service). */
const targetCache = new Map<string, { t: number; v: { server: ServerEntry; task: string | null } | null }>()
export function webTarget (segment: string): { server: ServerEntry; task: string | null } | null {
  const seg = segment.toLowerCase()
  const hit = targetCache.get(seg)
  if (hit && Date.now() - hit.t < 3000) return hit.v
  const c = getConfig()
  let v: { server: ServerEntry; task: string | null } | null = null
  const s = c.servers.find(x => x.id === seg)
  if (s) v = { server: s, task: null }
  else {
    const task = c.cloud.tasks.find(t => t.name.toLowerCase() === seg)
    if (task) {
      const services = c.servers.filter(x => x.task === task.name).sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }))
      const running = services.find(x => webPortsOf(x).pid !== null) || services[0]
      if (running) v = { server: running, task: task.name }
    }
  }
  if (v) { // only what exists (unknown names come from anybody and would fill the cache)
    if (targetCache.size > 500) targetCache.clear()
    targetCache.set(seg, { t: Date.now(), v })
  }
  return v
}

/** Address to connect to for a listening address (all interfaces → loopback). */
function dialHost (address: string): string {
  if (address === '0.0.0.0' || /^[0:]+$/.test(address) || address.startsWith('127.')) return '127.0.0.1'
  if (/^0:0:0:0:0:0:0:1$|^::1$/.test(address)) return '::1'
  if (isIP(address)) return address
  return '127.0.0.1'
}

/** A TCP connection to the web port of a server – on this machine, or through the node's agent. */
export function openWebConnection (s: ServerEntry, p: { address: string; port: number }, timeoutMs = 10_000): Promise<Socket> {
  const n = remoteNodeOf(s)
  if (n) return agentTcp(n, p.port, timeoutMs)
  return dialTcp(dialHost(p.address), p.port, timeoutMs)
}

function dialTcp (host: string, port: number, timeoutMs: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const sock = connect({ host, port })
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('connection timed out')) }, timeoutMs)
    sock.once('connect', () => { clearTimeout(timer); resolve(sock) })
    sock.once('error', (e: any) => { clearTimeout(timer); reject(new Error(e.code || e.message)) })
  })
}

const httpCache = new Map<string, { t: number; http: boolean }>()

/** Does the port answer HTTP? (a HEAD request, cached for a minute per process) */
export async function probeHttp (s: ServerEntry, pid: number | null, p: { address: string; port: number }): Promise<boolean> {
  const key = `${s.id}:${pid}:${p.port}`
  const hit = httpCache.get(key)
  if (hit && Date.now() - hit.t < 60_000) return hit.http
  let http = false
  try {
    const sock = await openWebConnection(s, p, 3000)
    http = await new Promise<boolean>((resolve) => {
      let buf = ''
      const done = (v: boolean) => { clearTimeout(timer); sock.destroy(); resolve(v) }
      const timer = setTimeout(() => done(false), 2000)
      sock.on('data', (d: Buffer) => { buf += d.toString('latin1'); if (buf.length >= 12) done(/^HTTP\/1\.[01] \d{3}/.test(buf)) })
      sock.on('end', () => done(/^HTTP\/1\.[01] \d{3}/.test(buf)))
      sock.on('error', () => done(false))
      sock.write('HEAD / HTTP/1.1\r\nHost: 127.0.0.1\r\nUser-Agent: craftdeck\r\nConnection: close\r\n\r\n')
    })
  } catch {}
  httpCache.set(key, { t: Date.now(), http })
  return http
}

// ---------------------------------------------------------------- logins

const KEY_FILE = join(CRAFTDECK_HOME, 'secrets', 'web-cookie.key')
let cookieKey: Buffer | null = null
function webCookieKey (): Buffer {
  if (cookieKey) return cookieKey
  if (existsSync(KEY_FILE)) cookieKey = Buffer.from(readFileSync(KEY_FILE, 'utf8').trim(), 'base64url')
  if (!cookieKey || cookieKey.length < 32) {
    mkdirSync(join(CRAFTDECK_HOME, 'secrets'), { recursive: true, mode: 0o700 })
    cookieKey = randomBytes(32)
    writeFileSync(KEY_FILE, cookieKey.toString('base64url') + '\n', { mode: 0o600 })
    chmodSync(KEY_FILE, 0o600)
  }
  return cookieKey
}

export function webPasswordCookie (key: string): string {
  return 'cdweb_' + createHash('sha256').update(key).digest('hex').slice(0, 12)
}

/**
 * A login to the web pages: "<expiry>.<hmac>" over what it opens and a fingerprint of the password it was given for
 * (a new password ends old logins). It only opens web pages – never the panel.
 */
function grant (scope: string, hash: string, exp: number): string {
  const fp = createHash('sha256').update(hash).digest('base64url').slice(0, 16)
  return createHmac('sha256', webCookieKey()).update(`${scope}|${exp}|${fp}`).digest('base64url')
}

function grantValid (value: string | undefined, scope: string, hash: string): boolean {
  const m = /^(\d{10,13})\.([\w-]{43})$/.exec(value || '')
  if (!m || Number(m[1]) < Date.now()) return false
  const want = Buffer.from(grant(scope, hash, Number(m[1])))
  const got = Buffer.from(m[2]!)
  return want.length === got.length && timingSafeEqual(want, got)
}

// one-time links of the panel (Web tab → Open): the web port never asks for the panel password itself – a page on
// the same origin could read the form
const tickets = new Map<string, { to: string; exp: number }>()

/** A one-time link (60 s) that logs the browser in for "panel password" pages and opens the page `to`. */
export function createWebTicket (to: string): string {
  const target = safeTarget(to)
  if (target === '/') throw createError({ statusCode: 400, statusMessage: 'to: /<server or task>/<port>/…' })
  const now = Date.now()
  for (const [k, v] of tickets) if (v.exp < now) tickets.delete(k)
  if (tickets.size > 1000) tickets.clear()
  const t = randomBytes(24).toString('base64url')
  tickets.set(t, { to: target, exp: now + 60_000 })
  return `/_craftdeck/ticket?t=${t}`
}

/** Remembers the panel's address (of a logged-in browser) for the "log in through the panel" link of the web port. */
export function rememberPanelOrigin (origin: string | undefined): void {
  if (!origin || !/^https?:\/\/[\w.\-]+(:\d{1,5})?$|^https?:\/\/\[[\da-fA-F:.]+\](:\d{1,5})?$/.test(origin)) return
  const key = origin.startsWith('https:') ? 'web-panel-origin-https' : 'web-panel-origin-http'
  if (getSetting(key) !== origin) setSetting(key, origin)
}

function panelLink (req: IncomingMessage, serverId: string): string | null {
  let base = getSetting(secureOrigin(req) ? 'web-panel-origin-https' : 'web-panel-origin-http') || null
  if (!base) {
    const h = (req.headers.host || '').toLowerCase()
    const name = h.startsWith('[') ? h.slice(0, h.indexOf(']') + 1) : h.split(':')[0]!
    if (isIP(name.replace(/^\[|\]$/g, '')) || name === 'localhost') base = `http://${name}:${Number(process.env.CRAFTDECK_PORT) || getConfig().panel.port}`
  }
  return base ? `${base}/servers/${encodeURIComponent(serverId)}?tab=web` : null
}

function parseCookies (header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of (header || '').split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    const k = part.slice(0, i).trim()
    if (k && !(k in out)) out[k] = part.slice(i + 1).trim()
  }
  return out
}

/** The client may use the panel (its allowlist) – what "panel password" means while the panel has none. */
function panelAddress (req: IncomingMessage): boolean {
  const ip = clientIp(req)
  return getConfig().panel.allowlist.some(c => ipInCidr(ip, c))
}

function noPanelPassword (v: WebSettingView): boolean {
  return v.setting.auth === 'panel' && !getConfig().panel.auth.enabled
}

const PANEL_ONLY = '<h1>Not allowed</h1><p>This page is for the addresses that may use the panel.</p>'

/** May this request open the page? */
function webAuthorized (req: IncomingMessage, v: WebSettingView): boolean {
  const { setting } = v
  if (setting.auth === 'public') return true
  if (setting.auth === 'off') return false
  const ck = parseCookies(req.headers.cookie)
  if (setting.auth === 'password') return !!setting.passwordHash && grantValid(ck[webPasswordCookie(v.key)], `pw|${v.key}`, setting.passwordHash)
  // the panel password: without one, only the addresses that may use the panel itself (never everybody the – maybe
  // wider – web allowlist lets in for public pages)
  const c = getConfig()
  if (!c.panel.auth.enabled) return panelAddress(req)
  // a login through a one-time link of the panel (never the panel's own session cookie, also when the browser sends
  // it to this port of the same host)
  return grantValid(ck[WEB_PANEL_COOKIE], 'panel', c.panel.auth.passwordHash || '')
}

const loginAttempts = new Map<string, { n: number; t: number }>()

// ---------------------------------------------------------------- the proxy

function clientIp (req: IncomingMessage): string {
  return normaliseIp(req.socket.remoteAddress || '')
}

function secureOrigin (req: IncomingMessage): boolean {
  const pub = getConfig().web.publicUrl
  if (!pub.startsWith('https:')) return false
  const name = (req.headers.host || '').toLowerCase().split(':')[0]
  return name === webPublicHost()
}

/** Headers for the page's server: without hop-by-hop headers and without the cookies of the panel and the web port. */
function upstreamHeaders (req: IncomingMessage, prefix: string, port: number, ip: string, upgrade = false): OutgoingHttpHeaders {
  const h: OutgoingHttpHeaders = {}
  const connTokens = String(req.headers.connection || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean)
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined || HOP.has(k) || connTokens.includes(k) || k === 'host' || k === 'cookie') continue
    if (k.startsWith('x-forwarded-') && k !== 'x-forwarded-for') continue
    h[k] = v
  }
  const cookies = String(req.headers.cookie || '').split(';').map(x => x.trim()).filter(x => x && !RESERVED_COOKIE.test(x.split('=')[0]!.trim()))
  if (cookies.length) h.cookie = cookies.join('; ')
  h.host = `127.0.0.1:${port}`
  h['x-forwarded-for'] = req.headers['x-forwarded-for'] ? `${req.headers['x-forwarded-for']}, ${ip}` : ip
  h['x-forwarded-proto'] = secureOrigin(req) ? 'https' : 'http'
  if (req.headers.host) h['x-forwarded-host'] = req.headers.host
  h['x-forwarded-prefix'] = prefix
  if (upgrade) {
    h.connection = 'Upgrade'
    h.upgrade = String(req.headers.upgrade || '')
  }
  return h
}

/** Location of a redirect of the page: paths and absolute addresses of the page's own server get the prefix. */
export function rewriteLocation (loc: string, prefix: string, port: number): string {
  if (loc.startsWith('/') && !loc.startsWith('//')) return prefix + loc
  try {
    const u = new URL(loc)
    const own = ['127.0.0.1', 'localhost', '[::1]', '0.0.0.0'].includes(u.hostname) && (u.port === String(port) || (!u.port && port === 80))
    if (own) return prefix + u.pathname + u.search + u.hash
  } catch {}
  return loc
}

/** Set-Cookie of the page: never with a reserved name, paths below the prefix, no Domain. */
export function rewriteSetCookie (raw: string, prefix: string): string | null {
  const parts = raw.split(';')
  const name = parts[0]!.split('=')[0]!.trim()
  if (!name || RESERVED_COOKIE.test(name) || /^__host-/i.test(name)) return null
  let hasPath = false
  const out = [parts[0]!.trim()]
  for (const p of parts.slice(1)) {
    const a = p.trim()
    const k = a.split('=')[0]!.trim().toLowerCase()
    if (k === 'domain') continue
    if (k === 'path') {
      hasPath = true
      const v = a.slice(a.indexOf('=') + 1).trim()
      out.push(`Path=${prefix}${v.startsWith('/') ? v : '/' + v}`)
      continue
    }
    out.push(a)
  }
  if (!hasPath) out.push(`Path=${prefix}/`)
  return out.join('; ')
}

function downstreamHeaders (res: IncomingMessage, prefix: string, port: number): OutgoingHttpHeaders {
  const h: OutgoingHttpHeaders = {}
  const connTokens = String(res.headers.connection || '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean)
  for (const [k, v] of Object.entries(res.headers)) {
    if (v === undefined || HOP.has(k) || connTokens.includes(k)) continue
    // a page may not widen its service worker to other pages or wipe the cookies of the host (the panel's too)
    if (k === 'service-worker-allowed' || k === 'clear-site-data') continue
    if (k === 'location' || k === 'content-location') { h[k] = rewriteLocation(String(v), prefix, port); continue }
    if (k === 'set-cookie') {
      const list = (Array.isArray(v) ? v : [String(v)]).map(c => rewriteSetCookie(c, prefix)).filter((c): c is string => !!c)
      if (list.length) h[k] = list
      continue
    }
    h[k] = v
  }
  return h
}

const PAGE_HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  // the login pages share the origin of the proxied pages: none of them may frame them or keep a handle on a window
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin'
}

function esc (s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}

function page (res: ServerResponse, status: number, title: string, body: string, extra: OutgoingHttpHeaders = {}): void {
  if (res.headersSent) { res.destroy(); return }
  res.writeHead(status, { ...PAGE_HEADERS, ...extra })
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0f14;color:#e5e7eb;font:15px/1.5 system-ui,sans-serif}
main{width:min(360px,90vw);padding:28px;border:1px solid #1f2937;border-radius:12px;background:#111827}
h1{font-size:18px;margin:0 0 6px}p{color:#9ca3af;margin:0 0 16px}code{color:#e5e7eb}
input{box-sizing:border-box;width:100%;padding:9px 11px;border-radius:8px;border:1px solid #374151;background:#0b0f14;color:inherit;font:inherit}
button{margin-top:12px;width:100%;padding:9px;border:0;border-radius:8px;background:#22c55e;color:#052e16;font:inherit;font-weight:600;cursor:pointer}
.err{color:#f87171}a.btn{display:block;margin-top:12px;padding:9px;border-radius:8px;background:#22c55e;color:#052e16;font-weight:600;text-align:center;text-decoration:none}</style></head><body><main>${body}</main></body></html>`)
}

function notFound (res: ServerResponse): void {
  page(res, 404, 'Not found', '<h1>Not found</h1><p>There is no page here.</p>')
}

/** Only paths on this origin (no //host, no backslashes). */
function safeTarget (to: string | null): string {
  return to && to.length <= 2048 && to.startsWith('/') && !to.startsWith('//') && !to.includes('\\') && !/[\x00-\x1f\x7f]/.test(to) && WEB_PREFIX_RE.test(to) ? to : '/'
}

interface Resolved { seg: string; port: number; rest: string; query: string; prefix: string; server: ServerEntry; v: WebSettingView }

function resolveWeb (rawUrl: string): Resolved | null | 'slash' {
  const m = WEB_PREFIX_RE.exec(rawUrl)
  if (!m) return null
  const port = Number(m[2])
  if (!(port >= 1 && port <= 65535)) return null
  if (!m[3]) return 'slash'
  const t = webTarget(m[1]!)
  if (!t) return null
  return { seg: m[1]!, port, rest: m[3], query: m[4] || '', prefix: `/${m[1]}/${m[2]}`, server: t.server, v: webSetting(t.server, port) }
}

async function handle (req: IncomingMessage, res: ServerResponse): Promise<void> {
  const ip = clientIp(req)
  if (!webAllowlist().some(c => ipInCidr(ip, c))) { res.writeHead(403, { 'content-type': 'text/plain' }).end('Forbidden (address not allowed)'); return }
  if (!webHostAllowed(req.headers.host)) { res.writeHead(421, { 'content-type': 'text/plain' }).end('Unknown host – add it to allowedHosts or set the public address of the web port in the panel settings'); return }
  const rawUrl = req.url || '/'
  if (!rawUrl.startsWith('/')) return notFound(res)
  const path = rawUrl.split('?')[0]!
  if (path === '/_craftdeck/login') return loginPage(req, res, ip)
  if (path === '/_craftdeck/ticket') return ticketPage(req, res, ip)
  if (path === '/_craftdeck/logout') return logoutPage(req, res)
  if (path === '/' || path === '/favicon.ico') return notFound(res)

  const r = resolveWeb(rawUrl)
  if (r === 'slash') {
    // relative links of a page only work below a slash
    const q = rawUrl.indexOf('?')
    res.writeHead(308, { location: (q >= 0 ? rawUrl.slice(0, q) : rawUrl) + '/' + (q >= 0 ? rawUrl.slice(q) : ''), 'content-length': 0 }).end()
    return
  }
  if (!r || r.v.setting.auth === 'off' || !getConfig().web.enabled) return notFound(res)
  if (!webAuthorized(req, r.v)) {
    if (noPanelPassword(r.v)) return page(res, 403, 'Not allowed', PANEL_ONLY) // no login could help
    const nav = (req.method === 'GET' || req.method === 'HEAD') && String(req.headers.accept || '').includes('text/html')
    if (nav) { res.writeHead(303, { location: `/_craftdeck/login?to=${encodeURIComponent(rawUrl)}`, 'cache-control': 'no-store', 'content-length': 0 }).end(); return }
    res.writeHead(401, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end('Login required')
    return
  }
  const known = webPortsOf(r.server)
  const p = known.ports?.find(x => x.port === r.port)
  if (!p) {
    const why = known.ports === null
      ? `The node of <code>${esc(r.server.id)}</code> is not connected, or its agent needs an update.`
      : known.pid === null ? `<code>${esc(r.server.id)}</code> is not running.` : `Nothing of <code>${esc(r.server.id)}</code> listens on port ${r.port}.`
    return page(res, 502, 'Not available', `<h1>Not available</h1><p>${why}</p>`)
  }
  let sock: Socket
  try { sock = await openWebConnection(r.server, p) } catch (e: any) {
    return page(res, 502, 'Not reachable', `<h1>Not reachable</h1><p>Port ${r.port} of <code>${esc(r.server.id)}</code> does not answer (${esc(String(e.message || e))}).</p>`)
  }
  const preq = request({ createConnection: () => sock, method: req.method, path: r.rest + r.query, headers: upstreamHeaders(req, r.prefix, r.port, ip) } as any)
  preq.on('response', (pres) => {
    res.writeHead(pres.statusCode || 502, pres.statusMessage, downstreamHeaders(pres, r.prefix, r.port))
    pres.pipe(res)
    pres.on('error', () => res.destroy())
  })
  preq.on('error', (e: any) => {
    if (!res.headersSent) page(res, 502, 'Not reachable', `<h1>Not reachable</h1><p>Port ${r.port} of <code>${esc(r.server.id)}</code>: ${esc(String(e.code || e.message))}</p>`)
    else res.destroy()
  })
  res.on('close', () => { if (!res.writableFinished) preq.destroy() })
  req.pipe(preq)
}

/** WebSockets (live maps, chats …): the same checks, then the connection is passed through. */
async function handleUpgrade (req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
  const fail = (status: number, text: string) => { socket.end(`HTTP/1.1 ${status} ${text}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`) }
  socket.on('error', () => socket.destroy())
  const ip = clientIp(req)
  if (!webAllowlist().some(c => ipInCidr(ip, c))) return fail(403, 'Forbidden')
  if (!webHostAllowed(req.headers.host) || !getConfig().web.enabled) return fail(421, 'Misdirected Request')
  const r = resolveWeb(req.url || '/')
  if (!r || r === 'slash' || r.v.setting.auth === 'off') return fail(404, 'Not Found')
  if (!webAuthorized(req, r.v)) return noPanelPassword(r.v) ? fail(403, 'Forbidden') : fail(401, 'Unauthorized')
  const p = webPortsOf(r.server).ports?.find(x => x.port === r.port)
  if (!p) return fail(502, 'Bad Gateway')
  let sock: Socket
  try { sock = await openWebConnection(r.server, p) } catch { return fail(502, 'Bad Gateway') }
  const preq = request({ createConnection: () => sock, method: req.method, path: r.rest + r.query, headers: upstreamHeaders(req, r.prefix, r.port, ip, true) } as any)
  preq.on('upgrade', (pres, psock: Socket, phead: Buffer) => {
    const h = downstreamHeaders(pres, r.prefix, r.port)
    h.connection = 'Upgrade'
    h.upgrade = String(pres.headers.upgrade || '')
    let out = `HTTP/1.1 101 ${pres.statusMessage || 'Switching Protocols'}\r\n`
    for (const [k, v] of Object.entries(h)) for (const x of Array.isArray(v) ? v : [v]) out += `${k}: ${x}\r\n`
    socket.write(out + '\r\n')
    if (phead.length) socket.write(phead)
    if (head.length) psock.write(head)
    psock.on('error', () => socket.destroy())
    socket.on('error', () => psock.destroy())
    psock.on('close', () => socket.destroy())
    socket.on('close', () => psock.destroy())
    psock.pipe(socket)
    socket.pipe(psock)
  })
  preq.on('response', (pres) => {
    // no upgrade: the answer goes back as it is, then the connection ends
    const h = downstreamHeaders(pres, r.prefix, r.port)
    let out = `HTTP/1.1 ${pres.statusCode} ${pres.statusMessage || ''}\r\nconnection: close\r\n`
    for (const [k, v] of Object.entries(h)) for (const x of Array.isArray(v) ? v : [v]) out += `${k}: ${x}\r\n`
    socket.write(out + '\r\n')
    pres.pipe(socket)
  })
  preq.on('error', () => fail(502, 'Bad Gateway'))
  preq.end()
}

// ---------------------------------------------------------------- login and logout pages

function readForm (req: IncomingMessage, max = 4096): Promise<URLSearchParams> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => { size += c.length; if (size > max) { reject(new Error('too large')); req.destroy() } else chunks.push(c) })
    req.on('end', () => resolve(new URLSearchParams(Buffer.concat(chunks).toString('utf8'))))
    req.on('error', reject)
  })
}

function loginForm (res: ServerResponse, status: number, to: string, what: string, error = ''): void {
  page(res, status, 'Log in', `<h1>${esc(what)}</h1><p>Enter the password to open <code>${esc(to.split('?')[0]!)}</code>.</p>
${error ? `<p class="err">${esc(error)}</p>` : ''}<form method="post" action="/_craftdeck/login?to=${esc(encodeURIComponent(to))}">
<input type="password" name="password" autocomplete="current-password" autofocus required aria-label="Password">
<button type="submit">Log in</button></form>`)
}

async function loginPage (req: IncomingMessage, res: ServerResponse, ip: string): Promise<void> {
  const url = new URL(req.url || '/', 'http://web')
  const to = safeTarget(url.searchParams.get('to'))
  const r = resolveWeb(to)
  if (!r || r === 'slash' || r.v.setting.auth === 'off' || r.v.setting.auth === 'public') return notFound(res)
  const c = getConfig()
  if (r.v.setting.auth === 'panel') {
    if (!c.panel.auth.enabled) {
      if (!panelAddress(req)) return page(res, 403, 'Not allowed', PANEL_ONLY)
      res.writeHead(303, { location: to, 'content-length': 0 }).end()
      return
    }
    // never a form for the panel password here: other pages on this origin could read it
    const link = panelLink(req, r.server.id)
    return page(res, 401, 'Log in through the panel', `<h1>craftdeck</h1><p>This page needs a login to the craftdeck panel. Open it from the panel: <b>server → Web → Open</b>.</p>
<p>The web pages never ask for the panel password – do not type it into a form on this address.</p>${link ? `<a class="btn" href="${esc(link)}" rel="noopener noreferrer">Open the panel</a>` : ''}`)
  }
  const what = 'Password required'
  if (req.method !== 'POST') return loginForm(res, 200, to, what)

  // a login form of another site must not log the browser in
  const origin = req.headers.origin
  if (origin && origin !== 'null') {
    try { if (new URL(origin).host !== req.headers.host) throw new Error('mismatch') } catch { return loginForm(res, 403, to, what, 'Request from another site refused') }
  }
  const tkey = `${ip}|${r.v.key}`
  if (loginAttempts.size > 10_000) loginAttempts.clear()
  const a = loginAttempts.get(tkey)
  if (a && a.n >= 5 && Date.now() - a.t < 60_000) return loginForm(res, 429, to, what, 'Too many attempts – wait a minute')
  let password = ''
  try { password = (await readForm(req)).get('password') || '' } catch { return loginForm(res, 400, to, what, 'Invalid form') }
  const hash = r.v.setting.passwordHash
  const ok = !!hash && password.length <= 200 && await bcrypt.compare(password, hash)
  const who: Actor = { source: 'ui', actor: `web@${ip}`, ip }
  if (!ok) {
    loginAttempts.set(tkey, { n: (a && Date.now() - a.t < 60_000 ? a.n : 0) + 1, t: Date.now() })
    audit(who, 'web.login', `${r.server.id}/${r.port}`, { mode: r.v.setting.auth }, false, 'wrong password')
    return loginForm(res, 401, to, what, 'Wrong password')
  }
  loginAttempts.delete(tkey)
  const secure = secureOrigin(req) ? '; Secure' : ''
  const exp = Date.now() + c.panel.auth.sessionHours * 3600_000
  const cookie = `${webPasswordCookie(r.v.key)}=${exp}.${grant(`pw|${r.v.key}`, hash!, exp)}; Path=${r.prefix}/; HttpOnly; SameSite=Lax; Expires=${new Date(exp).toUTCString()}${secure}`
  audit(who, 'web.login', `${r.server.id}/${r.port}`, { mode: r.v.setting.auth })
  res.writeHead(303, { location: to, 'set-cookie': cookie, 'cache-control': 'no-store', 'content-length': 0 }).end()
}

/** A one-time link of the panel: the login for "panel password" pages, then the page. */
function ticketPage (req: IncomingMessage, res: ServerResponse, ip: string): void {
  const t = new URL(req.url || '/', 'http://web').searchParams.get('t') || ''
  const v = tickets.get(t)
  if (v) tickets.delete(t)
  if (!v || v.exp < Date.now()) return page(res, 403, 'Link expired', '<h1>Link expired</h1><p>The link works once and for a minute. Open the page again from the panel (server → Web → Open).</p>')
  const c = getConfig()
  const exp = Date.now() + c.panel.auth.sessionHours * 3600_000
  const cookie = `${WEB_PANEL_COOKIE}=${exp}.${grant('panel', c.panel.auth.passwordHash || '', exp)}; Path=/; HttpOnly; SameSite=Lax; Expires=${new Date(exp).toUTCString()}${secureOrigin(req) ? '; Secure' : ''}`
  audit({ source: 'ui', actor: `web@${ip}`, ip }, 'web.login', v.to.split('?')[0]!, { mode: 'panel' })
  res.writeHead(303, { location: v.to, 'set-cookie': cookie, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-length': 0 }).end()
}

function logoutPage (req: IncomingMessage, res: ServerResponse): void {
  const url = new URL(req.url || '/', 'http://web')
  const to = safeTarget(url.searchParams.get('to'))
  const r = resolveWeb(to)
  const clear = [`${WEB_PANEL_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`]
  if (r && r !== 'slash') clear.push(`${webPasswordCookie(r.v.key)}=; Path=${r.prefix}/; HttpOnly; SameSite=Lax; Max-Age=0`)
  page(res, 200, 'Logged out', '<h1>Logged out</h1><p>You are logged out of the web pages.</p>', { 'set-cookie': clear })
}

// ---------------------------------------------------------------- listeners

const listeners = new Map<string, Server>() // address -> server
let listenPort = 0
const reported = new Set<string>()

/** Opens/closes the web port on the panel's bind addresses (every 15 s and after a settings change). */
export function syncWebProxy (): void {
  const c = getConfig()
  const port = webPort()
  const binds = process.env.CRAFTDECK_BIND ? process.env.CRAFTDECK_BIND.split(',') : c.panel.bind
  const wanted = new Set(c.web.enabled ? resolveBind(binds) : [])
  if (port !== listenPort) {
    for (const s of listeners.values()) s.close()
    listeners.clear()
    reported.clear()
    listenPort = port
  }
  for (const [addr, srv] of listeners) {
    if (!wanted.has(addr)) { srv.close(); listeners.delete(addr); console.log(`[craftdeck] web pages: stopped listening on ${addr}:${port}`) }
  }
  for (const addr of wanted) {
    if (listeners.has(addr)) continue
    const srv = createServer((req, res) => { handle(req, res).catch((e) => { console.error('[craftdeck] web pages', e); if (!res.headersSent) res.writeHead(500).end(); else res.destroy() }) })
    srv.headersTimeout = 20000
    srv.requestTimeout = 0 // long polls and streams of the pages
    srv.on('upgrade', (req, socket, head) => { handleUpgrade(req, socket, head).catch(() => socket.destroy()) })
    srv.on('clientError', (_e, socket) => { try { socket.end('HTTP/1.1 400 Bad Request\r\nconnection: close\r\n\r\n') } catch {} })
    srv.on('error', (err: any) => {
      const k = `${addr}:${port}:${err.code}`
      if (!reported.has(k)) { reported.add(k); console.error(`[craftdeck] web pages: ${addr}:${port}: ${err.code || err.message}`) }
      listeners.delete(addr)
    })
    srv.listen(port, addr, () => { reported.clear(); console.log(`[craftdeck] web pages on http://${addr.includes(':') ? `[${addr}]` : addr}:${port}`) })
    listeners.set(addr, srv)
  }
}

let timer: NodeJS.Timeout | null = null
export function startWebProxy (): void {
  syncWebProxy()
  if (!timer) timer = setInterval(() => { try { syncWebProxy() } catch (e) { console.error('[craftdeck] web pages', e) } }, 15_000).unref()
}

/** Base address of the web pages for links ("" = the address the panel is opened with, on the web port). */
export function webInfo () {
  const c = getConfig()
  return { enabled: c.web.enabled, port: webPort(), configuredPort: c.web.port ?? null, publicUrl: c.web.publicUrl, allowlist: c.web.allowlist ?? null, listening: [...listeners.keys()] }
}

// ---------------------------------------------------------------- node agent: connections to its services' web ports

/**
 * CONNECT 127.0.0.1:<port> from the panel (through the SSH tunnel, agent token): a TCP connection to a port that a
 * service of this node listens on – nothing else on the machine.
 */
export function agentWebConnect (req: IncomingMessage, socket: Duplex, head: Buffer): void {
  const fail = (status: number, text: string) => { socket.end(`HTTP/1.1 ${status} ${text}\r\nconnection: close\r\n\r\n`) }
  socket.on('error', () => socket.destroy())
  const ip = normaliseIp(req.socket.remoteAddress || '')
  if (ip !== '127.0.0.1' && ip !== '::1') return fail(403, 'Forbidden')
  const auth = String(req.headers.authorization || '')
  let tokenOk = false
  try { tokenOk = auth.startsWith('Bearer ') && safeEqual(auth.slice(7).trim(), agentToken()) } catch {}
  if (!tokenOk) return fail(401, 'Unauthorized')
  const m = /^(?:127\.0\.0\.1|localhost):(\d{1,5})$/.exec(req.url || '')
  const port = Number(m?.[1])
  if (!m || !(port >= 1 && port <= 65535)) return fail(400, 'Bad Request')
  const java = javaProcesses()
  let target: { address: string; port: number } | undefined
  for (const s of getConfig().servers) {
    const pid = java.get(s.dir)
    if (pid) target = webPortsOfPid(s, pid).find(p => p.port === port)
    if (target) break
  }
  if (!target) return fail(403, 'Forbidden')
  const up = connect({ host: dialHost(target.address), port })
  up.once('connect', () => {
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if (head.length) up.write(head)
    up.pipe(socket)
    socket.pipe(up)
  })
  up.on('error', () => { if (up.connecting) fail(502, 'Bad Gateway'); else socket.destroy() })
  up.on('close', () => socket.destroy())
  socket.on('close', () => up.destroy())
}
