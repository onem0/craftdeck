// craftdeck cloud model: nodes, groups, tasks (validation + persistence in config.json).
// A "service" is a ServerEntry with a task; static services keep a persistent folder, dynamic ones are created
// from templates and deleted when they stop (see cloud-services.ts, cloud-manager.ts).
import { existsSync } from 'node:fs'
import { isIP } from 'node:net'
import { join } from 'node:path'

const TASK_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,23}$/
const GROUP_NAME = /^[a-z][a-z0-9_-]{0,23}$/
const TEMPLATE_REF = /^[a-z0-9][a-z0-9_-]{0,31}\/[a-z0-9][a-z0-9_.-]{0,31}$/
const SIZE = /^\d{1,6}[MG]$/
const FLAG = /^-[A-Za-z0-9_\-+:=.,/@%]{1,200}$/
const PROP_KEY = /^[a-z0-9][a-z0-9.\-]{0,63}$/
// properties the service manager sets itself
const MANAGED_PROPS = new Set(['server-port', 'server-ip', 'rcon.port', 'rcon.password', 'enable-rcon', 'query.port'])

function bad (msg: string): never {
  throw createError({ statusCode: 400, statusMessage: msg })
}

export function cloud (): CloudConfig {
  return getConfig().cloud
}

export function getNode (id: string): NodeEntry {
  const n = cloud().nodes.find(x => x.id === id)
  if (!n) throw createError({ statusCode: 404, statusMessage: `Unknown node: ${id}` })
  return n
}

export function getGroup (name: string): GroupEntry {
  const g = cloud().groups.find(x => x.name === name)
  if (!g) throw createError({ statusCode: 404, statusMessage: `Unknown group: ${name}` })
  return g
}

export function getTask (name: string): TaskEntry {
  const t = cloud().tasks.find(x => x.name.toLowerCase() === name.toLowerCase())
  if (!t) throw createError({ statusCode: 404, statusMessage: `Unknown task: ${name}` })
  return t
}

export function servicesOf (task: string): ServerEntry[] {
  return getConfig().servers.filter(s => s.task?.toLowerCase() === task.toLowerCase())
}

export function memoryMb (size: string | null | undefined): number {
  const m = /^(\d+)([MG])$/i.exec(String(size || ''))
  if (!m) return 0
  return Number(m[1]) * (m[2]!.toUpperCase() === 'G' ? 1024 : 1)
}

/**
 * A memory size as typed by a person ("512M", "2g", "1536 MB", "2 GB") in the -Xmx form ("512M", "2G"), or null.
 * Whole megabytes or gigabytes only (the JVM takes no fractions); at least 128M.
 */
export function normalizeMemory (v: unknown): string | null {
  const m = /^\s*(\d{1,6})\s*([MG])B?\s*$/i.exec(String(v ?? ''))
  if (!m) return null
  const out = `${Number(m[1])}${m[2]!.toUpperCase()}`
  return memoryMb(out) >= 128 ? out : null
}

export const MEMORY_HINT = 'memory: e.g. 512M, 768M, 1G or 2G (whole MB/GB, at least 128M)'

function props (v: unknown, what: string): Record<string, string> {
  if (v === undefined || v === null) return {}
  if (typeof v !== 'object' || Array.isArray(v)) bad(`${what}: object of key: value`)
  const out: Record<string, string> = {}
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (!PROP_KEY.test(k)) bad(`${what}: invalid key ${k}`)
    if (MANAGED_PROPS.has(k)) bad(`${what}: ${k} is set by craftdeck`)
    out[k] = oneLine(String(val), 300)
  }
  return out
}

function flags (v: unknown, what: string): string[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > 40) bad(`${what}: list of JVM flags`)
  for (const f of v) if (typeof f !== 'string' || !FLAG.test(f) || /^-Xm[sx]/.test(f)) bad(`${what}: invalid JVM flag ${String(f)} (memory is set separately)`)
  return v as string[]
}

function templates (v: unknown, what: string): string[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > 20) bad(`${what}: list of templates "group/name"`)
  for (const t of v) if (typeof t !== 'string' || !TEMPLATE_REF.test(t)) bad(`${what}: invalid template ${String(t)} (form: group/name, lower case)`)
  return v as string[]
}

const ENV_KEY = /^[A-Z_][A-Z0-9_]{0,63}$/
const RESERVED_ENV = new Set(['PATH', 'HOME', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'JAVA_TOOL_OPTIONS', 'CRAFTDECK_SERVICE_TOKEN'])

