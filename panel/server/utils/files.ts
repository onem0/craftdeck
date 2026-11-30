// File access for the editor: only inside a registered server directory, no escaping via ".." or symlinks,
// text files only, size limited. Every write makes a backup first (~/.craftdeck/backups/files/...).
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync, copyFileSync, chmodSync, cpSync, rmSync } from 'node:fs'
import { dirname, join, relative, resolve, sep, extname } from 'node:path'

export const TEXT_EXT = new Set(['.yml', '.yaml', '.toml', '.properties', '.json', '.json5', '.conf', '.txt', '.cfg', '.ini', '.sh', '.secret', '.log', '.md', '.hocon', '.mcmeta'])
const MAX_EDIT = 2 * 1024 * 1024
const HIDDEN_DIRS = new Set(['libraries', 'versions', 'cache', 'world', 'logs', 'crash-reports', '.craftdeck-tmp'])

/** Resolves rel inside base; throws if it would leave base (also through symlinks). */
export function safePath (base: string, rel: string): string {
  const root = realpathSync(base)
  const target = resolve(root, '.' + sep + String(rel || '').replace(/\\/g, '/'))
  if (target !== root && !target.startsWith(root + sep)) throw createError({ statusCode: 400, statusMessage: 'Path outside of the server directory' })
  // every existing parent must stay inside root after resolving symlinks
  let p = target
  while (p.length >= root.length) {
    if (existsSync(p)) {
      const real = realpathSync(p)
      if (real !== root && !real.startsWith(root + sep)) throw createError({ statusCode: 400, statusMessage: 'Symlink leaves the server directory' })
      break
    }
    p = dirname(p)
  }
  return target
}

export interface DirEntry { name: string; path: string; type: 'dir' | 'file'; size: number; mtime: string; editable: boolean }

export function listDir (base: string, rel: string): DirEntry[] {
  const dir = safePath(base, rel)
  const root = realpathSync(base)
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw createError({ statusCode: 404, statusMessage: 'Not a directory' })
  const out: DirEntry[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    let st
    try { st = lstatSync(full) } catch { continue }
    if (st.isSymbolicLink()) continue
    const isDir = st.isDirectory()
    out.push({
      name,
      path: relative(root, full),
      type: isDir ? 'dir' : 'file',
      size: isDir ? 0 : st.size,
      mtime: st.mtime.toISOString(),
      editable: !isDir && TEXT_EXT.has(extname(name).toLowerCase()) && st.size <= MAX_EDIT && !isSecretPath(relative(root, full))
    })
  }
  return out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1))
}

/** Secret files (proxy forwarding secret, credential files, the service identity/SDK token) – never shown or edited. */
export function isSecretPath (rel: string): boolean {
  const p = '/' + String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '')
  return /\/forwarding\.secret$|\.env$|\/\.craftdeck(\/|$)/i.test(p)
}

/**
 * Checks a relative path that the panel is asked to create (upload, new folder, rename target):
 * every segment must be a plain file name – no control characters, no "." / "..", at most 255 bytes.
 */
export function checkNewPath (rel: string, what = 'path'): string {
  const p = String(rel || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (!p) throw createError({ statusCode: 400, statusMessage: `${what} required` })
  for (const seg of p.split('/')) {
    if (!seg || seg === '.' || seg === '..' || /[\u0000-\u001f\u007f]/.test(seg) || seg !== seg.trim() || Buffer.byteLength(seg) > 255) {
      throw createError({ statusCode: 400, statusMessage: `${what}: invalid name "${seg.slice(0, 60)}"` })
    }
  }
  return p
}

/** Moves a file or folder of a server into its backups (~/.craftdeck/backups/files/<id>/<path>.<time>) instead of deleting it. */
export function moveToBackup (serverId: string, root: string, abs: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const dest = join(BACKUP_DIR, 'files', serverId, relative(realpathSync(root), abs) + '.' + stamp)
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 })
  try {
    renameSync(abs, dest)
  } catch (e: any) {
    if (e?.code !== 'EXDEV') throw e
    // server directory on another file system than the panel home: copy, then remove
    cpSync(abs, dest, { recursive: true, preserveTimestamps: true })
    rmSync(abs, { recursive: true, force: true })
  }
  return dest
}

