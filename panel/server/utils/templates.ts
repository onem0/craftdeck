// Templates: folders under ~/.craftdeck/templates/<group>/<name> that are copied into services (stacked:
// group templates first, then the task's templates – later files overwrite earlier ones).
// Upload of files and ZIP archives (zip-slip safe, size limits), world upload with level.dat detection and a
// world-format check, export as ZIP, copy from a server/service.
import { createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, closeSync, openSync, writeSync, cpSync, readSync, chmodSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { randomBytes } from 'node:crypto'
import { Unzip, UnzipInflate, Zip, ZipDeflate, unzipSync, strFromU8 } from 'fflate'

const REF = /^([a-z0-9][a-z0-9_-]{0,31})\/([a-z0-9][a-z0-9_.-]{0,31})$/
export const MAX_UPLOAD = Number(process.env.CRAFTDECK_MAX_UPLOAD_MB || 1024) * 1024 * 1024
const MAX_EXTRACT = Number(process.env.CRAFTDECK_MAX_EXTRACT_MB || 8192) * 1024 * 1024
const MAX_ENTRIES = 200_000

/** Paths that never belong into a template (runtime files of a server). */
export const TEMPLATE_EXCLUDES = ['.craftdeck/**', '**/*.env', '**/forwarding.secret', 'logs/**', 'cache/**', 'libraries/**', 'versions/**', 'crash-reports/**', 'craftdeck-backups/**',
  '.craftdeck-tmp/**', 'paper.jar', 'purpur.jar', 'folia.jar', 'server.jar', 'fabric-server-launch.jar', 'velocity.jar', '.fabric/**', '*.jar.bak', 'start.sh', '**/session.lock', 'plugins/*/status.json',
  'plugins/CraftdeckBridge/cache.json', 'plugins/craftdeck-bridge/cache.json', 'plugins/.paper-remapped/**',
  'plugins/spark/tmp/**', '*.bak-*', 'reset-backup-*/**', 'plugins-disabled/**', 'mods-disabled/**']

function bad (msg: string, code = 400): never {
  throw createError({ statusCode: code, statusMessage: msg })
}

/** File names that hold secrets and are never stored in, read from or downloaded from templates. */
export function isSecretName (name: string): boolean {
  return /\.env$/i.test(name) || name === 'forwarding.secret' || name === 'service.json'
}

export function parseRef (ref: string): { group: string; name: string } {
  const m = REF.exec(String(ref || ''))
  if (!m) bad('template: "group/name" in lower case (letters, digits, - _ .)')
  return { group: m[1]!, name: m[2]! }
}

export function templateDir (ref: string): string {
  const { group, name } = parseRef(ref)
  return join(TEMPLATES_DIR, group, name)
}

export function ensureTemplatesDir (): void {
  mkdirSync(TEMPLATES_DIR, { recursive: true, mode: 0o700 })
  try { chmodSync(TEMPLATES_DIR, 0o700) } catch {}
}

/** Pseudo server entry so the file helpers (backups, safePath) work for templates. */
export function templateEntry (ref: string): ServerEntry {
  const { group, name } = parseRef(ref)
  const usedBy = cloud().tasks.find(t => t.templates.includes(ref))
  return { id: `template-${group}-${name}`, name: ref, type: usedBy?.type || 'paper', role: 'server', dir: templateDir(ref), tmux: '', port: 0, mcVersion: usedBy?.version }
}

function dirSize (dir: string, limit = 100_000): { bytes: number; files: number } {
  let bytes = 0, files = 0
  const stack = [dir]
  while (stack.length && files < limit) {
    const d = stack.pop()!
    let names: string[] = []
    try { names = readdirSync(d) } catch { continue }
    for (const n of names) {
      const p = join(d, n)
      let st
      try { st = lstatSync(p) } catch { continue }
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) stack.push(p)
      else { bytes += st.size; files++ }
    }
  }
  return { bytes, files }
}

export function listTemplates () {
  ensureTemplatesDir()
  const c = cloud()
  const out: { ref: string; group: string; name: string; bytes: number; files: number; modified: string; usedBy: string[]; hasWorld: boolean }[] = []
  for (const g of readdirSync(TEMPLATES_DIR)) {
    const gd = join(TEMPLATES_DIR, g)
    if (!statSync(gd).isDirectory() || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(g)) continue
    for (const n of readdirSync(gd)) {
      const d = join(gd, n)
      if (!statSync(d).isDirectory() || !/^[a-z0-9][a-z0-9_.-]{0,31}$/.test(n)) continue
      const ref = `${g}/${n}`
      const sz = dirSize(d)
      out.push({
        ref, group: g, name: n, ...sz,
        modified: statSync(d).mtime.toISOString(),
        usedBy: [...c.tasks.filter(t => t.templates.includes(ref)).map(t => `task:${t.name}`), ...c.groups.filter(x => x.templates.includes(ref)).map(x => `group:${x.name}`)],
        hasWorld: readdirSync(d).some(f => existsSync(join(d, f, 'level.dat')))
      })
    }
  }
  return out.sort((a, b) => a.ref.localeCompare(b.ref))
}

