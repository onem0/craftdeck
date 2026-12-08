// Modules = plugins that use the craftdeck SDK. Their settings (schema forms per scope), actions and status.
export function registerModuleRoutes (): void {
  route('GET', '/modules', 'Modules reported by connected services (settings, actions, status)', () => listModules())

  route('GET', '/modules/:id', 'A module: descriptor (schema, actions), stored values per scope, status per service', (_e, p) => {
    const d = getModule(p.id!)
    const db = useDb()
    const rows = db.prepare('SELECT scope, scope_id, key, value FROM module_settings WHERE module = ?').all(p.id!) as { scope: string; scope_id: string; key: string; value: string }[]
    const values: Record<string, Record<string, unknown>> = {}
    for (const r of rows) (values[r.scope === 'network' ? 'network' : `${r.scope}:${r.scope_id}`] ||= {})[r.key] = JSON.parse(r.value)
    const status: Record<string, unknown> = {}
    for (const svc of moduleRunsOn(p.id!)) {
      const st = serviceStatus(svc)
      if (st?.modules?.[p.id!]) status[svc] = st.modules[p.id!]
    }
    return { descriptor: d, values, status, services: moduleRunsOn(p.id!), online: [...connectedServices()].filter(s => moduleRunsOn(p.id!).includes(s)), providers: moduleProviders(p.id!) || [], refused: refusedProviders(p.id!) }
  })

  route('PUT', '/modules/:id/providers', 'Set which tasks may provide the module (body: providers ["task:<name>" | "service:<id>"]) – the first task that registers a module owns it', async (event, p) => {
    const b = await body<{ providers: string[] }>(event)
    if (!Array.isArray(b.providers)) throw createError({ statusCode: 400, statusMessage: 'providers: list' })
    const providers = setModuleProviders(p.id!, b.providers)
    audit(actorOf(event), 'module.providers', p.id!, { providers })
    return { providers, note: 'services of a newly allowed task register the module on their next connect (restart the service or its bridge)' }
  })

  route('GET', '/modules/:id/resolved/:service', 'Values a service gets for a module (all scopes merged)', (_e, p) => {
    return resolvedSettings(p.id!, getServer(p.service!))
  })

  route('PUT', '/modules/:id/settings', 'Set module settings (body: scope network|group|task|service, scopeId, values {key: value|null}) – pushed live', async (event, p) => {
    const b = await body<{ scope: string; scopeId?: string; values: Record<string, unknown> }>(event)
    if (!b.values || typeof b.values !== 'object') throw createError({ statusCode: 400, statusMessage: 'values: object' })
    const changed = setModuleSettings(p.id!, String(b.scope || 'network'), String(b.scopeId || ''), b.values)
    audit(actorOf(event), 'module.settings', p.id!, { scope: b.scope, scopeId: b.scopeId, keys: changed })
    return { ok: true, changed }
  })

  route('POST', '/modules/:id/actions/:action', 'Run a module action (body: params, service?) – on one or all services that run it', async (event, p) => {
    const b = await body<{ params?: Record<string, unknown>; service?: string }>(event)
    const results = await runAction(p.id!, p.action!, b.params || {}, b.service)
    audit(actorOf(event), 'module.action', p.id!, { action: p.action, service: b.service, ok: results.every(r => r.ok) })
    return results
  })

  route('DELETE', '/modules/:id', 'Forget a module that no service runs any more (body: settings: true also removes its stored values)', async (event, p) => {
    const b = await body<{ settings?: boolean }>(event).catch(() => ({} as { settings?: boolean }))
    const r = forgetModule(p.id!, !!b?.settings)
    audit(actorOf(event), 'module.forget', p.id!, { settings: r.settings })
    return { ok: true, removedSettings: r.settings }
  })

  route('GET', '/modules/:id/status', 'Status of a module per service', (_e, p) => {
    const out: Record<string, unknown> = {}
    for (const svc of moduleRunsOn(p.id!)) { const st = serviceStatus(svc); if (st?.modules?.[p.id!]) out[svc] = st.modules[p.id!] }
    return out
  })

  // key-value store of the network (also usable by the panel/CLI)
  route('GET', '/kv/:scope', 'Key-value entries of a scope (query: id)', (event, p) => kvGet(p.scope!, String(getQuery(event).id || '')))

  route('PUT', '/kv/:scope', 'Set a key-value entry (body: id, key, value; null removes)', async (event, p) => {
    const b = await body<{ id?: string; key: string; value: unknown }>(event)
    kvSet(p.scope!, String(b.id || ''), String(b.key), b.value)
    audit(actorOf(event), 'kv.set', `${p.scope}:${b.id || ''}`, { key: b.key })
    return { ok: true }
  })

  // network view and events for the panel and the CLI
  route('GET', '/cloud/network', 'Network view: services, groups, players (as the SDK sees it)', () => networkSnapshot())

  route('GET', '/events', 'Recent network events (query: since) – or a live stream with ?stream=1 (server-sent events)', (event) => {
    const q = getQuery(event)
    if (!q.stream) return recentEvents(Number(q.since || 0))
    const stream = createEventStream(event)
    const off = onPanelEvent(e => { stream.push({ event: e.type, data: JSON.stringify(e) }).catch(() => {}) })
    stream.onClosed(() => off())
    return stream.send()
  })

  route('POST', '/players/:uuid/send', 'Send a player to group:NAME or service:NAME (body: target)', async (event, p) => {
    const b = await body<{ target: string }>(event)
    const r = await sendPlayer(p.uuid!, String(b.target || ''))
    audit(actorOf(event), 'player.send', p.uuid!, { target: b.target, ok: r.ok, message: r.message })
    if (!r.ok) throw createError({ statusCode: 422, statusMessage: r.message })
    return { ok: true, message: r.message, confirmed: r.confirmed !== false }
  })
}
