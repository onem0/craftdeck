// Server routes: lifecycle, console, logs, players, server.properties, files, JVM, priority, autostart, updates.
import { createReadStream, existsSync, openSync, readSync, closeSync, readdirSync, statSync, readFileSync, realpathSync, mkdirSync, renameSync, copyFileSync, rmSync, chmodSync, lstatSync } from 'node:fs'
import { join, relative, dirname, sep } from 'node:path'
import { gunzipSync } from 'node:zlib'

export function registerServerRoutes (): void {
  route('GET', '/servers', 'All servers with status', () => allStatus())

  route('GET', '/servers/:id', 'One server with status, JVM and priority', async (_e, p) => {
    const s = getServer(p.id!)
    const rn = remoteNodeOf(s)
    if (rn) {
      const host = nodeLinkInfo(rn)?.host
      return { ...(await serverStatus(s)), jvm: jvmOf(s), priority: s.priority || null, priorityNow: null, cpuCount: host?.cpus ?? null, stopWarningSeconds: s.stopWarningSeconds ?? getConfig().network.defaultStopWarningSeconds }
    }
    return { ...(await serverStatus(s)), jvm: readJvm(s.dir), priority: s.priority || null, priorityNow: await currentPriority(s.tmux), cpuCount: cpuCount(), stopWarningSeconds: s.stopWarningSeconds ?? getConfig().network.defaultStopWarningSeconds }
  })

  route('POST', '/servers/:id/start', 'Start (job)', (event, p) => {
    const s = getServer(p.id!)
    return startJob('server.start', s.id, actorOf(event), job => startServer(s, job))
  })

  route('POST', '/servers/:id/stop', 'Stop; with players online: announce + wait (body: warnSeconds) (job)', async (event, p) => {
    const s = getServer(p.id!)
    const b = await body<{ warnSeconds?: number }>(event)
    return startJob('server.stop', s.id, actorOf(event), job => stopServer(s, job, { warnSeconds: b.warnSeconds }))
  })

  route('POST', '/servers/:id/kill', 'Force stop: kills the process at once (SIGKILL) – for a server that does not react to stop; unsaved data is lost. A waiting stop/restart job goes on', async (event, p) => {
    const s = getServer(p.id!)
    const { pid } = await killServer(s)
    audit(actorOf(event), 'server.kill', s.id, { pid })
    return { ok: true, pid }
  })

  route('POST', '/servers/:id/restart', 'Restart; with players online: announce + wait (body: warnSeconds) (job)', async (event, p) => {
    const s = getServer(p.id!)
    const b = await body<{ warnSeconds?: number }>(event)
    return startJob('server.restart', s.id, actorOf(event), job => restartServer(s, job, b.warnSeconds))
  })

  route('POST', '/servers/:id/command', 'Run a console command (Paper: RCON with output, Velocity: console)', async (event, p) => {
    const s = getServer(p.id!)
    const b = await body<{ command?: string; console?: boolean }>(event)
    const cmd = str(b.command, 'command', 4000)
    const output = b.console ? (await sendConsole(s, cmd), null) : await command(s, cmd)
    audit(actorOf(event), 'server.command', s.id, { command: cmd })
    return { output }
  })

  // ---------------------------------------------------------------- logs

  function logPath (s: ServerEntry, name = 'latest.log'): string {
    if (!/^[\w.\-]+\.log(\.gz)?$/.test(name)) throw createError({ statusCode: 400, statusMessage: 'Invalid log name' })
    return join(s.dir, 'logs', name)
  }

  route('GET', '/servers/:id/logs', 'Log files (archive)', (_e, p) => {
    const s = getServer(p.id!)
    const dir = join(s.dir, 'logs')
    if (!existsSync(dir)) return []
    return readdirSync(dir).filter(f => /\.log(\.gz)?$/.test(f)).map((f) => {
      const st = statSync(join(dir, f))
      return { name: f, size: st.size, mtime: st.mtime.toISOString() }
    }).sort((a, b) => b.mtime.localeCompare(a.mtime))
  })

  route('GET', '/servers/:id/logs/:name', 'Content of a log file (gz is unpacked; query tail=N lines)', (event, p) => {
    const s = getServer(p.id!)
    const f = logPath(s, p.name)
    if (!existsSync(f)) throw createError({ statusCode: 404, statusMessage: 'Log not found' })
    if (statSync(f).size > 50 * 1024 * 1024) throw createError({ statusCode: 413, statusMessage: 'Log too large' })
    let text = p.name!.endsWith('.gz') ? gunzipSync(readFileSync(f)).toString('utf8') : readFileSync(f, 'utf8')
    const tail = Number(getQuery(event).tail)
    if (tail > 0) text = text.split('\n').slice(-tail).join('\n')
    setHeader(event, 'content-type', 'text/plain; charset=utf-8')
    return text
  })

  route('GET', '/servers/:id/console/stream', 'Live console (server-sent events, follows logs/latest.log)', (event, p) => {
    const s = getServer(p.id!)
    const f = logPath(s)
    const stream = createEventStream(event)
    let pos = 0
    let ino = 0
    let closed = false
    const readNew = async () => {
      if (closed || !existsSync(f)) return
      const st = statSync(f)
      if (st.ino !== ino || st.size < pos) { // rotated (server restart) or truncated
        if (ino) await stream.push({ event: 'rotate', data: '' })
        ino = st.ino
        pos = Math.max(0, st.size - 48 * 1024)
      }
      if (st.size === pos) return
      const len = Math.min(st.size - pos, 512 * 1024)
      const buf = Buffer.alloc(len)
      const fd = openSync(f, 'r')
      readSync(fd, buf, 0, len, pos)
      closeSync(fd)
      pos += len
      const text = buf.toString('utf8')
      await stream.push({ event: 'log', data: JSON.stringify(text) })
    }
    const timer = setInterval(() => { readNew().catch(() => {}) }, 700)
    readNew().catch(() => {})
    stream.onClosed(() => { closed = true; clearInterval(timer) })
    return stream.send()
  })

  // ---------------------------------------------------------------- players

  const PLAYER = /^[A-Za-z0-9_]{1,16}$/
  route('POST', '/servers/:id/players/:player/:action', 'Player action: kick|ban|pardon|op|deop|whitelist-add|whitelist-remove|gamemode (body: reason, mode)', async (event, p) => {
    const s = getServer(p.id!)
    if (!isGameServer(s)) throw createError({ statusCode: 400, statusMessage: 'Player actions run on Minecraft servers (not on the proxy)' })
    const name = p.player!
    if (!PLAYER.test(name)) throw createError({ statusCode: 400, statusMessage: 'Invalid player name' })
    const b = await body<{ reason?: string; mode?: string }>(event)
    const reason = b.reason ? ' ' + oneLine(b.reason, 200) : ''
    const cmds: Record<string, string> = {
      kick: `kick ${name}${reason}`,
      ban: `ban ${name}${reason}`,
      pardon: `pardon ${name}`,
      op: `op ${name}`,
      deop: `deop ${name}`,
      'whitelist-add': `whitelist add ${name}`,
      'whitelist-remove': `whitelist remove ${name}`
    }
    let cmd = cmds[p.action!]
    if (p.action === 'gamemode') {
      if (!['survival', 'creative', 'adventure', 'spectator'].includes(String(b.mode))) throw createError({ statusCode: 400, statusMessage: 'mode: survival|creative|adventure|spectator' })
      cmd = `gamemode ${b.mode} ${name}`
    }
    if (!cmd) throw createError({ statusCode: 400, statusMessage: 'Unknown action' })
    // RCON when the server has it, otherwise the console (servers on all interfaces have no RCON)
    const output = await command(s, cmd)
    audit(actorOf(event), `player.${p.action}`, s.id, { player: name, reason: b.reason, mode: b.mode })
    return { output }
  })

  route('GET', '/servers/:id/access', 'Ops, whitelist, bans (from the JSON files)', (_e, p) => {
    const s = getServer(p.id!)
    const read = (f: string) => { try { return JSON.parse(readFileSync(join(s.dir, f), 'utf8')) } catch { return [] } }
    return {
      ops: read('ops.json'),
      whitelist: read('whitelist.json'),
      bannedPlayers: read('banned-players.json'),
      bannedIps: read('banned-ips.json').length,
      whitelistEnabled: readProperties(s.dir)['white-list'] === 'true'
    }
  })

  route('POST', '/servers/:id/whitelist', 'Whitelist on/off (body: enabled)', async (event, p) => {
    const s = getServer(p.id!)
    const b = await body<{ enabled: boolean }>(event)
    const out = await command(s, `whitelist ${b.enabled ? 'on' : 'off'}`)
    audit(actorOf(event), 'server.whitelist', s.id, { enabled: b.enabled })
    return { output: out }
  })

  // ---------------------------------------------------------------- server.properties

  route('GET', '/servers/:id/properties', 'server.properties as key/value + raw text', (_e, p) => {
    const s = getServer(p.id!)
    const f = join(s.dir, 'server.properties')
    if (!existsSync(f)) throw createError({ statusCode: 404, statusMessage: 'server.properties not found' })
    const raw = readFileSync(f, 'utf8')
    const values = propsToObject(parseProperties(raw))
    if (values['rcon.password']) values['rcon.password'] = '********'
    if (values['management-server-secret']) values['management-server-secret'] = '********'
    return { values, raw: raw.replace(/^(rcon\.password|management-server-secret)=.*$/gm, '$1=********'), mtime: statSync(f).mtime.toISOString() }
  })

  route('PUT', '/servers/:id/properties', 'Change server.properties keys (body: {changes:{key:value}}) – restart needed', async (event, p) => {
    const s = getServer(p.id!)
    const b = await body<{ changes: Record<string, string | null> }>(event)
    if (!b.changes || typeof b.changes !== 'object') throw createError({ statusCode: 400, statusMessage: 'changes required' })
    const changes: Record<string, string | null> = {}
    for (const [k, v] of Object.entries(b.changes)) {
      if (!/^[a-z0-9.\-]{1,64}$/.test(k)) throw createError({ statusCode: 400, statusMessage: `Invalid key ${k}` })
      if ((k === 'rcon.password' || k === 'management-server-secret') && v === '********') continue
      changes[k] = v === null ? null : oneLine(String(v), 2000)
    }
    const f = join(s.dir, 'server.properties')
    writeServerFile(s, f, updatePropertiesText(readFileSync(f, 'utf8'), changes))
    pendingRestart.add(s.id)
    audit(actorOf(event), 'server.properties', s.id, { keys: Object.keys(changes) })
    return { ok: true, restartRequired: true }
  })

  // ---------------------------------------------------------------- files

  route('GET', '/servers/:id/files', 'List a directory inside the server (query: path)', (event, p) => {
    const s = getServer(p.id!)
    const rel = String(getQuery(event).path || '')
    return { path: rel, entries: listDir(s.dir, rel).filter(e => rel || e.type === 'file' || !isHiddenTop(e.name) || true) }
  })

  route('GET', '/servers/:id/file', 'Read a text file (query: path)', (event, p) => {
    const s = getServer(p.id!)
    return readText(s.dir, String(getQuery(event).path || ''))
  })

  route('PUT', '/servers/:id/file', 'Write a text file (body: path, content, expectedMtime) – backup is made first', async (event, p) => {
    const s = getServer(p.id!)
    const b = await body<{ path: string; content: string; expectedMtime?: string }>(event)
    if (typeof b.content !== 'string') throw createError({ statusCode: 400, statusMessage: 'content required' })
    const rel = str(b.path, 'path', 500)
    // syntax check for structured files
    if (/\.ya?ml$/i.test(rel)) { const d = (await import('yaml')).parseDocument(b.content); if (d.errors.length) throw createError({ statusCode: 422, statusMessage: 'YAML: ' + d.errors[0]!.message }) }
    if (/\.json$/i.test(rel)) { try { JSON.parse(b.content) } catch (e: any) { throw createError({ statusCode: 422, statusMessage: 'JSON: ' + e.message }) } }
    if (/\.toml$/i.test(rel)) { try { (await import('smol-toml')).parse(b.content) } catch (e: any) { throw createError({ statusCode: 422, statusMessage: 'TOML: ' + e.message }) } }
    const r = writeText(s, rel, b.content, { expectedMtime: b.expectedMtime })
    audit(actorOf(event), 'file.write', s.id, { path: rel, backup: r.backup })
    return { ok: true, backup: r.backup }
  })

  // file manager: new folder, delete (into the backups), rename/move, upload

  /** A path inside the server that the file manager may change: not the directory itself, nothing secret. */
  const managed = (s: ServerEntry, rel: string) => {
    const root = realpathSync(s.dir)
    const abs = safePath(s.dir, rel)
    if (abs === root) throw createError({ statusCode: 400, statusMessage: 'Not possible for the server directory itself' })
    if (isSecretPath(rel) || isSecretPath(relative(root, abs))) throw createError({ statusCode: 403, statusMessage: 'Secret files cannot be changed in the panel' })
    return { root, abs }
  }
  /** Worlds of a running server are not moved away under it. */
  const notLiveWorld = (s: ServerEntry, abs: string) => {
    if (existsSync(join(abs, 'level.dat')) && javaPid(s.dir)) throw createError({ statusCode: 409, statusMessage: `This is a world of the running server – stop ${s.name} first` })
  }

  route('POST', '/servers/:id/mkdir', 'Create a folder (body: path)', async (event, p) => {
    const s = getServer(p.id!)
    const b = await body<{ path: string }>(event)
    const rel = checkNewPath(str(b.path, 'path', 500))
    const { abs } = managed(s, rel)
    if (existsSync(abs)) throw createError({ statusCode: 409, statusMessage: 'Already exists' })
    mkdirSync(abs, { recursive: true })
    audit(actorOf(event), 'file.mkdir', s.id, { path: rel })
    return { ok: true }
  })

  route('POST', '/servers/:id/delete', 'Delete a file or folder (body: path) – it is moved to ~/.craftdeck/backups/files', async (event, p) => {
    const s = getServer(p.id!)
    const b = await body<{ path: string }>(event)
    const rel = str(b.path, 'path', 500)
    const { root, abs } = managed(s, rel)
    if (!existsSync(abs)) throw createError({ statusCode: 404, statusMessage: 'Not found' })
    notLiveWorld(s, abs)
    const backup = moveToBackup(s.id, root, abs)
    audit(actorOf(event), 'file.delete', s.id, { path: rel, backup })
    return { backup }
  })

  route('POST', '/servers/:id/rename', 'Rename or move a file or folder (body: from, to)', async (event, p) => {
    const s = getServer(p.id!)
    const b = await body<{ from: string; to: string }>(event)
    const from = managed(s, str(b.from, 'from', 500)).abs
    const to = managed(s, checkNewPath(str(b.to, 'to', 500), 'to')).abs
    if (!existsSync(from)) throw createError({ statusCode: 404, statusMessage: 'Not found' })
    if (existsSync(to)) throw createError({ statusCode: 409, statusMessage: 'The target already exists' })
    if (to.startsWith(from + sep)) throw createError({ statusCode: 400, statusMessage: 'A folder cannot be moved into itself' })
    notLiveWorld(s, from)
    mkdirSync(dirname(to), { recursive: true })
    renameSync(from, to)
    audit(actorOf(event), 'file.rename', s.id, { from: b.from, to: b.to })
    return { ok: true }
  })

  route('PUT', '/servers/:id/upload', 'Upload a file: raw body; query path (folder), name – an existing file is backed up first', async (event, p) => {
    const s = getServer(p.id!)
    const q = getQuery(event)
    const name = String(q.name || ''), folder = String(q.path || '')
    if (/[/\\]/.test(name)) throw createError({ statusCode: 400, statusMessage: 'name: a file name without folder' })
    const rel = checkNewPath(folder ? `${folder}/${name}` : name, 'name')
    const { root, abs } = managed(s, rel)
    if (existsSync(abs) && !lstatSync(abs).isFile()) throw createError({ statusCode: 409, statusMessage: 'A folder with this name exists' })
    const up = await receiveUpload(event)
    try {
      const mode = existsSync(abs) ? statSync(abs).mode & 0o777 : 0o644
      const backup = backupFile(s.id, abs, root)
      mkdirSync(dirname(abs), { recursive: true })
      try { renameSync(up.file, abs) } catch (e: any) {
        if (e?.code !== 'EXDEV') throw e
        copyFileSync(up.file, abs) // panel home and server directory on different file systems
      }
      chmodSync(abs, mode)
      audit(actorOf(event), 'file.upload', s.id, { path: rel, bytes: up.bytes, backup })
      return { ok: true, bytes: up.bytes, backup }
    } finally {
      rmSync(up.file, { force: true })
    }
  })

  route('GET', '/servers/:id/download', 'Download a file, or a folder as ZIP, from the server directory (query: path)', async (event, p) => {
    const s = getServer(p.id!)
    const rel = String(getQuery(event).path || '')
    if (isSecretPath(rel)) throw createError({ statusCode: 403, statusMessage: 'Secret files cannot be downloaded' })
    const f = safePath(s.dir, rel)
    const root = realpathSync(s.dir)
    if (!existsSync(f)) throw createError({ statusCode: 404, statusMessage: 'Not found' })
    if (isSecretPath(relative(root, f))) throw createError({ statusCode: 403, statusMessage: 'Secret files cannot be downloaded' })
    if (statSync(f).isDirectory()) {
      // secret files inside the folder are left out of the ZIP
      const zip = await zipFolder(s.dir, rel, abs => isSecretPath(relative(root, abs)))
      removeLater(zip)
      setHeader(event, 'content-type', 'application/zip')
      setHeader(event, 'content-length', statSync(zip).size)
      setHeader(event, 'content-disposition', `attachment; filename="${(s.id + (rel ? '-' + rel : '')).replace(/[^\w.-]+/g, '-')}.zip"`)
      return sendStream(event, createReadStream(zip))
    }
    if (!statSync(f).isFile()) throw createError({ statusCode: 404, statusMessage: 'Not found' })
    setHeader(event, 'content-type', 'application/octet-stream')
    setHeader(event, 'content-disposition', `attachment; filename="${f.split('/').pop()!.replace(/"/g, '')}"`)
    return sendStream(event, createReadStream(f))
  })

  // ---------------------------------------------------------------- JVM, priority, autostart

  route('PUT', '/servers/:id/jvm', 'JVM settings in start.sh (body: xms, xmx, flags[]) – restart needed', async (event, p) => {
    const s = getServer(p.id!)
    const b = await body<{ xms: string | null; xmx: string | null; flags: string[] }>(event)
    if (!Array.isArray(b.flags)) throw createError({ statusCode: 400, statusMessage: 'flags: list' })
    const r = writeJvm(s, { xms: b.xms || null, xmx: b.xmx || null, flags: b.flags })
    pendingRestart.add(s.id)
    audit(actorOf(event), 'server.jvm', s.id, b)
    return r
  })

  route('PUT', '/servers/:id/priority', 'CPU cores / weight / MemoryLow (body: cpus, weight, memoryLow) – applied immediately', async (event, p) => {
    const s = getServer(p.id!)
    const b = await body<PriorityConfig>(event)
    const pr: PriorityConfig = {}
    if (b.cpus) { if (!/^[0-9,\-]+$/.test(b.cpus)) throw createError({ statusCode: 400, statusMessage: 'cpus like 0,1 or 2-3' }); pr.cpus = b.cpus }
    if (b.weight !== undefined && b.weight !== null) { const w = Number(b.weight); if (!(w >= 1 && w <= 10000)) throw createError({ statusCode: 400, statusMessage: 'weight 1..10000' }); pr.weight = w }
    if (b.memoryLow) { if (!/^\d+[KMGT]?$/.test(b.memoryLow)) throw createError({ statusCode: 400, statusMessage: 'memoryLow like 1G' }); pr.memoryLow = b.memoryLow }
    updateConfig((c) => { c.servers.find(x => x.id === s.id)!.priority = pr })
    audit(actorOf(event), 'server.priority', s.id, pr)
    const rn = remoteNodeOf(s)
    if (rn) {
      // the node applies it to its own processes
      await pushNodeConfig(rn)
      return agentRequest(rn, 'POST', '/priority/apply', {})
    }
    return applyPriority()
  })

  route('POST', '/priority/apply', 'Apply all CPU/RAM priorities (servers and extra tmux sessions)', (event) => {
    audit(actorOf(event), 'priority.apply', null)
    return applyPriority()
  })

  route('PUT', '/servers/:id/settings', 'Panel settings of a server (body: name, autostart, stopWarningSeconds)', async (event, p) => {
    const s = getServer(p.id!)
    const b = await body<{ name?: string; autostart?: boolean; stopWarningSeconds?: number }>(event)
    updateConfig((c) => {
      const e = c.servers.find(x => x.id === s.id)!
      if (b.name !== undefined) e.name = oneLine(b.name, 60)
      if (b.autostart !== undefined) e.autostart = !!b.autostart
      if (b.stopWarningSeconds !== undefined) e.stopWarningSeconds = Math.max(0, Math.min(600, Number(b.stopWarningSeconds) || 0))
    })
    audit(actorOf(event), 'server.settings', s.id, b)
    return getServer(s.id)
  })

  // ---------------------------------------------------------------- updates (Paper / Velocity)

  route('GET', '/servers/:id/update', 'Build check of the server jar (Paper, Purpur, Folia, Velocity)', (_e, p) => updateInfo(getServer(p.id!)))

  route('POST', '/servers/:id/update', 'Install the latest stable build of the same version (old jar kept) (job)', async (event, p) => {
    const s = getServer(p.id!)
    const b = await body<{ build?: number }>(event)
    return startJob('server.update', s.id, actorOf(event), job => updateJar(s, job, b.build))
  })


  route('POST', '/servers/register', 'Register an existing server directory (body: id, name, type paper|purpur|folia|fabric|vanilla|velocity, role, dir, tmux, port, velocityName?)', async (event) => {
    const b = await body<Partial<ServerEntry>>(event)
    const e = registerExisting(b)
    audit(actorOf(event), 'server.register', e.id, e)
    return e
  })

  route('DELETE', '/servers/:id/registry', 'Unregister a server from the panel (files and process are not touched)', (event, p) => {
    const s = getServer(p.id!)
    localDir(s, 'unregistering it (delete the service in the cloud instead)')
    updateConfig((c) => { c.servers = c.servers.filter(x => x.id !== s.id) })
    audit(actorOf(event), 'server.unregister', s.id)
    return { ok: true }
  })

  // ---------------------------------------------------------------- wizard / removal

  route('GET', '/wizard/options', 'Data for the new-server wizard (server software, Paper versions, free ports)', async () => {
    const paperVersions = (await softwareVersions('paper').catch(() => [] as string[])).slice(0, 30)
    return { software: softwareList().filter(s => s.kind === 'server'), paperVersions, ...suggestPorts(), baseDir: expandHome(getConfig().network.newServerBaseDir), proxy: !!proxyServer() }
  })

  route('GET', '/software', 'Server software craftdeck can run (type, label, proxy support, bridge, plugins/mods)', () => softwareList())

  route('GET', '/software/:type/versions', 'Versions of a server software, newest first (Vanilla/Fabric: releases)', async (_e, p) => {
    if (!isServerType(p.type)) throw createError({ statusCode: 404, statusMessage: `Unknown server software: ${p.type}` })
    return { type: p.type, versions: (await softwareVersions(p.type)).slice(0, 60) }
  })

  route('POST', '/servers', 'Create a new server (wizard; body: id, name, type paper|purpur|folia|fabric|vanilla, mcVersion, memory, …) (job)', async (event) => {
    const b = await body<NewServerInput>(event)
    return createServer(b, actorOf(event))
  })

  route('DELETE', '/servers/:id', 'Remove a server: stop, unregister, archive the directory (body: confirm = id) (job)', async (event, p) => {
    const b = await body<{ confirm?: string }>(event)
    return removeServer(p.id!, String(b.confirm || ''), actorOf(event))
  })
}
