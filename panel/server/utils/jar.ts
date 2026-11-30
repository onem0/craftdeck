// Reading plugin/mod metadata from jars (Bukkit/Paper, Velocity, Fabric) and hashing files.
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, statSync } from 'node:fs'
import { unzipSync, strFromU8 } from 'fflate'
import { parse as parseYaml } from 'yaml'

export interface PluginMeta {
  id?: string // Fabric mod id
  name: string
  version: string
  description?: string
  authors?: string[]
  depend?: string[]
  softdepend?: string[]
  kind: 'bukkit' | 'paper' | 'velocity' | 'fabric' | 'unknown'
  main?: string
}

const metaCache = new Map<string, { key: string; meta: PluginMeta | null }>()

export function readPluginMeta (file: string): PluginMeta | null {
  const st = statSync(file)
  const key = `${st.size}-${st.mtimeMs}`
  const c = metaCache.get(file)
  if (c?.key === key) return c.meta
  let meta: PluginMeta | null = null
  try {
    const files = unzipSync(readFileSync(file), {
      filter: f => ['plugin.yml', 'paper-plugin.yml', 'velocity-plugin.json', 'bungee.yml', 'fabric.mod.json'].includes(f.name)
    })
    if (files['paper-plugin.yml'] || files['plugin.yml']) {
      const kind = files['paper-plugin.yml'] ? 'paper' : 'bukkit'
      const y = parseYaml(strFromU8((files['paper-plugin.yml'] || files['plugin.yml'])!)) as any
      const deps = (x: any) => (Array.isArray(x) ? x.map(String) : x && typeof x === 'object' ? Object.keys(x) : undefined)
      meta = {
        name: String(y.name),
        version: String(y.version ?? '?'),
        description: y.description ? String(y.description) : undefined,
        authors: y.authors ? y.authors.map(String) : y.author ? [String(y.author)] : undefined,
        depend: deps(y.depend) || deps(y.dependencies?.server),
        softdepend: deps(y.softdepend),
        kind,
        main: y.main
      }
    } else if (files['velocity-plugin.json']) {
      const j = JSON.parse(strFromU8(files['velocity-plugin.json']))
      meta = {
        name: String(j.name || j.id),
        version: String(j.version ?? '?'),
        description: j.description,
        authors: j.authors,
        depend: (j.dependencies || []).filter((d: any) => !d.optional).map((d: any) => d.id),
        kind: 'velocity',
        main: j.main
      }
    } else if (files['fabric.mod.json']) {
      const j = JSON.parse(strFromU8(files['fabric.mod.json']))
      const people = (x: any) => Array.isArray(x) ? x.map((a: any) => String(typeof a === 'object' ? a?.name : a)) : undefined
      meta = {
        id: String(j.id),
        name: String(j.name || j.id),
        version: String(j.version ?? '?'),
        description: j.description ? String(j.description) : undefined,
        authors: people(j.authors),
        depend: j.depends && typeof j.depends === 'object' ? Object.keys(j.depends).filter(d => !['minecraft', 'java', 'fabricloader'].includes(d)) : undefined,
        kind: 'fabric'
      }
    }
  } catch {
    meta = null
  }
  metaCache.set(file, { key, meta })
  return meta
}

const hashCache = new Map<string, { key: string; hash: string }>()

export function hashFile (file: string, algo: HashAlgo): Promise<string> {
  const st = statSync(file)
  const key = `${algo}-${st.size}-${st.mtimeMs}`
  const c = hashCache.get(file + algo)
  if (c?.key === key) return Promise.resolve(c.hash)
  return new Promise((resolve, reject) => {
    const h = createHash(algo)
    createReadStream(file).on('data', d => h.update(d)).on('error', reject).on('end', () => {
      const hash = h.digest('hex')
      hashCache.set(file + algo, { key, hash })
      resolve(hash)
    })
  })
}

export function isJarWithPluginMeta (buf: Uint8Array): PluginMeta | null {
  try {
    const files = unzipSync(buf, { filter: f => ['plugin.yml', 'paper-plugin.yml', 'velocity-plugin.json', 'fabric.mod.json'].includes(f.name) })
    if (!Object.keys(files).length) return null
    return { name: '?', version: '?', kind: 'unknown' }
  } catch {
    return null
  }
}
