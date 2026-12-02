// Panel configuration (~/.craftdeck/config.json) and the server registry.
// The registry only says WHICH directories are servers and how to run them; all real server settings stay in
// the servers' own files (server.properties, YAML/TOML configs, start.sh).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from 'node:fs'
import { homedir, hostname, totalmem } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'

// ServerType and what each type can do: software.ts
export type ServerRole = 'proxy' | 'lobby' | 'main' | 'server'

export interface PriorityConfig {
  cpus?: string // taskset list, e.g. "0,1" or "0-3"
  weight?: number // systemd CPUWeight 1..10000
  memoryLow?: string // systemd MemoryLow, e.g. "1G"
  oomScoreAdj?: number
}

export interface ServerEntry {
  id: string // short id used in API/CLI, e.g. "main"
  name: string // display name
  type: ServerType
  role: ServerRole
  dir: string // absolute server directory
  tmux: string // tmux session name
  port: number // game port (proxy: public port)
  velocityName?: string // name in velocity.toml [servers]
  rconPort?: number // for Minecraft servers (password is read from server.properties)
  autostart?: boolean // start once after every boot (default false)
  priority?: PriorityConfig
  stopWarningSeconds?: number
  // craftdeck cloud: a server that belongs to a task is a "service"
  task?: string // task name, e.g. "Lobby"
  group?: string // main group of the task (e.g. the name the proxy registers the service under)
  node?: string // node id, e.g. "local"
  dynamic?: boolean // created from templates in a temporary folder, deleted when it stops
  desired?: 'running' | 'stopped' // what the manager keeps (crash detection)
  createdAt?: string
  mcVersion?: string // version override (templates / services before the first start)
  restart?: Partial<RestartPolicy> // per-service override of the task's restart policy
  bridgeOnRestart?: boolean // swap the craftdeck bridge for the shipped one on the next start
}

/** What happens when a service stops without being stopped from the panel/CLI (crash, /stop in its console). */
export interface RestartPolicy {
  mode: 'always' | 'on-crash' | 'never' // dynamic services are replaced by a fresh one, static ones restarted
  delaySeconds: number
  maxRestarts: number // within windowMinutes – then it stays down (protection against restart loops)
  windowMinutes: number
  inMaintenance: 'restart' | 'stay-down'
}

export interface NodeEntry {
  id: string // "local"
  name: string
  address: string // address the proxy uses to reach services on this node
  ramBudgetMb: number // sum of -Xmx of all services on this node may not exceed this
  portRange: [number, number] // game ports of dynamic services
  rconPortRange: [number, number]
  maxServices: number
  servicesDir: string // folders of dynamic (tmp/) and static (static/) services – on a remote node: a path on that machine
  remote?: RemoteNode // another machine with the craftdeck node agent (docs/nodes.md) – never set for "local"
  bindAddress?: string // server-ip of services behind the proxy (default: 127.0.0.1 when address is 127.0.0.1, else all interfaces)
  tmuxPrefix?: string // tmux sessions of services are "<prefix>-<id>" (default "cd", plus a hash of CRAFTDECK_HOME if it is not ~/.craftdeck)
}

/**
 * A remote node: the panel reaches it over SSH. One SSH connection per node carries the agent API (a socket of the
 * panel → 127.0.0.1:agentPort on the node), the SDK of its services (127.0.0.1:sdkPort on the node → the panel) and
 * the LuckPerms database (127.0.0.1:dbPort on the node → the database of the panel machine).
 */
export interface RemoteNode {
  host: string // SSH host name or IP
  sshPort: number
  user: string // SSH user for the installation (e.g. root – a "craftdeck" user is created then)
  serviceUser?: string // user the agent and the services run as on the node (set by the installation)
  keyFile: string // private key of the panel for this node (made by the panel: nodes/<id>/id_ed25519)
  dir: string // agent folder on the node (program, config, templates, cache, services), absolute after the installation
  agentPort: number
  sdkPort: number
  dbPort: number
  java?: number // Java major version for the services (default 25; installed into the node folder when the machine has none)
  nodeBin?: string // Node.js the agent runs with (set by the installation)
  javaHome?: string | null // Java the installation put into the node folder (null: the machine's own)
  hostKey?: string // SHA256 fingerprint of the node's SSH host key, pinned at the first connection
  installedAt?: string
  build?: string // craftdeck build the agent runs
}