// ---------------------------------------------------------------- globs

export function globToRegex (glob: string): RegExp {
  let r = ''
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i]!
    if (ch === '*') {
      if (glob[i + 1] === '*') { r += '.*'; i++; if (glob[i + 1] === '/') i++ } else r += '[^/]*'
    } else if (ch === '?') r += '[^/]'
    else r += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp('^' + r + '$')
}

function matcher (includes: string[], excludes: string[]) {
  const inc = includes.map(globToRegex), exc = excludes.map(globToRegex)
  return (rel: string, isDir: boolean) => {
    const p = rel.replace(/\\/g, '/')
    // "logs/**" excludes the folder logs itself (tested as "logs/x")
    if (exc.some(r => r.test(p) || (isDir && r.test(p + '/x')))) return false
    if (isDir) return true
    return !inc.length || inc.some(r => r.test(p))
  }
}

/** Copies a folder (no symlinks), filtered by include/exclude globs relative to src. Returns the number of files. */
export function copyTree (src: string, dst: string, includes: string[] = [], excludes: string[] = []): number {
  const ok = matcher(includes, excludes)
  let n = 0
  const walk = (rel: string) => {
    const from = join(src, rel)
    for (const name of readdirSync(from)) {
      const r = rel ? `${rel}/${name}` : name
      const p = join(src, r)
      let st
      try { st = lstatSync(p) } catch { continue }
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) { if (ok(r, true)) walk(r) } else if (ok(r, false)) {
        const to = join(dst, r)
        mkdirSync(dirname(to), { recursive: true })
        cpSync(p, to, { force: true, preserveTimestamps: true })
        n++
      }
    }
  }
  walk('')
  return n
}

// ---------------------------------------------------------------- create / delete / copy from a server

/** Removes secrets that a copied server folder may contain (they come from env/600 files at runtime). */
export function sanitizeTemplate (dir: string): string[] {
  const done: string[] = []
  const sp = join(dir, 'server.properties')
  if (existsSync(sp)) {
    const t = readFileSync(sp, 'utf8').replace(/^rcon\.password=.*$/m, 'rcon.password=').replace(/^management-server-secret=.*$/m, 'management-server-secret=')
    writeFileSync(sp, t, { mode: 0o600 })
    done.push('server.properties: rcon.password removed')
  }
  const pg = join(dir, 'config', 'paper-global.yml')
  if (existsSync(pg)) {
    const t = readFileSync(pg, 'utf8').replace(/(\n {4}secret: )[^\n]*/, "$1''")
    writeFileSync(pg, t, { mode: 0o600 })
    done.push('paper-global.yml: velocity secret removed (comes from PAPER_VELOCITY_SECRET)')
  }
  // secrets never belong into a template: *.env files, forwarding secrets, the craftdeck service token
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      const st = lstatSync(p)
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) { if (n === '.craftdeck') { rmSync(p, { recursive: true, force: true }); done.push(`${relative(dir, p)}/ removed`) } else walk(p) } else if (isSecretName(n)) { rmSync(p); done.push(`${relative(dir, p)} removed`) }
    }
  }
  walk(dir)
  return done
}

export function createTemplate (ref: string, from?: { serverId?: string; template?: string; excludes?: string[] }): { ref: string; files: number; sanitized: string[] } {
  ensureTemplatesDir()
  const dir = templateDir(ref)
  if (existsSync(dir)) bad(`template ${ref} already exists`, 409)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  let files = 0
  let sanitized: string[] = []
  try {
    if (from?.serverId) {
      const s = getServer(from.serverId)
      localDir(s, 'creating a template from it here (use "copy to template")')
      if (javaPid(s.dir) && isGameServer(s)) {
        // a running server: the world may be inconsistent – allowed, but flush it first via save-all (caller)
      }
      files = copyTree(s.dir, dir, [], [...TEMPLATE_EXCLUDES, ...(from.excludes || [])])
      sanitized = sanitizeTemplate(dir)
    } else if (from?.template) {
      files = copyTree(templateDir(from.template), dir)
    }
  } catch (e) {
    rmSync(dir, { recursive: true, force: true })
    throw e
  }
  return { ref, files, sanitized }
}

