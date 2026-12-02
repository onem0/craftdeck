// Which backups to keep (GFS – grandfather/father/son). The same rules as "restic forget --keep-*": the newest N
// (last), and per hour/day/week/month/year the newest backup of each of the last N such periods that have one.
// A backup can count for several rules. Like restic ≥ 0.17, a rule that still has room when it reaches the oldest
// backup keeps that one too (the history reaches back as far as possible). For restic repositories restic applies
// the rules itself; this function does the same for archives and for the preview in the panel (test/unit compares
// both). Periods are taken in the panel's time zone.

export function retentionEmpty (r: BackupRetention): boolean {
  return !(r.last || r.hourly || r.daily || r.weekly || r.monthly || r.yearly)
}

export function validateRetention (v: unknown): BackupRetention {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const n = (k: string) => {
    const x = o[k] === undefined || o[k] === null || o[k] === '' ? 0 : Number(o[k])
    if (!Number.isInteger(x) || x < 0 || x > 1000) throw createError({ statusCode: 400, statusMessage: `retention.${k}: a whole number 0–1000` })
    return x
  }
  return { last: n('last'), hourly: n('hourly'), daily: n('daily'), weekly: n('weekly'), monthly: n('monthly'), yearly: n('yearly') }
}

function isoWeek (y: number, m: number, d: number): string {
  const t = new Date(Date.UTC(y, m - 1, d))
  const day = (t.getUTCDay() + 6) % 7 // Monday = 0
  t.setUTCDate(t.getUTCDate() - day + 3) // the Thursday of this week decides the year
  const wy = t.getUTCFullYear()
  const jan4 = new Date(Date.UTC(wy, 0, 4))
  const week = 1 + Math.round(((t.getTime() - jan4.getTime()) / 86_400_000 - 3 + ((jan4.getUTCDay() + 6) % 7)) / 7)
  return `${wy}-W${week}`
}

const formats = new Map<string, Intl.DateTimeFormat>()

function partsIn (time: Date, timeZone: string): { y: number; m: number; d: number; h: number } {
  let f = formats.get(timeZone)
  if (!f) { f = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }); formats.set(timeZone, f) }
  const p = Object.fromEntries(f.formatToParts(time).map(x => [x.type, x.value]))
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour) }
}

/** Splits items into the ones to keep and the ones to remove. With no rule at all everything is kept. */
export function retentionKeep<T extends { id: string; time: string | Date }> (items: T[], r: BackupRetention, timeZone = 'UTC'): { keep: T[]; remove: T[]; reasons: Map<string, string[]> } {
  const reasons = new Map<string, string[]>()
  if (retentionEmpty(r)) return { keep: [...items], remove: [], reasons }
  const sorted = [...items].sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime())
  const rules: { name: keyof BackupRetention; n: number; key: (t: Date, i: number) => string }[] = [
    { name: 'last', n: r.last, key: (_t, i) => String(i) },
    { name: 'hourly', n: r.hourly, key: (t) => { const p = partsIn(t, timeZone); return `${p.y}-${p.m}-${p.d}-${p.h}` } },
    { name: 'daily', n: r.daily, key: (t) => { const p = partsIn(t, timeZone); return `${p.y}-${p.m}-${p.d}` } },
    { name: 'weekly', n: r.weekly, key: (t) => { const p = partsIn(t, timeZone); return isoWeek(p.y, p.m, p.d) } },
    { name: 'monthly', n: r.monthly, key: (t) => { const p = partsIn(t, timeZone); return `${p.y}-${p.m}` } },
    { name: 'yearly', n: r.yearly, key: (t) => String(partsIn(t, timeZone).y) }
  ]
  const kept = new Set<string>()
  for (const rule of rules) {
    if (!rule.n) continue
    let left = rule.n
    let last: string | null = null
    sorted.forEach((it, i) => {
      if (left <= 0) return
      const k = rule.key(new Date(it.time), i)
      if (k === last && i !== sorted.length - 1) return
      last = k
      left--
      kept.add(it.id)
      reasons.set(it.id, [...(reasons.get(it.id) || []), rule.name])
    })
  }
  return { keep: sorted.filter(x => kept.has(x.id)), remove: sorted.filter(x => !kept.has(x.id)), reasons }
}

/** The restic arguments of a retention. */
export function retentionArgs (r: BackupRetention): string[] {
  const a: string[] = []
  if (r.last) a.push('--keep-last', String(r.last))
  if (r.hourly) a.push('--keep-hourly', String(r.hourly))
  if (r.daily) a.push('--keep-daily', String(r.daily))
  if (r.weekly) a.push('--keep-weekly', String(r.weekly))
  if (r.monthly) a.push('--keep-monthly', String(r.monthly))
  if (r.yearly) a.push('--keep-yearly', String(r.yearly))
  return a
}
