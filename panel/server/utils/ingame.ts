// In-game administration (/cloud on the proxy): the Velocity bridge checks the player's permission and sends the
// action here with its service token. Only proxy services may do this, always with an actor (player:<name> or
// console), and only for the routes below – everything else goes through "exec" (the CLI, with a denylist).
// Each request is run against the normal API (same validation and jobs) and recorded in the audit log.
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import type { H3Event } from 'h3'

export interface IngameActor { kind: 'player' | 'console'; name: string }

const NAME = /^[A-Za-z0-9_]{1,16}$/
const ID = '[A-Za-z0-9][A-Za-z0-9_.-]{0,63}'

export function ingameActor (a: unknown): IngameActor {
  const x = (a && typeof a === 'object' ? a : {}) as { kind?: string; name?: string }
  if (x.kind === 'console') return { kind: 'console', name: 'console' }
  if (x.kind === 'player' && typeof x.name === 'string' && NAME.test(x.name)) return { kind: 'player', name: x.name }
  throw createError({ statusCode: 400, statusMessage: 'actor required: {kind: "player", name} or {kind: "console"}' })
}

export function actorLabel (a: IngameActor): string {
  return a.kind === 'console' ? 'console' : `player:${a.name}`
}

/** The proxy that sends an admin action – Paper services (and unknown ones) are refused. */
export function adminProxy (event: H3Event): ServerEntry {
  const s = sdkService(event)
  if (s.type !== 'velocity') throw createError({ statusCode: 403, statusMessage: 'admin actions are only accepted from a proxy service' })
  return s
}

interface Allowed { method: string; re: RegExp; keys?: string[]; check?: (b: Record<string, any>) => void }

const only = (b: Record<string, any>, keys: string[]) => {
  for (const k of Object.keys(b)) if (!keys.includes(k)) throw createError({ statusCode: 400, statusMessage: `not allowed in game: ${k}` })
}

const ALLOWED: Allowed[] = [
  { method: 'GET', re: /^\/cloud(\/(services|tasks|groups|templates|network|nodes))?$/ },
  { method: 'GET', re: new RegExp(`^/cloud/tasks/${ID}$`) },
  { method: 'GET', re: new RegExp(`^/servers/${ID}$`) },
  { method: 'GET', re: /^\/jobs\/[\w-]{8,64}$/ },
  { method: 'GET', re: /^\/modules\/bridge$/ },
  { method: 'PUT', re: new RegExp(`^/cloud/tasks/${ID}$`), keys: ['minServices', 'maxServices', 'enabled', 'maintenance'] },
  { method: 'PUT', re: new RegExp(`^/cloud/groups/${ID}$`), keys: ['maintenance'] },
  { method: 'PUT', re: /^\/cloud\/maintenance$/, keys: ['enabled'] },
  { method: 'POST', re: new RegExp(`^/cloud/tasks/${ID}/launch$`), keys: [] },
  { method: 'POST', re: new RegExp(`^/cloud/services/${ID}/(start|stop|restart)$`), keys: ['warnSeconds'] },
  { method: 'POST', re: new RegExp(`^/servers/${ID}/command$`), keys: ['command'] },
  { method: 'POST', re: new RegExp(`^/cloud/services/${ID}/copy-to-template$`), keys: ['template'] },
  {
    method: 'PUT', re: /^\/modules\/bridge\/settings$/, keys: ['scope', 'scopeId', 'values'],
    check: (b) => {
      if (b.scope !== 'network') throw createError({ statusCode: 400, statusMessage: 'only network settings' })
      only(b.values && typeof b.values === 'object' ? b.values : {}, ['maintenance.bypass-players'])
    }
  }
]

function selfUrl (): string {
  return `http://127.0.0.1:${getConfig().panel.port}/api/v1`
}

/** Runs one allowed API request for an in-game actor. Returns {status, data} – API errors are returned, not thrown. */
export async function ingameRequest (actor: IngameActor, method: string, path: string, query: unknown, b: unknown): Promise<{ status: number; data: unknown }> {
  const m = String(method || '').toUpperCase()
  const p = String(path || '')
  const rule = ALLOWED.find(r => r.method === m && r.re.test(p))
  if (!rule) throw createError({ statusCode: 403, statusMessage: `not available in game: ${m} ${p}` })
  const bodyObj = (b && typeof b === 'object' && !Array.isArray(b) ? b : {}) as Record<string, any>
  if (rule.keys) only(bodyObj, rule.keys)
  rule.check?.(bodyObj)
  const qs = query && typeof query === 'object' ? '?' + new URLSearchParams(Object.entries(query as Record<string, unknown>).map(([k, v]) => [k, String(v)])).toString() : ''
  const res = await fetch(selfUrl() + p + (qs === '?' ? '' : qs), {
    method: m,
    headers: {
      authorization: 'Bearer ' + readToken(),
      'x-craftdeck-client': 'ingame',
      'x-craftdeck-actor': actorLabel(actor),
      ...(m === 'GET' ? {} : { 'content-type': 'application/json' })
    },
    body: m === 'GET' ? undefined : JSON.stringify(bodyObj),
    signal: AbortSignal.timeout(30_000)
  })
  const text = await res.text()
  let data: unknown = text
  try { data = JSON.parse(text) } catch {}
  return { status: res.status, data }
}

