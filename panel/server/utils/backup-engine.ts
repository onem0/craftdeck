// The work of a backup or restore on the machine that has the data: the panel for its own servers, templates,
// craftdeck itself and LuckPerms, a node agent for the services of its machine (it gets the target for this one run).
// Incremental mode: restic (snapshots in the repository <target>/restic). Archive mode: tar | gzip/zstd straight to
// the target (rclone rcat), nothing in between on the disk.
import { cpSync, createReadStream, createWriteStream, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { PassThrough, type Writable } from 'node:stream'

export interface BackupWork {
  mode: 'incremental' | 'archive'
  compression: 'gzip' | 'zstd'
  base: string // the folder (absolute); unused with stdin
  include: string[]
  exclude: string[]
  stdin?: { filename: string; command: string[]; env?: Record<string, string> } // a dump (LuckPerms)
  repository?: string // incremental: restic repository
  password?: string
  archive?: string // archive mode: full destination (rclone path or absolute local path) incl. extension
  rcloneConfig: string | null // path of an rclone.conf
  tags: string[]
  time?: string // restic --time (only tests)
  sigKey?: string // archive mode: HMAC key of the signature written next to the archive (<archive>.sig)
  sigPath?: string // archive mode: its path below <target>/archives – part of the signature (no copying/renaming)
}

export interface BackupResult { snapshot: string; bytesAdded: number | null; bytesTotal: number | null; files: number | null; time: string; warnings: string[] }

const MB = 1024 * 1024
function fmtMb (b: number | null | undefined): string { return b === null || b === undefined ? '?' : b >= 1024 * MB ? `${(b / 1024 / MB).toFixed(2)} GB` : `${(b / MB).toFixed(1)} MB` }

function scratchFile (prefix: string): string {
  const d = join(CRAFTDECK_HOME, 'staging')
  mkdirSync(d, { recursive: true, mode: 0o700 })
  return join(d, `${prefix}-${Date.now()}-${randomBytes(4).toString('hex')}`)
}

/** File inside every archive that lists what it holds. */
export const MANIFEST = '.craftdeck-backup.json'
/** Next to every archive: its signature. */
export const SIG = '.sig'
/** Path of an archive below <target>/archives: <source>/<plan>/<time>.<ext> */
export const ARCHIVE_PATH = /^[A-Za-z0-9_.~-]{1,100}\/[a-z0-9_-]{1,40}\/\d{8}T\d{6}Z\.(tar|sql)\.(gz|zst)$/

/** HMAC of an archive: bound to its path (so a genuine archive cannot be passed off as another, e.g. a newer one). */
function archiveMac (key: string, path: string) {
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('archive: no signature key')
  if (!ARCHIVE_PATH.test(path)) throw new Error(`archive: unexpected path ${path}`)
  return createHmac('sha256', Buffer.from(key, 'hex')).update(`craftdeck-archive\0${path}\0`)
}

async function readSignature (src: string, rcloneConfig: string | null): Promise<{ mac: string; path: string }> {
  let text = ''
  if (src.startsWith('/')) { try { text = readFileSync(src + SIG, 'utf8') } catch {} } else {
    const r = await rclone(rcloneConfig, ['cat', src + SIG], { maxOut: 4096 })
    if (r.code === 0) text = r.stdout
  }
  let sig: any = null
  try { sig = JSON.parse(text) } catch {}
  if (!sig || sig.version !== 2 || typeof sig.mac !== 'string' || typeof sig.path !== 'string') throw new Error(`${src.split('/').pop()} has no (valid) signature – it was not made by craftdeck here; download it and unpack it by hand if you trust it`)
  return { mac: sig.mac, path: sig.path }
}

/** The archive is at <…>/archives/<path> (the archives root may be "remote:archives" without a slash). */
export function archiveAt (src: string, path: string): boolean {
  const tail = 'archives/' + path
  return ARCHIVE_PATH.test(path) && src.endsWith(tail) && /[/:]$/.test(src.slice(0, src.length - tail.length))
}

function macMatches (expected: string, got: string): boolean {
  return expected.length === got.length && timingSafeEqual(Buffer.from(expected), Buffer.from(got))
}

export function archiveExtension (w: { stdin?: unknown; compression: 'gzip' | 'zstd' }): string {
  return (w.stdin ? '.sql' : '.tar') + (w.compression === 'zstd' ? '.zst' : '.gz')
}

/** Runs one backup. */
export async function performBackup (w: BackupWork, job: Job): Promise<BackupResult> {
  if (w.mode === 'incremental') return backupRestic(w, job)
  return backupArchive(w, job)
}

async function backupRestic (w: BackupWork, job: Job): Promise<BackupResult> {
  const repo: ResticRepo = { repository: w.repository!, password: w.password!, rcloneConfig: w.rcloneConfig }
  const warnings: string[] = []
  const args = ['backup', '--json', '--host', 'craftdeck', '--retry-lock', '2m', ...w.tags.flatMap(t => ['--tag', t]), ...(w.time ? ['--time', w.time] : [])]
  if (w.stdin) {
    args.push('--stdin-from-command', '--stdin-filename', w.stdin.filename, '--', ...w.stdin.command)
  } else {
    const sel = resolveSelection(w.base, w.include, w.exclude)
    for (const m of sel.missing) warnings.push(`"${m}" matches nothing in ${w.base}`)
    if (!sel.paths.length) throw new Error(`nothing to back up in ${w.base} (${w.include.join(', ')} match nothing)`)
    const a = resticSelectionArgs(w.base, sel, w.exclude)
    args.push(...a.excludes, '--', ...a.paths)
  }
  let summary: any = null
  let lastLog = 0
  const r = await restic(repo, args, {
    env: w.stdin?.env,
    onLine: (l) => {
      let m: any
      try { m = JSON.parse(l) } catch { return }
      if (m.message_type === 'summary') summary = m
      else if (m.message_type === 'error') warnings.push(`${m.item || ''}: ${m.error?.message || 'error'}`.slice(0, 300))
      else if (m.message_type === 'status' && Date.now() - lastLog > 30_000) {
        lastLog = Date.now()
        jobLog(job, `${Math.round((m.percent_done || 0) * 100)} % – ${m.files_done ?? 0} of ${m.total_files ?? '?'} files, ${fmtMb(m.bytes_done)} of ${fmtMb(m.total_bytes)}`)
      }
    }
  })
  if (r.code !== 0 && !(r.code === 3 && summary?.snapshot_id)) throw resticError(r, 'backup')
  if (r.code === 3) warnings.push('some files could not be read (they are missing in this snapshot)')
  if (!summary?.snapshot_id) throw new Error('restic made no snapshot')
  for (const x of warnings.slice(0, 5)) jobLog(job, `warning: ${x}`)
  jobLog(job, `snapshot ${String(summary.snapshot_id).slice(0, 8)}: ${summary.total_files_processed} files, ${fmtMb(summary.total_bytes_processed)} – ${fmtMb(summary.data_added_packed ?? summary.data_added)} new in the repository`)
  return { snapshot: summary.snapshot_id, bytesAdded: summary.data_added_packed ?? summary.data_added ?? null, bytesTotal: summary.total_bytes_processed ?? null, files: summary.total_files_processed ?? null, time: summary.backup_start || new Date().toISOString(), warnings }
}

async function backupArchive (w: BackupWork, job: Job): Promise<BackupResult> {
  const dest = w.archive!
  const local = dest.startsWith('/')
  const warnings: string[] = []
  let listFile: string | null = null
  let manifestDir: string | null = null
  let files: number | null = null
  let bytesTotal: number | null = null
  const steps: PipeStep[] = []
  if (w.stdin) {
    const [cmd, ...args] = w.stdin.command
    steps.push({ cmd: cmd!, args, env: toolEnv(w.stdin.env || {}) })
  } else {
    const sel = resolveSelection(w.base, w.include, w.exclude)
    for (const m of sel.missing) warnings.push(`"${m}" matches nothing in ${w.base}`)
    if (!sel.paths.length) throw new Error(`nothing to back up in ${w.base}`)
    const l = archiveFileList(w.base, sel, w.exclude)
    files = l.list.length
    bytesTotal = l.bytes
    listFile = scratchFile('tar-list')
    writeFileSync(listFile, l.list.map(x => x + '\0').join(''), { mode: 0o600 })
    // what the archive holds, for restores ("replace exactly what was backed up")
    manifestDir = scratchFile('tar-manifest')
    mkdirSync(manifestDir, { mode: 0o700 })
    writeFileSync(join(manifestDir, MANIFEST), JSON.stringify({ craftdeck: 'backup', version: 1, paths: sel.paths, tags: w.tags, created: new Date().toISOString() }) + '\n', { mode: 0o600 })
    jobLog(job, `${l.list.length} entries, ${fmtMb(l.bytes)} – packing …`)
    // 1 = "file changed as we read it" (the server kept writing): still an archive, with a warning
    steps.push({ cmd: 'tar', args: ['-c', '-f', '-', '-C', w.base, '--no-recursion', '--null', '-T', listFile, '--no-null', '-C', manifestDir, MANIFEST], okCodes: [1] })
  }
  steps.push(compressStep(w.compression))
  if (!w.sigPath || !archiveAt(dest, w.sigPath)) throw new Error('archive: signature path does not fit the destination')
  const t0 = Date.now()
  // the archive passes through here on its way: its signature (HMAC-SHA256 over path and content) is computed while it is written
  const mac = archiveMac(w.sigKey || '', w.sigPath)
  const pass = new PassThrough()
  pass.on('data', (c: Buffer) => mac.update(c))
  // either side failing stops the other (a dead upload must not leave tar waiting forever)
  const abort = new AbortController()
  try {
    let sink: Promise<unknown>
    if (local) {
      mkdirSync(dirname(dest), { recursive: true, mode: 0o700 })
      const ws = createWriteStream(dest + '.part', { mode: 0o600 })
      sink = new Promise<void>((res, rej) => { ws.on('finish', () => res()); ws.on('error', rej) })
      pass.pipe(ws)
    } else {
      sink = rclone(w.rcloneConfig, ['rcat', dest], { stdin: pass, signal: abort.signal }).then((r) => { if (r.code !== 0) throw rcloneError(r, 'upload') })
    }
    const sinkDone = sink.then(() => null, (e: Error) => { abort.abort(); return e })
    let res: Awaited<ReturnType<typeof backupPipeline>> | null = null
    let pipeErr: unknown = null
    try { res = await backupPipeline(steps, { toStream: pass, signal: abort.signal }) } catch (e) { pipeErr = e; abort.abort(); pass.destroy() }
    const sinkErr = await sinkDone
    if (sinkErr) throw sinkErr
    if (pipeErr || !res) throw pipeErr
    if (res.codes[0] === 1) warnings.push('some files changed while they were packed')
    const sig = JSON.stringify({ craftdeck: 'archive-signature', version: 2, alg: 'hmac-sha256', path: w.sigPath, mac: mac.digest('hex') }) + '\n'
    if (local) {
      renameSync(dest + '.part', dest)
      writeFileSync(dest + SIG, sig, { mode: 0o600 })
    } else {
      const r = await rclone(w.rcloneConfig, ['rcat', dest + SIG], { input: sig })
      if (r.code !== 0) throw rcloneError(r, 'writing the signature')
    }
  } catch (e) {
    if (local) rmSync(dest + '.part', { force: true })
    else { await rclone(w.rcloneConfig, ['deletefile', dest]).catch(() => {}); await rclone(w.rcloneConfig, ['deletefile', dest + SIG]).catch(() => {}) }
    throw e
  } finally {
    if (listFile) rmSync(listFile, { force: true })
    if (manifestDir) rmSync(manifestDir, { recursive: true, force: true })
  }
  let size: number | null = null
  if (local) size = statSync(dest).size
  else {
    const r = await rclone(w.rcloneConfig, ['lsjson', dest])
    try { size = JSON.parse(r.stdout)?.[0]?.Size ?? null } catch {}
  }
  for (const x of warnings.slice(0, 5)) jobLog(job, `warning: ${x}`)
  jobLog(job, `archive ${dest.split('/').pop()}: ${fmtMb(size)} in ${Math.round((Date.now() - t0) / 1000)} s`)
  return { snapshot: dest, bytesAdded: size, bytesTotal, files, time: new Date(t0).toISOString(), warnings }
}

// ---------------------------------------------------------------- restore

export interface RestoreWork {
  kind: 'restic' | 'archive'
  repository?: string
  password?: string
  snapshot?: string // restic snapshot id
  base?: string // folder the snapshot was taken of
  archive?: string // archive: rclone path or absolute local path
  paths: string[] // relative; ["."] = everything
  included?: string[] | null // what the backup holds (restic: from the snapshot; archives: their manifest)
  staging: string // an empty folder (created here)
  rcloneConfig: string | null
  sigKey?: string // archives: the signature must have been made with this key
  sigPath?: string // archives: … for this path below <target>/archives
}

function checkRel (p: string): string {
  const s = String(p || '').replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '')
  if (s === '' || s === '.') return '.'
  if (s.startsWith('/') || s.split('/').some(x => x === '..' || x === '') || /[\0\r\n]/.test(s)) throw createError({ statusCode: 400, statusMessage: `invalid path ${p}` })
  return s
}

