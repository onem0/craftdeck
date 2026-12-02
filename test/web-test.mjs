#!/usr/bin/env node
// Web pages of the servers (docs/web.md) end to end on an own test panel – nothing of a production network:
//   node test/web-test.mjs [--keep]          (needs a built panel: cd panel && npx nuxt build; Java 21+)
// A small java process (test/fixtures/WebEcho.java) plays a server with a plugin web page: it listens on a web port
// and on the game and RCON port of its server.properties. Checked: which ports are offered, logins (panel password,
// panel session, own password, public, off), what reaches the page (no panel cookies, forwarded headers) and what
// comes back (cookies, redirects, headers), WebSockets, task addresses, host/allowlist checks, and that a page on
// the web port cannot use the panel API.
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(join(ROOT, 'panel', 'package.json'))
const bcrypt = require('bcryptjs')
const KEEP = process.argv.includes('--keep')
const PANEL_PORT = Number(process.env.PANEL_PORT || 8441)
const WEB_PORT = PANEL_PORT + 1
const ECHO = Number(process.env.ECHO_PORT || 18110)
const GAME = ECHO + 1
const RCON = ECHO + 2
const PASSWORD = 'panel-pass-123'

const home = mkdtempSync(join(tmpdir(), 'craftdeck-webtest-'))
const dir = join(home, 'srv', 'testweb')
mkdirSync(dir, { recursive: true })
copyFileSync(join(ROOT, 'test', 'fixtures', 'WebEcho.java'), join(dir, 'WebEcho.java'))
writeFileSync(join(dir, 'server.properties'), `server-port=${GAME}\nenable-rcon=true\nrcon.port=${RCON}\nrcon.password=test-rcon\n`)
writeFileSync(join(home, 'config.json'), JSON.stringify({
  version: 1,
  panel: { port: PANEL_PORT, bind: ['127.0.0.1'], allowedHosts: ['localhost'], language: 'en', timezone: 'Europe/Berlin', auth: { enabled: true, passwordHash: bcrypt.hashSync(PASSWORD, 10), sessionHours: 24 } },
  setup: { done: true },
  updates: { channel: 'off', branch: 'main', intervalMinutes: 0, autoInstall: false, window: '04:00-05:00', prerelease: false, keep: 3 },
  servers: [{ id: 'testweb', name: 'Test web', type: 'paper', role: 'server', dir, tmux: 'cdwebtest-testweb', port: GAME, task: 'Webtask', group: 'webg', node: 'local' }],
  cloud: {
    nodes: [{ id: 'local', name: 'test', address: '127.0.0.1', ramBudgetMb: 1024, portRange: [31700, 31709], rconPortRange: [31710, 31719], maxServices: 2, servicesDir: join(home, 'services'), tmuxPrefix: 'cdwebtest' }],
    groups: [{ name: 'webg', templates: [], jvmFlags: [], properties: {}, fallback: false, maintenance: false }],
    tasks: [{
      name: 'Webtask', groups: ['webg'], type: 'paper', version: '26.3', memory: '512M', jvmFlags: [], static: true, staticDir: dir, staticServiceId: 'testweb', minServices: 0, maxServices: 1,
      autostart: false, startOrder: 0, maintenance: false, templates: [], properties: {}, deployments: [], enabled: false, node: 'local', envFiles: [],
      autoscale: { enabled: false, playersPerService: 20, scaleUpAt: 0.8, scaleDownAfterMinutes: 5 }
    }],
    maintenance: false
  }
}, null, 2))

const procs = []
function start (cmd, args, opts) {
  const p = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  p.stdout.on('data', d => { log += d })
  p.stderr.on('data', d => { log += d })
  procs.push(p)
  return { p, log: () => log }
}
function cleanup () {
  for (const p of procs) try { p.kill('SIGTERM') } catch {}
  if (!KEEP) rmSync(home, { recursive: true, force: true })
  else console.log(`kept: ${home}`)
}
process.on('exit', cleanup)
process.on('SIGINT', () => process.exit(130))
process.on('SIGTERM', () => process.exit(143))

let failed = 0
let passed = 0
function check (name, ok, info = '') {
  if (ok) { passed++; console.log(`  ✔ ${name}`) } else { failed++; console.log(`  ✘ ${name}${info ? ` – ${info}` : ''}`) }
}

