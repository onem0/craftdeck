// Node agent (CRAFTDECK_ROLE=agent): this program on a remote machine. The panel reaches it through its SSH tunnel
// (127.0.0.1:agentPort, agent token) and sends it the configuration of this node – its tasks, groups and services,
// the permission settings and the secrets the services need. The agent prepares the folders of its services from the
// templates (the panel copies them over with rsync), downloads the server jars itself, starts and stops the services
// in tmux, reports their processes, and answers the server pages the panel forwards (files, plugins, worlds, logs,
// console). It decides nothing on its own: no cloud manager, no restart policies, no autostart (docs/nodes.md).
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cpus, totalmem } from 'node:os'

export const AGENT_TOKEN_FILE = join(CRAFTDECK_HOME, 'agent-token')
const SECRETS_DIR = join(CRAFTDECK_HOME, 'secrets')
const ENV_DIR = join(SECRETS_DIR, 'env')
export const STAGING_DIR = join(CRAFTDECK_HOME, 'staging')

let token: string | null = null
export function agentToken (): string {
  if (token) return token
  if (!existsSync(AGENT_TOKEN_FILE)) throw new Error(`${AGENT_TOKEN_FILE} is missing – the node is not installed`)
  token = readFileSync(AGENT_TOKEN_FILE, 'utf8').trim()
  if (token.length < 32) throw new Error('agent token too short')
  return token
}

/** The proxy's modern forwarding secret as the panel sent it (start.sh of the services reads it). */
export function agentForwardingSecretFile (): string | null {
  const f = join(SECRETS_DIR, 'forwarding.secret')
  return existsSync(f) ? f : null
}

/** URL of the panel's SDK for the services of this node (the SSH tunnel's end on this machine). */
export function agentSdkApi (): string {
  return getConfig().agent?.sdkApi || 'http://127.0.0.1:8461'
}

function writeSecret (file: string, content: string | null): void {
  if (content === null) { rmSync(file, { force: true }); return }
  mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 })
  writeFileSync(file, content, { mode: 0o600 })
  chmodSync(file, 0o600)
}

export interface AgentConfigPayload {
  node: NodeEntry
  groups: GroupEntry[]
  tasks: TaskEntry[]
  servers: ServerEntry[]
  maintenance: boolean
  permissions: PermissionsConfig | null
  network: { defaultStopWarningSeconds: number; stopMessage?: string; restartMessage?: string }
  sdkApi: string
  secrets: { forwarding: string | null; permissions: string | null; envFiles: Record<string, string> }
}

function bad (msg: string): never {
  throw createError({ statusCode: 400, statusMessage: msg })
}

/** Takes over the configuration the panel sent (it is the only source of truth for this node). */
export function applyAgentConfig (p: AgentConfigPayload): { servers: number } {
  if (!p || typeof p !== 'object' || !p.node || !Array.isArray(p.servers) || !Array.isArray(p.tasks) || !Array.isArray(p.groups)) bad('invalid node configuration')
  const node = { ...p.node }
  delete node.remote
  if (!NODE_ID.test(node.id) || !node.servicesDir?.startsWith('/')) bad('invalid node entry')
  // the services of this node live in its services folder – nothing else is touched
  for (const s of p.servers) {
    if (!s || typeof s.id !== 'string' || typeof s.dir !== 'string' || !s.dir.startsWith(node.servicesDir + '/') || s.dir.split('/').includes('..')) bad(`service ${s?.id}: folder outside ${node.servicesDir}`)
    if (s.node !== node.id) bad(`service ${s.id} belongs to node ${s.node}`)
  }
  if (typeof p.sdkApi !== 'string' || !/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(p.sdkApi)) bad('sdkApi')
  // secrets: forwarding secret, database credentials, env files of the tasks (all mode 600)
  writeSecret(join(SECRETS_DIR, 'forwarding.secret'), typeof p.secrets?.forwarding === 'string' ? p.secrets.forwarding : null)
  writeSecret(join(SECRETS_DIR, 'permissions.env'), typeof p.secrets?.permissions === 'string' ? p.secrets.permissions : null)
  const envMap = new Map<string, string>()
  const keep = new Set<string>()
  for (const [orig, content] of Object.entries(p.secrets?.envFiles || {})) {
    if (typeof content !== 'string' || content.length > 64 * 1024) continue
    const name = createHash('sha1').update(orig).digest('hex').slice(0, 16) + '.env'
    writeSecret(join(ENV_DIR, name), content)
    envMap.set(orig, join(ENV_DIR, name))
    keep.add(name)
  }
  if (existsSync(ENV_DIR)) for (const f of readdirSync(ENV_DIR)) if (!keep.has(f)) rmSync(join(ENV_DIR, f), { force: true })
  const tasks = p.tasks.map(t => ({ ...t, envFiles: (t.envFiles || []).map(f => envMap.get(f)).filter((x): x is string => !!x) }))
  const perms = p.permissions
    ? { ...p.permissions, storage: { ...p.permissions.storage, credentialsFile: 'secrets/permissions.env', container: null } }
    : { ...defaultPermissions(), enabled: false }
  updateConfig((c) => {
    c.cloud = { nodes: [node], groups: p.groups, tasks, maintenance: !!p.maintenance }
    c.servers = p.servers
    c.permissions = perms
    c.network = { ...c.network, defaultStopWarningSeconds: p.network?.defaultStopWarningSeconds ?? 60, stopMessage: p.network?.stopMessage, restartMessage: p.network?.restartMessage }
    c.agent = { sdkApi: p.sdkApi }
  })
  return { servers: p.servers.length }
}