export function deleteTemplate (ref: string): string {
  const dir = templateDir(ref)
  if (!existsSync(dir)) bad('template not found', 404)
  const usedBy = cloud().tasks.filter(t => t.templates.includes(ref)).map(t => t.name)
  const usedByG = cloud().groups.filter(g => g.templates.includes(ref)).map(g => g.name)
  if (usedBy.length || usedByG.length) bad(`template is used by ${[...usedBy.map(x => 'task ' + x), ...usedByG.map(x => 'group ' + x)].join(', ')}`, 409)
  const dest = join(ARCHIVE_DIR, 'templates', `${ref.replace('/', '-')}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`)
  mkdirSync(dirname(dest), { recursive: true })
  renameSync(dir, dest)
  return dest
}

// ---------------------------------------------------------------- upload (raw body, streamed to a temp file)

export async function receiveUpload (event: any): Promise<{ file: string; bytes: number }> {
  const req = event.node.req as import('node:http').IncomingMessage
  const len = Number(req.headers['content-length'] || 0)
  if (len > MAX_UPLOAD) bad(`upload too large (max ${MAX_UPLOAD / 1024 / 1024} MB)`, 413)
  const tmpDir = join(CACHE_DIR, 'uploads')
  mkdirSync(tmpDir, { recursive: true, mode: 0o700 })
  const file = join(tmpDir, `up-${Date.now()}-${randomBytes(4).toString('hex')}`)
  let bytes = 0
  await new Promise<void>((res, rej) => {
    const out = createWriteStream(file, { mode: 0o600 })
    req.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > MAX_UPLOAD) { req.destroy(); out.destroy(); rej(createError({ statusCode: 413, statusMessage: 'upload too large' })) }
    })
    req.on('error', rej)
    out.on('error', rej)
    out.on('finish', () => res())
    req.pipe(out)
  }).catch((e) => { rmSync(file, { force: true }); throw e })
  return { file, bytes }
}

/** Safe target path of a ZIP entry inside dir (zip slip: absolute paths, "..", drive letters are rejected). */
function entryTarget (dir: string, name: string): string | null {
  const n = name.replace(/\\/g, '/')
  if (!n || n.startsWith('/') || /^[a-zA-Z]:/.test(n) || n.split('/').some(seg => seg === '..')) return null
  const t = resolve(dir, n)
  if (t !== dir && !t.startsWith(dir + sep)) return null
  return t
}

/** Streams a ZIP file into dir (which must be empty/new). Limits: total size, number of entries. No symlinks are created. */
export async function extractZip (zipFile: string, dir: string, opts: { strip?: string } = {}): Promise<{ files: number; bytes: number; skipped: string[] }> {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const root = resolve(dir)
  let files = 0, bytes = 0
  const skipped: string[] = []
  let failure: Error | null = null
  const pending: Promise<void>[] = []
  const unzip = new Unzip((f) => {
    if (failure) return
    let name = f.name
    if (opts.strip) { if (!name.startsWith(opts.strip)) return; name = name.slice(opts.strip.length) }
    if (!name || name.endsWith('/')) {
      const t = name ? entryTarget(root, name) : root
      if (t) mkdirSync(t, { recursive: true })
      return
    }
    if (++files > MAX_ENTRIES) { failure = createError({ statusCode: 413, statusMessage: `too many files in the archive (max ${MAX_ENTRIES})` }); return }
    const target = entryTarget(root, name)
    if (!target || name.split('/').some(seg => seg.startsWith('.craftdeck'))) { skipped.push(f.name); return }
    mkdirSync(dirname(target), { recursive: true })
    if (existsSync(target) && lstatSync(target).isSymbolicLink()) { skipped.push(f.name); return }
    const fd = openSync(target, 'w', 0o644)
    pending.push(new Promise<void>((res) => {
      f.ondata = (err, data, final) => {
        if (err) { failure = err; closeSync(fd); res(); return }
        bytes += data.length
        if (bytes > MAX_EXTRACT) { failure = createError({ statusCode: 413, statusMessage: `archive too large when unpacked (max ${MAX_EXTRACT / 1024 / 1024} MB)` }) }
        if (!failure) writeSync(fd, data)
        if (final || failure) { closeSync(fd); res() }
      }
    }))
    f.start()
  })
  unzip.register(UnzipInflate)
  await new Promise<void>((res, rej) => {
    const s = createReadStream(zipFile, { highWaterMark: 1 << 20 })
    s.on('data', (chunk: Buffer) => {
      try { unzip.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length)) } catch (e) { s.destroy(); rej(e) }
      if (failure) { s.destroy(); rej(failure) }
    })
    s.on('end', () => { try { unzip.push(new Uint8Array(0), true); res() } catch (e) { rej(e) } })
    s.on('error', rej)
  })
  await Promise.all(pending)
  if (failure) throw failure
  return { files, bytes, skipped }
}