export function normalizeRestorePaths (paths: unknown): string[] {
  const list = Array.isArray(paths) ? paths.map(checkRel) : []
  if (!list.length || list.includes('.')) return ['.']
  if (list.length > 200) throw createError({ statusCode: 400, statusMessage: 'at most 200 paths' })
  return [...new Set(list)]
}

/** Unpacks (parts of) a backup into a staging folder; returns what the backup holds (null: unknown). */
export async function restoreToStaging (w: RestoreWork, job: Job): Promise<string[] | null> {
  mkdirSync(w.staging, { recursive: true, mode: 0o700 })
  if (w.kind === 'restic') {
    const repo: ResticRepo = { repository: w.repository!, password: w.password!, rcloneConfig: w.rcloneConfig }
    const inc = w.paths.includes('.') ? [] : w.paths.flatMap(p => ['--include', '/' + p.replace(/[*?[\]\\]/g, '\\$&')])
    jobLog(job, `restoring ${w.paths.includes('.') ? 'everything' : w.paths.join(', ')} from snapshot ${w.snapshot!.slice(0, 8)} …`)
    const r = await restic(repo, ['restore', `${w.snapshot}:${w.base}`, '--target', w.staging, ...inc], { onErrLine: l => { if (/error/i.test(l)) jobLog(job, l.slice(0, 300)) } })
    if (r.code !== 0) throw resticError(r, 'restore')
    return w.included || null
  }
  const src = w.archive!
  const compression = /\.zst$/.test(src) ? 'zstd' : 'gzip'
  if (/\.sql\.(gz|zst)$/.test(src)) throw new Error('a database dump cannot be unpacked into a folder')
  // the signature first: who made this archive, for which path?
  const sigPath = w.sigPath || ''
  if (!archiveAt(src, sigPath)) throw new Error('archive: signature path does not fit the archive')
  const mac = archiveMac(w.sigKey || '', sigPath)
  const { mac: expected, path: signedPath } = await readSignature(src, w.rcloneConfig)
  if (signedPath !== sigPath) throw new Error(`${src.split('/').pop()} was signed for another place (${signedPath}) – nothing was restored`)
  const pass = new PassThrough()
  pass.on('data', (c: Buffer) => mac.update(c))
  const abort = new AbortController()
  const read = src.startsWith('/')
    ? new Promise<void>((res, rej) => { const rs = createReadStream(src); abort.signal.addEventListener('abort', () => rs.destroy()); rs.on('error', rej); rs.on('end', () => res()); rs.on('close', () => res()); rs.pipe(pass) })
    : rclone(w.rcloneConfig, ['cat', src], { stdoutTo: pass, signal: abort.signal }).then((r) => { if (r.code !== 0 && !abort.signal.aborted) throw rcloneError(r, 'reading the archive') })
  jobLog(job, `unpacking ${w.paths.includes('.') ? 'everything' : w.paths.join(', ')} from ${src.split('/').pop()} …`)
  const readDone = read.then(() => null, (e: Error) => { abort.abort(); return e })
  let pipeErr: unknown = null
  try {
    await backupPipeline([decompressStep(compression), { cmd: 'tar', args: ['-x', '--no-same-owner', '-C', w.staging, ...(w.paths.includes('.') ? [] : ['--', MANIFEST, ...w.paths])] }], { stdin: pass, signal: abort.signal })
  } catch (e) { pipeErr = e; abort.abort(); pass.destroy() }
  const readErr = await readDone
  if (readErr) throw readErr
  if (pipeErr) throw pipeErr
  if (!macMatches(expected, mac.digest('hex'))) {
    throw new Error(`the signature of ${src.split('/').pop()} does not match – the archive was changed or not made by craftdeck here; nothing was restored`)
  }
  jobLog(job, 'signature of the archive checked')
  let included: string[] | null = null
  try { const m = JSON.parse(readFileSync(join(w.staging, MANIFEST), 'utf8')); if (Array.isArray(m.paths)) included = m.paths.map(String) } catch {}
  rmSync(join(w.staging, MANIFEST), { force: true })
  return included
}