export interface AgentServiceState {
  exists: boolean
  pid: number | null
  ready: boolean
  stats: ProcStats | null
  tmux: boolean
  exit: 'clean' | 'crash' | 'unknown' | null
  version: string | null
  jvm: JvmSettings | null
  rcon: boolean
  stoppingS: number | null
  bridge: { jar: string | null; fingerprint: string | null }
  luckperms: string | null
  webPorts?: { address: string; port: number }[] // TCP ports its java process listens on besides the game/RCON port (web pages)
}

export interface AgentState {
  t: number
  build: string
  ports: number[]
  services: Record<string, AgentServiceState>
  host: { cpus: number; cpuPct: number | null; memTotalMb: number; memAvailableMb: number; load: number[]; diskFreeMb: number | null }
}

function bridgeOf (s: ServerEntry): AgentServiceState['bridge'] {
  const platform = software(s.type).bridge
  const dir = join(s.dir, 'plugins')
  if (!platform || !existsSync(dir)) return { jar: null, fingerprint: null }
  const jar = readdirSync(dir).filter(f => BRIDGE_PATTERN[platform].test(f)).sort().pop() || null
  return { jar, fingerprint: jar ? jarFingerprint(join(dir, jar)) : null }
}

/** Processes, ports and files of the services of this node (the panel asks every few seconds). */
export async function agentState (): Promise<AgentState> {
  const c = getConfig()
  const ports = [...new Set(listeningPorts().map(p => p.port))]
  const java = javaProcesses()
  const sessions = await tmuxSessions()
  const services: Record<string, AgentServiceState> = {}
  for (const s of c.servers) {
    const pid = java.get(s.dir) ?? null
    services[s.id] = {
      exists: existsSync(s.dir),
      pid,
      ready: !!pid && ports.includes(s.port),
      stats: pid ? procStats(pid) : null,
      tmux: sessions.has(s.tmux),
      exit: pid ? null : exitKind(s),
      version: serverVersion(s),
      jvm: readJvm(s.dir),
      rcon: isGameServer(s) && existsSync(s.dir) && rconInfo(s).enabled,
      stoppingS: pid ? stoppingFor(s.id) : null,
      bridge: bridgeOf(s),
      luckperms: software(s.type).luckperms ? jarsIn(s.dir, software(s.type).luckperms!).sort().pop() || null : null,
      webPorts: pid ? webPortsOfPid(s, pid) : []
    }
  }
  const h = hostStatus()
  let diskFreeMb: number | null = null
  try { const st = statfsSync(localNode().servicesDir); diskFreeMb = Math.round(st.bavail * st.bsize / 1048576) } catch {}
  return {
    t: Date.now(), build: buildInfo().id, ports, services,
    host: { cpus: h.cpuCount, cpuPct: h.cpuPct, memTotalMb: h.memory.totalMb, memAvailableMb: h.memory.availableMb, load: h.load, diskFreeMb }
  }
}

export function agentHello () {
  const n = localNode()
  return {
    build: buildInfo(),
    node: n?.id || null,
    home: CRAFTDECK_HOME,
    servicesDir: n?.servicesDir || null,
    arch: process.arch,
    node_version: process.version,
    cpus: cpus().length,
    memTotalMb: Math.round(totalmem() / 1048576),
    services: getConfig().servers.length
  }
}

