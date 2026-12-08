// Node side of the craftdeck SDK: services connect with a per-service token (.craftdeck/service.json in their
// folder), open an event stream and report modules (settings schema, actions, status), players and events.
// The node keeps the network view (services, groups, players), module settings per scope, the key-value store,
// and pushes changes to the services.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { H3Event } from 'h3'

// ---------------------------------------------------------------- service tokens

function hash (t: string): string {
  return createHash('sha256').update(t).digest('hex')
}

/** A new SDK token for a service (only its hash is stored); the token goes into the service's service.json. */
export function issueServiceToken (s: ServerEntry): string {
  const token = randomBytes(32).toString('base64url')
  useDb().prepare('INSERT INTO service_tokens(service, hash, created) VALUES(?,?,?) ON CONFLICT(service) DO UPDATE SET hash = excluded.hash, created = excluded.created')
    .run(s.id, hash(token), new Date().toISOString())
  return token
}

/** .craftdeck/service.json (mode 600): identity, SDK address and token of a service – read by the bridge plugin. */
export function writeServiceJson (s: ServerEntry, token: string, api: string): void {
  const task = s.task ? cloud().tasks.find(t => t.name === s.task) : undefined
  const dir = join(s.dir, '.craftdeck')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try { chmodSync(dir, 0o700) } catch {}
  writeFileSync(join(dir, 'service.json'), JSON.stringify({
    api,
    service: s.id,
    task: s.task || '',
    groups: task?.groups || (s.group ? [s.group] : []),
    node: s.node || 'local',
    token
  }, null, 2) + '\n', { mode: 0o600 })
  chmodSync(join(dir, 'service.json'), 0o600)
}

/** Writes .craftdeck/service.json (mode 600) into a service folder on this machine with a new token. */
export function provisionService (s: ServerEntry): void {
  if (isRemote(s) || !existsSync(s.dir)) return // remote services get their token with the start (agent)
  writeServiceJson(s, issueServiceToken(s), `http://127.0.0.1:${getConfig().panel.port}`)
}

export function revokeService (id: string): void {
  useDb().prepare('DELETE FROM service_tokens WHERE service = ?').run(id)
}

/** Service id for a bearer token, or null. */
export function serviceForToken (token: string): string | null {
  const h = hash(token)
  const rows = useDb().prepare('SELECT service, hash FROM service_tokens').all() as { service: string; hash: string }[]
  for (const r of rows) {
    const a = Buffer.from(r.hash), b = Buffer.from(h)
    if (a.length === b.length && timingSafeEqual(a, b)) return r.service
  }
  return null
}

export function sdkService (event: H3Event): ServerEntry {
  const id = event.context.craftdeckService as string | undefined
  if (!id) throw createError({ statusCode: 401, statusMessage: 'service token required' })
  const s = getConfig().servers.find(x => x.id === id)
  if (!s) throw createError({ statusCode: 404, statusMessage: `service ${id} is not registered` })
  return s
}

// ---------------------------------------------------------------- streams

interface Conn { id: string; service: string; send: (event: string, data: unknown) => void; close: () => void; channels: Set<string> }
const conns = new Map<string, Conn>() // connection id -> conn
const lastSeen = new Map<string, number>() // service -> time of the last request

export function touch (service: string): void {
  lastSeen.set(service, Date.now())
}

export function connectedServices (): Set<string> {
  return new Set([...conns.values()].map(c => c.service))
}

export function openStream (event: H3Event, service: string) {
  const stream = createEventStream(event)
  const id = randomUUID()
  const conn: Conn = {
    id, service, channels: new Set(),
    send: (ev, data) => { stream.push({ event: ev, data: JSON.stringify(data) }).catch(() => {}) },
    close: () => { stream.close().catch(() => {}) }
  }
  conns.set(id, conn)
  conn.send('network', networkSnapshot())
  const ping = setInterval(() => conn.send('ping', { t: Date.now() }), 20_000)
  emit('service.connected', { service })
  stream.onClosed(() => {
    clearInterval(ping)
    conns.delete(id)
    if (![...conns.values()].some(c => c.service === service)) emit('service.disconnected', { service })
  })
  return stream.send()
}

