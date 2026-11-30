// Status and lifecycle of the registered servers.
import { existsSync, readFileSync, statSync } from 'node:fs'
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
  return jarVersion(s)
}

export async function serverStatus (s: ServerEntry): Promise<ServerStatus> {
  const pid = javaPid(s.dir)
  const running = pid !== null
  const ready = running && isListening(s.port)
  const stats = pid ? procStats(pid) : null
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
    tmuxSession: await tmuxHasSession(s.tmux),
    pid,
    stats,
    players,
    maxPlayers,
    tps,
    mspt,
    version: serverVersion(s),
    autostart: !!s.autostart,
    rcon: isGameServer(s) && rconInfo(s).enabled,
    pendingRestart: pendingRestart.has(s.id)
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
  if (!(await tmuxHasSession(s.tmux)) || !javaPid(s.dir)) throw createError({ statusCode: 409, statusMessage: `${s.name} is not running` })
  await tmuxSend(s.tmux, cmd)
}

/** Minecraft servers: RCON (returns the output), Velocity: console via tmux (output appears in the log). */
export async function command (s: ServerEntry, cmd: string): Promise<string | null> {
  if (isGameServer(s) && rconInfo(s).enabled) return rcon(s, cmd)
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
    if (m < left) { await sleep((left - m) * 1000); left = m }
    if (isGameServer(s)) await tryRcon(s, `tellraw @a {"text":${JSON.stringify(msg(left))},"color":"gold"}`) ?? sendConsole(s, `say ${msg(left)}`).catch(() => {})
    else await broadcastNetwork(msg(left)).catch(() => {})
  }
  await sleep(left * 1000)
}

/** Velocity has no broadcast command – send to every server behind it. */
export async function broadcastNetwork (message: string): Promise<void> {
  for (const s of getConfig().servers) {
    if (behindProxy(s.type) && javaPid(s.dir)) {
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
  const pid = javaPid(s.dir)
  if (!pid) { jobLog(job, `${s.name} is not running`); return }
  const warn = opts.warnSeconds ?? s.stopWarningSeconds ?? getConfig().network.defaultStopWarningSeconds
  await warnAndWait(s, job, warn, opts.reason || 'stop')
  jobLog(job, `Stopping ${s.name} (pid ${pid}) …`)
  if (isProxyType(s.type)) await sendConsole(s, 'shutdown')
  else if (rconInfo(s).enabled) { await tryRcon(s, 'stop') ; if (pidAlive(pid)) await sendConsole(s, 'stop').catch(() => {}) }
  else await sendConsole(s, 'stop')
  for (let i = 0; i < 240; i++) {
    if (!pidAlive(pid)) { jobLog(job, `${s.name} stopped`); pendingRestart.delete(s.id); return }
    await sleep(1000)
  }
  throw new Error(`${s.name} is still running after 240 s – check the console (tmux attach -t ${s.tmux})`)
}

export async function startServer (s: ServerEntry, job: Job): Promise<void> {
  setDesired(s.id, 'running')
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

export async function restartServer (s: ServerEntry, job: Job, warnSeconds?: number): Promise<void> {
  await stopServer(s, job, { warnSeconds, reason: 'restart' })
  await startServer(s, job)
}

export function shellQuote (s: string): string {
  return /^[\w./\-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`
}
