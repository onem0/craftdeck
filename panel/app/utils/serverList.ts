// Rules of the proxy's server list: which text and which icon is shown when. Every entry (a text in motd.variants, an
// icon in motd.icons) may have conditions; the entries whose conditions hold and that have the highest priority take
// turns. The proxy bridge evaluates the same rules in Java (ServerListRules.java) – test/fixtures/server-list-cases.json
// keeps both in step (test/unit/server-list.ts and test/unit/ServerListRulesTest.java).

export interface Conditions {
  enabled?: boolean
  /** mon … sun; empty = every day */
  days?: string[]
  /** "HH:mm-HH:mm" in the time zone of the server list; the end is excluded, an earlier end goes past midnight */
  time?: string
  /** "YYYY-MM-DD" or "MM-DD" (every year), optionally with " HH:mm" */
  from?: string
  /** like from; a date without a time counts to the end of that day */
  until?: string
  minOnline?: number
  maxOnline?: number
  /** the address the player added the server with: "play.example.net", "*.example.net" */
  hosts?: string[]
  /** client version, e.g. "1.20.5" */
  minVersion?: string
  maxVersion?: string
  /** placeholder conditions joined with &&: "name", "!name", "name=value", "name!=value", "name>5", "name<=5" … */
  if?: string
  priority?: number
}

export interface TextEntry extends Conditions { name?: string; line1?: string; line2?: string; version?: string; hover?: string[]; icon?: string }
export interface IconEntry extends Conditions { name?: string; icon: string }

export interface Moment { year: number; month: number; day: number; hour: number; minute: number }
export interface Ctx {
  /** local time in the time zone of the server list */
  now: Moment
  online: number
  /** address the client pinged ("" = unknown) */
  host: string
  /** client version ("" = unknown) */
  version: string
  /** value of a placeholder, "" when unknown */
  placeholder: (name: string) => string
}

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export const MODES = ['rotate', 'sequence', 'random'] as const

