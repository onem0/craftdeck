// Shared server jars for services: ~/.craftdeck/cache/jars/<type>-<version>-<build>.jar (hash-verified, see
// sources.ts), plus a runtime folder that every service of that build links to, so a new service starts in seconds:
//   Paperclip (Paper, Purpur, Folia)  ~/.craftdeck/cache/<type>/<version>-<build>/ with libraries/versions/cache
//                                     that Paperclip extracts once
//   Fabric                            ~/.craftdeck/cache/fabric/<version>-<loader>/ with fabric-server-launch.jar,
//                                     the vanilla server.jar and libraries/ (written once by the Fabric installer)
import { existsSync, linkSync, copyFileSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const locks = new Map<string, Promise<CachedJar>>()

export interface CachedJar { project: ServerType; version: string; build: string; jar: string; runtime: string | null }

/** Newest jar already in the cache for type/version (no network) – used when the download API is not reachable. */
function cachedLatest (project: ServerType, version: string): string | null {
  const dir = join(CACHE_DIR, 'jars')
  if (!existsSync(dir)) return null
  const prefix = `${project}-${version}-`
  const files = readdirSync(dir).filter(f => f.startsWith(prefix) && f.endsWith('.jar') && /^[\w.]+$/.test(f.slice(prefix.length, -4)))
  const newest = files.sort((a, b) => statSync(join(dir, b)).mtimeMs - statSync(join(dir, a)).mtimeMs)[0]
  return newest ? newest.slice(prefix.length, -4) : null
}

export function ensureJar (project: ServerType, version: string, build: number | undefined, job: Job | null): Promise<CachedJar> {
  const key = `${project}-${version}-${build ?? 'latest'}`
  const running = locks.get(key)
  if (running) return running
  const p = (project === 'fabric' ? ensureFabric(version, job) : doEnsure(project, version, build, job)).finally(() => locks.delete(key))
  locks.set(key, p)
  return p
}

async function doEnsure (project: ServerType, version: string, pinned: number | undefined, job: Job | null): Promise<CachedJar> {
  const log = (m: string) => { if (job) jobLog(job, m) }
  const label = software(project).label
  const dir = join(CACHE_DIR, 'jars')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  let info: ResolvedBuild | null = null
  try {
    info = await resolveBuild(project, version, pinned)
  } catch (e: any) {
    const b = pinned !== undefined ? String(pinned) : cachedLatest(project, version)
    if (!b || !existsSync(join(dir, `${project}-${version}-${b}.jar`))) throw e
    log(`${label} download API not reachable (${e.message}) – using the cached build ${b}`)
    return withRuntime({ project, version, build: b, jar: join(dir, `${project}-${version}-${b}.jar`), runtime: null }, log)
  }
  const jar = join(dir, `${project}-${version}-${info.build}.jar`)
  if (!existsSync(jar)) {
    // a registered server may already have exactly this build – copy it, but only if the hash matches the API's
    const sw = software(project)
    const twin = getConfig().servers.find(s => s.type === project && serverVersion(s) === (sw.paperclip ? `${version}-${info!.build}` : version) && existsSync(jarFile(s)))
    if (twin && (await hashFile(jarFile(twin), info.hash.algo)) === info.hash.value.toLowerCase()) {
      copyFileSync(jarFile(twin), jar)
      log(`${label} ${version} build ${info.build}: taken from ${twin.name} (${info.hash.algo} verified)`)
    } else {
      log(`Downloading ${label} ${version}${software(project).builds ? ` build ${info.build}` : ''} …`)
      await downloadVerified(info.url, jar, info.hash)
      log(`${info.hash.algo} verified`)
    }
  }
  return withRuntime({ project, version, build: info.build, jar, runtime: null }, log)
}

/** Runs java in its own scope (like the servers): the panel service has a small memory limit that Paperclip or the Fabric installer would exceed. */
async function runJava (args: string[], cwd: string, done: () => boolean) {
  let r = await tryRun('systemd-run', ['--user', '--scope', '--quiet', '--collect', '--', 'java', ...args], { cwd, timeout: 600_000 })
  if (!r.ok && !done()) r = await tryRun('java', args, { cwd, timeout: 600_000 })
  return r
}

/** Paperclip (Paper, Purpur, Folia): patched runtime (libraries, versions, cache) once per build. */
async function withRuntime (j: CachedJar, log: (m: string) => void): Promise<CachedJar> {
  const sw = software(j.project)
  if (!sw.paperclip) return j
  const rt = join(CACHE_DIR, j.project, `${j.version}-${j.build}`)
  const done = () => existsSync(join(rt, 'versions', j.version))
  if (done()) return { ...j, runtime: rt }
  mkdirSync(rt, { recursive: true, mode: 0o700 })
  const local = join(rt, sw.jar)
  if (!existsSync(local)) linkOrCopy(j.jar, local)
  log(`Preparing the ${sw.label} ${j.version}-${j.build} runtime (libraries) once …`)
  const r = await runJava(['-Dpaperclip.patchonly=true', '-jar', sw.jar], rt, done)
  if (!done()) throw new Error(`Paperclip could not prepare the runtime: ${(r.stderr || r.stdout).slice(-300)}`)
  return { ...j, runtime: rt }
}

/**
 * Fabric: the vanilla server jar (Mojang, sha1) and the Fabric installer (maven.fabricmc.net, sha256) are downloaded
 * into the cache; the installer then writes fabric-server-launch.jar and libraries/ for the newest stable loader once.
 */
async function ensureFabric (version: string, job: Job | null): Promise<CachedJar> {
  const log = (m: string) => { if (job) jobLog(job, m) }
  let loader: string
  let installer: { version: string; url: string; sha256: string } | null = null
  try {
    const v = await fabricVersions(version)
    loader = v.loader
    installer = v.installer
  } catch (e: any) {
    // offline: the newest runtime already prepared for this game version
    const base = join(CACHE_DIR, 'fabric')
    const have = existsSync(base) ? readdirSync(base).filter(d => d.startsWith(version + '-') && existsSync(join(base, d, 'fabric-server-launch.jar'))).sort() : []
    if (!have.length) throw e
    loader = have.pop()!.slice(version.length + 1)
    log(`Fabric meta not reachable (${e.message}) – using the cached loader ${loader}`)
  }
  const rt = join(CACHE_DIR, 'fabric', `${version}-${loader}`)
  const launch = join(rt, 'fabric-server-launch.jar')
  const result: CachedJar = { project: 'fabric', version, build: loader, jar: launch, runtime: rt }
  if (existsSync(launch) && existsSync(join(rt, 'server.jar'))) return result
  mkdirSync(rt, { recursive: true, mode: 0o700 })
  // the Minecraft server underneath: the vanilla jar from the cache (sha1 verified)
  const vanilla = await ensureJar('vanilla', version, undefined, job)
  if (!existsSync(join(rt, 'server.jar'))) linkOrCopy(vanilla.jar, join(rt, 'server.jar'))
  const inst = join(CACHE_DIR, 'jars', `fabric-installer-${installer!.version}.jar`)
  if (!existsSync(inst)) {
    log(`Downloading the Fabric installer ${installer!.version} …`)
    await downloadVerified(installer!.url, inst, { algo: 'sha256', value: installer!.sha256 })
    log('sha256 verified')
  }
  log(`Installing Fabric loader ${loader} for ${version} once …`)
  const r = await runJava(['-jar', inst, 'server', '-dir', rt, '-mcversion', version, '-loader', loader], rt, () => existsSync(launch))
  if (!existsSync(launch)) throw new Error(`The Fabric installer failed: ${(r.stderr || r.stdout).slice(-300)}`)
  return result
}

export function linkOrCopy (src: string, dst: string): void {
  try { linkSync(src, dst) } catch { copyFileSync(src, dst) }
}
