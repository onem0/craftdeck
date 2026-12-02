// Backup targets: where backups go. A local folder, or an rclone remote (S3, SMB, SFTP, WebDAV, Google Drive,
// OneDrive, Dropbox). Settings without secrets are in config.json (backups.targets); secrets only in
// secrets/backup/rclone.conf (mode 600, one section "t_<id>" per target – rclone itself keeps the OAuth tokens of
// cloud drives fresh there) and the key of each target's restic repository in secrets/backup/<id>.key.
// Without that key the incremental backups of a target cannot be read – the panel offers a recovery kit (target
// settings, credentials, key) to keep somewhere else.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'

export const BACKUP_SECRETS = join(CRAFTDECK_HOME, 'secrets', 'backup')
export const RCLONE_CONF = join(BACKUP_SECRETS, 'rclone.conf')
const TARGET_ID = /^[a-z][a-z0-9-]{0,23}$/

export interface TargetField {
  key: string
  label: string
  secret?: boolean // only in rclone.conf; empty on edit = keep
  obscure?: boolean // rclone stores it obscured
  required?: boolean
  placeholder?: string
  hint?: string
  options?: string[] // a choice
  multiline?: boolean
  rclone?: string | null // option name in rclone.conf (default: key; null: not an rclone option)
}

export interface TargetTypeDef {
  type: BackupTargetType
  label: string
  pathLabel: string
  pathPlaceholder: string
  pathHint?: string
  fields: TargetField[]
  oauth?: boolean
  direct: boolean // a node can write to it itself (else its data goes through the panel)
}

/** What each kind of target needs – also the forms in the panel. */
export const TARGET_TYPES: TargetTypeDef[] = [
  { type: 'local', label: 'Local folder', pathLabel: 'Folder on the panel machine', pathPlaceholder: '/mnt/backup/craftdeck', pathHint: 'An absolute path. A second disk or a mounted NAS share is best – a folder on the same disk only protects against mistakes, not against a broken disk.', fields: [], direct: false },
  {
    type: 's3',
    label: 'S3 (AWS, Cloudflare R2, Wasabi, Backblaze, Hetzner, MinIO …)',
    pathLabel: 'Bucket and folder',
    pathPlaceholder: 'my-bucket/craftdeck',
    fields: [
      { key: 'provider', label: 'Provider', options: ['AWS', 'Cloudflare', 'Wasabi', 'Minio', 'Ceph', 'DigitalOcean', 'IDrive', 'Other', 'Rclone'], required: true },
      { key: 'endpoint', label: 'Endpoint', placeholder: 'https://s3.eu-central-1.amazonaws.com', hint: 'Empty for AWS (then the region decides).' },
      { key: 'region', label: 'Region', placeholder: 'eu-central-1' },
      { key: 'access_key_id', label: 'Access key ID', required: true },
      { key: 'secret_access_key', label: 'Secret access key', secret: true, required: true }
    ],
    direct: true
  },
  {
    type: 'smb',
    label: 'Samba / Windows share (SMB)',
    pathLabel: 'Share and folder',
    pathPlaceholder: 'backup/craftdeck',
    pathHint: 'The first part is the share name.',
    fields: [
      { key: 'host', label: 'Host', placeholder: 'nas.local', required: true },
      { key: 'port', label: 'Port', placeholder: '445' },
      { key: 'user', label: 'User', required: true },
      { key: 'pass', label: 'Password', secret: true, obscure: true },
      { key: 'domain', label: 'Domain', placeholder: 'WORKGROUP' }
    ],
    direct: true
  },
  {
    type: 'sftp',
    label: 'SFTP (any server or NAS over SSH)',
    pathLabel: 'Folder',
    pathPlaceholder: 'backups/craftdeck',
    pathHint: 'Relative to the home folder of the user, or absolute.',
    fields: [
      { key: 'host', label: 'Host', required: true },
      { key: 'port', label: 'Port', placeholder: '22' },
      { key: 'user', label: 'User', required: true },
      { key: 'pass', label: 'Password', secret: true, obscure: true, hint: 'Or a private key below.' },
      { key: 'key_pem', label: 'Private key (PEM)', secret: true, multiline: true, placeholder: '-----BEGIN OPENSSH PRIVATE KEY-----' }
    ],
    direct: true
  },
  {
    type: 'webdav',
    label: 'WebDAV (Nextcloud, ownCloud, NAS)',
    pathLabel: 'Folder',
    pathPlaceholder: 'Backups/craftdeck',
    fields: [
      { key: 'url', label: 'URL', placeholder: 'https://cloud.example.com/remote.php/dav/files/USER', required: true },
      { key: 'vendor', label: 'Server', options: ['nextcloud', 'owncloud', 'sharepoint', 'fastmail', 'other'], required: true },
      { key: 'user', label: 'User', required: true },
      { key: 'pass', label: 'Password / app password', secret: true, obscure: true }
    ],
    direct: true
  },
  {
    type: 'drive',
    label: 'Google Drive',
    pathLabel: 'Folder',
    pathPlaceholder: 'craftdeck-backups',
    oauth: true,
    fields: [
      { key: 'client_id', label: 'Own OAuth client ID (optional)', hint: 'rclone\'s shared client is rate limited – an own client from the Google Cloud console is faster.' },
      { key: 'client_secret', label: 'Own OAuth client secret', secret: true },
      { key: 'token', label: 'Sign-in', secret: true, rclone: 'token' }
    ],
    direct: false
  },
  {
    type: 'onedrive',
    label: 'Microsoft OneDrive',
    pathLabel: 'Folder',
    pathPlaceholder: 'craftdeck-backups',
    oauth: true,
    fields: [
      { key: 'token', label: 'Sign-in', secret: true },
      { key: 'drive_id', label: 'Drive ID' },
      { key: 'drive_type', label: 'Drive type', options: ['personal', 'business', 'documentLibrary'] }
    ],
    direct: false
  },
  {
    type: 'dropbox',
    label: 'Dropbox',
    pathLabel: 'Folder',
    pathPlaceholder: 'craftdeck-backups',
    oauth: true,
    fields: [{ key: 'token', label: 'Sign-in', secret: true }],
    direct: false
  }
]