function http (port, method, path, { headers = {}, body, from } = {}) {
  return new Promise((resolve, reject) => {
    const h = { host: `127.0.0.1:${port}`, ...headers }
    for (const k of Object.keys(h)) if (h[k] === undefined) delete h[k]
    if (body !== undefined) h['content-length'] = Buffer.byteLength(body)
    const r = request({ host: '127.0.0.1', port, method, path, headers: h, ...(from ? { localAddress: from } : {}) }, (res) => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json })
      })
    })
    r.on('error', reject)
    r.end(body)
  })
}
const web = (method, path, opts) => http(WEB_PORT, method, path, opts)
const TOKEN = () => readFileSync(join(home, 'api-token'), 'utf8').trim()
const api = (method, path, body) => http(PANEL_PORT, method, `/api/v1${path}`, { headers: { authorization: `Bearer ${TOKEN()}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })

/** Raw WebSocket handshake through the web port; resolves with the status line and an echo of a few bytes. */
function wsRoundtrip (path, cookie, from) {
  return new Promise((resolve) => {
    const s = connect({ port: WEB_PORT, host: '127.0.0.1', ...(from ? { localAddress: from } : {}) })
    let buf = Buffer.alloc(0)
    let upgraded = false
    const done = (v) => { s.destroy(); resolve(v) }
    setTimeout(() => done({ status: 'timeout', echo: false }), 5000)
    s.on('connect', () => {
      s.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${WEB_PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n${cookie ? `Cookie: ${cookie}\r\n` : ''}\r\n`)
    })
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d])
      const text = buf.toString('latin1')
      if (!upgraded) {
        const end = text.indexOf('\r\n\r\n')
        if (end < 0) return
        const status = text.split('\r\n')[0]
        if (!status.includes(' 101 ')) return done({ status, echo: false, head: text.slice(0, end) })
        upgraded = { status, head: text.slice(0, end) }
        buf = buf.subarray(end + 4)
        s.write('ping-through-proxy')
      }
      if (buf.toString('latin1').includes('ping-through-proxy')) done({ ...upgraded, echo: true })
    })
    s.on('error', () => done({ status: 'error', echo: false }))
  })
}

async function waitFor (fn, ms = 30000) {
  const t = Date.now()
  while (Date.now() - t < ms) { try { if (await fn()) return true } catch {} await new Promise(r => setTimeout(r, 300)) }
  return false
}

