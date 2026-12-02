// Services: preparing (templates, jar, ports, RCON, start.sh), starting, stopping, deleting and copying back
// into templates. A service is a ServerEntry with a task, so every server page of the panel works for it.
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, readdirSync, renameSync, lstatSync, chmodSync, copyFileSync, cpSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { homedir } from 'node:os'

/** Service ids with a running operation (prepare/start/stop/delete) – the manager leaves them alone. */
export const serviceOps = new Set<string>()
/** Transient states the process alone does not show. */
const transient = new Map<string, { state: ServiceState; since: number }>()
const reservedPorts = new Map<string, Set<number>>() // node -> ports of services being prepared

export type ServiceState = 'prepared' | 'starting' | 'running' | 'stopping' | 'stopped' | 'crashed' | 'unreachable'

export function setTransient (id: string, state: ServiceState | null): void {
  if (state) transient.set(id, { state, since: Date.now() })
  else transient.delete(id)
}

export function serviceState (s: ServerEntry): ServiceState {
  const t = transient.get(s.id)
  // a remote node the panel cannot reach: its services are neither running nor stopped as far as the panel knows
  if (!serverKnown(s)) return t?.state === 'prepared' || t?.state === 'starting' ? t.state : 'unreachable'
  const pid = pidOf(s)
  if (t?.state === 'stopping' && pid) return 'stopping'
  if (pid) return readyOf(s) ? 'running' : 'starting'
  if (t?.state === 'prepared' || t?.state === 'starting') return t.state
  if (t?.state === 'crashed') return 'crashed'
  return 'stopped'
}

/** Ports in use on a node: listening ports of that machine, ports of the servers registered there, reserved ones. */
function usedPorts (node: NodeEntry): Set<number> {
  const remote = !!node.remote
  const used = new Set<number>(remote ? remotePorts(node.id) : listeningPorts().map(p => p.port))
  for (const e of getConfig().servers) {
    if (remote !== isRemote(e) || (remote && e.node !== node.id)) continue
    used.add(e.port)
    if (e.rconPort) used.add(e.rconPort)
    if (!remote && isGameServer(e) && existsSync(e.dir)) used.add(Number(readProperties(e.dir)['rcon.port'] || 0))
  }
  for (const p of reservedPorts.get(node.id) || []) used.add(p)
  return used
}

function freePort (range: [number, number], used: Set<number>): number {
  for (let p = range[0]; p <= range[1]; p++) if (!used.has(p)) { used.add(p); return p }
  throw new Error(`no free port in ${range[0]}–${range[1]}`)
}

/** Services being prepared per task, and the ids they took – a second prepare (manager, restart, API) never gets the same. */
const preparing = new Map<string, number>()
const reservedIds = new Set<string>()

/** How many services of a task are being prepared right now (they count against maxServices and minServices). */
export function preparingFor (task: string): number {
  return preparing.get(task) || 0
}

function nextId (task: TaskEntry): { id: string; index: number } {
  const taken = new Set([...getConfig().servers.map(s => s.id), ...reservedIds])
  const base = task.name.toLowerCase()
  for (let i = 1; i < 1000; i++) if (!taken.has(`${base}-${i}`)) return { id: `${base}-${i}`, index: i }
  throw new Error('too many services')
}

/**
 * tmux session of a service: "<tmuxPrefix>-<id>" when the node sets a prefix, otherwise "cd-<id>" for the default home
 * and "cd<hash>-<id>" for other homes (several nodes on one machine never share session names).
 */
export function tmuxName (id: string, node: NodeEntry = localNode()): string {
  const prefix = node?.tmuxPrefix
  if (prefix && /^[a-z0-9][a-z0-9_-]{0,15}$/i.test(prefix)) return `${prefix}-${id}`
  if (node?.remote) return `cd-${id}`
  const def = join(homedir(), '.craftdeck')
  if (CRAFTDECK_HOME === def) return `cd-${id}`
  return `cd${createHash('sha1').update(CRAFTDECK_HOME).digest('hex').slice(0, 4)}-${id}`
}

