// Network permissions (LuckPerms on every service, managed through the proxy) – see docs/permissions.md.
export function registerPermissionRoutes (): void {
  route('GET', '/permissions', 'Permissions status: enabled, LuckPerms version, storage (without password), per service: jar, context, LuckPerms live', () => permissionsStatus())

  route('PUT', '/permissions/settings', 'Change permission settings (body: enabled, storage {type, address, database, username, credentialsFile}, messaging, syncMinutes, password) – applied on the next start of each service', async (event) => {
    const b = await body<any>(event)
    const c = validatePermissions(b)
    updateConfig(x => { x.permissions = c })
    if (typeof b.password === 'string' && b.password) setStoragePassword(b.password)
    audit(actorOf(event), 'permissions.settings', null, { enabled: c.enabled, storage: { ...c.storage }, messaging: c.messaging, password: b.password ? 'changed' : undefined })
    return permissionsStatus()
  })

  route('GET', '/permissions/luckperms/latest', 'Newest LuckPerms releases on Modrinth (paper, velocity)', async () => ({
    paper: await resolveLuckPerms('paper'), velocity: await resolveLuckPerms('velocity'), configured: permissionsConfig().luckperms
  }))

  route('POST', '/permissions/luckperms', 'Use a LuckPerms version (body: version, default the newest) – downloaded (sha512) and installed on the next start of each service', async (event) => {
    const b = await body<{ version?: string }>(event).catch(() => ({} as { version?: string }))
    const v = b?.version ? String(b.version).slice(0, 20) : undefined
    const [paper, velocity] = [await resolveLuckPerms('paper', v), await resolveLuckPerms('velocity', v)]
    updateConfig(x => { x.permissions = { ...permissionsConfig(), luckperms: { paper, velocity } } })
    await luckpermsJar('paper', null)
    await luckpermsJar('velocity', null)
    audit(actorOf(event), 'permissions.luckperms', null, { version: paper.version })
    return permissionsStatus()
  })

  route('POST', '/permissions/container', 'Create a PostgreSQL container (Docker) for LuckPerms on 127.0.0.1 (body: port, default 5432 or the next free one) (job)', async (event) => {
    const b = await body<{ port?: number }>(event).catch(() => ({} as { port?: number }))
    let port = Number(b?.port || 5432)
    while (isListening(port) && port < 5532) port++
    return startJob('permissions.container', null, actorOf(event), job => createDatabaseContainer(port, job))
  })

  // ---- through LuckPerms on the proxy
  route('GET', '/permissions/overview', 'LuckPerms on the proxy: server, version, messaging, groups (weight, prefix, parents), tracks', () => permsRequest('perms.info'))
  route('GET', '/permissions/groups/:group', 'A group: nodes with contexts and expiry, weight, display name', (_e, p) => permsRequest('perms.group', { group: p.group }))
  route('GET', '/permissions/users', 'Players with groups or own nodes', () => permsRequest('perms.users'))
  route('GET', '/permissions/users/:user', 'A player (name or UUID): primary group, groups, own nodes', (_e, p) => permsRequest('perms.user', { user: p.user }))
  route('GET', '/permissions/who', 'Who has a node (query: node) – groups and players with it, groups that inherit it', (event) => permsRequest('perms.who', { node: String(getQuery(event).node || '') }))

  route('GET', '/permissions/check', 'Effective value of a node for a player on every running service (query: user, node) – proxy and each Paper service ask their own LuckPerms', async (event) => {
    const q = getQuery(event)
    const user = String(q.user || '')
    const node = String(q.node || '')
    if (!user || !node) throw createError({ statusCode: 400, statusMessage: 'user and node' })
    const online = connectedServices()
    const out: any[] = []
    await Promise.all(getConfig().servers.filter(s => online.has(s.id) && serviceStatus(s.id)?.server?.luckperms).map(async (s) => {
      const r = await coreRequest(s.id, 'perms.check', { user, node }, 15000).catch((e: any) => ({ ok: false, message: e.message, data: null }))
      out.push({ service: s.id, ok: r.ok, message: r.message, ...(r.data || {}) })
    }))
    return out.sort((a, b) => a.service.localeCompare(b.service))
  })

  route('POST', '/permissions/apply', 'Change permissions through LuckPerms on the proxy (body: op + fields, e.g. {op:"group.node.set", group, node, value, contexts:{server}, duration})', async (event) => {
    const b = await body<Record<string, unknown>>(event)
    const op = String(b.op || '')
    if (!/^(group|user|track)\.[a-z.]{2,30}$/.test(op)) throw createError({ statusCode: 400, statusMessage: 'op' })
    const r = await permsRequest('perms.apply', b)
    audit(actorOf(event), 'permissions.change', String(b.group || b.user || b.track || ''), { ...b })
    return r
  })
}
