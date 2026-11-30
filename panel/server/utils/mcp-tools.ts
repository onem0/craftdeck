// Tools of the MCP server (docs/mcp.md). Every tool needs one permission of the token (mcp-policy.ts); its limits
// (servers, tasks, modules, command and path patterns …) are checked before anything runs. Changes go through the
// normal HTTP API – the same validation and jobs as the panel and the CLI – and are written to the audit log with
// source "mcp" and actor "mcp:<token name>". A tool a token may not use is not listed and cannot be called.
import { existsSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'

export class McpToolError extends Error {
  constructor (message: string, public denied = false) { super(message) }
}

type Schema = { type: 'object'; properties: Record<string, Record<string, unknown>>; required?: string[]; additionalProperties: false }

export interface ToolCtx {
  token: McpToken
  grant: McpGrant
  actor: Actor
  /** Calls the panel's own API as this token (throws McpToolError with the API's message). */
  api: <T = any>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, query?: Record<string, unknown>) => Promise<T>
  /** A registered server inside the token's limits for this permission. */
  server: (id: unknown) => ServerEntry
  /** Refuses (and audits) when ok is false. */
  allow: (ok: boolean, what: string) => void
  /** Follows a job for up to 45 s. */
  job: (j: unknown) => Promise<unknown>
}

export interface McpTool {
  name: string
  perm: string // a permission id; "@always" = every token; "@jobs" = every token with a permission that starts jobs
  title: string
  description: string
  input: Schema
  readOnly?: boolean
  destructive?: boolean
  idempotent?: boolean
  run: (a: Record<string, any>, ctx: ToolCtx) => Promise<unknown>
}

const enc = encodeURIComponent

// ---------------------------------------------------------------- argument schemas

const obj = (properties: Schema['properties'], required: string[] = []): Schema => ({ type: 'object', properties, required, additionalProperties: false })
const SERVER = { type: 'string', maxLength: 64, description: 'Server or service id, e.g. "main" or "lobby-1" (get_my_permissions lists the ones this token may use)' }
const PLAYER = { type: 'string', pattern: '^[A-Za-z0-9_]{1,16}$', description: 'Player name' }
const WARN = { type: 'integer', minimum: 0, maximum: 600, description: 'Seconds to warn online players first (default: the panel setting; 0 = no warning)' }
const DIM = { type: 'string', maxLength: 64, description: 'Dimension, default minecraft:overworld' }
const REASON = { type: 'string', maxLength: 200, description: 'Reason shown to the player' }
const TASK = { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,23}$', description: 'Task name, e.g. "Lobby"' }
const RULE = { type: 'integer', minimum: 1, description: 'Rule id (list_automation_rules)' }
const MODULE = { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,47}$', description: 'Module id (list_modules)' }
const LPUSER = { type: 'string', pattern: '^([A-Za-z0-9_]{1,16}|[0-9a-fA-F-]{36})$', description: 'Player name or UUID' }
const LPGROUP = { type: 'string', pattern: '^[A-Za-z0-9_.-]{1,36}$', description: 'LuckPerms group name' }
const MAINT = { type: 'string', maxLength: 40, description: '"network" (default), "group:NAME" or "task:NAME"' }

/** Checks the arguments against the tool's schema; returns an error text or null. */
export function checkArgs (schema: Schema, args: unknown): string | null {
  if (args === undefined || args === null) args = {}
  if (typeof args !== 'object' || Array.isArray(args)) return 'arguments must be an object'
  const a = args as Record<string, unknown>
  for (const r of schema.required || []) if (a[r] === undefined || a[r] === null || a[r] === '') return `${r} is required`
  for (const [k, v] of Object.entries(a)) {
    const p = schema.properties[k]
    if (!p) return `unknown argument ${k} (allowed: ${Object.keys(schema.properties).join(', ') || 'none'})`
    if (v === undefined || v === null) continue
    switch (p.type) {
      case 'string':
        if (typeof v !== 'string') return `${k} must be a string`
        if (p.maxLength && v.length > Number(p.maxLength)) return `${k} is too long (max ${p.maxLength})`
        if (p.pattern && !new RegExp(String(p.pattern)).test(v)) return `${k} has an invalid format`
        if (Array.isArray(p.enum) && !p.enum.includes(v)) return `${k} must be one of ${p.enum.join(', ')}`
        break
      case 'integer': case 'number':
        if (typeof v !== 'number' || !Number.isFinite(v) || (p.type === 'integer' && !Number.isInteger(v))) return `${k} must be ${p.type === 'integer' ? 'a whole number' : 'a number'}`
        if (p.minimum !== undefined && v < Number(p.minimum)) return `${k} must be at least ${p.minimum}`
        if (p.maximum !== undefined && v > Number(p.maximum)) return `${k} must be at most ${p.maximum}`
        break
      case 'boolean': if (typeof v !== 'boolean') return `${k} must be true or false`; break
      case 'object': if (typeof v !== 'object' || Array.isArray(v)) return `${k} must be an object`; break
    }
  }
  return null
}