/** Memory of all services that count against the node's budget: static ones always (they have priority), dynamic ones while they should run. */
export function nodeUsageMb (nodeId: string): { usedMb: number; services: number } {
  let usedMb = 0, services = 0
  const tasks = cloud().tasks
  for (const s of getConfig().servers) {
    if ((s.node || 'local') !== nodeId) continue
    const t = s.task ? tasks.find(x => x.name === s.task) : undefined
    const mem = memoryMb(jvmOf(s)?.xmx || t?.memory || null)
    if (!s.task) { usedMb += mem; continue } // a plain registered server (no task) counts as reserved
    if (!s.dynamic || s.desired === 'running' || pidOf(s)) { usedMb += mem; services++ }
  }
  return { usedMb, services }
}

export function fitsBudget (task: TaskEntry): { ok: boolean; reason?: string } {
  const n = getNode(task.node)
  const u = nodeUsageMb(n.id)
  if (u.usedMb + memoryMb(task.memory) > n.ramBudgetMb) return { ok: false, reason: `RAM budget of node ${n.id}: ${u.usedMb} MB used + ${memoryMb(task.memory)} MB > ${n.ramBudgetMb} MB` }
  if (u.services >= n.maxServices) return { ok: false, reason: `node ${n.id} already runs ${u.services} services (max ${n.maxServices})` }
  return { ok: true }
}

function shq (v: string): string {
  return `'${v.replace(/'/g, `'\\''`)}'`
}

/** start.sh lines that hand the proxy's modern forwarding secret to a server (Paper config / FabricProxy-Lite read it from the environment). */
export function forwardingEnv (type: ServerType, secretFile: string): string[] {
  const q = shq(secretFile)
  switch (software(type).forwarding) {
    case 'paper': return [`export PAPER_VELOCITY_SECRET="$(cat ${q})"`]
    // hackMessageChain: no "chat validation" kicks when players switch servers
    case 'fabric': return [`export FABRIC_PROXY_SECRET="$(cat ${q})" FABRIC_PROXY_HACK_MESSAGE_CHAIN=true`]
    default: return []
  }
}

/** start.sh of a service, written from its task before every start (here or on the node agent). */
export function refreshStartSh (s: ServerEntry, task: TaskEntry): void {
  const sw = software(task.type)
  const groups = task.groups.map(g => cloud().groups.find(x => x.name === g)).filter(Boolean) as GroupEntry[]
  const flags = [...new Set([...groups.flatMap(g => g.jvmFlags), ...task.jvmFlags])]
  const lines = [
    '#!/usr/bin/env bash',
    `# craftdeck service ${s.name} (task ${task.name}) – written by craftdeck before every start; change the task instead.`,
    'cd "$(dirname "$0")"',
    '# network settings written by craftdeck (e.g. LuckPerms) – group/task env below may override them',
    '[ -f .craftdeck/env ] && { set -a; . ./.craftdeck/env; set +a; }',
    `export CRAFTDECK_SERVICE=${shq(s.id)} CRAFTDECK_TASK=${shq(task.name)} CRAFTDECK_GROUP=${shq(groups[0]?.name || '')} CRAFTDECK_NODE=${shq(task.node)}`
  ]
  // the proxy's modern forwarding secret (on a remote node: the copy the panel sent to its agent)
  const proxy = IS_AGENT ? null : proxyServer()
  const secret = IS_AGENT ? agentForwardingSecretFile() : proxy ? proxySecretFile(proxy) : null
  if (secret) lines.push(...forwardingEnv(task.type, secret))
  // a node agent may bring its own Java (installed with the node)
  if (IS_AGENT && process.env.CRAFTDECK_JAVA_HOME && /^\/[\w./-]+$/.test(process.env.CRAFTDECK_JAVA_HOME)) lines.push(`export PATH=${shq(process.env.CRAFTDECK_JAVA_HOME + '/bin')}:"$PATH"`)
  const env = { ...Object.assign({}, ...groups.map(g => g.env || {})), ...(task.env || {}) } as Record<string, string>
  for (const [k, v] of Object.entries(env)) lines.push(`export ${k}=${shq(v)}`)
  for (const f of task.envFiles) lines.push(`[ -f ${shq(f)} ] && { set -a; . ${shq(f)}; set +a; }`)
  if (sw.kind === 'server') lines.push(`chmod 600 server.properties${sw.paperConfig ? ' config/paper-global.yml' : ''} 2>/dev/null`)
  // not exec: the exit code tells the manager whether it was a clean stop or a crash
  lines.push(buildJavaLine({ xms: null, xmx: task.memory, flags, jar: sw.jar, args: sw.args }).replace(/^exec /, ''))
  lines.push('code=$?')
  lines.push('mkdir -p .craftdeck && echo "$code $(date +%s)" > .craftdeck/last-exit')
  lines.push('exit $code')
  writeFileSync(join(s.dir, 'start.sh'), lines.join('\n') + '\n', { mode: 0o755 })
  chmodSync(join(s.dir, 'start.sh'), 0o755)
  // Paper switches Velocity forwarding off (and saves that) when it once starts without the secret, e.g. before the
  // proxy existed – a service behind the proxy always gets it back
  if (sw.paperConfig && behindProxy(task.type)) ensurePaperVelocityConfig(s.dir)
}