export function targetType (t: BackupTargetType | string): TargetTypeDef {
  const d = TARGET_TYPES.find(x => x.type === t)
  if (!d) throw createError({ statusCode: 400, statusMessage: `unknown target type ${t}` })
  return d
}

export function getTarget (id: string): BackupTarget {
  const t = getConfig().backups.targets.find(x => x.id === id)
  if (!t) throw createError({ statusCode: 404, statusMessage: `unknown backup target: ${id}` })
  return t
}

// ---------------------------------------------------------------- rclone.conf

function ensureSecretsDir (): void {
  mkdirSync(BACKUP_SECRETS, { recursive: true, mode: 0o700 })
  chmodSync(BACKUP_SECRETS, 0o700)
  if (lstatSync(BACKUP_SECRETS).isSymbolicLink()) throw new Error(`${BACKUP_SECRETS} must not be a symlink`)
}

type Ini = Map<string, Map<string, string>>

function readIni (file: string): Ini {
  const out: Ini = new Map()
  let cur: Map<string, string> | null = null
  let text = ''
  try { text = readFileSync(file, 'utf8') } catch { return out }
  for (const raw of text.split('\n')) {
    const l = raw.trim()
    if (!l || l.startsWith('#') || l.startsWith(';')) continue
    const s = /^\[(.+)\]$/.exec(l)
    if (s) { cur = new Map(); out.set(s[1]!, cur); continue }
    const kv = /^([^=]+?)\s*=\s*(.*)$/.exec(l)
    if (kv && cur) cur.set(kv[1]!, kv[2]!)
  }
  return out
}

function iniSection (name: string, m: Map<string, string>): string {
  return `[${name}]\n${[...m].map(([k, v]) => `${k} = ${v}`).join('\n')}\n`
}

function writeIni (file: string, ini: Ini): void {
  ensureSecretsDir()
  const text = [...ini].map(([n, m]) => iniSection(n, m)).join('\n')
  writeFileSync(file + '.tmp', text, { mode: 0o600 })
  renameSync(file + '.tmp', file)
  chmodSync(file, 0o600)
}

export function remoteName (id: string): string { return `t_${id}` }

/** rclone options craftdeck always sets itself for a kind of target (never taken from outside). */
const RCLONE_FIXED: Partial<Record<BackupTargetType, Record<string, string>>> = {
  s3: { env_auth: 'false' },
  drive: { scope: 'drive.file' },
  sftp: { shell_type: 'none' }
}

/** The rclone section of a target alone (for a run on a node). */
export function targetRcloneSection (t: BackupTarget): string | null {
  if (t.type === 'local') return null
  const m = readIni(RCLONE_CONF).get(remoteName(t.id))
  if (!m) throw new Error(`target ${t.id}: its credentials are missing in ${RCLONE_CONF}`)
  return iniSection(remoteName(t.id), m)
}

