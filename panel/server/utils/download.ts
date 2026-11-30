// Downloads with a neutral User-Agent and mandatory hash verification (PaperMC Fill / Fabric installer: sha256,
// Modrinth: sha512, Mojang: sha1, Purpur: md5 – each source's own published hash).
import { createHash } from 'node:crypto'
import { mkdirSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { dirname } from 'node:path'

export const USER_AGENT = `craftdeck/${PANEL_VERSION}`

/** The only hosts jars are downloaded from. */
const DOWNLOAD_HOSTS = ['fill-data.papermc.io', 'fill.papermc.io', 'cdn.modrinth.com', 'api.modrinth.com', 'api.purpurmc.org', 'piston-data.mojang.com', 'launcher.mojang.com', 'maven.fabricmc.net']

export async function getJson<T = any> (url: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(url, { ...init, headers: { 'user-agent': USER_AGENT, accept: 'application/json', ...(init.headers || {}) }, signal: AbortSignal.timeout(20000) })
  if (!r.ok) throw createError({ statusCode: 502, statusMessage: `${new URL(url).host}: HTTP ${r.status}` })
  return r.json() as Promise<T>
}

/** Downloads url to target; the file only appears under its final name if the hash matches. */
export async function downloadVerified (url: string, target: string, hash: { algo: HashAlgo; value: string }, maxBytes = 300 * 1024 * 1024): Promise<{ bytes: number; hash: string }> {
  const host = new URL(url).host
  if (!DOWNLOAD_HOSTS.includes(host)) {
    throw createError({ statusCode: 400, statusMessage: `Downloads from ${host} are not allowed` })
  }
  const r = await fetch(url, { headers: { 'user-agent': USER_AGENT }, signal: AbortSignal.timeout(300000) })
  if (!r.ok || !r.body) throw createError({ statusCode: 502, statusMessage: `Download failed: HTTP ${r.status}` })
  const h = createHash(hash.algo)
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of r.body as any as AsyncIterable<Uint8Array>) {
    bytes += chunk.length
    if (bytes > maxBytes) throw createError({ statusCode: 413, statusMessage: 'Download too large' })
    h.update(chunk)
    chunks.push(Buffer.from(chunk))
  }
  const got = h.digest('hex')
  if (got.toLowerCase() !== hash.value.toLowerCase()) {
    throw createError({ statusCode: 502, statusMessage: `${hash.algo} mismatch – download rejected` })
  }
  mkdirSync(dirname(target), { recursive: true })
  const part = target + '.part'
  writeFileSync(part, Buffer.concat(chunks))
  if (existsSync(target)) rmSync(target)
  renameSync(part, target)
  return { bytes, hash: got }
}
