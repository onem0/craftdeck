// Where server jars come from, per software: the versions, the build to use and the hash a download must match.
//   Paper, Folia, Velocity  PaperMC Fill API v3 (sha256)          see fill.ts
//   Purpur                  api.purpurmc.org v2 (md5 – the only hash Purpur publishes)
//   Vanilla                 Mojang piston-meta version manifest (sha1)
//   Fabric                  Fabric meta (loader/installer versions) + the installer from maven.fabricmc.net (sha256);
//                           the vanilla server jar underneath comes from Mojang (sha1), see cloud-jars.ts

export type HashAlgo = 'sha256' | 'sha512' | 'sha1' | 'md5'

export interface ResolvedBuild {
  build: string // Fill/Purpur build number, vanilla: first 8 hex digits of the jar's sha1
  url: string
  hash: { algo: HashAlgo; value: string }
  size?: number
}

const PURPUR = 'https://api.purpurmc.org/v2/purpur'
const MOJANG_MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'
const FABRIC_META = 'https://meta.fabricmc.net/v2'

const cache = new Map<string, { t: number; v: any }>()
async function cached<T> (key: string, ms: number, fn: () => Promise<T>): Promise<T> {
  const c = cache.get(key)
  if (c && Date.now() - c.t < ms) return c.v as T
  const v = await fn()
  cache.set(key, { t: Date.now(), v })
  return v
}

export function checkVersion (version: string): string {
  if (!/^[\w.\-]{1,32}$/.test(String(version))) throw createError({ statusCode: 400, statusMessage: 'Invalid version' })
  return version
}

function fillProject (type: ServerType): FillProject | null {
  return type === 'paper' || type === 'folia' || type === 'velocity' ? type : null
}

// ---------------------------------------------------------------- versions

/** Versions of a software, newest first (Fabric/Vanilla: releases only; Fill/Purpur: pre-releases after the releases). */
export async function softwareVersions (type: ServerType): Promise<string[]> {
  const fill = fillProject(type)
  if (fill) return releasesFirst((await fillVersions(fill)).flatMap(g => g.versions).filter(v => /^\d/.test(v)))
  if (type === 'purpur') return releasesFirst([...(await purpurProject()).versions].reverse())
  if (type === 'vanilla') return (await mojangManifest()).versions.filter(v => v.type === 'release').map(v => v.id)
  if (type === 'fabric') {
    const games = await cached('fabric-games', 3600_000, () => getJson<{ version: string; stable: boolean }[]>(`${FABRIC_META}/versions/game`))
    return games.filter(g => g.stable).map(g => g.version)
  }
  return []
}

/** "4.3.2-SNAPSHOT", "26.3-rc-3", "1.21.11-pre5" are not releases – keep the order, releases first. */
function releasesFirst (versions: string[]): string[] {
  const pre = (v: string) => /-(snapshot|rc|pre|beta|alpha)/i.test(v)
  return [...versions.filter(v => !pre(v)), ...versions.filter(pre)]
}

// ---------------------------------------------------------------- builds

/** The build to download: the pinned one, otherwise the newest stable build. Not for Fabric (see fabricVersions). */
export async function resolveBuild (type: ServerType, version: string, build?: number | string): Promise<ResolvedBuild> {
  checkVersion(version)
  const fill = fillProject(type)
  if (fill) {
    const builds = await fillBuilds(fill, version)
    const b = build ? builds.find(x => String(x.id) === String(build)) : (builds.filter(x => x.channel === 'STABLE').sort((a, c) => c.id - a.id)[0] || [...builds].sort((a, c) => c.id - a.id)[0])
    if (!b) throw new Error(`No ${software(type).label} build ${build ?? '(latest)'} for ${version}`)
    const d = b.downloads['server:default']
    if (!d) throw new Error('Build has no server download')
    return { build: String(b.id), url: d.url, hash: { algo: 'sha256', value: d.checksums.sha256 }, size: d.size }
  }
  if (type === 'purpur') {
    const b = await purpurBuild(version, build ? String(build) : 'latest')
    return { build: b.build, url: `${PURPUR}/${version}/${b.build}/download`, hash: { algo: 'md5', value: b.md5 } }
  }
  if (type === 'vanilla') {
    const d = await vanillaDownload(version)
    return { build: d.sha1.slice(0, 8), url: d.url, hash: { algo: 'sha1', value: d.sha1 }, size: d.size }
  }
  throw new Error(`${software(type).label} jars are not downloaded directly`)
}