/** One line values (rclone.conf has no quoting): no line breaks. */
function confValue (k: string, v: string): string {
  if (/[\r\n]/.test(v)) throw createError({ statusCode: 400, statusMessage: `${k}: no line breaks` })
  return v
}

async function obscure (v: string): Promise<string> {
  const r = await rclone(null, ['obscure', '-'], { input: v })
  if (r.code !== 0) throw rcloneError(r, 'obscure')
  return r.stdout.trim()
}

/** Writes the rclone section of a target (secrets: new values; missing ones are kept from the current section). */
async function writeRemote (t: BackupTarget, secrets: Record<string, string>): Promise<void> {
  if (t.type === 'local') return
  const def = targetType(t.type)
  const ini = readIni(RCLONE_CONF)
  const old = ini.get(remoteName(t.id)) || new Map<string, string>()
  const m = new Map<string, string>([['type', t.type]])
  for (const f of def.fields) {
    const opt = f.rclone === undefined ? f.key : f.rclone
    if (!opt) continue
    if (f.secret) {
      const v = secrets[f.key]
      if (typeof v === 'string' && v !== '') {
        if (f.key === 'key_pem') m.set(opt, v.trim().replace(/\r?\n/g, '\\n'))
        else m.set(opt, f.obscure ? await obscure(v) : confValue(f.key, v))
      } else if (old.has(opt)) m.set(opt, old.get(opt)!)
    } else if (t.options[f.key]) m.set(opt, confValue(f.key, t.options[f.key]!))
  }
  if (t.type === 's3' && !m.has('provider')) m.set('provider', 'Other')
  for (const [k, v] of Object.entries(RCLONE_FIXED[t.type] || {})) m.set(k, v)
  if (t.type === 'sftp') {
    const kh = join(BACKUP_SECRETS, `${t.id}.known_hosts`)
    if (existsSync(kh)) m.set('known_hosts_file', kh)
  }
  for (const f of def.fields) if (f.required && f.secret && !m.has(f.rclone || f.key)) throw createError({ statusCode: 400, statusMessage: `${f.label} required` })
  ini.set(remoteName(t.id), m)
  writeIni(RCLONE_CONF, ini)
}

function removeRemote (id: string): void {
  const ini = readIni(RCLONE_CONF)
  if (ini.delete(remoteName(id))) writeIni(RCLONE_CONF, ini)
}

// ---------------------------------------------------------------- paths of a target

function joinRemote (...parts: string[]): string {
  return parts.filter(Boolean).join('/').replace(/\/{2,}/g, '/')
}

/**
 * The restic repository of a target. Services of a remote node that write to a target themselves get a repository
 * of their own there (restic-node-<node>, own key): a node never holds the key of the panel's repository, which also
 * holds the panel's own data (secrets, API token, node keys).
 */
export function targetRepoUrl (t: BackupTarget, node: string | null = null): string {
  const sub = node ? `restic-node-${node}` : 'restic'
  return t.type === 'local' ? join(t.path, sub) : `rclone:${remoteName(t.id)}:${joinRemote(t.path, sub)}`
}

/** Root of the archives of a target (rclone path or absolute folder). */
export function targetArchiveRoot (t: BackupTarget): string {
  return t.type === 'local' ? join(t.path, 'archives') : `${remoteName(t.id)}:${joinRemote(t.path, 'archives')}`
}

export function targetRoot (t: BackupTarget): string {
  return t.type === 'local' ? t.path : `${remoteName(t.id)}:${t.path}`
}

/** Key file of the restic repository of a target (or of a node's repository there). */
export function targetKeyFile (id: string, node: string | null = null): string { return join(BACKUP_SECRETS, node ? `${id}.node-${node}.key` : `${id}.key`) }

export function targetKey (id: string, node: string | null = null): string {
  const f = targetKeyFile(id, node)
  if (!existsSync(f)) throw new Error(`the key of target ${id}${node ? ` for node ${node}` : ''} is missing (${f}) – import its recovery kit`)
  return readFileSync(f, 'utf8').trim()
}

function writeKey (id: string, key: string, node: string | null = null): void {
  ensureSecretsDir()
  if (!/^[\x21-\x7e]{8,200}$/.test(key)) throw createError({ statusCode: 400, statusMessage: 'key: 8–200 printable characters without spaces' })
  const f = targetKeyFile(id, node)
  writeFileSync(f + '.tmp', key + '\n', { mode: 0o600 })
  renameSync(f + '.tmp', f)
}

