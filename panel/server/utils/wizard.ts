// New server wizard (a single persistent server outside of tasks – Paper, Purpur, Folia, Fabric or vanilla) and
// removing servers (always archived).
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'

export interface NewServerInput {
  id: string
  name: string
  type?: ServerType // default paper
  mcVersion: string
  memory: string // -Xmx, e.g. "2G" or "512M"
  port?: number
  motd?: string
  maxPlayers?: number
  gamemode?: 'survival' | 'creative' | 'adventure' | 'spectator'
  difficulty?: 'peaceful' | 'easy' | 'normal' | 'hard'
  seed?: string
  levelType?: string
  viewDistance?: number
  registerVelocity?: boolean
  addToTry?: boolean
  autostart?: boolean
  eula: boolean
}

function usedPorts (): Set<number> {
  const s = new Set<number>(listeningPorts().map(p => p.port))
  for (const e of getConfig().servers) {
    s.add(e.port)
    if (e.rconPort) s.add(e.rconPort)
    if (isGameServer(e) && existsSync(e.dir)) s.add(Number(readProperties(e.dir)['rcon.port'] || 0))
  }
  return s
}

export function suggestPorts (): { port: number; rconPort: number } {
  const used = usedPorts()
  let port = getConfig().network.portRangeStart
  while (used.has(port)) port++
  used.add(port)
  let rconPort = 25575
  while (used.has(rconPort)) rconPort++
  return { port, rconPort }
}

function serverPropertiesText (o: NewServerInput, port: number, rconPort: number, useProxy: boolean): string {
  const p: Record<string, string> = {
    // behind the proxy: only reachable through it; otherwise an ordinary server that players connect to directly
    'server-ip': useProxy ? '127.0.0.1' : '',
    'server-port': String(port),
    'online-mode': useProxy ? 'false' : 'true',
    'enforce-secure-profile': 'true',
    'white-list': 'false',
    motd: o.motd || o.name,
    'max-players': String(o.maxPlayers || 20),
    gamemode: o.gamemode || 'survival',
    difficulty: o.difficulty || 'easy',
    'level-name': 'world',
    'level-seed': o.seed || '',
    'level-type': o.levelType || 'minecraft:normal',
    'view-distance': String(o.viewDistance || 8),
    'simulation-distance': String(Math.min(o.viewDistance || 8, 6)),
    'network-compression-threshold': useProxy ? '-1' : '256',
    // RCON listens on server-ip: a server on all interfaces gets none (the panel uses its console), so RCON never
    // listens on a public address
    'enable-rcon': useProxy ? 'true' : 'false',
    ...(useProxy ? { 'rcon.port': String(rconPort), 'rcon.password': randomBytes(24).toString('base64url'), 'broadcast-rcon-to-ops': 'false' } : {}),
    'enable-query': 'false',
    'accepts-transfers': 'false',
    'pause-when-empty-seconds': '-1'
  }
  return '#Minecraft server properties (created by craftdeck)\n' + Object.entries(p).map(([k, v]) => `${k}=${v}`).join('\n') + '\n'
}

function startShText (o: NewServerInput, type: ServerType, memory: string, hasProxy: boolean): string {
  const proxy = proxyServer()
  const sw = software(type)
  const lines = [
    '#!/usr/bin/env bash',
    `# ${o.name} (${sw.label}) – created by craftdeck. Started in tmux "${o.id}" (craftdeck server start ${o.id}).`,
    'cd "$(dirname "$0")"'
  ]
  if (hasProxy && proxy) {
    lines.push(`# Velocity modern forwarding secret (${sw.forwarding === 'fabric' ? 'FabricProxy-Lite' : sw.label} takes it from the environment)`)
    lines.push(...forwardingEnv(type, proxySecretFile(proxy)))
  }
  lines.push(`chmod 600 server.properties${sw.paperConfig ? ' config/paper-global.yml' : ''} 2>/dev/null`)
  lines.push(buildJavaLine({ xms: null, xmx: memory, flags: ['-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled'], jar: sw.jar, args: sw.args }))
  return lines.join('\n') + '\n'
}

function patchPaperGlobal (file: string, velocity: boolean): void {
  if (!existsSync(file)) return
  let t = readFileSync(file, 'utf8')
  t = t.replace(/(\n  velocity:\n    enabled: )(true|false)(\n    online-mode: )(true|false)(\n    secret: )([^\n]*)/, (_m, a, _b, c, _d, e) => `${a}${velocity}${c}true${e}''`)
  t = t.replace(/\n  enable-nether: false/, '\n  enable-nether: true')
  writeFileSync(file, t, { mode: 0o600 })
  chmodSync(file, 0o600)
}

