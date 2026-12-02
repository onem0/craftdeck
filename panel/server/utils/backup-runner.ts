// Running backups and restores of every kind of source (panel side):
//   server:<id>      a server of this machine – the panel backs it up itself; a service on a remote node – its agent
//                    backs it up directly to the target (S3, SMB, SFTP, WebDAV: credentials only for this run), or,
//                    for targets only the panel can write to (local folders, cloud drives), rsync copies it into a
//                    mirror on the panel first (backups/mirror/<node>/<service>) and the panel backs that up
//   template:<ref>   a template, templates: all templates
//   craftdeck        the network folder's own data (config.json, database, secrets, node keys) – no services/templates
//   luckperms        a dump of the LuckPerms database
// Running Minecraft servers: save-off + save-all flush while their files are read, save-on afterwards (or stop → back
// up → start). Everything that touches a repository goes through the backup queue (one at a time).
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Writable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'

export const MIRROR_DIR = join(BACKUP_DIR, 'mirror')
const HOME_STAGE = join(CRAFTDECK_HOME, 'staging', 'backup-craftdeck')
export const RESTORE_PENDING = join(CRAFTDECK_HOME, 'restore-pending')
/** Top-level entries of the network folder that the "craftdeck" source leaves out. */
const HOME_SKIP = new Set(['services', 'templates', 'cache', 'backups', 'archive', 'tools', 'staging', 'run', 'data', 'restore-pending', 'logs'])

// ---------------------------------------------------------------- helpers

export function sourceKey (src: string): string { return src.replace(':', '_').replace('/', '~') }
export function sourceFromKey (k: string): string { const i = k.indexOf('_'); return (i < 0 ? k : k.slice(0, i) + ':' + k.slice(i + 1)).replace('~', '/') }
function stamp (d = new Date()): string { return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z') }
function stampTime (s: string): string | null {
  const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/.exec(s)
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : null
}
function baseTag (base: string): string { return 'base:' + base.replace(/%/g, '%25').replace(/,/g, '%2C') }
function tagBase (tags: string[]): string | null {
  const t = tags.find(x => x.startsWith('base:'))
  return t ? t.slice(5).replace(/%2C/g, ',').replace(/%25/g, '%') : null
}
const ago = (iso: string) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? 'just now' : m < 120 ? `${m} min ago` : `${Math.round(m / 60)} h ago` }

export function sourceLabel (src: string): string {
  if (src.startsWith('server:')) return src.slice(7)
  if (src.startsWith('template:')) return `template ${src.slice(9)}`
  return src === 'craftdeck' ? 'craftdeck (network data)' : src === 'luckperms' ? 'LuckPerms database' : 'all templates'
}

function targetDirect (t: BackupTarget): boolean { return targetType(t.type).direct }

/** The node whose own repository (and signature key) a source uses at a target – null: the panel's. */
function repoNode (t: BackupTarget, src: string | null): string | null {
  if (!src?.startsWith('server:') || !targetDirect(t)) return null
  const s = getConfig().servers.find(x => x.id === src.slice(7))
  return s ? remoteNodeOf(s)?.id ?? null : null
}

// ---------------------------------------------------------------- consistency of running servers

async function serverRunning (s: ServerEntry): Promise<boolean> {
  const rn = remoteNodeOf(s)
  if (rn) await refreshNode(rn, true)
  return !!pidOf(s)
}

/** Runs fn while the server's world files are consistent: saved and not written (or the server stopped). */
async function withConsistency<T> (s: ServerEntry, mode: 'save' | 'stop', job: Job, fn: () => Promise<T>): Promise<T> {
  if (!(await serverRunning(s)) || !isGameServer(s)) return fn()
  if (mode === 'stop') {
    jobLog(job, `stopping ${s.name} for the backup …`)
    await stopServer(s, job, { reason: 'restart' })
    try { return await fn() } finally {
      await startServer(s, job).catch(e => jobLog(job, `starting ${s.name} again failed: ${e.message}`))
    }
  }
  saveOffActive.add(s.id)
  try {
    await command(s, 'save-off')
    const out = await command(s, 'save-all flush')
    if (out === null) await sleep(5000) // console only: no answer, give it time
    else await sleep(500)
    jobLog(job, `${s.name}: saved, saving paused while its files are read`)
  } catch (e: any) {
    saveOffActive.delete(s.id)
    await command(s, 'save-on').catch(() => {})
    throw new Error(`${s.name}: could not save the world before the backup (${e.statusMessage || e.message})`)
  }
  try { return await fn() } finally {
    await command(s, 'save-on').then(() => jobLog(job, `${s.name}: saving on again`)).catch(e => jobLog(job, `${s.name}: save-on failed (${e.message}) – run "save-on" in its console`))
    saveOffActive.delete(s.id)
  }
}

const saveOffActive = new Set<string>()

/** After a panel restart during a backup: servers whose saving was paused get "save-on". */
export async function resumeSavingAfterRestart (ids: string[]): Promise<void> {
  for (const id of ids) {
    const s = getConfig().servers.find(x => x.id === id)
    if (!s || !isGameServer(s)) continue
    for (let i = 0; i < 12; i++) {
      try { if (pidOf(s)) { await command(s, 'save-on'); console.log(`[craftdeck] backups: save-on for ${id} (a backup was interrupted)`) } break } catch { await sleep(10_000) }
    }
  }
}

// ---------------------------------------------------------------- staging of the special sources

/** A copy of the network folder's own data (the database consistently with VACUUM INTO). */
function stageHome (): string {
  rmSync(HOME_STAGE, { recursive: true, force: true })
  mkdirSync(join(HOME_STAGE, 'data'), { recursive: true, mode: 0o700 })
  for (const n of readdirSync(CRAFTDECK_HOME)) {
    if (HOME_SKIP.has(n) || n.startsWith('.')) continue
    cpSync(join(CRAFTDECK_HOME, n), join(HOME_STAGE, n), { recursive: true, verbatimSymlinks: true, preserveTimestamps: true })
  }
  const db = join(HOME_STAGE, 'data', 'craftdeck.db')
  useDb().exec(`VACUUM INTO '${db.replace(/'/g, "''")}'`)
  // in the copy, the run that makes it is done (restored later it would look interrupted), others are unknown
  const copy = new DatabaseSync(db)
  try {
    copy.prepare("UPDATE backup_runs SET state='done', finished=?, message='the backup this database comes from' WHERE state='running' AND kind='backup' AND source='craftdeck'").run(new Date().toISOString())
    copy.prepare("UPDATE backup_runs SET state='failed', message='still running when this database was backed up' WHERE state='running'").run()
  } finally { copy.close() }
  return HOME_STAGE
}