export function targetResticRepo (t: BackupTarget, node: string | null = null): ResticRepo {
  return { repository: targetRepoUrl(t, node), password: targetKey(t.id, node), rcloneConfig: t.type === 'local' ? null : RCLONE_CONF }
}

/** Nodes that have a repository of their own at a target (by their key files). */
export function targetNodeRepos (id: string): string[] {
  if (!existsSync(BACKUP_SECRETS)) return []
  const out: string[] = []
  for (const f of readdirSync(BACKUP_SECRETS)) {
    const m = /^(.+)\.node-([a-z][a-z0-9-]{0,23})\.key$/.exec(f)
    if (m && m[1] === id) out.push(m[2]!)
  }
  return out.sort()
}

/**
 * Key for the signatures of archives (HMAC-SHA256 of the whole file, in <archive>.sig): from the repository key of
 * whoever writes the archive – the panel, or a node into its own part. A restore checks it, so an archive put there by
 * someone else (e.g. a node with the target's credentials) is never unpacked into the panel's servers.
 */
export function archiveSigKey (id: string, node: string | null = null): string {
  return createHash('sha256').update('craftdeck-archive-signature\0' + targetKey(id, node)).digest('hex')
}

/** The repository (and key) of a node at a target: created on first use. */
export async function ensureNodeRepo (t: BackupTarget, node: string, job: Job | null): Promise<void> {
  const st = targetState(t.id)
  if (st.nodeRepos?.includes(node) && existsSync(targetKeyFile(t.id, node))) return
  const hadKey = existsSync(targetKeyFile(t.id, node))
  if (!hadKey) writeKey(t.id, randomBytes(32).toString('base64url'), node)
  const repo = targetResticRepo(t, node)
  const c = await restic(repo, ['cat', 'config'], { timeoutMs: 120_000 })
  if (c.code === 12) {
    if (!hadKey) rmSync(targetKeyFile(t.id, node), { force: true })
    throw new Error(`${t.name}: the repository of node ${node} there has another key – import the target's recovery kit`)
  }
  if (c.code === 10) {
    const i = await restic(repo, ['init', '--repository-version', '2'], { timeoutMs: 300_000 })
    if (i.code !== 0) throw resticError(i, `${t.name}: creating the repository of node ${node}`)
    if (job) jobLog(job, `${t.name}: repository of node ${node} created (own key – the node never gets the panel's key)`)
  } else if (c.code !== 0) throw resticError(c, t.name)
  setTargetState(t.id, { nodeRepos: [...new Set([...(targetState(t.id).nodeRepos || []), node])] })
}

/** rclone.conf to use with a target (null for local folders). */
export function targetRcloneConfig (t: BackupTarget): string | null { return t.type === 'local' ? null : RCLONE_CONF }

// ---------------------------------------------------------------- state (settings table)

export interface TargetState {
  initialized?: boolean
  nodeRepos?: string[] // nodes with a repository of their own at this target
  kitConfirmedAt?: string | null
  lastTest?: { ok: boolean; at: string; message: string } | null
  lastPrune?: string | null
  lastCheck?: { ok: boolean; at: string; message: string } | null
  usage?: { bytes: number; at: string } | null
  hostKey?: string | null
}

export function targetState (id: string): TargetState {
  try { return JSON.parse(getSetting(`backup.target.${id}`) || '{}') } catch { return {} }
}

export function setTargetState (id: string, patch: Partial<TargetState>): TargetState {
  const s = { ...targetState(id), ...patch }
  setSetting(`backup.target.${id}`, JSON.stringify(s))
  return s
}

// ---------------------------------------------------------------- create / change / test

function cleanOptions (def: TargetTypeDef, v: unknown): Record<string, string> {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const out: Record<string, string> = {}
  for (const f of def.fields) {
    if (f.secret) continue
    const x = o[f.key]
    if (x === undefined || x === null || x === '') { if (f.required) throw createError({ statusCode: 400, statusMessage: `${f.label} required` }); continue }
    const s = oneLine(String(x), 500).trim()
    if (f.options && !f.options.includes(s)) throw createError({ statusCode: 400, statusMessage: `${f.label}: one of ${f.options.join(', ')}` })
    if (f.key === 'port' && !/^\d{1,5}$/.test(s)) throw createError({ statusCode: 400, statusMessage: 'port: a number' })
    if (f.key === 'url' || f.key === 'endpoint') { if (!/^https?:\/\/[^\s]+$/.test(s)) throw createError({ statusCode: 400, statusMessage: `${f.label}: http(s)://…` }) }
    out[f.key] = s
  }
  return out
}

