// New Paper server wizard (a single persistent server outside of tasks) and removing servers (always archived).
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'

export interface NewServerInput {
  id: string
  name: string
  mcVersion: string
  memory: string // -Xmx, e.g. "2G"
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
    if (e.type === 'paper') s.add(Number(readProperties(e.dir)['rcon.port'] || 0))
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

function serverPropertiesText (o: NewServerInput, port: number, rconPort: number): string {
  const p: Record<string, string> = {
    'server-ip': '127.0.0.1',
    'server-port': String(port),
    'online-mode': o.registerVelocity === false ? 'true' : 'false',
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
    'network-compression-threshold': o.registerVelocity === false ? '256' : '-1',
    'enable-rcon': 'true',
    'rcon.port': String(rconPort),
    'rcon.password': randomBytes(24).toString('base64url'),
    'broadcast-rcon-to-ops': 'false',
    'enable-query': 'false',
    'accepts-transfers': 'false',
    'pause-when-empty-seconds': '-1'
  }
  return '#Minecraft server properties (created by craftdeck)\n' + Object.entries(p).map(([k, v]) => `${k}=${v}`).join('\n') + '\n'
}

function startShText (o: NewServerInput, hasProxy: boolean): string {
  const proxy = proxyServer()
  const lines = [
    '#!/usr/bin/env bash',
    `# ${o.name} – created by craftdeck. Started in tmux "${o.id}" (craftdeck server start ${o.id}).`,
    'cd "$(dirname "$0")"'
  ]
  if (hasProxy && proxy) {
    lines.push(`# Velocity modern forwarding secret (Paper takes it from the environment)`)
    lines.push(`export PAPER_VELOCITY_SECRET="$(cat ${shellQuote(join(proxy.dir, 'forwarding.secret'))})"`)
  }
  lines.push('chmod 600 server.properties config/paper-global.yml 2>/dev/null')
  lines.push(buildJavaLine({ xms: null, xmx: o.memory, flags: ['-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled'], jar: 'paper.jar', args: ['--nogui'] }))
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
  if (!/^\d+[MG]$/.test(o.memory)) throw createError({ statusCode: 400, statusMessage: 'memory like 2G or 1536M' })
  if (!/^[\w.\-]+$/.test(o.mcVersion)) throw createError({ statusCode: 400, statusMessage: 'Invalid version' })
  oneLine(o.name, 60)
  const dir = join(expandHome(getConfig().network.newServerBaseDir), `minecraft-${o.id}`)
  if (existsSync(dir)) throw createError({ statusCode: 409, statusMessage: `${dir} already exists` })
  const ports = suggestPorts()
  const port = o.port || ports.port
  if (usedPorts().has(port)) throw createError({ statusCode: 409, statusMessage: `Port ${port} is in use` })

  return startJob('server.create', o.id, who, async (job) => {
    const proxy = proxyServer()
    const useProxy = o.registerVelocity !== false && !!proxy
    mkdirSync(join(dir, 'plugins'), { recursive: true })
    jobLog(job, `Directory ${dir}`)
    await downloadServerJar('paper', o.mcVersion, join(dir, 'paper.jar'), job)
    writeFileSync(join(dir, 'eula.txt'), `# accepted in the craftdeck wizard on ${new Date().toISOString()}\neula=true\n`)
    writeFileSync(join(dir, 'server.properties'), serverPropertiesText(o, port, ports.rconPort), { mode: 0o600 })
    writeFileSync(join(dir, 'start.sh'), startShText(o, useProxy), { mode: 0o755 })

    // Paper config: copy paper-global.yml from a Paper server with the same version, otherwise generate it with a first start
    const twins = getConfig().servers.filter(s => s.type === 'paper' && serverVersion(s)?.startsWith(o.mcVersion + '-') && existsSync(join(s.dir, 'config', 'paper-global.yml')))
    const twin = twins.find(s => s.role === 'main') || twins.find(s => s.role !== 'lobby') || twins[0]
    const entry: ServerEntry = { id: o.id, name: o.name, type: 'paper', role: 'server', dir, tmux: o.id, port, velocityName: useProxy ? o.id : undefined, rconPort: ports.rconPort, autostart: !!o.autostart, priority: { weight: 100 } }
    if (twin) {
      mkdirSync(join(dir, 'config'), { recursive: true })
      copyFileSync(join(twin.dir, 'config', 'paper-global.yml'), join(dir, 'config', 'paper-global.yml'))
      patchPaperGlobal(join(dir, 'config', 'paper-global.yml'), useProxy)
      jobLog(job, `paper-global.yml taken from ${twin.name}`)
    }
    updateConfig(c => { c.servers.push(entry) })
    jobLog(job, 'Registered in the panel')
    if (!twin) {
      jobLog(job, 'First start to generate the Paper configuration (only reachable on 127.0.0.1) …')
      await startServer(entry, job)
      await stopServer(entry, job, { warnSeconds: 0 })
      patchPaperGlobal(join(dir, 'config', 'paper-global.yml'), useProxy)
      jobLog(job, 'Velocity forwarding enabled in paper-global.yml')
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
    return { id: o.id, dir, port, rconPort: ports.rconPort }
  })
}

export function removeServer (id: string, confirm: string, who: Actor): Job {
  const s = getServer(id)
  if (confirm !== id) throw createError({ statusCode: 400, statusMessage: 'Type the server id to confirm' })
  if (s.type === 'velocity') throw createError({ statusCode: 400, statusMessage: 'The proxy cannot be removed here' })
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
  if (b.type !== 'paper' && b.type !== 'velocity') throw createError({ statusCode: 400, statusMessage: 'type: paper|velocity' })
  const dir = expandHome(String(b.dir || ''))
  if (!dir.startsWith('/') || !existsSync(dir)) throw createError({ statusCode: 400, statusMessage: 'dir must be an existing absolute path' })
  if (b.type === 'velocity' && proxyServer()) throw createError({ statusCode: 409, statusMessage: 'A Velocity proxy is already registered' })
  const port = Number(b.port || (b.type === 'paper' ? readProperties(dir)['server-port'] : 25565))
  const e: ServerEntry = {
    id: b.id,
    name: oneLine(b.name || b.id, 60),
    type: b.type,
    role: (['proxy', 'lobby', 'main', 'server'].includes(String(b.role)) ? b.role : b.type === 'velocity' ? 'proxy' : 'server') as ServerRole,
    dir,
    tmux: b.tmux && /^[\w-]{1,40}$/.test(b.tmux) ? b.tmux : b.id,
    port,
    velocityName: b.velocityName && /^[\w-]{1,32}$/.test(b.velocityName) ? b.velocityName : undefined,
    autostart: false
  }
  if (!existsSync(join(dir, 'start.sh'))) {
    // create a start.sh so the panel can start it (java line can be edited under JVM)
    const jar = b.type === 'velocity' ? 'velocity.jar' : 'paper.jar'
    writeFileSync(join(dir, 'start.sh'), `#!/usr/bin/env bash\n# created by craftdeck\ncd "$(dirname "$0")"\nexec java -Xmx${b.type === 'velocity' ? '512M' : '2G'} -jar ${jar}${b.type === 'paper' ? ' --nogui' : ''}\n`, { mode: 0o755 })
  }
  updateConfig(c => { c.servers.push(e) })
  return e
}