function envValue (file: string, key: string): string | null {
  try {
    const l = readFileSync(file, 'utf8').split('\n').find(x => x.startsWith(key + '='))
    if (!l) return null
    let v = l.slice(key.length + 1).trim()
    if (v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1).replace(/'\\''/g, "'")
    else if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1)
    return v
  } catch { return null }
}

/** How to reach the LuckPerms database: its craftdeck container, a container that publishes its port, or the client tools. */
async function luckpermsAccess (): Promise<{ type: 'postgresql' | 'mysql' | 'mariadb'; container: string | null; host: string; port: string; user: string; db: string; password: string | null }> {
  const c = permissionsConfig()
  const st = c.storage
  if (!c.enabled && !st.container) throw new Error('network permissions (LuckPerms) are not set up')
  const [host, port] = (st.address.includes(':') ? st.address.split(':') : [st.address, st.type === 'postgresql' ? '5432' : '3306']) as [string, string]
  let container = st.container || null
  if (!container && ['127.0.0.1', 'localhost', '::1'].includes(host)) {
    const r = await backupProc('docker', ['ps', '--filter', `publish=${port}`, '--format', '{{.Names}}'], { timeoutMs: 15_000 }).catch(() => null)
    const names = r?.code === 0 ? r.stdout.split('\n').map(x => x.trim()).filter(Boolean) : []
    if (names.length === 1) container = names[0]!
  }
  return { type: st.type, container, host, port, user: st.username, db: st.database, password: envValue(credentialsPath(c), 'LUCKPERMS_DATA_PASSWORD') }
}

async function hasCommand (cmd: string): Promise<boolean> {
  const r = await backupProc('sh', ['-c', `command -v ${cmd}`]).catch(() => null)
  return r?.code === 0
}

async function luckpermsDump (): Promise<NonNullable<BackupWork['stdin']>> {
  const a = await luckpermsAccess()
  if (a.type === 'postgresql') {
    const args = ['--clean', '--if-exists', '--no-owner', '-U', a.user, a.db]
    if (a.container) return { filename: 'luckperms.sql', command: ['docker', 'exec', a.container, 'pg_dump', ...args] }
    if (await hasCommand('pg_dump')) return { filename: 'luckperms.sql', command: ['pg_dump', '-h', a.host, '-p', a.port, ...args], env: a.password ? { PGPASSWORD: a.password } : {} }
    throw new Error('pg_dump is not installed (apt install postgresql-client) and no Docker container serves the database')
  }
  const tool = a.type === 'mariadb' ? 'mariadb-dump' : 'mysqldump'
  const args = ['--single-transaction', '--routines', '-u', a.user, a.db]
  if (a.container) return { filename: 'luckperms.sql', command: ['docker', 'exec', ...(a.password ? ['-e', 'MYSQL_PWD'] : []), a.container, tool, ...args], env: a.password ? { MYSQL_PWD: a.password } : {} }
  if (await hasCommand(tool)) return { filename: 'luckperms.sql', command: [tool, '-h', a.host, '-P', a.port, ...args], env: a.password ? { MYSQL_PWD: a.password } : {} }
  throw new Error(`${tool} is not installed and no Docker container serves the database`)
}

async function luckpermsRestoreStep (): Promise<PipeStep> {
  const a = await luckpermsAccess()
  if (a.type === 'postgresql') {
    const args = ['-q', '-v', 'ON_ERROR_STOP=1', '-U', a.user, a.db]
    if (a.container) return { cmd: 'docker', args: ['exec', '-i', a.container, 'psql', ...args] }
    if (await hasCommand('psql')) return { cmd: 'psql', args: ['-h', a.host, '-p', a.port, ...args], env: toolEnv(a.password ? { PGPASSWORD: a.password } : {}) }
    throw new Error('psql is not installed (apt install postgresql-client) and no Docker container serves the database')
  }
  const tool = a.type === 'mariadb' ? 'mariadb' : 'mysql'
  if (a.container) return { cmd: 'docker', args: ['exec', '-i', ...(a.password ? ['-e', 'MYSQL_PWD'] : []), a.container, tool, '-u', a.user, a.db], env: toolEnv(a.password ? { MYSQL_PWD: a.password } : {}) }
  if (await hasCommand(tool)) return { cmd: tool, args: ['-h', a.host, '-P', a.port, '-u', a.user, a.db], env: toolEnv(a.password ? { MYSQL_PWD: a.password } : {}) }
  throw new Error(`${tool} is not installed and no Docker container serves the database`)
}

// ---------------------------------------------------------------- one backup

export interface SourceBackup {
  src: string
  target: BackupTarget
  mode: 'incremental' | 'archive'
  compression: 'gzip' | 'zstd'
  include: string[]
  exclude: string[]
  consistency: 'save' | 'stop'
  tags: string[]
  planDir: string // archives: folder below the source ("<plan id>")
  time?: string
}

/** Backs up one source to one target (the caller holds the backup queue). */
async function backupSourceLocked (b: SourceBackup, job: Job): Promise<BackupResult> {
  const t = b.target
  const node = repoNode(t, b.src)
  if (node) await ensureNodeRepo(t, node, job)
  else if (!targetState(t.id).initialized) await initRepository(t, job)
  const archivePath = (extra: Partial<BackupWork>) => `${sourceKey(b.src)}/${b.planDir}/${stamp()}${archiveExtension({ stdin: extra.stdin, compression: b.compression })}`
  const work = (base: string, extra: Partial<BackupWork> = {}): BackupWork => ({
    mode: b.mode,
    compression: b.compression,
    base,
    include: b.include,
    exclude: b.exclude,
    rcloneConfig: targetRcloneConfig(t),
    tags: ['craftdeck', `src:${b.src}`, ...b.tags, ...(extra.stdin ? [] : [baseTag(base)])],
    time: b.time,
    ...(b.mode === 'incremental'
      ? { repository: targetRepoUrl(t, node), password: targetKey(t.id, node) }
      : (() => { const rel = archivePath(extra); return { archive: `${targetArchiveRoot(t)}/${rel}`, sigPath: rel, sigKey: archiveSigKey(t.id, node) } })()),
    ...extra
  })
  const kind = b.src.split(':')[0]
  if (kind === 'server') {
    const s = getServer(b.src.slice(7))
    if (s.dynamic) throw new Error(`${s.id} is a dynamic service – back up its templates instead`)
    const rn = remoteNodeOf(s)
    if (!rn) return withConsistency(s, b.consistency, job, () => performBackup(work(s.dir), job))
    if (targetDirect(t)) {
      jobLog(job, `node ${rn.id} backs up ${s.name} directly to ${t.name}`)
      const w = { ...work(s.dir), rcloneConfig: null }
      return withConsistency(s, b.consistency, job, () => agentJob<BackupResult>(rn, '/agent/backup/run', { service: s.id, work: w, rclone: targetRcloneSection(t) }, job))
    }
    // a target only the panel can write to: copy the service here first (rsync only moves what changed)
    const mirror = join(MIRROR_DIR, rn.id, s.id)
    jobLog(job, `copying ${s.name} from node ${rn.id} (${t.name} is written by the panel) …`)
    const t0 = Date.now()
    await withConsistency(s, b.consistency, job, () => rsyncMirrorFrom(rn, s.dir, mirror, b.exclude))
    jobLog(job, `copy ready in ${Math.round((Date.now() - t0) / 1000)} s`)
    return performBackup(work(mirror), job)
  }
  if (kind === 'template') return performBackup(work(templateDir(b.src.slice(9))), job)
  if (b.src === 'templates') { ensureTemplatesDir(); return performBackup(work(TEMPLATES_DIR, { include: [], exclude: [] }), job) }
  if (b.src === 'craftdeck') return performBackup(work(stageHome(), { include: [], exclude: [] }), job)
  if (b.src === 'luckperms') return performBackup(work('/', { stdin: await luckpermsDump(), include: [], exclude: [] }), job)
  throw new Error(`unknown source ${b.src}`)
}