function cleanPath (t: BackupTargetType, v: unknown): string {
  const s = String(v ?? '').trim().replace(/\/+$/, '')
  if (/[\0\r\n]/.test(s) || s.length > 300) throw createError({ statusCode: 400, statusMessage: 'path: invalid' })
  if (t === 'local') {
    if (!s.startsWith('/') || s.split('/').includes('..')) throw createError({ statusCode: 400, statusMessage: 'path: an absolute folder' })
    const services = cloud().nodes.map(n => n.servicesDir)
    for (const p of [CRAFTDECK_HOME + '/services', CRAFTDECK_HOME + '/templates', CRAFTDECK_HOME + '/data', ...services]) if (s === p || s.startsWith(p + '/')) throw createError({ statusCode: 400, statusMessage: `path: not inside ${p}` })
    return s
  }
  if (s.split('/').includes('..')) throw createError({ statusCode: 400, statusMessage: 'path: no ..' })
  if (t === 's3' && !/^[a-z0-9][a-z0-9.-]{1,62}(\/|$)/.test(s)) throw createError({ statusCode: 400, statusMessage: 'path: bucket name first (lower case), e.g. my-bucket/craftdeck' })
  if (t === 'smb' && !s) throw createError({ statusCode: 400, statusMessage: 'path: the share name first, e.g. backup/craftdeck' })
  return s.replace(/^\/+/, t === 'sftp' ? '/' : '')
}

export interface TargetInput { id?: string; name?: string; type?: BackupTargetType; path?: string; options?: Record<string, unknown>; secrets?: Record<string, unknown>; key?: string }

function cleanSecrets (def: TargetTypeDef, v: unknown): Record<string, string> {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const out: Record<string, string> = {}
  for (const f of def.fields) if (f.secret && typeof o[f.key] === 'string' && o[f.key]) out[f.key] = String(o[f.key]).slice(0, 16 * 1024)
  return out
}

/** Creates a target: credentials into rclone.conf, a test, the repository (with a new key, or the key given). */
export async function createTarget (b: TargetInput, job: Job | null = null): Promise<BackupTarget> {
  const def = targetType(String(b.type))
  const id = String(b.id || '').trim() || slugId(String(b.name || def.type))
  if (!TARGET_ID.test(id)) throw createError({ statusCode: 400, statusMessage: 'id: a-z, 0-9 and -, starting with a letter (max 24)' })
  if (getConfig().backups.targets.some(t => t.id === id)) throw createError({ statusCode: 409, statusMessage: `a target ${id} exists already` })
  const t: BackupTarget = { id, name: oneLine(String(b.name || id), 80), type: def.type, path: cleanPath(def.type, b.path), options: cleanOptions(def, b.options), createdAt: new Date().toISOString() }
  await writeRemote(t, cleanSecrets(def, b.secrets))
  try {
    if (b.key) writeKey(id, String(b.key))
    await testTarget(t, job)
    await initRepository(t, job)
  } catch (e) {
    removeRemote(id)
    if (!b.key) rmSync(targetKeyFile(id), { force: true })
    rmSync(join(BACKUP_SECRETS, `${id}.known_hosts`), { force: true })
    throw e
  }
  updateConfig(c => { c.backups.targets.push(t) })
  return t
}

export async function updateTarget (id: string, b: TargetInput): Promise<BackupTarget> {
  const cur = getTarget(id)
  const def = targetType(cur.type)
  const t: BackupTarget = { ...cur, name: b.name !== undefined ? oneLine(String(b.name), 80) : cur.name, path: b.path !== undefined ? cleanPath(cur.type, b.path) : cur.path, options: b.options !== undefined ? cleanOptions(def, b.options) : cur.options }
  const ini = readIni(RCLONE_CONF)
  const before = ini.get(remoteName(id))
  await writeRemote(t, cleanSecrets(def, b.secrets))
  try {
    await testTarget(t, null)
    if (t.path !== cur.path || t.type !== cur.type || t.options.endpoint !== cur.options.endpoint || t.options.host !== cur.options.host) await initRepository(t, null)
  } catch (e) {
    if (before) { ini.set(remoteName(id), before); writeIni(RCLONE_CONF, ini) }
    throw e
  }
  updateConfig(c => { const i = c.backups.targets.findIndex(x => x.id === id); if (i >= 0) c.backups.targets[i] = t })
  return t
}

