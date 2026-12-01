// Server list icons of the proxy: 64×64 PNG files of at most 20 KB (the whole server list answer must stay below the
// 32767 characters a client reads). Stored in the database; the bridge settings refer to them by id (the first 32 hex
// digits of their sha256): motd.icons[].icon, motd.variants[].icon and maintenance.icon. The proxy bridge fetches the
// ones it needs through POST /sdk/icons and keeps them on disk. Icons nothing refers to are removed after a day.
import { createHash } from 'node:crypto'
import type { H3Event } from 'h3'

export const ICON_MAX_BYTES = 20 * 1024
export const ICON_SIZE = 64
const ID = /^[0-9a-f]{32}$/
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const ORPHAN_MS = 24 * 3600 * 1000

export function isIconId (id: unknown): id is string {
  return typeof id === 'string' && ID.test(id)
}

export function iconId (png: Buffer): string {
  return createHash('sha256').update(png).digest('hex').slice(0, 32)
}

/** Width and height of a PNG, or null when it is none (signature, IHDR first, IEND last). */
export function pngSize (b: Buffer): { width: number; height: number } | null {
  if (b.length < 8 + 25 + 12 || !b.subarray(0, 8).equals(PNG)) return null
  if (b.readUInt32BE(8) !== 13 || b.toString('latin1', 12, 16) !== 'IHDR') return null
  if (b.toString('latin1', b.length - 8, b.length - 4) !== 'IEND') return null
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }
}

export function checkIcon (png: Buffer): void {
  const bad = (m: string, code = 400): never => { throw createError({ statusCode: code, statusMessage: m }) }
  if (png.length > ICON_MAX_BYTES) bad(`icon too large (${Math.ceil(png.length / 1024)} KB, at most ${ICON_MAX_BYTES / 1024} KB)`, 413)
  const size = pngSize(png)
  if (!size) bad('icon: a PNG file is needed')
  if (size!.width !== ICON_SIZE || size!.height !== ICON_SIZE) bad(`icon: ${ICON_SIZE}×${ICON_SIZE} pixels needed (this one is ${size!.width}×${size!.height}) – the panel scales images when you upload them there`)
}

/** Reads a raw request body of at most max bytes. */
export async function readLimited (event: H3Event, max: number): Promise<Buffer> {
  const req = event.node.req
  if (Number(req.headers['content-length'] || 0) > max) throw createError({ statusCode: 413, statusMessage: `upload too large (at most ${Math.round(max / 1024)} KB)` })
  const chunks: Buffer[] = []
  let n = 0
  for await (const c of req) {
    n += (c as Buffer).length
    if (n > max) { req.destroy(); throw createError({ statusCode: 413, statusMessage: `upload too large (at most ${Math.round(max / 1024)} KB)` }) }
    chunks.push(c as Buffer)
  }
  return Buffer.concat(chunks)
}

function cleanName (name: unknown, fallback: string): string {
  const n = String(name ?? '').replace(/\.(png|jpe?g|gif|webp|bmp|svg)$/i, '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60)
  return n || fallback
}

/** Stores an icon (the same picture twice is stored once). */
export function addIcon (png: Buffer, name: unknown): { id: string; name: string; bytes: number; existed: boolean } {
  checkIcon(png)
  const id = iconId(png)
  const db = useDb()
  const cur = db.prepare('SELECT name FROM proxy_icons WHERE id = ?').get(id) as { name: string } | undefined
  if (cur) {
    // uploading it again counts as new (an orphan would otherwise be removed soon)
    db.prepare('UPDATE proxy_icons SET created = ? WHERE id = ?').run(new Date().toISOString(), id)
    return { id, name: cur.name, bytes: png.length, existed: true }
  }
  const n = cleanName(name, `icon-${id.slice(0, 6)}`)
  db.prepare('INSERT INTO proxy_icons(id, name, png, created) VALUES(?,?,?,?)').run(id, n, png, new Date().toISOString())
  return { id, name: n, bytes: png.length, existed: false }
}

/** Ids the stored bridge settings refer to (every scope). */
export function iconRefs (): Set<string> {
  const rows = useDb().prepare("SELECT key, value FROM module_settings WHERE module = 'bridge' AND key IN ('motd.icons', 'motd.variants', 'maintenance.icon')").all() as { key: string; value: string }[]
  const out = new Set<string>()
  for (const r of rows) {
    let v: unknown
    try { v = JSON.parse(r.value) } catch { continue }
    if (typeof v === 'string' && isIconId(v)) out.add(v)
    if (Array.isArray(v)) for (const e of v) if (e && typeof e === 'object' && isIconId((e as any).icon)) out.add((e as any).icon)
  }
  return out
}

/** Removes icons nothing refers to that are older than a day (fresh uploads wait for the settings to be saved). */
export function pruneIcons (): number {
  const refs = iconRefs()
  const before = new Date(Date.now() - ORPHAN_MS).toISOString()
  const db = useDb()
  let n = 0
  for (const r of db.prepare('SELECT id FROM proxy_icons WHERE created < ?').all(before) as { id: string }[]) {
    if (refs.has(r.id)) continue
    db.prepare('DELETE FROM proxy_icons WHERE id = ?').run(r.id)
    n++
  }
  return n
}

export function listIcons () {
  const refs = iconRefs()
  const rows = useDb().prepare('SELECT id, name, png, created FROM proxy_icons ORDER BY created').all() as { id: string; name: string; png: Uint8Array; created: string }[]
  return rows.map(r => ({ id: r.id, name: r.name, bytes: r.png.length, created: r.created, used: refs.has(r.id), data: Buffer.from(r.png).toString('base64') }))
}

/** id -> base64 PNG for the ids that exist. */
export function iconData (ids: unknown[]): Record<string, string> {
  const out: Record<string, string> = {}
  const q = useDb().prepare('SELECT png FROM proxy_icons WHERE id = ?')
  for (const id of ids.slice(0, 100)) {
    if (!isIconId(id) || out[id]) continue
    const r = q.get(id) as { png: Uint8Array } | undefined
    if (r) out[id] = Buffer.from(r.png).toString('base64')
  }
  return out
}

export function renameIcon (id: string, name: unknown): string {
  if (!isIconId(id)) throw createError({ statusCode: 400, statusMessage: 'icon id' })
  const n = cleanName(name, '')
  if (!n) throw createError({ statusCode: 400, statusMessage: 'name required' })
  if (!useDb().prepare('UPDATE proxy_icons SET name = ? WHERE id = ?').run(n, id).changes) throw createError({ statusCode: 404, statusMessage: `unknown icon ${id}` })
  return n
}

/** Deletes an icon that no stored setting refers to. */
export function deleteIcon (id: string): void {
  if (!isIconId(id)) throw createError({ statusCode: 400, statusMessage: 'icon id' })
  if (iconRefs().has(id)) throw createError({ statusCode: 409, statusMessage: 'the server list still uses this icon – remove it there and save first' })
  if (!useDb().prepare('DELETE FROM proxy_icons WHERE id = ?').run(id).changes) throw createError({ statusCode: 404, statusMessage: `unknown icon ${id}` })
}