// ---------------------------------------------------------------- helpers

/** Servers of the token's scope with the task groups (for "group:NAME" targets). */
export function scopedServer (s: ServerEntry): ScopedServer {
  const t = s.task ? getConfig().cloud.tasks.find(x => x.name === s.task) : undefined
  return { id: s.id, task: s.task, groups: t?.groups || (s.group ? [s.group] : []) }
}

export function serversInScope (grant: McpGrant): ServerEntry[] {
  return getConfig().servers.filter(s => serverAllowed(grant.targets, scopedServer(s)))
}

/**
 * The path inside a server directory that is really read – symlinks resolved – or null when it leaves the directory.
 * Path limits are checked on the given path AND on this one, so a symlink cannot lead to a file outside the limits.
 */
export function realServerPath (dir: string, rel: string): string | null {
  const root = realpathSync(dir)
  const abs = join(root, rel)
  if (!existsSync(abs)) return rel // nothing to read there (the API answers 404)
  const r = relative(root, realpathSync(abs))
  return r === '..' || r.startsWith('..' + sep) || isAbsolute(r) ? null : r
}

const lines = (s: unknown, max = 60_000): string => {
  const t = typeof s === 'string' ? s : JSON.stringify(s)
  return t.length > max ? '[… ' + (t.length - max) + ' characters left out …]\n' + t.slice(-max) : t
}

function playerAction (name: string, title: string, perm: string, action: string, description: string, extra: Partial<McpTool> = {}, withReason = false): McpTool {
  return {
    name, perm, title, description,
    input: obj(withReason ? { server: SERVER, player: PLAYER, reason: REASON } : { server: SERVER, player: PLAYER }, ['server', 'player']),
    run: async (a, ctx) => {
      const s = ctx.server(a.server)
      return ctx.api('POST', `/servers/${enc(s.id)}/players/${enc(a.player)}/${action}`, withReason && a.reason ? { reason: a.reason } : {})
    },
    ...extra
  }
}

function lifecycle (name: string, perm: string, action: 'start' | 'stop' | 'restart', description: string, extra: Partial<McpTool>): McpTool {
  return {
    name, perm, title: action[0]!.toUpperCase() + action.slice(1) + ' a server', description,
    input: action === 'start' ? obj({ server: SERVER }, ['server']) : obj({ server: SERVER, warnSeconds: WARN }, ['server']),
    run: async (a, ctx) => {
      const s = ctx.server(a.server)
      const base = s.task ? `/cloud/services/${enc(s.id)}` : `/servers/${enc(s.id)}`
      return ctx.job(await ctx.api('POST', `${base}/${action}`, a.warnSeconds !== undefined ? { warnSeconds: a.warnSeconds } : {}))
    },
    ...extra
  }
}

function maintenance (on: boolean): McpTool {
  return {
    name: on ? 'enable_maintenance' : 'disable_maintenance',
    perm: on ? 'cloud.maintenance.on' : 'cloud.maintenance.off',
    title: on ? 'Turn maintenance on' : 'Turn maintenance off',
    description: on
      ? 'Turns maintenance on for the whole network, a group or a task (only players with the bypass may join; enforced by the proxy bridge).'
      : 'Ends maintenance of the whole network, a group or a task.',
    input: obj({ target: MAINT }),
    idempotent: true,
    destructive: on,
    run: async (a, ctx) => {
      const target = String(a.target || 'network')
      const m = /^(network)$|^(group|task):([A-Za-z][\w-]{0,23})$/.exec(target)
      if (!m) throw new McpToolError('target: "network", "group:NAME" or "task:NAME"')
      ctx.allow(targetAllowed(ctx.grant.targets, target), `maintenance target ${target}`)
      if (m[1]) return ctx.api('PUT', '/cloud/maintenance', { enabled: on })
      const r = await ctx.api('PUT', `/cloud/${m[2] === 'group' ? 'groups' : 'tasks'}/${enc(m[3]!)}`, { maintenance: on })
      return { [m[2]!]: r?.name, maintenance: r?.maintenance }
    }
  }
}

