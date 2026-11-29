// First run of a network – like CloudNet's setup, a fresh installation is a working network right away:
// - a default PROXY (Velocity, static task "Proxy", group "proxy", 1 service, autostart, port 25565 or the next free
//   one, online mode, modern forwarding with a generated secret in secrets/, the bridge) is created and started on
//   the first start of an EMPTY network. Static, because velocity.toml, the forwarding secret, the LuckPerms files
//   and bans of a proxy must survive restarts (dynamic services are rebuilt from templates on every start).
// - a default LOBBY (Paper, dynamic task "Lobby", fallback group "lobby", template lobby/default, min 1) is created
//   when the admin accepts the Minecraft EULA in the setup dialog / `craftdeck setup` – never automatically.
// Existing networks are never changed on their own: without a proxy they get a banner and the same dialog.
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join, relative } from 'node:path'

const SYSTEM_SETUP: Actor = { source: 'system', actor: 'setup' }

export function setupState (): SetupState {
  return { done: false, ...(getConfig().setup || {}) }
}

function saveSetup (patch: Partial<SetupState>): void {
  updateConfig(c => { c.setup = { ...setupState(), ...patch } })
}

export function isEmptyNetwork (): boolean {
  const c = getConfig()
  return !c.servers.length && !c.cloud.tasks.length && !c.cloud.groups.length
}

function proxyEntry (): ServerEntry | undefined {
  return getConfig().servers.find(s => s.type === 'velocity')
}

function fallbackGroup (): GroupEntry | undefined {
  return cloud().groups.find(g => g.fallback)
}

/** A fallback group that has a task (= players have a lobby to land in). */
function lobbyReady (): boolean {
  return cloud().groups.some(g => g.fallback && cloud().tasks.some(t => t.groups.includes(g.name)))
}

/** Addresses players can connect to (LAN/VPN IPv4 of this machine + the proxy port). */
export function connectAddresses (port: number): string[] {
  const out: string[] = []
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(`${a.address}:${port}`)
  }
  return out.length ? out : [`127.0.0.1:${port}`]
}

export function setupStatus () {
  const st = setupState()
  const proxy = proxyEntry()
  const lobby = fallbackGroup()
  const lobbyTask = lobby ? cloud().tasks.find(t => t.groups.includes(lobby.name)) : undefined
  return {
    // networks that already have a proxy and a fallback group count as set up (no hint, nothing to do)
    done: st.done || (!!proxy && lobbyReady()),
    eulaAccepted: !!st.eulaAcceptedAt,
    emptyNetwork: isEmptyNetwork(),
    noProxy: !proxy,
    bootstrapError: st.bootstrapError || null,
    bootstrapping: !!bootstrapJob,
    proxy: proxy ? { id: proxy.id, port: proxy.port, running: !!javaPid(proxy.dir), createdBySetup: !!st.proxyCreated, addresses: connectAddresses(proxy.port) } : null,
    lobby: lobby ? { group: lobby.name, task: lobbyTask?.name || null, running: lobbyTask ? servicesOf(lobbyTask.name).filter(s => javaPid(s.dir)).length : 0 } : null,
    // what the dialog still has to do
    needsProxy: !proxy,
    needsLobby: !lobbyReady(),
    suggestedPort: freeGamePort(25565),
    permissions: { enabled: permissionsConfig().enabled }
  }
}

/** 25565, or the next port that is neither listening nor used by a registered server. */
export function freeGamePort (start: number): number {
  const used = new Set(getConfig().servers.map(s => s.port))
  for (let p = start; p < start + 200; p++) if (!used.has(p) && !isListening(p)) return p
  throw createError({ statusCode: 409, statusMessage: `no free port from ${start}` })
}

async function newestStable (project: 'velocity' | 'paper'): Promise<{ version: string; build: number }> {
  const groups = await fillVersions(project)
  const versions = groups.flatMap(g => g.versions).filter(v => /^\d+(\.\d+)*$/.test(v))
  versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
  for (const v of versions.slice(0, 6)) {
    const b = (await fillBuilds(project, v)).filter(x => x.channel === 'STABLE').sort((x, y) => y.id - x.id)[0]
    if (b) return { version: v, build: b.id }
  }
  throw createError({ statusCode: 502, statusMessage: `no stable ${project} build found` })
}

async function javaOk (): Promise<boolean> {
  return (await tryRun('java', ['-version'], { timeout: 20000 })).ok
}

