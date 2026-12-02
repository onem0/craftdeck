// Unit test of the backup retention (GFS): fixed cases, and the same rules against "restic forget" itself
// (snapshots with chosen times in a scratch repository) – archives and the panel's preview must keep exactly what
// restic keeps for incremental backups.
//   RESTIC=<restic binary> node --experimental-strip-types --no-warnings test/unit/backup-retention.ts
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { retentionKeep } from '../../panel/server/utils/backup-retention.ts'

let bad = 0
function check (name: string, got: string[], want: string[]) {
  const ok = got.length === want.length && got.every((x, i) => x === want[i])
  if (!ok) bad++
  console.log(`${ok ? 'OK   ' : 'FAIL '}${name}${ok ? '' : `\n     got  ${got.join(' ')}\n     want ${want.join(' ')}`}`)
}
const R = (r: Partial<Record<'last' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly', number>>) => ({ last: 0, hourly: 0, daily: 0, weekly: 0, monthly: 0, yearly: 0, ...r })
const items = (times: string[]) => times.map(t => ({ id: t, time: t }))
const kept = (times: string[], r: ReturnType<typeof R>, tz = 'UTC') => retentionKeep(items(times), r, tz).keep.map(x => x.id).sort()

// ---- fixed cases
const daily = Array.from({ length: 20 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i, 3)).toISOString())
check('daily 7 keeps the newest 7 days', kept(daily, R({ daily: 7 })), daily.slice(-7))
check('daily 30 with 20 days keeps all of them', kept(daily, R({ daily: 30 })), daily)
check('last 3', kept(daily, R({ last: 3 })), daily.slice(-3))
check('nothing set keeps everything', kept(daily, R({})), [...daily].sort())
const twice = [...daily, ...daily.map(t => t.replace('T03', 'T15'))].sort()
check('two a day, daily 2: the newest of each day', kept(twice, R({ daily: 2 })), twice.filter(t => t.includes('T15')).slice(-2))
// weeks: 2026-01-01 is a Thursday (ISO week 1)
check('weekly 2', kept(daily, R({ weekly: 2 })), ['2026-01-18T03:00:00.000Z', '2026-01-20T03:00:00.000Z'])
check('weekly 10 with only 4 weeks: also the oldest backup', kept(daily, R({ weekly: 10 })), ['2026-01-01T03:00:00.000Z', '2026-01-04T03:00:00.000Z', '2026-01-11T03:00:00.000Z', '2026-01-18T03:00:00.000Z', '2026-01-20T03:00:00.000Z'])
// year change: 2025-12-31 and 2026-01-01 are in different years and months, the same ISO week
const ny = ['2025-12-30T10:00:00.000Z', '2025-12-31T10:00:00.000Z', '2026-01-01T10:00:00.000Z']
check('yearly 2 across new year', kept(ny, R({ yearly: 2 })), ['2025-12-31T10:00:00.000Z', '2026-01-01T10:00:00.000Z'])
check('yearly 3 across new year: also the oldest', kept(ny, R({ yearly: 3 })), ny)
check('weekly 1 across new year (same ISO week)', kept(ny, R({ weekly: 1 })), ['2026-01-01T10:00:00.000Z'])
// time zone: 23:30 UTC on Jan 1 is already Jan 2 in Berlin
const tz = ['2026-01-01T12:00:00.000Z', '2026-01-01T23:30:00.000Z', '2026-01-02T12:00:00.000Z']
check('daily 2 in UTC', kept(tz, R({ daily: 2 }), 'UTC'), ['2026-01-01T23:30:00.000Z', '2026-01-02T12:00:00.000Z'])
check('daily 2 in Europe/Berlin (23:30 UTC is the next day there)', kept(tz, R({ daily: 2 }), 'Europe/Berlin'), ['2026-01-01T12:00:00.000Z', '2026-01-02T12:00:00.000Z'])
// gaps: periods without a backup do not count
const gaps = ['2026-01-01T03:00:00.000Z', '2026-03-01T03:00:00.000Z', '2026-06-01T03:00:00.000Z', '2026-06-15T03:00:00.000Z']
check('monthly 3 skips empty months', kept(gaps, R({ monthly: 3 })), ['2026-01-01T03:00:00.000Z', '2026-03-01T03:00:00.000Z', '2026-06-15T03:00:00.000Z'])
check('monthly 2: the rule is used up, the oldest goes', kept(gaps, R({ monthly: 2 })), ['2026-03-01T03:00:00.000Z', '2026-06-15T03:00:00.000Z'])

// ---- against restic
const restic = process.env.RESTIC
if (!restic) console.log('SKIP comparison with restic (set RESTIC=<binary>)')
else {
  const dir = mkdtempSync(join(tmpdir(), 'cd-retention-'))
  const env = { ...process.env, RESTIC_REPOSITORY: join(dir, 'repo'), RESTIC_PASSWORD: 'test', RESTIC_CACHE_DIR: join(dir, 'cache'), TZ: 'Europe/Berlin' }
  try {
    mkdirSync(join(dir, 'data'))
    writeFileSync(join(dir, 'data', 'f'), 'x')
    execFileSync(restic, ['init', '-q'], { env })
    // irregular times over ~3 years (several a day sometimes, gaps sometimes)
    let t = Date.UTC(2023, 10, 20, 2, 0)
    const times: string[] = []
    let seed = 7
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
    while (times.length < 90) {
      t += Math.floor(rnd() < 0.2 ? rnd() * 6 * 3600_000 : rnd() < 0.85 ? (0.5 + rnd()) * 86_400_000 : (3 + rnd() * 40) * 86_400_000)
      times.push(new Date(t).toISOString())
    }
    const ids = new Map<string, string>()
    for (const tm of times) {
      const local = new Date(tm).toLocaleString('sv-SE', { timeZone: 'Europe/Berlin' })
      const out = execFileSync(restic, ['backup', '--json', '-q', '--host', 'craftdeck', '--tag', 'x', '--time', local, join(dir, 'data')], { env }).toString()
      const id = out.split('\n').map(l => { try { return JSON.parse(l) } catch { return null } }).find(m => m?.message_type === 'summary')?.snapshot_id
      ids.set(id, tm)
    }
    const policies = [R({ daily: 7, weekly: 4, monthly: 12, yearly: 3 }), R({ last: 5, daily: 14 }), R({ hourly: 10, daily: 3, weekly: 2 }), R({ weekly: 8, monthly: 6 }), R({ yearly: 10 }), R({ last: 2, monthly: 24 })]
    for (const p of policies) {
      const args = Object.entries(p).filter(([, n]) => n).flatMap(([k, n]) => [`--keep-${k}`, String(n)])
      const res = JSON.parse(execFileSync(restic, ['forget', '--dry-run', '--json', '--tag', 'x', '--group-by', 'host', ...args], { env }).toString())
      const want = (res[0].keep as any[]).map(s => ids.get(s.id)!).sort()
      const got = retentionKeep(times.map(x => ({ id: x, time: x })), p, 'Europe/Berlin').keep.map(x => x.id).sort()
      check(`same as restic forget ${args.join(' ')} (${want.length} of ${times.length})`, got, want)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

console.log(bad ? `RESULT: ${bad} FAILURES` : 'RESULT: all OK')
process.exit(bad ? 1 : 0)
