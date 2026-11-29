// PaperMC Fill API v3: versions/builds of Paper and Velocity, update of a server jar (old jar is kept as backup).
import { existsSync, renameSync, copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const API = 'https://fill.papermc.io/v3/projects'

export interface FillBuild { id: number; channel: string; time: string; downloads: Record<string, { name: string; checksums: { sha256: string }; size: number; url: string }> }

const cache = new Map<string, { t: number; v: any }>()
async function cached<T> (key: string, ms: number, fn: () => Promise<T>): Promise<T> {
  const c = cache.get(key)
  if (c && Date.now() - c.t < ms) return c.v as T
  const v = await fn()
  cache.set(key, { t: Date.now(), v })
  return v
}

export async function fillVersions (project: 'paper' | 'velocity'): Promise<{ group: string; versions: string[] }[]> {
  return cached(`v-${project}`, 3600_000, async () => {
    const j = await getJson<{ versions: Record<string, string[]> }>(`${API}/${project}`)
    return Object.entries(j.versions).map(([group, versions]) => ({ group, versions }))
  })
}

export async function fillBuilds (project: 'paper' | 'velocity', version: string): Promise<FillBuild[]> {
  if (!/^[\w.\-]+$/.test(version)) throw createError({ statusCode: 400, statusMessage: 'Invalid version' })
  return cached(`b-${project}-${version}`, 600_000, () => getJson<FillBuild[]>(`${API}/${project}/versions/${version}/builds`))
}

export function jarFile (s: ServerEntry): string {
  return join(s.dir, readJvm(s.dir)?.jar || (s.type === 'velocity' ? 'velocity.jar' : 'paper.jar'))
}

/** Which MC/Velocity version and build the server runs, and whether a newer stable build exists. */
export async function updateInfo (s: ServerEntry) {
  const project = s.type === 'velocity' ? 'velocity' : 'paper'
  const file = jarFile(s)
  if (!existsSync(file)) return { project, file, error: 'jar not found' }
  const sha = await hashFile(file, 'sha256')
  const v = serverVersion(s)
  // Paper: "26.3-263" -> version 26.3; Velocity: "4.3.1"/"4.3.2-SNAPSHOT"
  const version = project === 'paper' ? (v?.split('-')[0] || null) : v
  if (!version) return { project, file, sha256: sha, error: 'version unknown (start the server once)' }
  const builds = await fillBuilds(project, version)
  const current = builds.find(b => b.downloads['server:default']?.checksums.sha256 === sha)
  const stable = builds.filter(b => b.channel === 'STABLE').sort((a, b) => b.id - a.id)
  const latest = stable[0] || builds.sort((a, b) => b.id - a.id)[0]
  const groups = await fillVersions(project)
  const allVersions = groups.flatMap(g => g.versions)
  return {
    project,
    file,
    sha256: sha,
    version,
    currentBuild: current?.id ?? null,
    currentChannel: current?.channel ?? null,
    latestBuild: latest?.id ?? null,
    latestTime: latest?.time ?? null,
    updateAvailable: !!(latest && current && latest.id > current.id),
    unknownJar: !current,
    newerVersions: allVersions.filter(x => x !== version).slice(0, 5)
  }
}

/** Downloads the latest stable build of the same version, keeps the old jar as <jar>.bak-<build>. Restart needed. */
export async function updateJar (s: ServerEntry, job: Job, build?: number) {
  const info = await updateInfo(s)
  if ('error' in info && info.error) throw new Error(info.error)
  const builds = await fillBuilds(info.project as 'paper' | 'velocity', info.version!)
  const b = build ? builds.find(x => x.id === build) : builds.find(x => x.id === info.latestBuild)
  if (!b) throw new Error('Build not found')
  const d = b.downloads['server:default']!
  if (info.currentBuild === b.id) { jobLog(job, 'Already on build ' + b.id); return { build: b.id, changed: false } }
  const file = info.file
  const tmp = join(s.dir, '.craftdeck-tmp', d.name)
  jobLog(job, `Downloading ${d.name} (${Math.round(d.size / 1e6)} MB) …`)
  await downloadVerified(d.url, tmp, { algo: 'sha256', value: d.checksums.sha256 })
  jobLog(job, 'sha256 verified')
  const backup = `${file}.bak-${info.currentBuild ?? 'unknown'}-${Date.now()}`
  copyFileSync(file, backup)
  jobLog(job, `Old jar kept as ${backup}`)
  renameSync(tmp, file)
  pendingRestart.add(s.id)
  jobLog(job, `Installed build ${b.id} – restart ${s.name} to use it`)
  return { build: b.id, changed: true, backup }
}

export async function downloadServerJar (project: 'paper' | 'velocity', version: string, target: string, job: Job): Promise<number> {
  const builds = await fillBuilds(project, version)
  const stable = builds.filter(b => b.channel === 'STABLE').sort((a, b) => b.id - a.id)
  const b = stable[0] || builds.sort((a, b) => b.id - a.id)[0]
  if (!b) throw new Error(`No builds for ${project} ${version}`)
  const d = b.downloads['server:default']!
  jobLog(job, `Downloading ${project} ${version} build ${b.id} …`)
  mkdirSync(join(target, '..'), { recursive: true })
  await downloadVerified(d.url, target, { algo: 'sha256', value: d.checksums.sha256 })
  jobLog(job, 'sha256 verified')
  return b.id
}