/** ZIP entries of an archive (names only) – for world detection before extracting. */
export async function zipNames (zipFile: string): Promise<string[]> {
  const names: string[] = []
  const unzip = new Unzip((f) => { names.push(f.name) })
  unzip.register(UnzipInflate)
  await new Promise<void>((res, rej) => {
    const s = createReadStream(zipFile, { highWaterMark: 1 << 20 })
    s.on('data', (chunk: Buffer) => { try { unzip.push(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length)) } catch (e) { s.destroy(); rej(e) } })
    s.on('end', () => { try { unzip.push(new Uint8Array(0), true); res() } catch (e) { rej(e) } })
    s.on('error', rej)
  })
  return names
}

// ---------------------------------------------------------------- worlds

/** DataVersion and version name from a level.dat (gzip NBT). */
export function readLevelDat (file: string): { dataVersion: number | null; versionName: string | null; levelName: string | null } {
  const d = gunzipSync(readFileSync(file))
  const find = (type: number, name: string): number => {
    const key = Buffer.concat([Buffer.from([type]), Buffer.from([0, name.length]), Buffer.from(name, 'utf8')])
    return d.indexOf(key)
  }
  let dataVersion: number | null = null
  const i = find(3, 'DataVersion')
  if (i >= 0) dataVersion = d.readInt32BE(i + 3 + 'DataVersion'.length)
  const str = (name: string) => {
    const j = find(8, name)
    if (j < 0) return null
    const p = j + 3 + name.length
    const len = d.readUInt16BE(p)
    return d.subarray(p + 2, p + 2 + len).toString('utf8')
  }
  return { dataVersion, versionName: str('Name'), levelName: str('LevelName') }
}

/**
 * World version ("world_version") of a Minecraft version: from a Paperclip jar that has been run once
 * (versions/<v>/<type>-<v>.jar) or from a vanilla server jar (it has version.json at the top).
 */
export function serverWorldVersion (mcVersion: string): number | null {
  const candidates: string[] = []
  for (const type of ['paper', 'purpur', 'folia'] as const) {
    const cacheRoot = join(CACHE_DIR, type)
    if (existsSync(cacheRoot)) for (const d of readdirSync(cacheRoot)) if (d.startsWith(mcVersion + '-')) candidates.push(join(cacheRoot, d, 'versions', mcVersion, `${type}-${mcVersion}.jar`))
  }
  const jars = join(CACHE_DIR, 'jars')
  if (existsSync(jars)) for (const f of readdirSync(jars)) if (f.startsWith(`vanilla-${mcVersion}-`)) candidates.push(join(jars, f))
  for (const s of getConfig().servers) {
    if (software(s.type).paperclip) candidates.push(join(s.dir, 'versions', mcVersion, `${s.type}-${mcVersion}.jar`))
    else if (s.type === 'vanilla' || s.type === 'fabric') candidates.push(join(s.dir, 'server.jar'))
  }
  for (const jar of candidates) {
    if (!existsSync(jar)) continue
    try {
      const f = unzipSync(readFileSync(jar), { filter: x => x.name === 'version.json' })
      const v = JSON.parse(strFromU8(f['version.json']!))
      if (Number.isInteger(v.world_version)) return v.world_version
    } catch {}
  }
  return null
}

export interface WorldCheck { ok: boolean; dataVersion: number | null; versionName: string | null; serverWorldVersion: number | null; layout: 'dimensions' | 'legacy' | 'unknown'; warnings: string[] }