export interface GroupEntry {
  name: string // lower case, e.g. "lobby"
  templates: string[] // applied before the task templates ("group/name")
  jvmFlags: string[]
  properties: Record<string, string> // server.properties overrides
  fallback: boolean // players land here on join/kick (proxy load balancing)
  maintenance: boolean
  env?: Record<string, string> // environment variables for the services (e.g. MY_PLUGIN_SERVER=lobby)
  restart?: Partial<RestartPolicy> // default for the tasks of this group
}

export interface AutoscaleConfig {
  enabled: boolean
  playersPerService: number // capacity used for the load calculation
  scaleUpAt: number // 0..1 – start another service when the average load reaches this
  scaleDownAfterMinutes: number // stop an empty extra service after this time
}

export interface TaskEntry {
  name: string // e.g. "Lobby" – services are "lobby-1", "lobby-2", …
  displayName?: string
  groups: string[] // first = main group
  type: ServerType
  version: string // Minecraft version (26.3) – Velocity: its own version (4.3.1)
  build?: number // pinned build (Paper, Purpur, Folia, Velocity), otherwise the newest stable build when the jar is cached
  memory: string // -Xmx, e.g. "1G" or "768M"
  jvmFlags: string[]
  static: boolean // static = persistent folder; dynamic = fresh from templates, deleted on stop
  staticDir?: string // static task with exactly one service in an existing folder (e.g. ~/minecraft)
  staticServiceId?: string // id of that service (existing registered server, e.g. "main")
  minServices: number
  maxServices: number
  autostart: boolean // keep minServices running also without a running proxy (and after a reboot)
  startOrder: number // lower starts first
  maintenance: boolean
  templates: string[] // "group/name", applied in order (later ones overwrite)
  properties: Record<string, string>
  deployments: { template: string; includes: string[]; excludes: string[] }[] // copied back when a dynamic service stops
  restart?: Partial<RestartPolicy> // overrides the group default
  enabled: boolean // false = the manager starts no services of this task (minServices ignored)
  autoscale: AutoscaleConfig
  priority?: PriorityConfig
  node: string // node id
  maxPlayers?: number
  stopWarningSeconds?: number
  envFiles: string[] // sourced by start.sh (mode-600 files with KEY=value lines, e.g. database credentials)
  env?: Record<string, string> // environment variables (override the group's)
}

export interface CloudConfig {
  nodes: NodeEntry[]
  groups: GroupEntry[]
  tasks: TaskEntry[]
  maintenance: boolean // whole network
}

/** First-run setup of a network (see bootstrap.ts). */
export interface SetupState {
  done: boolean // the admin went through the setup dialog (EULA etc.)
  eulaAcceptedAt?: string
  proxyCreated?: boolean // craftdeck created the default proxy
  lobbyCreated?: boolean
  bootstrapError?: string | null
}

/** Updates of craftdeck itself (see docs/updates.md). */
export interface UpdateConfig {
  channel: 'release' | 'source' | 'branch' | 'off'
  repo?: string // owner/name on GitHub (release, branch); default: the repository the installed version was built from
  repoUrl?: string // branch channel: git URL to fetch from (default https://github.com/<repo>.git)
  apiBase?: string // GitHub API base (default https://api.github.com)
  sourceDir?: string // source channel: local git checkout
  branch: string // source / branch channel
  intervalMinutes: number // automatic check (0 = only "Check now")
  autoInstall: boolean // install panel updates automatically inside `window`
  window: string // "HH:MM-HH:MM" in the panel time zone
  prerelease: boolean // release channel: also offer pre-releases
  keep: number // installed versions to keep (at least 2)
  skip?: string | null // a version the admin chose to skip
}