function actorLabel (a: Actor): string { return `${a.source}:${a.actor}` }

interface RunOpts { reason: string; actor: Actor; sources?: string[]; note?: string }

/** Runs a plan (all or some of its sources) as one job. */
export function startPlanRun (planId: string, opts: RunOpts): Job {
  const p = getPlan(planId)
  const sources = opts.sources?.length ? opts.sources : p.sources
  for (const s of sources) if (!p.sources.includes(s)) throw createError({ statusCode: 400, statusMessage: `${s} is not a source of plan ${p.id}` })
  return startJob('backup.run', `plan:${p.id}`, opts.actor, async (job) => {
    jobLog(job, `Plan "${p.name}"${opts.note ? ` (${opts.note})` : ''}: ${sources.map(sourceLabel).join(', ')} → ${p.targets.map(t => getTarget(t).name).join(', ')}`)
    let failed = 0
    let ok = 0
    for (const src of sources) {
      for (const tid of p.targets) {
        const t = getTarget(tid)
        try {
          await backupExclusive(`${p.name}: ${sourceLabel(src)} → ${t.name}`, job, () => runPlanSourceLocked(p, src, t, job, opts))
          ok++
        } catch (e: any) {
          failed++
          jobLog(job, `${sourceLabel(src)} → ${t.name}: FAILED – ${e.statusMessage || e.message}`)
        }
      }
    }
    for (const tid of p.targets) await backupExclusive(`maintenance of ${tid}`, job, () => maintainTargetLocked(getTarget(tid), job)).catch(e => jobLog(job, `maintenance of ${tid}: ${e.message}`))
    if (failed) throw new Error(`${failed} of ${failed + ok} backup(s) failed`)
    return { backups: ok }
  })
}

async function runPlanSourceLocked (p: BackupPlan, src: string, t: BackupTarget, job: Job, opts: RunOpts): Promise<BackupResult> {
  const runId = insertRun({ kind: 'backup', plan: p.id, target: t.id, source: src, reason: opts.reason, actor: actorLabel(opts.actor), job: job.id })
  jobLog(job, `— ${sourceLabel(src)} → ${t.name} (${p.mode === 'incremental' ? 'incremental' : 'archive'})`)
  try {
    const r = await backupSourceLocked({ src, target: t, mode: p.mode, compression: p.compression, include: src.startsWith('server:') || src.startsWith('template:') ? p.include : [], exclude: p.exclude, consistency: p.consistency, tags: [`plan:${p.id}`], planDir: p.id }, job)
    finishRun(runId, { state: 'done', snapshot: r.snapshot, bytesAdded: r.bytesAdded, bytesTotal: r.bytesTotal, files: r.files, message: r.warnings.length ? r.warnings.slice(0, 3).join('; ') : null })
    audit(opts.actor, 'backup.done', src, { plan: p.id, target: t.id, snapshot: r.snapshot, bytesAdded: r.bytesAdded })
    emit('backup.done', { plan: p.id, target: t.id, source: src, snapshot: r.snapshot })
    await applyRetentionLocked(p, src, t, job).catch(e => jobLog(job, `retention: ${e.message}`))
    await refreshSnapshotsLocked(t).catch(e => jobLog(job, `snapshot list: ${e.message}`))
    return r
  } catch (e: any) {
    const msg = e.statusMessage || e.message
    finishRun(runId, { state: 'failed', message: msg })
    audit(opts.actor, 'backup.failed', src, { plan: p.id, target: t.id }, false, msg)
    emit('backup.failed', { plan: p.id, target: t.id, source: src, error: msg })
    throw e
  }
}

// ---------------------------------------------------------------- retention, prune, check

async function applyRetentionLocked (p: BackupPlan, src: string, t: BackupTarget, job: Job): Promise<void> {
  if (retentionEmpty(p.retention)) return
  if (p.mode === 'incremental') {
    const r = await restic(targetResticRepo(t, repoNode(t, src)), ['forget', '--json', '--retry-lock', '2m', '--tag', `plan:${p.id},src:${src}`, '--group-by', 'host', ...retentionArgs(p.retention)], { env: { TZ: getConfig().panel.timezone } })
    if (r.code !== 0) throw resticError(r, 'forget')
    let removed = 0
    try { for (const g of JSON.parse(r.stdout) || []) removed += (g.remove || []).length } catch {}
    if (removed) jobLog(job, `retention: ${removed} older snapshot(s) of ${sourceLabel(src)} removed`)
    return
  }
  const dir = `${targetArchiveRoot(t)}/${sourceKey(src)}/${p.id}`
  const files = (await listArchiveFiles(t, dir)).filter(f => !f.name.endsWith(SIG))
  const items = files.map(f => ({ id: f.name, time: stampTime(f.name) || f.modTime })).filter(x => x.time)
  const { remove } = retentionKeep(items, p.retention, getConfig().panel.timezone)
  for (const x of remove) {
    if (t.type === 'local') { rmSync(join(dir, x.id), { force: true }); rmSync(join(dir, x.id + SIG), { force: true }) } else {
      const d = await rclone(RCLONE_CONF, ['deletefile', `${dir}/${x.id}`])
      if (d.code !== 0) throw rcloneError(d, `deleting ${x.id}`)
      await rclone(RCLONE_CONF, ['deletefile', `${dir}/${x.id}${SIG}`]).catch(() => {})
    }
  }
  if (remove.length) jobLog(job, `retention: ${remove.length} older archive(s) of ${sourceLabel(src)} removed`)
}