function envMap (v: unknown, what: string): Record<string, string> | undefined {
  if (v === null) return undefined
  if (!v || typeof v !== 'object' || Array.isArray(v)) bad(`${what}: object of NAME: value`)
  const out: Record<string, string> = {}
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (!ENV_KEY.test(k) || RESERVED_ENV.has(k)) bad(`${what}: invalid or reserved variable ${k}`)
    out[k] = oneLine(String(val), 500)
  }
  return out
}

function int (v: unknown, def: number, min: number, max: number, what: string): number {
  if (v === undefined || v === null || v === '') return def
  const n = Number(v)
  if (!Number.isInteger(n) || n < min || n > max) bad(`${what}: whole number ${min}..${max}`)
  return n
}

// ---------------------------------------------------------------- nodes

export function validateNode (cur: NodeEntry, b: Partial<NodeEntry>): NodeEntry {
  const n: NodeEntry = { ...cur }
  if (b.name !== undefined) n.name = oneLine(String(b.name), 60)
  if (b.address !== undefined) {
    if (!/^[A-Za-z0-9.:-]{1,100}$/.test(String(b.address))) bad('address: host name or IP')
    n.address = String(b.address)
  }
  if (b.ramBudgetMb !== undefined) n.ramBudgetMb = int(b.ramBudgetMb, cur.ramBudgetMb, 256, 1024 * 1024, 'ramBudgetMb')
  if (b.maxServices !== undefined) n.maxServices = int(b.maxServices, cur.maxServices, 1, 500, 'maxServices')
  for (const k of ['portRange', 'rconPortRange'] as const) {
    if (b[k] === undefined) continue
    const r = b[k] as unknown
    if (!Array.isArray(r) || r.length !== 2 || !r.every(x => Number.isInteger(x) && x >= 1024 && x <= 65535) || r[0] > r[1]) bad(`${k}: [from, to] within 1024..65535`)
    n[k] = [r[0], r[1]]
  }
  const a = n.portRange, b2 = n.rconPortRange
  if (a[0] <= b2[1] && b2[0] <= a[1]) bad('portRange and rconPortRange must not overlap')
  if (b.servicesDir !== undefined && b.servicesDir !== cur.servicesDir) {
    if (cur.remote) bad('servicesDir of a remote node is set by its installation')
    const d = expandHome(String(b.servicesDir))
    if (!d.startsWith('/')) bad('servicesDir: absolute path')
    n.servicesDir = d
  }
  if (b.tmuxPrefix !== undefined) {
    const t = String(b.tmuxPrefix || '')
    if (t && !/^[a-z0-9][a-z0-9_-]{0,15}$/i.test(t)) bad('tmuxPrefix: letters, digits, "-" or "_" (max 16)')
    if (cur.remote && !t) bad('tmuxPrefix: a remote node needs one')
    if (cur.remote && t !== cur.tmuxPrefix && getConfig().servers.some(s => s.node === cur.id)) bad('tmuxPrefix of a node with services cannot change')
    n.tmuxPrefix = t || undefined
  }
  if (b.bindAddress !== undefined) {
    const a = b.bindAddress === null ? '' : String(b.bindAddress)
    if (a && !isIP(a)) bad('bindAddress: an IP address of the node (empty: all interfaces)')
    n.bindAddress = b.bindAddress === null ? undefined : a
  }
  if (b.remote !== undefined) {
    if (!cur.remote) bad('the local node has no SSH settings')
    const r = b.remote as Partial<RemoteNode>
    const next = { ...cur.remote }
    if (r.host !== undefined) next.host = sshHost(r.host)
    if (r.sshPort !== undefined) next.sshPort = int(r.sshPort, 22, 1, 65535, 'remote.sshPort')
    if (r.user !== undefined) next.user = sshUser(r.user, 'remote.user')
    if (r.keyFile !== undefined) next.keyFile = keyFilePath(r.keyFile)
    if (cur.remote.installedAt) {
      // the agent's ports and folder are part of its installation
      for (const k of ['agentPort', 'sdkPort', 'dbPort', 'dir'] as const) if (r[k] !== undefined && r[k] !== cur.remote[k]) bad(`remote.${k} cannot change after the installation – remove and add the node again`)
    } else {
      for (const k of ['agentPort', 'sdkPort', 'dbPort'] as const) if (r[k] !== undefined) next[k] = int(r[k], cur.remote[k], 1024, 65535, `remote.${k}`)
      if (r.dir !== undefined) next.dir = remoteDir(r.dir)
      if (r.java !== undefined) next.java = int(r.java, 25, 17, 99, 'remote.java')
    }
    if (new Set([next.agentPort, next.sdkPort, next.dbPort]).size !== 3) bad('remote: agentPort, sdkPort and dbPort must differ')
    n.remote = next
  }
  return n
}