export function ensurePaperVelocityConfig (dir: string): void {
  const f = join(dir, 'config', 'paper-global.yml')
  mkdirSync(join(dir, 'config'), { recursive: true })
  if (!existsSync(f)) {
    // Paper fills in all other keys on the first start
    writeFileSync(f, "proxies:\n  velocity:\n    enabled: true\n    online-mode: true\n    secret: ''\n", { mode: 0o600 })
    return
  }
  let t = readFileSync(f, 'utf8')
  t = t.replace(/(\n  velocity:\n    enabled: )(true|false)/, '$1true').replace(/(\n {4}secret: )[^\n]*/, "$1''")
  writeFileSync(f, t, { mode: 0o600 })
}

/**
 * Puts the server software into a folder: the jar (hard link to the cache) and, for Paperclip and Fabric, the shared
 * runtime (symlinks, unless a template brought its own folder). Used for services and, with copy=true, for the
 * self-contained servers of the wizard.
 */
export function installServerJar (dir: string, jar: CachedJar, copy = false): void {
  const sw = software(jar.project)
  const put = (src: string, dst: string) => { rmSync(dst, { force: true }); if (copy) copyFileSync(src, dst); else linkOrCopy(src, dst) }
  put(jar.jar, join(dir, sw.jar))
  if (!jar.runtime) return
  if (jar.project === 'fabric') put(join(jar.runtime, 'server.jar'), join(dir, 'server.jar'))
  for (const d of sw.paperclip ? ['libraries', 'versions', 'cache'] : ['libraries']) {
    const p = join(dir, d)
    const src = join(jar.runtime, d)
    if (!existsSync(src)) continue
    if (existsSync(p) && !lstatSync(p).isSymbolicLink()) continue // a template brought its own
    rmSync(p, { force: true, recursive: true })
    if (copy) cpSync(src, p, { recursive: true })
    else symlinkSync(src, p)
  }
}

/** Creates a new service of a task: id, ports and folder (here or on a remote node), then registers it. */
export async function prepareService (task: TaskEntry, job: Job): Promise<ServerEntry> {
  // counted before the first await: the cloud manager does not start another one for this task meanwhile
  preparing.set(task.name, preparingFor(task.name) + 1)
  try {
    return await prepareNew(task, job)
  } finally {
    const n = preparingFor(task.name) - 1
    if (n > 0) preparing.set(task.name, n)
    else preparing.delete(task.name)
  }
}

/** Adds a new service to the registry – never a second one with the same id. */
function register (entry: ServerEntry): void {
  updateConfig((c) => {
    if (c.servers.some(x => x.id === entry.id)) throw new Error(`a server with the id ${entry.id} exists already`)
    c.servers.push(entry)
  })
}