function sendTo (service: string, ev: string, data: unknown): number {
  let n = 0
  for (const c of conns.values()) if (c.service === service) { c.send(ev, data); n++ }
  return n
}

function broadcast (ev: string, data: unknown, filter?: (c: Conn) => boolean): void {
  for (const c of conns.values()) if (!filter || filter(c)) c.send(ev, data)
}

// ---------------------------------------------------------------- events (also for panel/CLI: GET /events)

export interface NetEvent { type: string; time: number; data: Record<string, unknown> }
const recent: NetEvent[] = []
const panelListeners = new Set<(e: NetEvent) => void>()

export function emit (type: string, data: Record<string, unknown>): void {
  const e: NetEvent = { type, time: Date.now(), data }
  recent.push(e)
  if (recent.length > 500) recent.shift()
  broadcast('event', e)
  for (const l of panelListeners) { try { l(e) } catch {} }
}

export function recentEvents (since = 0): NetEvent[] {
  return recent.filter(e => e.time > since)
}

export function onPanelEvent (l: (e: NetEvent) => void): () => void {
  panelListeners.add(l)
  return () => panelListeners.delete(l)
}

// ---------------------------------------------------------------- players (reported by proxy bridges)

interface NetPlayer { uuid: string; name: string; service: string; proxy: string; since: number }
const players = new Map<string, NetPlayer>()

export function playerEvent (proxy: string, type: string, d: Record<string, unknown>): void {
  const uuid = String(d.uuid || '')
  if (!/^[0-9a-f-]{36}$/.test(uuid)) return
  const name = String(d.name || '').slice(0, 32)
  if (type === 'player.join') players.set(uuid, { uuid, name, service: '', proxy, since: Date.now() })
  else if (type === 'player.switch') {
    const p = players.get(uuid) || { uuid, name, service: '', proxy, since: Date.now() }
    p.service = String(d.to || '').slice(0, 48)
    players.set(uuid, p)
  } else if (type === 'player.quit') players.delete(uuid)
  emit(type, { ...d, proxy })
  networkChanged()
}

/** The proxy's full player list (status push) – corrects missed events. */
export function syncPlayers (proxy: string, list: { uuid: string; name: string; service?: string }[]): void {
  const seen = new Set<string>()
  for (const p of list) {
    if (!/^[0-9a-f-]{36}$/.test(String(p.uuid))) continue
    seen.add(p.uuid)
    const cur = players.get(p.uuid)
    players.set(p.uuid, { uuid: p.uuid, name: String(p.name).slice(0, 32), service: String(p.service || ''), proxy, since: cur?.since || Date.now() })
  }
  for (const [u, p] of players) if (p.proxy === proxy && !seen.has(u)) players.delete(u)
}

export function networkPlayers (): NetPlayer[] {
  return [...players.values()]
}

// ---------------------------------------------------------------- status (pushed by every service)

interface ServiceStatus { time: number; server: Record<string, any>; modules: Record<string, { values: Record<string, unknown>; tables: unknown[] }>; placeholders: Record<string, string> }
const statuses = new Map<string, ServiceStatus>()
const PLACEHOLDER = /^[a-z0-9_]{1,48}$/

export function setStatus (service: string, st: { server?: any; modules?: any; placeholders?: any }): void {
  if (JSON.stringify(st || {}).length > 1024 * 1024) throw createError({ statusCode: 413, statusMessage: 'status too large' })
  const mods: ServiceStatus['modules'] = {}
  for (const [id, v] of Object.entries(st.modules || {})) if (moduleRunsOn(id).includes(service)) mods[id] = v as any
  const ph: Record<string, string> = {}
  if (st.placeholders && typeof st.placeholders === 'object') {
    for (const [k, v] of Object.entries(st.placeholders).slice(0, 100)) if (PLACEHOLDER.test(k)) ph[k] = String(v ?? '').slice(0, 256)
  }
  statuses.set(service, { time: Date.now(), server: st.server || {}, modules: mods, placeholders: ph })
  // only a proxy reports the players of the network
  const isProxy = getConfig().servers.find(x => x.id === service)?.type === 'velocity'
  if (isProxy && st.server?.proxy && Array.isArray(st.server.players)) syncPlayers(service, st.server.players)
}

