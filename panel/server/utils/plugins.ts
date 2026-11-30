// Plugins (or Fabric mods) of a server: list, enable/disable (plugins-disabled/ or mods-disabled/), upload, Modrinth
// search/install/update. The folder and the Modrinth loaders come from the server's software (software.ts).
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, writeFileSync, copyFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { createHash } from 'node:crypto'

const MODRINTH = 'https://api.modrinth.com/v2'

export interface InstalledPlugin { file: string; enabled: boolean; size: number; mtime: string; meta: PluginMeta | null; configDir: string | null }

function addonDir (s: ServerEntry): 'plugins' | 'mods' {
  const a = software(s.type).addons
  if (!a) throw createError({ statusCode: 400, statusMessage: `${software(s.type).label} has no plugins or mods` })
  return a.dir
}

function dirs (s: ServerEntry) {
  const d = addonDir(s)
  return { on: join(s.dir, d), off: join(s.dir, `${d}-disabled`), name: d }
}

/** Absolute path of an installed jar (enabled or disabled). */
function jarPath (s: ServerEntry, p: InstalledPlugin): string {
  const { on, off } = dirs(s)
  return join(p.enabled ? on : off, p.file)
}

export function listPlugins (s: ServerEntry): InstalledPlugin[] {
  if (!software(s.type).addons) return []
  const { on, off, name } = dirs(s)
  const out: InstalledPlugin[] = []
  for (const [dir, enabled] of [[on, true], [off, false]] as const) {
    if (!existsSync(dir)) continue
    for (const f of readdirSync(dir)) {
      if (!f.toLowerCase().endsWith('.jar')) continue
      const full = join(dir, f)
      const st = statSync(full)
      if (!st.isFile()) continue
      const meta = readPluginMeta(full)
      let configDir: string | null = null
      if (meta && name === 'plugins') {
        for (const cand of [meta.name, meta.name.toLowerCase()]) {
          if (existsSync(join(on, cand)) && statSync(join(on, cand)).isDirectory()) { configDir = `plugins/${cand}`; break }
        }
      }
      out.push({ file: f, enabled, size: st.size, mtime: st.mtime.toISOString(), meta, configDir })
    }
  }
  return out.sort((a, b) => (a.meta?.name || a.file).localeCompare(b.meta?.name || b.file))
}

function safeJarName (f: string): string {
  const n = basename(String(f))
  if (!/^[\w.\-+ ()]+\.jar$/i.test(n)) throw createError({ statusCode: 400, statusMessage: 'Invalid jar name' })
  return n
}

export function setPluginEnabled (s: ServerEntry, file: string, enabled: boolean): void {
  const n = safeJarName(file)
  const { on, off } = dirs(s)
  const from = join(enabled ? off : on, n)
  const to = join(enabled ? on : off, n)
  if (!existsSync(from)) throw createError({ statusCode: 404, statusMessage: 'Plugin jar not found' })
  mkdirSync(enabled ? on : off, { recursive: true })
  if (existsSync(to)) throw createError({ statusCode: 409, statusMessage: 'A jar with that name already exists there' })
  renameSync(from, to)
  pendingRestart.add(s.id)
}

/** Removing a plugin moves the jar to the backups (never deleted). */
export function removePlugin (s: ServerEntry, file: string): string {
  const n = safeJarName(file)
  const { on, off } = dirs(s)
  const src = existsSync(join(on, n)) ? join(on, n) : join(off, n)
  if (!existsSync(src)) throw createError({ statusCode: 404, statusMessage: 'Plugin jar not found' })
  const dest = join(BACKUP_DIR, 'plugins', s.id, `${n}.${Date.now()}`)
  mkdirSync(join(dest, '..'), { recursive: true })
  renameSync(src, dest)
  pendingRestart.add(s.id)
  return dest
}

export function uploadPlugin (s: ServerEntry, filename: string, data: Buffer): { file: string; sha256: string } {
  const n = safeJarName(filename)
  if (data.length > 100 * 1024 * 1024) throw createError({ statusCode: 413, statusMessage: 'Jar too large' })
  if (!isJarWithPluginMeta(new Uint8Array(data))) throw createError({ statusCode: 400, statusMessage: 'Not a plugin or mod jar (no plugin.yml / paper-plugin.yml / velocity-plugin.json / fabric.mod.json)' })
  const { on } = dirs(s)
  mkdirSync(on, { recursive: true })
  const target = join(on, n)
  if (existsSync(target)) {
    const b = join(BACKUP_DIR, 'plugins', s.id, `${n}.${Date.now()}`)
    mkdirSync(join(b, '..'), { recursive: true })
    copyFileSync(target, b)
  }
  writeFileSync(target, data)
  pendingRestart.add(s.id)
  const sha256 = createHash('sha256').update(data).digest('hex')
  return { file: n, sha256 }
}

