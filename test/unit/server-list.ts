// Unit test of the server list rules of the panel (preview) against the cases the proxy bridge is tested with too:
//   node --experimental-strip-types --no-warnings test/unit/server-list.ts
import { readFileSync } from 'node:fs'
import { candidates, cleanConditions, compareVersions, describe, failing, hostMatches, invalid, momentIn, parseMoment, rotateIndex, weekday, type Ctx } from '../../panel/app/utils/serverList.ts'

let bad = 0
function check (name: string, ok: boolean, got?: unknown) {
  if (!ok) bad++
  console.log((ok ? 'OK   ' : 'FAIL ') + name + (ok ? '' : ` -> ${JSON.stringify(got)}`))
}

const fx = JSON.parse(readFileSync(new URL('../fixtures/server-list-cases.json', import.meta.url), 'utf8'))
function ctx (over: any = {}): Ctx {
  const c = { ...fx.ctx, ...over }
  const ph: Record<string, string> = c.placeholders || {}
  return { now: parseMoment(c.now)!, online: c.online, host: c.host, version: c.version, placeholder: n => ph[n] ?? '' }
}

for (const k of fx.cases) {
  const got = failing(k.entry, ctx(k.ctx))
  check(`case: ${k.name}`, JSON.stringify(got) === JSON.stringify(k.failing), got)
}
for (const k of fx.choices) {
  const got = candidates(k.entries, ctx(k.ctx))
  check(`choice: ${k.name}`, JSON.stringify(got) === JSON.stringify(k.candidates), got)
}

// helpers of the panel only
check('weekday of 2026-12-01 is Tuesday', weekday({ year: 2026, month: 12, day: 1, hour: 0, minute: 0 }) === 2)
check('weekday of a Sunday is 7', weekday({ year: 2026, month: 12, day: 6, hour: 0, minute: 0 }) === 7)
check('versions', compareVersions('1.20.10', '1.20.9') === 1 && compareVersions('1.21', '1.21.0') === 0 && compareVersions('1.8', '26.1') === -1)
check('host * is not a regex', !hostMatches('a+b.example.net', 'aab.example.net') && hostMatches('a+b.example.net', 'a+b.example.net'))
check('rotate index changes every n seconds', rotateIndex(3, 10, 0) === 0 && rotateIndex(3, 10, 9_999) === 0 && rotateIndex(3, 10, 10_000) === 1 && rotateIndex(3, 10, 30_000) === 0)
check('rotate index of nothing', rotateIndex(0, 10, 12345) === 0)
const m = momentIn(new Date(Date.UTC(2026, 11, 31, 23, 30)), 'Europe/Berlin')
check('time zone: Berlin is ahead of UTC', m.year === 2027 && m.month === 1 && m.day === 1 && m.hour === 0 && m.minute === 30, m)
const u = momentIn(new Date(Date.UTC(2026, 5, 1, 0, 5)), 'UTC')
check('time zone: midnight is hour 0', u.hour === 0 && u.minute === 5, u)
check('unknown time zone falls back', typeof momentIn(new Date(), 'Not/AZone').year === 'number')
check('invalid lists the wrong fields', JSON.stringify(invalid({ days: ['mon', 'xyz'], time: '25:00-26:00', from: '12-24', until: 'x', if: 'a && B', minOnline: 2 })) === JSON.stringify(['days', 'time', 'until', 'if']))
check('invalid: fine', invalid({ days: ['mon'], time: '8:00-9:30', from: '2026-12-24 18:00', until: '12-26', if: 'a && b>=2', priority: 3 }).length === 0)
check('describe', JSON.stringify(describe({ days: ['sun', 'sat'], time: '18:00-23:00', from: '12-24', minOnline: 5, hosts: ['a.net'], minVersion: '1.20', if: 'x' })) ===
  JSON.stringify(['Sat, Sun', '18:00–23:00', '12-24 → …', '≥ 5 online', 'a.net', '1.20+', 'x']), describe({ days: ['sun', 'sat'] }))
check('describe: all days = always', describe({ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] }).length === 0)
check('clean drops empty fields and priority 0', JSON.stringify(cleanConditions({ enabled: true, days: [], time: ' ', from: '', priority: 0, minOnline: '' as any, hosts: [' ', 'a.net'], if: ' x ' })) ===
  JSON.stringify({ if: 'x', hosts: ['a.net'] }), cleanConditions({ hosts: [' ', 'a.net'] }))
check('clean keeps off and numbers', JSON.stringify(cleanConditions({ enabled: false, maxOnline: 0, priority: '5' as any, days: ['SAT'] })) === JSON.stringify({ enabled: false, days: ['sat'], maxOnline: 0, priority: 5 }))

console.log(bad ? `\n${bad} FAILED` : '\nall passed')
process.exit(bad ? 1 : 0)
