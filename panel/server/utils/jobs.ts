// Long-running actions (stop with warning, start, updates, wizard) run as background jobs.
// The API returns a job id immediately; UI/CLI poll /api/v1/jobs/:id.
import { randomUUID } from 'node:crypto'

export interface Job {
  id: string
  title: string
  target: string | null
  state: 'running' | 'done' | 'failed'
  log: { ts: string; msg: string }[]
  result?: unknown
  error?: string
  started: string
  finished?: string
  /** Set while a stop in this job has sent the stop command and waits for the process to end (the panel then offers force stop). */
  stopSentAt?: string
}

const jobs = new Map<string, Job>()

export function jobLog (job: Job, msg: string): void {
  job.log.push({ ts: new Date().toISOString(), msg })
  if (job.log.length > 500) job.log.shift()
}

export function startJob (title: string, target: string | null, who: Actor, fn: (job: Job) => Promise<unknown>): Job {
  const job: Job = { id: randomUUID(), title, target, state: 'running', log: [], started: new Date().toISOString() }
  jobs.set(job.id, job)
  ;(async () => {
    try {
      job.result = await fn(job)
      job.state = 'done'
      audit(who, title, target, { job: job.id, log: job.log.slice(-5).map(l => l.msg) }, true)
    } catch (e: any) {
      job.state = 'failed'
      job.error = e?.statusMessage || e?.message || String(e)
      jobLog(job, 'Error: ' + job.error)
      audit(who, title, target, { job: job.id }, false, job.error)
    } finally {
      job.finished = new Date().toISOString()
      // keep finished jobs for an hour
      setTimeout(() => jobs.delete(job.id), 3600_000).unref()
    }
  })()
  return job
}

export function getJob (id: string): Job {
  const j = jobs.get(id)
  if (!j) throw createError({ statusCode: 404, statusMessage: 'Unknown job' })
  return j
}

/** Jobs that are still running for a target (e.g. a stop of a server). */
export function runningJobs (target: string): Job[] {
  return [...jobs.values()].filter(j => j.state === 'running' && j.target === target)
}

export function listJobs (): Job[] {
  return [...jobs.values()].sort((a, b) => b.started.localeCompare(a.started)).slice(0, 50)
}

export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