async function prepareNew (task: TaskEntry, job: Job): Promise<ServerEntry> {
  if (isProxyType(task.type)) throw new Error('The proxy is a static task with an existing folder – start its service instead')
  const sw = software(task.type)
  if (task.staticDir) throw new Error(`Task ${task.name} uses the existing folder ${task.staticDir} – start its service instead`)
  const node = getNode(task.node)
  if (node.remote) await refreshNode(node, true) // fresh ports of that machine (throws when it is not reachable)
  const { id, index } = nextId(task)
  reservedIds.add(id)
  const name = `${task.displayName || task.name}-${index}`
  const dynamic = !task.static
  const dir = dynamic ? join(serviceDirBase(node, true), `${id}-${randomBytes(3).toString('hex')}`) : join(serviceDirBase(node, false), id)
  const used = usedPorts(node)
  const port = freePort(node.portRange, used)
  const rconPort = freePort(node.rconPortRange, used)
  const reserved = reservedPorts.get(node.id) || new Set<number>()
  reservedPorts.set(node.id, reserved)
  reserved.add(port); reserved.add(rconPort)
  serviceOps.add(id)
  setTransient(id, 'prepared')
  const groups = task.groups.map(g => cloud().groups.find(x => x.name === g)).filter(Boolean) as GroupEntry[]
  const proxied = behindProxy(task.type)
  // RCON listens on server-ip: a service that players reach directly (vanilla, all interfaces) gets no RCON – the
  // panel uses its console instead, so RCON never listens on a public address
  const entry: ServerEntry = {
    id, name, type: task.type,
    role: groups.some(g => g.fallback) || task.groups[0] === 'lobby' ? 'lobby' : 'server',
    dir, tmux: tmuxName(id, node), port, rconPort: proxied ? rconPort : undefined, velocityName: proxied ? id : undefined,
    autostart: false, priority: task.priority, stopWarningSeconds: task.stopWarningSeconds ?? (dynamic ? 0 : undefined),
    task: task.name, group: task.groups[0], node: node.id, dynamic, desired: 'running',
    createdAt: new Date().toISOString(), mcVersion: task.version
  }
  let registered = false
  try {
    jobLog(job, `Preparing ${name} (${id}) in ${dir}${node.remote ? ` on node ${node.id}` : ''}`)
    if (node.remote) {
      // templates to the node first, then the agent builds the folder (it downloads the server jar itself)
      await syncTemplates(node, [...groups.flatMap(g => g.templates), ...task.templates], job)
      register(entry)
      registered = true
      await agentJob(node, `/agent/services/${encodeURIComponent(id)}/build`, {}, job)
    } else {
      await buildServiceDir(entry, task, job)
      register(entry)
      registered = true
      provisionService(entry)
    }
    jobLog(job, `${name}: ${sw.label} ${task.version}, port ${port}${proxied ? `, RCON ${rconPort} (password in server.properties, mode 600)` : ' (own server on all interfaces, online-mode – not behind the proxy; no RCON, commands go to its console)'}`)
    return entry
  } catch (e) {
    setTransient(id, null)
    if (node.remote) {
      if (registered) await agentRequest(node, 'POST', `/agent/services/${encodeURIComponent(id)}/remove`, { deployments: [] }).catch(() => {})
    } else if (dynamic) rmSync(dir, { recursive: true, force: true })
    if (registered) {
      updateConfig(c => { c.servers = c.servers.filter(x => x.id !== id) })
      revokeService(id)
    }
    throw e
  } finally {
    serviceOps.delete(id)
    reservedIds.delete(id)
    reserved.delete(port); reserved.delete(rconPort)
  }
}

/**
 * The folder of a service: templates (only into a new folder), server jar and runtime, bridge, LuckPerms, mods,
 * eula.txt, server.properties, Paper's Velocity config and start.sh. Runs where the folder is – on the panel machine
 * or, for a remote node, on its agent (with the templates the panel copied there).
 */
