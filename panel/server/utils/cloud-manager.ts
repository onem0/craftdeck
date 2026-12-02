// The service manager: every few seconds it compares what should run with what runs.
// - keeps minServices of dynamic tasks running (while the proxy runs, or always with autostart)
// - services that stop on their own (crash or a stop command in their console) follow their restart policy:
//   dynamic ones are replaced by a fresh service from the templates, static ones are restarted
//   (always / on-crash / never, delay, at most N restarts per time window, behaviour in maintenance)
// - autoscaling of dynamic tasks within the node's RAM budget
// - pushes the network view to the bridge plugins (SDK event stream)
// The manager never touches servers without a task, and it never stops a server because the panel restarts.

const INTERVAL = 5000
let timer: ReturnType<typeof setInterval> | null = null
let running = false
let lastRegistry = ''
const emptySince = new Map<string, number>()
const crashLog = new Map<string, number[]>() // service id -> crash times (static restarts back-off)
const lastSeenAlive = new Map<string, number>()
const startBlockedUntil = new Map<string, number>() // task -> time (after a failed start)
const restartDue = new Map<string, number>() // service -> time of the delayed restart
const replacements = new Map<string, number>() // task -> dynamic services to replace
const launching = new Set<string>() // tasks with a launch job in progress
const SYSTEM: Actor = { source: 'system', actor: 'cloud' }

export interface CloudEvent { t: number; level: 'info' | 'warn'; msg: string }
const events: CloudEvent[] = []
function event (level: CloudEvent['level'], msg: string): void {
  events.push({ t: Date.now(), level, msg })
  if (events.length > 200) events.shift()
  console.log(`[craftdeck] cloud: ${msg}`)
}
export function cloudEvents (): CloudEvent[] {
  return events.slice(-100)
}

export function startCloudManager (): void {
  if (timer) return
  const removed = cleanupOrphans()
  for (const r of removed) event('info', `removed leftover service folder ${r}`)
  timer = setInterval(() => { tick().catch(e => event('warn', `manager: ${e.message}`)) }, INTERVAL)
  setTimeout(() => { tick().catch(() => {}) }, 1500)
}

function proxyRunning (): boolean {
  const p = proxyServer()
  return !!p && !!javaPid(p.dir)
}

