// Bridge plugins of the services vs. the ones this program version ships. A bridge is "outdated" when its
// fingerprint (sha256 of the bridge + SDK sources, written into the jar by build.sh) differs from the shipped one.
// Jars are only ever swapped while the server is stopped: dynamic services get the shipped bridge when they are
// created, static services on their next start (when the admin asked for it) or on a restart the admin triggers.
import { existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'

export interface BridgeState {
  service: string
  name: string
  type: ServerType
  task: string | null
  dynamic: boolean
  running: boolean
  players: number
  jar: string | null // file name in plugins/
  fingerprint: string | null
  shipped: string | null // fingerprint of the bridge this program version ships
  state: 'current' | 'outdated' | 'missing' | 'unknown'
  onRestart: boolean // swap on the next start
}

/** The bridge a server runs – null for software that cannot load it (vanilla, Fabric, Folia). */
function platformOf (s: ServerEntry): BridgePlatform | null { return software(s.type).bridge }

function bridgeJarsIn (dir: string, platform: BridgePlatform | null): string[] {
  if (!platform) return []
  const p = join(dir, 'plugins')
  if (!existsSync(p)) return []
  return readdirSync(p).filter(f => BRIDGE_PATTERN[platform].test(f))
}

export function bridgeState (s: ServerEntry): BridgeState {
  const platform = platformOf(s)
  const shipped = platform ? shippedBridge(platform) : null
  // a service on a remote node: its agent reports the bridge jar (same program version, same shipped bridge)
  const rb = isRemote(s) ? remoteService(s)?.bridge : null
  const jar = rb ? rb.jar : bridgeJarsIn(s.dir, platform).sort().pop() || null
  const fp = rb ? rb.fingerprint : jar ? jarFingerprint(join(s.dir, 'plugins', jar)) : null
  let state: BridgeState['state'] = 'missing'
  if (jar) state = !shipped?.fingerprint ? 'unknown' : fp === shipped.fingerprint ? 'current' : 'outdated'
  return {
    service: s.id, name: s.name, type: s.type, task: s.task || null, dynamic: !!s.dynamic,
    running: !!pidOf(s), players: s.type === 'velocity' ? 0 : playersOnService(s.id),
    jar, fingerprint: fp, shipped: shipped?.fingerprint || null, state, onRestart: !!s.bridgeOnRestart
  }
}

/** All services that run (or should run) a bridge: everything that belongs to the cloud or has a bridge jar. */
export function bridgeStates (): BridgeState[] {
  return getConfig().servers
    .filter(s => platformOf(s) && (isRemote(s) ? !!remoteService(s)?.exists : existsSync(s.dir) && (s.task || bridgeJarsIn(s.dir, platformOf(s)).length)))
    .map(bridgeState)
}

/**
 * Puts the shipped bridge into a (stopped) server folder; older bridge jars are moved to the backups.
 * Returns the installed file name, or null if this program version ships no bridge for the platform.
 */
export function installBridge (dir: string, platform: BridgePlatform, backupId: string, job: Job | null): string | null {
  const shipped = shippedBridge(platform)
  if (!shipped) { if (job) jobLog(job, `no ${platform} bridge in this craftdeck version – skipped`); return null }
  const plugins = join(dir, 'plugins')
  mkdirSync(plugins, { recursive: true })
  for (const old of bridgeJarsIn(dir, platform)) {
    if (old === shipped.file && jarFingerprint(join(plugins, old)) === shipped.fingerprint) return old
    const target = join(BACKUP_DIR, 'plugins', backupId)
    mkdirSync(target, { recursive: true, mode: 0o700 })
    renameSync(join(plugins, old), join(target, `${old}.${Date.now()}`))
    if (job) jobLog(job, `old bridge ${old} moved to the backups`)
  }
  linkOrCopy(shipped.path, join(plugins, shipped.file))
  if (job) jobLog(job, `bridge ${shipped.file} (${shipped.fingerprint}) installed`)
  return shipped.file
}

/** Called before a server starts: swaps the bridge if the admin asked for it ("on next restart"). */
export function applyPendingBridge (s: ServerEntry, job: Job): void {
  if (!s.bridgeOnRestart) return
  if (isRemote(s)) return // its agent swaps it when it starts the service (startRemote)
  if (javaPid(s.dir)) return
  const platform = platformOf(s)
  if (platform) installBridge(s.dir, platform, s.id, job)
  updateConfig(c => { const e = c.servers.find(x => x.id === s.id); if (e) delete e.bridgeOnRestart })
  audit({ source: 'system', actor: 'bridge-update' }, 'bridge.update', s.id, { mode: 'on-restart' })
}

export function setBridgeOnRestart (id: string, on: boolean): void {
  getServer(id)
  updateConfig(c => { const e = c.servers.find(x => x.id === id); if (e) { if (on) e.bridgeOnRestart = true; else delete e.bridgeOnRestart } })
}

/** Restarts one service now (with the usual announcement and waiting time) and swaps its bridge in between. */
export async function updateBridgeNow (s: ServerEntry, job: Job, warnSeconds?: number): Promise<void> {
  if (!platformOf(s)) throw createError({ statusCode: 400, statusMessage: `${software(s.type).label} runs no craftdeck bridge` })
  if (s.dynamic) return rollingReplace(s.task!, job, warnSeconds, [s.id])
  setBridgeOnRestart(s.id, true)
  const fresh = getServer(s.id)
  if (isRemote(fresh) && !pidOf(fresh)) {
    jobLog(job, `${s.name} is not running – its node puts the new bridge in place at its next start`)
    return
  }
  if (!pidOf(fresh)) {
    applyPendingBridge(fresh, job)
    jobLog(job, `${s.name} is not running – the new bridge is in place for its next start`)
    return
  }
  await restartServer(fresh, job, warnSeconds)
}

/**
 * Replaces the dynamic services of a task that run an outdated bridge by fresh ones (which get the shipped bridge):
 * empty services first; a new service is started before an old one is stopped when the task and the node have room,
 * so players always have somewhere to go. Players on a service that stops are warned and moved by the proxy.
 */
export async function rollingReplace (taskName: string, job: Job, warnSeconds?: number, only?: string[]): Promise<void> {
  const task = getTask(taskName)
  if (task.static) throw createError({ statusCode: 400, statusMessage: `${task.name} is a static task – use "now" or "on restart" for its service` })
  if (!software(task.type).bridge) { jobLog(job, `${task.name}: ${software(task.type).label} runs no craftdeck bridge`); return }
  const outdated = () => servicesOf(task.name)
    .filter(s => s.desired === 'running' && (!only || only.includes(s.id)))
    .map(s => ({ s, b: bridgeState(s) }))
    .filter(x => x.b.state !== 'current')
    .sort((a, b) => a.b.players - b.b.players)
  const list = outdated()
  if (!list.length) { jobLog(job, `${task.name}: all services run the current bridge`); return }
  jobLog(job, `${task.name}: ${list.length} service(s) to replace – ${list.map(x => `${x.s.id} (${x.b.players} players)`).join(', ')}`)
  for (const { s } of list) {
    const running = servicesOf(task.name).filter(x => x.desired === 'running')
    if (running.length + preparingFor(task.name) < task.maxServices && fitsBudget(task).ok) {
      const n = await prepareService(task, job)
      await startService(n, job)
      jobLog(job, `${n.id} started (new bridge) – replacing ${s.id}`)
    }
    const players = playersOnService(s.id)
    await stopService(getServer(s.id), job, { warnSeconds: players ? (warnSeconds ?? getConfig().network.defaultStopWarningSeconds) : 0 })
    jobLog(job, `${s.id} replaced`)
  }
  audit({ source: 'system', actor: 'bridge-update' }, 'bridge.update', task.name, { mode: 'rolling', services: list.map(x => x.s.id) })
}