export function defaultUpdates (): UpdateConfig {
  return { channel: 'release', branch: 'main', intervalMinutes: 360, autoInstall: false, window: '04:00-05:00', prerelease: false, keep: 3, skip: null }
}

/** Backups (docs/backups.md): where to (targets), what and when (plans), and the automatic backups before risky actions. */
export type BackupTargetType = 'local' | 's3' | 'smb' | 'sftp' | 'webdav' | 'drive' | 'onedrive' | 'dropbox'

export interface BackupTarget {
  id: string // e.g. "nas" – the rclone remote is "t_<id>"
  name: string
  type: BackupTargetType
  path: string // local: absolute folder; s3: bucket/prefix; smb: share/folder; others: folder on the remote
  options: Record<string, string> // settings without secrets (host, user, endpoint …) – secrets are in secrets/backup/
  auto?: boolean // created by craftdeck (the local repository of the safety backups)
  createdAt?: string
}

export interface BackupRetention { last: number; hourly: number; daily: number; weekly: number; monthly: number; yearly: number }

export interface BackupPlan {
  id: string
  name: string
  enabled: boolean
  sources: string[] // "server:<id>", "template:<group/name>", "templates", "craftdeck", "luckperms"
  include: string[] // relative paths or globs, @worlds @plugins @configs; empty = everything
  exclude: string[] // globs
  mode: 'incremental' | 'archive' // restic (deduplicated, encrypted) or a full tar archive every time
  compression: 'gzip' | 'zstd' // archive mode
  targets: string[] // 1–3 target ids
  schedule: { cron: string; timezone?: string } | null // null: only by hand or from the automation
  retention: BackupRetention
  consistency: 'save' | 'stop' // running servers: save-off/save-all around the backup, or stop → back up → start
  createdAt?: string
}

export interface BackupSafety {
  enabled: boolean
  target: string // target id (default: the local repository "safety")
  keepLast: number
  minIntervalMinutes: number // no second safety backup of a server within this time
  on: { restore: boolean; serverUpdate: boolean; pluginUpdate: boolean; pluginInstall: boolean; worldChange: boolean }
}

export interface BackupConfig {
  targets: BackupTarget[]
  plans: BackupPlan[]
  safety: BackupSafety
}

export function defaultBackups (): BackupConfig {
  return {
    targets: [],
    plans: [],
    safety: { enabled: true, target: 'safety', keepLast: 5, minIntervalMinutes: 10, on: { restore: true, serverUpdate: true, pluginUpdate: true, pluginInstall: true, worldChange: false } }
  }
}

/**
 * Web pages of the servers (docs/web.md): every TCP port a server's own process listens on (a map, statistics …) is
 * reachable through the panel's web port at /<server or task>/<port>/ – a different origin than the panel, so the
 * pages can never act as the logged-in admin.
 */
export type WebAuth = 'panel' | 'password' | 'public' | 'off'

export interface WebPortSetting {
  auth: WebAuth // panel: the panel password (or a panel session); password: an own password; public: nobody is asked; off: not reachable
  passwordHash?: string | null // bcrypt, auth "password"
}

export interface WebConfig {
  enabled: boolean
  port?: number // default: the panel port + 1
  publicUrl: string // e.g. https://web.example.net – the panel links there; its host is accepted on the web port
  allowlist?: string[] // CIDRs that may use the web port (default: the panel's allowlist)
  ports: Record<string, WebPortSetting> // "<server id or task name in lower case>/<port>"
}

export function defaultWeb (): WebConfig {
  return { enabled: true, publicUrl: '', ports: {} }
}

export interface ExtraPriority extends PriorityConfig {
  tmux: string
  name: string
}