// ---------------------------------------------------------------- service folders

/** Agent side of a service the panel registered: the folder (templates, jar, bridge, configs, start.sh). */
export async function agentBuild (id: string, job: Job): Promise<void> {
  const s = getServer(id)
  const task = getTask(s.task || '')
  await buildServiceDir(s, task, job)
}

/** Agent side of a start: start.sh after the task, the SDK token the panel issued, then the usual start. */
export async function agentStart (id: string, tokenForService: string, job: Job): Promise<void> {
  const s = getServer(id)
  if (typeof tokenForService !== 'string' || tokenForService.length < 32) bad('token')
  const task = s.task ? cloud().tasks.find(t => t.name === s.task) : undefined
  if (task && existsSync(s.dir)) refreshStartSh(s, task)
  // RCON never on a public address: a folder made before (or a node whose bind address changed) gets it switched off
  const sp = join(s.dir, 'server.properties')
  if (isGameServer(s) && existsSync(sp) && !rconAllowedOn(localNode()) && readProperties(s.dir)['enable-rcon'] === 'true') {
    writeFileSync(sp, updatePropertiesText(readFileSync(sp, 'utf8'), { 'enable-rcon': 'false', 'rcon.password': null }), { mode: 0o600 })
    jobLog(job, 'RCON switched off (the services of this node bind to a public address) – commands go to the console')
  }
  writeServiceJson(s, tokenForService, agentSdkApi())
  rmSync(join(s.dir, '.craftdeck', 'last-exit'), { force: true })
  await startServer(s, job)
}

const consoleLocks = new Map<string, Promise<unknown>>()

/**
 * A command for a service without RCON: typed into its console (tmux), the answer read from logs/latest.log – what the
 * log gets until it is quiet for a moment (at most timeoutMs), without the time/thread prefix. One at a time per service.
 */
export function consoleOutput (s: ServerEntry, command: string, timeoutMs = 3000): Promise<string> {
  const run = async (): Promise<string> => {
    const f = join(s.dir, 'logs', 'latest.log')
    const size = () => { try { return statSync(f).size } catch { return 0 } }
    const start = size()
    await sendConsole(s, command)
    const end = Date.now() + Math.min(timeoutMs, 10_000)
    let last = start
    let grewAt = 0
    while (Date.now() < end) {
      await sleep(80)
      const now = size()
      if (now < start) return '' // the log was rotated
      if (now > last) { last = now; grewAt = Date.now() } else if (grewAt && Date.now() - grewAt > 300) break
    }
    if (last <= start) return ''
    const len = Math.min(last - start, 256 * 1024)
    const buf = Buffer.alloc(len)
    const fd = openSync(f, 'r')
    try { readSync(fd, buf, 0, len, start) } finally { closeSync(fd) }
    return stripColors(buf.toString('utf8').split('\n').map(l => l.replace(/^\[\d{2}:\d{2}:\d{2}\] \[[^\]]*\/[A-Z]+\]: ?/, '')).join('\n').trim())
  }
  const prev = consoleLocks.get(s.id) || Promise.resolve()
  const p = prev.catch(() => {}).then(run)
  consoleLocks.set(s.id, p)
  p.finally(() => { if (consoleLocks.get(s.id) === p) consoleLocks.delete(s.id) }).catch(() => {})
  return p
}

function deploymentFilter (d: { template: string; includes?: string[]; excludes?: string[] }) {
  parseRef(d.template)
  for (const x of [...(d.includes || []), ...(d.excludes || [])]) if (typeof x !== 'string' || x.includes('..') || x.startsWith('/')) bad('includes/excludes: relative globs')
  return { includes: d.includes || [], excludes: [...TEMPLATE_EXCLUDES, ...(d.excludes || [])] }
}

/** Copies (parts of) a service into a fresh staging folder; the panel fetches it with rsync and asks to clean it. */
function stage (s: ServerEntry, includes: string[], excludes: string[]): { dir: string; files: number } {
  const dir = join(STAGING_DIR, `${s.id}-${Date.now()}-${randomBytes(3).toString('hex')}`)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const files = existsSync(s.dir) ? copyTree(s.dir, dir, includes, excludes) : 0
  sanitizeTemplate(dir)
  return { dir, files }
}

