// Backup plans (what, where, when, how long), the record of every run, the queue (one backup run at a time – the
// Pi has little RAM and restic repositories take locks) and the schedule.
import { existsSync } from 'node:fs'
import { Cron } from 'croner'

const PLAN_ID = /^[a-z][a-z0-9-]{0,31}$/
const SOURCE = /^(server:[A-Za-z0-9_.-]{1,64}|template:[a-z0-9][a-z0-9_-]{0,31}\/[a-z0-9][a-z0-9_.-]{0,31}|templates|craftdeck|luckperms)$/

export function getPlan (id: string): BackupPlan {
  const p = getConfig().backups.plans.find(x => x.id === id)
  if (!p) throw createError({ statusCode: 404, statusMessage: `unknown backup plan: ${id}` })
  return p
}

function bad (msg: string): never { throw createError({ statusCode: 400, statusMessage: msg }) }

export const RETENTION_PRESET: BackupRetention = { last: 0, hourly: 0, daily: 7, weekly: 4, monthly: 12, yearly: 3 }

/** Checks a source of a plan ("server:main", "template:lobby/default", "templates", "craftdeck", "luckperms"). */
export function checkSource (s: string): string {
  if (!SOURCE.test(s)) bad(`unknown source ${s}`)
  if (s.startsWith('server:')) {
    const srv = getServer(s.slice(7))
    if (srv.dynamic) bad(`${srv.id} is a dynamic service – it is made from templates on every start; back up its templates instead`)
  }
  if (s.startsWith('template:')) { if (!existsTemplate(s.slice(9))) bad(`unknown template ${s.slice(9)}`) }
  return s
}

function existsTemplate (ref: string): boolean {
  try { return existsSync(templateDir(ref)) } catch { return false }
}

export function validatePlan (b: any, cur?: BackupPlan): BackupPlan {
  const name = oneLine(String(b.name ?? cur?.name ?? ''), 80).trim()
  if (!name) bad('name required')
  const id = cur?.id || String(b.id || '').trim() || slugId(name)
  if (!PLAN_ID.test(id)) bad('id: a-z, 0-9 and -, starting with a letter')
  const sources = (Array.isArray(b.sources) ? b.sources : cur?.sources || []).map((x: unknown) => checkSource(String(x)))
  if (!sources.length) bad('at least one source')
  if (sources.length > 50) bad('at most 50 sources')
  const targets = [...new Set((Array.isArray(b.targets) ? b.targets : cur?.targets || []).map((x: unknown) => String(x)))] as string[]
  if (!targets.length || targets.length > 3) bad('one to three targets')
  for (const t of targets) getTarget(t)
  const mode = b.mode ?? cur?.mode ?? 'incremental'
  if (mode !== 'incremental' && mode !== 'archive') bad('mode: incremental or archive')
  const compression = b.compression ?? cur?.compression ?? 'gzip'
  if (compression !== 'gzip' && compression !== 'zstd') bad('compression: gzip or zstd')
  // craftdeck's own data holds every secret (API token, node keys, the keys of the backups): only encrypted
  if (mode === 'archive' && sources.includes('craftdeck')) bad('"craftdeck itself" holds every secret of the network (API token, node keys, backup keys) – it is only backed up incrementally (encrypted); put it into a plan of its own')
  const consistency = b.consistency ?? cur?.consistency ?? 'save'
  if (consistency !== 'save' && consistency !== 'stop') bad('consistency: save or stop')
  let schedule: BackupPlan['schedule'] = b.schedule === undefined ? cur?.schedule ?? null : b.schedule
  if (schedule) {
    const cron = oneLine(String((schedule as any).cron || ''), 100).trim()
    const timezone = (schedule as any).timezone ? oneLine(String((schedule as any).timezone), 64) : undefined
    try { new Cron(cron, { timezone: timezone || getConfig().panel.timezone }) } catch { bad(`invalid cron expression "${cron}"`) }
    // more often than every 15 minutes makes no sense for a Pi (and keeps the queue busy)
    const c = new Cron(cron, { timezone: timezone || getConfig().panel.timezone })
    const next = c.nextRuns(3)
    if (next.length >= 2 && next[1]!.getTime() - next[0]!.getTime() < 15 * 60_000) bad('a backup at most every 15 minutes')
    schedule = { cron, ...(timezone ? { timezone } : {}) }
  } else schedule = null
  const retention = validateRetention(b.retention ?? cur?.retention ?? RETENTION_PRESET)
  const include = validateGlobList(b.include ?? cur?.include ?? [], 'include')
  const exclude = validateGlobList(b.exclude ?? cur?.exclude ?? SERVER_DEFAULT_EXCLUDES, 'exclude', 100)
  return {
    id, name, enabled: b.enabled ?? cur?.enabled ?? true, sources, include, exclude, mode, compression, targets, schedule, retention, consistency,
    createdAt: cur?.createdAt || new Date().toISOString()
  }
}

