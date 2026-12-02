// Status and lifecycle of the registered servers.
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { unzipSync, strFromU8 } from 'fflate'

export interface PlayerInfo { name: string; uuid?: string; server?: string; ping?: number }

export interface ServerStatus {
  id: string
  name: string
  type: ServerType
  role: ServerRole
  dir: string
  tmux: string
  port: number
  running: boolean
  ready: boolean
  tmuxSession: boolean
  pid: number | null
  stats: ProcStats | null
  players: PlayerInfo[] | null
  maxPlayers: number | null
  tps: number[] | null
  mspt: number | null
  version: string | null
  autostart: boolean
  rcon: boolean
  pendingRestart: boolean
  /** Seconds since a stop job sent the stop command and the process is still there (after the warning), else null. */
  stoppingS: number | null
  node: string
  /** false: the server is on a remote node that does not answer right now (the values are unknown) */
  reachable: boolean
}

// ---------------------------------------------------------------- caches (rcon queries are not free)

const tpsCache = new Map<string, { t: number; tps: number[] | null; mspt: number | null; list: PlayerInfo[] | null; max: number | null }>()
export const pendingRestart = new Set<string>()

async function serverLive (s: ServerEntry): Promise<{ tps: number[] | null; mspt: number | null; list: PlayerInfo[] | null; max: number | null }> {
  const c = tpsCache.get(s.id)
  // every RCON query opens a connection (Paper logs two lines) – keep the live values for 30 s
  if (c && Date.now() - c.t < 30_000) return c
  let tps: number[] | null = null
  let mspt: number | null = null
  let list: PlayerInfo[] | null = null
  let max: number | null = null
  // tps/mspt are Paper commands (Paper, Purpur, Folia); vanilla and Fabric only answer "list"
  const paper = software(s.type).paperclip
  const t = paper ? await tryRcon(s, 'tps') : null
  if (t) {
    const m = /:\s*\*?([\d.]+),\s*\*?([\d.]+),\s*\*?([\d.]+)/.exec(t)
    if (m) tps = [Number(m[1]), Number(m[2]), Number(m[3])]
  }
  const ms = paper ? await tryRcon(s, 'mspt') : null
  if (ms) {
    const m = /([\d.]+)\/[\d.]+\/[\d.]+/.exec(ms.split('\n').slice(1).join(' ') || ms)
    if (m) mspt = Number(m[1])
  }
  const l = await tryRcon(s, 'list')
  if (l) {
    const m = /There are (\d+) of a max of (\d+) players online:?\s*(.*)$/s.exec(l)
    if (m) {
      max = Number(m[2])
      list = m[3]!.split(',').map(x => x.trim()).filter(Boolean).map(name => ({ name, server: s.velocityName || s.id }))
    }
  }
  const v = { t: Date.now(), tps, mspt, list, max }
  tpsCache.set(s.id, v)
  return v
}

const jarVersionCache = new Map<string, { key: string; version: string | null }>()

/**
 * Version from the jar itself – Paperclip (Paper, Purpur, Folia): META-INF/versions.list + the API build in
 * libraries.list ("26.3-263"); vanilla bundler: versions.list ("26.3"); Fabric: the vanilla server.jar next to the
 * launcher; Velocity: the manifest.
 */
function jarVersion (s: ServerEntry): string | null {
  const sw = software(s.type)
  const jar = join(s.dir, s.type === 'fabric' ? 'server.jar' : readJvm(s.dir)?.jar || sw.jar)
  if (!existsSync(jar)) return null
  const st = statSync(jar)
  const key = `${st.size}-${st.mtimeMs}`
  const c = jarVersionCache.get(jar)
  if (c?.key === key) return c.version
  let version: string | null = null
  try {
    const want = ['META-INF/MANIFEST.MF', 'META-INF/versions.list', 'META-INF/libraries.list']
    const files = unzipSync(readFileSync(jar), { filter: f => want.includes(f.name) })
    if (isProxyType(s.type)) {
      version = /Implementation-Version:\s*(\S+)/.exec(strFromU8(files['META-INF/MANIFEST.MF'] || new Uint8Array()))?.[1] || null
    } else {
      const mc = strFromU8(files['META-INF/versions.list'] || new Uint8Array()).split('\t')[1] || null
      const api = sw.paperclip ? /(?:paper|purpur|folia)-api-([\d.]+)\.build\.(\d+)/.exec(strFromU8(files['META-INF/libraries.list'] || new Uint8Array())) : null
      version = api ? `${api[1]}-${api[2]}` : mc
    }
  } catch {}
  jarVersionCache.set(jar, { key, version })
  return version
}

