// Routes of a node agent (CRAFTDECK_ROLE=agent) – only registered there, only reachable with the agent token from
// 127.0.0.1 (the panel's SSH tunnel). See utils/agent.ts.

export function registerAgentRoutes (): void {
  route('GET', '/agent/hello', 'Node agent: program version, machine', () => agentHello())

  route('GET', '/agent/state', 'Node agent: processes, ports and files of its services', () => agentState())

  route('PUT', '/agent/config', 'Node agent: configuration of this node from the panel (tasks, groups, services, permissions, secrets)', async (event) => {
    return applyAgentConfig(await body<AgentConfigPayload>(event))
  })

  const svc = (p: Params) => getServer(p.id!)

  route('POST', '/agent/services/:id/build', 'Node agent: build the folder of a registered service (job)', (event, p) => {
    const s = svc(p)
    return startJob('service.build', s.id, actorOf(event), job => agentBuild(s.id, job))
  })

  route('POST', '/agent/services/:id/start', 'Node agent: start a service (body: token) (job)', async (event, p) => {
    const s = svc(p)
    const b = await body<{ token: string }>(event)
    return startJob('service.start', s.id, actorOf(event), job => agentStart(s.id, b.token, job))
  })

  route('POST', '/agent/services/:id/stop', 'Node agent: stop a service (body: warnSeconds, reason) (job)', async (event, p) => {
    const s = svc(p)
    const b = await body<{ warnSeconds?: number; reason?: 'restart' | 'stop' }>(event)
    const warn = Math.max(0, Math.min(3600, Number(b.warnSeconds) || 0))
    return startJob('service.stop', s.id, actorOf(event), job => stopServer(s, job, { warnSeconds: warn, reason: b.reason === 'restart' ? 'restart' : 'stop' }))
  })

  route('POST', '/agent/services/:id/kill', 'Node agent: force stop (SIGKILL)', (_e, p) => killServer(svc(p)))

  route('POST', '/agent/services/:id/command', 'Node agent: console or RCON command (body: command, mode auto|console|rcon)', async (event, p) => {
    const s = svc(p)
    const b = await body<{ command?: string; mode?: string }>(event)
    const cmd = str(b.command, 'command', 4000)
    if (b.mode === 'console') { await sendConsole(s, cmd); return { output: null } }
    if (b.mode === 'rcon') return { output: await rcon(s, cmd) }
    return { output: await command(s, cmd) }
  })

  route('POST', '/agent/services/:id/remove', 'Node agent: a stopped service goes (body: deployments) – staged deployments, folder deleted (dynamic)', async (event, p) => {
    const b = await body<{ deployments?: { template: string; includes?: string[]; excludes?: string[] }[] }>(event)
    return agentRemove(svc(p).id, b.deployments || [])
  })

  route('POST', '/agent/services/:id/archive', 'Node agent: archive the folder of a stopped static service', (_e, p) => agentArchive(svc(p).id))

  route('POST', '/agent/services/:id/stage', 'Node agent: copy a service into a staging folder for a template (body: includes, excludes) (job)', async (event, p) => {
    const s = svc(p)
    const b = await body<{ includes?: string[]; excludes?: string[] }>(event)
    return startJob('service.stage', s.id, actorOf(event), job => agentStage(s.id, b, job))
  })

  route('POST', '/agent/staging/clean', 'Node agent: delete a staging folder (body: dir)', async (event) => {
    agentCleanStaging((await body<{ dir: string }>(event)).dir)
    return { ok: true }
  })

  route('POST', '/agent/cleanup', 'Node agent: remove leftover service and staging folders', () => agentCleanup())

  route('POST', '/agent/backup/run', 'Node agent: back up a service of this node straight to a target (body: service, work, rclone) (job)', async (event) => {
    const b = await body<{ service?: string; work?: BackupWork; rclone?: string | null }>(event)
    const s = getServer(String(b.service))
    return startJob('backup.node', s.id, actorOf(event), job => agentBackupRun(b, job))
  })

  route('POST', '/agent/backup/restore', 'Node agent: restore a backup into a stopped service of this node (body: service, work, rclone, keepOld) (job)', async (event) => {
    const b = await body<{ service?: string; work?: RestoreWork; rclone?: string | null; keepOld?: boolean }>(event)
    const s = getServer(String(b.service))
    return startJob('backup.node-restore', s.id, actorOf(event), job => agentBackupRestore(b, job))
  })
}