export async function agentStage (id: string, b: { includes?: string[]; excludes?: string[] }, job: Job): Promise<{ dir: string; files: number }> {
  const s = getServer(id)
  const f = deploymentFilter({ template: 'x/x', includes: b.includes, excludes: b.excludes })
  if (javaPid(s.dir) && isGameServer(s)) {
    await tryRcon(s, 'save-all flush')
    await sleep(1500)
    jobLog(job, 'save-all flush done (the server keeps running)')
  }
  const r = stage(s, f.includes, f.excludes)
  jobLog(job, `${r.files} files of ${s.id} ready for the panel`)
  return r
}

/**
 * A dynamic service that stopped: deployments into staging folders (the panel copies them into its templates),
 * tmux session and folder away. Static services keep their folder.
 */
export async function agentRemove (id: string, deployments: { template: string; includes?: string[]; excludes?: string[] }[]): Promise<{ staged: { template: string; dir: string; files: number }[]; deleted: boolean }> {
  const s = getServer(id)
  if (javaPid(s.dir)) throw createError({ statusCode: 409, statusMessage: `${s.id} is still running` })
  const staged: { template: string; dir: string; files: number }[] = []
  for (const d of Array.isArray(deployments) ? deployments.slice(0, 5) : []) {
    const f = deploymentFilter(d)
    staged.push({ template: d.template, ...stage(s, f.includes, f.excludes) })
  }
  if (await tmuxHasSession(s.tmux)) await tryRun('tmux', ['kill-session', '-t', `=${s.tmux}`])
  let deleted = false
  const tmpBase = serviceDirBase(localNode(), true)
  if (s.dynamic && s.dir.startsWith(tmpBase + '/') && existsSync(s.dir)) {
    rmSync(s.dir, { recursive: true, force: true })
    deleted = true
  }
  return { staged, deleted }
}

/** A static service that is deleted: its folder goes into the archive of this node. */
export async function agentArchive (id: string): Promise<{ archived: string | null }> {
  const s = getServer(id)
  if (javaPid(s.dir)) throw createError({ statusCode: 409, statusMessage: `stop ${s.id} first` })
  if (await tmuxHasSession(s.tmux)) await tryRun('tmux', ['kill-session', '-t', `=${s.tmux}`])
  if (!existsSync(s.dir)) return { archived: null }
  const dest = join(ARCHIVE_DIR, 'services', `${s.id}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`)
  mkdirSync(join(dest, '..'), { recursive: true })
  renameSync(s.dir, dest)
  return { archived: dest }
}

export function agentCleanStaging (dir: string): void {
  const d = String(dir || '')
  if (!d.startsWith(STAGING_DIR + '/') || d.includes('/../') || d.slice(STAGING_DIR.length + 1).includes('/')) bad('not a staging folder')
  rmSync(d, { recursive: true, force: true })
}

/** Leftovers: staging folders older than a day, dynamic folders no service uses any more. */
export function agentCleanup (): { removed: string[] } {
  const removed = cleanupOrphans()
  if (existsSync(STAGING_DIR)) {
    for (const d of readdirSync(STAGING_DIR)) {
      const p = join(STAGING_DIR, d)
      const m = /-(\d{13})-[0-9a-f]{6}$/.exec(d)
      if (m && Date.now() - Number(m[1]) > 86_400_000) { rmSync(p, { recursive: true, force: true }); removed.push(p) }
    }
  }
  return { removed }
}

// ---------------------------------------------------------------- backups (docs/backups.md)

/** The target of one run: an rclone section the panel sends along – written for this run only, removed afterwards. */
function runRcloneConfig (section: unknown): string | null {
  if (section === null || section === undefined) return null
  if (typeof section !== 'string' || section.length > 64 * 1024 || !/^\[t_[a-z][a-z0-9-]{0,23}\]\n/.test(section)) bad('rclone: invalid target')
  const f = join(SECRETS_DIR, `backup-run-${Date.now()}-${randomBytes(4).toString('hex')}.conf`)
  writeSecret(f, section as string)
  return f
}

/** Leftovers of runs the agent did not finish (it was restarted). */
export function agentCleanBackupSecrets (): void {
  if (!existsSync(SECRETS_DIR)) return
  for (const f of readdirSync(SECRETS_DIR)) if (/^backup-run-\d{13}-[0-9a-f]{8}\.conf$/.test(f)) rmSync(join(SECRETS_DIR, f), { force: true })
}