// ---------------------------------------------------------------- Modrinth

/** Loader facets for a server type. */
export function loadersFor (s: ServerEntry): string[] {
  return software(s.type).addons?.loaders || []
}

export function mcVersionOf (s: ServerEntry): string | null {
  if (isProxyType(s.type)) return null
  if (s.mcVersion) return s.mcVersion
  return serverVersion(s)?.split('-')[0] || null
}

export async function modrinthSearch (s: ServerEntry, query: string, offset = 0) {
  const loaders = loadersFor(s)
  const facets: string[][] = [[`project_type:${software(s.type).addons?.projectType || 'plugin'}`], loaders.map(l => `categories:${l}`)]
  const mc = mcVersionOf(s)
  if (mc) facets.push([`versions:${mc}`])
  const url = `${MODRINTH}/search?query=${encodeURIComponent(oneLine(query, 100))}&limit=20&offset=${Math.max(0, offset | 0)}&facets=${encodeURIComponent(JSON.stringify(facets))}`
  const r = await getJson<{ hits: any[]; total_hits: number }>(url)
  return {
    total: r.total_hits,
    mcVersion: mc,
    hits: r.hits.map(h => ({ id: h.project_id, slug: h.slug, title: h.title, description: h.description, author: h.author, downloads: h.downloads, icon: h.icon_url, categories: h.categories, versions: h.versions?.slice(-3), updated: h.date_modified }))
  }
}

interface MrVersion { id: string; project_id: string; name: string; version_number: string; version_type: string; date_published: string; loaders: string[]; game_versions: string[]; dependencies: { project_id: string | null; version_id: string | null; dependency_type: string; file_name?: string }[]; files: { url: string; filename: string; primary: boolean; size: number; hashes: { sha512: string; sha1: string } }[] }

export async function modrinthVersions (s: ServerEntry, project: string): Promise<MrVersion[]> {
  if (!/^[\w-]{2,64}$/.test(project)) throw createError({ statusCode: 400, statusMessage: 'Invalid project' })
  const loaders = loadersFor(s)
  const mc = mcVersionOf(s)
  let url = `${MODRINTH}/project/${project}/version?loaders=${encodeURIComponent(JSON.stringify(loaders))}`
  if (mc) url += `&game_versions=${encodeURIComponent(JSON.stringify([mc]))}`
  return getJson<MrVersion[]>(url)
}

async function installedHashes (s: ServerEntry): Promise<Map<string, string>> {
  const m = new Map<string, string>() // sha512 -> file
  for (const p of listPlugins(s)) m.set(await hashFile(jarPath(s, p), 'sha512'), p.file)
  return m
}

/** Installs a Modrinth version (latest fitting release if versionId is not given) plus required dependencies. */
export async function modrinthInstall (s: ServerEntry, project: string, job: Job, versionId?: string, seen = new Set<string>()): Promise<string[]> {
  if (seen.has(project)) return []
  seen.add(project)
  let v: MrVersion | undefined
  if (versionId) {
    if (!/^[\w]{4,16}$/.test(versionId)) throw new Error('Invalid version id')
    v = await getJson<MrVersion>(`${MODRINTH}/version/${versionId}`)
  } else {
    const vs = await modrinthVersions(s, project)
    v = vs.find(x => x.version_type === 'release') || vs[0]
  }
  if (!v) throw new Error(`No version of ${project} fits ${isProxyType(s.type) ? software(s.type).label : `${software(s.type).label} ${mcVersionOf(s)}`}`)
  const file = v.files.find(f => f.primary) || v.files[0]
  if (!file) throw new Error('Version has no files')
  const installed: string[] = []
  const hashes = await installedHashes(s)
  if (hashes.has(file.hashes.sha512)) {
    jobLog(job, `${file.filename} is already installed`)
  } else {
    const name = safeJarName(file.filename)
    const target = join(dirs(s).on, name)
    jobLog(job, `Downloading ${name} (${v.version_number}) …`)
    await downloadVerified(file.url, target, { algo: 'sha512', value: file.hashes.sha512 }, 150 * 1024 * 1024)
    jobLog(job, `sha512 verified, installed ${dirs(s).name}/${name}`)
    installed.push(name)
    pendingRestart.add(s.id)
  }
  for (const d of v.dependencies.filter(d => d.dependency_type === 'required' && d.project_id)) {
    jobLog(job, `Required dependency: ${d.project_id}`)
    installed.push(...await modrinthInstall(s, d.project_id!, job, d.version_id || undefined, seen))
  }
  return installed
}