const TIME = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/
const DATE = /^(?:(\d{4})-)?(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?$/
const COND = /^(!?)\s*([a-z0-9_]{1,48})\s*(?:(==|=|!=|>=|<=|>|<)\s*(.*))?$/
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/

/** A decimal number (no hex, no Infinity), or null. */
function parseNumber (s: string): number | null {
  const t = s.trim()
  if (!NUMBER.test(t)) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

/** ISO day of the week, 1 = Monday … 7 = Sunday. */
export function weekday (m: Moment): number {
  const d = new Date(Date.UTC(m.year, m.month - 1, m.day)).getUTCDay()
  return d === 0 ? 7 : d
}

function minutes (h: string, m: string, end: boolean): number | null {
  const hh = Number(h), mm = Number(m)
  if (mm > 59 || hh > 24 || (hh === 24 && (mm > 0 || !end))) return null
  return hh * 60 + mm
}

/** [from, to] in minutes of the day, or null when the text is no time window. */
export function parseTime (s: string): [number, number] | null {
  const m = TIME.exec(s.trim())
  if (!m) return null
  const a = minutes(m[1]!, m[2]!, false), b = minutes(m[3]!, m[4]!, true)
  return a === null || b === null ? null : [a, b]
}

export interface Bound { yearly: boolean; key: number }

/** A date bound: comparable key (with or without the year), or null when the text is no date. */
export function parseDate (s: string, end: boolean): Bound | null {
  const m = DATE.exec(s.trim())
  if (!m) return null
  const month = Number(m[2]), day = Number(m[3])
  const timed = m[4] !== undefined
  const hour = timed ? Number(m[4]) : end ? 23 : 0, minute = timed ? Number(m[5]) : end ? 59 : 0
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null
  const yearly = m[1] === undefined
  const key = month * 1_000_000 + day * 10_000 + hour * 100 + minute
  return { yearly, key: yearly ? key : Number(m[1]) * 100_000_000 + key }
}

function nowKey (m: Moment, yearly: boolean): number {
  const k = m.month * 1_000_000 + m.day * 10_000 + m.hour * 100 + m.minute
  return yearly ? k : m.year * 100_000_000 + k
}

/** Compares versions like 1.20.5 and 1.21 part by part (missing parts are 0). */
export function compareVersions (a: string, b: string): number {
  const pa = a.trim().split('.'), pb = b.trim().split('.')
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = parseInt(pa[i] || '0', 10) || 0, y = parseInt(pb[i] || '0', 10) || 0
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

/** Host without port, trailing dot and the Forge marker, lower case. */
export function normalizeHost (h: string): string {
  return h.split('\0')[0]!.trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '')
}

export function hostMatches (pattern: string, host: string): boolean {
  const p = normalizeHost(pattern)
  if (!p) return false
  const re = new RegExp('^' + p.split('*').map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$')
  return re.test(normalizeHost(host))
}

function truthy (v: string): boolean {
  const t = v.trim()
  return t !== '' && t.toLowerCase() !== 'false' && t !== '0'
}

/** One placeholder condition; null when it cannot be read. */
export function placeholderCondition (cond: string, value: (name: string) => string): boolean | null {
  const m = COND.exec(cond.trim())
  if (!m) return null
  const v = value(m[2]!)
  let r: boolean
  if (m[3] === undefined) r = truthy(v)
  else {
    const want = (m[4] || '').trim()
    if (m[3] === '=' || m[3] === '==') r = v.trim().toLowerCase() === want.toLowerCase()
    else if (m[3] === '!=') r = v.trim().toLowerCase() !== want.toLowerCase()
    else {
      const a = parseNumber(v), b = parseNumber(want)
      if (a === null || b === null) r = false
      else r = m[3] === '>' ? a > b : m[3] === '<' ? a < b : m[3] === '>=' ? a >= b : a <= b
    }
  }
  return m[1] ? !r : r
}

const has = (x: unknown) => x !== undefined && x !== null && x !== ''
const num = (x: unknown) => (typeof x === 'number' ? x : typeof x === 'string' ? (parseNumber(x) ?? NaN) : NaN)
const list = (x: unknown): string[] => (Array.isArray(x) ? x.map(String).map(s => s.trim()).filter(Boolean) : [])

/** Conditions written wrongly (so that the entry is never shown); [] = fine. */
export function invalid (e: Conditions): string[] {
  const out: string[] = []
  if (list(e.days).some(d => !(DAYS as readonly string[]).includes(d.toLowerCase()))) out.push('days')
  if (has(e.time) && !parseTime(String(e.time))) out.push('time')
  if (has(e.from) && !parseDate(String(e.from), false)) out.push('from')
  if (has(e.until) && !parseDate(String(e.until), true)) out.push('until')
  if (has(e.minOnline) && !Number.isFinite(num(e.minOnline))) out.push('minOnline')
  if (has(e.maxOnline) && !Number.isFinite(num(e.maxOnline))) out.push('maxOnline')
  if (has(e.if) && String(e.if).split('&&').some(c => !COND.test(c.trim()))) out.push('if')
  if (has(e.priority) && !Number.isFinite(num(e.priority))) out.push('priority')
  return out
}

/**
 * The conditions of an entry that do not hold now ([] = it may be shown). Wrongly written conditions never hold.
 * Order: enabled, days, time, from, until, minOnline, maxOnline, hosts, minVersion, maxVersion, if.
 */
export function failing (e: Conditions, c: Ctx): string[] {
  const out: string[] = []
  if (e.enabled === false) out.push('enabled')
  const days = list(e.days).map(d => d.toLowerCase())
  if (days.length && !days.includes(DAYS[weekday(c.now) - 1]!)) out.push('days')
  if (has(e.time)) {
    const t = parseTime(String(e.time))
    const n = c.now.hour * 60 + c.now.minute
    if (!t || (t[0] !== t[1] && (t[0] < t[1] ? n < t[0] || n >= t[1] : n < t[0] && n >= t[1]))) out.push('time')
  }
  const from = has(e.from) ? parseDate(String(e.from), false) : undefined
  const until = has(e.until) ? parseDate(String(e.until), true) : undefined
  if (from === null) out.push('from')
  if (until === null) out.push('until')
  if (from && until && from.yearly && until.yearly && from.key > until.key) {
    // every year across new year (12-28 … 01-02)
    const n = nowKey(c.now, true)
    if (n < from.key && n > until.key) out.push('from', 'until')
  } else {
    if (from && nowKey(c.now, from.yearly) < from.key) out.push('from')
    if (until && nowKey(c.now, until.yearly) > until.key) out.push('until')
  }
  if (has(e.minOnline) && !(c.online >= num(e.minOnline))) out.push('minOnline')
  if (has(e.maxOnline) && !(c.online <= num(e.maxOnline))) out.push('maxOnline')
  const hosts = list(e.hosts)
  if (hosts.length && !hosts.some(h => hostMatches(h, c.host))) out.push('hosts')
  if (has(e.minVersion) && (!c.version || compareVersions(c.version, String(e.minVersion)) < 0)) out.push('minVersion')
  if (has(e.maxVersion) && (!c.version || compareVersions(c.version, String(e.maxVersion)) > 0)) out.push('maxVersion')
  if (has(e.if) && !String(e.if).split('&&').every(x => placeholderCondition(x, c.placeholder) === true)) out.push('if')
  return out
}

export function priority (e: Conditions): number {
  const p = num(e.priority)
  return Number.isFinite(p) ? Math.trunc(p) : 0
}

/** Indexes of the entries that take turns now: conditions hold, highest priority among them. */
export function candidates (entries: Conditions[], c: Ctx): number[] {
  const ok = entries.map((e, i) => (failing(e, c).length ? -1 : i)).filter(i => i >= 0)
  if (!ok.length) return []
  const top = Math.max(...ok.map(i => priority(entries[i]!)))
  return ok.filter(i => priority(entries[i]!) === top)
}

/** Position in the candidates for mode rotate (the same for everybody: changes every `seconds`). */
export function rotateIndex (n: number, seconds: number, nowMs: number): number {
  return n ? Math.floor(nowMs / 1000 / Math.max(1, seconds)) % n : 0
}

/** Local time of a Date in a time zone ("" = the browser's). */
export function momentIn (d: Date, timeZone: string): Moment {
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = new Intl.DateTimeFormat('en-GB', { timeZone: timeZone || undefined, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(d)
  } catch {
    parts = new Intl.DateTimeFormat('en-GB', { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(d)
  }
  const g = (t: string) => Number(parts.find(p => p.type === t)?.value || 0)
  return { year: g('year'), month: g('month'), day: g('day'), hour: g('hour') % 24, minute: g('minute') }
}

/** "2026-12-24T18:30" -> Moment (the value of an <input type="datetime-local">). */
export function parseMoment (s: string): Moment | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(s)
  return m ? { year: +m[1]!, month: +m[2]!, day: +m[3]!, hour: +m[4]!, minute: +m[5]! } : null
}

export function momentText (m: Moment): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${m.year}-${p(m.month)}-${p(m.day)}T${p(m.hour)}:${p(m.minute)}`
}

/** Short description of the conditions for the list ("" = always). */
export function describe (e: Conditions): string[] {
  const out: string[] = []
  const days = list(e.days).map(d => d.toLowerCase())
  if (days.length && days.length < 7) out.push(DAYS.filter(d => days.includes(d)).map(d => d[0]!.toUpperCase() + d.slice(1)).join(', '))
  if (has(e.time)) out.push(String(e.time).replace(/\s*-\s*/, '–'))
  if (has(e.from) || has(e.until)) out.push(`${has(e.from) ? e.from : '…'} → ${has(e.until) ? e.until : '…'}`)
  if (has(e.minOnline) && has(e.maxOnline)) out.push(`${e.minOnline}–${e.maxOnline} online`)
  else if (has(e.minOnline)) out.push(`≥ ${e.minOnline} online`)
  else if (has(e.maxOnline)) out.push(`≤ ${e.maxOnline} online`)
  const hosts = list(e.hosts)
  if (hosts.length) out.push(hosts.join(', '))
  if (has(e.minVersion) && has(e.maxVersion)) out.push(`${e.minVersion}–${e.maxVersion}`)
  else if (has(e.minVersion)) out.push(`${e.minVersion}+`)
  else if (has(e.maxVersion)) out.push(`≤ ${e.maxVersion}`)
  if (has(e.if)) out.push(String(e.if))
  return out
}

/** Keeps only the condition fields that are set (for storing). */
export function cleanConditions (e: Conditions): Conditions {
  const out: Conditions = {}
  if (e.enabled === false) out.enabled = false
  const days = list(e.days).map(d => d.toLowerCase())
  if (days.length && days.length < 7) out.days = DAYS.filter(d => days.includes(d))
  for (const k of ['time', 'from', 'until', 'minVersion', 'maxVersion', 'if'] as const) if (has(e[k]) && String(e[k]).trim()) out[k] = String(e[k]).trim()
  for (const k of ['minOnline', 'maxOnline', 'priority'] as const) if (has(e[k]) && Number.isFinite(num(e[k])) && !(k === 'priority' && num(e[k]) === 0)) out[k] = Math.trunc(num(e[k]))
  const hosts = list(e.hosts)
  if (hosts.length) out.hosts = hosts
  return out
}

const CONDITION_KEYS = new Set(['enabled', 'days', 'time', 'from', 'until', 'minOnline', 'maxOnline', 'hosts', 'minVersion', 'maxVersion', 'if', 'priority'])

/**
 * An entry as it is stored: conditions cleaned (cleanConditions), empty optional fields left out, fields this panel
 * does not know kept as they are. `keep` are fields stored even when empty (line1/line2 of a text).
 */
export function cleanEntry (e: Record<string, any>, keep: string[] = []): Record<string, any> {
  const out: Record<string, any> = {}
  for (const [k, v] of Object.entries(e)) {
    if (CONDITION_KEYS.has(k)) continue
    if (keep.includes(k)) { out[k] = v ?? ''; continue }
    let x = v
    if (typeof x === 'string' && ['name', 'icon', 'version'].includes(k)) x = x.trim()
    if (k === 'hover' && Array.isArray(x)) x = x.map(String).filter(l => l.trim())
    if (x === undefined || x === null || x === '' || (Array.isArray(x) && !x.length)) continue
    out[k] = x
  }
  return { ...out, ...cleanConditions(e) }
}