export function serviceStatus (service: string): ServiceStatus | null {
  const s = statuses.get(service)
  return s && Date.now() - s.time < 30_000 ? s : null
}

export function playersOnService (service: string): number {
  let n = 0
  for (const p of players.values()) if (p.service === service) n++
  if (n) return n
  const st = serviceStatus(service)
  return Array.isArray(st?.server?.players) && !st!.server.proxy ? st!.server.players.length : 0
}

// ---------------------------------------------------------------- network snapshot

let lastNetwork = ''

export function networkSnapshot () {
  const c = getConfig()
  const nodes = new Map(c.cloud.nodes.map(n => [n.id, n]))
  const services = c.servers.filter(s => s.task).map((s) => {
    const task = c.cloud.tasks.find(t => t.name === s.task)
    const st = serviceStatus(s.id)
    return {
      name: s.id, task: s.task, groups: task?.groups || (s.group ? [s.group] : []), node: s.node || 'local',
      host: nodes.get(s.node || 'local')?.address || '127.0.0.1', port: s.port, type: s.type, proxied: behindProxy(s.type), dynamic: !!s.dynamic,
      state: serviceState(s), players: playersOnService(s.id), maxPlayers: Number(st?.server?.maxPlayers || task?.maxPlayers || 0),
      maintenance: c.cloud.maintenance || !!task?.maintenance || (task?.groups || []).some(g => c.cloud.groups.find(x => x.name === g)?.maintenance)
    }
  })
  const groups = c.cloud.groups.map(g => {
    const mine = services.filter(s => s.groups.includes(g.name))
    return { name: g.name, fallback: g.fallback, services: mine.length, running: mine.filter(s => s.state === 'running').length, players: mine.reduce((n, s) => n + s.players, 0), maintenance: c.cloud.maintenance || g.maintenance }
  })
  return { maintenance: c.cloud.maintenance, services, groups, players: networkPlayers(), placeholders: networkPlaceholders() }
}