function lpGroup (add: boolean): McpTool {
  return {
    name: add ? 'add_player_to_group' : 'remove_player_from_group',
    perm: add ? 'lp.user.group.add' : 'lp.user.group.remove',
    title: add ? 'Add a player to a LuckPerms group' : 'Remove a player from a LuckPerms group',
    description: add
      ? 'Gives a player a LuckPerms group on the whole network – optionally only on one server (context) and/or for a limited time.'
      : 'Takes a LuckPerms group away from a player (use the same server context it was given with).',
    input: obj(add
      ? { user: LPUSER, group: LPGROUP, server: { type: 'string', pattern: '^[\\w.-]{1,48}$', description: 'Only on this server context (a group of services, e.g. "lobby"); empty = everywhere' }, durationSeconds: { type: 'integer', minimum: 60, maximum: 31_536_000, description: 'Temporary: seconds until it expires' } }
      : { user: LPUSER, group: LPGROUP, server: { type: 'string', pattern: '^[\\w.-]{1,48}$', description: 'The server context it was given with (empty = global)' } }, ['user', 'group']),
    destructive: !add,
    run: async (a, ctx) => {
      const group = String(a.group).toLowerCase()
      ctx.allow(targetAllowed(ctx.grant.targets, group), `LuckPerms group ${group}`)
      const b: Record<string, unknown> = { op: add ? 'user.group.add' : 'user.group.remove', user: a.user, group }
      if (a.server) b.server = a.server
      if (add && a.durationSeconds) b.duration = a.durationSeconds
      return ctx.api('POST', '/permissions/apply', b)
    }
  }
}

// ---------------------------------------------------------------- the tools