export function createServer (o: NewServerInput, who: Actor): Job {
  if (!/^[a-z][a-z0-9-]{1,20}$/.test(o.id)) throw createError({ statusCode: 400, statusMessage: 'id: lower case letters, digits, "-" (2–21 chars)' })
  if (getConfig().servers.some(s => s.id === o.id || s.tmux === o.id)) throw createError({ statusCode: 409, statusMessage: 'This id is already in use' })
  if (!o.eula) throw createError({ statusCode: 400, statusMessage: 'The Minecraft EULA must be accepted (https://aka.ms/MinecraftEULA)' })
  const type: ServerType = o.type ?? 'paper'
  if (!isServerType(type) || isProxyType(type)) throw createError({ statusCode: 400, statusMessage: `type: ${SERVER_TYPES.filter(t => !isProxyType(t)).join('|')}` })
  const sw = software(type)
  const memory = normalizeMemory(o.memory)
  if (!memory) throw createError({ statusCode: 400, statusMessage: MEMORY_HINT })
  if (!/^[\w.\-]{1,32}$/.test(String(o.mcVersion))) throw createError({ statusCode: 400, statusMessage: 'Invalid version' })
  oneLine(o.name, 60)
  const dir = join(expandHome(getConfig().network.newServerBaseDir), `minecraft-${o.id}`)
  if (existsSync(dir)) throw createError({ statusCode: 409, statusMessage: `${dir} already exists` })
  const ports = suggestPorts()
  const port = o.port || ports.port
  if (usedPorts().has(port)) throw createError({ statusCode: 409, statusMessage: `Port ${port} is in use` })

  return startJob('server.create', o.id, who, async (job) => {
    const proxy = proxyServer()
    // vanilla has no proxy forwarding: always its own server
    const useProxy = o.registerVelocity !== false && !!proxy && behindProxy(type)
    if (o.registerVelocity !== false && proxy && !useProxy) jobLog(job, `${sw.label} cannot sit behind Velocity – the server is reachable directly on port ${port} (online-mode)`)
    if (!useProxy) jobLog(job, 'Listens on all interfaces, so it gets no RCON (RCON only ever listens on 127.0.0.1) – the panel sends commands to its console')
    mkdirSync(dir, { recursive: true })
    if (sw.addons) mkdirSync(join(dir, sw.addons.dir), { recursive: true })
    jobLog(job, `Directory ${dir}`)
    const jar = await ensureJar(type, o.mcVersion, undefined, job)
    installServerJar(dir, jar, true)
    jobLog(job, `${sw.label} ${o.mcVersion}${sw.builds ? ` build ${jar.build}` : type === 'fabric' ? ` (loader ${jar.build})` : ''} in ${sw.jar}`)
    if (useProxy && sw.forwarding === 'fabric') await ensureFabricMods(dir, o.mcVersion, FABRIC_PROXY_MODS, job)
    writeFileSync(join(dir, 'eula.txt'), `# accepted in the craftdeck wizard on ${new Date().toISOString()}\neula=true\n`)
    writeFileSync(join(dir, 'server.properties'), serverPropertiesText(o, port, ports.rconPort, useProxy), { mode: 0o600 })
    writeFileSync(join(dir, 'start.sh'), startShText(o, type, memory, useProxy), { mode: 0o755 })

    const entry: ServerEntry = { id: o.id, name: o.name, type, role: 'server', dir, tmux: o.id, port, velocityName: useProxy ? o.id : undefined, rconPort: useProxy ? ports.rconPort : undefined, autostart: !!o.autostart, priority: { weight: 100 } }
    // Paper config (Paper, Purpur, Folia): copy paper-global.yml from a server of the same software and version,
    // otherwise generate it with a first start
    const twins = sw.paperConfig ? getConfig().servers.filter(s => s.type === type && serverVersion(s)?.startsWith(o.mcVersion + '-') && existsSync(join(s.dir, 'config', 'paper-global.yml'))) : []
    const twin = twins.find(s => s.role === 'main') || twins.find(s => s.role !== 'lobby') || twins[0]
    if (twin) {
      mkdirSync(join(dir, 'config'), { recursive: true })
      copyFileSync(join(twin.dir, 'config', 'paper-global.yml'), join(dir, 'config', 'paper-global.yml'))
      patchPaperGlobal(join(dir, 'config', 'paper-global.yml'), useProxy)
      jobLog(job, `paper-global.yml taken from ${twin.name}`)
    }
    updateConfig(c => { c.servers.push(entry) })
    jobLog(job, 'Registered in the panel')
    if (sw.paperConfig && !twin) {
      jobLog(job, `First start to generate the ${sw.label} configuration …`)
      await startServer(entry, job)
      await stopServer(entry, job, { warnSeconds: 0 })
      patchPaperGlobal(join(dir, 'config', 'paper-global.yml'), useProxy)
      if (useProxy) jobLog(job, 'Velocity forwarding enabled in paper-global.yml')
    }
    if (useProxy && proxy) {
      const vt = readVelocityToml(proxy)!
      const servers = { ...vt.servers, [o.id]: `127.0.0.1:${port}` }
      writeVelocityToml(proxy, { servers, tryOrder: o.addToTry ? [...vt.tryOrder, o.id] : vt.tryOrder })
      if (javaPid(proxy.dir)) {
        await sendConsole(proxy, 'velocity reload')
      }
      jobLog(job, `Added to velocity.toml as "${o.id}"${o.addToTry ? ' (try list)' : ''}`)
    }
    return { id: o.id, type, dir, port, rconPort: useProxy ? ports.rconPort : null, behindProxy: useProxy }
  })
}