export function savePlan (p: BackupPlan, isNew: boolean): BackupPlan {
  updateConfig((c) => {
    const i = c.backups.plans.findIndex(x => x.id === p.id)
    if (isNew && i >= 0) throw createError({ statusCode: 409, statusMessage: `a plan ${p.id} exists already` })
    if (i >= 0) c.backups.plans[i] = p
    else c.backups.plans.push(p)
  })
  return p
}

export function deletePlan (id: string): void {
  getPlan(id)
  updateConfig(c => { c.backups.plans = c.backups.plans.filter(p => p.id !== id) })
}

export function validateSafety (b: any): BackupSafety {
  const cur = getConfig().backups.safety
  const keepLast = Number(b.keepLast ?? cur.keepLast)
  const minIntervalMinutes = Number(b.minIntervalMinutes ?? cur.minIntervalMinutes)
  if (!Number.isInteger(keepLast) || keepLast < 1 || keepLast > 100) bad('keepLast: 1–100')
  if (!Number.isInteger(minIntervalMinutes) || minIntervalMinutes < 0 || minIntervalMinutes > 1440) bad('minIntervalMinutes: 0–1440')
  const target = String(b.target ?? cur.target)
  if (target !== 'safety') getTarget(target)
  const on = { ...cur.on }
  for (const k of Object.keys(on) as (keyof BackupSafety['on'])[]) if (b.on && typeof b.on[k] === 'boolean') on[k] = b.on[k]
  return { enabled: b.enabled ?? cur.enabled, target, keepLast, minIntervalMinutes, on }
}

/** The servers a source stands for (for "which plans cover this server"). */
export function planServers (p: BackupPlan): string[] {
  return p.sources.filter(s => s.startsWith('server:')).map(s => s.slice(7))
}

export function nextPlanRun (p: BackupPlan, after = new Date()): Date | null {
  if (!p.schedule || !p.enabled) return null
  try { return new Cron(p.schedule.cron, { timezone: p.schedule.timezone || getConfig().panel.timezone }).nextRun(after) } catch { return null }
}

// ---------------------------------------------------------------- runs

export interface BackupRunRow {
  id: number; kind: string; plan: string | null; target: string; source: string; reason: string; actor: string | null; state: string
  started: string; finished: string | null; snapshot: string | null; bytes_added: number | null; bytes_total: number | null; files: number | null; message: string | null; job: string | null
}

