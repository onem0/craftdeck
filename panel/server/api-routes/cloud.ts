// Cloud routes: nodes, groups, tasks, services, templates, network maintenance.
import { createReadStream, existsSync, lstatSync, mkdirSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs'
import { basename, join, relative, sep } from 'node:path'

export function registerCloudRoutes (): void {
  route('GET', '/cloud', 'Cloud overview: nodes (RAM use), groups, tasks, services with state and players, recent events', () => cloudOverview())

  route('PUT', '/cloud/maintenance', 'Network maintenance flag on/off (body: enabled) – pushed to all services; enforced by a plugin (e.g. a maintenance module)', async (event) => {
    const b = await body<{ enabled: boolean }>(event)
    updateConfig(c => { c.cloud.maintenance = !!b.enabled })
    networkChanged()
    audit(actorOf(event), 'cloud.maintenance', null, { enabled: !!b.enabled })
    return { maintenance: !!b.enabled }
  })

  // ---------------------------------------------------------------- nodes

  route('GET', '/cloud/nodes', 'Nodes with RAM budget and use, connection of remote nodes', () => cloud().nodes.map(n => nodeView(n)))

  route('PUT', '/cloud/nodes/:id', 'Change a node (body: name, address, bindAddress, ramBudgetMb, portRange, rconPortRange, maxServices, servicesDir, tmuxPrefix; remote nodes: remote {host, sshPort, user, keyFile})', async (event, p) => {
    const cur = getNode(p.id!)
    const n = validateNode(cur, await body<Partial<NodeEntry>>(event))
    updateConfig(c => { c.cloud.nodes = c.cloud.nodes.map(x => x.id === n.id ? n : x) })
    audit(actorOf(event), 'cloud.node', n.id, n)
    if (n.remote && n.remote.installedAt) {
      if (n.remote.host !== cur.remote?.host || n.remote.sshPort !== cur.remote?.sshPort || n.remote.keyFile !== cur.remote?.keyFile) reconnectNode(n.id)
      else pushNodeConfig(n).catch(() => {})
    }
    networkChanged()
    return nodeView(n)
  })

  route('POST', '/cloud/nodes', 'Add a remote node (body: id, host, sshPort, user (root: a user "craftdeck" is created), address (for the proxy), name, ramBudgetMb, portRange, rconPortRange, maxServices, dir, keyFile, bindAddress) – then put the public key on the node and install it', async (event) => {
    const b = await body<any>(event)
    const n = newRemoteNode(b)
    updateConfig(c => { c.cloud.nodes.push(n) })
    const publicKey = await nodePublicKey(n).catch((e) => { updateConfig(c => { c.cloud.nodes = c.cloud.nodes.filter(x => x.id !== n.id) }); throw e })
    audit(actorOf(event), 'cloud.node.create', n.id, { host: n.remote!.host, user: n.remote!.user })
    return { ...nodeView(getNode(n.id)), publicKey, authorize: publicKey ? `mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '${publicKey}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys` : null }
  })

  route('GET', '/cloud/nodes/:id', 'One node: settings, RAM use, connection, public key of the panel for it', async (_e, p) => {
    const n = getNode(p.id!)
    const publicKey = n.remote ? await nodePublicKey(n, false).catch(() => null) : null
    return { ...nodeView(n), publicKey, authorize: publicKey ? `mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '${publicKey}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys` : null }
  })

  route('POST', '/cloud/nodes/:id/install', 'Install or repair the craftdeck agent on a remote node over SSH (job) – running services are not touched', (event, p) => {
    const n = getNode(p.id!)
    if (!n.remote) throw createError({ statusCode: 400, statusMessage: 'the local node needs no installation' })
    if (runningJobs(n.id).length) throw createError({ statusCode: 409, statusMessage: `a job for node ${n.id} is running` })
    return startJob('node.install', n.id, actorOf(event), job => installNode(n.id, job))
  })

  route('POST', '/cloud/nodes/:id/update', 'Give a remote node the program version of the panel (job; happens on its own after a panel update)', (event, p) => {
    const n = getNode(p.id!)
    if (!n.remote?.installedAt) throw createError({ statusCode: 400, statusMessage: `node ${n.id} is not installed` })
    return startJob('node.update', n.id, actorOf(event), job => updateAgent(n, job).finally(() => markAgentUpdated(n.id)))
  })

  route('POST', '/cloud/nodes/:id/reconnect', 'Open the SSH connection of a remote node again now', (event, p) => {
    const n = getNode(p.id!)
    if (!n.remote) throw createError({ statusCode: 400, statusMessage: 'the local node has no connection' })
    reconnectNode(n.id)
    audit(actorOf(event), 'cloud.node.reconnect', n.id)
    return { ok: true }
  })

  route('POST', '/cloud/nodes/:id/reset-host-key', 'Forget the pinned SSH host key of a remote node (after it was reinstalled) – the next connection pins the new one', (event, p) => {
    const n = getNode(p.id!)
    if (!n.remote) throw createError({ statusCode: 400, statusMessage: 'the local node has no SSH host key' })
    resetHostKey(n)
    audit(actorOf(event), 'cloud.node.reset-host-key', n.id)
    return { ok: true }
  })

  route('DELETE', '/cloud/nodes/:id', 'Remove a remote node (no tasks or services on it; body: uninstall – also stop and remove its agent, the folder on the node stays)', async (event, p) => {
    const n = getNode(p.id!)
    const b = await body<{ uninstall?: boolean }>(event)
    deleteNode(n.id) // checks: not local, no tasks, no services
    audit(actorOf(event), 'cloud.node.delete', n.id, { uninstall: !!b.uninstall })
    if (b.uninstall && n.remote?.installedAt) return startJob('node.uninstall', n.id, actorOf(event), job => uninstallNode(n, job))
    disconnectNode(n.id)
    return { ok: true }
  })

  // ---------------------------------------------------------------- groups

  route('GET', '/cloud/groups', 'Groups', () => cloud().groups)

  route('POST', '/cloud/groups', 'Create a group (body: name, templates, jvmFlags, properties, fallback, maintenance, env, restart)', async (event) => {
    const b = await body<Partial<GroupEntry>>(event)
    if (cloud().groups.some(g => g.name === b.name)) throw createError({ statusCode: 409, statusMessage: 'group exists' })
    const g = validateGroup(b)
    saveGroup(g)
    networkChanged()
    audit(actorOf(event), 'cloud.group.create', g.name, g)
    return g
  })

  route('PUT', '/cloud/groups/:name', 'Change a group (same fields as create)', async (event, p) => {
    const g = validateGroup(await body<Partial<GroupEntry>>(event), getGroup(p.name!))
    saveGroup(g)
    networkChanged()
    audit(actorOf(event), 'cloud.group', g.name, g)
    return g
  })

  route('DELETE', '/cloud/groups/:name', 'Delete a group (not used by a task)', (event, p) => {
    deleteGroup(p.name!)
    audit(actorOf(event), 'cloud.group.delete', p.name!)
    return { ok: true }
  })

  // ---------------------------------------------------------------- tasks

  route('GET', '/cloud/tasks', 'Tasks', () => cloud().tasks)

  route('GET', '/cloud/tasks/:name', 'One task with its services', (_e, p) => {
    const t = getTask(p.name!)
    return { ...t, services: cloudOverview().services.filter(s => s.task === t.name) }
  })

  route('POST', '/cloud/tasks', 'Create a task (body: TaskEntry fields; Minecraft server tasks need eula: true)', async (event) => {
    const b = await body<Partial<TaskEntry> & { eula?: boolean }>(event)
    if (cloud().tasks.some(t => t.name.toLowerCase() === String(b.name || '').toLowerCase())) throw createError({ statusCode: 409, statusMessage: 'task exists' })
    if (!isProxyType(b.type ?? 'paper') && !b.staticServiceId && !b.eula) throw createError({ statusCode: 400, statusMessage: 'The Minecraft EULA must be accepted (eula: true, https://aka.ms/MinecraftEULA)' })
    const t = validateTask(b)
    saveTask(t)
    networkChanged()
    audit(actorOf(event), 'cloud.task.create', t.name, t)
    return t
  })

  route('PUT', '/cloud/tasks/:name', 'Change a task (fields of TaskEntry; applies to new services and on the next start)', async (event, p) => {
    const t = validateTask(await body<Partial<TaskEntry>>(event), getTask(p.name!))
    saveTask(t)
    // priority/warning settings of existing services follow the task
    updateConfig(c => { for (const s of c.servers) if (s.task === t.name && !t.staticServiceId) { s.priority = t.priority; if (t.stopWarningSeconds !== undefined) s.stopWarningSeconds = t.stopWarningSeconds } })
    networkChanged()
    audit(actorOf(event), 'cloud.task', t.name, t)
    return t
  })

  route('DELETE', '/cloud/tasks/:name', 'Delete a task (its dynamic services must be gone; static servers stay as plain servers)', (event, p) => {
    deleteTask(p.name!)
    audit(actorOf(event), 'cloud.task.delete', p.name!)
    return { ok: true }
  })

  route('POST', '/cloud/tasks/:name/launch', 'Start one more service of the task (job) – within maxServices and the RAM budget', (event, p) => {
    const t = getTask(p.name!)
    if (t.staticServiceId || t.staticDir) {
      const s = getConfig().servers.find(x => x.task === t.name)
      if (!s) throw createError({ statusCode: 404, statusMessage: 'the static service of this task is not registered' })
      return startJob('service.start', s.id, actorOf(event), job => startService(s, job))
    }
    const count = servicesOf(t.name).filter(s => s.desired === 'running').length + preparingFor(t.name)
    if (count >= t.maxServices) throw createError({ statusCode: 409, statusMessage: `${t.name} already has ${count} of max ${t.maxServices} services` })
    const fit = fitsBudget(t)
    if (!fit.ok) throw createError({ statusCode: 409, statusMessage: fit.reason! })
    return startJob('service.launch', t.name, actorOf(event), async (job) => {
      const s = await prepareService(t, job)
      await startService(s, job)
      return { id: s.id, port: s.port }
    })
  })

  route('POST', '/cloud/tasks/:name/stop-all', 'Stop all services of the task (job; dynamic ones are deleted; minServices is still enforced unless you set it to 0)', async (event, p) => {
    const t = getTask(p.name!)
    const b = await body<{ warnSeconds?: number }>(event)
    return startJob('task.stop-all', t.name, actorOf(event), async (job) => {
      for (const s of servicesOf(t.name)) {
        if (!pidOf(s)) continue
        await stopService(s, job, { warnSeconds: b.warnSeconds })
      }
    })
  })

  // ---------------------------------------------------------------- services

  route('GET', '/cloud/services', 'Services with state', () => cloudOverview().services)

  function service (id: string): ServerEntry {
    const s = getServer(id)
    if (!s.task) throw createError({ statusCode: 400, statusMessage: `${id} is not a service (no task)` })
    return s
  }

  route('POST', '/cloud/services/:id/start', 'Start a service (job)', (event, p) => {
    const s = service(p.id!)
    return startJob('service.start', s.id, actorOf(event), job => startService(s, job))
  })

  route('POST', '/cloud/services/:id/stop', 'Stop a service (job; dynamic services are deleted afterwards; body: warnSeconds)', async (event, p) => {
    const s = service(p.id!)
    const b = await body<{ warnSeconds?: number }>(event)
    return startJob('service.stop', s.id, actorOf(event), job => stopService(s, job, { warnSeconds: b.warnSeconds }))
  })

  route('POST', '/cloud/services/:id/restart', 'Restart a service (job; a dynamic service is replaced by a fresh one)', async (event, p) => {
    const s = service(p.id!)
    const b = await body<{ warnSeconds?: number }>(event)
    return startJob('service.restart', s.id, actorOf(event), async (job) => {
      if (!s.dynamic) return restartServer(s, job, b.warnSeconds)
      const t = getTask(s.task!)
      await stopService(s, job, { warnSeconds: b.warnSeconds })
      const n = await prepareService(t, job)
      await startService(n, job)
      return { replacedBy: n.id }
    })
  })

  route('POST', '/cloud/services/:id/delete', 'Delete a stopped service (dynamic: folder removed, static: folder archived) (job)', (event, p) => {
    const s = service(p.id!)
    return startJob('service.delete', s.id, actorOf(event), job => deleteService(s, job))
  })

  route('POST', '/cloud/services/:id/copy-to-template', 'Copy a service into a template (body: template, includes[], excludes[]) (job)', async (event, p) => {
    const s = getServer(p.id!)
    const b = await body<{ template: string; includes?: string[]; excludes?: string[] }>(event)
    parseRef(b.template)
    for (const x of [...(b.includes || []), ...(b.excludes || [])]) if (typeof x !== 'string' || x.includes('..') || x.startsWith('/')) throw createError({ statusCode: 400, statusMessage: 'includes/excludes: relative globs' })
    return startJob('service.copy-to-template', s.id, actorOf(event), job => copyToTemplate(s, b.template, b.includes || [], b.excludes || [], job))
  })

  // ---------------------------------------------------------------- templates

  route('GET', '/cloud/templates', 'Templates with size and use', () => listTemplates())

  route('POST', '/cloud/templates', 'Create a template (body: template "group/name", from: {serverId} | {template}) – copies are cleaned of secrets', async (event) => {
    const b = await body<{ template: string; from?: { serverId?: string; template?: string; excludes?: string[] } }>(event)
    const src = b.from?.serverId ? getServer(b.from.serverId) : null
    if (src && isRemote(src)) {
      // a service on a remote node: its agent stages a copy, the panel fetches it
      const excludes = (b.from!.excludes || []).map(x => String(x))
      for (const x of excludes) if (x.includes('..') || x.startsWith('/')) throw createError({ statusCode: 400, statusMessage: 'excludes: relative globs' })
      createTemplate(b.template)
      const job: Job = { id: 'inline', title: 'template.create', target: b.template, state: 'running', log: [], started: new Date().toISOString() }
      try {
        const files = await copyToTemplate(src, b.template, [], excludes, job)
        audit(actorOf(event), 'template.create', b.template, { from: b.from, files })
        return { ref: b.template, files, sanitized: [] }
      } catch (e) {
        rmSync(templateDir(b.template), { recursive: true, force: true })
        throw e
      }
    }
    const r = createTemplate(b.template, b.from)
    audit(actorOf(event), 'template.create', b.template, { from: b.from, files: r.files })
    return r
  })

  route('DELETE', '/cloud/templates/:group/:name', 'Delete a template (moved to ~/.craftdeck/archive/templates)', (event, p) => {
    const ref = `${p.group}/${p.name}`
    const dest = deleteTemplate(ref)
    audit(actorOf(event), 'template.delete', ref, { archived: dest })
    return { archived: dest }
  })

  const tref = (p: Params) => { const ref = `${p.group}/${p.name}`; const d = templateDir(ref); if (!existsSync(d)) throw createError({ statusCode: 404, statusMessage: `template ${ref} not found` }); return { ref, dir: d } }

  route('GET', '/cloud/templates/:group/:name/files', 'List a folder of a template (query: path)', (event, p) => {
    const { dir } = tref(p)
    const rel = String(getQuery(event).path || '')
    return { path: rel, entries: listDir(dir, rel) }
  })

  const noSecret = (rel: string) => { if (rel.replace(/\\/g, '/').split('/').some(seg => seg === '.craftdeck' || isSecretName(seg))) throw createError({ statusCode: 403, statusMessage: 'secret files are not kept in templates' }) }

  route('GET', '/cloud/templates/:group/:name/file', 'Read a text file of a template (query: path)', (event, p) => { const rel = String(getQuery(event).path || ''); noSecret(rel); return readText(tref(p).dir, rel) })

  route('PUT', '/cloud/templates/:group/:name/file', 'Write a text file of a template (body: path, content, expectedMtime) – backup first', async (event, p) => {
    const { ref } = tref(p)
    const b = await body<{ path: string; content: string; expectedMtime?: string }>(event)
    if (typeof b.content !== 'string') throw createError({ statusCode: 400, statusMessage: 'content required' })
    const rel = str(b.path, 'path', 500)
    noSecret(rel)
    if (/\.ya?ml$/i.test(rel)) { const d = (await import('yaml')).parseDocument(b.content); if (d.errors.length) throw createError({ statusCode: 422, statusMessage: 'YAML: ' + d.errors[0]!.message }) }
    if (/\.json$/i.test(rel)) { try { JSON.parse(b.content) } catch (e: any) { throw createError({ statusCode: 422, statusMessage: 'JSON: ' + e.message }) } }
    if (/\.toml$/i.test(rel)) { try { (await import('smol-toml')).parse(b.content) } catch (e: any) { throw createError({ statusCode: 422, statusMessage: 'TOML: ' + e.message }) } }
    const r = writeText(templateEntry(ref), rel, b.content, { expectedMtime: b.expectedMtime })
    audit(actorOf(event), 'template.file.write', ref, { path: rel })
    return { ok: true, backup: r.backup }
  })

  route('POST', '/cloud/templates/:group/:name/mkdir', 'Create a folder in a template (body: path)', async (event, p) => {
    const { dir, ref } = tref(p)
    const b = await body<{ path: string }>(event)
    const rel = checkNewPath(str(b.path, 'path', 300))
    noSecret(rel)
    const t = safePath(dir, rel)
    if (existsSync(t)) throw createError({ statusCode: 409, statusMessage: 'already exists' })
    mkdirSync(t, { recursive: true })
    audit(actorOf(event), 'template.mkdir', ref, { path: b.path })
    return { ok: true }
  })

  route('POST', '/cloud/templates/:group/:name/delete', 'Delete a file or folder of a template (body: path) – moved to the template backups', async (event, p) => {
    const { dir, ref } = tref(p)
    const b = await body<{ path: string }>(event)
    const rel = str(b.path, 'path', 500)
    if (safePath(dir, rel) === realpathSync(dir)) throw createError({ statusCode: 400, statusMessage: 'use DELETE /cloud/templates/:group/:name for the whole template' })
    const dest = backupTemplatePath(ref, rel)
    if (!dest) throw createError({ statusCode: 404, statusMessage: 'not found' })
    audit(actorOf(event), 'template.delete-path', ref, { path: rel, backup: dest })
    return { backup: dest }
  })

  route('POST', '/cloud/templates/:group/:name/rename', 'Rename/move inside a template (body: from, to)', async (event, p) => {
    const { dir, ref } = tref(p)
    const b = await body<{ from: string; to: string }>(event)
    const toRel = checkNewPath(str(b.to, 'to', 500), 'to')
    noSecret(toRel)
    // the source is checked like the target: a secret file must not be renamed into a readable one
    const fromRel = str(b.from, 'from', 500)
    noSecret(fromRel)
    const from = safePath(dir, fromRel), to = safePath(dir, toRel)
    noSecret(relative(realpathSync(dir), from))
    if (from === realpathSync(dir)) throw createError({ statusCode: 400, statusMessage: 'the template folder itself cannot be moved' })
    if (!existsSync(from)) throw createError({ statusCode: 404, statusMessage: 'not found' })
    if (existsSync(to)) throw createError({ statusCode: 409, statusMessage: 'target exists' })
    if (to.startsWith(from + sep)) throw createError({ statusCode: 400, statusMessage: 'a folder cannot be moved into itself' })
    mkdirSync(join(to, '..'), { recursive: true })
    renameSync(from, to)
    audit(actorOf(event), 'template.rename', ref, b)
    return { ok: true }
  })

  /**
   * Upload as raw request body (no multipart, streamed to disk). Query:
   *   mode=file     store as a file (path = folder, name = file name)
   *   mode=extract  ZIP: unpack into path (zip-slip safe)
   *   mode=world    ZIP with a world: level.dat is searched, the world format is checked, it is stored as path (default "world")
   */
  route('PUT', '/cloud/templates/:group/:name/upload', 'Upload into a template: raw body; query mode=file|extract|world, path, name', async (event, p) => {
    const { dir, ref } = tref(p)
    const q = getQuery(event)
    const mode = String(q.mode || 'file')
    const rel = String(q.path || '')
    const up = await receiveUpload(event)
    try {
      if (mode === 'file') {
        const name = String(q.name || '')
        if (/[/\\]/.test(name)) throw createError({ statusCode: 400, statusMessage: 'name: file name' })
        const relFile = checkNewPath(rel ? `${rel}/${name}` : name, 'name')
        noSecret(relFile)
        const target = safePath(dir, relFile)
        if (existsSync(target) && !lstatSync(target).isFile()) throw createError({ statusCode: 409, statusMessage: 'a folder with this name exists' })
        mkdirSync(join(target, '..'), { recursive: true })
        if (existsSync(target)) backupTemplatePath(ref, relFile)
        renameSync(up.file, target)
        audit(actorOf(event), 'template.upload', ref, { path: rel, name, bytes: up.bytes })
        return { ok: true, bytes: up.bytes }
      }
      if (mode === 'extract') {
        const staging = join(CACHE_DIR, 'uploads', basename(up.file) + '-x')
        const r = await extractZip(up.file, staging)
        sanitizeTemplate(staging)
        const n = copyTree(staging, safePath(dir, rel))
        rmSync(staging, { recursive: true, force: true })
        audit(actorOf(event), 'template.upload-zip', ref, { path: rel, files: n, skipped: r.skipped.length })
        return { ok: true, files: n, skipped: r.skipped }
      }
      if (mode === 'world') {
        const worldName = rel || 'world'
        if (!/^[\w][\w.\-]{0,60}$/.test(worldName)) throw createError({ statusCode: 400, statusMessage: 'path: world folder name' })
        const staging = join(CACHE_DIR, 'uploads', basename(up.file) + '-w')
        try {
          await extractZip(up.file, staging)
          const root = findWorldRoot(staging)
          if (!root) throw createError({ statusCode: 422, statusMessage: 'No level.dat found in the archive – is it a Minecraft world?' })
          const task = cloud().tasks.find(t => t.templates.includes(ref))
          const check = checkWorld(root, task?.version || templateEntry(ref).mcVersion || '26.3')
          if (!check.ok) throw createError({ statusCode: 422, statusMessage: check.warnings.join('; ') })
          rmSync(join(root, 'session.lock'), { force: true })
          const backup = backupTemplatePath(ref, worldName)
          renameSync(root, safePath(dir, worldName))
          audit(actorOf(event), 'template.world', ref, { world: worldName, dataVersion: check.dataVersion, backup })
          return { ok: true, world: worldName, check, previous: backup }
        } finally {
          rmSync(staging, { recursive: true, force: true })
        }
      }
      throw createError({ statusCode: 400, statusMessage: 'mode: file|extract|world' })
    } finally {
      rmSync(up.file, { force: true })
    }
  })

  route('GET', '/cloud/templates/:group/:name/download', 'Download a template (or query path) as ZIP', async (event, p) => {
    const { dir, ref } = tref(p)
    const sub = String(getQuery(event).path || '')
    noSecret(sub)
    sanitizeTemplate(dir) // nothing secret can be in a template, also not after a manual copy
    const zip = await zipFolder(dir, sub)
    removeLater(zip)
    setHeader(event, 'content-type', 'application/zip')
    setHeader(event, 'content-length', String(statSync(zip).size))
    setHeader(event, 'content-disposition', `attachment; filename="${(ref + (sub ? '-' + sub : '')).replace(/[^\w.-]+/g, '-')}.zip"`)
    return sendStream(event, createReadStream(zip))
  })

  route('POST', '/cloud/templates/:group/:name/modrinth', 'Install a Modrinth plugin into a template (body: project, version?) (job)', async (event, p) => {
    const { ref } = tref(p)
    const b = await body<{ project: string; version?: string; mcVersion?: string }>(event)
    const e = templateEntry(ref)
    if (b.mcVersion) { if (!/^[\w.\-]{1,20}$/.test(b.mcVersion)) throw createError({ statusCode: 400, statusMessage: 'mcVersion' }); e.mcVersion = b.mcVersion }
    mkdirSync(join(e.dir, 'plugins'), { recursive: true })
    return startJob('template.modrinth', ref, actorOf(event), job => modrinthInstall(e, str(b.project, 'project', 64), job, b.version))
  })

  route('GET', '/cloud/templates/:group/:name/world-check', 'Check the worlds of a template (level.dat, version, layout)', (_e, p) => {
    const { dir, ref } = tref(p)
    const task = cloud().tasks.find(t => t.templates.includes(ref))
    const out: Record<string, WorldCheck> = {}
    for (const n of listDir(dir, '').filter(x => x.type === 'dir')) if (existsSync(join(dir, n.name, 'level.dat'))) out[n.name] = checkWorld(join(dir, n.name), task?.version)
    return out
  })
}