// ---------------------------------------------------------------- exec: the CLI for everything else

/**
 * Commands that are not available through /cloud exec, because they reveal or change secrets, change who may reach
 * the panel, replace the program, read/write files on the panel machine, or bypass this list (raw API access).
 * Checked on the first one or two words; the flags --actor and --password are refused everywhere.
 */
export const EXEC_DENY: { words: string[]; why: string }[] = [
  { words: ['password'], why: 'panel password' },
  { words: ['token'], why: 'API token' },
  { words: ['settings'], why: 'panel settings (bind addresses, allowlist, password)' },
  { words: ['panel-restart'], why: 'restarts the panel that runs this command' },
  { words: ['api'], why: 'raw API access would bypass this list' },
  { words: ['setup'], why: 'first-run setup (EULA, interactive)' },
  { words: ['update'], why: 'program updates – only "update status|check|bridges" are allowed' },
  { words: ['file'], why: 'files of a server can hold secrets (server.properties: RCON password)' },
  { words: ['server', 'props'], why: 'server.properties holds the RCON password' },
  { words: ['server', 'set-prop'], why: 'server.properties holds the RCON password' },
  { words: ['server', 'register'], why: 'registers folders of the panel machine' },
  { words: ['server', 'unregister'], why: 'removes a server from the panel' },
  { words: ['server', 'remove'], why: 'archives a whole server' },
  { words: ['plugin', 'upload'], why: 'reads a file of the panel machine' },
  { words: ['world', 'upload'], why: 'reads a file of the panel machine' },
  { words: ['perms', 'password'], why: 'database password' },
  { words: ['perms', 'storage'], why: 'database access (password file)' },
  { words: ['perms', 'container'], why: 'creates a database with a new password' },
  { words: ['kv'], why: 'raw key-value access of modules' }
]
const EXEC_UPDATE_OK = new Set(['status', 'check', 'bridges'])
const EXEC_TEMPLATE_DENY = new Set(['put', 'upload', 'unzip', 'world', 'download'])

export function execDenied (args: string[]): string | null {
  for (const a of args) {
    const k = a.startsWith('--') ? a.slice(2).split('=')[0] : null
    if (k === 'actor' || k === 'password') return `--${k} is not allowed`
  }
  const words = args.filter(a => !a.startsWith('--'))
  const [w0, w1, w2] = words
  if (w0 === 'update' && EXEC_UPDATE_OK.has(w1 || 'status')) return null
  if (w0 === 'cloud' && w1 === 'template' && EXEC_TEMPLATE_DENY.has(w2 || '')) return 'reads or writes files of the panel machine'
  for (const d of EXEC_DENY) {
    if (d.words.every((w, i) => words[i] === w)) return d.why
  }
  return null
}

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g

/** Runs the craftdeck CLI with an argument array (no shell) for an in-game actor. */
export function ingameExec (actor: IngameActor, args: string[], timeoutMs = 60_000): Promise<{ ok: boolean; code: number | null; output: string; timedOut: boolean }> {
  if (!Array.isArray(args) || !args.length || args.length > 40 || args.some(a => typeof a !== 'string' || a.length > 500 || /[\0\r\n]/.test(a))) {
    throw createError({ statusCode: 400, statusMessage: 'exec: 1–40 arguments (no line breaks)' })
  }
  const why = execDenied(args)
  if (why) throw createError({ statusCode: 403, statusMessage: `not available in game: ${why}` })
  const cli = join(PROGRAM_DIR, 'panel', 'cli', 'craftdeck.mjs')
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd: CRAFTDECK_HOME,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH || '/usr/bin:/bin',
        HOME: process.env.HOME || '',
        CRAFTDECK_HOME,
        CRAFTDECK_URL: selfUrl().replace(/\/api\/v1$/, ''),
        CRAFTDECK_ACTOR: actorLabel(actor),
        NO_COLOR: '1',
        FORCE_COLOR: '0'
      }
    })
    let out = ''
    const add = (d: Buffer) => { if (out.length < 64_000) out += d.toString('utf8') }
    child.stdout.on('data', add)
    child.stderr.on('data', add)
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM') }, timeoutMs)
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ ok: code === 0 && !timedOut, code, output: out.replace(ANSI, '').replace(/\r/g, ''), timedOut })
    })
    child.on('error', (e) => {
      clearTimeout(timer)
      resolve({ ok: false, code: null, output: String(e.message), timedOut: false })
    })
  })
}
