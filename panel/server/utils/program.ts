// The installed program – never the network data. A version of craftdeck lives in its own folder:
//   <root>/versions/<id>/   panel/ (bin, cli, .output), dist/ (bridge jars + bridges.json), sdk/, scripts/, build.json
//   <root>/current          symlink to the active version (the systemd unit starts <root>/current/panel/bin/server.mjs)
// The network data (config, database, templates, services …) is in CRAFTDECK_HOME and is not touched by updates.
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { inflateRawSync } from 'node:zlib'

export interface BridgeBuild { file: string; fingerprint: string }
export interface BuildInfo {
  name?: string
  version: string // package version, e.g. 0.3.0
  id: string // build id, e.g. 0.3.0 (release) or 0.3.0+1a2b3c4 (built from a commit)
  commit: string
  repo: string // owner/name on GitHub, "" if unknown
  builtAt: string
  bridges: Record<string, BridgeBuild> // paper / velocity
}

/** Folder of this program version (set by bin/server.mjs; in development the repository root). */
export const PROGRAM_DIR = resolve(process.env.CRAFTDECK_PROGRAM_DIR || join(process.cwd(), '..'))

/** Root with versions/ and current – null when this version is not installed that way (development, old layouts). */
export function programRoot (): string | null {
  const parent = dirname(PROGRAM_DIR)
  return basename(parent) === 'versions' ? dirname(parent) : null
}

function readJson<T> (file: string): T | null {
  try { return JSON.parse(readFileSync(file, 'utf8')) as T } catch { return null }
}

let info: BuildInfo | null = null
/** Build information of the running version (build.json; development builds get a "-dev" id). */
export function buildInfo (): BuildInfo {
  if (info) return info
  const b = readJson<BuildInfo>(join(PROGRAM_DIR, 'build.json'))
  info = b && b.id
    ? { ...b, bridges: b.bridges || {} }
    : { version: PANEL_VERSION, id: `${PANEL_VERSION}-dev`, commit: '', repo: '', builtAt: '', bridges: readJson<Record<string, BridgeBuild>>(join(PROGRAM_DIR, 'dist', 'bridges.json')) || {} }
  return info
}

export function versionInfo (dir: string): BuildInfo | null {
  return readJson<BuildInfo>(join(dir, 'build.json'))
}

// ---------------------------------------------------------------- bridge jars

export type BridgePlatform = 'paper' | 'velocity'
export const BRIDGE_PATTERN: Record<BridgePlatform, RegExp> = {
  paper: /^CraftdeckBridge.*\.jar$/i,
  velocity: /^craftdeck-bridge-velocity.*\.jar$/i
}

/** The bridge jars this program version ships (path, file name, fingerprint), null if missing. */
export function shippedBridge (platform: BridgePlatform): { path: string; file: string; fingerprint: string } | null {
  const dist = join(PROGRAM_DIR, 'dist')
  const b = buildInfo().bridges[platform]
  if (b && existsSync(join(dist, b.file))) return { path: join(dist, b.file), file: b.file, fingerprint: b.fingerprint }
  if (!existsSync(dist)) return null
  const file = readdirSync(dist).filter(f => BRIDGE_PATTERN[platform].test(f)).sort().pop()
  if (!file) return null
  return { path: join(dist, file), file, fingerprint: jarFingerprint(join(dist, file)) || '' }
}