/** Removes a target from craftdeck (the backups at the target stay); its key is kept in the archive. */
export function deleteTarget (id: string): void {
  const t = getTarget(id)
  const c = getConfig().backups
  const plans = c.plans.filter(p => p.targets.includes(id)).map(p => p.name)
  if (plans.length) throw createError({ statusCode: 409, statusMessage: `used by plan(s): ${plans.join(', ')}` })
  if (c.safety.target === id && c.safety.enabled && !t.auto) throw createError({ statusCode: 409, statusMessage: 'the safety backups use this target – choose another one first' })
  removeRemote(id)
  const keepKeys = join(ARCHIVE_DIR, 'backup-keys')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  for (const node of [null, ...targetNodeRepos(id)]) {
    if (!existsSync(targetKeyFile(id, node))) continue
    mkdirSync(keepKeys, { recursive: true, mode: 0o700 })
    renameSync(targetKeyFile(id, node), join(keepKeys, `${id}${node ? `.node-${node}` : ''}-${stamp}.key`))
  }
  rmSync(join(BACKUP_SECRETS, `${id}.known_hosts`), { force: true })
  updateConfig(cc => { cc.backups.targets = cc.backups.targets.filter(x => x.id !== id) })
  useDb().prepare('DELETE FROM backup_snapshots WHERE target = ?').run(id)
  setSetting(`backup.target.${id}`, '{}')
}

/** SFTP: the host key is pinned on first use (like the nodes). */
async function pinSftpHostKey (t: BackupTarget): Promise<void> {
  const kh = join(BACKUP_SECRETS, `${t.id}.known_hosts`)
  if (existsSync(kh)) return
  const port = t.options.port || '22'
  const r = await backupProc('ssh-keyscan', ['-T', '10', '-p', port, t.options.host!], { timeoutMs: 20_000 })
  const lines = r.stdout.split('\n').filter(l => l.trim() && !l.startsWith('#'))
  if (!lines.length) throw new Error(`no SSH host key from ${t.options.host}:${port} (${r.stderr.trim().split('\n').pop() || 'not reachable'})`)
  ensureSecretsDir()
  writeFileSync(kh, lines.join('\n') + '\n', { mode: 0o600 })
  const fp = await backupProc('ssh-keygen', ['-l', '-f', kh])
  setTargetState(t.id, { hostKey: /(SHA256:\S+)/.exec(fp.stdout)?.[1] || null })
  await writeRemote(t, {})
}

export function forgetSftpHostKey (id: string): void {
  rmSync(join(BACKUP_SECRETS, `${id}.known_hosts`), { force: true })
  setTargetState(id, { hostKey: null })
}

/** Writes, reads and deletes a small file at the target. */
export async function testTarget (t: BackupTarget, job: Job | null): Promise<{ ok: true; message: string }> {
  const at = new Date().toISOString()
  try {
    if (t.type === 'local') {
      mkdirSync(t.path, { recursive: true, mode: 0o700 })
      const f = join(t.path, `.craftdeck-test-${randomBytes(4).toString('hex')}`)
      writeFileSync(f, 'ok')
      rmSync(f)
    } else {
      if (t.type === 'sftp') await pinSftpHostKey(t)
      const f = `${targetRoot(t)}/.craftdeck-test-${randomBytes(4).toString('hex')}`
      const w = await rclone(RCLONE_CONF, ['rcat', f], { input: 'ok', timeoutMs: 120_000 })
      if (w.code !== 0) throw rcloneError(w, 'writing a test file')
      const r = await rclone(RCLONE_CONF, ['cat', f], { timeoutMs: 60_000 })
      if (r.code !== 0 || r.stdout !== 'ok') throw rcloneError(r, 'reading the test file')
      const d = await rclone(RCLONE_CONF, ['deletefile', f], { timeoutMs: 60_000 })
      if (d.code !== 0) throw rcloneError(d, 'deleting the test file')
    }
    const message = 'writing, reading and deleting works'
    if (job) jobLog(job, `${t.name}: ${message}`)
    setTargetState(t.id, { lastTest: { ok: true, at, message } })
    return { ok: true, message }
  } catch (e: any) {
    setTargetState(t.id, { lastTest: { ok: false, at, message: String(e.message || e).slice(0, 300) } })
    throw createError({ statusCode: 400, statusMessage: `${t.name}: ${e.statusMessage || e.message}` })
  }
}