export async function buildServiceDir (entry: ServerEntry, task: TaskEntry, job: Job): Promise<void> {
  const sw = software(task.type)
  const node = getNode(task.node)
  const dir = entry.dir
  const jar = await ensureJar(task.type, task.version, task.build, job)
  const fresh = !existsSync(dir)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const groups = task.groups.map(g => cloud().groups.find(x => x.name === g)).filter(Boolean) as GroupEntry[]
  if (fresh) {
    for (const ref of [...groups.flatMap(g => g.templates), ...task.templates]) {
      const src = templateDir(ref)
      if (!existsSync(src)) { jobLog(job, `template ${ref} does not exist – skipped`); continue }
      const n = copyTree(src, dir, [], ['**/session.lock'])
      jobLog(job, `template ${ref}: ${n} files`)
    }
  }
  // server jar and the shared runtime (Paperclip libraries, Fabric loader)
  installServerJar(dir, jar)
  // the craftdeck bridge belongs into every service that can load it – like CloudNet's bridge module. Always the
  // one this program version ships: a bridge jar that came with a template is replaced.
  if (sw.bridge) installBridge(dir, sw.bridge, entry.id, job)
  else jobLog(job, `${sw.label}: no craftdeck bridge on the service (its plugins cannot use the SDK)`)
  if (permissionsConfig().enabled && sw.luckperms) await installLuckPerms(dir, sw.luckperms, entry.id, job)
  // Fabric behind the proxy: modern forwarding through FabricProxy-Lite
  const proxied = behindProxy(task.type)
  if (sw.forwarding === 'fabric') await ensureFabricMods(dir, task.version, FABRIC_PROXY_MODS, job)
  writeFileSync(join(dir, 'eula.txt'), '# accepted when the task was created in craftdeck (https://aka.ms/MinecraftEULA)\neula=true\n')
  // server.properties: template + group + task + managed values
  const props: Record<string, string> = {}
  for (const g of groups) Object.assign(props, g.properties)
  Object.assign(props, task.properties)
  // on a remote node RCON only on a loopback/private bind address (rconAllowedOn) – the agent reads the log otherwise
  const rconOn = proxied && !!entry.rconPort && (!IS_AGENT || rconAllowedOn(node))
  Object.assign(props, {
    // behind the proxy: only reachable on the node's bind address; vanilla services are their own public servers
    'server-ip': proxied ? serviceBindAddress(node) : '',
    'server-port': String(entry.port),
    'enable-rcon': rconOn ? 'true' : 'false',
    ...(rconOn ? { 'rcon.port': String(entry.rconPort), 'rcon.password': randomBytes(24).toString('base64url'), 'broadcast-rcon-to-ops': 'false' } : {}),
    'enable-query': 'false',
    'online-mode': proxied ? 'false' : 'true', // behind Velocity: modern forwarding does the authentication
    // no compression between proxy and service on the same machine; across the network (node agent) it stays on
    ...(proxied && !IS_AGENT ? { 'network-compression-threshold': '-1' } : {})
  })
  if (task.maxPlayers) props['max-players'] = String(task.maxPlayers)
  const spFile = join(dir, 'server.properties')
  const cur = existsSync(spFile) ? readFileSync(spFile, 'utf8') : '#Minecraft server properties (craftdeck service)\n'
  // new Minecraft versions write white-list=true into a fresh server.properties – keep it off unless a template,
  // group or task sets it (like the servers of the wizard; behind the proxy they are only reachable through it)
  if (!('white-list' in props) && !/^white-list=/m.test(cur)) props['white-list'] = 'false'
  writeFileSync(spFile, updatePropertiesText(cur, props), { mode: 0o600 })
  chmodSync(spFile, 0o600)
  if (sw.paperConfig) ensurePaperVelocityConfig(dir)
  refreshStartSh(entry, task)
}

export async function startService (s: ServerEntry, job: Job): Promise<void> {
  serviceOps.add(s.id)
  try {
    updateConfig(c => { const e = c.servers.find(x => x.id === s.id); if (e) e.desired = 'running' })
    if (!isRemote(s)) {
      const task = s.task ? cloud().tasks.find(t => t.name === s.task) : undefined
      // keep start.sh in line with the task (memory, flags, env files)
      if (task && !task.staticServiceId && !isProxyType(task.type) && existsSync(s.dir)) refreshStartSh(s, task)
      provisionService(s) // fresh SDK token for the bridge plugin
      rmSync(join(s.dir, '.craftdeck', 'last-exit'), { force: true })
    }
    setTransient(s.id, 'starting')
    emit('service.starting', { service: s.id, task: s.task || '', group: s.group || '' })
    // remote node: startServer hands it to the agent (start.sh, a fresh SDK token, tmux)
    await startServer(s, job)
    setTransient(s.id, null)
    emit('service.online', { service: s.id, task: s.task || '', group: s.group || '' })
  } catch (e) {
    setTransient(s.id, null)
    throw e
  } finally {
    serviceOps.delete(s.id)
  }
}

