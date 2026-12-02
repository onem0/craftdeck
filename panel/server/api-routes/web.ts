// Web pages of the servers (docs/web.md): the ports a server's process listens on and who may open them.
import bcrypt from 'bcryptjs'

async function portsView (s: ServerEntry) {
  const known = webPortsOf(s)
  const ports = await Promise.all((known.ports || []).map(async (p) => {
    const v = webSetting(s, p.port)
    return {
      port: p.port,
      address: p.address,
      http: await probeHttp(s, known.pid, p),
      auth: v.setting.auth,
      hasPassword: !!v.setting.passwordHash,
      from: v.from
    }
  }))
  // settings of ports that are not open right now (server stopped, plugin off)
  const c = getConfig()
  const keys = [s.id, ...(s.task ? [s.task.toLowerCase()] : [])]
  const saved = Object.entries(c.web.ports)
    .map(([k, v]) => { const i = k.lastIndexOf('/'); return { owner: k.slice(0, i), port: Number(k.slice(i + 1)), v } })
    .filter(x => keys.includes(x.owner) && !ports.some(p => p.port === x.port))
    .map(x => ({ port: x.port, auth: x.v.auth, hasPassword: !!x.v.passwordHash, from: x.owner === s.id ? 'server' : 'task' }))
  return {
    server: s.id,
    task: s.task || null,
    path: `/${s.id}/`,
    taskPath: s.task ? `/${s.task.toLowerCase()}/` : null,
    running: known.pid !== null,
    known: known.ports !== null,
    ports,
    saved
  }
}

export function registerWebRoutes (): void {
  route('GET', '/servers/:id/web', 'Web pages of a server: the TCP ports its process listens on (besides game/RCON), whether they answer HTTP, who may open them, and the web port settings', async (_e, p) => {
    const s = getServer(p.id!)
    return { ...webInfo(), ...(await portsView(s)) }
  })

  route('PUT', '/servers/:id/web/:port', 'Who may open a web page of the server (body: auth panel|password|public|off|default, password (for auth password), for: server|task – a setting for the task applies to all its services)', async (event, p) => {
    const s = getServer(p.id!)
    const port = Number(p.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw createError({ statusCode: 400, statusMessage: 'port 1..65535' })
    const b = await body<{ auth?: string; password?: string; for?: string }>(event)
    const scope = b.for === 'task' ? 'task' : 'server'
    if (scope === 'task' && !s.task) throw createError({ statusCode: 400, statusMessage: `${s.id} belongs to no task` })
    const key = `${scope === 'task' ? s.task!.toLowerCase() : s.id}/${port}`
    if (b.auth !== 'default' && !validWebAuth(b.auth)) throw createError({ statusCode: 400, statusMessage: 'auth: panel|password|public|off|default' })
    let hash: string | null = null
    if (b.auth === 'password') {
      if (b.password !== undefined && b.password !== '') {
        if (typeof b.password !== 'string' || b.password.length < 6 || b.password.length > 200) throw createError({ statusCode: 400, statusMessage: 'Password: 6 to 200 characters' })
        hash = await bcrypt.hash(b.password, 12)
      } else {
        hash = getConfig().web.ports[key]?.passwordHash || null
        if (!hash) throw createError({ statusCode: 400, statusMessage: 'password required' })
      }
    }
    updateConfig((c) => {
      if (b.auth === 'default') delete c.web.ports[key]
      else c.web.ports[key] = b.auth === 'password' ? { auth: 'password', passwordHash: hash } : { auth: b.auth as WebAuth }
    })
    audit(actorOf(event), 'web.port', s.id, { key, auth: b.auth, passwordChanged: b.auth === 'password' && !!b.password })
    return portsView(s)
  })

  route('POST', '/web/ticket', 'A one-time link (60 s) that logs the browser in for web pages with "panel password" access and opens one (body: to = /<server or task>/<port>/…; answer: url, relative to the web port)', async (event) => {
    const b = await body<{ to?: string }>(event)
    const url = createWebTicket(str(b.to, 'to', 2048))
    // the address of the panel for the "log in through the panel" link of the web port
    if (event.context.craftdeck?.source === 'ui') rememberPanelOrigin(getHeader(event, 'origin'))
    audit(actorOf(event), 'web.ticket', null, { to: String(b.to).split('?')[0] })
    return { url }
  })

  route('GET', '/webs', 'Web pages of all servers (ports, HTTP, who may open them) and the web port settings', async () => {
    const list = []
    for (const s of getConfig().servers) {
      const v = await portsView(s)
      if (v.ports.length || v.saved.length || !v.known) list.push(v)
    }
    return { ...webInfo(), servers: list }
  })
}