/** Opens the restic repository of a target, or creates it (with the stored key, or a new one). */
export async function initRepository (t: BackupTarget, job: Job | null): Promise<'opened' | 'created'> {
  const hadKey = existsSync(targetKeyFile(t.id))
  if (!hadKey) writeKey(t.id, randomBytes(32).toString('base64url'))
  const repo = targetResticRepo(t)
  const c = await restic(repo, ['cat', 'config'], { timeoutMs: 120_000 })
  if (c.code === 0) {
    setTargetState(t.id, { initialized: true })
    if (job) jobLog(job, `${t.name}: existing backup repository opened`)
    return 'opened'
  }
  let fresh = c.code === 10
  if (c.code === 12 && t.auto && t.type === 'local' && !hadKey) {
    // craftdeck's own local repository whose key is gone: it cannot be read any more – put it aside, start anew
    const aside = `${t.path}-unreadable-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`
    renameSync(t.path, aside)
    mkdirSync(t.path, { recursive: true, mode: 0o700 })
    if (job) jobLog(job, `${t.name}: the key of the existing repository is missing – it was moved to ${aside}, a new one is created`)
    console.warn(`[craftdeck] backups: unreadable safety repository moved to ${aside}`)
    fresh = true
  } else if (c.code === 12) {
    if (!hadKey) rmSync(targetKeyFile(t.id), { force: true })
    throw createError({ statusCode: 409, statusMessage: `${t.name}: there is a backup repository here already with another key – enter its key (from its recovery kit)` })
  }
  if (!fresh) throw resticError(c, `${t.name}`)
  const i = await restic(repo, ['init', '--repository-version', '2'], { timeoutMs: 300_000 })
  if (i.code !== 0) throw resticError(i, `${t.name}: creating the repository`)
  setTargetState(t.id, { initialized: true, kitConfirmedAt: t.auto ? new Date().toISOString() : null })
  if (job) jobLog(job, `${t.name}: backup repository created`)
  return 'created'
}

// ---------------------------------------------------------------- the local repository of the safety backups

export function ensureSafetyTarget (): BackupTarget {
  const c = getConfig().backups
  const existing = c.targets.find(t => t.id === c.safety.target)
  if (existing) return existing
  if (c.safety.target !== 'safety') throw new Error(`the target of the safety backups (${c.safety.target}) does not exist`)
  const t: BackupTarget = { id: 'safety', name: 'Safety backups (this machine)', type: 'local', path: join(BACKUP_DIR, 'safety'), options: {}, auto: true, createdAt: new Date().toISOString() }
  mkdirSync(t.path, { recursive: true, mode: 0o700 })
  updateConfig(cc => { if (!cc.backups.targets.some(x => x.id === 'safety')) cc.backups.targets.push(t) })
  return t
}

// ---------------------------------------------------------------- recovery kit

export interface RecoveryKit {
  craftdeck: 'backup-recovery-kit'
  version: 1
  created: string
  target: { id: string; name: string; type: BackupTargetType; path: string; options: Record<string, string> }
  rclone: string | null // the rclone section with the credentials
  sftpKnownHosts?: string | null
  key: string
  nodeKeys?: Record<string, string> // repositories of remote nodes at this target (restic-node-<node>)
  howTo: string
}

export function recoveryKit (id: string): RecoveryKit {
  const t = getTarget(id)
  const kh = join(BACKUP_SECRETS, `${id}.known_hosts`)
  return {
    craftdeck: 'backup-recovery-kit',
    version: 1,
    created: new Date().toISOString(),
    target: { id: t.id, name: t.name, type: t.type, path: t.path, options: t.options },
    rclone: targetRcloneSection(t),
    sftpKnownHosts: existsSync(kh) ? readFileSync(kh, 'utf8') : null,
    key: targetKey(id),
    nodeKeys: Object.fromEntries(targetNodeRepos(id).map(n => [n, targetKey(id, n)])),
    howTo: 'Keep this file somewhere else than the machine (password manager, USB stick). On a new installation: Backups → Targets → Import recovery kit. Without craftdeck: restic -r <repository> with this key as password (repository = <path>/restic of the target, through rclone for remote targets).'
  }
}

