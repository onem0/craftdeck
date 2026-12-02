// Panel side of remote nodes: one SSH connection per installed node (started and watched by the panel) carries
//   -L <run dir>/<node>.agent  → 127.0.0.1:agentPort on the node    the agent API (agent token)
//   -R 127.0.0.1:sdkPort       → <run dir>/<node>.sdk on the panel   the SDK of the node's services (service tokens,
//                                                                    nothing but /api/v1/sdk/* – see 00.security.ts)
//   -R 127.0.0.1:dbPort        → the LuckPerms database               only while network permissions are on
// The panel asks every agent for the state of its services every few seconds (cloud manager tick) and keeps it here,
// so the rest of the panel can ask "does this service run?" for remote services like for local ones (pidOf …).
// Templates go to the node with rsync over SSH; deployments and copies into templates come back the same way.
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request, type IncomingMessage, type Server } from 'node:http'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { H3Event } from 'h3'
import { toNodeListener } from 'h3'

export const NODES_DIR = join(CRAFTDECK_HOME, 'nodes')
/**
 * Sockets of the SSH connections. Unix socket paths are limited to 108 bytes, so: the user's runtime folder
 * (/run/user/<uid>), else <CRAFTDECK_HOME>/run when that is short enough, else the temp folder – always checked to be
 * a private folder of this user (ensureRunDir) before a socket goes in.
 */
export const RUN_DIR = (() => {
  const name = 'craftdeck-' + createHash('sha1').update(CRAFTDECK_HOME).digest('hex').slice(0, 8)
  const xdg = process.env.XDG_RUNTIME_DIR
  if (xdg && xdg.startsWith('/') && existsSync(xdg)) return join(xdg, name)
  const home = join(CRAFTDECK_HOME, 'run')
  return home.length <= 70 ? home : join(tmpdir(), `${name}-${process.getuid?.() ?? 0}`)
})()

/** Creates RUN_DIR if needed and refuses a folder that is not a private folder of this user (no symlink, mode 700). */
function ensureRunDir (): void {
  mkdirSync(RUN_DIR, { recursive: true, mode: 0o700 })
  let st = lstatSync(RUN_DIR)
  const uid = process.getuid?.()
  if (!st.isDirectory() || st.isSymbolicLink() || (uid !== undefined && st.uid !== uid)) throw new Error(`${RUN_DIR} is not a folder of this user – remove it`)
  if ((st.mode & 0o777) !== 0o700) { chmodSync(RUN_DIR, 0o700); st = lstatSync(RUN_DIR) }
  if ((st.mode & 0o777) !== 0o700) throw new Error(`${RUN_DIR} must have mode 700`)
}

export function nodeDir (id: string): string { return join(NODES_DIR, id) }
export function knownHostsFile (id: string): string { return join(nodeDir(id), 'known_hosts') }
export function agentTokenFile (id: string): string { return join(nodeDir(id), 'agent-token') }
function agentSocket (id: string): string { return join(RUN_DIR, `${id}.agent`) }
function sdkSocket (id: string): string { return join(RUN_DIR, `${id}.sdk`) }

export type LinkStatus = 'offline' | 'connecting' | 'online' | 'error'

interface Link {
  id: string
  proc: ChildProcess | null
  sig: string
  status: LinkStatus
  error: string | null
  since: number
  nextTry: number
  failures: number
  stderr: string[]
  state: AgentState | null
  stateAt: number
  stateFrom: number // when the request of that state was sent (panel clock)
  latencyMs: number | null
  hello: ReturnType<typeof agentHello> | null
  configHash: string
  pushing: Promise<void> | null
  sdk: Server | null
  updating: boolean
  updateFailedAt: number
}

const links = new Map<string, Link>()
function link (id: string): Link {
  let l = links.get(id)
  if (!l) {
    l = { id, proc: null, sig: '', status: 'offline', error: null, since: Date.now(), nextTry: 0, failures: 0, stderr: [], state: null, stateAt: 0, stateFrom: 0, latencyMs: null, hello: null, configHash: '', pushing: null, sdk: null, updating: false, updateFailedAt: 0 }
    links.set(id, l)
  }
  return l
}

function setStatus (l: Link, st: LinkStatus, error: string | null = null): void {
  if (l.status !== st) { l.since = Date.now(); console.log(`[craftdeck] node ${l.id}: ${st}${error ? ` (${error})` : ''}`) }
  l.status = st
  l.error = error
}

export function remoteNodes (): NodeEntry[] {
  return IS_AGENT ? [] : cloud().nodes.filter(n => n.remote)
}

// ---------------------------------------------------------------- what the panel knows about remote services

/** The node answered within the last 30 s. */
export function nodeOnline (id: string | undefined): boolean {
  const l = id ? links.get(id) : undefined
  return !!l && l.status === 'online' && Date.now() - l.stateAt < 30_000
}

