// Automation ("what should happen"): rules with a trigger and a list of actions.
// Triggers: fixed date/time or cron. Actions: console command, broadcast, start/stop/restart, module action
// (any action a plugin offers through the craftdeck SDK, e.g. "reload" or "announce"), a backup plan.
// Missed one-shot rules (panel was not running) are caught up on start if catch_up is set, otherwise marked as missed.
import { Cron } from 'croner'

export type Trigger =
  | { type: 'at'; at: string } // ISO with offset, e.g. 2026-12-04T00:00:00+01:00
  | { type: 'cron'; cron: string; timezone?: string }

export type Action =
  | { type: 'module'; module: string; action: string; params?: Record<string, unknown>; service?: string }
  | { type: 'command'; server: string; command: string }
  | { type: 'broadcast'; message: string }
  | { type: 'restart'; server: string; warnSeconds?: number }
  | { type: 'start'; server: string }
  | { type: 'stop'; server: string; warnSeconds?: number }
  | { type: 'backup'; plan: string; sources?: string[] }

export interface Rule { id: number; name: string; enabled: boolean; trigger: Trigger; actions: Action[]; catchUp: boolean; lastRun: string | null; lastResult: string | null; missed: string | null; created: string; updated: string; nextRun: string | null }

/** Time of the next (or only) run. */
export function nextRun (r: Pick<Rule, 'trigger' | 'lastRun'>, from = new Date()): Date | null {
  const t = r.trigger
  if (t.type === 'at') return new Date(t.at)
  if (t.type !== 'cron') return null // triggers of older versions
  try {
    return new Cron(t.cron, { timezone: t.timezone || getConfig().panel.timezone }).nextRun(from) || null
  } catch {
    return null
  }
}

function rowToRule (row: any): Rule {
  const r: Rule = {
    id: row.id, name: row.name, enabled: !!row.enabled, trigger: JSON.parse(row.trigger), actions: JSON.parse(row.actions),
    catchUp: !!row.catch_up, lastRun: row.last_run, lastResult: row.last_result, missed: row.missed, created: row.created, updated: row.updated, nextRun: null
  }
  const n = nextRun(r)
  r.nextRun = n ? n.toISOString() : null
  return r
}

export function listRules (): Rule[] {
  return (useDb().prepare('SELECT * FROM rules ORDER BY id').all() as any[]).map(rowToRule)
}

export function getRule (id: number): Rule {
  const row = useDb().prepare('SELECT * FROM rules WHERE id = ?').get(id)
  if (!row) throw createError({ statusCode: 404, statusMessage: 'Unknown rule' })
  return rowToRule(row)
}

function validate (trigger: Trigger, actions: Action[]): void {
  if (trigger.type === 'at') { if (isNaN(new Date(trigger.at).getTime())) throw createError({ statusCode: 400, statusMessage: 'Invalid date' }) }
  else if (trigger.type === 'cron') { try { new Cron(trigger.cron) } catch { throw createError({ statusCode: 400, statusMessage: 'Invalid cron expression' }) } }
  else throw createError({ statusCode: 400, statusMessage: 'Unknown trigger' })
  if (!Array.isArray(actions) || !actions.length) throw createError({ statusCode: 400, statusMessage: 'At least one action' })
  for (const a of actions) {
    switch (a.type) {
      case 'module': getModule(a.module).actions.find(x => x.id === a.action) || (() => { throw createError({ statusCode: 400, statusMessage: `unknown action ${a.module}/${a.action}` }) })(); if (a.service) getServer(a.service); break
      case 'command': getServer(a.server); oneLine(a.command, 1000); break
      case 'broadcast': oneLine(a.message, 500); break
      case 'restart': case 'start': case 'stop': getServer(a.server); break
      case 'backup': { const p = getPlan(a.plan); for (const x of a.sources || []) if (!p.sources.includes(x)) throw createError({ statusCode: 400, statusMessage: `${x} is not a source of plan ${p.id}` }); break }
      default: throw createError({ statusCode: 400, statusMessage: 'Unknown action' })
    }
  }
}

export function saveRule (input: { id?: number; name: string; enabled: boolean; trigger: Trigger; actions: Action[]; catchUp?: boolean }): Rule {
  validate(input.trigger, input.actions)
  const now = new Date().toISOString()
  const name = oneLine(input.name, 120)
  const db = useDb()
  if (input.id) {
    getRule(input.id)
    db.prepare('UPDATE rules SET name=?, enabled=?, trigger=?, actions=?, catch_up=?, updated=?, missed=NULL WHERE id=?')
      .run(name, input.enabled ? 1 : 0, JSON.stringify(input.trigger), JSON.stringify(input.actions), input.catchUp === false ? 0 : 1, now, input.id)
    return getRule(input.id)
  }
  const r = db.prepare('INSERT INTO rules(name, enabled, trigger, actions, catch_up, created, updated) VALUES(?,?,?,?,?,?,?)')
    .run(name, input.enabled ? 1 : 0, JSON.stringify(input.trigger), JSON.stringify(input.actions), input.catchUp === false ? 0 : 1, now, now)
  return getRule(Number(r.lastInsertRowid))
}