/** Placeholders reported by the services (for the proxy's server list and tab list); connected services only. */
export function networkPlaceholders (): Record<string, string> {
  const out: Record<string, string> = {}
  const online = connectedServices()
  for (const [svc, st] of [...statuses.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (!online.has(svc) || Date.now() - st.time > 30_000) continue
    Object.assign(out, st.placeholders)
  }
  return out
}

/** Asks a service's bridge to do something only it can do (e.g. "perms.*" on the proxy); resolves with {ok, message, data}. */
export function coreRequest (service: string, op: string, params: Record<string, unknown>, timeoutMs = 15_000): Promise<{ ok: boolean; message: string; data?: any }> {
  if (!connectedServices().has(service)) return Promise.reject(createError({ statusCode: 409, statusMessage: `${service} is not connected` }))
  return new Promise((resolve) => {
    const request = randomUUID()
    const timer = setTimeout(() => { pending.delete(request); resolve({ ok: false, message: `no answer from ${service} within ${Math.round(timeoutMs / 1000)} s` }) }, timeoutMs)
    pending.set(request, { resolve, timer })
    sendTo(service, 'request', { request, op, params })
  })
}

/** Pushes the network view to all services when it changed (called by the manager every few seconds). */
export function networkChanged (): void {
  const snap = networkSnapshot()
  const s = JSON.stringify(snap)
  if (s === lastNetwork) return
  lastNetwork = s
  broadcast('network', snap)
}

// ---------------------------------------------------------------- key-value store

export const KV_SCOPES = ['network', 'group', 'task', 'service']

export function kvGet (scope: string, scopeId: string): Record<string, unknown> {
  const rows = useDb().prepare('SELECT key, value FROM kv WHERE scope = ? AND scope_id = ?').all(scope, scopeId) as { key: string; value: string }[]
  return Object.fromEntries(rows.map(r => [r.key, JSON.parse(r.value)]))
}

/** Scopes a service may write (network, its groups, its task, itself). */
export function kvAllowed (s: ServerEntry, scope: string, scopeId: string): boolean {
  const task = s.task ? cloud().tasks.find(t => t.name === s.task) : undefined
  if (scope === 'network') return true
  if (scope === 'group') return !!task?.groups.includes(scopeId)
  if (scope === 'task') return !!task && task.name === scopeId
  if (scope === 'service') return scopeId === s.id
  return false
}

function inScope (service: string, scope: string, scopeId: string): boolean {
  if (scope === 'network') return true
  const s = getConfig().servers.find(x => x.id === service)
  return !!s && kvAllowed(s, scope, scopeId)
}

export function kvSet (scope: string, scopeId: string, key: string, value: unknown): void {
  if (!KV_SCOPES.includes(scope)) throw createError({ statusCode: 400, statusMessage: 'scope: network|group|task|service' })
  if (!/^[\w.:-]{1,100}$/.test(key)) throw createError({ statusCode: 400, statusMessage: 'key: letters, digits, . : - _' })
  const json = JSON.stringify(value ?? null)
  if (json.length > 64 * 1024) throw createError({ statusCode: 413, statusMessage: 'value too large (64 KB)' })
  const id = scope === 'network' ? '' : scopeId
  if (value === null || value === undefined) useDb().prepare('DELETE FROM kv WHERE scope = ? AND scope_id = ? AND key = ?').run(scope, id, key)
  else useDb().prepare('INSERT INTO kv(scope, scope_id, key, value, updated) VALUES(?,?,?,?,?) ON CONFLICT(scope, scope_id, key) DO UPDATE SET value = excluded.value, updated = excluded.updated')
    .run(scope, id, key, json, new Date().toISOString())
  broadcast('kv', { scope, scopeId: id, key, value: value ?? null }, c => inScope(c.service, scope, id))
}

/** The key-value scopes a service sees: network, its groups, its task, itself. */
function kvFor (s: ServerEntry): Record<string, Record<string, unknown>> {
  const task = s.task ? cloud().tasks.find(t => t.name === s.task) : undefined
  const out: Record<string, Record<string, unknown>> = { 'network:': kvGet('network', '') }
  for (const g of task?.groups || []) out[`group:${g}`] = kvGet('group', g)
  if (task) out[`task:${task.name}`] = kvGet('task', task.name)
  out[`service:${s.id}`] = kvGet('service', s.id)
  return out
}

// ---------------------------------------------------------------- modules: descriptors, settings

export interface ModuleField { key: string; type: string; label: Record<string, string>; description?: Record<string, string>; default?: unknown; min?: number; max?: number; options?: string[]; itemType?: string; pattern?: string }
export interface ModuleDescriptor { id: string; name: string; schema: { sections: { id: string; label: Record<string, string>; description?: Record<string, string>; fields: ModuleField[] }[] }; actions: { id: string; label: string; params: ModuleDescriptor['schema'] }[]; hasStatus: boolean }

/** Which services run which module (from hello/module calls; only accepted providers). */
const moduleServices = new Map<string, Set<string>>()
/** Registrations that were refused because the service's task is not a provider of the module. */
const refused = new Map<string, Set<string>>()

/** A module belongs to tasks, not to single services: every service of a provider task may run it. */
export function providerKey (s: ServerEntry): string {
  return s.task ? `task:${s.task}` : `service:${s.id}`
}

export function moduleProviders (id: string): string[] | null {
  const r = useDb().prepare('SELECT providers FROM modules WHERE id = ?').get(id) as { providers: string | null } | undefined
  return r?.providers ? JSON.parse(r.providers) : null
}

/** May this service provide (register, report status for, change in-game settings of) the module? */
export function isProvider (id: string, s: ServerEntry): boolean {
  const p = moduleProviders(id)
  return !!p && p.includes(providerKey(s))
}

export function refusedProviders (id: string): string[] {
  return [...(refused.get(id) || [])]
}

/** Admin: set the providers of a module (panel/CLI). */
export function setModuleProviders (id: string, providers: string[]): string[] {
  getModule(id)
  const clean = [...new Set(providers.map(String))]
  for (const p of clean) if (!/^(task|service):[\w.-]{1,48}$/.test(p)) throw createError({ statusCode: 400, statusMessage: `provider "${p}": task:<name> or service:<id>` })
  useDb().prepare('UPDATE modules SET providers = ? WHERE id = ?').run(JSON.stringify(clean), id)
  const r = refused.get(id)
  if (r) for (const p of clean) r.delete(p)
  // services that are no provider any more stop counting as running the module
  const set = moduleServices.get(id)
  if (set) for (const svc of [...set]) { const s = getConfig().servers.find(x => x.id === svc); if (!s || !clean.includes(providerKey(s))) set.delete(svc) }
  return clean
}

const FIELD_TYPES = new Set(['bool', 'int', 'double', 'string', 'text', 'enum', 'list', 'map', 'color', 'position', 'block', 'material', 'minimessage', 'duration', 'datetime', 'timezone', 'json'])

function checkSchema (schema: ModuleDescriptor['schema'], what: string): void {
  if (!schema || !Array.isArray(schema.sections)) throw createError({ statusCode: 400, statusMessage: `${what}: sections missing` })
  for (const sec of schema.sections) {
    if (!Array.isArray(sec.fields)) throw createError({ statusCode: 400, statusMessage: `${what}: fields missing` })
    for (const f of sec.fields) {
      if (typeof f.key !== 'string' || !/^[\w.-]{1,100}$/.test(f.key)) throw createError({ statusCode: 400, statusMessage: `${what}: field key` })
      if (!FIELD_TYPES.has(f.type) || (f.itemType && !FIELD_TYPES.has(f.itemType))) throw createError({ statusCode: 400, statusMessage: `${what}: unknown field type ${f.type}` })
      // patterns are shown as a hint only – the node never runs plugin-supplied regular expressions
      if (f.pattern !== undefined) f.pattern = String(f.pattern).slice(0, 200)
    }
  }
}

/**
 * Registers or updates a module. The first task that registers a module becomes its provider; services of other
 * tasks are refused (false) until an admin adds their task as a provider – so one plugin cannot take over the
 * schema, actions or status of another plugin's module.
 */
export function registerModule (s: ServerEntry, d: ModuleDescriptor): boolean {
  const service = s.id
  if (!d || typeof d.id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(d.id)) throw createError({ statusCode: 400, statusMessage: 'module id' })
  checkSchema(d.schema, d.id)
  for (const a of d.actions || []) {
    if (!/^[a-z0-9][a-z0-9_-]{0,47}$/.test(String(a.id))) throw createError({ statusCode: 400, statusMessage: 'action id' })
    checkSchema(a.params, `${d.id}/${a.id}`)
  }
  const json = JSON.stringify(d)
  if (json.length > 512 * 1024) throw createError({ statusCode: 413, statusMessage: 'module descriptor too large' })
  const key = providerKey(s)
  const db = useDb()
  const row = db.prepare('SELECT providers FROM modules WHERE id = ?').get(d.id) as { providers: string | null } | undefined
  const providers: string[] | null = row?.providers ? JSON.parse(row.providers) : null
  if (providers && !providers.includes(key)) {
    const r = refused.get(d.id) || new Set<string>()
    if (!r.has(key)) emit('module.refused', { module: d.id, service, provider: key })
    r.add(key)
    refused.set(d.id, r)
    return false
  }
  db.prepare('INSERT INTO modules(id, name, descriptor, updated, providers) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, descriptor = excluded.descriptor, updated = excluded.updated, providers = excluded.providers')
    .run(d.id, String(d.name || d.id).slice(0, 80), json, new Date().toISOString(), JSON.stringify(providers || [key]))
  const set = moduleServices.get(d.id) || new Set<string>()
  set.add(service)
  moduleServices.set(d.id, set)
  return true
}

export function listModules () {
  const rows = useDb().prepare('SELECT id, name, descriptor, updated FROM modules ORDER BY id').all() as { id: string; name: string; descriptor: string; updated: string }[]
  const online = connectedServices()
  return rows.map(r => {
    const d = JSON.parse(r.descriptor) as ModuleDescriptor
    const svc = [...(moduleServices.get(r.id) || [])].filter(s => getConfig().servers.some(x => x.id === s))
    return { id: r.id, name: r.name, updated: r.updated, services: svc, online: svc.filter(s => online.has(s)), fields: d.schema.sections.reduce((n, s) => n + s.fields.length, 0), actions: d.actions.map(a => a.id), hasStatus: d.hasStatus, providers: moduleProviders(r.id) || [], refused: refusedProviders(r.id) }
  })
}

/** Removes a module that no service runs any more (its stored settings only with withSettings). */
export function forgetModule (id: string, withSettings: boolean): { settings: number } {
  const online = connectedServices()
  const running = [...(moduleServices.get(id) || [])].filter(s => online.has(s))
  if (running.length) throw createError({ statusCode: 409, statusMessage: `${id} still runs on ${running.join(', ')}` })
  const db = useDb()
  const r = db.prepare('DELETE FROM modules WHERE id = ?').run(id)
  if (!r.changes) throw createError({ statusCode: 404, statusMessage: `unknown module ${id}` })
  moduleServices.delete(id)
  refused.delete(id)
  const n = withSettings ? Number(db.prepare('DELETE FROM module_settings WHERE module = ?').run(id).changes) : 0
  return { settings: n }
}

export function getModule (id: string): ModuleDescriptor {
  const r = useDb().prepare('SELECT descriptor FROM modules WHERE id = ?').get(id) as { descriptor: string } | undefined
  if (!r) throw createError({ statusCode: 404, statusMessage: `unknown module ${id} (it registers itself when a server with it connects)` })
  return JSON.parse(r.descriptor)
}

export function moduleRunsOn (id: string): string[] {
  return [...(moduleServices.get(id) || [])]
}

export const SETTING_SCOPES = ['network', 'group', 'task', 'service']

export function storedSettings (module: string, scope: string, scopeId: string): Record<string, unknown> {
  const rows = useDb().prepare('SELECT key, value FROM module_settings WHERE module = ? AND scope = ? AND scope_id = ?').all(module, scope, scope === 'network' ? '' : scopeId) as { key: string; value: string }[]
  return Object.fromEntries(rows.map(r => [r.key, JSON.parse(r.value)]))
}

/** Values for a service: network, then the task's groups (last group first, main group wins), task, service. */
export function resolvedSettings (module: string, s: ServerEntry): Record<string, unknown> {
  const task = s.task ? cloud().tasks.find(t => t.name === s.task) : undefined
  const out: Record<string, unknown> = { ...storedSettings(module, 'network', '') }
  for (const g of [...(task?.groups || [])].reverse()) Object.assign(out, storedSettings(module, 'group', g))
  if (task) Object.assign(out, storedSettings(module, 'task', task.name))
  Object.assign(out, storedSettings(module, 'service', s.id))
  return out
}

const COLOR = /^#[0-9a-fA-F]{6}$/
const BLOCKID = /^[a-z0-9_.-]+:[a-z0-9_./-]+(\[[a-z0-9_=,]+\])?$|^[a-z0-9_./-]+$/
const DURATION = /^(\d+\s*[smhd]\s*)+$|^\d+$/

function checkValue (f: ModuleField, v: unknown, path = f.key): unknown {
  const bad = (m: string): never => { throw createError({ statusCode: 400, statusMessage: `${path}: ${m}` }) }
  if (v === null) return null
  const num = (x: unknown) => { const n = Number(x); if (!Number.isFinite(n)) bad('number expected'); if (f.min !== undefined && n < f.min) bad(`minimum ${f.min}`); if (f.max !== undefined && n > f.max) bad(`maximum ${f.max}`); return n }
  const text = (x: unknown, max = 4000) => { if (typeof x !== 'string') bad('text expected'); if ((x as string).length > max) bad('too long'); return x as string }
  switch (f.type) {
    case 'bool': if (typeof v !== 'boolean') bad('true/false expected'); return v
    case 'int': { const n = num(v); if (!Number.isInteger(n)) bad('whole number expected'); return n }
    case 'double': return num(v)
    case 'string': return text(v, 1000)
    case 'text': case 'minimessage': return text(v, 8000)
    case 'enum': if (!f.options?.includes(String(v))) bad(`one of ${f.options?.join(', ')}`); return String(v)
    case 'color': if (!COLOR.test(String(v))) bad('colour like #55ff55'); return String(v)
    case 'block': case 'material': if (!BLOCKID.test(String(v))) bad('id like minecraft:stone'); return String(v)
    case 'duration': if (!DURATION.test(String(v).trim())) bad('duration like 90s, 5m, 2h, 1d'); return String(v).trim()
    case 'datetime': if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(String(v))) bad('date and time like 2026-12-01T20:00'); return String(v)
    case 'timezone': try { new Intl.DateTimeFormat('en', { timeZone: String(v) }) } catch { bad('time zone like Europe/Berlin') } return String(v)
    case 'position': {
      const o = v as Record<string, unknown>
      if (!o || typeof o !== 'object' || !['x', 'y', 'z'].every(a => Number.isFinite(Number(o[a])))) bad('x, y, z expected')
      const out: Record<string, unknown> = { x: Number(o.x), y: Number(o.y), z: Number(o.z) }
      if (o.yaw !== undefined) out.yaw = Number(o.yaw)
      if (o.pitch !== undefined) out.pitch = Number(o.pitch)
      if (o.world) out.world = text(o.world, 64)
      return out
    }
    case 'list': {
      if (!Array.isArray(v) || v.length > 500) bad('list expected')
      const item: ModuleField = { ...f, type: f.itemType || 'string', min: f.min, max: f.max }
      return (v as unknown[]).map((x, i) => checkValue(item, x, `${path}[${i}]`))
    }
    case 'map': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) bad('object expected')
      const item: ModuleField = { ...f, type: f.itemType || 'string' }
      const out: Record<string, unknown> = {}
      for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 500)) out[String(k).slice(0, 100)] = checkValue(item, x, `${path}.${k}`)
      return out
    }
    case 'json': if (JSON.stringify(v).length > 256 * 1024) bad('too large'); return v
    default: return v
  }
}