export function isHiddenTop (name: string): boolean {
  return HIDDEN_DIRS.has(name)
}

export function readText (base: string, rel: string): { path: string; content: string; size: number; mtime: string } {
  const f = safePath(base, rel)
  const root = realpathSync(base)
  // also the file a symlink points to (safePath keeps it inside the server directory)
  const real = existsSync(f) ? relative(root, realpathSync(f)) : relative(root, f)
  if (isSecretPath(rel) || isSecretPath(relative(root, f)) || isSecretPath(real)) throw createError({ statusCode: 403, statusMessage: 'Secret files cannot be opened in the panel' })
  if (!existsSync(f) || !statSync(f).isFile()) throw createError({ statusCode: 404, statusMessage: 'File not found' })
  const st = statSync(f)
  if (st.size > MAX_EDIT) throw createError({ statusCode: 413, statusMessage: 'File too large for the editor' })
  const buf = readFileSync(f)
  if (buf.includes(0)) throw createError({ statusCode: 415, statusMessage: 'Binary file' })
  return { path: rel, content: buf.toString('utf8'), size: st.size, mtime: st.mtime.toISOString() }
}

export function backupFile (serverId: string, file: string, root: string): string | null {
  if (!existsSync(file)) return null
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const dest = join(BACKUP_DIR, 'files', serverId, relative(root, file) + '.' + stamp)
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 })
  copyFileSync(file, dest)
  try { chmodSync(dest, 0o600) } catch {}
  return dest
}

/** Writes a text file atomically, keeps the permissions of the old file, makes a backup first. */
export function writeText (s: ServerEntry, rel: string, content: string, opts: { expectedMtime?: string } = {}): { backup: string | null } {
  const f = safePath(s.dir, rel)
  const root = realpathSync(s.dir)
  if (isSecretPath(rel) || isSecretPath(relative(root, f))) throw createError({ statusCode: 403, statusMessage: 'Secret files cannot be edited in the panel' })
  if (!TEXT_EXT.has(extname(f).toLowerCase()) && !f.endsWith('start.sh')) throw createError({ statusCode: 400, statusMessage: 'Only text config files can be edited' })
  if (Buffer.byteLength(content) > MAX_EDIT) throw createError({ statusCode: 413, statusMessage: 'Too large' })
  let mode = 0o644
  if (existsSync(f)) {
    const st = statSync(f)
    mode = st.mode & 0o777
    if (opts.expectedMtime && st.mtime.toISOString() !== opts.expectedMtime) {
      throw createError({ statusCode: 409, statusMessage: 'The file was changed in the meantime – reload it' })
    }
  }
  const backup = backupFile(s.id, f, root)
  mkdirSync(dirname(f), { recursive: true })
  const tmp = f + '.craftdeck.tmp'
  writeFileSync(tmp, content, { mode })
  chmodSync(tmp, mode)
  renameSync(tmp, f)
  return { backup }
}

/** Writes a file that the panel itself manages (absolute path inside a server dir), with backup. */
export function writeServerFile (s: ServerEntry, absPath: string, content: string, mode?: number): void {
  const rel = relative(realpathSync(s.dir), absPath)
  if (rel.startsWith('..')) throw createError({ statusCode: 400, statusMessage: 'Path outside of the server directory' })
  const root = realpathSync(s.dir)
  backupFile(s.id, absPath, root)
  const m = mode ?? (existsSync(absPath) ? statSync(absPath).mode & 0o777 : 0o644)
  const tmp = absPath + '.craftdeck.tmp'
  writeFileSync(tmp, content, { mode: m })
  chmodSync(tmp, m)
  renameSync(tmp, absPath)
}
