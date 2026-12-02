// Minimal RCON client (Source RCON protocol, as implemented by Minecraft) with one persistent, queued connection
// per server. Port and password are read from the server's own server.properties (no copy in the panel config).
// RCON must only listen on 127.0.0.1 (Paper binds it to server-ip).
import { Socket } from 'node:net'

interface Pending { id: number; resolve: (s: string) => void; reject: (e: Error) => void; chunks: string[]; timer?: NodeJS.Timeout }

class RconConn {
  private sock: Socket | null = null
  private buf = Buffer.alloc(0)
  private nextId = 10
  private pending: Pending | null = null
  private queue: (() => void)[] = []
  private authed = false
  private connecting: Promise<void> | null = null
  private idleTimer: NodeJS.Timeout | null = null

  constructor (private host: string, private port: number, private password: string) {}

  private write (id: number, type: number, body: string) {
    const b = Buffer.from(body, 'utf8')
    const p = Buffer.alloc(14 + b.length)
    p.writeInt32LE(10 + b.length, 0)
    p.writeInt32LE(id, 4)
    p.writeInt32LE(type, 8)
    b.copy(p, 12)
    this.sock!.write(p)
  }

  private onData (d: Buffer) {
    this.buf = Buffer.concat([this.buf, d])
    while (this.buf.length >= 4) {
      const len = this.buf.readInt32LE(0)
      if (this.buf.length < len + 4) break
      const id = this.buf.readInt32LE(4)
      const body = this.buf.subarray(12, 4 + len - 2).toString('utf8')
      this.buf = this.buf.subarray(4 + len)
      const p = this.pending
      if (!p) continue
      if (id === -1) { p.reject(new Error('RCON authentication failed')); this.pending = null; continue }
      if (id !== p.id) continue
      p.chunks.push(body)
      // long outputs come in several packets – wait briefly for more
      if (p.timer) clearTimeout(p.timer)
      p.timer = setTimeout(() => this.finish(), body.length >= 4000 ? 150 : 15)
    }
  }

  private finish () {
    const p = this.pending
    if (!p) return
    this.pending = null
    p.resolve(p.chunks.join(''))
    this.queue.shift()?.()
  }

  private connect (): Promise<void> {
    if (this.sock && this.authed) return Promise.resolve()
    if (this.connecting) return this.connecting
    this.connecting = new Promise<void>((resolve, reject) => {
      const s = new Socket()
      s.setTimeout(10000)
      s.once('error', (e) => { this.reset(); reject(e) })
      s.on('timeout', () => { s.destroy(new Error('RCON timeout')) })
      s.on('close', () => this.reset())
      s.on('data', d => this.onData(d))
      s.connect(this.port, this.host, () => {
        this.sock = s
        const id = this.nextId++
        this.pending = { id, chunks: [], resolve: () => { this.authed = true; resolve() }, reject }
        this.write(id, 3, this.password)
      })
    }).finally(() => { this.connecting = null })
    return this.connecting
  }

  private reset () {
    this.authed = false
    this.sock?.destroy()
    this.sock = null
    this.buf = Buffer.alloc(0)
    if (this.pending) { this.pending.reject(new Error('RCON connection closed')); this.pending = null }
  }

  async command (cmd: string, timeoutMs = 10000): Promise<string> {
    await this.connect()
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => this.reset(), 5 * 60_000) // close idle connections (less log noise is not an issue: 1 conn)
    return new Promise<string>((resolve, reject) => {
      const go = () => {
        if (!this.sock) { reject(new Error('RCON not connected')); this.queue.shift()?.(); return }
        const id = this.nextId++
        const t = setTimeout(() => { if (this.pending?.id === id) { this.pending = null; reject(new Error('RCON timeout')); this.reset() } }, timeoutMs)
        this.pending = { id, chunks: [], resolve: (s) => { clearTimeout(t); resolve(s) }, reject: (e) => { clearTimeout(t); reject(e) } }
        this.write(id, 2, cmd)
      }
      if (this.pending) this.queue.push(go)
      else go()
    })
  }

  close () { this.reset() }
}

const conns = new Map<string, { key: string; conn: RconConn }>()

/** RCON settings of a Paper server from its server.properties. */
export function rconInfo (s: ServerEntry): { enabled: boolean; host: string; port: number; password: string } {
  const p = readProperties(s.dir)
  return {
    enabled: p['enable-rcon'] === 'true' && !!p['rcon.password'],
    host: '127.0.0.1',
    port: Number(p['rcon.port'] || 25575),
    password: p['rcon.password'] || ''
  }
}

/** Strips Minecraft § colour codes. */
export function stripColors (s: string): string {
  return s.replace(/§[0-9a-fk-orx]/gi, '')
}

export async function rcon (s: ServerEntry, command: string, timeoutMs?: number): Promise<string> {
  if (!isGameServer(s)) throw createError({ statusCode: 400, statusMessage: 'RCON is only available on Minecraft servers (not on the proxy)' })
  oneLine(command, 4000)
  // a service on a remote node: RCON listens on 127.0.0.1 of that machine – its agent runs the command
  const rn = remoteNodeOf(s)
  if (rn) return (await remoteCommand(rn, s, command, 'rcon', (timeoutMs ?? 10_000) + 5000)) ?? ''
  const info = rconInfo(s)
  // a node agent whose services bind to a public address runs them without RCON: console + output from the log
  if (!info.enabled && IS_AGENT) return consoleOutput(s, command, timeoutMs)
  if (!info.enabled) throw createError({ statusCode: 409, statusMessage: `RCON is not enabled on ${s.id}` })
  const key = `${info.host}:${info.port}:${info.password}`
  let c = conns.get(s.id)
  if (!c || c.key !== key) {
    c?.conn.close()
    c = { key, conn: new RconConn(info.host, info.port, info.password) }
    conns.set(s.id, c)
  }
  try {
    return stripColors(await c.conn.command(command, timeoutMs))
  } catch (e: any) {
    const code = e?.code || e?.cause?.code
    throw createError({ statusCode: 503, statusMessage: code === 'ECONNREFUSED' ? `RCON of ${s.id} is not reachable (server starting or stopped?)` : `RCON: ${e?.message || e}` })
  }
}

export async function tryRcon (s: ServerEntry, command: string): Promise<string | null> {
  try { return await rcon(s, command, 5000) } catch { return null }
}