export interface PanelConfig {
  version: 1
  panel: {
    port: number
    bind: string[] // IPs or interface names (e.g. "127.0.0.1", "eth0", "tailscale0")
    allowlist: string[] // CIDRs that may connect
    allowedHosts: string[] // extra Host header values (hostnames)
    language: 'de' | 'en'
    timezone: string
    auth: { enabled: boolean; passwordHash: string | null; sessionHours: number }
  }
  servers: ServerEntry[]
  extraPriority: ExtraPriority[]
  cloud: CloudConfig
  updates: UpdateConfig
  permissions?: PermissionsConfig
  setup?: SetupState
  mcp: { enabled: boolean } // MCP server at /mcp (tokens and their permissions are in the database)
  backups: BackupConfig
  web: WebConfig
  agent?: { sdkApi: string } // only on a node agent (CRAFTDECK_ROLE=agent): set by the panel
  integrations: {
  }
  network: {
    defaultStopWarningSeconds: number
    stopMessage?: string // announcement before a stop with players online ({server}, {seconds})
    restartMessage?: string // announcement before a restart ({server}, {seconds})
    newServerBaseDir: string // where the wizard creates new servers
    portRangeStart: number
  }
}

export const CRAFTDECK_HOME = resolve(process.env.CRAFTDECK_HOME || join(homedir(), '.craftdeck'))
export const CONFIG_FILE = join(CRAFTDECK_HOME, 'config.json')
export const TOKEN_FILE = join(CRAFTDECK_HOME, 'api-token')
export const DATA_DIR = join(CRAFTDECK_HOME, 'data')
export const BACKUP_DIR = join(CRAFTDECK_HOME, 'backups')
export const ARCHIVE_DIR = join(CRAFTDECK_HOME, 'archive')
export const TEMPLATES_DIR = join(CRAFTDECK_HOME, 'templates')
export const CACHE_DIR = join(CRAFTDECK_HOME, 'cache')

export const DEFAULT_ALLOWLIST = [
  '127.0.0.0/8', '::1/128', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', 'fc00::/7', 'fe80::/10'
]

export function expandHome (p: string): string {
  return p.startsWith('~/') ? join(homedir(), p.slice(2)) : p
}

function defaults (): PanelConfig {
  return {
    version: 1,
    panel: {
      port: 8420,
      bind: ['127.0.0.1'],
      allowlist: [...DEFAULT_ALLOWLIST],
      allowedHosts: [hostname(), `${hostname()}.local`],
      language: 'en',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      auth: { enabled: false, passwordHash: null, sessionHours: 24 * 7 }
    },
    servers: [],
    extraPriority: [],
    cloud: defaultCloud(),
    updates: defaultUpdates(),
    mcp: { enabled: false },
    backups: defaultBackups(),
    web: defaultWeb(),
    integrations: {},
    network: { defaultStopWarningSeconds: 60, newServerBaseDir: homedir(), portRangeStart: 25566 }
  }
}

export function defaultCloud (): CloudConfig {
  const mem = Math.floor(totalmem() / 1024 / 1024)
  return {
    nodes: [{
      id: 'local',
      name: hostname(),
      address: '127.0.0.1',
      ramBudgetMb: Math.max(1024, Math.floor(mem * 0.75)),
      portRange: [30000, 30099],
      rconPortRange: [30100, 30199],
      maxServices: 20,
      servicesDir: join(CRAFTDECK_HOME, 'services')
    }],
    groups: [],
    tasks: [],
    maintenance: false
  }
}

let cached: PanelConfig | null = null

export function ensureHome (): void {
  for (const d of [CRAFTDECK_HOME, DATA_DIR, BACKUP_DIR, ARCHIVE_DIR]) {
    if (!existsSync(d)) mkdirSync(d, { recursive: true, mode: 0o700 })
  }
  try { chmodSync(CRAFTDECK_HOME, 0o700) } catch {}
}

