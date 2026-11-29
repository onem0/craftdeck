// CPU cores / CPU weight / MemoryLow per tmux session (systemd scopes of the tmux sessions):
// each tmux pane runs in its own systemd scope (tmux-spawn-*.scope), so priorities are set with
// "systemctl --user set-property --runtime" on that scope and taskset for all threads of its processes.
// The tmux shell itself is pinned too, so restarted java processes inherit the cores.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'

export interface PriorityResult { session: string; name: string; ok: boolean; cpus?: string; weight?: number; memoryLow?: string; processes?: number; message?: string }

function cgroupOf (pid: number): string | null {
  try {
    const line = readFileSync(`/proc/${pid}/cgroup`, 'utf8').split('\n').find(l => l.startsWith('0::'))
    return line ? line.slice(3).trim() : null
  } catch {
    return null
  }
}

const CPUS = /^[0-9,\-]+$/
const MEM = /^\d+[KMGT]?$/

async function applyOne (session: string, name: string, p: PriorityConfig): Promise<PriorityResult> {
  const pane = await tmuxPanePid(session)
  if (!pane) return { session, name, ok: false, message: 'tmux session not found' }
  const cg = cgroupOf(pane)
  if (!cg) return { session, name, ok: false, message: 'cgroup not found' }
  const unit = basename(cg)
  const props: string[] = []
  if (p.weight !== undefined) {
    if (!(p.weight >= 1 && p.weight <= 10000)) return { session, name, ok: false, message: 'invalid weight' }
    props.push(`CPUWeight=${p.weight}`)
  }
  if (p.memoryLow) {
    if (!MEM.test(p.memoryLow)) return { session, name, ok: false, message: 'invalid memoryLow' }
    props.push(`MemoryLow=${p.memoryLow}`)
  }
  if (props.length && unit.endsWith('.scope')) await tryRun('systemctl', ['--user', 'set-property', '--runtime', unit, ...props])
  let procs: number[] = []
  try {
    procs = readFileSync(`/sys/fs/cgroup${cg}/cgroup.procs`, 'utf8').split('\n').filter(Boolean).map(Number)
  } catch {}
  let n = 0
  if (p.cpus) {
    if (!CPUS.test(p.cpus)) return { session, name, ok: false, message: 'invalid cpus' }
    for (const pid of procs) if ((await tryRun('taskset', ['-a', '-p', '-c', p.cpus, String(pid)])).ok) n++
  }
  if (p.oomScoreAdj !== undefined) {
    for (const pid of procs) {
      try { writeFileSync(`/proc/${pid}/oom_score_adj`, String(p.oomScoreAdj)) } catch {}
    }
  }
  return { session, name, ok: true, cpus: p.cpus, weight: p.weight, memoryLow: p.memoryLow, processes: n || procs.length }
}

/** Applies the priorities of all servers and extra sessions (e.g. other heavy programs on the machine). */
export async function applyPriority (): Promise<PriorityResult[]> {
  const c = getConfig()
  const out: PriorityResult[] = []
  for (const s of c.servers) if (s.priority) out.push(await applyOne(s.tmux, s.name, s.priority))
  for (const e of c.extraPriority) out.push(await applyOne(e.tmux, e.name, e))
  return out
}

/** Current affinity/weight per configured session (for the UI). */
export async function currentPriority (session: string): Promise<{ cpus: string | null; weight: number | null; memoryLow: string | null }> {
  const pane = await tmuxPanePid(session)
  if (!pane) return { cpus: null, weight: null, memoryLow: null }
  const cg = cgroupOf(pane)
  const read = (f: string) => { try { return readFileSync(`/sys/fs/cgroup${cg}/${f}`, 'utf8').trim() } catch { return null } }
  const aff = await tryRun('taskset', ['-p', '-c', String(pane)])
  const ml = read('memory.low')
  return {
    cpus: aff.ok ? aff.stdout.split(':').pop()!.trim() : null,
    weight: Number(read('cpu.weight')) || null,
    memoryLow: ml && ml !== '0' ? formatBytes(Number(ml)) : null
  }
}

export function cpuCount (): number {
  return readdirSync('/sys/devices/system/cpu').filter(n => /^cpu\d+$/.test(n)).length
}

function formatBytes (n: number): string {
  if (n >= 1 << 30) return (n / (1 << 30)).toFixed(n % (1 << 30) ? 1 : 0) + 'G'
  if (n >= 1 << 20) return Math.round(n / (1 << 20)) + 'M'
  return String(n)
}