function velocityToml (port: number, secretRel: string): string {
  return `# craftdeck default proxy – created by the craftdeck setup. Servers are added by the craftdeck bridge.
config-version = "2.9"
bind = "0.0.0.0:${port}"
motd = "<#7bd3ff>A craftdeck network"
show-max-players = 100
online-mode = true
force-key-authentication = true
prevent-client-proxy-connections = false
player-info-forwarding-mode = "modern"
forwarding-secret-file = "${secretRel}"
announce-forge = false
kick-existing-players = false
sample-players-in-ping = false
enable-player-address-logging = true

[ping-passthrough]
version = false
players = false
description = false
favicon = false
modinfo = false

[packet-limiter]
interval = 7
packets-per-second = -1
bytes-per-second = -1
decompressed-bytes-per-second = 5242880

[servers]
try = []

[forced-hosts]

[advanced]
compression-threshold = 256
compression-level = -1
login-ratelimit = 3000
connection-timeout = 5000
read-timeout = 30000
haproxy-protocol = false
tcp-fast-open = false
bungee-plugin-message-channel = false
show-ping-requests = false
failover-on-unexpected-server-disconnect = true
announce-proxy-commands = true
log-command-executions = false
log-player-connections = true
accepts-transfers = false

[query]
enabled = false
port = ${port}
map = "Velocity"
show-plugins = false
`
}

let bootstrapJob: string | null = null

/** Creates (and starts) the default proxy: static task "Proxy", group "proxy". */
export function createDefaultProxy (o: { port?: number }, who: Actor): Job {
  if (proxyEntry()) throw createError({ statusCode: 409, statusMessage: 'there is a proxy already' })
  if (bootstrapJob) throw createError({ statusCode: 409, statusMessage: 'the default proxy is being created' })
  const job = startJob('setup.proxy', 'proxy', who, async (job) => {
    try {
      if (!(await javaOk())) throw new Error('Java is not installed (Velocity and Paper need Java 21 or newer)')
      const port = o.port ? Number(o.port) : freeGamePort(25565)
      if (!(port >= 1024 && port < 65536) || isListening(port)) throw new Error(`port ${port} is not free`)
      const { version } = await newestStable('velocity')
      jobLog(job, `Velocity ${version}, port ${port}${port !== 25565 ? ' (25565 is in use)' : ''}`)
      const node = cloud().nodes[0]!
      const dir = join(node.servicesDir, 'static', 'proxy')
      if (existsSync(dir) && readdirSync(dir).length) throw new Error(`${dir} exists and is not empty`)
      mkdirSync(join(dir, 'plugins'), { recursive: true, mode: 0o700 })
      // forwarding secret in secrets/ (mode 600); velocity.toml points to it with a relative path
      const secretDir = join(CRAFTDECK_HOME, 'secrets')
      mkdirSync(secretDir, { recursive: true, mode: 0o700 })
      const secret = join(secretDir, 'forwarding.secret')
      if (!existsSync(secret)) writeFileSync(secret, randomBytes(18).toString('base64url'), { mode: 0o600 })
      chmodSync(secret, 0o600)
      writeFileSync(join(dir, 'velocity.toml'), velocityToml(port, relative(dir, secret)), { mode: 0o600 })
      const jar = await ensureJar('velocity', version, undefined, job)
      linkOrCopy(jar.jar, join(dir, 'velocity.jar'))
      installBridge(dir, 'velocity', 'proxy', job)
      writeFileSync(join(dir, 'start.sh'), [
        '#!/usr/bin/env bash',
        '# craftdeck default proxy (static task "Proxy")',
        'cd "$(dirname "$0")"',
        '[ -f .craftdeck/env ] && { set -a; . ./.craftdeck/env; set +a; }',
        'java -Xms256M -Xmx512M -XX:+UseG1GC -XX:+ParallelRefProcEnabled -jar velocity.jar',
        'code=$?',
        'mkdir -p .craftdeck && echo "$code $(date +%s)" > .craftdeck/last-exit',
        'exit $code'
      ].join('\n') + '\n', { mode: 0o755 })
      const entry: ServerEntry = {
        id: 'proxy', name: 'Proxy', type: 'velocity', role: 'proxy', dir, tmux: tmuxName('proxy'), port,
        task: 'Proxy', group: 'proxy', node: node.id, dynamic: false, desired: 'running', createdAt: new Date().toISOString(), autostart: true
      }
      updateConfig(c => { c.servers.push(entry) })
      if (!cloud().groups.some(g => g.name === 'proxy')) saveGroup(validateGroup({ name: 'proxy' }))
      saveTask(validateTask({ name: 'Proxy', type: 'velocity', version, memory: '512M', groups: ['proxy'], static: true, staticServiceId: 'proxy', minServices: 1, maxServices: 1, autostart: true }))
      saveSetup({ proxyCreated: true, bootstrapError: null })
      networkChanged()
      await startService(getServer('proxy'), job)
      jobLog(job, `proxy is running – players connect to ${connectAddresses(port).join(' or ')}`)
      return { port, version, addresses: connectAddresses(port) }
    } catch (e: any) {
      saveSetup({ bootstrapError: e.message })
      throw e
    } finally {
      bootstrapJob = null
    }
  })
  bootstrapJob = job.id
  return job
}