/** Reads one entry of a zip/jar file (stored or deflated). Small entries only. */
export function readZipEntry (file: string, name: string, maxBytes = 1024 * 1024): Buffer | null {
  let fd: number | null = null
  try {
    fd = openSync(file, 'r')
    const size = fstatSync(fd).size
    const tailLen = Math.min(size, 65536 + 22)
    const tail = Buffer.alloc(tailLen)
    readSync(fd, tail, 0, tailLen, size - tailLen)
    let eocd = -1
    for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
    if (eocd < 0) return null
    const cdSize = tail.readUInt32LE(eocd + 12)
    const cdOffset = tail.readUInt32LE(eocd + 16)
    const cd = Buffer.alloc(cdSize)
    readSync(fd, cd, 0, cdSize, cdOffset)
    for (let p = 0; p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50;) {
      const method = cd.readUInt16LE(p + 10)
      const csize = cd.readUInt32LE(p + 20)
      const nameLen = cd.readUInt16LE(p + 28)
      const extraLen = cd.readUInt16LE(p + 30)
      const commentLen = cd.readUInt16LE(p + 32)
      const local = cd.readUInt32LE(p + 42)
      const entry = cd.toString('utf8', p + 46, p + 46 + nameLen)
      if (entry === name) {
        if (csize > maxBytes) return null
        const lh = Buffer.alloc(30)
        readSync(fd, lh, 0, 30, local)
        if (lh.readUInt32LE(0) !== 0x04034b50) return null
        const data = Buffer.alloc(csize)
        readSync(fd, data, 0, csize, local + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28))
        if (method === 0) return data
        if (method === 8) return inflateRawSync(data, { maxOutputLength: maxBytes })
        return null
      }
      p += 46 + nameLen + extraLen + commentLen
    }
    return null
  } catch {
    return null
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

const fpCache = new Map<string, { mtime: number; size: number; fp: string | null }>()
/** Fingerprint a bridge jar was built with (craftdeck-build.properties), null for older or foreign jars. */
export function jarFingerprint (file: string): string | null {
  let st
  try { st = statSync(file) } catch { return null }
  const c = fpCache.get(file)
  if (c && c.mtime === st.mtimeMs && c.size === st.size) return c.fp
  const props = readZipEntry(file, 'craftdeck-build.properties')?.toString('utf8') || ''
  const fp = /^fingerprint=([0-9a-f]{8,64})$/m.exec(props)?.[1] || null
  fpCache.set(file, { mtime: st.mtimeMs, size: st.size, fp })
  return fp
}

// ---------------------------------------------------------------- versions

export interface InstalledVersion { id: string; dir: string; version: string; commit: string; builtAt: string; current: boolean; running: boolean; failed: boolean }
interface HistoryEntry { at: string; from: string | null; to: string; reason: string }

function historyFile (root: string): string { return join(root, 'history.json') }

export function installHistory (root = programRoot()): HistoryEntry[] {
  if (!root) return []
  return readJson<HistoryEntry[]>(historyFile(root)) || []
}

export function currentId (root = programRoot()): string | null {
  if (!root) return null
  try { return basename(readlinkSync(join(root, 'current'))) } catch { return null }
}

export function listVersions (root = programRoot()): InstalledVersion[] {
  if (!root || !existsSync(join(root, 'versions'))) return []
  const cur = currentId(root)
  const running = basename(PROGRAM_DIR)
  const failed = failedIds(root)
  return readdirSync(join(root, 'versions'))
    .filter(n => !n.startsWith('.') && existsSync(join(root, 'versions', n, 'panel', 'bin', 'server.mjs')))
    .map((id) => {
      const dir = join(root, 'versions', id)
      const b = versionInfo(dir)
      return { id, dir, version: b?.version || id, commit: b?.commit || '', builtAt: b?.builtAt || statSync(dir).mtime.toISOString(), current: id === cur, running: id === running, failed: failed.has(id) }
    })
    .sort((a, b) => b.builtAt.localeCompare(a.builtAt))
}

const AUTO_ROLLBACK = /^automatic rollback/

/** Versions whose last start failed the health check (the updater went back from them) and were not fixed since. */
function failedIds (root: string): Set<string> {
  const out = new Set<string>()
  for (const e of installHistory(root)) {
    if (AUTO_ROLLBACK.test(e.reason) && e.from) out.add(e.from)
    else if (!AUTO_ROLLBACK.test(e.reason)) out.delete(e.to)
  }
  return out
}

/** The version to go back to: the one that was active before the current one (never one that failed). */
export function previousId (root = programRoot()): string | null {
  const cur = currentId(root)
  const h = installHistory(root)
  const failed = root ? failedIds(root) : new Set<string>()
  for (let i = h.length - 1; i >= 0; i--) {
    const e = h[i]!
    if (AUTO_ROLLBACK.test(e.reason)) continue
    if (e.to === cur && e.from && e.from !== cur && !failed.has(e.from) && existsSync(join(root!, 'versions', e.from))) return e.from
  }
  return listVersions(root).find(v => v.id !== cur && !v.failed)?.id || null
}

/** Points <root>/current to versions/<id> (atomic rename of a new symlink) and records it. */
export function switchCurrent (id: string, reason: string, root = programRoot()): void {
  if (!root) throw createError({ statusCode: 409, statusMessage: 'craftdeck is not installed with a versions folder – see docs/updates.md' })
  if (!/^[0-9A-Za-z.+_-]{1,64}$/.test(id) || !existsSync(join(root, 'versions', id, 'panel', 'bin', 'server.mjs'))) {
    throw createError({ statusCode: 404, statusMessage: `version ${id} is not installed` })
  }
  const from = currentId(root)
  const tmp = join(root, `.current-${process.pid}-${Date.now()}`)
  symlinkSync(join('versions', id), tmp)
  renameSync(tmp, join(root, 'current'))
  const h = installHistory(root)
  h.push({ at: new Date().toISOString(), from, to: id, reason })
  writeFileSync(historyFile(root), JSON.stringify(h.slice(-100), null, 2) + '\n')
}

/** Removes old versions; keeps the newest `keep`, the running, current and previous version. */
export function pruneVersions (keep: number, root = programRoot()): string[] {
  if (!root) return []
  const protect = new Set([currentId(root), previousId(root), basename(PROGRAM_DIR)].filter(Boolean) as string[])
  const removed: string[] = []
  listVersions(root).forEach((v, i) => {
    if (i < Math.max(2, keep) || protect.has(v.id)) return
    rmSync(v.dir, { recursive: true, force: true })
    removed.push(v.id)
  })
  return removed
}

/** True if the program root can be written (updates need it). */
export function programWritable (root = programRoot()): boolean {
  if (!root) return false
  try {
    mkdirSync(join(root, 'build'), { recursive: true })
    const f = join(root, 'build', `.w-${process.pid}`)
    writeFileSync(f, '')
    rmSync(f)
    return lstatSync(join(root, 'current')).isSymbolicLink()
  } catch { return false }
}