/** Copies an archive into a local file and checks its signature on the way (a dump that is loaded afterwards). */
export async function fetchVerifiedArchive (src: string, sigKey: string, sigPath: string, rcloneConfig: string | null, dest: string): Promise<void> {
  if (!archiveAt(src, sigPath)) throw new Error('archive: signature path does not fit the archive')
  const mac = archiveMac(sigKey, sigPath)
  const { mac: expected, path: signedPath } = await readSignature(src, rcloneConfig)
  if (signedPath !== sigPath) throw new Error(`${src.split('/').pop()} was signed for another place (${signedPath}) – nothing was loaded`)
  const pass = new PassThrough()
  pass.on('data', (c: Buffer) => mac.update(c))
  const ws = createWriteStream(dest, { mode: 0o600 })
  const written = new Promise<void>((res, rej) => { ws.on('finish', () => res()); ws.on('error', rej) })
  pass.pipe(ws)
  if (src.startsWith('/')) await new Promise<void>((res, rej) => { const rs = createReadStream(src); rs.on('error', rej); rs.on('end', () => res()); rs.pipe(pass) })
  else { const r = await rclone(rcloneConfig, ['cat', src], { stdoutTo: pass }); if (r.code !== 0) { pass.destroy(); throw rcloneError(r, 'reading the archive') } }
  await written
  if (!macMatches(expected, mac.digest('hex'))) {
    rmSync(dest, { force: true })
    throw new Error(`the signature of ${src.split('/').pop()} does not match – it was changed or not made by craftdeck here; nothing was loaded`)
  }
}