async function tick (): Promise<void> {
  if (running) return
  running = true
  try {
    // 0. what runs on the remote nodes (their agents answer through the SSH connections) – a slow node does not hold
    //    up the services of this machine: its answer is used by a later tick
    await Promise.race([refreshRemoteNodes(), sleep(5000)])
    const c = getConfig()
    const services = c.servers.filter(s => s.task)
    // 1. services that stopped on their own (crash, /stop in the console): restart policy
    for (const s of services) {
      if (serviceOps.has(s.id)) continue
      // a node that does not answer: its services may well run – nothing is decided about them until it is back
      // (and nothing on a state the node reported before the last start/stop of the service)
      if (!serverKnown(s) || !remoteStateFresh(s)) continue
      const alive = !!pidOf(s)
      if (alive) { lastSeenAlive.set(s.id, Date.now()); continue }
      if (s.desired !== 'running') {
        if (s.dynamic) {
          // stopped from the panel/CLI (also through the normal server page): deployments, then delete
          event('info', `${s.id} stopped – removing the dynamic service`)
          await removeDynamic(s, null, true).catch(e => event('warn', `cleanup of ${s.id}: ${e.message}`))
        }
        continue
      }
      const due = restartDue.get(s.id)
      if (due && due > Date.now()) continue
      const task = c.cloud.tasks.find(t => t.name === s.task)
      const pol = restartPolicy(s)
      const kind = exitKind(s)
      const group = task ? c.cloud.groups.find(g => g.name === task.groups[0]) : undefined
      const maintenance = c.cloud.maintenance || !!task?.maintenance || !!group?.maintenance
      let restart = pol.mode === 'always' || (pol.mode === 'on-crash' && kind !== 'clean')
      let why = `policy ${pol.mode}, exit ${kind}`
      if (restart && maintenance && pol.inMaintenance === 'stay-down') { restart = false; why += ', maintenance' }
      const times = (crashLog.get(s.id) || []).filter(t => Date.now() - t < pol.windowMinutes * 60_000)
      if (restart && times.length >= pol.maxRestarts) { restart = false; why += `, ${times.length} restarts in ${pol.windowMinutes} min` }
      if (restart && !due && pol.delaySeconds > 0) {
        restartDue.set(s.id, Date.now() + pol.delaySeconds * 1000)
        event('info', `${s.id} stopped (${why}) – restarting in ${pol.delaySeconds} s`)
        continue
      }
      restartDue.delete(s.id)
      audit(SYSTEM, kind === 'clean' ? 'service.stopped' : 'service.crash', s.id, { restart, why })
      emit(kind === 'clean' ? 'service.stopped' : 'service.crashed', { service: s.id, task: s.task || '', group: s.group || '', restart, why })
      if (restart) { times.push(Date.now()); crashLog.set(s.id, times) }
      if (s.dynamic) {
        setTransient(s.id, kind === 'clean' ? null : 'crashed')
        await removeDynamic(s, null, kind === 'clean').catch(e => event('warn', `cleanup of ${s.id}: ${e.message}`))
        if (restart && task) {
          replacements.set(task.name, (replacements.get(task.name) || 0) + 1)
          event('warn', `${s.id} stopped (${why}) – replaced by a fresh service from the templates`)
        } else event('warn', `${s.id} stopped (${why}) – not replaced`)
        continue
      }
      if (!restart) {
        updateConfig(x => { const e = x.servers.find(y => y.id === s.id); if (e) e.desired = 'stopped' })
        event('warn', `${s.id} stopped (${why}) – not restarted`)
        continue
      }
      event('warn', `${s.id} stopped (${why}) – restarting (${times.length}/${pol.maxRestarts} in ${pol.windowMinutes} min)`)
      startJob('service.restart-policy', s.id, SYSTEM, async (job) => { await startService(s, job) })
    }

    // 2. minimum services and autoscaling (dynamic tasks)
    const network = proxyRunning()
    for (const task of [...c.cloud.tasks].sort((a, b) => a.startOrder - b.startOrder)) {
      if (task.static || isProxyType(task.type) || task.enabled === false) continue
      const tn = c.cloud.nodes.find(n => n.id === task.node)
      if (tn?.remote && !nodeOnline(tn.id)) continue // its node is not reachable
      // a service of the task being prepared (by the manager, a restart, the API) – decide again when it is registered
      if ((startBlockedUntil.get(task.name) || 0) > Date.now() || launching.has(task.name) || preparingFor(task.name) > 0) continue
      const mine = getConfig().servers.filter(s => s.task === task.name)
      if (mine.some(s => serviceOps.has(s.id) || serviceState(s) === 'prepared' || serviceState(s) === 'starting')) continue
      const active = mine.filter(s => s.desired === 'running')
      let want = 0
      if (task.autostart || network) want = task.minServices
      // services that stopped on their own and are replaced (restart policy), also beyond minServices
      const repl = replacements.get(task.name) || 0
      if (repl) want = Math.max(want, active.length + 1)
      // autoscaling
      if (task.autoscale.enabled && network && active.length) {
        const players = active.reduce((n, s) => n + playersOnService(s.id), 0)
        const load = players / (active.length * task.autoscale.playersPerService)
        if (load >= task.autoscale.scaleUpAt && active.length < task.maxServices) {
          want = Math.max(want, active.length + 1)
          event('info', `${task.name}: load ${(load * 100).toFixed(0)} % (${players} players on ${active.length}) – scaling up`)
        } else if (active.length > task.minServices) {
          // scale down: an empty extra service for scaleDownAfterMinutes, and the rest has room
          const after = players / ((active.length - 1) * task.autoscale.playersPerService)
          for (const s of [...active].reverse()) {
            if (playersOnService(s.id) > 0 || serviceState(s) !== 'running') { emptySince.delete(s.id); continue }
            const since = emptySince.get(s.id) ?? Date.now()
            emptySince.set(s.id, since)
            if (Date.now() - since >= task.autoscale.scaleDownAfterMinutes * 60_000 && after < task.autoscale.scaleUpAt) {
              event('info', `${task.name}: ${s.id} empty for ${task.autoscale.scaleDownAfterMinutes} min – scaling down`)
              emptySince.delete(s.id)
              startJob('service.scale-down', s.id, SYSTEM, async (job) => { await stopService(s, job, { warnSeconds: 0 }) })
              break
            }
          }
        }
      }
      want = Math.min(want, task.maxServices)
      if (active.length >= want) continue
      const fit = fitsBudget(task)
      if (!fit.ok) {
        event('warn', `${task.name}: cannot start another service – ${fit.reason}`)
        startBlockedUntil.set(task.name, Date.now() + 60_000)
        continue
      }
      if (repl) replacements.set(task.name, repl - 1)
      event('info', `${task.name}: ${active.length}/${want} services – starting one`)
      launching.add(task.name)
      startJob('service.launch', task.name, SYSTEM, async (job) => {
        try {
          const s = await prepareService(task, job)
          await startService(s, job)
        } catch (e) {
          startBlockedUntil.set(task.name, Date.now() + 60_000)
          throw e
        } finally {
          launching.delete(task.name)
        }
      })
    }

    // 3. push the network view (services, groups, players) to the bridges
    networkChanged()
  } finally {
    running = false
  }
}

/** Overview for the API/UI. */
export function cloudOverview () {
  const c = getConfig()
  const services = c.servers.filter(s => s.task).map((s) => {
    const pid = pidOf(s)
    const ps = pid ? statsOf(s) : null
    const st = serviceStatus(s.id)?.server
    return {
      id: s.id, name: s.name, task: s.task, group: s.group, node: s.node || 'local', dynamic: !!s.dynamic, dir: s.dir, type: s.type,
      port: s.port, state: serviceState(s), desired: s.desired || 'stopped', players: playersOnService(s.id), busy: serviceOps.has(s.id),
      createdAt: s.createdAt || null, pid, rssMb: ps?.rssMb ?? null, uptimeS: ps?.uptimeS ?? null, stoppingS: pid ? stoppingFor(s.id) : null,
      maxPlayers: typeof st?.maxPlayers === 'number' ? st.maxPlayers : null, tps: Array.isArray(st?.tps) ? Number(st.tps[0]) : null
    }
  })
  return {
    maintenance: c.cloud.maintenance,
    proxyRunning: proxyRunning(),
    nodes: c.cloud.nodes.map(n => nodeView(n)),
    groups: c.cloud.groups,
    tasks: c.cloud.tasks.map(t => ({ ...t, services: services.filter(s => s.task === t.name).map(s => s.id) })),
    services,
    events: cloudEvents().slice(-30)
  }
}