async function main () {
  console.log(`test home ${home} – panel ${PANEL_PORT}, web ${WEB_PORT}, page ${ECHO}`)
  const echo = start('java', ['-Xmx64m', 'WebEcho.java', String(ECHO), String(GAME), String(RCON)], { cwd: dir })
  const panel = start(process.execPath, [join(ROOT, 'panel', 'bin', 'server.mjs')], { cwd: ROOT, env: { ...process.env, CRAFTDECK_HOME: home, CRAFTDECK_PROGRAM_DIR: ROOT, CRAFTDECK_PORT: '', CRAFTDECK_BIND: '', CRAFTDECK_WEB_PORT: '' } })
  if (!await waitFor(() => echo.log().includes('WebEcho ready'))) throw new Error('WebEcho did not start: ' + echo.log())
  if (!await waitFor(async () => (await web('GET', '/')).status === 404)) throw new Error('web port not open: ' + panel.log())

  console.log('ports')
  const v = (await api('GET', '/servers/testweb/web')).json
  check('the page port is offered, answers HTTP, panel password by default', v?.ports?.length === 1 && v.ports[0].port === ECHO && v.ports[0].http === true && v.ports[0].auth === 'panel' && v.ports[0].address === '127.0.0.1', JSON.stringify(v?.ports))
  check('game and RCON port are not offered', !v.ports.some(p => p.port === GAME || p.port === RCON))
  check('task address', v.taskPath === '/webtask/')

  console.log('panel password (default)')
  let r = await web('GET', `/testweb/${ECHO}`)
  check('no slash → 308 to the slash', r.status === 308 && r.headers.location === `/testweb/${ECHO}/`, `${r.status} ${r.headers.location}`)
  r = await web('GET', `/testweb/${ECHO}/?a=1`, { headers: { accept: 'text/html' } })
  check('page without login → login page', r.status === 303 && r.headers.location === `/_craftdeck/login?to=${encodeURIComponent(`/testweb/${ECHO}/?a=1`)}`, `${r.status} ${r.headers.location}`)
  r = await web('GET', `/testweb/${ECHO}/data.json`)
  check('request without login (no page) → 401', r.status === 401)
  r = await web('GET', `/_craftdeck/login?to=${encodeURIComponent(`/testweb/${ECHO}/`)}`)
  check('login page does not ask for the panel password, it links to the panel', r.status === 401 && !r.text.includes('type="password"') && r.text.includes(`href="http://127.0.0.1:${PANEL_PORT}/servers/testweb?tab=web"`), r.text.slice(-300))
  check('login pages cannot be framed or kept as a window by other pages', r.headers['x-frame-options'] === 'DENY' && r.headers['content-security-policy']?.includes("frame-ancestors 'none'") && r.headers['cross-origin-opener-policy'] === 'same-origin')
  const login = (to, pw, headers = {}) => web('POST', `/_craftdeck/login?to=${encodeURIComponent(to)}`, { headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: `password=${encodeURIComponent(pw)}` })
  r = await login(`/testweb/${ECHO}/`, PASSWORD)
  check('the panel password is not taken on the web port', r.status === 401 && !r.headers['set-cookie'])
  r = await api('POST', '/web/ticket', { to: '//evil.example/x' })
  check('one-time link only for pages of the web port', r.status === 400)
  r = await api('POST', '/web/ticket', { to: `/testweb/${ECHO}/` })
  const ticketUrl = r.json?.url
  check('one-time link from the panel', r.status === 200 && /^\/_craftdeck\/ticket\?t=[\w-]{32}$/.test(ticketUrl || ''), r.text)
  r = await web('GET', ticketUrl)
  const webCookie = (r.headers['set-cookie'] || []).find(c => c.startsWith('cdweb_panel='))
  check('the link logs in (HttpOnly, SameSite=Lax) and opens the page', r.status === 303 && r.headers.location === `/testweb/${ECHO}/` && /HttpOnly/.test(webCookie || '') && /SameSite=Lax/.test(webCookie || '') && r.headers['referrer-policy'] === 'no-referrer', JSON.stringify(r.headers))
  const cdweb = (webCookie || '').split(';')[0]
  check('the web login is no panel session', !!cdweb && (await http(PANEL_PORT, 'GET', '/api/v1/auth/status', { headers: { cookie: cdweb.replace('cdweb_panel=', 'craftdeck_session=') } })).json?.loggedIn === false)
  r = await web('GET', ticketUrl)
  check('the link works only once', r.status === 403 && !r.headers['set-cookie'])
  r = await login('//evil.example/x', PASSWORD)
  check('no redirect to another site', r.status === 404 || r.headers.location === '/')
  r = await web('GET', `/_craftdeck/login?to=${encodeURIComponent(`/testweb/${ECHO}/\r\nSet-Cookie: x=1`)}`)
  check('no line breaks into headers through the login target', r.status === 404 && !r.headers['set-cookie'])

  console.log('what reaches the page')
  r = await web('GET', `/testweb/${ECHO}/sub/path?q=1`, { headers: { cookie: `${cdweb}; craftdeck_session=x; craftdeck_csrf=y; app=1`, 'x-forwarded-host': 'spoofed', 'x-forwarded-for': '203.0.113.9' } })
  check('the page answers with the path below the prefix', r.status === 200 && r.json?.path === '/sub/path?q=1', r.text.slice(0, 200))
  check('cookies of the panel and the web port are not passed on', r.json?.headers.cookie === 'app=1', r.json?.headers.cookie)
  check('forwarded headers (prefix, host, client)', r.json?.headers['x-forwarded-prefix'] === `/testweb/${ECHO}` && r.json?.headers['x-forwarded-host'] === `127.0.0.1:${WEB_PORT}` && r.json?.headers['x-forwarded-for'] === '203.0.113.9, 127.0.0.1' && r.json?.headers.host === `127.0.0.1:${ECHO}`, JSON.stringify(r.json?.headers))
  r = await web('POST', `/testweb/${ECHO}/post`, { headers: { cookie: cdweb, 'content-type': 'text/plain' }, body: 'x'.repeat(100000) })
  check('request bodies pass through', r.json?.bodyLength === 100000 && r.json?.method === 'POST', r.text.slice(0, 120))

  console.log('what comes back')
  r = await web('GET', `/testweb/${ECHO}/cookies`, { headers: { cookie: cdweb } })
  const sc = r.headers['set-cookie'] || []
  check('cookies of the page get paths below the prefix, no Domain', sc.includes(`a=1; Path=/testweb/${ECHO}/`) && sc.includes(`b=2; Path=/testweb/${ECHO}/x; HttpOnly`) && sc.includes(`c=3; Path=/testweb/${ECHO}/`), JSON.stringify(sc))
  check('a page cannot set panel or web port cookies', !sc.some(c => /^(craftdeck_|cdweb_)/.test(c)))
  check('Clear-Site-Data and Service-Worker-Allowed are dropped, other headers stay', !r.headers['clear-site-data'] && !r.headers['service-worker-allowed'] && r.headers['x-frame-options'] === 'DENY')
  r = await web('GET', `/testweb/${ECHO}/redirect-rel`, { headers: { cookie: cdweb } })
  check('redirect to a path gets the prefix', r.status === 302 && r.headers.location === `/testweb/${ECHO}/foo?x=1`, r.headers.location)
  r = await web('GET', `/testweb/${ECHO}/redirect-abs`, { headers: { cookie: cdweb } })
  check('redirect to the page\'s own address gets the prefix', r.headers.location === `/testweb/${ECHO}/bar`, r.headers.location)
  r = await web('GET', `/testweb/${ECHO}/redirect-ext`, { headers: { cookie: cdweb } })
  check('redirect to another site stays', r.headers.location === 'https://example.org/x', r.headers.location)

  console.log('WebSockets')
  let ws = await wsRoundtrip(`/testweb/${ECHO}/live`, cdweb)
  check('WebSocket with login: upgraded and bytes go both ways', ws.status.includes(' 101 ') && ws.echo, JSON.stringify(ws))
  ws = await wsRoundtrip(`/testweb/${ECHO}/live`)
  check('WebSocket without login refused', ws.status.includes(' 401 '), ws.status)

  console.log('only the server\'s own ports')
  for (const [port, what] of [[GAME, 'game port'], [RCON, 'RCON port'], [PANEL_PORT, 'panel port'], [WEB_PORT, 'web port'], [22, 'SSH']]) {
    r = await web('GET', `/testweb/${port}/`, { headers: { cookie: cdweb } })
    check(`${what} is not reachable`, r.status === 502 && !r.json, `${r.status} ${r.text.slice(0, 80)}`)
  }
  r = await web('GET', `/nosuch/${ECHO}/`, { headers: { cookie: cdweb } })
  check('unknown server → 404', r.status === 404)

  console.log('panel session')
  r = await http(PANEL_PORT, 'GET', '/')
  const csrf = (r.headers['set-cookie'] || []).find(c => c.startsWith('craftdeck_csrf='))?.split(';')[0] || ''
  r = await http(PANEL_PORT, 'POST', '/api/v1/auth/login', { headers: { 'content-type': 'application/json', cookie: csrf, 'x-craftdeck-csrf': csrf.split('=')[1] }, body: JSON.stringify({ password: PASSWORD }) })
  const panelCookie = (r.headers['set-cookie'] || []).find(c => c.startsWith('craftdeck_session='))?.split(';')[0]
  r = await web('GET', `/testweb/${ECHO}/`, { headers: { cookie: panelCookie } })
  check('the panel\'s session cookie is not accepted on the web port', r.status === 401, `${r.status}`)
  r = await http(PANEL_PORT, 'GET', '/api/v1/servers', { headers: { cookie: `${panelCookie}; craftdeck_csrf=abcdefghijklmnopqrstuvwxyz`, 'x-craftdeck-csrf': 'abcdefghijklmnopqrstuvwxyz', origin: `http://127.0.0.1:${WEB_PORT}` } })
  check('the panel API refuses requests from the web port\'s origin (even with session and CSRF token)', r.status === 403, `${r.status}`)

  console.log('task address')
  r = await web('GET', `/webtask/${ECHO}/x`, { headers: { cookie: cdweb } })
  check('/<task>/<port>/ reaches its running service', r.status === 200 && r.json?.path === '/x')

  console.log('own password')
  r = await api('PUT', `/servers/testweb/web/${ECHO}`, { auth: 'password' })
  check('own password needs a password', r.status === 400)
  r = await api('PUT', `/servers/testweb/web/${ECHO}`, { auth: 'password', password: 'page-pass-1', for: 'task' })
  check('own password set for the task', r.status === 200 && r.json?.ports?.[0]?.auth === 'password' && r.json.ports[0].from === 'task')
  const cfg = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'))
  check('only a bcrypt hash is stored', cfg.web.ports[`webtask/${ECHO}`]?.passwordHash?.startsWith('$2') && !JSON.stringify(cfg).includes('page-pass-1'))
  r = await web('GET', `/testweb/${ECHO}/`, { headers: { cookie: `${cdweb}; ${panelCookie}` } })
  check('panel logins do not open a page with its own password', r.status === 401)
  r = await web('GET', `/_craftdeck/login?to=${encodeURIComponent(`/testweb/${ECHO}/`)}`)
  check('login page asks for the page password', r.status === 200 && r.text.includes('Password required') && r.headers['x-frame-options'] === 'DENY')
  r = await login(`/testweb/${ECHO}/`, 'wrong')
  check('wrong page password refused', r.status === 401 && !r.headers['set-cookie'])
  r = await login(`/testweb/${ECHO}/`, 'page-pass-1', { origin: 'https://evil.example' })
  check('login form of another site refused', r.status === 403 && !r.headers['set-cookie'])
  r = await login(`/testweb/${ECHO}/`, PASSWORD)
  check('the panel password does not open it', r.status === 401)
  r = await login(`/testweb/${ECHO}/`, 'page-pass-1')
  const pwCookieFull = (r.headers['set-cookie'] || [])[0] || ''
  const pwCookie = pwCookieFull.split(';')[0]
  check('right page password → cookie only for this page', r.status === 303 && pwCookieFull.includes(`Path=/testweb/${ECHO}/`) && /^cdweb_[0-9a-f]{12}=/.test(pwCookie), pwCookieFull)
  r = await web('GET', `/testweb/${ECHO}/`, { headers: { cookie: pwCookie } })
  check('page opens with it', r.status === 200 && r.json && !r.json.headers.cookie)
  const forged = pwCookie.replace(/=(\d+)\./, (_m, n) => `=${Number(n) + 1000}.`)
  r = await web('GET', `/testweb/${ECHO}/`, { headers: { cookie: forged } })
  check('a changed cookie is refused', r.status === 401)
  await api('PUT', `/servers/testweb/web/${ECHO}`, { auth: 'password', password: 'page-pass-2', for: 'task' })
  r = await web('GET', `/testweb/${ECHO}/`, { headers: { cookie: pwCookie } })
  check('a new password ends old logins', r.status === 401)

  console.log('public and off')
  await api('PUT', `/servers/testweb/web/${ECHO}`, { auth: 'public' })
  r = await web('GET', `/testweb/${ECHO}/`)
  check('public: no login (the server setting wins over the task)', r.status === 200 && r.json)
  ws = await wsRoundtrip(`/testweb/${ECHO}/live`)
  check('public WebSocket', ws.echo)
  await api('PUT', `/servers/testweb/web/${ECHO}`, { auth: 'off' })
  r = await web('GET', `/testweb/${ECHO}/`, { headers: { cookie: cdweb } })
  check('off: not reachable, even logged in', r.status === 404)
  r = await api('PUT', `/servers/testweb/web/${ECHO}`, { auth: 'default' })
  r = await api('PUT', `/servers/testweb/web/${ECHO}`, { auth: 'default', for: 'task' })
  check('back to the default', r.json?.ports?.[0]?.auth === 'panel' && r.json.ports[0].from === 'default')

  console.log('hosts and addresses')
  r = await web('GET', `/testweb/${ECHO}/`, { headers: { host: 'evil.example', cookie: cdweb } })
  check('unknown host refused (DNS rebinding)', r.status === 421)
  r = await api('PUT', '/settings', { web: { publicUrl: 'https://web.example.net/' } })
  r = await web('GET', `/testweb/${ECHO}/`, { headers: { host: 'web.example.net', cookie: cdweb } })
  check('host of the public address accepted', r.status === 200 && r.json?.headers['x-forwarded-proto'] === 'https', `${r.status} ${r.json?.headers['x-forwarded-proto']}`)
  r = await api('PUT', '/settings', { web: { publicUrl: 'https://web.example.net/path' } })
  check('public address with a path refused', r.status === 400)
  r = await api('PUT', '/settings', { web: { allowlist: ['10.0.0.0/8'] } })
  r = await web('GET', `/testweb/${ECHO}/`, { headers: { cookie: cdweb } })
  check('address outside the web allowlist refused', r.status === 403)
  r = await api('PUT', '/settings', { web: { allowlist: null, publicUrl: '' } })
  r = await api('PUT', '/settings', { web: { port: PANEL_PORT } })
  check('web port = panel port refused', r.status === 400)
  r = await api('PUT', '/settings', { web: { enabled: false } })
  check('web port off: closed at once', await waitFor(async () => { try { await web('GET', '/'); return false } catch { return true } }, 5000))
  r = await api('PUT', '/settings', { web: { enabled: true } })
  check('web port on again', await waitFor(async () => (await web('GET', '/')).status === 404, 5000))

  console.log('new panel password')
  await api('POST', '/settings/password', { password: 'panel-pass-456' })
  r = await web('GET', `/testweb/${ECHO}/`, { headers: { cookie: cdweb } })
  check('a new panel password ends the web logins', r.status === 401)

  console.log('panel without a password')
  // the web allowlist is wider than the panel's (e.g. for a public map): "panel password" pages stay with the panel's addresses
  await api('POST', '/settings/password', { enabled: false })
  await api('PUT', '/settings', { allowlist: ['127.0.0.1/32', '::1/128'], web: { allowlist: ['127.0.0.0/8'] } })
  r = await web('GET', `/testweb/${ECHO}/`)
  check('an address of the panel opens it without login', r.status === 200 && r.json)
  r = await web('GET', `/testweb/${ECHO}/`, { from: '127.0.0.2', headers: { accept: 'text/html' } })
  check('an address only the web allowlist lets in is refused (no login page loop)', r.status === 403 && !r.json && !r.headers.location, `${r.status} ${r.headers.location || ''}`)
  r = await web('GET', `/_craftdeck/login?to=${encodeURIComponent(`/testweb/${ECHO}/`)}`, { from: '127.0.0.2' })
  check('its login page refuses it too', r.status === 403)
  ws = await wsRoundtrip(`/testweb/${ECHO}/live`, '', '127.0.0.2')
  check('and its WebSocket', ws.status.includes(' 403 ') && !ws.echo, ws.status)
  await api('PUT', `/servers/testweb/web/${ECHO}`, { auth: 'public' })
  r = await web('GET', `/testweb/${ECHO}/`, { from: '127.0.0.2' })
  check('a public page is open to it', r.status === 200 && r.json)
  await api('PUT', `/servers/testweb/web/${ECHO}`, { auth: 'default' })
  await api('PUT', '/settings', { allowlist: ['127.0.0.0/8', '::1/128'], web: { allowlist: null } })

  console.log('server stopped')
  echo.p.kill('SIGTERM')
  await waitFor(async () => !(await api('GET', '/servers/testweb/web')).json?.running, 10000)
  r = await web('GET', `/testweb/${ECHO}/`, { headers: { cookie: cdweb } })
  check('stopped server → 502 page', r.status === 502 && r.text.includes('not running'), `${r.status}`)

  const audit = (await api('GET', '/audit?limit=100')).json || []
  check('logins and changes in the audit log', audit.some(a => a.action === 'web.login' && a.ok) && audit.some(a => a.action === 'web.login' && !a.ok) && audit.some(a => a.action === 'web.port'))

  console.log(`\n${passed} passed, ${failed} failed`)
  process.exitCode = failed ? 1 : 0
}

main().catch((e) => { console.error(e); process.exitCode = 1 }).finally(() => process.exit(process.exitCode ?? 1))
