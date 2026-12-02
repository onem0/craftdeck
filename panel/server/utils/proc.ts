// Processes, tmux sessions and listening ports.
// Java processes are identified by their working directory (several java processes run at the same time).
// tmux is always driven with "send-keys -l" (literal text) – otherwise words like "end" are read as key names.
import { execFile, spawn } from 'node:child_process'
import { readFileSync, readdirSync, readlinkSync, existsSync } from 'node:fs'
import { promisify } from 'node:util'
import { resolve } from 'node:path'

const pexec = promisify(execFile)

export async function run (cmd: string, args: string[], opts: { timeout?: number; cwd?: string } = {}): Promise<{ stdout: string; stderr: string }> {
  const r = await pexec(cmd, args, { timeout: opts.timeout ?? 15000, cwd: opts.cwd, maxBuffer: 16 * 1024 * 1024 })
  return { stdout: r.stdout.toString(), stderr: r.stderr.toString() }
}

export async function tryRun (cmd: string, args: string[], opts: { timeout?: number; cwd?: string } = {}): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const r = await run(cmd, args, opts)
    return { ok: true, ...r }
  } catch (e: any) {
    return { ok: false, stdout: e?.stdout?.toString?.() || '', stderr: e?.stderr?.toString?.() || String(e?.message || e) }
  }
}

/** PID of the java process whose working directory is dir, or null. */
export function javaPid (dir: string): number | null {
  const want = resolve(dir)
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue
    try {
      const comm = readFileSync(`/proc/${name}/comm`, 'utf8').trim()
      if (comm !== 'java') continue
      if (readlinkSync(`/proc/${name}/cwd`) === want) return Number(name)
    } catch {}
  }
  return null
}

/** All java processes by working directory (one pass over /proc). */
export function javaProcesses (): Map<string, number> {
  const out = new Map<string, number>()
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue
    try {
      if (readFileSync(`/proc/${name}/comm`, 'utf8').trim() !== 'java') continue
      const cwd = readlinkSync(`/proc/${name}/cwd`)
      if (!out.has(cwd)) out.set(cwd, Number(name))
    } catch {}
  }
  return out
}

export function pidAlive (pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

const CLK_TCK = 100
const lastCpu = new Map<number, { t: number; ticks: number }>()

export interface ProcStats { pid: number; rssMb: number; cpuPct: number | null; threads: number; startedAt: string; uptimeS: number }

function bootTime (): number {
  const l = readFileSync('/proc/stat', 'utf8').split('\n').find(x => x.startsWith('btime '))
  return Number(l?.split(' ')[1] || 0)
}

export function procStats (pid: number): ProcStats | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    const ticks = Number(f[11]) + Number(f[12]) // utime + stime
    const threads = Number(f[17])
    const startTicks = Number(f[19])
    const status = readFileSync(`/proc/${pid}/status`, 'utf8')
    const rss = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] || 0)
    const now = Date.now()
    const prev = lastCpu.get(pid)
    lastCpu.set(pid, { t: now, ticks })
    const cpuPct = prev && now > prev.t ? Math.max(0, ((ticks - prev.ticks) / CLK_TCK) / ((now - prev.t) / 1000) * 100) : null
    const started = (bootTime() + startTicks / CLK_TCK) * 1000
    return { pid, rssMb: Math.round(rss / 1024), cpuPct: cpuPct === null ? null : Math.round(cpuPct * 10) / 10, threads, startedAt: new Date(started).toISOString(), uptimeS: Math.round((now - started) / 1000) }
  } catch {
    return null
  }
}

/** TCP ports in LISTEN state with their bind address (from /proc/net/tcp{,6}). */
export function listeningPorts (): { address: string; port: number }[] {
  return listeningSockets().map(({ address, port }) => ({ address, port }))
}

