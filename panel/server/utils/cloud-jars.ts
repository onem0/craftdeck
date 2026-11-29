// Shared server jars for services: ~/.craftdeck/cache/jars/<project>-<version>-<build>.jar (PaperMC Fill, sha256),
// and for Paper a runtime folder (~/.craftdeck/cache/paper/<version>-<build>/) with the libraries/versions/cache
// that Paperclip extracts once – services link to it, so a new service starts in seconds.
import { existsSync, linkSync, copyFileSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const locks = new Map<string, Promise<CachedJar>>()

export interface CachedJar { project: ServerType; version: string; build: number; jar: string; runtime: string | null }

async function resolveBuild (project: ServerType, version: string, build?: number): Promise<{ build: number; url: string; sha256: string }> {
  const builds = await fillBuilds(project, version)
  const b = build ? builds.find(x => x.id === build) : (builds.filter(x => x.channel === 'STABLE').sort((a, c) => c.id - a.id)[0] || builds.sort((a, c) => c.id - a.id)[0])
  if (!b) throw new Error(`No ${project} build ${build ?? '(latest)'} for ${version}`)
  const d = b.downloads['server:default']
  if (!d) throw new Error('Build has no server download')
  return { build: b.id, url: d.url, sha256: d.checksums.sha256 }
}

/** Newest jar already in the cache for project/version (no network) – used when Fill is not reachable. */
function cachedLatest (project: ServerType, version: string): number | null {
  const dir = join(CACHE_DIR, 'jars')
  if (!existsSync(dir)) return null
  const builds = readdirSync(dir).map(f => new RegExp(`^${project}-${version.replace(/\./g, '\\.')}-(\\d+)\\.jar$`).exec(f)).filter(Boolean).map(m => Number(m![1]))
  return builds.length ? Math.max(...builds) : null
}

export function ensureJar (project: ServerType, version: string, build: number | undefined, job: Job | null): Promise<CachedJar> {
  const key = `${project}-${version}-${build ?? 'latest'}`
  const running = locks.get(key)
  if (running) return running
  const p = doEnsure(project, version, build, job).finally(() => locks.delete(key))
  locks.set(key, p)
  return p
}

async function doEnsure (project: ServerType, version: string, pinned: number | undefined, job: Job | null): Promise<CachedJar> {
  const log = (m: string) => { if (job) jobLog(job, m) }
  const dir = join(CACHE_DIR, 'jars')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  let info: { build: number; url: string; sha256: string } | null = null
  try {
    info = await resolveBuild(project, version, pinned)
  } catch (e: any) {
    const b = pinned ?? cachedLatest(project, version)
    if (!b || !existsSync(join(dir, `${project}-${version}-${b}.jar`))) throw e
    log(`Fill API not reachable (${e.message}) – using the cached build ${b}`)
    return withRuntime({ project, version, build: b, jar: join(dir, `${project}-${version}-${b}.jar`), runtime: null }, log)
  }
  const jar = join(dir, `${project}-${version}-${info.build}.jar`)
  if (!existsSync(jar)) {
    // a registered server may already have exactly this build – copy it, but only if the sha256 matches Fill
    const twin = getConfig().servers.find(s => s.type === project && serverVersion(s) === (project === 'paper' ? `${version}-${info!.build}` : version) && existsSync(jarFile(s)))
    if (twin && (await hashFile(jarFile(twin), 'sha256')) === info.sha256) {
      copyFileSync(jarFile(twin), jar)
      log(`${project} ${version} build ${info.build}: taken from ${twin.name} (sha256 verified)`)
    } else {
      log(`Downloading ${project} ${version} build ${info.build} …`)
      await downloadVerified(info.url, jar, { algo: 'sha256', value: info.sha256 })
      log('sha256 verified')
    }
  }
  return withRuntime({ project, version, build: info.build, jar, runtime: null }, log)
}

/** Paper: patched runtime (libraries, versions, cache) once per build. */
async function withRuntime (j: CachedJar, log: (m: string) => void): Promise<CachedJar> {
  if (j.project !== 'paper') return j
  const rt = join(CACHE_DIR, 'paper', `${j.version}-${j.build}`)
  if (existsSync(join(rt, 'versions', j.version))) return { ...j, runtime: rt }
  mkdirSync(rt, { recursive: true, mode: 0o700 })
  const local = join(rt, 'paper.jar')
  if (!existsSync(local)) linkOrCopy(j.jar, local)
  log(`Preparing the Paper ${j.version}-${j.build} runtime (libraries) once …`)
  // in its own scope (like the servers): the panel service has a small memory limit that Paperclip would exceed
  let r = await tryRun('systemd-run', ['--user', '--scope', '--quiet', '--collect', '--', 'java', '-Dpaperclip.patchonly=true', '-jar', 'paper.jar'], { cwd: rt, timeout: 600_000 })
  if (!r.ok && !existsSync(join(rt, 'versions', j.version))) r = await tryRun('java', ['-Dpaperclip.patchonly=true', '-jar', 'paper.jar'], { cwd: rt, timeout: 600_000 })
  if (!existsSync(join(rt, 'versions', j.version))) throw new Error(`Paperclip could not prepare the runtime: ${(r.stderr || r.stdout).slice(-300)}`)
  return { ...j, runtime: rt }
}

export function linkOrCopy (src: string, dst: string): void {
  try { linkSync(src, dst) } catch { copyFileSync(src, dst) }
}