/** Stops a service; dynamic services are copied back (deployments) and deleted afterwards. */
export async function stopService (s: ServerEntry, job: Job, opts: { warnSeconds?: number; keep?: boolean } = {}): Promise<void> {
  serviceOps.add(s.id)
  try {
    updateConfig(c => { const e = c.servers.find(x => x.id === s.id); if (e) e.desired = 'stopped' })
    setTransient(s.id, 'stopping')
    await stopServer(s, job, { warnSeconds: opts.warnSeconds })
    setTransient(s.id, null)
    emit('service.stopped', { service: s.id, task: s.task || '', group: s.group || '' })
    if (s.dynamic && !opts.keep) await removeDynamic(s, job, true)
  } finally {
    setTransient(s.id, null)
    serviceOps.delete(s.id)
  }
}

/** Dynamic service gone (stopped or crashed): deployments back into templates, delete the folder, unregister. */
export async function removeDynamic (s: ServerEntry, job: Job | null, deploy: boolean): Promise<void> {
  const log = (m: string) => { if (job) jobLog(job, m); else console.log('[craftdeck] ' + m) }
  const task = s.task ? cloud().tasks.find(t => t.name === s.task) : undefined
  const rn = remoteNodeOf(s)
  if (rn) {
    // the agent copies the deployments into staging folders and deletes the service; the panel fetches them
    await refreshNode(rn, true)
    if (pidOf(s)) throw new Error(`${s.id} is still running`)
    const r = await agentRequest<{ staged: { template: string; dir: string; files: number }[]; deleted: boolean }>(rn, 'POST', `/agent/services/${encodeURIComponent(s.id)}/remove`, { deployments: deploy && task ? task.deployments : [] }, { timeoutMs: 600_000 })
    for (const st of r.staged) {
      try {
        await pullStaged(rn, st.dir, templateDir(st.template))
        log(`deployment: ${st.files} files from ${s.id} into template ${st.template}`)
      } catch (e: any) { log(`deployment into ${st.template} failed: ${e.message}`) }
      await agentRequest(rn, 'POST', '/agent/staging/clean', { dir: st.dir }).catch(() => {})
    }
    if (r.deleted) log(`folder of ${s.id} deleted on node ${rn.id}`)
  } else {
    if (javaPid(s.dir)) throw new Error(`${s.id} is still running`)
    if (deploy && task && existsSync(s.dir)) {
      for (const d of task.deployments) {
        try {
          const n = copyTree(s.dir, templateDir(d.template), d.includes, [...TEMPLATE_EXCLUDES, ...d.excludes])
          log(`deployment: ${n} files from ${s.id} into template ${d.template}`)
        } catch (e: any) { log(`deployment into ${d.template} failed: ${e.message}`) }
      }
    }
    if (await tmuxHasSession(s.tmux)) await tryRun('tmux', ['kill-session', '-t', `=${s.tmux}`])
    // only folders inside the node's tmp folder are deleted
    const node = cloud().nodes.find(n => n.id === (s.node || 'local'))
    const tmpBase = node ? serviceDirBase(node, true) : null
    if (tmpBase && s.dir.startsWith(tmpBase + '/') && existsSync(s.dir)) {
      rmSync(s.dir, { recursive: true, force: true })
      log(`folder of ${s.id} deleted`)
    }
  }
  updateConfig(c => { c.servers = c.servers.filter(x => x.id !== s.id) })
  revokeService(s.id)
  setTransient(s.id, null)
}

/** How a service ended: "clean" (stop command, exit code 0), "crash" or "unknown". */
export function exitKind (s: ServerEntry): 'clean' | 'crash' | 'unknown' {
  if (isRemote(s)) return remoteService(s)?.exit || 'unknown'
  const f = join(s.dir, '.craftdeck', 'last-exit')
  if (existsSync(f)) {
    const code = Number(readFileSync(f, 'utf8').trim().split(' ')[0])
    return code === 0 ? 'clean' : 'crash'
  }
  // servers with their own start.sh: look at the end of the log
  try {
    const log = readFileSync(join(s.dir, 'logs', 'latest.log'), 'utf8').slice(-4000)
    if (/Stopping server|Stopping the server|Closing Server|Shutting down the proxy|Goodbye/i.test(log)) return 'clean'
    return 'crash'
  } catch {
    return 'unknown'
  }
}

