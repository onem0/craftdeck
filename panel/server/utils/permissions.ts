// Network permissions with LuckPerms (like CloudNet's permission module, but LuckPerms does the work):
// - craftdeck installs the official LuckPerms jar (Modrinth, sha512 verified) into every service of the cloud whose
//   software takes it (Paper, Purpur, Folia: the Bukkit build; Velocity – not vanilla or Fabric, see software.ts),
// - and gives every service the same LuckPerms configuration through environment variables in .craftdeck/env:
//   shared SQL storage, messaging, and the server context = the service's main group (all lobby-N share "lobby").
//   The database password stays in a mode-600 file in secrets/ that .craftdeck/env sources.
// - Reading and changing groups, users and nodes goes through the LuckPerms API on the proxy (bridge "perms.*").
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'

export interface PluginJar { version: string; versionId: string; file: string; url: string; sha512: string }
export interface PermissionsConfig {
  enabled: boolean
  luckperms: { paper?: PluginJar; velocity?: PluginJar }
  storage: {
    type: 'postgresql' | 'mysql' | 'mariadb'
    address: string // host:port
    database: string
    username: string
    credentialsFile: string // KEY=value file (mode 600) with LUCKPERMS_DATA_PASSWORD (inside CRAFTDECK_HOME: relative)
    container?: string | null // name of the Docker container craftdeck created for it
  }
  messaging: 'pluginmsg' | 'sql' | 'none'
  syncMinutes: number
}

export function defaultPermissions (): PermissionsConfig {
  return {
    enabled: false,
    luckperms: {},
    storage: { type: 'postgresql', address: '127.0.0.1:5432', database: 'luckperms', username: 'luckperms', credentialsFile: 'secrets/permissions.env', container: null },
    messaging: 'pluginmsg',
    syncMinutes: 2
  }
}

export function permissionsConfig (): PermissionsConfig {
  const p = getConfig().permissions as Partial<PermissionsConfig> | undefined
  const d = defaultPermissions()
  return { ...d, ...(p || {}), luckperms: { ...(p?.luckperms || {}) }, storage: { ...d.storage, ...(p?.storage || {}) } }
}

export function credentialsPath (c = permissionsConfig()): string {
  return isAbsolute(c.storage.credentialsFile) ? c.storage.credentialsFile : join(CRAFTDECK_HOME, c.storage.credentialsFile)
}

// ---------------------------------------------------------------- LuckPerms jars (Modrinth)

const MODRINTH = 'https://api.modrinth.com/v2'
export const LUCKPERMS_JAR: Record<BridgePlatform, RegExp> = { paper: /^LuckPerms-(Bukkit|Paper).*\.jar$/i, velocity: /^LuckPerms-Velocity.*\.jar$/i }

/** The LuckPerms release for a platform on Modrinth: the newest, or the given version number (e.g. 5.5.71). */
export async function resolveLuckPerms (platform: BridgePlatform, version?: string): Promise<PluginJar> {
  const loader = platform === 'paper' ? 'paper' : 'velocity'
  const list = await getJson<any[]>(`${MODRINTH}/project/luckperms/version?loaders=${encodeURIComponent(JSON.stringify([loader]))}`)
  const want = version?.replace(/^v/, '')
  const v = list.find(x => x.version_type === 'release' && (!want || String(x.version_number).replace(/^v/, '').split('-')[0] === want))
  if (!v) throw createError({ statusCode: 404, statusMessage: `LuckPerms ${want || '(latest)'} for ${loader} not found on Modrinth` })
  const f = v.files.find((x: any) => x.primary) || v.files[0]
  return { version: String(v.version_number).replace(/^v/, '').split('-')[0]!, versionId: v.id, file: f.filename, url: f.url, sha512: f.hashes.sha512 }
}

/** Path of the verified jar in the node cache (downloaded once). */
export async function luckpermsJar (platform: BridgePlatform, job: Job | null): Promise<string> {
  const c = permissionsConfig()
  let j = c.luckperms[platform]
  if (!j) {
    j = await resolveLuckPerms(platform)
    updateConfig(x => { x.permissions = { ...permissionsConfig(), luckperms: { ...permissionsConfig().luckperms, [platform]: j } } })
  }
  const target = join(CACHE_DIR, 'plugins', j.file)
  if (!existsSync(target)) {
    if (job) jobLog(job, `downloading ${j.file} (Modrinth, sha512) …`)
    await downloadVerified(j.url, target, { algo: 'sha512', value: j.sha512 })
  }
  return target
}

