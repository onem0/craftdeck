// Host values: CPU load, RAM, disks; temperature and fan speed only when the system exposes them
// (/sys/class/thermal, /sys/class/hwmon) – null otherwise.
import { existsSync, readFileSync, readdirSync, statfsSync } from 'node:fs'
import { hostname, uptime, loadavg, cpus } from 'node:os'
import { join } from 'node:path'

function readNum (f: string): number | null {
  try { return Number(readFileSync(f, 'utf8').trim()) } catch { return null }
}

function fanRpm (): number | null {
  const base = '/sys/class/hwmon'
  if (!existsSync(base)) return null
  for (const h of readdirSync(base)) {
    for (const n of [1, 2, 3]) {
      const v = readNum(join(base, h, `fan${n}_input`))
      if (v) return v
    }
  }
  return null
}

/** Highest temperature of the CPU-like thermal zones (or of all zones), null without sensors. */
function cpuTemp (): number | null {
  const base = '/sys/class/thermal'
  if (!existsSync(base)) return null
  let best: number | null = null
  let cpuLike = false
  for (const z of readdirSync(base).filter(n => n.startsWith('thermal_zone'))) {
    const v = readNum(join(base, z, 'temp'))
    if (v === null || v <= 0) continue
    let type = ''
    try { type = readFileSync(join(base, z, 'type'), 'utf8').trim().toLowerCase() } catch {}
    const isCpu = /cpu|x86_pkg|coretemp|k10temp|soc|package/.test(type)
    if (isCpu && !cpuLike) { best = v; cpuLike = true } else if (isCpu === cpuLike && (best === null || v > best)) best = v
  }
  return best === null ? null : Math.round(best / 100) / 10
}

let lastCpu: { idle: number; total: number } | null = null
function cpuUsage (): number | null {
  const line = readFileSync('/proc/stat', 'utf8').split('\n')[0]!.split(/\s+/).slice(1).map(Number)
  const idle = line[3]! + (line[4] || 0)
  const total = line.reduce((a, b) => a + b, 0)
  const prev = lastCpu
  lastCpu = { idle, total }
  if (!prev || total === prev.total) return null
  return Math.round((1 - (idle - prev.idle) / (total - prev.total)) * 1000) / 10
}

function meminfo (): { totalMb: number; availableMb: number; swapUsedMb: number } {
  const m = Object.fromEntries(readFileSync('/proc/meminfo', 'utf8').split('\n').filter(Boolean).map(l => {
    const [k, v] = l.split(':') as [string, string]
    return [k, Number(v.trim().split(' ')[0])]
  }))
  return { totalMb: Math.round(m.MemTotal / 1024), availableMb: Math.round(m.MemAvailable / 1024), swapUsedMb: Math.round((m.SwapTotal - m.SwapFree) / 1024) }
}

export function hostStatus () {
  const mem = meminfo()
  const disks: { path: string; totalGb: number; freeGb: number }[] = []
  const seen = new Set<string>()
  for (const p of ['/', ...getConfig().servers.filter(s => !isRemote(s)).map(s => s.dir)]) {
    try {
      const st = statfsSync(p)
      const key = `${st.blocks}-${st.bsize}`
      if (seen.has(key)) continue
      seen.add(key)
      disks.push({ path: p, totalGb: Math.round(st.blocks * st.bsize / 1e9 * 10) / 10, freeGb: Math.round(st.bavail * st.bsize / 1e9 * 10) / 10 })
    } catch {}
  }
  return {
    hostname: hostname(),
    uptimeS: Math.round(uptime()),
    cpuCount: cpus().length,
    load: loadavg().map(x => Math.round(x * 100) / 100),
    cpuPct: cpuUsage(),
    cpuTempC: cpuTemp(),
    fanRpm: fanRpm(),
    memory: mem,
    disks
  }
}
