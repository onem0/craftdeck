// SDK routes for services (bridge plugins). Authentication: the service token from .craftdeck/service.json.
// Not for the panel or the CLI (they use /modules, /kv, /events).
export function registerSdkRoutes (): void {
  route('POST', '/sdk/hello', 'SDK: a service connects (body: platform, modules[]) – returns its identity, network, kv and settings', async (event) => {
    const s = sdkService(event)
    const b = await body<{ platform?: string; modules?: ModuleDescriptor[] }>(event)
    return hello(s, Array.isArray(b.modules) ? b.modules : [])
  })

  route('GET', '/sdk/stream', 'SDK: event stream for a service (network, settings, action, kv, event, channel, send)', (event) => {
    const s = sdkService(event)
    return openStream(event, s.id)
  })

  route('POST', '/sdk/module', 'SDK: register/update a module (settings schema, actions) – returns its current values', async (event) => {
    const s = sdkService(event)
    const d = await body<ModuleDescriptor>(event)
    if (!registerModule(s, d)) throw createError({ statusCode: 403, statusMessage: `module ${d.id} is provided by another task – an admin can allow ${providerKey(s)} (craftdeck module providers ${d.id} …)` })
    return { values: resolvedSettings(d.id, s) }
  })

  route('POST', '/sdk/status', 'SDK: status of the service and its modules', async (event) => {
    const s = sdkService(event)
    setStatus(s.id, await body(event))
    return { ok: true }
  })

  route('POST', '/sdk/actions/:request', 'SDK: result of an action', async (event, p) => {
    sdkService(event)
    actionResult(p.request!, await body(event))
    return { ok: true }
  })

  route('POST', '/sdk/kv', 'SDK: set a key-value entry (body: scope, scopeId, key, value) – only scopes of the service', async (event) => {
    const s = sdkService(event)
    const b = await body<{ scope: string; scopeId?: string; key: string; value: unknown }>(event)
    if (!kvAllowed(s, String(b.scope), String(b.scopeId || ''))) throw createError({ statusCode: 403, statusMessage: 'scope not allowed for this service' })
    kvSet(String(b.scope), String(b.scopeId || ''), String(b.key), b.value)
    return { ok: true }
  })

  route('POST', '/sdk/event', 'SDK: report an event (player.join/switch/quit from the proxy, or a plugin event)', async (event) => {
    const s = sdkService(event)
    const b = await body<{ type: string; data?: Record<string, unknown> }>(event)
    const type = String(b.type || '')
    if (/^player\.(join|switch|quit)$/.test(type) && s.type === 'velocity') playerEvent(s.id, type, b.data || {})
    else if (/^[\w.-]{1,60}$/.test(type)) emit(`plugin.${type}`, { ...(b.data || {}), service: s.id })
    return { ok: true }
  })

  route('POST', '/sdk/channel', 'SDK: publish a channel message (body: channel, data)', async (event) => {
    const s = sdkService(event)
    const b = await body<{ channel: string; data?: unknown }>(event)
    publish(s.id, String(b.channel || ''), b.data ?? {})
    return { ok: true }
  })

  route('POST', '/sdk/subscribe', 'SDK: listen to a channel (body: channel)', async (event) => {
    const s = sdkService(event)
    subscribe(s.id, String((await body<{ channel: string }>(event)).channel || ''))
    return { ok: true }
  })

  route('POST', '/sdk/send', 'SDK: send a player to group:NAME or service:NAME (body: uuid, target)', async (event) => {
    const svc = sdkService(event)
    const b = await body<{ uuid: string; target: string }>(event)
    const r = await sendPlayer(String(b.uuid), String(b.target), svc.id)
    return { ok: r.ok, message: r.message }
  })

  route('POST', '/sdk/setting', 'SDK: change one module setting from the game (body: module, scope, key, value)', async (event) => {
    const s = sdkService(event)
    const b = await body<{ module: string; scope: string; key: string; value: unknown }>(event)
    if (!isProvider(String(b.module), s) || !moduleRunsOn(String(b.module)).includes(s.id)) throw createError({ statusCode: 403, statusMessage: 'this service is no provider of the module' })
    // from the game only the own service or task – network and group values are set in the panel/CLI
    if (b.scope !== 'service' && b.scope !== 'task') throw createError({ statusCode: 403, statusMessage: 'scope: service or task' })
    const task = s.task ? cloud().tasks.find(t => t.name === s.task) : undefined
    const scopeId = b.scope === 'service' ? s.id : b.scope === 'task' ? (task?.name || '') : b.scope === 'group' ? (task?.groups[0] || '') : ''
    setModuleSettings(String(b.module), String(b.scope), scopeId, { [String(b.key)]: b.value })
    audit({ source: 'api', actor: `service:${s.id}` } as Actor, 'module.settings', String(b.module), { scope: b.scope, key: b.key })
    return { ok: true }
  })

  route('POST', '/sdk/admin', 'SDK (proxy services only): an in-game admin action of /cloud (body: actor {kind: player|console, name}, op request {method, path, query, body} | exec {args[]} | audit {action, target, ok, message}, command) – recorded in the audit log', async (event) => {
    adminProxy(event)
    const b = await body<{ actor: unknown; op: string; method?: string; path?: string; query?: unknown; body?: unknown; args?: string[]; command?: string; action?: string; target?: string; ok?: boolean; message?: string; timeoutSeconds?: number }>(event)
    const actor = ingameActor(b.actor)
    const who: Actor = { source: 'ingame', actor: actorLabel(actor) }
    const command = typeof b.command === 'string' ? b.command.slice(0, 300) : undefined
    if (b.op === 'request') {
      const r = await ingameRequest(actor, String(b.method || 'GET'), String(b.path || ''), b.query, b.body)
      if (String(b.method || 'GET').toUpperCase() !== 'GET') {
        const msg = r.status >= 300 ? String((r.data as any)?.statusMessage || (r.data as any)?.message || r.status).slice(0, 300) : undefined
        audit(who, 'ingame.command', b.target ? String(b.target).slice(0, 80) : String(b.path), { command, method: b.method, path: b.path }, r.status < 300, msg)
      }
      return r
    }
    if (b.op === 'exec') {
      const args = Array.isArray(b.args) ? b.args.map(String) : []
      try {
        const r = await ingameExec(actor, args, Math.min(Math.max(Number(b.timeoutSeconds) || 60, 5), 300) * 1000)
        audit(who, 'ingame.exec', args.slice(0, 3).join(' '), { args }, r.ok, r.timedOut ? 'timed out' : r.ok ? undefined : `exit ${r.code}`)
        return r
      } catch (e: any) {
        audit(who, 'ingame.exec', args.slice(0, 3).join(' '), { args }, false, String(e?.statusMessage || e?.message || e).slice(0, 300))
        throw e
      }
    }
    if (b.op === 'audit') {
      // actions the proxy does itself (sending players, notifications) – only recorded here
      const action = String(b.action || '')
      if (!/^[a-z][a-z.-]{1,40}$/.test(action)) throw createError({ statusCode: 400, statusMessage: 'action' })
      audit(who, 'ingame.' + action, b.target ? String(b.target).slice(0, 80) : null, { command }, b.ok !== false, b.message ? String(b.message).slice(0, 300) : undefined)
      return { ok: true }
    }
    throw createError({ statusCode: 400, statusMessage: 'op: request|exec|audit' })
  })

  route('POST', '/sdk/icons', 'SDK (proxy services only): server list icons by id (body: ids[], at most 100) – returns {icons: {id: base64 PNG}}', async (event) => {
    const s = sdkService(event)
    if (!isProxyType(s.type)) throw createError({ statusCode: 403, statusMessage: 'only a proxy shows server list icons' })
    const ids = (await body<{ ids?: unknown[] }>(event)).ids
    return { icons: iconData(Array.isArray(ids) ? ids : []) }
  })

  route('POST', '/sdk/bye', 'SDK: the service shuts down', (event) => {
    sdkService(event)
    return { ok: true }
  })
}