/** The panel knows whether this server runs: local servers always, remote ones while their node answers about it. */
export function serverKnown (s: ServerEntry): boolean {
  const n = remoteNodeOf(s)
  return !n || (nodeOnline(n.id) && !!links.get(n.id)?.state?.services[s.id])
}

const opEnded = new Map<string, number>() // service -> end of the last start/stop/kill on its node

/** Marks the end of an operation on a remote service: older states of its node say nothing about it any more. */
export function remoteOpEnded (id: string): void { opEnded.set(id, Date.now()) }

/** The node's last state was asked for after the last operation on this service (safe to decide on). */
export function remoteStateFresh (s: ServerEntry): boolean {
  const n = remoteNodeOf(s)
  if (!n) return true
  const end = opEnded.get(s.id)
  return !end || (links.get(n.id)?.stateFrom || 0) > end
}

export function remoteService (s: ServerEntry): AgentServiceState | null {
  const n = remoteNodeOf(s)
  if (!n || !nodeOnline(n.id)) return null
  return links.get(n.id)?.state?.services[s.id] || null
}

export function remotePorts (nodeId: string): number[] {
  return links.get(nodeId)?.state?.ports || []
}

/** PID of the server's java process – on its node, as the agent last reported it. */
export function pidOf (s: ServerEntry): number | null {
  return isRemote(s) ? remoteService(s)?.pid ?? null : javaPid(s.dir)
}

/** The game port of the server is open. */
export function readyOf (s: ServerEntry): boolean {
  return isRemote(s) ? !!remoteService(s)?.ready : isListening(s.port)
}

export function statsOf (s: ServerEntry): ProcStats | null {
  if (isRemote(s)) return remoteService(s)?.stats ?? null
  const pid = javaPid(s.dir)
  return pid ? procStats(pid) : null
}

export function jvmOf (s: ServerEntry): JvmSettings | null {
  return isRemote(s) ? remoteService(s)?.jvm ?? null : readJvm(s.dir)
}

export async function hasTmux (s: ServerEntry): Promise<boolean> {
  return isRemote(s) ? !!remoteService(s)?.tmux : tmuxHasSession(s.tmux)
}

export function nodeLinkInfo (n: NodeEntry) {
  if (!n.remote) return null
  const l = links.get(n.id)
  return {
    status: l ? (l.status === 'online' && !nodeOnline(n.id) ? 'offline' : l.status) : 'offline',
    error: l?.error || null,
    since: l ? new Date(l.since).toISOString() : null,
    latencyMs: l?.latencyMs ?? null,
    agentBuild: l?.state?.build || l?.hello?.build?.id || null,
    panelBuild: buildInfo().id,
    updating: !!l?.updating,
    host: l?.state?.host || null,
    stateAt: l?.stateAt ? new Date(l.stateAt).toISOString() : null
  }
}

// ---------------------------------------------------------------- SSH

/** Options of every ssh call to a node: key only, pinned host key, no user config, no prompts. */
export function sshOptions (n: NodeEntry, opts: { acceptNew?: boolean } = {}): string[] {
  const r = n.remote!
  return [
    '-F', '/dev/null',
    '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=3',
    '-o', `StrictHostKeyChecking=${opts.acceptNew ? 'accept-new' : 'yes'}`, '-o', `UserKnownHostsFile=${knownHostsFile(n.id)}`, '-o', 'GlobalKnownHostsFile=/dev/null',
    '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none', '-i', r.keyFile, '-o', 'LogLevel=ERROR',
    '-p', String(r.sshPort)
  ]
}

export function sshUserOf (n: NodeEntry): string {
  return n.remote!.serviceUser || n.remote!.user
}

function sshTarget (n: NodeEntry, user = sshUserOf(n)): string {
  return `${user}@${n.remote!.host}`
}

/** Runs a shell command on the node (as the agent's user unless another is given); stdin optional. */
export function sshExec (n: NodeEntry, command: string, opts: { user?: string; input?: string; timeoutMs?: number; acceptNew?: boolean; onLine?: (l: string) => void } = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn('ssh', [...sshOptions(n, { acceptNew: opts.acceptNew }), sshTarget(n, opts.user), command], { stdio: ['pipe', 'pipe', 'pipe'] })
    let out = '', err = '', buf = ''
    const timer = setTimeout(() => p.kill('SIGKILL'), opts.timeoutMs ?? 120_000)
    p.stdout.on('data', (d) => {
      out += d
      if (out.length > 8 * 1024 * 1024) out = out.slice(-4 * 1024 * 1024)
      if (opts.onLine) {
        buf += d
        const lines = buf.split('\n')
        buf = lines.pop()!
        for (const l of lines) if (l.trim()) opts.onLine(l)
      }
    })
    p.stderr.on('data', (d) => { err += d; if (err.length > 256 * 1024) err = err.slice(-128 * 1024) })
    p.on('error', (e) => { clearTimeout(timer); reject(new Error(`ssh: ${e.message}`)) })
    p.on('close', (code, signal) => {
      clearTimeout(timer)
      if (opts.onLine && buf.trim()) opts.onLine(buf)
      if (code === 0) resolve({ stdout: out, stderr: err })
      else reject(new Error(sshError(err, code, signal)))
    })
    p.stdin.end(opts.input ?? '')
  })
}