/**
 * What a restore replaces: the requested paths, but never more than the backup holds – a folder the backup only has
 * some files of (e.g. plugins/ of a "configs" backup) is not replaced as a whole, only those files.
 */
export function effectiveRestorePaths (requested: string[], included: string[] | null, staging: string): string[] {
  const all = included && !included.includes('.') ? included : null
  const top = () => readdirSync(staging)
  if (!all) return requested.includes('.') ? top() : requested
  const out: string[] = []
  for (const r of requested) {
    if (r === '.') out.push(...all)
    else if (all.some(i => r === i || r.startsWith(i + '/'))) out.push(r)
    else out.push(...all.filter(i => i.startsWith(r + '/')))
  }
  return [...new Set(out)]
}

function moveTree (src: string, dst: string): void {
  try { renameSync(src, dst) } catch (e: any) {
    if (e?.code !== 'EXDEV') throw e
    cpSync(src, dst, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true })
    rmSync(src, { recursive: true, force: true })
  }
}

function present (p: string): boolean {
  try { lstatSync(p); return true } catch { return false }
}

/**
 * Puts the restored paths in place: each one replaces what is there now (a folder as a whole). Paths that are not in
 * the backup stay as they are. keepOldIn: move the replaced files there instead of deleting them.
 */
export function swapRestored (dir: string, staging: string, paths: string[], included: string[] | null, job: Job, opts: { keepOldIn?: string } = {}): { replaced: string[]; missing: string[] } {
  const root = resolve(dir)
  const list = effectiveRestorePaths(paths, included, staging)
  const replaced: string[] = []
  const missing: string[] = []
  for (const p of list) {
    const src = join(staging, p)
    if (!present(src)) { missing.push(p); continue }
    const dst = resolve(root, p)
    if (!dst.startsWith(root + sep)) throw new Error(`path outside the folder: ${p}`)
    if (present(dst)) {
      if (opts.keepOldIn) {
        const keep = join(opts.keepOldIn, p)
        mkdirSync(dirname(keep), { recursive: true, mode: 0o700 })
        moveTree(dst, keep)
      } else rmSync(dst, { recursive: true, force: true })
    }
    mkdirSync(dirname(dst), { recursive: true })
    moveTree(src, dst)
    replaced.push(p)
  }
  rmSync(staging, { recursive: true, force: true })
  if (missing.length) jobLog(job, `not in the backup (left as they are): ${missing.join(', ')}`)
  jobLog(job, `restored: ${replaced.join(', ') || 'nothing'}`)
  return { replaced, missing }
}