export function getConfig (): PanelConfig {
  if (cached) return cached
  ensureHome()
  const d = defaults()
  if (!existsSync(CONFIG_FILE)) {
    cached = d
    saveConfig(d)
    return d
  }
  const raw = withHomePaths(JSON.parse(readFileSync(CONFIG_FILE, 'utf8')) as Partial<PanelConfig>, p => resolve(CRAFTDECK_HOME, p))
  cached = {
    ...d,
    ...raw,
    panel: { ...d.panel, ...(raw.panel || {}), auth: { ...d.panel.auth, ...(raw.panel?.auth || {}) } },
    integrations: { ...d.integrations, ...(raw.integrations || {}) },
    network: { ...d.network, ...(raw.network || {}) },
    servers: raw.servers || [],
    extraPriority: raw.extraPriority || [],
    cloud: { ...d.cloud, ...(raw.cloud || {}) },
    updates: { ...d.updates, ...(raw.updates || {}) },
    mcp: { ...d.mcp, ...(raw.mcp || {}) },
    web: { ...d.web, ...(raw.web || {}), ports: raw.web?.ports || {} },
    backups: {
      ...d.backups,
      ...(raw.backups || {}),
      targets: raw.backups?.targets || [],
      plans: raw.backups?.plans || [],
      safety: { ...d.backups.safety, ...(raw.backups?.safety || {}), on: { ...d.backups.safety.on, ...(raw.backups?.safety?.on || {}) } }
    }
  }
  return cached
}

/**
 * Paths inside CRAFTDECK_HOME are stored relative to it ("services/static/main"), so the whole data folder can be
 * moved or copied; in memory they are always absolute. Paths outside of it stay absolute.
 */
function withHomePaths<T extends Partial<PanelConfig>> (c: T, fix: (p: string) => string): T {
  const f = (p?: string) => (typeof p === 'string' && p ? fix(p) : p)
  for (const s of c.servers || []) s.dir = f(s.dir)!
  for (const n of c.cloud?.nodes || []) n.servicesDir = f(n.servicesDir)!
  for (const t of c.cloud?.tasks || []) {
    if (t.staticDir) t.staticDir = f(t.staticDir)
    if (Array.isArray(t.envFiles)) t.envFiles = t.envFiles.map(x => f(x)!)
  }
  if (c.updates?.sourceDir) c.updates.sourceDir = f(c.updates.sourceDir)
  for (const t of c.backups?.targets || []) if (t.type === 'local') t.path = f(t.path)!
  if (c.network?.newServerBaseDir) c.network.newServerBaseDir = f(c.network.newServerBaseDir)!
  return c
}

function relativeToHome (p: string): string {
  if (!isAbsolute(p)) return p
  const r = relative(CRAFTDECK_HOME, p)
  return r && !r.startsWith('..') && !isAbsolute(r) ? r : p
}

export function saveConfig (c: PanelConfig): void {
  ensureHome()
  const tmp = CONFIG_FILE + '.tmp'
  writeFileSync(tmp, JSON.stringify(withHomePaths(structuredClone(c), relativeToHome), null, 2) + '\n', { mode: 0o600 })
  renameSync(tmp, CONFIG_FILE)
  cached = c
}

export function updateConfig (fn: (c: PanelConfig) => void): PanelConfig {
  const c = structuredClone(getConfig())
  fn(c)
  saveConfig(c)
  return c
}

export function reloadConfig (): PanelConfig {
  cached = null
  return getConfig()
}

export function getServer (id: string): ServerEntry {
  const s = getConfig().servers.find(x => x.id === id)
  if (!s) throw createError({ statusCode: 404, statusMessage: `Unknown server: ${id}` })
  return s
}

export function proxyServer (): ServerEntry | undefined {
  return getConfig().servers.find(s => isProxyType(s.type))
}

// ---------------------------------------------------------------- API token (CLI)

export function readToken (): string {
  ensureHome()
  if (!existsSync(TOKEN_FILE)) return rotateToken()
  return readFileSync(TOKEN_FILE, 'utf8').trim()
}

export function rotateToken (): string {
  ensureHome()
  const t = 'cdk_' + randomBytes(24).toString('base64url')
  writeFileSync(TOKEN_FILE, t + '\n', { mode: 0o600 })
  chmodSync(TOKEN_FILE, 0o600)
  return t
}