export function insertRun (r: { kind: string; plan: string | null; target: string; source: string; reason: string; actor: string | null; job: string | null }): number {
  const res = useDb().prepare('INSERT INTO backup_runs(kind, plan, target, source, reason, actor, state, started, job) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(r.kind, r.plan, r.target, r.source, r.reason, r.actor, 'running', new Date().toISOString(), r.job)
  return Number(res.lastInsertRowid)
}

export function finishRun (id: number, r: { state: 'done' | 'failed' | 'skipped'; snapshot?: string | null; bytesAdded?: number | null; bytesTotal?: number | null; files?: number | null; message?: string | null }): void {
  useDb().prepare('UPDATE backup_runs SET state=?, finished=?, snapshot=?, bytes_added=?, bytes_total=?, files=?, message=? WHERE id=?')
    .run(r.state, new Date().toISOString(), r.snapshot ?? null, r.bytesAdded ?? null, r.bytesTotal ?? null, r.files ?? null, r.message ? String(r.message).slice(0, 1000) : null, id)
}

export function listRuns (q: { plan?: string; source?: string; target?: string; kind?: string; limit?: number; before?: number } = {}): BackupRunRow[] {
  const where: string[] = []
  const args: (string | number)[] = []
  if (q.plan) { where.push('plan = ?'); args.push(q.plan) }
  if (q.source) { where.push('source = ?'); args.push(q.source) }
  if (q.target) { where.push('target = ?'); args.push(q.target) }
  if (q.kind) { where.push('kind = ?'); args.push(q.kind) }
  if (q.before) { where.push('id < ?'); args.push(q.before) }
  const limit = Math.min(Math.max(q.limit || 50, 1), 500)
  return useDb().prepare(`SELECT * FROM backup_runs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ${limit}`).all(...args) as unknown as BackupRunRow[]
}

/** Runs that were still "running" when the panel stopped; returns the servers whose saving may still be paused. */
export function markInterruptedRuns (): string[] {
  const rows = useDb().prepare("SELECT DISTINCT source FROM backup_runs WHERE state='running' AND kind='backup' AND source LIKE 'server:%'").all() as { source: string }[]
  useDb().prepare("UPDATE backup_runs SET state='failed', finished=?, message='the panel stopped during this run' WHERE state='running'").run(new Date().toISOString())
  return rows.map(r => r.source.slice(7))
}

export function lastRun (q: { plan?: string; source?: string; kind?: string; reason?: string; state?: string }): BackupRunRow | null {
  const where = ['1=1']
  const args: string[] = []
  for (const [k, v] of Object.entries(q)) if (v) { where.push(`${k} ${k === 'reason' && v.endsWith('%') ? 'LIKE' : '='} ?`); args.push(v) }
  return (useDb().prepare(`SELECT * FROM backup_runs WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 1`).get(...args) as unknown as BackupRunRow | undefined) || null
}

// ---------------------------------------------------------------- queue

let chain: Promise<unknown> = Promise.resolve()
let waiting = 0
let current: string | null = null

/** Runs fn after every backup work queued before it (one at a time). */
export function backupExclusive<T> (label: string, job: Job | null, fn: () => Promise<T>): Promise<T> {
  if (job && (current || waiting)) jobLog(job, `waiting for ${current || 'other backup work'} (${waiting} queued) …`)
  waiting++
  const p = chain.then(async () => {
    waiting--
    current = label
    try { return await fn() } finally { current = null }
  }, async () => {
    waiting--
    current = label
    try { return await fn() } finally { current = null }
  })
  chain = p.catch(() => {})
  return p as Promise<T>
}

export function backupQueueInfo () { return { current, waiting } }

// ---------------------------------------------------------------- schedule

const SCHED: Actor = { source: 'scheduler', actor: 'backup-schedule' }
let timer: NodeJS.Timeout | null = null
const scheduledRunning = new Set<string>()

/** Every 30 s: plans whose next time passed since their last scheduled run (a run missed while the panel was down is made up once). */
export function backupTick (): void {
  const now = new Date()
  for (const p of getConfig().backups.plans) {
    if (!p.enabled || !p.schedule || scheduledRunning.has(p.id)) continue
    const key = `backup.plan.${p.id}.lastScheduled`
    const last = getSetting(key)
    if (!last) { setSetting(key, now.toISOString()); continue } // a new plan: from now on
    const due = nextPlanRun(p, new Date(last))
    if (!due || due.getTime() > now.getTime()) continue
    setSetting(key, now.toISOString())
    scheduledRunning.add(p.id)
    const late = now.getTime() - due.getTime() > 5 * 60_000
    const job = startPlanRun(p.id, { reason: 'schedule', actor: SCHED, note: late ? `made up – was due ${due.toISOString()}` : undefined })
    const watch = setInterval(() => { if (job.state !== 'running') { clearInterval(watch); scheduledRunning.delete(p.id) } }, 5000)
  }
}

let lastMaintenanceCheck = 0

/** The safety repository gets no plan runs: prune/check it once a day in the background while nothing else runs. */
function maintainSafetyTarget (): void {
  if (Date.now() - lastMaintenanceCheck < 3600_000 || current || waiting) return
  lastMaintenanceCheck = Date.now()
  const c = getConfig().backups
  const t = c.targets.find(x => x.id === c.safety.target)
  if (!t) return
  const st = targetState(t.id)
  if (!st.initialized || (st.lastPrune && Date.now() - Date.parse(st.lastPrune) < 24 * 3600_000)) return
  startJob('backup.maintenance', t.id, SCHED, job => backupExclusive(`maintenance of ${t.name}`, job, () => maintainTargetLocked(t, job)))
}

export function startBackupScheduler (): void {
  if (timer || IS_AGENT) return
  try {
    const paused = markInterruptedRuns()
    if (paused.length) setTimeout(() => { resumeSavingAfterRestart(paused).catch(() => {}) }, 15_000).unref()
  } catch (e) { console.error('[craftdeck] backups', e) }
  timer = setInterval(() => {
    try { backupTick() } catch (e) { console.error('[craftdeck] backup schedule', e) }
    try { maintainSafetyTarget() } catch (e) { console.error('[craftdeck] backup maintenance', e) }
  }, 30_000)
  timer.unref()
}

/** How many backups a retention keeps with a schedule, and how old the oldest one is (simulated). */
export function retentionPreview (r: BackupRetention, cron: string, timezone?: string): { keep: number; oldest: string | null; runsPerDay: number } {
  const tz = timezone || getConfig().panel.timezone
  let c: Cron
  try { c = new Cron(cron, { timezone: tz }) } catch { throw createError({ statusCode: 400, statusMessage: `invalid cron expression "${cron}"` }) }
  const now = Date.now()
  const days = Math.min(3660, Math.max(14, r.yearly * 366 + 31, r.monthly * 31 + 31, r.weekly * 7 + 7, r.daily + 2, Math.ceil(r.hourly / 24) + 2, 2))
  const times: Date[] = []
  let at = new Date(now - days * 86_400_000)
  while (times.length < 40_000) {
    const n = c.nextRun(at)
    if (!n || n.getTime() > now) break
    times.push(n)
    at = n
  }
  const perDay = times.length / days
  if (retentionEmpty(r)) return { keep: times.length, oldest: times[0]?.toISOString() || null, runsPerDay: Math.round(perDay * 10) / 10 }
  const { keep } = retentionKeep(times.map((t, i) => ({ id: String(i), time: t })), r, tz)
  return { keep: keep.length, oldest: keep.length ? new Date(keep[keep.length - 1]!.time).toISOString() : null, runsPerDay: Math.round(perDay * 10) / 10 }
}