export function removeServer (id: string, confirm: string, who: Actor): Job {
  const s = getServer(id)
  if (confirm !== id) throw createError({ statusCode: 400, statusMessage: 'Type the server id to confirm' })
  if (isProxyType(s.type)) throw createError({ statusCode: 400, statusMessage: 'The proxy cannot be removed here' })
  const rn = remoteNodeOf(s)
  if (rn) {
    // a service on a remote node: stop it, then delete it like the cloud does (dynamic: folder removed, static: folder
    // archived on the node) – the manager leaves it alone meanwhile
    return startJob('server.remove', id, who, async (job) => {
      serviceOps.add(s.id)
      try {
        await stopServer(s, job, {})
        await deleteService(getServer(s.id), job)
      } finally {
        serviceOps.delete(s.id)
      }
      const task = s.task ? cloud().tasks.find(t => t.name === s.task) : undefined
      if (task && task.minServices > 0 && task.enabled !== false) jobLog(job, `task ${task.name} keeps ${task.minServices} service(s) running – the cloud starts a fresh one; set its minServices to 0 to stop that`)
      return { node: rn.id }
    })
  }
  return startJob('server.remove', id, who, async (job) => {
    await stopServer(s, job, {})
    const proxy = proxyServer()
    if (proxy && s.velocityName) {
      const vt = readVelocityToml(proxy)
      if (vt && s.velocityName in vt.servers) {
        const servers = { ...vt.servers }
        delete servers[s.velocityName]
        writeVelocityToml(proxy, { servers, tryOrder: vt.tryOrder.filter(t => t !== s.velocityName) })
        jobLog(job, 'Removed from velocity.toml')
      }
      if (javaPid(proxy.dir)) await sendConsole(proxy, 'velocity reload')
    }
    if (await tmuxHasSession(s.tmux)) await tryRun('tmux', ['kill-session', '-t', `=${s.tmux}`])
    const dest = join(ARCHIVE_DIR, 'servers', `${s.id}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`)
    mkdirSync(join(dest, '..'), { recursive: true })
    renameSync(s.dir, dest)
    jobLog(job, `Server directory archived to ${dest}`)
    updateConfig(c => { c.servers = c.servers.filter(x => x.id !== id) })
    return { archived: dest }
  })
}

/** Adds an existing server directory to the registry (nothing is changed on disk). */
export function registerExisting (b: Partial<ServerEntry>): ServerEntry {
  if (!b.id || !/^[a-z][a-z0-9-]{1,20}$/.test(b.id)) throw createError({ statusCode: 400, statusMessage: 'id: lower case letters, digits, "-"' })
  if (getConfig().servers.some(s => s.id === b.id)) throw createError({ statusCode: 409, statusMessage: 'id already registered' })
  if (!isServerType(b.type)) throw createError({ statusCode: 400, statusMessage: `type: ${SERVER_TYPES.join('|')}` })
  const sw = software(b.type)
  const dir = expandHome(String(b.dir || ''))
  if (!dir.startsWith('/') || !existsSync(dir)) throw createError({ statusCode: 400, statusMessage: 'dir must be an existing absolute path' })
  if (sw.kind === 'proxy' && proxyServer()) throw createError({ statusCode: 409, statusMessage: 'A Velocity proxy is already registered' })
  const port = Number(b.port || (sw.kind === 'server' ? readProperties(dir)['server-port'] : 25565))
  const e: ServerEntry = {
    id: b.id,
    name: oneLine(b.name || b.id, 60),
    type: b.type,
    role: (['proxy', 'lobby', 'main', 'server'].includes(String(b.role)) ? b.role : sw.kind === 'proxy' ? 'proxy' : 'server') as ServerRole,
    dir,
    tmux: b.tmux && /^[\w-]{1,40}$/.test(b.tmux) ? b.tmux : b.id,
    port,
    velocityName: b.velocityName && /^[\w-]{1,32}$/.test(b.velocityName) ? b.velocityName : undefined,
    autostart: false
  }
  if (!existsSync(join(dir, 'start.sh'))) {
    // create a start.sh so the panel can start it (java line can be edited under JVM)
    // the jar: the usual name of the software, or the only jar in the folder
    const jars = readdirSync(dir).filter(f => /^[\w.\-+]+\.jar$/.test(f))
    const jar = existsSync(join(dir, sw.jar)) || jars.length !== 1 ? sw.jar : jars[0]!
    writeFileSync(join(dir, 'start.sh'), '#!/usr/bin/env bash\n# created by craftdeck\ncd "$(dirname "$0")"\n' + buildJavaLine({ xms: null, xmx: sw.kind === 'proxy' ? '512M' : '2G', flags: [], jar, args: sw.args }) + '\n', { mode: 0o755 })
  }
  updateConfig(c => { c.servers.push(e) })
  return e
}
