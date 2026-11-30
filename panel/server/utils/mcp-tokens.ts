// MCP tokens (docs/mcp.md): each one has a name, its own permissions and optionally an expiry. Only the sha256 hash
// of a token is stored; the token itself is shown once when it is created or regenerated.
import { createHash, randomBytes } from 'node:crypto'

export interface McpToken {
  id: string
  name: string
  prefix: string // start of the token, to recognise it in the panel ("cdm_AbCd1234…")
  enabled: boolean
  permissions: McpPermissions
  expires: string | null
  created: string
  updated: string
  lastUsed: string | null
  lastIp: string | null
}

interface Row { id: string; name: string; hash: string; prefix: string; enabled: number; permissions: string; expires: string | null; created: string; updated: string; last_used: string | null; last_ip: string | null }

const NAME = /^[A-Za-z0-9][A-Za-z0-9 _.@-]{0,39}$/

function hashOf (secret: string): string {
  return createHash('sha256').update(secret).digest('hex')
}

function newSecret (): string {
  return 'cdm_' + randomBytes(32).toString('base64url')
}

function rowToToken (r: Row): McpToken {
  let permissions: McpPermissions = {}
  try { permissions = JSON.parse(r.permissions) } catch {}
  return { id: r.id, name: r.name, prefix: r.prefix, enabled: !!r.enabled, permissions, expires: r.expires, created: r.created, updated: r.updated, lastUsed: r.last_used, lastIp: r.last_ip }
}

export function isExpired (t: Pick<McpToken, 'expires'>, now = Date.now()): boolean {
  return !!t.expires && new Date(t.expires).getTime() <= now
}

export function listMcpTokens (): McpToken[] {
  return (useDb().prepare('SELECT * FROM mcp_tokens ORDER BY created').all() as unknown as Row[]).map(rowToToken)
}

export function getMcpToken (id: string): McpToken {
  const r = useDb().prepare('SELECT * FROM mcp_tokens WHERE id = ?').get(id) as Row | undefined
  if (!r) throw createError({ statusCode: 404, statusMessage: `Unknown MCP token: ${id}` })
  return rowToToken(r)
}

function checkName (name: unknown, exceptId?: string): string {
  const n = typeof name === 'string' ? name.trim() : ''
  if (!NAME.test(n)) throw createError({ statusCode: 400, statusMessage: 'name: 1–40 characters (letters, digits, space, _ . @ -), letter or digit first' })
  const clash = (useDb().prepare('SELECT id FROM mcp_tokens WHERE lower(name) = lower(?)').all(n) as { id: string }[]).some(r => r.id !== exceptId)
  if (clash) throw createError({ statusCode: 409, statusMessage: `A token named "${n}" exists already` })
  return n
}

function checkExpires (v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null
  const d = new Date(String(v))
  if (isNaN(d.getTime())) throw createError({ statusCode: 400, statusMessage: 'expires: a date (ISO 8601) or null' })
  return d.toISOString()
}

export interface McpTokenInput { name?: unknown; permissions?: unknown; expires?: unknown; enabled?: unknown }

export function createMcpToken (input: McpTokenInput): { token: McpToken; secret: string } {
  const name = checkName(input.name)
  const permissions = normalizePermissions(input.permissions ?? {})
  const expires = checkExpires(input.expires)
  const secret = newSecret()
  const id = 'mt_' + randomBytes(6).toString('hex')
  const now = new Date().toISOString()
  useDb().prepare('INSERT INTO mcp_tokens(id, name, hash, prefix, enabled, permissions, expires, created, updated) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(id, name, hashOf(secret), secret.slice(0, 12), input.enabled === false ? 0 : 1, JSON.stringify(permissions), expires, now, now)
  return { token: getMcpToken(id), secret }
}

export function updateMcpToken (id: string, input: McpTokenInput): McpToken {
  const cur = getMcpToken(id)
  const name = input.name !== undefined ? checkName(input.name, id) : cur.name
  const permissions = input.permissions !== undefined ? normalizePermissions(input.permissions) : cur.permissions
  const expires = input.expires !== undefined ? checkExpires(input.expires) : cur.expires
  const enabled = input.enabled !== undefined ? !!input.enabled : cur.enabled
  useDb().prepare('UPDATE mcp_tokens SET name=?, permissions=?, expires=?, enabled=?, updated=? WHERE id=?')
    .run(name, JSON.stringify(permissions), expires, enabled ? 1 : 0, new Date().toISOString(), id)
  return getMcpToken(id)
}

/** A new secret for the same token (same permissions); the old one stops working at once. */
export function regenerateMcpToken (id: string): { token: McpToken; secret: string } {
  getMcpToken(id)
  const secret = newSecret()
  useDb().prepare('UPDATE mcp_tokens SET hash=?, prefix=?, updated=? WHERE id=?').run(hashOf(secret), secret.slice(0, 12), new Date().toISOString(), id)
  return { token: getMcpToken(id), secret }
}

export function deleteMcpToken (id: string): McpToken {
  const t = getMcpToken(id)
  useDb().prepare('DELETE FROM mcp_tokens WHERE id = ?').run(id)
  return t
}

const lastTouch = new Map<string, number>()

/** The enabled, not expired token for a bearer value – or null. Remembers when and from where it was last used. */
export function authenticateMcp (secret: string, ip: string): McpToken | null {
  if (!/^cdm_[\w-]{20,100}$/.test(secret)) return null
  const r = useDb().prepare('SELECT * FROM mcp_tokens WHERE hash = ?').get(hashOf(secret)) as Row | undefined
  if (!r) return null
  const t = rowToToken(r)
  if (!t.enabled || isExpired(t)) return null
  const now = Date.now()
  if (now - (lastTouch.get(t.id) || 0) > 60_000 || t.lastIp !== ip) {
    lastTouch.set(t.id, now)
    const iso = new Date(now).toISOString()
    useDb().prepare('UPDATE mcp_tokens SET last_used=?, last_ip=? WHERE id=?').run(iso, ip, t.id)
    t.lastUsed = iso
    t.lastIp = ip
  }
  return t
}