function sshError (stderr: string, code: number | null, signal: NodeJS.Signals | null): string {
  const lines = stderr.split('\n').map(x => x.trim()).filter(Boolean)
  const last = lines.slice(-3).join(' – ')
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(stderr)) return 'the SSH host key of the node changed – if that is expected, reset it in the node settings'
  if (/Permission denied/i.test(stderr)) return `SSH login refused (${last}) – is the panel's public key in authorized_keys of that user?`
  if (signal === 'SIGKILL') return 'ssh timed out'
  return last || `ssh exited with ${code ?? signal}`
}

/** rsync over the node's SSH options. */
function rsync (n: NodeEntry, args: string[], timeoutMs = 3_600_000): Promise<void> {
  const e = ['ssh', ...sshOptions(n)].map(a => /^[\w./=:@,+-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`).join(' ')
  return new Promise((resolve, reject) => {
    const p = spawn('rsync', ['-e', e, ...args], { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    const timer = setTimeout(() => p.kill('SIGKILL'), timeoutMs)
    p.stderr.on('data', (d) => { err += d; if (err.length > 64 * 1024) err = err.slice(-32 * 1024) })
    p.on('error', (e2) => { clearTimeout(timer); reject(new Error(`rsync: ${e2.message} – is rsync installed on the panel machine?`)) })
    p.on('close', (code) => { clearTimeout(timer); if (code === 0) resolve(); else reject(new Error(`rsync: ${err.trim().split('\n').slice(-2).join(' – ') || `exit ${code}`}`)) })
  })
}

const SAFE_PATH = /^\/[A-Za-z0-9._/-]+$/

function remotePath (n: NodeEntry, p: string): string {
  if (!SAFE_PATH.test(p) || p.split('/').includes('..')) throw new Error(`unsafe path on node ${n.id}: ${p}`)
  return p
}

/** rsync target "user@host:/path" (IPv6 in brackets). */
function rsyncDest (n: NodeEntry, p: string): string {
  const h = n.remote!.host.includes(':') ? `[${n.remote!.host}]` : n.remote!.host
  return `${sshUserOf(n)}@${h}:${remotePath(n, p)}`
}

/** Copies a local folder to the node (contents of src into dst; --delete makes dst an exact copy). */
export async function rsyncTo (n: NodeEntry, src: string, dst: string, opts: { delete?: boolean } = {}): Promise<void> {
  if (!src.startsWith('/') || src === '/') throw new Error(`rsync: unusable source ${src}`)
  remotePath(n, dst)
  await rsync(n, ['-a', ...(opts.delete ? ['--delete'] : []), '--rsync-path', `mkdir -p ${dst} && rsync`, src.replace(/\/?$/, '/'), rsyncDest(n, dst + '/')])
}

/** Copies paths below base ("panel/bin", "dist" …) to the same relative paths below dst on the node (exact copies). */
export async function rsyncPaths (n: NodeEntry, base: string, paths: string[], dst: string): Promise<void> {
  if (!base.startsWith('/') || !paths.length || paths.some(p => !/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(p) || p.split('/').includes('..'))) throw new Error('rsync: unusable paths')
  remotePath(n, dst)
  await rsync(n, ['-a', '--delete', '-R', '--rsync-path', `mkdir -p ${dst} && rsync`, ...paths.map(p => `${base.replace(/\/+$/, '')}/./${p}`), rsyncDest(n, dst + '/')])
}

/** Copies a staging folder of the node into a local folder: files only (no links), existing files are overwritten. */
export async function pullStaged (n: NodeEntry, remoteDir: string, localDir: string): Promise<void> {
  mkdirSync(localDir, { recursive: true, mode: 0o700 })
  await rsync(n, ['-rt', '--no-links', '--no-devices', '--no-specials', rsyncDest(n, remoteDir + '/'), localDir.replace(/\/?$/, '/')])
}

/**
 * A copy of a service folder of the node on the panel (backups to targets only the panel writes to): only changes
 * move, files gone on the node go here too. excludes: globs relative to the folder (same meaning as the backup's).
 */
export async function rsyncMirrorFrom (n: NodeEntry, remoteDir: string, localDir: string, excludes: string[]): Promise<void> {
  mkdirSync(localDir, { recursive: true, mode: 0o700 })
  const pats = excludes.flatMap(e => ['--exclude', e.startsWith('**') ? e : '/' + e])
  await rsync(n, ['-a', '--delete', '--delete-excluded', ...pats, '--exclude', '/.craftdeck-restore-*', rsyncDest(n, remoteDir + '/'), localDir.replace(/\/?$/, '/')], 6 * 3_600_000)
}

/** The templates a service needs, as exact copies on the node (a template that is gone is removed there too). */
export async function syncTemplates (n: NodeEntry, refs: string[], job: Job | null): Promise<void> {
  const base = remotePath(n, join(n.remote!.dir, 'templates'))
  for (const ref of [...new Set(refs)]) {
    const { group, name } = parseRef(ref)
    const src = templateDir(ref)
    const dst = `${base}/${group}/${name}`
    const t = Date.now()
    if (!existsSync(src)) { await sshExec(n, `rm -rf ${dst}`); continue }
    await rsyncTo(n, src, dst, { delete: true })
    if (job) jobLog(job, `template ${ref} copied to node ${n.id} (${((Date.now() - t) / 1000).toFixed(1)} s)`)
  }
}

// ---------------------------------------------------------------- the SSH connection

let sdkListener: ((req: IncomingMessage, res: any) => void) | null = null

/** The panel's own HTTP handler on a Unix socket for one node; requests are marked with the node they came from. */
function ensureSdkSocket (l: Link): void {
  if (l.sdk) return
  if (!sdkListener) sdkListener = toNodeListener(useNitroApp().h3App) as any
  const file = sdkSocket(l.id)
  rmSync(file, { force: true })
  const srv = createServer((req, res) => { (req as any).craftdeckNode = l.id; sdkListener!(req, res) })
  srv.headersTimeout = 20000
  srv.requestTimeout = 0 // SDK event streams stay open
  srv.on('error', (e) => { console.error(`[craftdeck] node ${l.id}: SDK socket: ${e.message}`); l.sdk = null })
  srv.listen(file, () => { try { chmodSync(file, 0o600) } catch {} })
  l.sdk = srv
}

function tunnelArgs (n: NodeEntry): string[] {
  const r = n.remote!
  const args = [...sshOptions(n), '-N', '-T', '-o', 'ExitOnForwardFailure=yes', '-o', 'StreamLocalBindUnlink=yes', '-o', 'StreamLocalBindMask=0177',
    '-L', `${agentSocket(n.id)}:127.0.0.1:${r.agentPort}`,
    '-R', `127.0.0.1:${r.sdkPort}:${sdkSocket(n.id)}`]
  const perms = permissionsConfig()
  if (perms.enabled) {
    const m = /^(.+):(\d+)$/.exec(perms.storage.address)
    if (m) args.push('-R', `127.0.0.1:${r.dbPort}:${m[1]}:${m[2]}`)
  }
  args.push(sshTarget(n))
  return args
}

function pidFile (id: string): string { return join(RUN_DIR, `${id}.pid`) }

function startTunnel (n: NodeEntry, l: Link): void {
  ensureRunDir()
  // an ssh left over from an earlier panel process would hold the forwards on the node (only that one: its
  // command line has this node's socket)
  try {
    const old = Number(readFileSync(pidFile(n.id), 'utf8'))
    const cmd = readFileSync(`/proc/${old}/cmdline`, 'utf8').split('\0')
    if (old > 1 && cmd[0] === 'ssh' && cmd.some(a => a.startsWith(agentSocket(n.id) + ':'))) process.kill(old)
  } catch {}
  ensureSdkSocket(l)
  const args = tunnelArgs(n)
  l.sig = args.join(' ')
  l.stderr = []
  const p = spawn('ssh', args, { stdio: ['ignore', 'ignore', 'pipe'] })
  l.proc = p
  if (p.pid) writeFileSync(pidFile(n.id), String(p.pid))
  setStatus(l, 'connecting')
  p.stderr!.on('data', (d) => { l.stderr.push(...String(d).split('\n').map(x => x.trim()).filter(Boolean)); l.stderr = l.stderr.slice(-6) })
  p.on('error', (e) => { l.stderr.push(e.message) })
  p.on('close', (code, signal) => {
    if (l.proc !== p) return
    l.proc = null
    l.failures++
    l.nextTry = Date.now() + Math.min(60_000, 3000 * 2 ** Math.min(l.failures, 5))
    setStatus(l, 'error', sshError(l.stderr.join('\n'), code, signal))
  })
}

function stopTunnel (l: Link): void {
  if (l.proc) { const p = l.proc; l.proc = null; p.kill() }
  l.sig = ''
}

/** Closes the SSH connection of a node (e.g. before it is removed or its SSH settings change). */
export function disconnectNode (id: string): void {
  const l = links.get(id)
  if (!l) return
  stopTunnel(l)
  l.sdk?.close()
  l.sdk = null
  rmSync(sdkSocket(id), { force: true })
  rmSync(agentSocket(id), { force: true })
  rmSync(pidFile(id), { force: true })
  links.delete(id)
}

/** Opens a closed connection now (not after the back-off). */
export function reconnectNode (id: string): void {
  const l = link(id)
  stopTunnel(l)
  l.failures = 0
  l.nextTry = 0
  superviseLinks()
}

function superviseLinks (): void {
  const want = new Set<string>()
  for (const n of remoteNodes()) {
    if (!n.remote?.installedAt || !existsSync(agentTokenFile(n.id))) continue
    want.add(n.id)
    const l = link(n.id)
    const sig = tunnelArgs(n).join(' ')
    if (l.proc && l.sig !== sig) stopTunnel(l) // SSH settings or the database forward changed
    if (!l.proc && Date.now() >= l.nextTry) {
      try { startTunnel(n, l) } catch (e: any) { l.nextTry = Date.now() + 60_000; setStatus(l, 'error', e.message) }
    }
  }
  for (const id of [...links.keys()]) if (!want.has(id)) disconnectNode(id)
}

let supervisor: ReturnType<typeof setInterval> | null = null

/** Panel start: connections to all installed remote nodes, kept up from then on. */
export function startNodeLinks (): void {
  if (IS_AGENT || supervisor) return
  supervisor = setInterval(() => { try { superviseLinks() } catch (e: any) { console.error('[craftdeck] nodes:', e.message) } }, 5000)
  superviseLinks()
  const stop = () => { for (const l of links.values()) if (l.proc) l.proc.kill() }
  process.once('exit', stop)
}

// ---------------------------------------------------------------- agent API

let tokens = new Map<string, string>()
function agentTokenOf (id: string): string {
  let t = tokens.get(id)
  if (!t) {
    t = readFileSync(agentTokenFile(id), 'utf8').trim()
    tokens.set(id, t)
  }
  return t
}
export function forgetAgentToken (id: string): void { tokens.delete(id); tokens = new Map(tokens) }

function agentHeaders (n: NodeEntry, extra: Record<string, string | number> = {}) {
  return { host: '127.0.0.1', authorization: `Bearer ${agentTokenOf(n.id)}`, ...extra }
}

function agentError (n: NodeEntry, status: number, text: string): Error {
  let msg = text
  try { const j = JSON.parse(text); msg = j.statusMessage || j.message || text } catch {}
  return createError({ statusCode: status >= 500 ? 502 : status, statusMessage: `node ${n.id}: ${String(msg).replace(/[\r\n]+/g, ' ').slice(0, 300)}` })
}

/**
 * A TCP connection to a web port of a service on the node (docs/web.md): CONNECT through the SSH tunnel, the agent
 * connects only to ports its services listen on.
 */
export function agentTcp (n: NodeEntry, port: number, timeoutMs = 10_000): Promise<Socket> {
  return new Promise((resolve, reject) => {
    if (!existsSync(agentSocket(n.id))) return reject(new Error(`node ${n.id} is not connected`))
    const r = request({ socketPath: agentSocket(n.id), method: 'CONNECT', path: `127.0.0.1:${port}`, headers: agentHeaders(n) })
    const timer = setTimeout(() => { r.destroy(); reject(new Error(`node ${n.id}: timed out`)) }, timeoutMs)
    r.on('connect', (res, socket: Socket, head: Buffer) => {
      clearTimeout(timer)
      if (res.statusCode !== 200) { socket.destroy(); return reject(new Error(`node ${n.id}: ${res.statusCode} ${res.statusMessage || ''}`.trim())) }
      if (head.length) socket.unshift(head)
      resolve(socket)
    })
    r.on('error', (e: any) => { clearTimeout(timer); reject(new Error(`node ${n.id}: ${e.code === 'ECONNRESET' || /hang up/.test(e.message) ? 'the agent refused (update the node?)' : e.code || e.message}`)) })
    r.end()
  })
}

/** A JSON request to the agent of a node through its SSH connection. */
export function agentRequest<T = any> (n: NodeEntry, method: string, path: string, body?: unknown, opts: { timeoutMs?: number } = {}): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!existsSync(agentSocket(n.id))) return reject(createError({ statusCode: 503, statusMessage: `node ${n.id} is not connected${links.get(n.id)?.error ? ` (${links.get(n.id)!.error})` : ''}` }))
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body))
    const req = request({
      socketPath: agentSocket(n.id), method, path: '/api/v1' + path,
      headers: agentHeaders(n, { accept: 'application/json', ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}) })
    }, (res) => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (c: Buffer) => { size += c.length; if (size > 64 * 1024 * 1024) req.destroy(new Error('answer too large')); else chunks.push(c) })
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        if ((res.statusCode || 500) >= 400) return reject(agentError(n, res.statusCode || 500, text))
        try { resolve((text ? JSON.parse(text) : null) as T) } catch { reject(createError({ statusCode: 502, statusMessage: `node ${n.id}: invalid answer` })) }
      })
      res.on('error', reject)
    })
    const timer = setTimeout(() => req.destroy(new Error('timeout')), opts.timeoutMs ?? 30_000)
    req.on('close', () => clearTimeout(timer))
    req.on('error', (e: any) => reject(createError({ statusCode: 503, statusMessage: `node ${n.id} is not reachable (${e.code || e.message})` })))
    req.end(data)
  })
}

/**
 * Starts a job on the agent and follows it: its log lines go into the panel's job, the result comes back.
 * The node's configuration is brought up to date first (the agent must know the service and its task).
 */
export async function agentJob<T = any> (n: NodeEntry, path: string, body: unknown, job: Job, opts: { onPoll?: (j: Job) => void } = {}): Promise<T> {
  await pushNodeConfig(n)
  const started = await agentRequest<Job>(n, 'POST', path, body)
  if (!started?.id) throw new Error(`node ${n.id}: no job`)
  let seen = 0
  let failSince = 0
  for (;;) {
    let j: Job
    try {
      j = await agentRequest<Job>(n, 'GET', `/jobs/${encodeURIComponent(started.id)}`, undefined, { timeoutMs: 15_000 })
      failSince = 0
    } catch (e: any) {
      // the agent restarted: its jobs are gone, waiting is pointless
      if (e?.statusCode === 404) throw new Error(`node ${n.id} restarted while its job ran – look at the service`)
      // the connection may drop for a moment – the job goes on on the node
      if (!failSince) failSince = Date.now()
      if (Date.now() - failSince > 120_000) throw new Error(`lost node ${n.id} while waiting for its job: ${e.statusMessage || e.message}`)
      await sleep(2000)
      continue
    }
    const lines = j.log.length >= seen ? j.log.slice(seen) : j.log.slice(-5)
    for (const l of lines) if (!(j.state === 'failed' && l.msg.startsWith('Error: '))) jobLog(job, l.msg)
    seen = j.log.length
    opts.onPoll?.(j)
    if (j.state === 'done') return j.result as T
    if (j.state === 'failed') throw new Error(j.error || `job on node ${n.id} failed`)
    await sleep(700)
  }
}

const inflight = new Map<string, Promise<void>>()

/**
 * Asks the agent for the state of its services. strict: throw when the node does not answer. fresh: a state asked
 * for from now on (a request already on its way may have been sent before something changed).
 */
export async function refreshNode (n: NodeEntry, strict = false, fresh = false): Promise<void> {
  const l = link(n.id)
  let p = inflight.get(n.id)
  if (p && fresh) { await p.catch(() => {}); p = inflight.get(n.id) }
  if (!p) {
    p = (async () => {
      const t = Date.now()
      try {
        if (!l.hello) l.hello = await agentRequest(n, 'GET', '/agent/hello', undefined, { timeoutMs: 10_000 })
        const st = await agentRequest<AgentState>(n, 'GET', '/agent/state', undefined, { timeoutMs: 10_000 })
        l.state = st
        l.stateAt = Date.now()
        l.stateFrom = t
        l.latencyMs = Date.now() - t
        l.failures = 0
        if (l.status !== 'online') { setStatus(l, 'online'); l.configHash = '' }
      } catch (e: any) {
        if (l.status === 'online' && Date.now() - l.stateAt > 20_000) setStatus(l, 'offline', e.statusMessage || e.message)
        else if (l.status !== 'online') l.error = l.proc ? (e.statusMessage || e.message) : l.error
        l.hello = null
        throw e
      } finally {
        inflight.delete(n.id)
      }
    })()
    inflight.set(n.id, p)
  }
  if (strict) {
    try { await p } catch (e: any) { throw createError({ statusCode: 503, statusMessage: e.statusMessage || e.message }) }
  } else await p.catch(() => {})
}

/** Every remote node: state, configuration, program version (called by the cloud manager every few seconds). */
export async function refreshRemoteNodes (): Promise<void> {
  await Promise.all(remoteNodes().filter(n => n.remote?.installedAt).map(async (n) => {
    await refreshNode(n)
    if (!nodeOnline(n.id)) return
    await pushNodeConfig(n).catch(e => console.error(`[craftdeck] node ${n.id}: configuration: ${e.message}`))
    const l = link(n.id)
    if (l.state && l.state.build !== buildInfo().id && !l.updating && Date.now() - l.updateFailedAt > 600_000) {
      l.updating = true
      // the panel was updated: the node gets the same program version (its services keep running)
      startJob('node.update', n.id, { source: 'system', actor: 'nodes' }, async (job) => {
        try {
          await updateAgent(n, job)
          l.updateFailedAt = 0
        } catch (e) {
          l.updateFailedAt = Date.now() // next try in 10 minutes
          throw e
        } finally {
          markAgentUpdated(n.id)
        }
      })
    }
  }))
}

export function markAgentUpdated (id: string): void {
  const l = link(id)
  l.updating = false
  l.hello = null
}

// ---------------------------------------------------------------- configuration of a node

/** What the agent of a node needs to know: its tasks, groups and services, permissions, secrets. */
export function agentPayload (n: NodeEntry): AgentConfigPayload {
  const c = getConfig()
  const r = n.remote!
  const perms = permissionsConfig()
  const proxy = proxyServer()
  let forwarding: string | null = null
  try { if (proxy) forwarding = readFileSync(proxySecretFile(proxy), 'utf8') } catch {}
  let permissions: string | null = null
  if (perms.enabled) try { permissions = readFileSync(credentialsPath(perms), 'utf8') } catch {}
  const tasks = c.cloud.tasks.filter(t => t.node === n.id)
  const envFiles: Record<string, string> = {}
  for (const t of tasks) for (const f of t.envFiles) { try { envFiles[f] = readFileSync(f, 'utf8') } catch {} }
  const node: NodeEntry = { ...n, tmuxPrefix: n.tmuxPrefix || 'cd' }
  delete node.remote
  return {
    node,
    groups: c.cloud.groups,
    tasks,
    servers: c.servers.filter(s => s.node === n.id),
    maintenance: c.cloud.maintenance,
    permissions: perms.enabled ? { ...perms, storage: { ...perms.storage, address: `127.0.0.1:${r.dbPort}` } } : null,
    network: { defaultStopWarningSeconds: c.network.defaultStopWarningSeconds, stopMessage: c.network.stopMessage, restartMessage: c.network.restartMessage },
    sdkApi: `http://127.0.0.1:${r.sdkPort}`,
    secrets: { forwarding, permissions, envFiles }
  }
}

/** Sends the node its configuration when it changed (or always with force). */
export async function pushNodeConfig (n: NodeEntry, force = false): Promise<void> {
  const l = link(n.id)
  while (l.pushing) await l.pushing.catch(() => {})
  const payload = agentPayload(n)
  const h = createHash('sha256').update(JSON.stringify(payload)).digest('hex')
  if (!force && h === l.configHash) return
  l.pushing = (async () => {
    await agentRequest(n, 'PUT', '/agent/config', payload)
    l.configHash = h
  })()
  try { await l.pushing } finally { l.pushing = null }
}

// ---------------------------------------------------------------- services on a node

/** Start of a service on its node: a fresh SDK token, the agent writes start.sh and starts it in tmux. */
export async function startRemote (n: NodeEntry, s: ServerEntry, job: Job): Promise<void> {
  const token = issueServiceToken(s)
  let failed: any = null
  try {
    await agentJob(n, `/agent/services/${encodeURIComponent(s.id)}/start`, { token }, job)
  } catch (e) {
    failed = e
  }
  remoteOpEnded(s.id)
  await refreshNode(n, false, true)
  // the connection or the agent went away while the server started: what counts is whether it runs
  if (failed && !(pidOf(s) && readyOf(s))) throw failed
  if (failed) jobLog(job, `${s.name} runs (${failed.message})`)
  // the agent swapped the bridge if that was asked for
  if (getConfig().servers.find(x => x.id === s.id)?.bridgeOnRestart) {
    updateConfig(c => { const e = c.servers.find(x => x.id === s.id); if (e) delete e.bridgeOnRestart })
    audit({ source: 'system', actor: 'bridge-update' }, 'bridge.update', s.id, { mode: 'on-restart', node: n.id })
  }
}

/** A console command (mode console), an RCON command (rcon) or whatever the server has (auto). */
export async function remoteCommand (n: NodeEntry, s: ServerEntry, command: string, mode: 'auto' | 'console' | 'rcon', timeoutMs = 15_000): Promise<string | null> {
  const r = await agentRequest<{ output: string | null }>(n, 'POST', `/agent/services/${encodeURIComponent(s.id)}/command`, { command, mode }, { timeoutMs })
  return r?.output ?? null
}

// ---------------------------------------------------------------- server pages of remote servers

const PANEL_ROUTES = new Set(['/servers/:id', '/servers/:id/start', '/servers/:id/stop', '/servers/:id/kill', '/servers/:id/restart', '/servers/:id/command',
  '/servers/:id/settings', '/servers/:id/registry', '/servers/:id/players/:player/:action', '/servers/:id/whitelist', '/servers/:id/priority',
  '/servers/:id/web', '/servers/:id/web/:port'])

/** Routes of a remote server that its agent answers (files, plugins, worlds, logs, console, properties …). */
export function forwardedNode (routePath: string, params: Params): NodeEntry | null {
  if (IS_AGENT || !routePath.startsWith('/servers/:id/') || PANEL_ROUTES.has(routePath) || !params.id) return null
  const s = getConfig().servers.find(x => x.id === params.id)
  return s ? remoteNodeOf(s) : null
}

/** What a node agent answers: its own routes, jobs, and the server pages of its services. */
export function agentAllows (routePath: string): boolean {
  if (routePath.startsWith('/agent/') || routePath === '/jobs/:job' || routePath === '/priority/apply') return true
  return routePath.startsWith('/servers/:id/') && !PANEL_ROUTES.has(routePath)
}

function looksLikeJob (j: any): j is Job {
  return j && typeof j === 'object' && typeof j.id === 'string' && ['running', 'done', 'failed'].includes(j.state) && Array.isArray(j.log) && typeof j.started === 'string'
}

/**
 * Passes a request of the panel UI/API on to the node's agent and its answer back (streams too: console, downloads,
 * uploads). A job the agent starts becomes a job of the panel that follows it.
 */
export function forwardToAgent (event: H3Event, n: NodeEntry, path: string, target: string | null): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (!existsSync(agentSocket(n.id))) return reject(createError({ statusCode: 503, statusMessage: `node ${n.id} is not connected` }))
    const inReq = event.node.req
    const headers: Record<string, string | number> = {}
    for (const h of ['content-type', 'content-length', 'accept', 'x-craftdeck-actor', 'transfer-encoding']) {
      const v = inReq.headers[h]
      if (typeof v === 'string') headers[h] = v
    }
    const out = request({ socketPath: agentSocket(n.id), method: inReq.method, path: '/api/v1' + path, headers: agentHeaders(n, headers) }, (res) => {
      const type = String(res.headers['content-type'] || '')
      const status = res.statusCode || 502
      if (type.startsWith('application/json') && !(res.headers['content-length'] && Number(res.headers['content-length']) > 32 * 1024 * 1024)) {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8')
          if (status >= 400) return reject(agentError(n, status, text))
          let json: any = null
          try { json = text ? JSON.parse(text) : null } catch { return reject(createError({ statusCode: 502, statusMessage: `node ${n.id}: invalid answer` })) }
          if (looksLikeJob(json)) {
            const agentJobId = json.id
            resolve(startJob(json.title, target, actorOf(event), job => followAgentJob(n, agentJobId, job)))
          } else resolve(json)
        })
        res.on('error', reject)
        return
      }
      if (status >= 400) {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => reject(agentError(n, status, Buffer.concat(chunks).toString('utf8'))))
        return
      }
      // a stream (server-sent events, a download): straight through
      event.node.res.statusCode = status
      for (const h of ['content-type', 'content-disposition', 'content-length', 'cache-control', 'last-modified']) {
        const v = res.headers[h]
        if (v !== undefined) event.node.res.setHeader(h, v)
      }
      if (type.startsWith('text/event-stream')) event.node.res.setHeader('x-accel-buffering', 'no')
      ;(event as any)._handled = true
      res.pipe(event.node.res)
      res.on('end', () => resolve(undefined))
      res.on('close', () => resolve(undefined))
      res.on('error', () => resolve(undefined))
      event.node.res.on('close', () => { res.destroy(); out.destroy() })
    })
    out.on('error', (e: any) => reject(createError({ statusCode: 503, statusMessage: `node ${n.id} is not reachable (${e.code || e.message})` })))
    if (inReq.method === 'GET' || inReq.method === 'HEAD') out.end()
    else inReq.pipe(out)
  })
}

/** A job the agent started for a forwarded request, followed by a job of the panel. */
export async function followAgentJob (n: NodeEntry, id: string, job: Job): Promise<unknown> {
  let seen = 0
  for (;;) {
    const j = await agentRequest<Job>(n, 'GET', `/jobs/${encodeURIComponent(id)}`, undefined, { timeoutMs: 15_000 })
    for (const l of j.log.length >= seen ? j.log.slice(seen) : j.log.slice(-5)) if (!(j.state === 'failed' && l.msg.startsWith('Error: '))) jobLog(job, l.msg)
    seen = j.log.length
    if (j.state === 'done') return j.result
    if (j.state === 'failed') throw new Error(j.error || 'failed on the node')
    await sleep(800)
  }
}

/** A node for the API/UI: settings, RAM use, connection. */
export function nodeView (n: NodeEntry) {
  return { ...n, usage: nodeUsageMb(n.id), link: nodeLinkInfo(n) }
}