/** On the first start of an EMPTY network: create the default proxy (nothing happens for existing networks). */
export function bootstrapOnStart (): void {
  const st = setupState()
  if (st.done || st.proxyCreated || !isEmptyNetwork()) return
  setTimeout(() => {
    if (!isEmptyNetwork()) return
    try { createDefaultProxy({}, SYSTEM_SETUP) } catch (e: any) { console.error('[craftdeck] default proxy:', e.message) }
  }, 3000).unref()
}

export interface SetupInput { eula: boolean; proxyPort?: number; lobbyMemory?: string; createProxy?: boolean }

/**
 * The setup dialog: the admin accepts the Minecraft EULA (https://aka.ms/MinecraftEULA); craftdeck creates what is
 * missing (default proxy, lobby group + template + task) and marks the setup as done.
 */
export function completeSetup (o: SetupInput, who: Actor): Job {
  if (o.eula !== true) throw createError({ statusCode: 400, statusMessage: 'the Minecraft EULA has to be accepted (eula: true) – https://aka.ms/MinecraftEULA' })
  const memory = String(o.lobbyMemory || '1G')
  if (!/^\d{1,6}[MG]$/.test(memory)) throw createError({ statusCode: 400, statusMessage: 'lobbyMemory: e.g. 1G or 768M' })
  return startJob('setup.complete', null, who, async (job) => {
    // the default proxy may still be starting (first start of the panel): wait for it before changing it
    if (bootstrapJob) {
      jobLog(job, 'waiting for the default proxy to be ready …')
      const bj = getJob(bootstrapJob)
      while (bj.state === 'running') await new Promise(r => setTimeout(r, 500))
    }
    // the proxy: create it if there is none, or move the default proxy to another port
    const proxy = proxyEntry()
    if (!proxy) {
      if (o.createProxy === false) jobLog(job, 'no proxy – skipped on request')
      else {
        const j = createDefaultProxy({ port: o.proxyPort }, who)
        while (j.state === 'running') await new Promise(r => setTimeout(r, 500))
        if (j.state === 'failed') throw new Error(`proxy: ${j.error}`)
        for (const l of j.log) jobLog(job, l.msg)
      }
    } else if (o.proxyPort && o.proxyPort !== proxy.port && setupState().proxyCreated) {
      const port = Number(o.proxyPort)
      if (!(port >= 1024 && port < 65536) || isListening(port)) throw new Error(`port ${port} is not free`)
      const f = join(proxy.dir, 'velocity.toml')
      writeFileSync(f, readFileSync(f, 'utf8').replace(/^bind = ".*"$/m, `bind = "0.0.0.0:${port}"`).replace(/^port = \d+$/m, `port = ${port}`))
      updateConfig(c => { const e = c.servers.find(x => x.id === proxy.id); if (e) e.port = port })
      jobLog(job, `proxy port -> ${port}`)
      if (javaPid(proxy.dir)) await restartServer(getServer(proxy.id), job, 0)
    }
    // the lobby: fallback group, template and a dynamic task (needs the EULA)
    let lobbyCreated = false
    if (!lobbyReady()) {
      const { version, build } = await newestStable('paper')
      const existing = fallbackGroup()
      const groupName = existing?.name || 'lobby'
      if (!existing) {
        if (!cloud().groups.some(g => g.name === 'lobby')) saveGroup(validateGroup({ name: 'lobby', fallback: true }))
        else { const g = cloud().groups.find(x => x.name === 'lobby')!; saveGroup(validateGroup({ fallback: true }, g)) }
      }
      const tdir = templateDir('lobby/default')
      if (!existsSync(tdir)) {
        mkdirSync(tdir, { recursive: true, mode: 0o700 })
        writeFileSync(join(tdir, 'server.properties'), 'motd=craftdeck lobby\nmax-players=100\nspawn-protection=0\nallow-flight=true\n')
      }
      saveTask(validateTask({
        name: cloud().tasks.some(t => t.name === 'Lobby') ? `Lobby${Date.now() % 1000}` : 'Lobby', type: 'paper', version, build, memory, groups: [groupName], templates: ['lobby/default'], static: false,
        minServices: 1, maxServices: 3, autostart: true, eula: true,
        autoscale: { enabled: true, playersPerService: 50, scaleUpAt: 0.8, scaleDownAfterMinutes: 10 }
      } as any))
      jobLog(job, `lobby: group "${groupName}" (fallback), template lobby/default, Paper ${version}, ${memory} – the first service starts in a moment`)
      saveSetup({ lobbyCreated: true })
      lobbyCreated = true
    }
    saveSetup({ done: true, eulaAcceptedAt: new Date().toISOString() })
    networkChanged()
    const p = proxyEntry()
    return { addresses: p ? connectAddresses(p.port) : [], lobbyCreated }
  })
}
