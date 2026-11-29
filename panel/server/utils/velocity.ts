// Velocity: velocity.toml (servers, try, motd, max players) and YAML helpers for plugin configs.
// Reading uses a real TOML parser; writing changes only the affected lines so comments stay intact.
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { parseDocument, isMap, isSeq } from 'yaml'

export interface VelocityToml {
  raw: string
  data: Record<string, any>
  get (key: string): unknown
  servers: Record<string, string>
  tryOrder: string[]
}

/** The proxy's modern forwarding secret file (velocity.toml forwarding-secret-file, default forwarding.secret). */
export function proxySecretFile (proxy: ServerEntry): string {
  let f = 'forwarding.secret'
  try {
    const t = parseToml(readFileSync(join(proxy.dir, 'velocity.toml'), 'utf8')) as Record<string, any>
    if (typeof t['forwarding-secret-file'] === 'string' && t['forwarding-secret-file']) f = t['forwarding-secret-file']
  } catch {}
  return isAbsolute(f) ? f : join(proxy.dir, f)
}

export function readVelocityToml (s: ServerEntry): VelocityToml | null {
  const f = join(s.dir, 'velocity.toml')
  if (!existsSync(f)) return null
  const raw = readFileSync(f, 'utf8')
  const data = parseToml(raw) as Record<string, any>
  const servers: Record<string, string> = {}
  for (const [k, v] of Object.entries(data.servers || {})) if (k !== 'try' && typeof v === 'string') servers[k] = v
  return { raw, data, get: (k: string) => data[k], servers, tryOrder: (data.servers?.try as string[]) || [] }
}

const NAME = /^[a-z0-9_-]{1,32}$/i
const ADDR = /^[\w.\-]+:\d{1,5}$/

function tomlString (v: string): string {
  return JSON.stringify(v) // TOML basic strings use the same escaping as JSON for our characters
}

/** Replaces the value of a top-level key (before the first [table]). */
function setTopLevel (raw: string, key: string, literal: string): string {
  const lines = raw.split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i]!)) break
    if (new RegExp(`^\\s*${key.replace(/[-]/g, '\\-')}\\s*=`).test(lines[i]!)) {
      lines[i] = `${key} = ${literal}`
      return lines.join('\n')
    }
  }
  throw createError({ statusCode: 400, statusMessage: `Key ${key} not found in velocity.toml` })
}

/** Rewrites the [servers] table (entries + try), keeps the comments in front of it. */
function setServersTable (raw: string, servers: Record<string, string>, tryOrder: string[]): string {
  const lines = raw.split('\n')
  const start = lines.findIndex(l => /^\s*\[servers\]\s*$/.test(l))
  if (start < 0) throw createError({ statusCode: 400, statusMessage: '[servers] table missing in velocity.toml' })
  let end = lines.findIndex((l, i) => i > start && /^\s*\[[^\]]+\]\s*$/.test(l))
  if (end < 0) end = lines.length
  const comments = lines.slice(start + 1, end).filter(l => /^\s*#/.test(l) && !/In what order we should try/.test(l))
  const body = [
    '[servers]',
    ...comments.slice(0, 2),
    ...Object.entries(servers).map(([k, v]) => `${k} = ${tomlString(v)}`),
    '',
    '# In what order we should try servers when a player logs in or is kicked from a server.',
    'try = [',
    ...tryOrder.map((t, i) => `    ${tomlString(t)}${i < tryOrder.length - 1 ? ',' : ''}`),
    ']',
    ''
  ]
  return [...lines.slice(0, start), ...body, ...lines.slice(end)].join('\n')
}

export interface VelocityChanges {
  motd?: string
  showMaxPlayers?: number
  servers?: Record<string, string>
  tryOrder?: string[]
}

export function writeVelocityToml (s: ServerEntry, ch: VelocityChanges): void {
  const f = join(s.dir, 'velocity.toml')
  const cur = readVelocityToml(s)
  if (!cur) throw createError({ statusCode: 404, statusMessage: 'velocity.toml not found' })
  let raw = cur.raw
  if (ch.motd !== undefined) raw = setTopLevel(raw, 'motd', tomlString(oneLine(ch.motd, 500)))
  if (ch.showMaxPlayers !== undefined) {
    const n = Math.round(Number(ch.showMaxPlayers))
    if (!(n >= 0 && n < 1_000_000)) throw createError({ statusCode: 400, statusMessage: 'Invalid max players' })
    raw = setTopLevel(raw, 'show-max-players', String(n))
  }
  if (ch.servers || ch.tryOrder) {
    const servers = ch.servers || cur.servers
    const tryOrder = ch.tryOrder || cur.tryOrder
    for (const [k, v] of Object.entries(servers)) {
      if (!NAME.test(k) || k === 'try') throw createError({ statusCode: 400, statusMessage: `Invalid server name: ${k}` })
      if (!ADDR.test(v)) throw createError({ statusCode: 400, statusMessage: `Invalid address for ${k}: ${v}` })
    }
    for (const t of tryOrder) if (!(t in servers)) throw createError({ statusCode: 400, statusMessage: `try contains unknown server ${t}` })
    raw = setServersTable(raw, servers, tryOrder)
  }
  parseToml(raw) // validate before writing
  writeServerFile(s, f, raw)
}

// ---------------------------------------------------------------- YAML files (comments preserved)

export function readYamlFile (file: string): { doc: ReturnType<typeof parseDocument>; data: any } {
  if (!existsSync(file)) throw createError({ statusCode: 404, statusMessage: `${file} not found` })
  const doc = parseDocument(readFileSync(file, 'utf8'))
  if (doc.errors.length) throw createError({ statusCode: 422, statusMessage: 'YAML error: ' + doc.errors[0]!.message })
  return { doc, data: doc.toJS() }
}

/** Sets values at dotted paths ("motd.line1") in a YAML document, keeping comments; null deletes. */
export function setYamlPaths (doc: ReturnType<typeof parseDocument>, changes: Record<string, unknown>): void {
  for (const [path, value] of Object.entries(changes)) {
    const keys = path.split('.')
    if (value === null) doc.deleteIn(keys)
    else if (doc.hasIn(keys)) {
      const node = doc.getIn(keys, true) as any
      if (node && typeof node === 'object' && 'value' in node && !isMap(node) && !isSeq(node) && !Array.isArray(value) && typeof value !== 'object') node.value = value
      else doc.setIn(keys, doc.createNode(value))
    } else doc.setIn(keys, doc.createNode(value))
  }
}

export function writeYamlFile (s: ServerEntry, file: string, changes: Record<string, unknown>): void {
  const { doc } = readYamlFile(file)
  setYamlPaths(doc, changes)
  const text = doc.toString({ lineWidth: 0 })
  parseDocument(text) // sanity
  writeServerFile(s, file, text)
}