export function jarsIn (dir: string, platform: BridgePlatform): string[] {
  const p = join(dir, 'plugins')
  return existsSync(p) ? readdirSync(p).filter(f => LUCKPERMS_JAR[platform].test(f)) : []
}

/** Puts the configured LuckPerms jar into a (stopped) server folder; other LuckPerms jars go to the backups. */
export async function installLuckPerms (dir: string, platform: BridgePlatform, backupId: string, job: Job | null): Promise<string> {
  const jar = await luckpermsJar(platform, job)
  const file = jar.split('/').pop()!
  const plugins = join(dir, 'plugins')
  mkdirSync(plugins, { recursive: true })
  for (const old of jarsIn(dir, platform)) {
    if (old === file) return file
    const b = join(BACKUP_DIR, 'plugins', backupId)
    mkdirSync(b, { recursive: true, mode: 0o700 })
    renameSync(join(plugins, old), join(b, `${old}.${Date.now()}`))
    if (job) jobLog(job, `old ${old} moved to the backups`)
  }
  linkOrCopy(jar, join(plugins, file))
  if (job) jobLog(job, `LuckPerms ${file} installed`)
  return file
}

// ---------------------------------------------------------------- per-service environment

/** The LuckPerms server context of a server: its main group (proxies, lobbies …), otherwise its id. */
export function permissionContext (s: ServerEntry): string {
  return (s.group || s.id).toLowerCase()
}

const q = (v: string) => `'${String(v).replace(/'/g, `'\\''`)}'`

/**
 * Writes <server>/.craftdeck/env (mode 600): environment for the next start. start.sh sources it (services created
 * by craftdeck do that; static servers with their own start.sh need the line from docs/permissions.md).
 */
export function writeServiceEnv (s: ServerEntry): void {
  const c = permissionsConfig()
  const lines = ['# written by craftdeck before every start – do not edit (see docs/permissions.md)']
  if (c.enabled) {
    lines.push(
      `LUCKPERMS_SERVER=${q(permissionContext(s))}`,
      `LUCKPERMS_STORAGE_METHOD=${q(c.storage.type)}`,
      `LUCKPERMS_DATA_ADDRESS=${q(c.storage.address)}`,
      `LUCKPERMS_DATA_DATABASE=${q(c.storage.database)}`,
      `LUCKPERMS_DATA_USERNAME=${q(c.storage.username)}`,
      `LUCKPERMS_MESSAGING_SERVICE=${q(c.messaging)}`,
      `LUCKPERMS_SYNC_MINUTES=${q(String(c.syncMinutes))}`,
      // the password (LUCKPERMS_DATA_PASSWORD) only lives in the credentials file
      `[ -f ${q(credentialsPath(c))} ] && . ${q(credentialsPath(c))}`,
      // the credentials file may set the server name too – the service's context always wins
      `LUCKPERMS_SERVER=${q(permissionContext(s))}`,
      // on a remote node the database is reached through the panel's SSH tunnel: an address in the credentials file
      // (written for the panel machine) must not win there
      ...(IS_AGENT ? [`LUCKPERMS_DATA_ADDRESS=${q(c.storage.address)}`] : [])
    )
  }
  const dir = join(s.dir, '.craftdeck')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(join(dir, 'env'), lines.join('\n') + '\n', { mode: 0o600 })
  chmodSync(join(dir, 'env'), 0o600)
}

export function envSourced (s: ServerEntry): boolean {
  try { return readFileSync(join(s.dir, 'start.sh'), 'utf8').includes('.craftdeck/env') } catch { return false }
}

/** Before a server starts: LuckPerms jar (if permissions are on) and .craftdeck/env. */
export async function prepareServerPlugins (s: ServerEntry, job: Job): Promise<void> {
  writeServiceEnv(s)
  const c = permissionsConfig()
  if (!c.enabled || !s.task) return
  const platform = software(s.type).luckperms
  if (!platform) { jobLog(job, `${software(s.type).label}: LuckPerms is not installed by craftdeck (no network permissions on ${s.name})`); return }
  try {
    await installLuckPerms(s.dir, platform, s.id, job)
  } catch (e: any) {
    jobLog(job, `LuckPerms not installed: ${e.message}`)
  }
  if (!envSourced(s)) jobLog(job, `warning: ${s.name}'s start.sh does not load .craftdeck/env – LuckPerms will not get the network settings (see docs/permissions.md)`)
}