export function deleteRule (id: number): void {
  getRule(id)
  useDb().prepare('DELETE FROM rules WHERE id = ?').run(id)
}

export function setRuleEnabled (id: number, enabled: boolean): Rule {
  getRule(id)
  useDb().prepare('UPDATE rules SET enabled=?, updated=? WHERE id=?').run(enabled ? 1 : 0, new Date().toISOString(), id)
  return getRule(id)
}

// ---------------------------------------------------------------- running actions

async function runRuleAction (a: Action, job: Job): Promise<string> {
  switch (a.type) {
    case 'module': {
      const res = await runAction(a.module, a.action, a.params || {}, a.service)
      if (!res.every(x => x.ok)) throw new Error(res.map(x => `${x.service}: ${x.message}`).join('; '))
      return res.map(x => `${x.service}: ${x.message}`).join('; ')
    }
    case 'command': return (await command(getServer(a.server), a.command)) ?? 'sent'
    case 'broadcast': await broadcastNetwork(a.message); return 'broadcast sent'
    case 'restart': await restartServer(getServer(a.server), job, a.warnSeconds); return 'restarted'
    case 'start': await startServer(getServer(a.server), job); return 'started'
    case 'stop': await stopServer(getServer(a.server), job, { warnSeconds: a.warnSeconds }); return 'stopped'
    case 'backup': {
      const inner = startPlanRun(a.plan, { reason: 'automation', actor: SYSTEM, sources: a.sources })
      const r = await followLocalJob(inner, job) as { backups?: number }
      return `${r?.backups ?? 0} backup(s) done`
    }
    default: throw new Error(`unsupported action ${(a as { type: string }).type}`)
  }
}

const runningRules = new Set<number>()

export function runRule (r: Rule, who: Actor, note?: string): Job {
  runningRules.add(r.id)
  return startJob(`automation.run`, `rule:${r.id}`, who, async (job) => {
   try {
    jobLog(job, `Rule "${r.name}"${note ? ` (${note})` : ''}`)
    const results: string[] = []
    for (const a of r.actions) {
      try {
        const res = await runRuleAction(a, job)
        results.push(`${a.type}: ${res}`.slice(0, 300))
        jobLog(job, `${a.type}: ${res}`.slice(0, 500))
      } catch (e: any) {
        results.push(`${a.type}: ERROR ${e.statusMessage || e.message}`)
        jobLog(job, `${a.type} failed: ${e.statusMessage || e.message}`)
      }
    }
    useDb().prepare('UPDATE rules SET last_run=?, last_result=? WHERE id=?').run(new Date().toISOString(), (note ? `[${note}] ` : '') + results.join(' | '), r.id)
    return results
   } finally {
    runningRules.delete(r.id)
   }
  })
}

const SYSTEM: Actor = { source: 'scheduler', actor: 'scheduler' }
let timer: NodeJS.Timeout | null = null
const lastCronCheck = new Map<number, number>()

/** Called every 15 s. One-shot rules run once when due; cron rules run when a scheduled time passed since the last check. */
export function schedulerTick (startup = false): void {
  const now = Date.now()
  for (const r of listRules()) {
    if (!r.enabled || runningRules.has(r.id)) continue
    if (r.trigger.type === 'cron') {
      const since = lastCronCheck.get(r.id) ?? now
      lastCronCheck.set(r.id, now)
      const n = nextRun(r, new Date(since))
      if (!startup && n && n.getTime() <= now) runRule(r, SYSTEM)
      continue
    }
    if (r.lastRun) continue
    const due = nextRun(r)
    if (!due || due.getTime() > now) continue
    const late = now - due.getTime()
    if (startup && late > 120_000) {
      if (r.catchUp) runRule(r, SYSTEM, `caught up, was due ${due.toISOString()}`)
      else if (!r.missed) {
        useDb().prepare('UPDATE rules SET missed=? WHERE id=?').run(due.toISOString(), r.id)
        audit(SYSTEM, 'automation.missed', `rule:${r.id}`, { due: due.toISOString() }, false, 'Panel was not running at the scheduled time')
      }
      continue
    }
    if (!r.missed) runRule(r, SYSTEM)
  }
}

export function startScheduler (): void {
  if (timer) return
  try { schedulerTick(true) } catch (e) { console.error('[craftdeck] scheduler', e) }
  timer = setInterval(() => { try { schedulerTick() } catch (e) { console.error('[craftdeck] scheduler', e) } }, 15_000)
}