/** Validates and stores values of a module at a scope; null removes a value (falls back to the next scope). */
export function setModuleSettings (module: string, scope: string, scopeId: string, values: Record<string, unknown>): string[] {
  if (!SETTING_SCOPES.includes(scope)) throw createError({ statusCode: 400, statusMessage: 'scope: network|group|task|service' })
  const id = scope === 'network' ? '' : String(scopeId || '')
  if (scope === 'group') getGroup(id)
  if (scope === 'task') getTask(id)
  if (scope === 'service') getServer(id)
  const d = getModule(module)
  const fields = new Map(d.schema.sections.flatMap(s => s.fields).map(f => [f.key, f]))
  const db = useDb()
  const changed: string[] = []
  for (const [k, v] of Object.entries(values)) {
    const f = fields.get(k)
    if (!f) throw createError({ statusCode: 400, statusMessage: `unknown setting ${module}.${k}` })
    const val = checkValue(f, v)
    if (val === null) db.prepare('DELETE FROM module_settings WHERE module = ? AND scope = ? AND scope_id = ? AND key = ?').run(module, scope, id, k)
    else db.prepare('INSERT INTO module_settings(module, scope, scope_id, key, value, updated) VALUES(?,?,?,?,?,?) ON CONFLICT(module, scope, scope_id, key) DO UPDATE SET value = excluded.value, updated = excluded.updated')
      .run(module, scope, id, k, JSON.stringify(val), new Date().toISOString())
    changed.push(k)
  }
  pushSettings(module)
  return changed
}

