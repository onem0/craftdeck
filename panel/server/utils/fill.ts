// PaperMC Fill API v3 (Paper, Folia, Velocity) and the build check / update of a server jar for every software with
// builds (Fill, Purpur). The old jar is kept as backup.
import { existsSync, renameSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'

const API = 'https://fill.papermc.io/v3/projects'

export type FillProject = 'paper' | 'folia' | 'velocity'

export interface FillBuild { id: number; channel: string; time: string; downloads: Record<string, { name: string; checksums: { sha256: string }; size: number; url: string }> }

const cache = new Map<string, { t: number; v: any }>()
async function cached<T> (key: string, ms: number, fn: () => Promise<T>): Promise<T> {
  const c = cache.get(key)
  if (c && Date.now() - c.t < ms) return c.v as T
  const v = await fn()
  cache.set(key, { t: Date.now(), v })
  return v
}

export async function fillVersions (project: FillProject): Promise<{ group: string; versions: string[] }[]> {
  return cached(`v-${project}`, 3600_000, async () => {
    const j = await getJson<{ versions: Record<string, string[]> }>(`${API}/${project}`)
    return Object.entries(j.versions).map(([group, versions]) => ({ group, versions }))
  })
}

export async function fillBuilds (project: FillProject, version: string): Promise<FillBuild[]> {
  if (!/^[\w.\-]+$/.test(version)) throw createError({ statusCode: 400, statusMessage: 'Invalid version' })
  return cached(`b-${project}-${version}`, 600_000, () => getJson<FillBuild[]>(`${API}/${project}/versions/${version}/builds`))
}

export function jarFile (s: ServerEntry): string {
  return join(s.dir, readJvm(s.dir)?.jar || software(s.type).jar)
}

/** Which version and build the server runs, and whether a newer build exists (software with builds). */
export async function updateInfo (s: ServerEntry) {
  const sw = software(s.type)
  const project = s.type
  const file = jarFile(s)
  if (!existsSync(file)) return { project, file, error: 'jar not found' }
  if (!sw.builds) return { project, file, error: `${sw.label} has no builds – a new Minecraft version is a new server (or task version)` }
  const v = serverVersion(s)
  // Paperclip: "26.3-263" -> version 26.3, build 263; Velocity: "4.3.1"/"4.3.2-SNAPSHOT"
  const version = sw.paperclip ? (v?.split('-')[0] || null) : v
  if (!version) return { project, file, error: 'version unknown (start the server once)' }
  const builds = await buildList(s.type, version)
  let current: { id: number; channel: string } | undefined
  let hash: { algo: HashAlgo; value: string }
  if (s.type === 'purpur') {
    // Purpur lists no hashes per build: the build is in the jar, its md5 tells whether the jar is the original
    hash = { algo: 'md5', value: await hashFile(file, 'md5') }
    const id = Number(v?.split('-')[1])
    if (Number.isFinite(id)) {
      const b = await purpurBuild(version, String(id)).catch(() => null)
      if (b && b.md5.toLowerCase() === hash.value) current = { id, channel: 'STABLE' }
    }
  } else {
    hash = { algo: 'sha256', value: await hashFile(file, 'sha256') }
    current = builds.find(b => b.hash?.value === hash.value)
  }
  const latest = builds.find(b => b.channel === 'STABLE') || builds[0]
  const allVersions = await softwareVersions(s.type).catch(() => [] as string[])
  return {
    project,
    file,
    hash,
    sha256: hash.algo === 'sha256' ? hash.value : undefined,
    version,
    currentBuild: current?.id ?? null,
    currentChannel: current?.channel ?? null,
    latestBuild: latest?.id ?? null,
    latestTime: latest?.time ?? null,
    updateAvailable: !!(latest && current && latest.id > current.id),
    unknownJar: !current,
    newerVersions: allVersions.slice(0, allVersions.indexOf(version) < 0 ? 5 : Math.min(5, allVersions.indexOf(version)))
  }
}

/** Downloads the latest stable build of the same version, keeps the old jar as <jar>.bak-<build>. Restart needed. */
export async function updateJar (s: ServerEntry, job: Job, build?: number) {
  const info = await updateInfo(s)
  if ('error' in info && info.error) throw new Error(info.error)
  const target = build ?? info.latestBuild
  if (!target) throw new Error('Build not found')
  if (info.currentBuild === target) { jobLog(job, 'Already on build ' + target); return { build: target, changed: false } }
  const b = await resolveBuild(s.type, info.version!, target)
  const file = info.file
  const tmp = join(s.dir, '.craftdeck-tmp', `${s.type}-${info.version}-${b.build}.jar`)
  jobLog(job, `Downloading ${software(s.type).label} ${info.version} build ${b.build}${b.size ? ` (${Math.round(b.size / 1e6)} MB)` : ''} …`)
  await downloadVerified(b.url, tmp, b.hash)
  jobLog(job, `${b.hash.algo} verified`)
  const backup = `${file}.bak-${info.currentBuild ?? 'unknown'}-${Date.now()}`
  copyFileSync(file, backup)
  jobLog(job, `Old jar kept as ${backup}`)
  renameSync(tmp, file)
  pendingRestart.add(s.id)
  jobLog(job, `Installed build ${b.build} – restart ${s.name} to use it`)
  return { build: Number(b.build), changed: true, backup }
}
