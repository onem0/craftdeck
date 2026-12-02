import { networkInterfaces } from 'node:os'
// Core routes: auth, overview, host, jobs, audit, settings, route list.
import bcrypt from 'bcryptjs'

export function registerCoreRoutes (): void {
  const loginAttempts = new Map<string, { n: number; t: number }>()

  route('GET', '/auth/status', 'Is a password required, is this browser logged in?', (event) => {
    const c = getConfig()
    return {
      passwordEnabled: c.panel.auth.enabled,
      loggedIn: !c.panel.auth.enabled || sessionValid(getCookie(event, SESSION_COOKIE)) || event.context.craftdeck?.source !== 'ui',
      language: c.panel.language
    }
  })

  route('POST', '/auth/login', 'Log in with the panel password', async (event) => {
    const c = getConfig()
    if (!c.panel.auth.enabled || !c.panel.auth.passwordHash) return { ok: true }
    const ip = event.context.craftdeck?.ip || '?'
    const a = loginAttempts.get(ip)
    if (a && a.n >= 5 && Date.now() - a.t < 60_000) throw createError({ statusCode: 429, statusMessage: 'Too many attempts – wait a minute' })
    const { password } = await body<{ password?: string }>(event)
    const ok = typeof password === 'string' && await bcrypt.compare(password, c.panel.auth.passwordHash)
    if (!ok) {
      loginAttempts.set(ip, { n: (a && Date.now() - a.t < 60_000 ? a.n : 0) + 1, t: Date.now() })
      audit(actorOf(event), 'auth.login', null, undefined, false, 'wrong password')
      throw createError({ statusCode: 401, statusMessage: 'Wrong password' })
    }
    loginAttempts.delete(ip)
    const s = createSession(ip)
    setCookie(event, SESSION_COOKIE, s.id, { httpOnly: true, sameSite: 'strict', path: '/', expires: s.expires })
    audit(actorOf(event), 'auth.login', null)
    return { ok: true }
  })

  route('POST', '/auth/logout', 'Log out', (event) => {
    deleteSession(getCookie(event, SESSION_COOKIE))
    deleteCookie(event, SESSION_COOKIE, { path: '/' })
    return { ok: true }
  })

  route('GET', '/overview', 'Status of all servers, host values, network summary', async () => {
    const [servers] = await Promise.all([allStatus()])
    const net = networkSnapshot()
    return { servers, host: hostStatus(), network: { players: net.players.length, services: net.services.length, running: net.services.filter(s => s.state === 'running').length, maintenance: net.maintenance }, version: PANEL_VERSION, time: new Date().toISOString() }
  })

  route('GET', '/host', 'Host values (CPU, temperature, fan, RAM, disk; sensors only when available)', () => hostStatus())

  route('GET', '/jobs', 'Recent background jobs', () => listJobs())
  route('GET', '/jobs/:job', 'One background job (state + log)', (_e, p) => getJob(p.job!))

  route('GET', '/audit', 'Audit log (query: limit, before, q)', (event) => {
    const q = getQuery(event)
    return listAudit({ limit: Number(q.limit) || 100, before: Number(q.before) || undefined, q: typeof q.q === 'string' ? q.q : undefined })
  })

  route('GET', '/routes', 'This list of API routes', () => routeTable.map(r => ({ method: r.method, path: '/api/v1' + r.path, summary: r.summary })))

  // ---------------------------------------------------------------- settings

  route('GET', '/settings/interfaces', 'Network interfaces of this machine (to choose bind addresses): loopback, private LAN, Tailscale/CGNAT, public', () => {
    const out: { name: string; address: string; kind: string }[] = []
    for (const [name, list] of Object.entries(networkInterfaces())) {
      for (const a of list || []) {
        if (a.family !== 'IPv4') continue
        const ip = a.address
        const kind = a.internal ? 'loopback' : /^10\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 'private' : /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip) ? 'tailscale/cgnat' : 'public'
        out.push({ name, address: ip, kind })
      }
    }
    return out
  })

  route('GET', '/settings', 'Panel settings (without secrets)', () => {
    const c = getConfig()
    return {
      port: c.panel.port,
      bind: c.panel.bind,
      resolvedBind: resolveBind(c.panel.bind),
      allowlist: c.panel.allowlist,
      allowedHosts: c.panel.allowedHosts,
      language: c.panel.language,
      timezone: c.panel.timezone,
      passwordEnabled: c.panel.auth.enabled,
      sessionHours: c.panel.auth.sessionHours,
      defaultStopWarningSeconds: c.network.defaultStopWarningSeconds,
      stopMessage: c.network.stopMessage || DEFAULT_STOP_MESSAGE,
      restartMessage: c.network.restartMessage || DEFAULT_RESTART_MESSAGE,
      newServerBaseDir: c.network.newServerBaseDir,
      tokenFile: TOKEN_FILE,
      home: CRAFTDECK_HOME,
      integrations: c.integrations,
      extraPriority: c.extraPriority,
      web: webInfo()
    }
  })

  route('PUT', '/settings', 'Change panel settings (bind/allowlist need a panel restart)', async (event) => {
    const b = await body(event)
    const changed: string[] = []
    updateConfig((c) => {
      if (b.language !== undefined) { if (!['de', 'en'].includes(b.language)) throw createError({ statusCode: 400, statusMessage: 'language: de|en' }); c.panel.language = b.language; changed.push('language') }
      if (b.timezone !== undefined) { new Intl.DateTimeFormat('en', { timeZone: b.timezone }); c.panel.timezone = oneLine(b.timezone, 64); changed.push('timezone') }
      if (b.bind !== undefined) {
        if (!Array.isArray(b.bind) || !b.bind.length || !b.bind.every((x: unknown) => typeof x === 'string' && /^[\w.:%\-]{1,64}$/.test(x))) throw createError({ statusCode: 400, statusMessage: 'bind: list of IPs or interface names' })
        c.panel.bind = b.bind; changed.push('bind')
      }
      if (b.allowlist !== undefined) {
        if (!Array.isArray(b.allowlist) || !b.allowlist.every((x: unknown) => typeof x === 'string' && /^[\da-fA-F.:]+\/\d{1,3}$/.test(x))) throw createError({ statusCode: 400, statusMessage: 'allowlist: list of CIDRs' })
        if (!b.allowlist.some((x: string) => x.startsWith('127.'))) throw createError({ statusCode: 400, statusMessage: 'allowlist must keep 127.0.0.0/8 (CLI)' })
        c.panel.allowlist = b.allowlist; changed.push('allowlist')
      }
      if (b.allowedHosts !== undefined) {
        if (!Array.isArray(b.allowedHosts) || !b.allowedHosts.every((x: unknown) => typeof x === 'string' && /^[\w.\-]{1,253}$/.test(x))) throw createError({ statusCode: 400, statusMessage: 'allowedHosts: hostnames' })
        c.panel.allowedHosts = b.allowedHosts; changed.push('allowedHosts')
      }
      if (b.port !== undefined) { const p = Number(b.port); if (!(p >= 1024 && p < 65536)) throw createError({ statusCode: 400, statusMessage: 'port 1024..65535' }); c.panel.port = p; changed.push('port') }
      if (b.defaultStopWarningSeconds !== undefined) { c.network.defaultStopWarningSeconds = Math.max(0, Math.min(600, Number(b.defaultStopWarningSeconds) || 0)); changed.push('defaultStopWarningSeconds') }
      for (const k of ['stopMessage', 'restartMessage'] as const) {
        if (b[k] === undefined) continue
        const v = oneLine(String(b[k] ?? ''), 300).trim()
        c.network[k] = v || undefined; changed.push(k)
      }
      if (b.sessionHours !== undefined) { c.panel.auth.sessionHours = Math.max(1, Math.min(24 * 90, Number(b.sessionHours) || 168)); changed.push('sessionHours') }
      if (b.web !== undefined) {
        const w = b.web
        if (!w || typeof w !== 'object') throw createError({ statusCode: 400, statusMessage: 'web: object' })
        if (w.enabled !== undefined) { c.web.enabled = !!w.enabled; changed.push('web.enabled') }
        if (w.port !== undefined) {
          if (w.port === null || w.port === '' || w.port === 0) delete c.web.port
          else {
            const p = Number(w.port)
            if (!(Number.isInteger(p) && p >= 1024 && p < 65536)) throw createError({ statusCode: 400, statusMessage: 'web.port 1024..65535' })
            c.web.port = p
          }
          if ((c.web.port || c.panel.port + 1) === c.panel.port) throw createError({ statusCode: 400, statusMessage: 'web.port must differ from the panel port' })
          changed.push('web.port')
        }
        if (w.publicUrl !== undefined) {
          const u = String(w.publicUrl ?? '').trim().replace(/\/+$/, '')
          if (u) {
            let url: URL
            try { url = new URL(u) } catch { throw createError({ statusCode: 400, statusMessage: 'web.publicUrl: an address like https://web.example.net' }) }
            if (!['http:', 'https:'].includes(url.protocol) || url.pathname !== '/' || url.search || url.hash || url.username || url.password) throw createError({ statusCode: 400, statusMessage: 'web.publicUrl: only http(s)://host[:port], no path' })
          }
          c.web.publicUrl = u
          changed.push('web.publicUrl')
        }
        if (w.allowlist !== undefined) {
          if (w.allowlist === null || (Array.isArray(w.allowlist) && !w.allowlist.length)) delete c.web.allowlist
          else {
            if (!Array.isArray(w.allowlist) || !w.allowlist.every((x: unknown) => typeof x === 'string' && /^[\da-fA-F.:]+\/\d{1,3}$/.test(x))) throw createError({ statusCode: 400, statusMessage: 'web.allowlist: list of CIDRs' })
            c.web.allowlist = w.allowlist
          }
          changed.push('web.allowlist')
        }
      }
    })
    if (changed.some(x => x.startsWith('web.'))) syncWebProxy()
    audit(actorOf(event), 'settings.update', null, { changed })
    return { ok: true, changed, restartRequired: changed.some(x => ['bind', 'port', 'allowlist'].includes(x)) }
  })

  route('POST', '/settings/password', 'Enable/change ({password}) or disable ({enabled:false}) the optional panel password', async (event) => {
    const b = await body<{ enabled?: boolean; password?: string }>(event)
    if (b.enabled === false) {
      updateConfig((c) => { c.panel.auth.enabled = false; c.panel.auth.passwordHash = null })
      deleteAllSessions()
      audit(actorOf(event), 'settings.password.disable', null)
      return { ok: true, passwordEnabled: false }
    }
    if (typeof b.password !== 'string' || b.password.length < 8 || b.password.length > 200) throw createError({ statusCode: 400, statusMessage: 'Password: at least 8 characters' })
    const hash = await bcrypt.hash(b.password, 12)
    updateConfig((c) => { c.panel.auth.enabled = true; c.panel.auth.passwordHash = hash })
    deleteAllSessions()
    // the browser that set the password stays logged in
    if (event.context.craftdeck?.source === 'ui') {
      const s = createSession(event.context.craftdeck.ip || '?')
      setCookie(event, SESSION_COOKIE, s.id, { httpOnly: true, sameSite: 'strict', path: '/', expires: s.expires })
    }
    audit(actorOf(event), 'settings.password.enable', null)
    return { ok: true, passwordEnabled: true }
  })

  route('POST', '/settings/token', 'Create a new API token for the CLI (the old one stops working)', (event) => {
    rotateToken()
    audit(actorOf(event), 'settings.token.rotate', null)
    return { ok: true, tokenFile: TOKEN_FILE }
  })

  route('POST', '/settings/restart-panel', 'Restart the panel service (servers keep running)', (event) => {
    audit(actorOf(event), 'panel.restart', null)
    spawnDetached('systemd-run', ['--user', '--quiet', '--collect', '--on-active=2', 'systemctl', '--user', 'restart', 'craftdeck.service'])
    return { ok: true }
  })

  route('PUT', '/settings/extra-priority', 'Priorities of other tmux sessions (e.g. heavy programs that should get less CPU)', async (event) => {
    const b = await body<{ extraPriority: ExtraPriority[] }>(event)
    if (!Array.isArray(b.extraPriority)) throw createError({ statusCode: 400, statusMessage: 'extraPriority: list' })
    for (const e of b.extraPriority) if (!/^[\w\-]{1,40}$/.test(e.tmux)) throw createError({ statusCode: 400, statusMessage: 'Invalid tmux name' })
    updateConfig((c) => { c.extraPriority = b.extraPriority })
    audit(actorOf(event), 'settings.priority', null, b.extraPriority)
    return applyPriority()
  })
}