/** A staging folder inside dir (same file system, so the swap is a rename); excluded from every backup. */
export function restoreStagingDir (dir: string): string {
  return join(dir, `.craftdeck-restore-${Date.now()}-${randomBytes(3).toString('hex')}`)
}

/** Removes staging folders that a restore left behind (it crashed or the panel restarted). */
export function cleanRestoreStaging (dir: string): void {
  try {
    for (const n of readdirSync(dir)) if (/^\.craftdeck-restore-\d{13}-[0-9a-f]{6}$/.test(n)) {
      const m = /-(\d{13})-/.exec(n)
      if (m && Date.now() - Number(m[1]) > 6 * 3600_000) rmSync(join(dir, n), { recursive: true, force: true })
    }
  } catch {}
}

// ---------------------------------------------------------------- browse / download

/** One folder level of a restic snapshot (relative to its base). */
export async function listSnapshotDir (repo: ResticRepo, snapshot: string, base: string, path: string): Promise<{ name: string; path: string; type: string; size: number | null; mtime: string | null }[]> {
  const rel = checkRel(path)
  const want = rel === '.' ? '/' : '/' + rel
  const r = await restic(repo, ['ls', '--json', `${snapshot}:${base}`, want])
  if (r.code !== 0) throw resticError(r, 'list')
  const out: { name: string; path: string; type: string; size: number | null; mtime: string | null }[] = []
  for (const l of r.stdout.split('\n')) {
    let m: any
    try { m = JSON.parse(l) } catch { continue }
    if (m.message_type !== 'node' && m.struct_type !== 'node') continue
    if (m.path === want) continue
    const parent = m.path.slice(0, m.path.lastIndexOf('/')) || '/'
    if (parent !== want) continue
    out.push({ name: m.name, path: m.path.slice(1), type: m.type, size: typeof m.size === 'number' ? m.size : null, mtime: m.mtime || null })
    if (out.length >= 5000) break
  }
  return out.sort((a, b) => (a.type === 'dir' ? 0 : 1) - (b.type === 'dir' ? 0 : 1) || a.name.localeCompare(b.name))
}

/** Streams (a part of) a restic snapshot as ZIP, or an archive as it is. */
export async function streamBackup (w: { kind: 'restic' | 'archive'; repository?: string; password?: string; snapshot?: string; base?: string; archive?: string; path?: string; rcloneConfig: string | null }, out: Writable): Promise<void> {
  if (w.kind === 'restic') {
    const rel = checkRel(w.path || '.')
    const r = await restic({ repository: w.repository!, password: w.password!, rcloneConfig: w.rcloneConfig }, ['dump', '--archive', 'zip', `${w.snapshot}:${w.base}`, rel === '.' ? '/' : '/' + rel], { stdoutTo: out })
    if (r.code !== 0) throw resticError(r, 'download')
    return
  }
  if (w.archive!.startsWith('/')) {
    await new Promise<void>((res, rej) => { const s = createReadStream(w.archive!); s.on('error', rej); s.on('end', () => res()); s.pipe(out) })
    return
  }
  const r = await rclone(w.rcloneConfig, ['cat', w.archive!], { stdoutTo: out })
  if (r.code !== 0) throw rcloneError(r, 'download')
}