// ---------------------------------------------------------------- status

export function permissionsStatus () {
  const c = permissionsConfig()
  const services = getConfig().servers.filter(s => (s.task || isProxyType(s.type)) && software(s.type).luckperms).map((s) => {
    const platform = software(s.type).luckperms!
    const remote = isRemote(s)
    const jar = remote ? remoteService(s)?.luckperms ?? null : jarsIn(s.dir, platform).sort().pop() || null
    const want = c.luckperms[platform]?.file || null
    const live = serviceStatus(s.id)?.server?.luckperms as { version?: string; server?: string } | undefined
    return {
      service: s.id, name: s.name, type: s.type, running: !!pidOf(s), context: permissionContext(s), node: s.node || 'local',
      jar, wanted: want, current: !!jar && (!want || jar === want), envSourced: s.dynamic || remote ? true : envSourced(s),
      luckperms: live || null, contextOk: live ? live.server === permissionContext(s) : null
    }
  })
  const credentials = credentialsPath(c)
  return {
    enabled: c.enabled,
    luckperms: c.luckperms,
    storage: { ...c.storage, credentialsExists: existsSync(credentials), credentialsPath: credentials },
    messaging: c.messaging,
    syncMinutes: c.syncMinutes,
    proxy: permissionsProxy(),
    services
  }
}

/** The proxy that answers permission requests (a connected Velocity service with LuckPerms). */
export function permissionsProxy (): string | null {
  const online = connectedServices()
  const p = getConfig().servers.find(s => s.type === 'velocity' && online.has(s.id) && serviceStatus(s.id)?.server?.luckperms)
  return p?.id || null
}

export async function permsRequest (op: string, params: Record<string, unknown> = {}): Promise<any> {
  const proxy = permissionsProxy()
  if (!proxy) throw createError({ statusCode: 409, statusMessage: 'No connected proxy with LuckPerms – switch permissions on and (re)start the proxy' })
  const r = await coreRequest(proxy, op, params)
  if (!r.ok) throw createError({ statusCode: 400, statusMessage: r.message || 'failed' })
  return op === 'perms.apply' ? { message: r.message } : r.data
}

// ---------------------------------------------------------------- settings

export function validatePermissions (b: any): PermissionsConfig {
  const c = permissionsConfig()
  if (b.enabled !== undefined) c.enabled = !!b.enabled
  const st = b.storage || {}
  if (st.type !== undefined) { if (!['postgresql', 'mysql', 'mariadb'].includes(st.type)) throw createError({ statusCode: 400, statusMessage: 'storage.type: postgresql|mysql|mariadb' }); c.storage.type = st.type }
  if (st.address !== undefined) { if (!/^[\w.-]{1,253}:\d{1,5}$/.test(st.address)) throw createError({ statusCode: 400, statusMessage: 'storage.address: host:port' }); c.storage.address = st.address }
  for (const k of ['database', 'username'] as const) {
    if (st[k] !== undefined) { if (!/^[\w.-]{1,64}$/.test(st[k])) throw createError({ statusCode: 400, statusMessage: `storage.${k}` }); c.storage[k] = st[k] }
  }
  if (st.credentialsFile !== undefined) {
    const f = String(st.credentialsFile)
    if (!/^secrets\/[\w.-]+(\/[\w.-]+)*$/.test(f) || f.length > 200 || f.split('/').some(x => x === '..' || x === '.')) throw createError({ statusCode: 400, statusMessage: 'storage.credentialsFile: a file in the secrets/ folder of the network, e.g. secrets/permissions.env' })
    c.storage.credentialsFile = f
  }
  if (b.messaging !== undefined) { if (!['pluginmsg', 'sql', 'none'].includes(b.messaging)) throw createError({ statusCode: 400, statusMessage: 'messaging: pluginmsg|sql|none' }); c.messaging = b.messaging }
  if (b.syncMinutes !== undefined) c.syncMinutes = Math.max(-1, Math.min(1440, Math.round(Number(b.syncMinutes))))
  return c
}

