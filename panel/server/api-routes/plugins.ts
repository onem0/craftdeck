// Plugin routes: list, enable/disable, remove (to backups), upload, Modrinth search/install/update.

export function registerPluginRoutes (): void {
  route('GET', '/servers/:id/plugins', 'Installed plugins (enabled + plugins-disabled)', (_e, p) => {
    const s = getServer(p.id!)
    return { plugins: listPlugins(s), pendingRestart: pendingRestart.has(s.id), mcVersion: mcVersionOf(s), loaders: loadersFor(s) }
  })

  route('POST', '/servers/:id/plugins/:file/enable', 'Enable a plugin (move from plugins-disabled) – restart needed', (event, p) => {
    const s = getServer(p.id!)
    setPluginEnabled(s, p.file!, true)
    audit(actorOf(event), 'plugin.enable', s.id, { file: p.file })
    return { ok: true, restartRequired: true }
  })

  route('POST', '/servers/:id/plugins/:file/disable', 'Disable a plugin (move to plugins-disabled) – restart needed', (event, p) => {
    const s = getServer(p.id!)
    setPluginEnabled(s, p.file!, false)
    audit(actorOf(event), 'plugin.disable', s.id, { file: p.file })
    return { ok: true, restartRequired: true }
  })

  route('DELETE', '/servers/:id/plugins/:file', 'Remove a plugin jar (moved to ~/.craftdeck/backups/plugins)', (event, p) => {
    const s = getServer(p.id!)
    const dest = removePlugin(s, p.file!)
    audit(actorOf(event), 'plugin.remove', s.id, { file: p.file, backup: dest })
    return { ok: true, backup: dest, restartRequired: true }
  })

  route('POST', '/servers/:id/plugins/upload', 'Upload a plugin jar (multipart field "file")', async (event, p) => {
    const s = getServer(p.id!)
    const parts = await readMultipartFormData(event)
    const f = parts?.find(x => x.name === 'file' && x.filename)
    if (!f) throw createError({ statusCode: 400, statusMessage: 'file required' })
    const r = uploadPlugin(s, f.filename!, Buffer.from(f.data))
    audit(actorOf(event), 'plugin.upload', s.id, r)
    return { ...r, restartRequired: true }
  })

  route('GET', '/servers/:id/modrinth/search', 'Search Modrinth for fitting plugins (query: q, offset)', (event, p) => {
    const s = getServer(p.id!)
    const q = getQuery(event)
    return modrinthSearch(s, String(q.q || ''), Number(q.offset) || 0)
  })

  route('GET', '/servers/:id/modrinth/:project/versions', 'Fitting versions of a Modrinth project', async (_e, p) => {
    const s = getServer(p.id!)
    return (await modrinthVersions(s, p.project!)).slice(0, 20).map(v => ({ id: v.id, name: v.name, version: v.version_number, type: v.version_type, date: v.date_published, loaders: v.loaders, gameVersions: v.game_versions.slice(-5), deps: v.dependencies.filter(d => d.dependency_type === 'required').length }))
  })

  route('POST', '/servers/:id/modrinth/install', 'Install from Modrinth incl. required dependencies (body: project, version?) (job)', async (event, p) => {
    const s = getServer(p.id!)
    const b = await body<{ project: string; version?: string }>(event)
    const project = str(b.project, 'project', 64)
    return startJob('plugin.install', s.id, actorOf(event), job => modrinthInstall(s, project, job, b.version))
  })

  route('GET', '/servers/:id/plugins-updates', 'Update check of installed jars against Modrinth (sha512)', (_e, p) => modrinthUpdates(getServer(p.id!)))

  route('POST', '/servers/:id/plugins/:file/update', 'Update a jar to the latest fitting Modrinth version (job)', (event, p) => {
    const s = getServer(p.id!)
    return startJob('plugin.update', s.id, actorOf(event), job => modrinthUpdate(s, p.file!, job))
  })
}