function backupTargetString (v: unknown, what: string, prefix: RegExp): string {
  if (typeof v !== 'string' || !prefix.test(v) || v.length > 1000 || /[\0\r\n]/.test(v) || v.split('/').includes('..')) bad(`${what}: invalid`)
  return v as string
}

/** A backup of one service of this node, straight to the target (the panel paused saving if the server runs). */
export async function agentBackupRun (b: { service?: string; work?: BackupWork; rclone?: string | null }, job: Job): Promise<BackupResult> {
  const s = getServer(String(b.service))
  const w = b.work
  if (!w || typeof w !== 'object') bad('work')
  if (w.stdin) bad('no commands from the panel')
  if (w.base !== s.dir) bad(`base must be the folder of ${s.id}`)
  if (w.mode !== 'incremental' && w.mode !== 'archive') bad('mode')
  if (w.compression !== 'gzip' && w.compression !== 'zstd') bad('compression')
  const work: BackupWork = {
    mode: w.mode, compression: w.compression, base: s.dir,
    include: validateGlobList(w.include, 'include'), exclude: validateGlobList(w.exclude, 'exclude', 100),
    tags: (Array.isArray(w.tags) ? w.tags : []).map(t => String(t)).filter(t => /^[^,\s]{1,600}$/.test(t)).slice(0, 10),
    rcloneConfig: null,
    ...(w.mode === 'incremental'
      ? { repository: backupTargetString(w.repository, 'repository', /^rclone:t_[a-z][a-z0-9-]{0,23}:/), password: String(w.password || '') }
      : { archive: backupTargetString(w.archive, 'archive', /^t_[a-z][a-z0-9-]{0,23}:/), sigKey: /^[0-9a-f]{64}$/.test(String(w.sigKey)) ? String(w.sigKey) : bad('sigKey'), sigPath: archiveAt(String(w.archive), String(w.sigPath)) ? String(w.sigPath) : bad('sigPath') })
  }
  if (work.mode === 'incremental' && work.password!.length < 8) bad('password')
  const conf = runRcloneConfig(b.rclone)
  try {
    return await performBackup({ ...work, rcloneConfig: conf }, job)
  } finally {
    if (conf) rmSync(conf, { force: true })
  }
}

/** A restore into a (stopped) service of this node, straight from the target. */
export async function agentBackupRestore (b: { service?: string; work?: RestoreWork; rclone?: string | null; keepOld?: boolean }, job: Job): Promise<{ replaced: string[]; missing: string[] }> {
  const s = getServer(String(b.service))
  if (javaPid(s.dir)) throw createError({ statusCode: 409, statusMessage: `stop ${s.id} first` })
  const w = b.work
  if (!w || typeof w !== 'object' || (w.kind !== 'restic' && w.kind !== 'archive')) bad('work')
  const paths = normalizeRestorePaths(w.paths)
  const conf = runRcloneConfig(b.rclone)
  cleanRestoreStaging(s.dir)
  const staging = restoreStagingDir(s.dir)
  try {
    const work: RestoreWork = w.kind === 'restic'
      ? { kind: 'restic', repository: backupTargetString(w.repository, 'repository', /^rclone:t_[a-z][a-z0-9-]{0,23}:/), password: String(w.password || ''), snapshot: String(w.snapshot || '').replace(/[^0-9a-f]/g, ''), base: backupTargetString(w.base, 'base', /^\//), paths, included: Array.isArray(w.included) ? normalizeRestorePaths(w.included) : null, staging, rcloneConfig: conf }
      : { kind: 'archive', archive: backupTargetString(w.archive, 'archive', /^t_[a-z][a-z0-9-]{0,23}:/), paths, staging, rcloneConfig: conf, sigKey: /^[0-9a-f]{64}$/.test(String(w.sigKey)) ? String(w.sigKey) : bad('sigKey'), sigPath: archiveAt(String(w.archive), String(w.sigPath)) ? String(w.sigPath) : bad('sigPath') }
    const included = await restoreToStaging(work, job)
    const keep = b.keepOld ? join(ARCHIVE_DIR, 'restore-replaced', `${s.id}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`) : undefined
    return swapRestored(s.dir, staging, paths, included, job, { keepOldIn: keep })
  } finally {
    rmSync(staging, { recursive: true, force: true })
    if (conf) rmSync(conf, { force: true })
  }
}