/** Build numbers of a version for the update check (newest first) and, where the API has it, their hash. */
export async function buildList (type: ServerType, version: string): Promise<{ id: number; channel: string; time: string | null; hash: { algo: HashAlgo; value: string } | null }[]> {
  const fill = fillProject(type)
  if (fill) {
    return (await fillBuilds(fill, version)).map(b => ({ id: b.id, channel: b.channel, time: b.time, hash: b.downloads['server:default'] ? { algo: 'sha256' as const, value: b.downloads['server:default'].checksums.sha256 } : null })).sort((a, b) => b.id - a.id)
  }
  if (type === 'purpur') {
    const v = await cached(`purpur-v-${version}`, 600_000, () => getJson<{ builds: { latest: string; all: string[] } }>(`${PURPUR}/${checkVersion(version)}`))
    return v.builds.all.map(Number).filter(Number.isFinite).sort((a, b) => b - a).map(id => ({ id, channel: 'STABLE', time: null, hash: null }))
  }
  return []
}

// ---------------------------------------------------------------- Purpur

async function purpurProject (): Promise<{ versions: string[] }> {
  return cached('purpur', 3600_000, () => getJson<{ versions: string[] }>(PURPUR))
}

export async function purpurBuild (version: string, build: string): Promise<{ build: string; md5: string; timestamp: number | null }> {
  if (!/^(latest|\d{1,7})$/.test(build)) throw createError({ statusCode: 400, statusMessage: 'Invalid build' })
  const b = await cached(`purpur-b-${version}-${build}`, build === 'latest' ? 600_000 : 86400_000, () => getJson<{ build: string; result: string; md5?: string; timestamp?: number }>(`${PURPUR}/${checkVersion(version)}/${build}`))
  if (b.result !== 'SUCCESS' || !b.md5 || !/^\d+$/.test(String(b.build))) throw new Error(`Purpur ${version} build ${b.build ?? build} is not a successful build`)
  return { build: String(b.build), md5: b.md5, timestamp: b.timestamp ?? null }
}

// ---------------------------------------------------------------- Mojang (vanilla)

interface MojangManifest { latest: { release: string }; versions: { id: string; type: string; url: string; sha1: string }[] }

async function mojangManifest (): Promise<MojangManifest> {
  return cached('mojang', 3600_000, () => getJson<MojangManifest>(MOJANG_MANIFEST))
}

/** The vanilla server jar of a release (URL + sha1 from the version's own manifest). */
export async function vanillaDownload (version: string): Promise<{ url: string; sha1: string; size: number; java: number | null }> {
  checkVersion(version)
  const m = await mojangManifest()
  const v = m.versions.find(x => x.id === version)
  if (!v) throw new Error(`Minecraft ${version} is not in Mojang's version manifest`)
  if (new URL(v.url).host !== 'piston-meta.mojang.com') throw new Error('Unexpected manifest host')
  const j = await cached(`mojang-${version}`, 86400_000, () => getJson<{ downloads?: { server?: { url: string; sha1: string; size: number } }; javaVersion?: { majorVersion: number } }>(v.url))
  const s = j.downloads?.server
  if (!s) throw new Error(`Minecraft ${version} has no server download`)
  return { url: s.url, sha1: s.sha1, size: s.size, java: j.javaVersion?.majorVersion ?? null }
}

// ---------------------------------------------------------------- Fabric

/** Newest stable Fabric loader for a game version and the newest stable installer (with its sha256 from the maven). */
export async function fabricVersions (game: string): Promise<{ loader: string; installer: { version: string; url: string; sha256: string } }> {
  checkVersion(game)
  const loaders = await cached(`fabric-l-${game}`, 3600_000, () => getJson<{ loader: { version: string; stable: boolean } }[]>(`${FABRIC_META}/versions/loader/${game}`))
  const loader = (loaders.find(l => l.loader.stable) || loaders[0])?.loader.version
  if (!loader) throw new Error(`Fabric does not support Minecraft ${game} (yet)`)
  const installers = await cached('fabric-i', 3600_000, () => getJson<{ version: string; url: string; stable: boolean }[]>(`${FABRIC_META}/versions/installer`))
  const inst = installers.find(i => i.stable) || installers[0]
  if (!inst || !/^[\w.\-]+$/.test(inst.version)) throw new Error('No Fabric installer found')
  const url = `https://maven.fabricmc.net/net/fabricmc/fabric-installer/${inst.version}/fabric-installer-${inst.version}.jar`
  const sha256 = await cached(`fabric-i-${inst.version}`, 86400_000, async () => {
    const r = await fetch(url + '.sha256', { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(20000) })
    const t = r.ok ? (await r.text()).trim().split(/\s+/)[0] || '' : ''
    if (!/^[0-9a-f]{64}$/i.test(t)) throw new Error(`No sha256 for the Fabric installer ${inst.version}`)
    return t
  })
  return { loader, installer: { version: inst.version, url, sha256 } }
}