/** Sends the resolved values to every connected service that runs the module. */
export function pushSettings (module: string): void {
  for (const svc of moduleRunsOn(module)) {
    const s = getConfig().servers.find(x => x.id === svc)
    if (s) sendTo(svc, 'settings', { module, values: resolvedSettings(module, s) })
  }
}

// ---------------------------------------------------------------- actions

const pending = new Map<string, { resolve: (r: any) => void; timer: ReturnType<typeof setTimeout> }>()

export async function runAction (module: string, action: string, params: Record<string, unknown>, service?: string): Promise<{ service: string; ok: boolean; message: string; data?: unknown }[]> {
  const d = getModule(module)
  const a = d.actions.find(x => x.id === action)
  if (!a) throw createError({ statusCode: 404, statusMessage: `unknown action ${module}/${action}` })
  const fields = a.params.sections.flatMap(s => s.fields)
  const clean: Record<string, unknown> = {}
  for (const f of fields) {
    const v = params[f.key] ?? f.default
    if (v !== undefined) clean[f.key] = checkValue(f, v)
  }
  const online = connectedServices()
  const targets = (service ? [service] : moduleRunsOn(module)).filter(s => online.has(s))
  if (!targets.length) throw createError({ statusCode: 409, statusMessage: `no connected service runs ${module}` })
  return Promise.all(targets.map(svc => new Promise<{ service: string; ok: boolean; message: string; data?: unknown }>((resolve) => {
    const request = randomUUID()
    const timer = setTimeout(() => { pending.delete(request); resolve({ service: svc, ok: false, message: 'no answer within 15 s' }) }, 15_000)
    pending.set(request, { resolve: r => resolve({ service: svc, ...r }), timer })
    sendTo(svc, 'action', { request, module, action, params: clean })
  })))
}