/** TCP sockets in LISTEN state with their bind address and socket inode. */
export function listeningSockets (): { address: string; port: number; inode: number }[] {
  const out: { address: string; port: number; inode: number }[] = []
  for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) {
    if (!existsSync(f)) continue
    for (const line of readFileSync(f, 'utf8').split('\n').slice(1)) {
      const p = line.trim().split(/\s+/)
      if (p.length < 4 || p[3] !== '0A') continue
      const [hexAddr, hexPort] = p[1]!.split(':') as [string, string]
      let address: string
      if (hexAddr.length === 8) {
        address = [0, 2, 4, 6].map(i => parseInt(hexAddr.slice(i, i + 2), 16)).reverse().join('.')
      } else {
        const words = []
        for (let i = 0; i < 32; i += 8) {
          const w = hexAddr.slice(i, i + 8).match(/../g)!.reverse().join('')
          words.push(w.slice(0, 4), w.slice(4))
        }
        address = words.map(w => w.replace(/^0+(?=.)/, '')).join(':')
      }
      out.push({ address, port: parseInt(hexPort, 16), inode: Number(p[9]) || 0 })
    }
  }
  return out
}

/** TCP ports a process listens on (its own sockets, matched by inode), with the bind address. */
export function processListening (pid: number): { address: string; port: number }[] {
  const inodes = new Set<number>()
  try {
    for (const fd of readdirSync(`/proc/${pid}/fd`)) {
      try {
        const m = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`))
        if (m) inodes.add(Number(m[1]))
      } catch {}
    }
  } catch { return [] }
  const seen = new Set<number>()
  const out: { address: string; port: number }[] = []
  for (const s of listeningSockets()) {
    if (!s.inode || !inodes.has(s.inode) || seen.has(s.port)) continue
    seen.add(s.port)
    out.push({ address: s.address, port: s.port })
  }
  return out.sort((a, b) => a.port - b.port)
}

export function isListening (port: number): boolean {
  return listeningPorts().some(p => p.port === port)
}

// ---------------------------------------------------------------- tmux

/** Names of all tmux sessions of this user. */
export async function tmuxSessions (): Promise<Set<string>> {
  const r = await tryRun('tmux', ['list-sessions', '-F', '#{session_name}'])
  return new Set(r.ok ? r.stdout.split('\n').map(x => x.trim()).filter(Boolean) : [])
}

export async function tmuxHasSession (name: string): Promise<boolean> {
  return (await tryRun('tmux', ['has-session', '-t', `=${name}`])).ok
}

/**
 * Creates a detached tmux session. It is started through systemd-run --scope, so that a tmux server started by
 * the panel does NOT live in the panel's cgroup – otherwise restarting the panel service would kill the servers.
 */
export async function tmuxNewSession (name: string, cwd: string): Promise<void> {
  if (await tmuxHasSession(name)) return
  const r = await tryRun('systemd-run', ['--user', '--scope', '--quiet', '--collect', '--', 'tmux', 'new-session', '-d', '-s', name, '-c', cwd])
  if (!r.ok) await run('tmux', ['new-session', '-d', '-s', name, '-c', cwd]) // no systemd user instance
}

export async function tmuxSend (name: string, text: string): Promise<void> {
  oneLine(text, 4000)
  await run('tmux', ['send-keys', '-t', `=${name}:`, '-l', text])
  await run('tmux', ['send-keys', '-t', `=${name}:`, 'Enter'])
}

export async function tmuxPanePid (name: string): Promise<number | null> {
  const r = await tryRun('tmux', ['list-panes', '-t', `=${name}:`, '-F', '#{pane_pid}'])
  const pid = Number(r.stdout.trim().split('\n')[0])
  return r.ok && pid > 0 ? pid : null
}

export async function tmuxCapture (name: string, lines = 200): Promise<string> {
  const r = await tryRun('tmux', ['capture-pane', '-p', '-J', '-t', `=${name}:`, '-S', `-${lines}`])
  return r.stdout
}

/** Starts a fully detached helper process (survives the request). */
export function spawnDetached (cmd: string, args: string[]): void {
  spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref()
}