async function listArchiveFiles (t: BackupTarget, dir: string): Promise<{ name: string; path: string; size: number; modTime: string }[]> {
  if (t.type === 'local') {
    if (!existsSync(dir)) return []
    const out: { name: string; path: string; size: number; modTime: string }[] = []
    const walk = (d: string, rel: string) => {
      for (const n of readdirSync(d, { withFileTypes: true })) {
        const r = rel ? `${rel}/${n.name}` : n.name
        if (n.isDirectory()) walk(join(d, n.name), r)
        else if (n.isFile() && !n.name.endsWith('.part')) { const st = statSync(join(d, n.name)); out.push({ name: n.name, path: r, size: st.size, modTime: st.mtime.toISOString() }) }
      }
    }
    walk(dir, '')
    return out
  }
  const r = await rclone(RCLONE_CONF, ['lsjson', '-R', '--files-only', '--no-mimetype', dir], { timeoutMs: 300_000 })
  if (r.code !== 0) {
    if (/directory not found|not found/i.test(r.stderr)) return []
    throw rcloneError(r, 'listing archives')
  }
  return (JSON.parse(r.stdout || '[]') as any[]).map(f => ({ name: f.Name, path: f.Path, size: f.Size, modTime: f.ModTime }))
}

/** prune at most once a day, check at most once a week (restic repositories of the target). */
export async function maintainTargetLocked (t: BackupTarget, job: Job): Promise<void> {
  const st = targetState(t.id)
  if (st.initialized || targetNodeRepos(t.id).length) {
    if (!st.lastPrune || Date.now() - Date.parse(st.lastPrune) > 24 * 3600_000) {
      for (const node of targetRepos(t)) {
        jobLog(job, `${t.name}${node ? ` (node ${node})` : ''}: removing data no snapshot needs any more (prune) …`)
        const r = await restic(targetResticRepo(t, node), ['prune', '--retry-lock', '2m'])
        if (r.code !== 0) throw resticError(r, 'prune')
      }
      setTargetState(t.id, { lastPrune: new Date().toISOString() })
    }
    if (!st.lastCheck || Date.now() - Date.parse(st.lastCheck.at) > 7 * 24 * 3600_000) await checkTargetLocked(t, job)
  }
  if (!st.usage || Date.now() - Date.parse(st.usage.at) > 12 * 3600_000) await updateUsageLocked(t).catch(() => {})
}

/** The repositories at a target: the panel's (null, once created) and those of nodes. */
function targetRepos (t: BackupTarget): (string | null)[] {
  return [...(targetState(t.id).initialized ? [null] : []), ...targetNodeRepos(t.id)]
}

export async function checkTargetLocked (t: BackupTarget, job: Job, readData = false): Promise<void> {
  const at = new Date().toISOString()
  for (const node of targetRepos(t)) {
    jobLog(job, `${t.name}${node ? ` (node ${node})` : ''}: checking the repository${readData ? ' (reading 5 % of the data)' : ''} …`)
    const r = await restic(targetResticRepo(t, node), ['check', '--retry-lock', '2m', ...(readData ? ['--read-data-subset', '5%'] : [])])
    if (r.code === 0) continue
    const e = resticError(r, `check${node ? ` (node ${node})` : ''}`)
    setTargetState(t.id, { lastCheck: { ok: false, at, message: e.message.slice(0, 300) } })
    audit({ source: 'system', actor: 'backups' }, 'backup.check', t.id, undefined, false, e.message)
    emit('backup.failed', { target: t.id, check: true, error: e.message })
    throw e
  }
  setTargetState(t.id, { lastCheck: { ok: true, at, message: 'no errors' } })
  jobLog(job, `${t.name}: no errors`)
}

async function updateUsageLocked (t: BackupTarget): Promise<void> {
  const root = targetRoot(t)
  const r = t.type === 'local' ? await backupProc('du', ['-sb', root]) : await rclone(RCLONE_CONF, ['size', '--json', root], { timeoutMs: 600_000 })
  if (r.code !== 0) return
  const bytes = t.type === 'local' ? Number(r.stdout.split(/\s/)[0]) : Number(JSON.parse(r.stdout || '{}').bytes)
  if (Number.isFinite(bytes)) setTargetState(t.id, { usage: { bytes, at: new Date().toISOString() } })
}

// ---------------------------------------------------------------- the snapshot list of a target

export interface SnapshotRow { target: string; id: string; kind: 'restic' | 'archive'; repo: string | null; source: string | null; plan: string | null; safety: number; time: string; size: number | null; base: string | null; paths: string | null; tags: string | null }