function sshHost (v: unknown): string {
  const h = String(v ?? '').trim()
  // a host name or an IP address – never something ssh could read as an option
  if (!/^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/.test(h)) bad('remote.host: host name or IP address')
  return h
}

function sshUser (v: unknown, what: string): string {
  const u = String(v ?? '').trim()
  if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(u)) bad(`${what}: a Linux user name`)
  return u
}

function keyFilePath (v: unknown): string {
  const p = expandHome(String(v ?? '').trim())
  if (!p.startsWith('/') || /[\s'"$`\\]/.test(p)) bad('remote.keyFile: absolute path of a private key without spaces/quotes')
  return p
}

function remoteDir (v: unknown): string {
  const d = String(v ?? '').trim()
  // "~/craftdeck-node" is resolved on the node during the installation
  if (!/^(~\/|\/)[A-Za-z0-9._/-]{1,200}$/.test(d) || d.split('/').some(x => x === '..')) bad('remote.dir: absolute path or ~/folder (letters, digits, . _ - /)')
  return d.replace(/\/+$/, '')
}

/** A new remote node (not installed yet). */
export function newRemoteNode (b: Partial<NodeEntry> & { host?: string; sshPort?: number; user?: string; keyFile?: string; dir?: string }): NodeEntry {
  const id = String(b.id || '')
  if (!NODE_ID.test(id) || id === 'local') bad('node id: lower case letter first, then letters, digits or "-" (max 24), not "local"')
  if (cloud().nodes.some(n => n.id === id)) throw createError({ statusCode: 409, statusMessage: `node ${id} exists` })
  const r = (b.remote || {}) as Partial<RemoteNode>
  const host = sshHost(r.host ?? b.host)
  const base: NodeEntry = {
    id,
    name: id,
    address: isIP(host) ? host : '',
    ramBudgetMb: 4096,
    portRange: [30000, 30099],
    rconPortRange: [30100, 30199],
    maxServices: 20,
    servicesDir: '',
    tmuxPrefix: 'cd',
    remote: {
      host,
      sshPort: 22,
      user: 'root',
      keyFile: join(CRAFTDECK_HOME, 'nodes', id, 'id_ed25519'),
      dir: '~/craftdeck-node',
      agentPort: 8460,
      sdkPort: 8461,
      dbPort: 8462,
      java: 25
    }
  }
  const n = validateNode(base, {
    ...b,
    remote: { ...r, host, ...(b.sshPort !== undefined ? { sshPort: b.sshPort } : {}), ...(b.user !== undefined ? { user: b.user } : {}), ...(b.keyFile ? { keyFile: b.keyFile } : {}), ...(b.dir ? { dir: b.dir } : {}) } as RemoteNode,
    servicesDir: undefined
  })
  if (!n.address) n.address = host
  if (!/^[A-Za-z0-9.:-]{1,100}$/.test(n.address)) bad('address: host name or IP the proxy uses to reach the services of this node')
  return n
}

export function deleteNode (id: string): void {
  const n = getNode(id)
  if (!n.remote) bad('the local node cannot be removed')
  const tasks = cloud().tasks.filter(t => t.node === id).map(t => t.name)
  if (tasks.length) bad(`node ${id} is used by task(s) ${tasks.join(', ')} – move or delete them first`)
  const servers = getConfig().servers.filter(s => s.node === id).map(s => s.id)
  if (servers.length) bad(`services ${servers.join(', ')} still run on node ${id}`)
  updateConfig(c => { c.cloud.nodes = c.cloud.nodes.filter(x => x.id !== id) })
}

// ---------------------------------------------------------------- groups

export function validateGroup (b: Partial<GroupEntry>, cur?: GroupEntry): GroupEntry {
  const name = cur?.name ?? String(b.name || '')
  if (!GROUP_NAME.test(name)) bad('group name: lower case letters, digits, "-" or "_" (max 24)')
  return {
    name,
    templates: b.templates !== undefined ? templates(b.templates, 'templates') : cur?.templates || [],
    jvmFlags: b.jvmFlags !== undefined ? flags(b.jvmFlags, 'jvmFlags') : cur?.jvmFlags || [],
    properties: b.properties !== undefined ? props(b.properties, 'properties') : cur?.properties || {},
    fallback: b.fallback !== undefined ? !!b.fallback : cur?.fallback || false,
    maintenance: b.maintenance !== undefined ? !!b.maintenance : cur?.maintenance || false,
    restart: b.restart !== undefined ? validateRestart(b.restart, 'restart') : cur?.restart,
    env: b.env !== undefined ? envMap(b.env, 'env') : cur?.env
  }
}

// ---------------------------------------------------------------- tasks

export function validateTask (b: Partial<TaskEntry>, cur?: TaskEntry): TaskEntry {
  const c = cloud()
  const name = cur?.name ?? String(b.name || '')
  if (!TASK_NAME.test(name)) bad('task name: letter first, then letters, digits, "-" or "_" (max 24)')
  const type = (b.type ?? cur?.type ?? 'paper') as ServerType
  if (!isServerType(type)) bad(`type: ${SERVER_TYPES.join('|')}`)
  const version = String(b.version ?? cur?.version ?? '')
  if (!/^[\w.\-]{1,20}$/.test(version)) bad('version: e.g. 26.3 (Minecraft) or 4.3.1 (Velocity)')
  const memory = normalizeMemory(b.memory ?? cur?.memory ?? '1G')
  if (!memory) bad(MEMORY_HINT)
  const groups = b.groups !== undefined ? b.groups : cur?.groups || []
  if (!Array.isArray(groups) || groups.length > 8) bad('groups: list of group names')
  for (const g of groups) if (!c.groups.some(x => x.name === g)) bad(`unknown group ${g} – create it first`)
  const isStatic = b.static !== undefined ? !!b.static : cur?.static ?? false
  const min = int(b.minServices, cur?.minServices ?? (isStatic ? 1 : 1), 0, 100, 'minServices')
  const max = int(b.maxServices, cur?.maxServices ?? Math.max(1, min), 1, 100, 'maxServices')
  if (max < min) bad('maxServices must be >= minServices')
  let staticDir = b.staticDir !== undefined ? (b.staticDir ? expandHome(String(b.staticDir)) : undefined) : cur?.staticDir
  if (staticDir) {
    if (!isStatic) bad('staticDir is only for static tasks')
    if (!staticDir.startsWith('/') || !existsSync(staticDir)) bad('staticDir must be an existing absolute folder')
    if (max !== 1) bad('a task with staticDir has exactly one service (maxServices 1)')
  }
  const node = String(b.node ?? cur?.node ?? 'local')
  const nodeEntry = c.nodes.find(n => n.id === node)
  if (!nodeEntry) bad(`unknown node ${node}`)
  if (cur && cur.node !== node && getConfig().servers.some(s => s.task === cur.name)) bad(`task ${cur.name} has services on node ${cur.node} – delete them before moving the task to another node`)
  if (nodeEntry.remote) {
    if (isProxyType(type)) bad('the proxy runs on the panel machine (node local)')
    if (staticDir || b.staticServiceId || cur?.staticServiceId) bad('an existing server folder can only be adopted on the panel machine (node local)')
    if (!nodeEntry.remote.installedAt) bad(`node ${node} is not installed yet`)
  }
  const as = { enabled: false, playersPerService: 20, scaleUpAt: 0.8, scaleDownAfterMinutes: 5, ...(cur?.autoscale || {}), ...((b.autoscale as Partial<AutoscaleConfig>) || {}) }
  const autoscale: AutoscaleConfig = {
    enabled: !!as.enabled,
    playersPerService: int(as.playersPerService, 20, 1, 1000, 'autoscale.playersPerService'),
    scaleUpAt: (() => { const v = Number(as.scaleUpAt); if (!(v > 0 && v <= 1)) bad('autoscale.scaleUpAt: 0.05..1'); return v })(),
    scaleDownAfterMinutes: int(as.scaleDownAfterMinutes, 5, 1, 1440, 'autoscale.scaleDownAfterMinutes')
  }
  if (autoscale.enabled && isStatic) bad('autoscaling is only for dynamic tasks')
  if (autoscale.enabled && !behindProxy(type)) bad(`autoscaling counts the players at the proxy – ${software(type).label} services are not behind it`)
  const deployments = (b.deployments ?? cur?.deployments ?? []) as TaskEntry['deployments']
  if (!Array.isArray(deployments) || deployments.length > 5) bad('deployments: list')
  for (const d of deployments) {
    if (!d || !TEMPLATE_REF.test(String(d.template))) bad('deployments: template must be "group/name"')
    for (const p of [...(d.includes || []), ...(d.excludes || [])]) if (typeof p !== 'string' || p.includes('..') || p.startsWith('/') || p.length > 200) bad('deployments: relative paths/globs')
  }
  const envFiles = (b.envFiles ?? cur?.envFiles ?? []) as string[]
  if (!Array.isArray(envFiles) || envFiles.length > 8) bad('envFiles: list of paths')
  for (const f of envFiles) {
    const p = expandHome(String(f))
    if (!p.startsWith('/') || /[\s'"$`\\]/.test(p)) bad(`envFiles: absolute path without spaces/quotes: ${f}`)
  }
  let priority = b.priority !== undefined ? b.priority : cur?.priority
  if (priority) {
    priority = {
      cpus: priority.cpus ? (/^[\d,\-]{1,40}$/.test(priority.cpus) ? priority.cpus : bad('priority.cpus like 0,1 or 2-3')) : undefined,
      weight: priority.weight !== undefined ? int(priority.weight, 100, 1, 10000, 'priority.weight') : undefined,
      memoryLow: priority.memoryLow ? (SIZE.test(priority.memoryLow) || /^\d+[MG]$/.test(priority.memoryLow) ? priority.memoryLow : bad('priority.memoryLow like 1G')) : undefined,
      oomScoreAdj: priority.oomScoreAdj !== undefined ? int(priority.oomScoreAdj, 0, -1000, 1000, 'priority.oomScoreAdj') : undefined
    }
  }
  const t: TaskEntry = {
    name,
    displayName: b.displayName !== undefined ? oneLine(String(b.displayName), 40) || undefined : cur?.displayName,
    groups: groups as string[],
    type,
    version,
    build: b.build !== undefined ? (b.build ? int(b.build, 0, 1, 100000, 'build') : undefined) : cur?.build,
    memory,
    jvmFlags: b.jvmFlags !== undefined ? flags(b.jvmFlags, 'jvmFlags') : cur?.jvmFlags || ['-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled'],
    static: isStatic,
    staticDir,
    staticServiceId: b.staticServiceId !== undefined ? (b.staticServiceId ? String(b.staticServiceId) : undefined) : cur?.staticServiceId,
    minServices: min,
    maxServices: max,
    autostart: b.autostart !== undefined ? !!b.autostart : cur?.autostart ?? false,
    startOrder: int(b.startOrder, cur?.startOrder ?? 100, 0, 10000, 'startOrder'),
    maintenance: b.maintenance !== undefined ? !!b.maintenance : cur?.maintenance ?? false,
    templates: b.templates !== undefined ? templates(b.templates, 'templates') : cur?.templates || [],
    properties: b.properties !== undefined ? props(b.properties, 'properties') : cur?.properties || {},
    deployments: deployments.map(d => ({ template: d.template, includes: d.includes || [], excludes: d.excludes || [] })),
    restart: b.restart !== undefined ? validateRestart(b.restart, 'restart') : cur?.restart,
    enabled: b.enabled !== undefined ? !!b.enabled : cur?.enabled ?? true,
    env: b.env !== undefined ? envMap(b.env, 'env') : cur?.env,
    autoscale,
    priority,
    node,
    maxPlayers: b.maxPlayers !== undefined ? (b.maxPlayers ? int(b.maxPlayers, 20, 1, 100000, 'maxPlayers') : undefined) : cur?.maxPlayers,
    stopWarningSeconds: b.stopWarningSeconds !== undefined ? int(b.stopWarningSeconds, 60, 0, 3600, 'stopWarningSeconds') : cur?.stopWarningSeconds,
    envFiles: envFiles.map(f => expandHome(String(f)))
  }
  if (t.build && !software(type).builds) bad(`${software(type).label} has no builds to pin (build)`)
  if (t.groups.some(g => c.groups.find(x => x.name === g)?.fallback) && !behindProxy(type)) bad(`${software(type).label} services cannot sit behind the proxy, so they cannot be in a fallback group`)
  if (t.staticServiceId) {
    const s = getConfig().servers.find(x => x.id === t.staticServiceId)
    if (!s) bad(`staticServiceId: no registered server ${t.staticServiceId}`)
    if (s.type !== t.type) bad('staticServiceId: server type does not match the task type')
    if (s.task && s.task.toLowerCase() !== t.name.toLowerCase()) bad(`server ${s.id} already belongs to task ${s.task}`)
  }
  return t
}

export const RESTART_DEFAULTS = {
  dynamic: { mode: 'always', delaySeconds: 3, maxRestarts: 5, windowMinutes: 10, inMaintenance: 'restart' } as RestartPolicy,
  static: { mode: 'on-crash', delaySeconds: 10, maxRestarts: 3, windowMinutes: 10, inMaintenance: 'restart' } as RestartPolicy
}

export function validateRestart (v: unknown, what: string): Partial<RestartPolicy> | undefined {
  if (v === null) return undefined
  if (!v || typeof v !== 'object') bad(`${what}: object`)
  const r = v as Partial<RestartPolicy>
  const out: Partial<RestartPolicy> = {}
  if (r.mode !== undefined) { if (!['always', 'on-crash', 'never'].includes(String(r.mode))) bad(`${what}.mode: always|on-crash|never`); out.mode = r.mode }
  if (r.delaySeconds !== undefined) out.delaySeconds = int(r.delaySeconds, 0, 0, 3600, `${what}.delaySeconds`)
  if (r.maxRestarts !== undefined) out.maxRestarts = int(r.maxRestarts, 3, 0, 1000, `${what}.maxRestarts`)
  if (r.windowMinutes !== undefined) out.windowMinutes = int(r.windowMinutes, 10, 1, 1440, `${what}.windowMinutes`)
  if (r.inMaintenance !== undefined) { if (!['restart', 'stay-down'].includes(String(r.inMaintenance))) bad(`${what}.inMaintenance: restart|stay-down`); out.inMaintenance = r.inMaintenance }
  return out
}

/** Effective restart policy of a service: defaults < main group < task < service. */
export function restartPolicy (s: ServerEntry): RestartPolicy {
  const task = s.task ? cloud().tasks.find(t => t.name === s.task) : undefined
  const group = task ? cloud().groups.find(g => g.name === task.groups[0]) : undefined
  return { ...(s.dynamic ? RESTART_DEFAULTS.dynamic : RESTART_DEFAULTS.static), ...(group?.restart || {}), ...(task?.restart || {}), ...(s.restart || {}) }
}

export function saveTask (t: TaskEntry): void {
  updateConfig(c => {
    const i = c.cloud.tasks.findIndex(x => x.name.toLowerCase() === t.name.toLowerCase())
    if (i >= 0) c.cloud.tasks[i] = t
    else c.cloud.tasks.push(t)
    // an existing server that becomes the static service of this task
    if (t.staticServiceId) {
      const s = c.servers.find(x => x.id === t.staticServiceId)
      if (s) { s.task = t.name; s.group = t.groups[0]; s.node = t.node; s.dynamic = false }
    }
  })
}

export function deleteTask (name: string): void {
  const t = getTask(name)
  const running = servicesOf(t.name).filter(s => s.dynamic || isRemote(s))
  if (running.length) bad(`stop and delete the services of ${t.name} first (${running.map(s => s.id).join(', ')})`)
  updateConfig(c => {
    c.cloud.tasks = c.cloud.tasks.filter(x => x.name !== t.name)
    for (const s of c.servers) if (s.task === t.name) { delete s.task; delete s.group; delete s.node; delete s.desired }
  })
}

export function saveGroup (g: GroupEntry): void {
  updateConfig(c => {
    const i = c.cloud.groups.findIndex(x => x.name === g.name)
    if (i >= 0) c.cloud.groups[i] = g
    else c.cloud.groups.push(g)
  })
}

export function deleteGroup (name: string): void {
  getGroup(name)
  const used = cloud().tasks.filter(t => t.groups.includes(name))
  if (used.length) bad(`group ${name} is used by ${used.map(t => t.name).join(', ')}`)
  updateConfig(c => { c.cloud.groups = c.cloud.groups.filter(x => x.name !== name) })
}

export function serviceDirBase (n: NodeEntry, dynamic: boolean): string {
  return join(n.servicesDir, dynamic ? 'tmp' : 'static')
}