/** Creates a target from a recovery kit (a new installation, or after the key was lost here). */
export async function importRecoveryKit (k: unknown, job: Job | null): Promise<BackupTarget> {
  const kit = k as RecoveryKit
  if (!kit || kit.craftdeck !== 'backup-recovery-kit' || kit.version !== 1 || !kit.target || typeof kit.key !== 'string') throw createError({ statusCode: 400, statusMessage: 'not a craftdeck recovery kit' })
  const def = targetType(kit.target.type)
  let id = TARGET_ID.test(kit.target.id) ? kit.target.id : slugId(kit.target.name || def.type)
  while (getConfig().backups.targets.some(t => t.id === id)) id = (id.slice(0, 20) + '-' + randomBytes(1).toString('hex'))
  // credentials: straight from the kit's rclone section (already in rclone's form)
  if (def.type !== 'local') {
    const ini = readIni(RCLONE_CONF)
    const parsed = readIniText(String(kit.rclone || ''))
    const from = [...parsed.values()][0]
    if (!from || from.get('type') !== def.type) throw createError({ statusCode: 400, statusMessage: 'the kit has no credentials for its target' })
    // only what craftdeck itself writes for this kind of target: a kit is a file from outside, and rclone has
    // options that run commands (sftp "ssh", webdav "bearer_token_command" …) or read other files (key_file …)
    const sec = new Map<string, string>([['type', def.type]])
    for (const f of def.fields) {
      const opt = f.rclone === undefined ? f.key : f.rclone
      if (opt && from.has(opt)) sec.set(opt, confValue(opt, from.get(opt)!))
    }
    const dropped = [...from.keys()].filter(k => !sec.has(k) && !['type', ...(RCLONE_FIXED[def.type] ? Object.keys(RCLONE_FIXED[def.type]!) : []), 'known_hosts_file'].includes(k))
    if (dropped.length) { if (job) jobLog(job, `options of the kit that craftdeck does not use were left out: ${dropped.join(', ')}`) }
    for (const [k, v] of Object.entries(RCLONE_FIXED[def.type] || {})) sec.set(k, v)
    if (typeof kit.sftpKnownHosts === 'string' && kit.sftpKnownHosts.trim()) {
      ensureSecretsDir()
      writeFileSync(join(BACKUP_SECRETS, `${id}.known_hosts`), kit.sftpKnownHosts, { mode: 0o600 })
      sec.set('known_hosts_file', join(BACKUP_SECRETS, `${id}.known_hosts`))
    }
    ini.set(remoteName(id), sec)
    writeIni(RCLONE_CONF, ini)
  }
  const t: BackupTarget = { id, name: oneLine(String(kit.target.name || id), 80), type: def.type, path: cleanPath(def.type, kit.target.path), options: cleanOptions(def, kit.target.options), createdAt: new Date().toISOString() }
  writeKey(id, kit.key)
  const nodes = Object.entries(kit.nodeKeys && typeof kit.nodeKeys === 'object' ? kit.nodeKeys : {}).filter(([n, k]) => /^[a-z][a-z0-9-]{0,23}$/.test(n) && typeof k === 'string')
  for (const [n, k] of nodes) writeKey(id, k, n)
  try {
    await testTarget(t, job)
    const r = await restic(targetResticRepo(t), ['cat', 'config'], { timeoutMs: 120_000 })
    if (r.code !== 0) throw resticError(r, t.name)
  } catch (e) {
    removeRemote(id)
    for (const node of [null, ...nodes.map(([n]) => n)]) rmSync(targetKeyFile(id, node), { force: true })
    throw e
  }
  updateConfig(c => { c.backups.targets.push(t) })
  setTargetState(id, { initialized: true, kitConfirmedAt: new Date().toISOString(), nodeRepos: nodes.map(([n]) => n) })
  return t
}

function readIniText (text: string): Ini {
  const f = join(BACKUP_SECRETS, `.kit-${randomBytes(4).toString('hex')}`)
  ensureSecretsDir()
  writeFileSync(f, text, { mode: 0o600 })
  try { return readIni(f) } finally { rmSync(f, { force: true }) }
}

export function slugId (name: string): string {
  const s = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/, '')
  return /^[a-z]/.test(s) ? s : ('t-' + s).slice(0, 24).replace(/-+$/, '') || 'target'
}

/** A target for the API: settings and state, never secrets. */
export function targetView (t: BackupTarget) {
  const def = targetType(t.type)
  const sec = t.type === 'local' ? null : readIni(RCLONE_CONF).get(remoteName(t.id))
  return {
    ...t,
    typeLabel: def.label,
    direct: def.direct,
    secretsSet: Object.fromEntries(def.fields.filter(f => f.secret).map(f => [f.key, !!sec?.has(f.rclone || f.key)])),
    state: targetState(t.id),
    keyPresent: existsSync(targetKeyFile(t.id))
  }
}