export function serverVersion (s: ServerEntry): string | null {
  // the jar is the truth (logs rotate at midnight); Paper/Purpur/Folia: "26.3-263", vanilla/Fabric: "26.3", Velocity: "4.3.1"
  if (isRemote(s)) return remoteService(s)?.version ?? null
  return jarVersion(s)
}

export async function serverStatus (s: ServerEntry): Promise<ServerStatus> {
  const remote = isRemote(s)
  const pid = pidOf(s)
  const running = pid !== null
  const ready = running && readyOf(s)
  const stats = running ? statsOf(s) : null
  let players: PlayerInfo[] | null = null
  let maxPlayers: number | null = null
  let tps: number[] | null = null
  let mspt: number | null = null
  const net = networkPlayers()
  if (isProxyType(s.type)) {
    // players of the whole network, reported by the craftdeck bridge on this proxy
    if (running) players = net.filter(p => p.proxy === s.id).map(p => ({ name: p.name, uuid: p.uuid, server: p.service }))
    const vt = readVelocityToml(s)
    maxPlayers = vt ? Number(vt.get('show-max-players') || 0) || null : null
  } else if (ready) {
    const live = await serverLive(s)
    tps = live.tps
    mspt = live.mspt
    maxPlayers = live.max
    players = live.list
    // richer data (uuid) from the proxy bridge when available
    const here = net.filter(p => p.service === (s.velocityName || s.id))
    if (here.length) players = here.map(p => ({ name: p.name, uuid: p.uuid, server: p.service }))
  }
  return {
    id: s.id,
    name: s.name,
    type: s.type,
    role: s.role,
    dir: s.dir,
    tmux: s.tmux,
    port: s.port,
    running,
    ready,
    tmuxSession: await hasTmux(s),
    pid,
    stats,
    players,
    maxPlayers,
    tps,
    mspt,
    version: serverVersion(s),
    autostart: !!s.autostart,
    rcon: isGameServer(s) && (remote ? !!remoteService(s)?.rcon : rconInfo(s).enabled),
    pendingRestart: pendingRestart.has(s.id),
    stoppingS: running ? stoppingFor(s.id) ?? remoteService(s)?.stoppingS ?? null : null,
    node: s.node || 'local',
    reachable: serverKnown(s)
  }
}

export async function allStatus (): Promise<ServerStatus[]> {
  return Promise.all(getConfig().servers.map(s => serverStatus(s)))
}

/** Players currently on a server (proxy: whole network). */
export async function playersOn (s: ServerEntry): Promise<PlayerInfo[]> {
  return (await serverStatus(s)).players || []
}

// ---------------------------------------------------------------- console

