// Audit log: every changing action (UI, CLI, API, scheduler) is recorded with who/what/when.
import type { H3Event } from 'h3'

export interface Actor { source: 'ui' | 'cli' | 'api' | 'scheduler' | 'system' | 'ingame' | 'mcp' | 'node'; actor: string; ip?: string }

export function actorOf (event: H3Event): Actor {
  const ctx = event.context.craftdeck as { source?: Actor['source']; ip?: string } | undefined
  const ip = ctx?.ip || ''
  const source = ctx?.source || 'ui'
  const named = getHeader(event, 'x-craftdeck-actor')?.replace(/[^\w@.:\- ]/g, '').slice(0, 48)
  if (source === 'cli' || source === 'api' || source === 'ingame' || source === 'mcp' || source === 'node') return { source, actor: named || source, ip }
  return { source, actor: `ui@${ip || '?'}`, ip }
}

export function audit (who: Actor, action: string, target: string | null, details?: unknown, ok = true, message?: string): void {
  try {
    useDb().prepare('INSERT INTO audit(ts, source, actor, action, target, details, ok, message) VALUES(?,?,?,?,?,?,?,?)')
      .run(new Date().toISOString(), who.source, who.actor, action, target, details === undefined ? null : JSON.stringify(details), ok ? 1 : 0, message ?? null)
  } catch (e) {
    console.error('[craftdeck] audit failed', e)
  }
}

export interface AuditRow { id: number; ts: string; source: string; actor: string; action: string; target: string | null; details: string | null; ok: number; message: string | null }

export function listAudit (opts: { limit?: number; before?: number; q?: string }): AuditRow[] {
  const limit = Math.min(Math.max(opts.limit || 100, 1), 1000)
  const where: string[] = []
  const args: (string | number)[] = []
  if (opts.before) { where.push('id < ?'); args.push(opts.before) }
  if (opts.q) {
    where.push('(action LIKE ? OR target LIKE ? OR actor LIKE ? OR details LIKE ? OR message LIKE ?)')
    const q = `%${opts.q}%`
    args.push(q, q, q, q, q)
  }
  const sql = `SELECT * FROM audit ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ${limit}`
  return useDb().prepare(sql).all(...args) as unknown as AuditRow[]
}