export const MCP_TOOLS: McpTool[] = [
  {
    name: 'get_my_permissions', perm: '@always', title: 'What this token may do',
    description: 'Lists the permissions of this MCP token with their limits and, for server permissions, the servers it may use right now. Call this first to know the ids to use.',
    input: obj({}), readOnly: true, idempotent: true,
    run: async (_a, ctx) => ({
      token: ctx.token.name,
      expires: ctx.token.expires,
      permissions: Object.entries(ctx.token.permissions).map(([id, g]) => {
        const def = mcpPermission(id)
        return {
          permission: id, label: def?.label, risk: def?.risk,
          tools: MCP_TOOLS.filter(t => t.perm === id).map(t => t.name),
          limitedTo: g.targets || 'all',
          ...(def?.scope === 'servers' ? { servers: serversInScope(g).map(s => s.id) } : {}),
          ...(g.commands ? { commandPatterns: g.commands } : {}),
          ...(def?.patterns === 'paths' ? { pathPatterns: g.paths || 'all (secret files excluded)' } : {})
        }
      })
    })
  },
  {
    name: 'get_job', perm: '@jobs', title: 'State of a background job',
    description: 'State and log of a job this token started (start/stop/restart, launches, rule runs) that was still running when the tool returned.',
    input: obj({ job: { type: 'string', pattern: '^[\\w-]{8,64}$', description: 'Job id' } }, ['job']), readOnly: true,
    run: async (a, ctx) => {
      if (!ownsJob(ctx.token.id, a.job)) throw new McpToolError('unknown job (only jobs this token started can be read)')
      return ctx.job({ id: a.job, state: 'running' })
    }
  },

  // ---- overview
  {
    name: 'get_overview', perm: 'overview.read', title: 'Network overview',
    description: 'All servers (state, players, TPS, MSPT, RAM, version), the network summary (players, services, maintenance) and host values (CPU, temperature, RAM, disks).',
    input: obj({}), readOnly: true, idempotent: true,
    run: async (_a, ctx) => {
      const o = await ctx.api('GET', '/overview')
      const allowed = new Set(serversInScope(ctx.grant).map(s => s.id))
      return {
        version: o.version,
        network: o.network,
        host: { ...o.host, disks: (o.host?.disks || []).map((d: any) => ({ totalGb: d.totalGb, freeGb: d.freeGb })) },
        servers: (o.servers || []).filter((s: any) => allowed.has(s.id)).map((s: any) => ({
          id: s.id, name: s.name, type: s.type, role: s.role, port: s.port, running: s.running, ready: s.ready, version: s.version,
          players: s.players ? s.players.map((p: any) => p.name) : null, maxPlayers: s.maxPlayers, tps: s.tps, mspt: s.mspt,
          ramMb: s.stats?.rssMb ?? null, cpuPct: s.stats?.cpuPct ?? null, uptimeS: s.stats?.uptimeS ?? null, pendingRestart: s.pendingRestart
        }))
      }
    }
  },
  {
    name: 'list_players', perm: 'players.read', title: 'Players online',
    description: 'Players online in the network as the proxy sees them: name, UUID, the service they are on, online since.',
    input: obj({}), readOnly: true, idempotent: true,
    run: async (_a, ctx) => {
      const n = await ctx.api('GET', '/cloud/network')
      return (n.players || []).map((p: any) => ({ name: p.name, uuid: p.uuid, service: p.service, since: p.since ? new Date(p.since).toISOString() : null }))
    }
  },
  {
    name: 'get_cloud', perm: 'cloud.read', title: 'Cloud structure',
    description: 'Nodes (RAM budget and use), groups, tasks (type, version, min/max services, maintenance) and services with their state and players.',
    input: obj({}), readOnly: true, idempotent: true,
    run: async (_a, ctx) => {
      const c = await ctx.api('GET', '/cloud')
      return {
        maintenance: c.maintenance, proxyRunning: c.proxyRunning,
        nodes: (c.nodes || []).map((n: any) => ({ id: n.id, name: n.name, ramBudgetMb: n.ramBudgetMb, usedMb: n.usage?.usedMb, services: n.usage?.services, maxServices: n.maxServices })),
        groups: (c.groups || []).map((g: any) => ({ name: g.name, fallback: g.fallback, maintenance: g.maintenance, templates: g.templates })),
        tasks: (c.tasks || []).map((t: any) => ({ name: t.name, type: t.type, version: t.version, static: t.static, enabled: t.enabled, minServices: t.minServices, maxServices: t.maxServices, memory: t.memory, groups: t.groups, maintenance: t.maintenance, autoscale: t.autoscale?.enabled, services: t.services })),
        services: (c.services || []).map((s: any) => ({ id: s.id, task: s.task, state: s.state, desired: s.desired, dynamic: s.dynamic, port: s.port, players: s.players, maxPlayers: s.maxPlayers, tps: s.tps, ramMb: s.rssMb, uptimeS: s.uptimeS }))
      }
    }
  },
  {
    name: 'read_audit_log', perm: 'audit.read', title: 'Audit log',
    description: 'Recent entries of the audit log (who changed what, from where, with what result), newest first.',
    input: obj({ limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Entries (default 50)' }, query: { type: 'string', maxLength: 100, description: 'Only entries containing this text' } }),
    readOnly: true, idempotent: true,
    run: async (a, ctx) => ctx.api('GET', '/audit', undefined, { limit: a.limit || 50, q: a.query })
  },

  // ---- servers
  lifecycle('start_server', 'server.start', 'start', 'Starts a server or service and waits for it (up to 45 s; then use get_job).', { idempotent: true }),
  lifecycle('stop_server', 'server.stop', 'stop', 'Stops a server or service. Online players are warned first. A dynamic service is deleted when it stops.', { destructive: true }),
  lifecycle('restart_server', 'server.restart', 'restart', 'Restarts a server (online players are warned first and sent to the lobby). A dynamic service is replaced by a fresh one.', { destructive: true }),
  {
    name: 'list_log_files', perm: 'server.logs', title: 'Log files of a server',
    description: 'The log files of a server (latest.log and the archive).', input: obj({ server: SERVER }, ['server']), readOnly: true, idempotent: true,
    run: async (a, ctx) => ctx.api('GET', `/servers/${enc(ctx.server(a.server).id)}/logs`)
  },
  {
    name: 'read_server_log', perm: 'server.logs', title: 'Read a server log',
    description: 'The last lines of latest.log (or of an archived log) of a server.',
    input: obj({ server: SERVER, lines: { type: 'integer', minimum: 1, maximum: 2000, description: 'Lines from the end (default 100)' }, file: { type: 'string', pattern: '^[\\w.-]+\\.log(\\.gz)?$', description: 'Log file, default latest.log' } }, ['server']),
    readOnly: true, idempotent: true,
    run: async (a, ctx) => lines(await ctx.api('GET', `/servers/${enc(ctx.server(a.server).id)}/logs/${enc(a.file || 'latest.log')}`, undefined, { tail: a.lines || 100 }))
  },
  {
    name: 'run_command', perm: 'server.command', title: 'Run a console command',
    description: 'Runs one console command (without "/") on a server – only commands that match the patterns of this token (get_my_permissions). Minecraft servers answer through RCON with the output; on the proxy the output goes to its log.',
    input: obj({ server: SERVER, command: { type: 'string', maxLength: 1000, description: 'The command, e.g. "list" or "say Hello"' } }, ['server', 'command']),
    run: async (a, ctx) => {
      const s = ctx.server(a.server)
      const cmd = normalizeCommand(a.command)
      ctx.allow(!!cmd && commandAllowed(ctx.grant.commands, cmd), `command ${JSON.stringify(String(a.command).slice(0, 100))} (allowed: ${(ctx.grant.commands || []).join(' | ')})`)
      const r = await ctx.api('POST', `/servers/${enc(s.id)}/command`, { command: cmd })
      return r?.output ?? '(sent to the console – the output is in the log)'
    }
  },
  {
    name: 'broadcast_message', perm: 'network.broadcast', title: 'Message to everyone',
    description: 'Sends a chat message to all players on every running server of the network.',
    input: obj({ message: { type: 'string', maxLength: 300, description: 'Plain text' } }, ['message']),
    run: async (a, ctx) => {
      const msg = String(a.message).trim()
      if (!msg || /[\0-\x1f\x7f]/.test(msg)) throw new McpToolError('message: one line of text')
      await broadcastNetwork(msg)
      audit(ctx.actor, 'network.broadcast', null, { message: msg })
      return { ok: true }
    }
  },

  // ---- players
  {
    name: 'get_player_lists', perm: 'player.lists.read', title: 'Whitelist, ops and bans',
    description: 'The whitelist (and whether it is on), the operators and the banned players of a server.',
    input: obj({ server: SERVER }, ['server']), readOnly: true, idempotent: true,
    run: async (a, ctx) => {
      const r = await ctx.api('GET', `/servers/${enc(ctx.server(a.server).id)}/access`)
      const names = (l: any[]) => (Array.isArray(l) ? l.map(x => ({ name: x.name, uuid: x.uuid, ...(x.reason ? { reason: x.reason } : {}), ...(x.expires && x.expires !== 'forever' ? { expires: x.expires } : {}) })) : [])
      return { whitelistEnabled: r.whitelistEnabled, whitelist: names(r.whitelist), ops: names(r.ops), banned: names(r.bannedPlayers), bannedIps: r.bannedIps }
    }
  },
  playerAction('whitelist_add', 'Add to the whitelist', 'player.whitelist.add', 'whitelist-add', 'Adds a player to the whitelist of a server.', { idempotent: true }),
  playerAction('whitelist_remove', 'Remove from the whitelist', 'player.whitelist.remove', 'whitelist-remove', 'Removes a player from the whitelist of a server.', { destructive: true, idempotent: true }),
  {
    name: 'enable_whitelist', perm: 'server.whitelist.on', title: 'Turn the whitelist on', description: 'Turns the whitelist of a server on (only whitelisted players may join).',
    input: obj({ server: SERVER }, ['server']), idempotent: true, destructive: true,
    run: async (a, ctx) => ctx.api('POST', `/servers/${enc(ctx.server(a.server).id)}/whitelist`, { enabled: true })
  },
  {
    name: 'disable_whitelist', perm: 'server.whitelist.off', title: 'Turn the whitelist off', description: 'Turns the whitelist of a server off (everyone may join).',
    input: obj({ server: SERVER }, ['server']), idempotent: true,
    run: async (a, ctx) => ctx.api('POST', `/servers/${enc(ctx.server(a.server).id)}/whitelist`, { enabled: false })
  },
  playerAction('kick_player', 'Kick a player', 'player.kick', 'kick', 'Kicks a player from a server.', { destructive: true }, true),
  playerAction('ban_player', 'Ban a player', 'player.ban', 'ban', 'Bans a player from a server.', { destructive: true, idempotent: true }, true),
  playerAction('pardon_player', 'Unban a player', 'player.pardon', 'pardon', 'Lifts the ban of a player on a server.', { idempotent: true }),
  playerAction('op_player', 'Make a player operator', 'player.op', 'op', 'Makes a player operator of a server (every command on that server).', { idempotent: true }),
  playerAction('deop_player', 'Remove operator', 'player.deop', 'deop', 'Takes the operator status of a player away.', { destructive: true, idempotent: true }),
  {
    name: 'set_gamemode', perm: 'player.gamemode', title: 'Set the game mode', description: 'Sets the game mode of an online player on a server.',
    input: obj({ server: SERVER, player: PLAYER, mode: { type: 'string', enum: ['survival', 'creative', 'adventure', 'spectator'] } }, ['server', 'player', 'mode']), idempotent: true,
    run: async (a, ctx) => ctx.api('POST', `/servers/${enc(ctx.server(a.server).id)}/players/${enc(a.player)}/gamemode`, { mode: a.mode })
  },
  {
    name: 'send_player', perm: 'player.send', title: 'Send a player to a server',
    description: 'Moves an online player through the proxy to a group (the best service of it) or a service.',
    input: obj({ player: { type: 'string', pattern: '^([A-Za-z0-9_]{1,16}|[0-9a-fA-F-]{36})$', description: 'Player name or UUID' }, target: { type: 'string', pattern: '^(group|service):[\\w.-]{1,48}$', description: 'group:NAME or service:NAME' } }, ['player', 'target']),
    run: async (a, ctx) => {
      ctx.allow(targetAllowed(ctx.grant.targets, a.target), `destination ${a.target}`)
      const p = networkPlayers().find(x => x.uuid === String(a.player).toLowerCase() || x.name.toLowerCase() === String(a.player).toLowerCase())
      if (!p) throw new McpToolError(`${a.player} is not online`)
      const r = await ctx.api('POST', `/players/${enc(p.uuid)}/send`, { target: a.target })
      return { player: p.name, target: a.target, sent: !!r?.ok }
    }
  },

  // ---- cloud
  {
    name: 'launch_service', perm: 'cloud.launch', title: 'Start one more service',
    description: 'Starts another service of a task (within its maxServices and the RAM budget of the node).',
    input: obj({ task: TASK }, ['task']),
    run: async (a, ctx) => {
      ctx.allow(targetAllowed(ctx.grant.targets, a.task), `task ${a.task}`)
      return ctx.job(await ctx.api('POST', `/cloud/tasks/${enc(a.task)}/launch`))
    }
  },
  {
    name: 'set_task_scaling', perm: 'cloud.scale', title: 'Min/max services of a task',
    description: 'Sets how many services of a task the cloud keeps running at least (minServices) and may start at most (maxServices).',
    input: obj({ task: TASK, minServices: { type: 'integer', minimum: 0, maximum: 100 }, maxServices: { type: 'integer', minimum: 0, maximum: 100 } }, ['task']), idempotent: true,
    run: async (a, ctx) => {
      ctx.allow(targetAllowed(ctx.grant.targets, a.task), `task ${a.task}`)
      if (a.minServices === undefined && a.maxServices === undefined) throw new McpToolError('minServices and/or maxServices')
      const t = await ctx.api('PUT', `/cloud/tasks/${enc(a.task)}`, { ...(a.minServices !== undefined ? { minServices: a.minServices } : {}), ...(a.maxServices !== undefined ? { maxServices: a.maxServices } : {}) })
      return { task: t.name, minServices: t.minServices, maxServices: t.maxServices }
    }
  },
  maintenance(true),
  maintenance(false),

  // ---- worlds
  {
    name: 'get_worlds', perm: 'world.read', title: 'Worlds of a server', description: 'Active world, dimensions with their size, world folders, seed and type.',
    input: obj({ server: SERVER }, ['server']), readOnly: true, idempotent: true,
    run: async (a, ctx) => ctx.api('GET', `/servers/${enc(ctx.server(a.server).id)}/worlds`)
  },
  {
    name: 'get_gamerules', perm: 'world.read', title: 'Gamerules', description: 'The gamerules of a dimension of a running server.',
    input: obj({ server: SERVER, dimension: DIM }, ['server']), readOnly: true, idempotent: true,
    run: async (a, ctx) => ctx.api('GET', `/servers/${enc(ctx.server(a.server).id)}/worlds/gamerules`, undefined, { dim: a.dimension || 'minecraft:overworld' })
  },
  {
    name: 'set_gamerule', perm: 'world.gamerule', title: 'Set a gamerule', description: 'Sets a gamerule in a dimension of a running server.',
    input: obj({ server: SERVER, rule: { type: 'string', pattern: '^[\\w:.-]{1,64}$' }, value: { type: 'string', maxLength: 32, description: 'true/false or a number' }, dimension: DIM }, ['server', 'rule', 'value']), idempotent: true,
    run: async (a, ctx) => ctx.api('PUT', `/servers/${enc(ctx.server(a.server).id)}/worlds/gamerule`, { dim: a.dimension || 'minecraft:overworld', rule: a.rule, value: a.value })
  },
  {
    name: 'set_time_weather', perm: 'world.time_weather', title: 'Time and weather', description: 'Sets the time (day, noon, night, midnight or ticks) and/or the weather (clear, rain, thunder) in a dimension.',
    input: obj({ server: SERVER, time: { type: 'string', pattern: '^(day|noon|night|midnight|\\d{1,6})$' }, weather: { type: 'string', enum: ['clear', 'rain', 'thunder'] }, dimension: DIM }, ['server']), idempotent: true,
    run: async (a, ctx) => {
      if (!a.time && !a.weather) throw new McpToolError('time and/or weather')
      return ctx.api('POST', `/servers/${enc(ctx.server(a.server).id)}/worlds/time-weather`, { dim: a.dimension || 'minecraft:overworld', time: a.time, weather: a.weather })
    }
  },

  // ---- modules
  {
    name: 'list_modules', perm: 'module.read', title: 'Modules', description: 'Plugins that use the craftdeck SDK: their actions, where they run, whether they are online.',
    input: obj({}), readOnly: true, idempotent: true,
    run: async (_a, ctx) => ((await ctx.api('GET', '/modules')) as any[]).filter(m => targetAllowed(ctx.grant.targets, m.id)).map(m => ({ id: m.id, name: m.name, actions: m.actions, services: m.services, online: m.online, settings: m.fields }))
  },
  {
    name: 'get_module', perm: 'module.read', title: 'A module: settings, actions, status',
    description: 'The settings of a module (keys, types, descriptions, stored values per scope), its actions with their parameters and its status per service.',
    input: obj({ module: MODULE }, ['module']), readOnly: true, idempotent: true,
    run: async (a, ctx) => {
      ctx.allow(targetAllowed(ctx.grant.targets, a.module), `module ${a.module}`)
      const m = await ctx.api('GET', `/modules/${enc(a.module)}`)
      const en = (x: any) => (x && typeof x === 'object' ? x.en ?? Object.values(x)[0] : x)
      const fields = (sch: any) => (sch?.sections || []).flatMap((s: any) => s.fields.map((f: any) => ({ key: f.key, type: f.type, label: en(f.label), description: en(f.description), default: f.default, options: f.options, min: f.min, max: f.max })))
      return {
        id: m.descriptor?.id, name: m.descriptor?.name, settings: fields(m.descriptor?.schema), values: m.values,
        actions: (m.descriptor?.actions || []).map((x: any) => ({ id: x.id, label: x.label, params: fields(x.params) })),
        status: m.status, services: m.services, online: m.online
      }
    }
  },
  {
    name: 'run_module_action', perm: 'module.action', title: 'Run a module action',
    description: 'Runs an action a plugin offers (see get_module for its parameters) – on one service or on every service with the module.',
    input: obj({ module: MODULE, action: { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{0,47}$', description: 'Action id (get_module)' }, params: { type: 'object', description: 'Parameters of the action' }, service: { type: 'string', pattern: '^[A-Za-z0-9][\\w.-]{0,63}$', description: 'Only on this service (default: all that run the module)' } }, ['module', 'action']),
    run: async (a, ctx) => {
      ctx.allow(actionAllowed(ctx.grant.targets, a.module, a.action), `module action ${a.module}/${a.action}`)
      return ctx.api('POST', `/modules/${enc(a.module)}/actions/${enc(a.action)}`, { params: a.params || {}, ...(a.service ? { service: a.service } : {}) })
    }
  },
  {
    name: 'set_module_settings', perm: 'module.settings', title: 'Change module settings',
    description: 'Sets settings of a module for the network, a group, a task or a service (null removes a value so the next scope applies). Pushed live to the services.',
    input: obj({ module: MODULE, scope: { type: 'string', enum: ['network', 'group', 'task', 'service'], description: 'Default network' }, scopeId: { type: 'string', maxLength: 64, description: 'Group/task/service name for those scopes' }, values: { type: 'object', description: '{key: value | null}' } }, ['module', 'values']),
    idempotent: true,
    run: async (a, ctx) => {
      ctx.allow(targetAllowed(ctx.grant.targets, a.module), `module ${a.module}`)
      return ctx.api('PUT', `/modules/${enc(a.module)}/settings`, { scope: a.scope || 'network', scopeId: a.scopeId || '', values: a.values })
    }
  },

  // ---- automation
  {
    name: 'list_automation_rules', perm: 'automation.read', title: 'Automation rules', description: 'Rules with trigger (date or cron), actions, next run and last result.',
    input: obj({}), readOnly: true, idempotent: true,
    run: async (_a, ctx) => {
      const r = await ctx.api('GET', '/automation')
      return { timezone: r.timezone, rules: (r.rules || []).map((x: any) => ({ id: x.id, name: x.name, enabled: x.enabled, trigger: x.trigger, actions: x.actions, nextRun: x.nextRun, lastRun: x.lastRun, lastResult: x.lastResult, missed: x.missed })) }
    }
  },
  {
    name: 'run_automation_rule', perm: 'automation.run', title: 'Run a rule now', description: 'Runs an existing automation rule now (all of its actions).',
    input: obj({ rule: RULE }, ['rule']),
    run: async (a, ctx) => {
      const r = getRule(Number(a.rule))
      ctx.allow(targetAllowed(ctx.grant.targets, String(r.id), r.name), `rule ${r.id} (${JSON.stringify(r.name)})`)
      return ctx.job(await ctx.api('POST', `/automation/${r.id}/run`))
    }
  },
  {
    name: 'set_automation_rule_enabled', perm: 'automation.toggle', title: 'Enable or disable a rule', description: 'Switches an existing automation rule on or off.',
    input: obj({ rule: RULE, enabled: { type: 'boolean' } }, ['rule', 'enabled']), idempotent: true,
    run: async (a, ctx) => {
      const r = getRule(Number(a.rule))
      ctx.allow(targetAllowed(ctx.grant.targets, String(r.id), r.name), `rule ${r.id} (${JSON.stringify(r.name)})`)
      const x = await ctx.api('POST', `/automation/${r.id}/${a.enabled ? 'enable' : 'disable'}`)
      return { id: x.id, name: x.name, enabled: x.enabled, nextRun: x.nextRun }
    }
  },

  // ---- LuckPerms
  {
    name: 'get_permission_groups', perm: 'lp.read', title: 'LuckPerms groups and tracks', description: 'Groups (weight, prefix, parents) and tracks of LuckPerms on the network.',
    input: obj({}), readOnly: true, idempotent: true,
    run: async (_a, ctx) => ctx.api('GET', '/permissions/overview')
  },
  {
    name: 'get_player_permissions', perm: 'lp.read', title: 'Groups and nodes of a player', description: 'Primary group, groups and own permission nodes of a player in LuckPerms.',
    input: obj({ user: LPUSER }, ['user']), readOnly: true, idempotent: true,
    run: async (a, ctx) => ctx.api('GET', `/permissions/users/${enc(a.user)}`)
  },
  lpGroup(true),
  lpGroup(false),

  // ---- files
  {
    name: 'list_files', perm: 'files.read', title: 'List files of a server', description: 'Lists a folder of a server directory (only what this token may read is shown).',
    input: obj({ server: SERVER, path: { type: 'string', maxLength: 500, description: 'Folder relative to the server directory, default the top folder' } }, ['server']), readOnly: true, idempotent: true,
    run: async (a, ctx) => {
      const s = ctx.server(a.server)
      const rel = normalizePath(String(a.path || ''))
      const real = rel !== null ? realServerPath(s.dir, rel) : null
      ctx.allow(rel !== null && real !== null && folderVisible(ctx.grant.paths, rel) && folderVisible(ctx.grant.paths, real), `folder ${JSON.stringify(rel ?? String(a.path))}`)
      const d = await ctx.api('GET', `/servers/${enc(s.id)}/files`, undefined, { path: rel })
      return {
        path: rel,
        entries: (d.entries || []).filter((e: any) => !isSecretPath(e.path) && (e.type === 'dir' ? folderVisible(ctx.grant.paths, e.path) : pathAllowed(ctx.grant.paths, e.path)))
          .map((e: any) => ({ path: e.path, type: e.type, size: e.size, modified: e.mtime, readable: e.type === 'file' ? e.editable : undefined }))
      }
    }
  },
  {
    name: 'read_file', perm: 'files.read', title: 'Read a file of a server',
    description: 'Reads a text file of a server (configs, properties, logs). Values of keys like password, secret or token are replaced with ********.',
    input: obj({ server: SERVER, path: { type: 'string', maxLength: 500, description: 'File relative to the server directory, e.g. "server.properties"' } }, ['server', 'path']), readOnly: true, idempotent: true,
    run: async (a, ctx) => {
      const s = ctx.server(a.server)
      const rel = normalizePath(String(a.path))
      const real = rel ? realServerPath(s.dir, rel) : null
      ctx.allow(!!rel && !!real && pathAllowed(ctx.grant.paths, rel) && pathAllowed(ctx.grant.paths, real) && !isSecretPath(rel) && !isSecretPath(real), `file ${JSON.stringify(rel || String(a.path))}`)
      const f = await ctx.api('GET', `/servers/${enc(s.id)}/file`, undefined, { path: rel })
      const content = maskCredentials(String(f.content ?? ''))
      return { path: f.path, size: f.size, modified: f.mtime, content: content.length > 200_000 ? content.slice(0, 200_000) + '\n[… truncated …]' : content }
    }
  }
]

/** Permissions whose tools start background jobs (get_job is offered with them). */
const JOB_PERMS = new Set(['server.start', 'server.stop', 'server.restart', 'cloud.launch', 'automation.run'])

export function toolAvailable (t: McpTool, token: McpToken): boolean {
  if (t.perm === '@always') return true
  if (t.perm === '@jobs') return Object.keys(token.permissions).some(p => JOB_PERMS.has(p))
  return !!token.permissions[t.perm]
}

export function toolsFor (token: McpToken): McpTool[] {
  return MCP_TOOLS.filter(t => toolAvailable(t, token))
}

// ---------------------------------------------------------------- jobs of a token

const tokenJobs = new Map<string, Map<string, number>>()

function rememberJob (tokenId: string, jobId: string): void {
  const m = tokenJobs.get(tokenId) || new Map<string, number>()
  const now = Date.now()
  for (const [k, t] of m) if (now - t > 3600_000) m.delete(k)
  m.set(jobId, now)
  tokenJobs.set(tokenId, m)
}

function ownsJob (tokenId: string, jobId: string): boolean {
  return !!tokenJobs.get(tokenId)?.has(jobId)
}

export async function followJob (tokenId: string, j: unknown, waitMs = 45_000): Promise<unknown> {
  const x = j as { id?: unknown; state?: unknown } | null
  if (!x || typeof x.id !== 'string' || typeof x.state !== 'string') return j
  rememberJob(tokenId, x.id)
  const until = Date.now() + waitMs
  let job = getJob(x.id)
  while (job.state === 'running' && Date.now() < until) {
    await sleep(500)
    job = getJob(x.id)
  }
  return {
    job: job.id, title: job.title, target: job.target, state: job.state,
    log: job.log.slice(-30).map(l => l.msg),
    ...(job.result !== undefined ? { result: job.result } : {}),
    ...(job.error ? { error: job.error } : {}),
    ...(job.state === 'running' ? { note: 'still running – ask get_job with this id later' } : {})
  }
}