/** Deletes a stopped service (dynamic: folder removed; static: folder archived). */
export async function deleteService (s: ServerEntry, job: Job): Promise<void> {
  if (!s.task) throw new Error(`${s.id} is not a service`)
  const task = cloud().tasks.find(t => t.name === s.task)
  if (task?.staticServiceId === s.id || task?.staticDir) throw new Error(`${s.id} is the existing folder of task ${s.task} – it cannot be deleted here`)
  const rn = remoteNodeOf(s)
  if (rn) await refreshNode(rn, true)
  if (pidOf(s)) throw new Error(`stop ${s.id} first`)
  if (s.dynamic) return removeDynamic(s, job, false)
  if (rn) {
    const r = await agentRequest<{ archived: string | null }>(rn, 'POST', `/agent/services/${encodeURIComponent(s.id)}/archive`, {}, { timeoutMs: 120_000 })
    jobLog(job, r.archived ? `folder archived on node ${rn.id}: ${r.archived}` : 'no folder on the node')
    updateConfig(c => { c.servers = c.servers.filter(x => x.id !== s.id) })
    revokeService(s.id)
    return
  }
  if (await tmuxHasSession(s.tmux)) await tryRun('tmux', ['kill-session', '-t', `=${s.tmux}`])
  const dest = join(ARCHIVE_DIR, 'services', `${s.id}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`)
  mkdirSync(join(dest, '..'), { recursive: true })
  if (existsSync(s.dir)) renameSync(s.dir, dest)
  jobLog(job, `folder archived to ${dest}`)
  updateConfig(c => { c.servers = c.servers.filter(x => x.id !== s.id) })
  revokeService(s.id)
}

/** Copies (parts of) a service into a template – e.g. the lobby world after building in it. */
export async function copyToTemplate (s: ServerEntry, ref: string, includes: string[], excludes: string[], job: Job): Promise<number> {
  const dst = templateDir(ref)
  mkdirSync(dst, { recursive: true, mode: 0o700 })
  const rn = remoteNodeOf(s)
  if (rn) {
    // the agent copies the service into a staging folder (save-all flush first), the panel fetches it with rsync
    const r = await agentJob<{ dir: string; files: number }>(rn, `/agent/services/${encodeURIComponent(s.id)}/stage`, { includes, excludes }, job)
    try {
      await pullStaged(rn, r.dir, dst)
    } finally {
      await agentRequest(rn, 'POST', '/agent/staging/clean', { dir: r.dir }).catch(() => {})
    }
    sanitizeTemplate(dst)
    jobLog(job, `${r.files} files copied from ${s.id} (node ${rn.id}) into template ${ref}`)
    return r.files
  }
  if (javaPid(s.dir) && isGameServer(s)) {
    await tryRcon(s, 'save-all flush')
    await sleep(1500)
    jobLog(job, 'save-all flush done (the server keeps running)')
  }
  const n = copyTree(s.dir, dst, includes, [...TEMPLATE_EXCLUDES, ...excludes])
  sanitizeTemplate(dst)
  jobLog(job, `${n} files copied from ${s.id} into template ${ref}`)
  return n
}

/** Removes leftover dynamic folders (e.g. after a power cut) that no registered service uses any more. */
export function cleanupOrphans (): string[] {
  const removed: string[] = []
  const known = new Set(getConfig().servers.map(s => s.dir))
  for (const n of cloud().nodes) {
    if (n.remote || !n.servicesDir) continue // a remote node cleans up on its own (agent)
    const base = serviceDirBase(n, true)
    if (!existsSync(base)) continue
    for (const d of readdirSync(base)) {
      const p = join(base, d)
      if (known.has(p) || !/^[a-z][a-z0-9_-]*-\d+-[0-9a-f]{6}$/.test(d)) continue
      if (javaPid(p)) continue
      rmSync(p, { recursive: true, force: true })
      removed.push(p)
    }
  }
  return removed
}