/** Stores the database password in the credentials file (mode 600) – it never goes into config.json. */
export function setStoragePassword (password: string): void {
  if (!password || password.length > 200 || /[\r\n]/.test(password)) throw createError({ statusCode: 400, statusMessage: 'password' })
  const f = credentialsPath()
  // only ever write inside <network>/secrets/ – also if config.json was edited by hand – and never through a symlink
  const secrets = join(CRAFTDECK_HOME, 'secrets')
  mkdirSync(secrets, { recursive: true, mode: 0o700 })
  if (!resolve(f).startsWith(resolve(secrets) + sep)) throw createError({ statusCode: 400, statusMessage: 'the password file must be inside the secrets/ folder of the network' })
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 })
  const root = realpathSync(secrets)
  if (!(realpathSync(dirname(f)) + sep).startsWith(root + sep)) throw createError({ statusCode: 400, statusMessage: 'the password file must be inside the secrets/ folder of the network' })
  for (const x of [f, f + '.tmp']) { try { if (lstatSync(x).isSymbolicLink()) throw createError({ statusCode: 400, statusMessage: 'the password file must not be a symlink' }) } catch (e: any) { if (e?.statusCode) throw e } }
  rmSync(f + '.tmp', { force: true })
  let lines: string[] = []
  try { lines = readFileSync(f, 'utf8').split('\n').filter(l => l && !l.startsWith('LUCKPERMS_DATA_PASSWORD=')) } catch {}
  lines.push(`LUCKPERMS_DATA_PASSWORD=${q(password)}`)
  writeFileSync(f + '.tmp', lines.join('\n') + '\n', { mode: 0o600, flag: 'wx' })
  renameSync(f + '.tmp', f)
  chmodSync(f, 0o600)
}

// ---------------------------------------------------------------- managed database container (optional)

/** A PostgreSQL container for LuckPerms on 127.0.0.1 (Docker), created by craftdeck. */
export async function createDatabaseContainer (port: number, job: Job): Promise<void> {
  if (!(await tryRun('docker', ['version', '--format', '{{.Server.Version}}'], { timeout: 15000 })).ok) throw new Error('Docker is not available (or this user may not use it)')
  const name = `craftdeck-${createHashShort(CRAFTDECK_HOME)}-postgres`
  if ((await tryRun('docker', ['inspect', name], { timeout: 15000 })).ok) throw new Error(`a container ${name} exists already`)
  const pw = randomBytes(24).toString('base64url')
  jobLog(job, `creating ${name} (postgres:17-alpine, 127.0.0.1:${port}) …`)
  const r = await tryRun('docker', ['run', '-d', '--name', name, '--restart', 'unless-stopped', '-p', `127.0.0.1:${port}:5432`,
    '-e', 'POSTGRES_USER=luckperms', '-e', 'POSTGRES_DB=luckperms', '-e', `POSTGRES_PASSWORD=${pw}`,
    '-v', `${name}-data:/var/lib/postgresql/data`, '--memory', '256m', 'postgres:17-alpine'], { timeout: 600000 })
  if (!r.ok) throw new Error(`docker run: ${r.stderr.trim().split('\n').pop()}`)
  for (let i = 0; i < 60; i++) {
    if ((await tryRun('docker', ['exec', name, 'pg_isready', '-U', 'luckperms', '-d', 'luckperms'], { timeout: 10000 })).ok) break
    await new Promise(res => setTimeout(res, 1000))
  }
  updateConfig((x) => {
    const c = permissionsConfig()
    c.storage = { ...c.storage, type: 'postgresql', address: `127.0.0.1:${port}`, database: 'luckperms', username: 'luckperms', container: name }
    x.permissions = c
  })
  setStoragePassword(pw)
  jobLog(job, `database ready – password stored in ${credentialsPath()} (mode 600)`)
}

function createHashShort (s: string): string {
  return createHash('sha1').update(s).digest('hex').slice(0, 6)
}