export function actionResult (request: string, r: { ok?: boolean; message?: string; data?: unknown }): void {
  const p = pending.get(request)
  if (!p) return
  clearTimeout(p.timer)
  pending.delete(request)
  p.resolve({ ok: !!r.ok, message: String(r.message || '').slice(0, 2000), data: r.data })
}

// ---------------------------------------------------------------- hello / channel / send

export function hello (s: ServerEntry, modules: ModuleDescriptor[]) {
  // a (re)connecting service runs exactly the modules it reports now (later registrations add to that)
  for (const set of moduleServices.values()) set.delete(s.id)
  const accepted = (modules || []).filter(d => registerModule(s, d))
  const task = s.task ? cloud().tasks.find(t => t.name === s.task) : undefined
  const settings: Record<string, unknown> = {}
  for (const d of accepted) settings[d.id] = resolvedSettings(d.id, s)
  return {
    service: { name: s.id, task: s.task || '', groups: task?.groups || (s.group ? [s.group] : []), node: s.node || 'local' },
    network: networkSnapshot(),
    kv: kvFor(s),
    settings
  }
}

export function subscribe (service: string, channel: string): void {
  for (const c of conns.values()) if (c.service === service) c.channels.add(channel)
}

export function publish (from: string, channel: string, data: unknown): void {
  if (!/^[\w.:-]{1,80}$/.test(channel)) throw createError({ statusCode: 400, statusMessage: 'channel name' })
  broadcast('channel', { channel, from, data }, c => c.channels.has(channel))
}

/**
 * Sends a player via the proxy bridge(s) and waits for the result (never "ok" for an unknown target).
 * except: a proxy not to ask – the one that asks itself (SDK sendPlayer), which has already found that the player is
 * not on it.
 */
export function sendPlayer (uuid: string, target: string, except?: string): Promise<SendOutcome> {
  if (!/^[0-9a-f-]{36}$/.test(uuid) || !/^(group|service|server):[\w.-]{1,48}$|^[\w.-]{1,48}$/.test(target)) throw createError({ statusCode: 400, statusMessage: 'uuid/target' })
  const p = players.get(uuid)
  const online = connectedServices()
  const all = getConfig().servers.filter(s => s.type === 'velocity' && online.has(s.id)).map(s => s.id)
  const proxies = all.filter(x => x !== except)
  if (!proxies.length && except && all.includes(except)) return Promise.resolve({ ok: false, message: 'the player is not on any other proxy' })
  const order = p && proxies.includes(p.proxy) ? [p.proxy, ...proxies.filter(x => x !== p.proxy)] : proxies
  return sendThroughProxies(order, proxy => coreRequest(proxy, PLAYER_SEND_OP, { uuid, target }, 15_000),
    proxy => sendTo(proxy, 'send', { uuid, target }) > 0)
}