/** Checks an extracted world folder: level.dat present, not newer than the server, 26.x folder layout. */
export function checkWorld (worldDir: string, mcVersion: string | undefined): WorldCheck {
  const warnings: string[] = []
  const lvl = join(worldDir, 'level.dat')
  if (!existsSync(lvl)) return { ok: false, dataVersion: null, versionName: null, serverWorldVersion: null, layout: 'unknown', warnings: ['level.dat missing'] }
  let info: ReturnType<typeof readLevelDat>
  try { info = readLevelDat(lvl) } catch { return { ok: false, dataVersion: null, versionName: null, serverWorldVersion: null, layout: 'unknown', warnings: ['level.dat is not a valid (gzip NBT) file'] } }
  const swv = mcVersion ? serverWorldVersion(mcVersion) : null
  const layout = existsSync(join(worldDir, 'dimensions')) ? 'dimensions' : existsSync(join(worldDir, 'region')) ? 'legacy' : 'unknown'
  let ok = true
  if (info.dataVersion === null) warnings.push('no DataVersion in level.dat (very old world?)')
  if (swv !== null && info.dataVersion !== null && info.dataVersion > swv) {
    ok = false
    warnings.push(`the world is from a newer Minecraft (${info.versionName || info.dataVersion}) than the server (${mcVersion}, world version ${swv}) – it cannot be loaded`)
  } else if (swv !== null && info.dataVersion !== null && info.dataVersion < swv) {
    warnings.push(`the world is from an older Minecraft (${info.versionName || info.dataVersion}); the server upgrades it on the first start – keep a copy`)
  }
  if (swv === null) warnings.push('the world version of the server is unknown (start a service of this version once) – not compared')
  if (layout === 'legacy') warnings.push('old folder layout (region/ at the top) – Minecraft 26.x converts it to dimensions/ on the first start')
  return { ok, dataVersion: info.dataVersion, versionName: info.versionName, serverWorldVersion: swv, layout, warnings }
}

/** Finds the folder with level.dat inside an extracted archive (top level or up to 3 levels deep). */
export function findWorldRoot (dir: string): string | null {
  if (existsSync(join(dir, 'level.dat'))) return dir
  const queue: [string, number][] = [[dir, 0]]
  while (queue.length) {
    const [d, depth] = queue.shift()!
    if (depth >= 3) continue
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (!lstatSync(p).isDirectory()) continue
      if (existsSync(join(p, 'level.dat'))) return p
      queue.push([p, depth + 1])
    }
  }
  return null
}

/** Moves an existing folder of a template out of the way (into the template backups). */
export function backupTemplatePath (ref: string, rel: string): string | null {
  const p = safePath(templateDir(ref), rel)
  if (!existsSync(p)) return null
  const dest = join(BACKUP_DIR, 'templates', ref.replace('/', '-'), `${rel.replace(/\//g, '_')}-${new Date().toISOString().replace(/[:.]/g, '-')}`)
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 })
  renameSync(p, dest)
  return dest
}

// ---------------------------------------------------------------- export

/** Writes a ZIP of dir (optionally only a sub path) into the cache and returns its path. skip: leave out these files/folders. */
export async function zipFolder (dir: string, sub = '', skip?: (abs: string) => boolean): Promise<string> {
  const base = sub ? safePath(dir, sub) : dir
  if (!existsSync(base)) bad('not found', 404)
  const outDir = join(CACHE_DIR, 'exports')
  mkdirSync(outDir, { recursive: true, mode: 0o700 })
  const out = join(outDir, `export-${Date.now()}-${randomBytes(4).toString('hex')}.zip`)
  const fd = openSync(out, 'w', 0o600)
  let total = 0
  await new Promise<void>((res, rej) => {
    const zip = new Zip((err, data, final) => {
      if (err) { rej(err); return }
      writeSync(fd, data)
      if (final) res()
    })
    const files: string[] = []
    const walk = (d: string) => {
      for (const n of readdirSync(d)) {
        const p = join(d, n)
        const st = lstatSync(p)
        if (st.isSymbolicLink() || skip?.(p)) continue
        if (st.isDirectory()) walk(p)
        else files.push(p)
      }
    }
    const st = statSync(base)
    if (st.isDirectory()) walk(base)
    else files.push(base)
    const rootForNames = st.isDirectory() ? base : dirname(base)
    for (const p of files) {
      const size = statSync(p).size
      total += size
      if (total > MAX_EXTRACT) { closeSync(fd); rej(createError({ statusCode: 413, statusMessage: 'too large to export' })); return }
      const entry = new ZipDeflate(relative(rootForNames, p).split(sep).join('/'), { level: 6 })
      zip.add(entry)
      const rfd = openSync(p, 'r')
      const buf = Buffer.alloc(1 << 20)
      let n: number
      let pos = 0
      do {
        n = readSync(rfd, buf, 0, buf.length, pos)
        pos += n
        entry.push(new Uint8Array(buf.subarray(0, n)), pos >= size)
      } while (n > 0 && pos < size)
      if (size === 0) entry.push(new Uint8Array(0), true)
      closeSync(rfd)
    }
    zip.end()
  })
  closeSync(fd)
  return out
}

export function removeLater (file: string, ms = 10 * 60_000): void {
  setTimeout(() => rmSync(file, { force: true }), ms).unref()
}