export async function refreshSnapshotsLocked (t: BackupTarget): Promise<number> {
  const rows: SnapshotRow[] = []
  for (const node of targetRepos(t)) {
    const r = await restic(targetResticRepo(t, node), ['snapshots', '--json', '--no-lock'], { timeoutMs: 300_000 })
    if (r.code !== 0) throw resticError(r, `listing snapshots${node ? ` (node ${node})` : ''}`)
    for (const s of JSON.parse(r.stdout || '[]') as any[]) {
      const tags: string[] = s.tags || []
      const src = tags.find(x => x.startsWith('src:'))?.slice(4) || null
      const base = tagBase(tags)
      const rel = base && Array.isArray(s.paths) ? s.paths.map((p: string) => (p === base ? '.' : p.startsWith(base + '/') ? p.slice(base.length + 1) : null)) : null
      // a node's repository only counts for that node's servers (it cannot speak for anything else)
      if (node && (!src?.startsWith('server:') || getConfig().servers.find(x => x.id === src.slice(7))?.node !== node)) continue
      rows.push({
        target: t.id, id: s.id, kind: 'restic', repo: node, source: src, plan: tags.find(x => x.startsWith('plan:'))?.slice(5) || null, safety: tags.includes('safety') ? 1 : 0,
        time: new Date(s.time).toISOString(), size: s.summary?.total_bytes_processed ?? null, base, paths: rel && !rel.includes(null) ? JSON.stringify(rel) : null, tags: JSON.stringify(tags)
      })
    }
  }
  for (const f of await listArchiveFiles(t, targetArchiveRoot(t))) {
    const parts = f.path.split('/')
    if (parts.length !== 3 || f.name.endsWith(SIG)) continue
    const time = stampTime(parts[2]!)
    if (!time) continue
    rows.push({ target: t.id, id: f.path, kind: 'archive', repo: null, source: sourceFromKey(parts[0]!), plan: parts[1]!, safety: 0, time, size: f.size, base: null, paths: null, tags: null })
  }
  const db = useDb()
  db.exec('BEGIN')
  try {
    db.prepare('DELETE FROM backup_snapshots WHERE target = ?').run(t.id)
    const ins = db.prepare('INSERT OR REPLACE INTO backup_snapshots(target, id, kind, repo, source, plan, safety, time, size, base, paths, tags) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    for (const x of rows) ins.run(x.target, x.id, x.kind, x.repo, x.source, x.plan, x.safety, x.time, x.size, x.base, x.paths, x.tags)
    db.exec('COMMIT')
  } catch (e) { db.exec('ROLLBACK'); throw e }
  setSetting(`backup.target.${t.id}.listed`, new Date().toISOString())
  return rows.length
}

export function listSnapshots (q: { source?: string; target?: string; limit?: number } = {}): SnapshotRow[] {
  const where: string[] = []
  const args: string[] = []
  if (q.source) { where.push('source = ?'); args.push(q.source) }
  if (q.target) { where.push('target = ?'); args.push(q.target) }
  const limit = Math.min(Math.max(q.limit || 500, 1), 5000)
  return useDb().prepare(`SELECT * FROM backup_snapshots ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY time DESC LIMIT ${limit}`).all(...args) as unknown as SnapshotRow[]
}

export async function findSnapshot (target: string, id: string): Promise<SnapshotRow> {
  const get = () => useDb().prepare('SELECT * FROM backup_snapshots WHERE target = ? AND (id = ? OR (kind = \'restic\' AND id LIKE ?))').all(target, id, `${id}%`) as unknown as SnapshotRow[]
  let rows = get()
  if (!rows.length) { await backupExclusive('snapshot list', null, () => refreshSnapshotsLocked(getTarget(target))); rows = get() }
  if (!rows.length) throw createError({ statusCode: 404, statusMessage: `no backup ${id} at target ${target}` })
  if (rows.length > 1) throw createError({ statusCode: 400, statusMessage: `${id} is ambiguous – use the full id` })
  return rows[0]!
}

// ---------------------------------------------------------------- safety backups

export type SafetyAction = keyof BackupSafety['on']

/** A safety backup of a server is needed for this action (on, not too recent, not a dynamic service). */
export function safetyDue (s: ServerEntry, action: SafetyAction): boolean {
  const c = getConfig().backups.safety
  if (!c.enabled || !c.on[action] || s.dynamic) return false
  const last = lastRun({ source: `server:${s.id}`, kind: 'backup', reason: 'safety:%', state: 'done' })
  return !(last?.finished && Date.now() - Date.parse(last.finished) < c.minIntervalMinutes * 60_000)
}

/** A safety backup of a server into the safety target (restic, keep the last N). Caller holds the queue. */
async function safetyBackupLocked (s: ServerEntry, action: SafetyAction | 'seed', job: Job, actor: Actor): Promise<BackupResult> {
  const c = getConfig().backups.safety
  const t = ensureSafetyTarget()
  const src = `server:${s.id}`
  const first = !listSnapshots({ source: src, target: t.id }).some(x => x.safety)
  jobLog(job, `safety backup of ${s.name} (${action}) → ${t.name}${first ? ' – the first one copies everything and takes a while, later ones only store what changed' : ''}`)
  const runId = insertRun({ kind: 'backup', plan: null, target: t.id, source: src, reason: `safety:${action}`, actor: actorLabel(actor), job: job.id })
  try {
    const r = await backupSourceLocked({ src, target: t, mode: 'incremental', compression: 'gzip', include: [], exclude: SERVER_DEFAULT_EXCLUDES, consistency: 'save', tags: ['safety', `reason:${action}`], planDir: '_safety' }, job)
    finishRun(runId, { state: 'done', snapshot: r.snapshot, bytesAdded: r.bytesAdded, bytesTotal: r.bytesTotal, files: r.files })
    audit(actor, 'backup.safety', s.id, { action, target: t.id, snapshot: r.snapshot })
    const f = await restic(targetResticRepo(t, repoNode(t, src)), ['forget', '--retry-lock', '2m', '--tag', `safety,${'src:' + src}`, '--group-by', 'host', '--keep-last', String(c.keepLast)])
    if (f.code !== 0) jobLog(job, `retention of safety backups: ${resticError(f, 'forget').message}`)
    await refreshSnapshotsLocked(t).catch(() => {})
    return r
  } catch (e: any) {
    finishRun(runId, { state: 'failed', message: e.statusMessage || e.message })
    audit(actor, 'backup.safety', s.id, { action, target: t.id }, false, e.statusMessage || e.message)
    emit('backup.failed', { target: t.id, source: src, safety: action, error: e.statusMessage || e.message })
    throw e
  }
}

/** Safety backup before a risky action (skips when off or a recent one exists). */
export async function safetyBackup (s: ServerEntry, action: SafetyAction, job: Job, actor: Actor): Promise<'done' | 'skipped'> {
  if (!safetyDue(s, action)) { jobLog(job, `no safety backup needed (${action})`); return 'skipped' }
  try {
    await backupExclusive(`safety backup of ${s.name}`, job, () => safetyBackupLocked(s, action, job, actor))
  } catch (e: any) {
    throw new Error(`the safety backup of ${s.name} failed: ${e.statusMessage || e.message} – nothing was changed. Fix the target or turn safety backups off (Backups → Safety backups).`)
  }
  return 'done'
}

/** A first safety backup of every static server (later ones are quick). */
export function startSafetySeed (actor: Actor, ids?: string[]): Job {
  return startJob('backup.seed', null, actor, async (job) => {
    const list = getConfig().servers.filter(s => !s.dynamic && (!ids?.length || ids.includes(s.id)))
    let failed = 0
    for (const s of list) {
      try { await backupExclusive(`safety backup of ${s.name}`, job, () => safetyBackupLocked(s, 'seed', job, actor)) } catch (e: any) { failed++; jobLog(job, `${s.name}: ${e.statusMessage || e.message}`) }
    }
    await backupExclusive('maintenance', job, () => maintainTargetLocked(ensureSafetyTarget(), job)).catch(() => {})
    if (failed) throw new Error(`${failed} of ${list.length} failed`)
    return { servers: list.length }
  })
}

// ---------------------------------------------------------------- restore

export interface RestoreRequest { target: string; snapshot: string; paths?: string[]; start?: boolean; warnSeconds?: number; safety?: boolean; into?: string }

function restoreWork (t: BackupTarget, snap: SnapshotRow, paths: string[], staging: string, rcloneConfig: string | null): RestoreWork {
  if (snap.kind === 'restic') {
    if (!snap.base) throw new Error('this snapshot does not say which folder it was taken of – restore it with restic directly')
    let included: string[] | null = null
    try { included = snap.paths ? JSON.parse(snap.paths) : null } catch {}
    return { kind: 'restic', repository: targetRepoUrl(t, snap.repo), password: targetKey(t.id, snap.repo), snapshot: snap.id, base: snap.base, paths, included, staging, rcloneConfig }
  }
  // an archive must be signed by whoever writes this source there: the panel, or the node of the server itself
  return { kind: 'archive', archive: `${targetArchiveRoot(t)}/${snap.id}`, paths, staging, rcloneConfig, sigKey: archiveSigKey(t.id, repoNode(t, snap.source)), sigPath: snap.id }
}

/** Restores a backup into its source (or into another server with "into"). */
export async function startRestore (b: RestoreRequest, actor: Actor): Promise<Job> {
  const t = getTarget(String(b.target))
  const snap = await findSnapshot(t.id, String(b.snapshot))
  const paths = normalizeRestorePaths(b.paths)
  const src = b.into ? checkSource(String(b.into)) : snap.source
  if (!src) throw createError({ statusCode: 400, statusMessage: 'this backup has no source – choose where to restore it (into)' })
  if (b.into && (src.split(':')[0] !== (snap.source || '').split(':')[0])) throw createError({ statusCode: 400, statusMessage: 'a backup can only be restored into a source of the same kind' })
  return startJob('backup.restore', src, actor, async (job) => {
    jobLog(job, `Restore of ${sourceLabel(snap.source || src)} from ${new Date(snap.time).toLocaleString('en-GB', { timeZone: getConfig().panel.timezone })} (${t.name})${b.into ? ` into ${sourceLabel(src)}` : ''}`)
    const runId = insertRun({ kind: 'restore', plan: snap.plan, target: t.id, source: src, reason: 'manual', actor: actorLabel(actor), job: job.id })
    try {
      const res = await restoreSource(src, t, snap, paths, b, job, actor)
      finishRun(runId, { state: 'done', snapshot: snap.id, message: res })
      audit(actor, 'backup.restore', src, { target: t.id, snapshot: snap.id, paths })
      return { ok: true, message: res }
    } catch (e: any) {
      finishRun(runId, { state: 'failed', snapshot: snap.id, message: e.statusMessage || e.message })
      audit(actor, 'backup.restore', src, { target: t.id, snapshot: snap.id, paths }, false, e.statusMessage || e.message)
      throw e
    }
  })
}

/** Who wrote a backup: null = the panel, else the node (its own repository, or an archive it signed). */
function writerOf (t: BackupTarget, snap: SnapshotRow): string | null {
  return snap.kind === 'restic' ? snap.repo || null : repoNode(t, snap.source)
}

async function restoreSource (src: string, t: BackupTarget, snap: SnapshotRow, paths: string[], b: RestoreRequest, job: Job, actor: Actor): Promise<string> {
  const kind = src.split(':')[0]
  // what a node wrote goes back only into that node's servers – never into the panel's servers, templates, craftdeck
  const writer = writerOf(t, snap)
  const destNode = kind === 'server' ? remoteNodeOf(getServer(src.slice(7)))?.id ?? null : null
  if (writer && writer !== destNode) throw new Error(`this backup was written by node ${writer} – it can only be restored into servers of that node`)
  if (kind === 'server') {
    const s = getServer(src.slice(7))
    if (s.dynamic) throw new Error(`${s.id} is a dynamic service – it is rebuilt from templates on every start`)
    const rn = remoteNodeOf(s)
    const wasRunning = await serverRunning(s)
    if (wasRunning) { jobLog(job, `stopping ${s.name} …`); await stopServer(s, job, { warnSeconds: b.warnSeconds, reason: 'stop' }) }
    // the current state first – the restore replaces it
    let safetyOk = false
    const sc = getConfig().backups.safety
    if (b.safety !== false && sc.enabled && sc.on.restore) {
      await backupExclusive(`safety backup of ${s.name}`, job, () => safetyBackupLocked(s, 'restore', job, actor))
      safetyOk = true
    } else jobLog(job, 'no safety backup – replaced files go to the archive folder')
    const keepOld = safetyOk ? undefined : join(ARCHIVE_DIR, 'restore-replaced', `${s.id}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`)
    await backupExclusive(`restore of ${s.name}`, job, async () => {
      if (!rn) {
        cleanRestoreStaging(s.dir)
        const staging = restoreStagingDir(s.dir)
        try {
          const included = await restoreToStaging(restoreWork(t, snap, paths, staging, targetRcloneConfig(t)), job)
          swapRestored(s.dir, staging, paths, included, job, { keepOldIn: keepOld })
        } finally { rmSync(staging, { recursive: true, force: true }) }
      } else if (targetDirect(t) && writer === rn.id) {
        // the node's own backup: its own key and signature key – never the panel's or another node's
        jobLog(job, `node ${rn.id} restores ${s.name} directly from ${t.name}`)
        const w = { ...restoreWork(t, snap, paths, '', null), staging: '' }
        await agentJob(rn, '/agent/backup/restore', { service: s.id, work: w, rclone: targetRcloneSection(t), keepOld: !safetyOk }, job)
      } else {
        // through the panel: unpack here, then rsync the restored paths to the node
        const staging = join(MIRROR_DIR, `.restore-${Date.now()}`)
        try {
          const included = await restoreToStaging(restoreWork(t, snap, paths, staging, targetRcloneConfig(t)), job)
          const list = effectiveRestorePaths(paths, included, staging).filter(p => existsSync(join(staging, p)))
          if (!list.length) throw new Error('nothing of the chosen paths is in this backup')
          if (!safetyOk) jobLog(job, 'note: without a safety backup the replaced files on the node are not kept')
          await rsyncPaths(rn, staging, list, s.dir)
          jobLog(job, `restored on node ${rn.id}: ${list.join(', ')}`)
        } finally { rmSync(staging, { recursive: true, force: true }) }
      }
    })
    if (wasRunning || b.start) await startServer(s, job)
    return `${s.name} restored${wasRunning || b.start ? ' and started' : ''}`
  }
  if (kind === 'template' || src === 'templates') {
    const base = src === 'templates' ? TEMPLATES_DIR : templateDir(src.slice(9))
    mkdirSync(base, { recursive: true })
    const staging = join(CRAFTDECK_HOME, 'staging', `restore-${Date.now()}`)
    await backupExclusive('restore of templates', job, async () => {
      try {
        const included = await restoreToStaging(restoreWork(t, snap, paths, staging, targetRcloneConfig(t)), job)
        swapRestored(base, staging, paths, included, job, { keepOldIn: join(ARCHIVE_DIR, 'restore-replaced', `${sourceKey(src)}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`) })
      } finally { rmSync(staging, { recursive: true, force: true }) }
    })
    return `${sourceLabel(src)} restored (replaced files are in ${join(ARCHIVE_DIR, 'restore-replaced')})`
  }
  if (src === 'craftdeck') {
    await backupExclusive('restore of craftdeck', job, async () => {
      rmSync(RESTORE_PENDING, { recursive: true, force: true })
      try { await restoreToStaging(restoreWork(t, snap, paths, RESTORE_PENDING, targetRcloneConfig(t)), job) } catch (e) { rmSync(RESTORE_PENDING, { recursive: true, force: true }); throw e }
    })
    writeFileSync(join(RESTORE_PENDING, '.craftdeck-restore.json'), JSON.stringify({ at: new Date().toISOString(), target: t.id, snapshot: snap.id, actor: actorLabel(actor) }) + '\n', { mode: 0o600 })
    if (restartPanelSoon()) {
      jobLog(job, 'the network data is applied when the panel restarts – restarting it in a few seconds (servers keep running)')
      return 'applied on the restart of the panel'
    }
    jobLog(job, 'the network data is applied on the next start of the panel – restart it now (servers keep running)')
    return 'restart the panel to apply it'
  }
  if (src === 'luckperms') {
    const step = await luckpermsRestoreStep()
    await backupExclusive('restore of LuckPerms', job, async () => {
      let read: PipeStep[]
      let tmp: string | null = null
      if (snap.kind === 'restic') {
        read = [{ cmd: await backupTool('restic'), args: ['dump', snap.id, '/luckperms.sql'], env: toolEnv({ RESTIC_REPOSITORY: targetRepoUrl(t, snap.repo), RESTIC_PASSWORD: targetKey(t.id, snap.repo), RESTIC_CACHE_DIR: join(CACHE_DIR, 'restic'), RCLONE_CONFIG: targetRcloneConfig(t) || undefined }) }]
        if (targetRepoUrl(t).startsWith('rclone:')) read[0]!.args.unshift('-o', `rclone.program=${await backupTool('rclone')}`)
      } else {
        // an archive: fetched and its signature checked before anything goes into the database
        mkdirSync(join(CRAFTDECK_HOME, 'staging'), { recursive: true, mode: 0o700 })
        tmp = join(CRAFTDECK_HOME, 'staging', `luckperms-${Date.now()}.sql${/\.zst$/.test(snap.id) ? '.zst' : '.gz'}`)
        await fetchVerifiedArchive(`${targetArchiveRoot(t)}/${snap.id}`, archiveSigKey(t.id), snap.id, targetRcloneConfig(t), tmp)
        jobLog(job, 'signature of the dump checked')
        read = [{ cmd: 'cat', args: [tmp] }, decompressStep(/\.zst$/.test(snap.id) ? 'zstd' : 'gzip')]
      }
      jobLog(job, 'loading the dump into the database …')
      try { await backupPipeline([...read, step]) } finally { if (tmp) rmSync(tmp, { force: true }) }
    })
    const proxy = proxyServer()
    if (proxy && pidOf(proxy)) { await sendConsole(proxy, 'lpv networksync').catch(() => {}); jobLog(job, 'LuckPerms on the network: networksync sent') }
    return 'LuckPerms database restored'
  }
  throw new Error(`cannot restore ${src}`)
}

/** Restarts this panel's own systemd service – only when it runs as one (never another network's panel). */
function restartPanelSoon (): boolean {
  const unit = process.env.CRAFTDECK_SERVICE
  if (!unit || !process.env.INVOCATION_ID || !/^[\w@.-]{1,80}$/.test(unit)) return false
  spawnDetached('systemd-run', ['--user', '--quiet', '--collect', '--on-active=3', 'systemctl', '--user', 'restart', unit.endsWith('.service') ? unit : `${unit}.service`])
  return true
}

/**
 * Startup, before the database is opened: a restored copy of the network data (restore-pending/) replaces the
 * current files; the current ones are kept in archive/home-<time>/.
 */
export function applyPendingHomeRestore (): string | null {
  if (!existsSync(join(RESTORE_PENDING, '.craftdeck-restore.json'))) return null
  const keep = join(ARCHIVE_DIR, `home-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`)
  mkdirSync(keep, { recursive: true, mode: 0o700 })
  const moved: string[] = []
  for (const n of readdirSync(RESTORE_PENDING)) {
    if (n === '.craftdeck-restore.json' || HOME_SKIP.has(n) && n !== 'data') continue
    if (n === 'data') {
      // the database: the restored one replaces craftdeck.db (and its -wal/-shm, which belong to the old one)
      const db = join(RESTORE_PENDING, 'data', 'craftdeck.db')
      if (!existsSync(db)) continue
      mkdirSync(join(keep, 'data'), { recursive: true })
      for (const f of ['craftdeck.db', 'craftdeck.db-wal', 'craftdeck.db-shm']) if (existsSync(join(DATA_DIR, f))) renameSync(join(DATA_DIR, f), join(keep, 'data', f))
      renameSync(db, join(DATA_DIR, 'craftdeck.db'))
      moved.push('data/craftdeck.db')
      continue
    }
    if (existsSync(join(CRAFTDECK_HOME, n))) renameSync(join(CRAFTDECK_HOME, n), join(keep, n))
    renameSync(join(RESTORE_PENDING, n), join(CRAFTDECK_HOME, n))
    moved.push(n)
  }
  rmSync(RESTORE_PENDING, { recursive: true, force: true })
  console.log(`[craftdeck] restored network data applied: ${moved.join(', ')} (previous files in ${keep})`)
  return keep
}

// ---------------------------------------------------------------- browse / download

export async function browseSnapshot (target: string, id: string, path: string) {
  const t = getTarget(target)
  const snap = await findSnapshot(t.id, id)
  if (snap.kind !== 'restic' || !snap.base) throw createError({ statusCode: 400, statusMessage: 'only incremental backups can be browsed – an archive is restored or downloaded as a whole' })
  return listSnapshotDir(targetResticRepo(t, snap.repo), snap.id, snap.base, path || '.')
}

export async function downloadBackup (target: string, id: string, path: string | undefined, out: Writable): Promise<void> {
  const t = getTarget(target)
  const snap = await findSnapshot(t.id, id)
  if (snap.kind === 'restic' && snap.source === 'luckperms') {
    const r = await restic(targetResticRepo(t, snap.repo), ['dump', snap.id, '/luckperms.sql'], { stdoutTo: out })
    if (r.code !== 0) throw resticError(r, 'download')
    return
  }
  if (snap.kind === 'restic') {
    if (!snap.base) throw createError({ statusCode: 400, statusMessage: 'unknown folder of this snapshot' })
    await streamBackup({ kind: 'restic', repository: targetRepoUrl(t, snap.repo), password: targetKey(t.id, snap.repo), snapshot: snap.id, base: snap.base, path, rcloneConfig: targetRcloneConfig(t) }, out)
    return
  }
  await streamBackup({ kind: 'archive', archive: `${targetArchiveRoot(t)}/${snap.id}`, rcloneConfig: targetRcloneConfig(t) }, out)
}

export async function downloadName (target: string, id: string, path?: string): Promise<{ name: string; type: string }> {
  const snap = await findSnapshot(target, id)
  const day = snap.time.slice(0, 16).replace(/[:T]/g, '-')
  const src = sourceKey(snap.source || 'backup').replace(/[^\w.-]+/g, '-')
  if (snap.kind === 'archive') return { name: `${src}-${day}${snap.id.slice(snap.id.lastIndexOf('/') + 1).replace(/^[^.]*/, '')}`, type: 'application/octet-stream' }
  if (snap.source === 'luckperms') return { name: `luckperms-${day}.sql`, type: 'application/sql' }
  const part = path && path !== '.' ? '-' + path.replace(/[^\w.-]+/g, '-') : ''
  return { name: `${src}-${day}${part}.zip`, type: 'application/zip' }
}

// ---------------------------------------------------------------- safety backups before risky API calls

/** Routes that change a server in a way that may not be undone, and the safety setting that covers them. */
export const SAFETY_ROUTES: Record<string, { action: SafetyAction; job: boolean }> = {
  'POST /servers/:id/update': { action: 'serverUpdate', job: true },
  'POST /servers/:id/plugins/:file/update': { action: 'pluginUpdate', job: true },
  'POST /servers/:id/modrinth/install': { action: 'pluginInstall', job: true },
  'POST /servers/:id/worlds/new': { action: 'worldChange', job: false },
  'POST /servers/:id/worlds/switch': { action: 'worldChange', job: false }
}

/** The server and action of a risky call that needs a safety backup first (null: none needed). */
export function safetyFor (method: string, routePath: string, params: Params): { server: ServerEntry; action: SafetyAction; job: boolean } | null {
  if (IS_AGENT) return null
  const r = SAFETY_ROUTES[`${method} ${routePath}`]
  if (!r || !params.id) return null
  const s = getConfig().servers.find(x => x.id === params.id)
  if (!s || !safetyDue(s, r.action)) return null
  return { server: s, ...r }
}

/** Follows a job of this panel inside another one. */
export async function followLocalJob (inner: Job, outer: Job): Promise<unknown> {
  let seen = 0
  for (;;) {
    for (const l of inner.log.slice(seen)) if (!(inner.state === 'failed' && l.msg.startsWith('Error: '))) jobLog(outer, l.msg)
    seen = inner.log.length
    if (inner.state === 'done') return inner.result
    if (inner.state === 'failed') throw new Error(inner.error || 'failed')
    await sleep(500)
  }
}

// ---------------------------------------------------------------- overview

export function backupOverview () {
  const c = getConfig().backups
  const plans = c.plans.map(p => ({
    ...p,
    nextRun: nextPlanRun(p)?.toISOString() || null,
    lastRun: lastRun({ plan: p.id, kind: 'backup' }),
    lastOk: lastRun({ plan: p.id, kind: 'backup', state: 'done' })
  }))
  const targets = c.targets.map(targetView)
  const warnings: { kind: string; plan?: string; target?: string; servers?: string[]; message: string }[] = []
  for (const p of plans) {
    if (p.enabled && p.lastRun?.state === 'failed') warnings.push({ kind: 'failed', plan: p.id, message: `plan "${p.name}": the last backup failed – ${p.lastRun.message || ''}`.trim() })
  }
  for (const t of targets) {
    if (!t.auto && t.state.initialized && !t.state.kitConfirmedAt) warnings.push({ kind: 'kit', target: t.id, message: `${t.name}: download the recovery kit and keep it somewhere safe – without its key the backups cannot be read` })
    if (t.state.lastCheck && !t.state.lastCheck.ok) warnings.push({ kind: 'check', target: t.id, message: `${t.name}: the last check found problems – ${t.state.lastCheck.message}` })
  }
  const covered = new Set(c.plans.filter(p => p.enabled).flatMap(planServers))
  const uncovered = getConfig().servers.filter(s => !s.dynamic && !covered.has(s.id)).map(s => s.id)
  if (uncovered.length) warnings.push({ kind: 'uncovered', servers: uncovered, message: `no backup plan for: ${uncovered.join(', ')}` })
  const lastSafety = lastRun({ kind: 'backup', reason: 'safety:%' })
  if (c.safety.enabled && lastSafety?.state === 'failed') warnings.push({ kind: 'safety', message: `the last safety backup (${sourceLabel(lastSafety.source)}) failed – ${lastSafety.message || ''}` })
  const latest = useDb().prepare('SELECT source, MAX(time) AS time, COUNT(*) AS count FROM backup_snapshots GROUP BY source').all() as { source: string; time: string; count: number }[]
  let templates: string[] = []
  try { templates = existsSync(TEMPLATES_DIR) ? readdirSync(TEMPLATES_DIR).flatMap(g => { try { return readdirSync(join(TEMPLATES_DIR, g)).map(n => `${g}/${n}`) } catch { return [] } }) : [] } catch {}
  return {
    targets,
    plans,
    safety: c.safety,
    runs: listRuns({ limit: 30 }),
    warnings,
    latest,
    queue: backupQueueInfo(),
    tools: backupToolsInfo(),
    servers: getConfig().servers.map(s => ({ id: s.id, name: s.name, type: s.type, node: s.node || 'local', dynamic: !!s.dynamic, task: s.task || null })),
    templates: templates.sort(),
    permissions: permissionsConfig().enabled,
    timezone: getConfig().panel.timezone
  }
}