export async function sendConsole (s: ServerEntry, command: string): Promise<void> {
  const cmd = oneLine(command, 4000).replace(/^\//, '')
  if (!cmd.trim()) throw createError({ statusCode: 400, statusMessage: 'Empty command' })
  const rn = remoteNodeOf(s)
  if (rn) { await remoteCommand(rn, s, cmd, 'console'); return }
  if (!javaPid(s.dir)) throw createError({ statusCode: 409, statusMessage: `${s.name} is not running` })
  if (!(await tmuxHasSession(s.tmux))) throw createError({ statusCode: 409, statusMessage: `${s.name} has no console (tmux session "${s.tmux}" is gone)` })
  await tmuxSend(s.tmux, cmd)
}

/** Minecraft servers: RCON (returns the output), Velocity: console via tmux (output appears in the log). */
export async function command (s: ServerEntry, cmd: string): Promise<string | null> {
  const rn = remoteNodeOf(s)
  if (rn) return remoteCommand(rn, s, oneLine(cmd, 4000), 'auto')
  if (isGameServer(s) && (rconInfo(s).enabled || IS_AGENT)) return rcon(s, cmd) // agent without RCON: output from the log
  await sendConsole(s, cmd)
  return null
}

// ---------------------------------------------------------------- lifecycle

export const DEFAULT_STOP_MESSAGE = '{server} stops in {seconds} seconds.'
export const DEFAULT_RESTART_MESSAGE = '{server} restarts in {seconds} seconds.'

export async function warnAndWait (s: ServerEntry, job: Job, seconds: number, what: 'restart' | 'stop'): Promise<void> {
  const players = await playersOn(s).catch(() => [])
  if (!players.length || seconds <= 0) return
  const net = getConfig().network
  const tpl = what === 'restart' ? net.restartMessage || DEFAULT_RESTART_MESSAGE : net.stopMessage || DEFAULT_STOP_MESSAGE
  const msg = (left: number) => oneLine(tpl.replaceAll('{server}', s.name).replaceAll('{seconds}', String(left)), 300)
  jobLog(job, `${players.length} player(s) online – announcing, waiting ${seconds} s`)
  const marks = [seconds, 30, 10, 5].filter((m, i, a) => m <= seconds && a.indexOf(m) === i)
  let left = seconds
  for (const m of marks) {
    if (m < left) { if (!(await sleepWhileRunning(s, (left - m) * 1000))) return; left = m }
    if (isGameServer(s)) await tryRcon(s, `tellraw @a {"text":${JSON.stringify(msg(left))},"color":"gold"}`) ?? sendConsole(s, `say ${msg(left)}`).catch(() => {})
    else await broadcastNetwork(msg(left)).catch(() => {})
  }
  await sleepWhileRunning(s, left * 1000)
}

/** Sleeps, but returns false as soon as the server's process is gone (e.g. force stopped during the warning). */
async function sleepWhileRunning (s: ServerEntry, ms: number): Promise<boolean> {
  const end = Date.now() + ms
  const rn = remoteNodeOf(s)
  while (Date.now() < end) {
    if (rn) await refreshNode(rn)
    if (!pidOf(s) && serverKnown(s)) return false
    await sleep(Math.min(rn ? 3000 : 1000, end - Date.now()))
  }
  return true
}

/** Velocity has no broadcast command – send to every server behind it. */
export async function broadcastNetwork (message: string): Promise<void> {
  for (const s of getConfig().servers) {
    if (behindProxy(s.type) && pidOf(s)) {
      await tryRcon(s, `tellraw @a {"text":${JSON.stringify(oneLine(message, 500))},"color":"gold"}`)
    }
  }
}

/** Services remember whether they should run (the cloud manager restarts crashed ones). */
function setDesired (id: string, desired: 'running' | 'stopped'): void {
  const e = getConfig().servers.find(x => x.id === id)
  if (e?.task && e.desired !== desired) updateConfig(c => { const x = c.servers.find(y => y.id === id); if (x) x.desired = desired })
}

export async function stopServer (s: ServerEntry, job: Job, opts: { warnSeconds?: number; reason?: 'restart' | 'stop' } = {}): Promise<void> {
  setDesired(s.id, 'stopped')
  const rn = remoteNodeOf(s)
  if (rn) return stopRemote(rn, s, job, opts)
  const pid = javaPid(s.dir)
  if (!pid) { jobLog(job, `${s.name} is not running`); return }
  const warn = opts.warnSeconds ?? s.stopWarningSeconds ?? getConfig().network.defaultStopWarningSeconds
  await warnAndWait(s, job, warn, opts.reason || 'stop')
  const stopped = () => { jobLog(job, `${s.name} stopped`); pendingRestart.delete(s.id) }
  if (!pidAlive(pid)) return stopped()
  jobLog(job, `Stopping ${s.name} (pid ${pid}) …`)
  stopping.set(s.id, { since: Date.now(), job })
  job.stopSentAt = new Date().toISOString()
  try {
    // a server that hangs (e.g. crashed during startup) may not react to this – that is what force stop (killServer) is for
    const send = (cmd: string) => sendConsole(s, cmd).catch((e) => { throw new Error(`the ${cmd} command did not reach the console of ${s.name} (${e.statusMessage || e.message}) – force stop it`) })
    if (isProxyType(s.type)) await send('shutdown')
    else if (rconInfo(s).enabled) { await tryRcon(s, 'stop'); if (pidAlive(pid)) await sendConsole(s, 'stop').catch(() => {}) }
    else await send('stop')
    for (let i = 0; i < 240; i++) {
      if (!pidAlive(pid) || javaPid(s.dir) !== pid) return stopped() // a killed process can linger as a zombie for a moment
      await sleep(1000)
    }
  } finally {
    if (stopping.get(s.id)?.job === job) stopping.delete(s.id)
    delete job.stopSentAt
  }
  throw new Error(`${s.name} is still running after 240 s – force stop it (panel, or: craftdeck server kill ${s.id}) or check the console (tmux attach -t ${s.tmux})`)
}

/** Stop jobs that sent the stop command and wait for the process to end, per server id. */
const stopping = new Map<string, { since: number; job: Job }>()

/** Stop on a remote node: the agent announces, sends the stop command and waits; the panel follows its job. */
async function stopRemote (rn: NodeEntry, s: ServerEntry, job: Job, opts: { warnSeconds?: number; reason?: 'restart' | 'stop' }): Promise<void> {
  await refreshNode(rn, true)
  if (!pidOf(s)) { jobLog(job, `${s.name} is not running`); pendingRestart.delete(s.id); return }
  const warn = opts.warnSeconds ?? s.stopWarningSeconds ?? getConfig().network.defaultStopWarningSeconds
  try {
    await agentJob(rn, `/agent/services/${encodeURIComponent(s.id)}/stop`, { warnSeconds: warn, reason: opts.reason || 'stop' }, job, {
      onPoll: (j) => {
        // the stop command went out on the node: the panel offers force stop from now on
        if (j.stopSentAt && !stopping.has(s.id)) { stopping.set(s.id, { since: Date.parse(j.stopSentAt) || Date.now(), job }); job.stopSentAt = j.stopSentAt }
      }
    })
    pendingRestart.delete(s.id)
  } finally {
    if (stopping.get(s.id)?.job === job) stopping.delete(s.id)
    delete job.stopSentAt
    remoteOpEnded(s.id)
    await refreshNode(rn, false, true)
  }
}

/** Seconds since the stop command went out while the server is still running (null: no stop waiting). */
export function stoppingFor (id: string): number | null {
  const t = stopping.get(id)
  return t ? Math.floor((Date.now() - t.since) / 1000) : null
}

/**
 * Force stop: kills the java process (SIGKILL) of a server that does not react to "stop" – it hangs or crashed during
 * startup. What the server has not saved yet is lost. A stop or restart job that waits for the server notices it and
 * goes on; without one the server stays stopped (services: desired = stopped, so the cloud manager does not restart it).
 */
export async function killServer (s: ServerEntry): Promise<{ pid: number }> {
  const rn = remoteNodeOf(s)
  if (rn) {
    setDesired(s.id, 'stopped')
    const waiting = stopping.get(s.id)?.job
    const r = await agentRequest<{ pid: number }>(rn, 'POST', `/agent/services/${encodeURIComponent(s.id)}/kill`, {}, { timeoutMs: 30_000 })
    for (const j of new Set([...runningJobs(s.id), ...(waiting ? [waiting] : [])])) jobLog(j, `Force stop: killed ${s.name} (pid ${r.pid}) on node ${rn.id}`)
    pendingRestart.delete(s.id)
    remoteOpEnded(s.id)
    await refreshNode(rn, false, true)
    return { pid: r.pid }
  }
  const pid = javaPid(s.dir)
  if (!pid) throw createError({ statusCode: 409, statusMessage: `${s.name} is not running` })
  setDesired(s.id, 'stopped')
  const waiting = stopping.get(s.id)?.job // e.g. "stop all" of a task: its target is the task
  for (const j of new Set([...runningJobs(s.id), ...(waiting ? [waiting] : [])])) jobLog(j, `Force stop: killing ${s.name} (pid ${pid})`)
  try { process.kill(pid, 'SIGKILL') } catch (e: any) { if (e?.code !== 'ESRCH') throw e }
  for (let i = 0; i < 50 && javaPid(s.dir) === pid; i++) await sleep(200)
  if (javaPid(s.dir) === pid) throw createError({ statusCode: 500, statusMessage: `${s.name} (pid ${pid}) is still there after SIGKILL` })
  pendingRestart.delete(s.id)
  return { pid }
}

export async function startServer (s: ServerEntry, job: Job): Promise<void> {
  setDesired(s.id, 'running')
  const rn = remoteNodeOf(s)
  if (rn) {
    await refreshNode(rn, true)
    if (pidOf(s)) { jobLog(job, `${s.name} is already running`); return }
    await startRemote(rn, s, job)
    pendingRestart.delete(s.id)
    return
  }
  if (javaPid(s.dir)) { jobLog(job, `${s.name} is already running`); return }
  if (!existsSync(join(s.dir, 'start.sh'))) throw new Error(`${s.dir}/start.sh is missing`)
  applyPendingBridge(s, job)
  await prepareServerPlugins(s, job)
  await tmuxNewSession(s.tmux, s.dir)
  await tmuxSend(s.tmux, `cd ${shellQuote(s.dir)} && ./start.sh`)
  jobLog(job, `Starting ${s.name} in tmux session "${s.tmux}" …`)
  await sleep(1500)
  await applyPriority().catch(e => jobLog(job, 'priority: ' + e.message))
  for (let i = 0; i < 300; i++) {
    if (isListening(s.port) && javaPid(s.dir)) {
      // Minecraft servers open RCON a few seconds after the game port – wait for it, so commands work right away
      if (isGameServer(s)) {
        const r = rconInfo(s)
        for (let k = 0; r.enabled && k < 60 && !isListening(r.port); k++) await sleep(1000)
        // a node agent's service without RCON: its console answers once the server is done starting (the game port
        // opens much earlier) – commands with output (console + log) work from then on
        if (IS_AGENT && !r.enabled && !(await startDone(s, 180, job))) jobLog(job, `${s.name}: no "Done" in its log yet – commands may be answered late`)
      }
      jobLog(job, `${s.name} is ready (port ${s.port})`)
      pendingRestart.delete(s.id)
      await applyPriority().catch(() => {})
      return
    }
    if (i > 20 && !javaPid(s.dir)) throw new Error(`${s.name} exited during startup – see the console`)
    await sleep(1000)
  }
  throw new Error(`${s.name} did not open port ${s.port} within 300 s`)
}

/** Waits (up to maxS seconds) for Minecraft's "Done (…)! For help" line in logs/latest.log; false if it did not come. */
async function startDone (s: ServerEntry, maxS: number, job: Job): Promise<boolean> {
  const f = join(s.dir, 'logs', 'latest.log')
  let pos = 0
  let tail = ''
  for (let i = 0; i < maxS; i++) {
    if (!javaPid(s.dir)) return false
    try {
      const size = statSync(f).size
      if (size < pos) pos = 0
      if (size > pos) {
        const len = Math.min(size - pos, 1024 * 1024)
        const buf = Buffer.alloc(len)
        const fd = openSync(f, 'r')
        try { readSync(fd, buf, 0, len, pos) } finally { closeSync(fd) }
        pos += len
        tail = (tail + buf.toString('utf8')).slice(-4096)
        if (/\]: Done \(\d/.test(tail) || /\]: Done \(/.test(buf.toString('utf8'))) return true
      }
    } catch {}
    if (i === 15) jobLog(job, `waiting for ${s.name} to finish starting …`)
    await sleep(1000)
  }
  return false
}

export async function restartServer (s: ServerEntry, job: Job, warnSeconds?: number): Promise<void> {
  await stopServer(s, job, { warnSeconds, reason: 'restart' })
  await startServer(s, job)
}

export function shellQuote (s: string): string {
  return /^[\w./\-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`
}