/** Checks installed jars against Modrinth (by sha512) and returns available updates. */
export async function modrinthUpdates (s: ServerEntry) {
  const plugins = listPlugins(s)
  const byHash = new Map<string, InstalledPlugin>()
  for (const p of plugins) byHash.set(await hashFile(jarPath(s, p), 'sha512'), p)
  const hashes = [...byHash.keys()]
  if (!hashes.length) return []
  const known = await getJson<Record<string, MrVersion>>(`${MODRINTH}/version_files`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hashes, algorithm: 'sha512' })
  })
  const body: any = { hashes: Object.keys(known), algorithm: 'sha512', loaders: loadersFor(s) }
  const mc = mcVersionOf(s)
  if (mc) body.game_versions = [mc]
  const latest = Object.keys(known).length
    ? await getJson<Record<string, MrVersion>>(`${MODRINTH}/version_files/update`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    : {}
  return plugins.map((p) => {
    const h = [...byHash.entries()].find(([, v]) => v === p)![0]
    const k = known[h]
    const l = latest[h]
    return {
      file: p.file,
      name: p.meta?.name || p.file,
      modrinth: !!k,
      project: k?.project_id || null,
      current: k?.version_number || p.meta?.version || null,
      latest: l?.version_number || null,
      latestId: l?.id || null,
      updateAvailable: !!(k && l && l.id !== k.id)
    }
  })
}

/** Replaces an installed jar by the latest fitting Modrinth version (old jar to backups). */
export async function modrinthUpdate (s: ServerEntry, file: string, job: Job) {
  const n = safeJarName(file)
  const ups = await modrinthUpdates(s)
  const u = ups.find(x => x.file === n)
  if (!u?.updateAvailable || !u.latestId) { jobLog(job, 'No update available'); return { changed: false } }
  const v = await getJson<MrVersion>(`${MODRINTH}/version/${u.latestId}`)
  const f = v.files.find(x => x.primary) || v.files[0]!
  const { on, off } = dirs(s)
  const target = join(existsSync(join(on, n)) ? on : off, safeJarName(f.filename))
  const tmp = join(s.dir, '.craftdeck-tmp', safeJarName(f.filename))
  jobLog(job, `Downloading ${f.filename} …`)
  await downloadVerified(f.url, tmp, { algo: 'sha512', value: f.hashes.sha512 })
  const backup = removePlugin(s, n)
  jobLog(job, `Old jar moved to ${backup}`)
  renameSync(tmp, target)
  pendingRestart.add(s.id)
  jobLog(job, `Updated ${u.name} ${u.current} -> ${v.version_number}`)
  return { changed: true, from: u.current, to: v.version_number }
}

// ---------------------------------------------------------------- mods craftdeck installs itself (Fabric behind the proxy)

/** Fabric servers behind Velocity need FabricProxy-Lite (modern forwarding) and the Fabric API it depends on. */
export const FABRIC_PROXY_MODS = [{ project: 'fabricproxy-lite', id: 'fabricproxy-lite' }, { project: 'fabric-api', id: 'fabric-api' }]

/**
 * Puts the newest fitting release of each mod into <dir>/mods (Modrinth, sha512, cached in ~/.craftdeck/cache/mods).
 * A mod that is already there (same Fabric mod id, e.g. from a template) is left alone.
 */
export async function ensureFabricMods (dir: string, mcVersion: string, mods: { project: string; id: string }[], job: Job | null): Promise<void> {
  const target = join(dir, 'mods')
  mkdirSync(target, { recursive: true })
  const present = new Set(readdirSync(target).filter(f => f.toLowerCase().endsWith('.jar')).map(f => readPluginMeta(join(target, f))?.id).filter(Boolean))
  for (const m of mods) {
    if (present.has(m.id)) continue
    const url = `${MODRINTH}/project/${m.project}/version?loaders=${encodeURIComponent('["fabric"]')}&game_versions=${encodeURIComponent(JSON.stringify([mcVersion]))}`
    const vs = await getJson<MrVersion[]>(url)
    const v = vs.find(x => x.version_type === 'release') || vs[0]
    if (!v) throw new Error(`${m.project} has no version for Minecraft ${mcVersion} yet`)
    const f = v.files.find(x => x.primary) || v.files[0]
    if (!f) throw new Error(`${m.project} ${v.version_number} has no files`)
    const name = safeJarName(f.filename)
    const cachedJar = join(CACHE_DIR, 'mods', name)
    if (!existsSync(cachedJar)) {
      if (job) jobLog(job, `Downloading ${name} (Modrinth, sha512) …`)
      await downloadVerified(f.url, cachedJar, { algo: 'sha512', value: f.hashes.sha512 }, 150 * 1024 * 1024)
    }
    linkOrCopy(cachedJar, join(target, name))
    if (job) jobLog(job, `${m.project} ${v.version_number} installed (mods/${name})`)
  }
}
