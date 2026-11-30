// MCP tokens: what a token may do (docs/mcp.md). Every tool of the MCP server needs exactly one permission of the
// catalogue below. A granted permission can be limited to targets (servers, tasks, modules …) and – for console
// commands and files – to patterns. Nothing is allowed that is not granted.
// Pure functions without Nitro auto-imports, unit tested in test/unit/mcp-policy.ts.

export type McpRisk = 'read' | 'change' | 'high'

/** What the targets of a permission are matched against. */
export type McpScope = 'servers' | 'tasks' | 'maintenance' | 'modules' | 'actions' | 'rules' | 'lpgroups' | 'destinations'

export interface McpPermissionDef {
  id: string
  group: string // section in the panel
  label: string
  description: string
  risk: McpRisk
  scope?: McpScope // the permission can be limited to targets (empty = all)
  patterns?: 'commands' | 'paths' // the call must also match one of these patterns (commands: at least one)
}

export interface McpGrant { targets?: string[]; commands?: string[]; paths?: string[] }
export type McpPermissions = Record<string, McpGrant>

export const MCP_GROUPS: { id: string; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'servers', label: 'Servers & services' },
  { id: 'players', label: 'Players' },
  { id: 'cloud', label: 'Cloud' },
  { id: 'worlds', label: 'Worlds' },
  { id: 'modules', label: 'Modules (plugins with the SDK)' },
  { id: 'automation', label: 'Automation' },
  { id: 'luckperms', label: 'Permissions (LuckPerms)' },
  { id: 'files', label: 'Files' }
]

export const MCP_PERMISSIONS: McpPermissionDef[] = [
  // overview
  { id: 'overview.read', group: 'overview', label: 'Overview', description: 'Servers with state, players, TPS and RAM; network summary; host values (CPU, RAM, disk). Limited to servers: only those are listed.', risk: 'read', scope: 'servers' },
  { id: 'players.read', group: 'overview', label: 'Players online', description: 'Players in the network: name, UUID, service.', risk: 'read' },
  { id: 'cloud.read', group: 'overview', label: 'Cloud structure', description: 'Nodes, groups, tasks and services with their state.', risk: 'read' },
  { id: 'audit.read', group: 'overview', label: 'Audit log', description: 'Who changed what – entries contain commands, player names and IP addresses.', risk: 'read' },
  // servers
  { id: 'server.start', group: 'servers', label: 'Start', description: 'Start a server or service.', risk: 'change', scope: 'servers' },
  { id: 'server.stop', group: 'servers', label: 'Stop', description: 'Stop a server or service (players are warned; a dynamic service is deleted afterwards).', risk: 'change', scope: 'servers' },
  { id: 'server.restart', group: 'servers', label: 'Restart', description: 'Restart a server (a dynamic service is replaced by a fresh one).', risk: 'change', scope: 'servers' },
  { id: 'server.logs', group: 'servers', label: 'Read logs', description: 'Read latest.log and archived logs (they contain player names and IP addresses).', risk: 'read', scope: 'servers' },
  { id: 'server.command', group: 'servers', label: 'Console commands', description: 'Run console commands that match one of the patterns. A console command can do everything an operator can – keep the patterns narrow.', risk: 'high', scope: 'servers', patterns: 'commands' },
  { id: 'network.broadcast', group: 'servers', label: 'Message to everyone', description: 'Send a chat message to all players of the network.', risk: 'change' },
  // players
  { id: 'player.lists.read', group: 'players', label: 'Read whitelist, ops and bans', description: 'The whitelist, operators and banned players of a server.', risk: 'read', scope: 'servers' },
  { id: 'player.whitelist.add', group: 'players', label: 'Add to whitelist', description: 'whitelist add <player>', risk: 'change', scope: 'servers' },
  { id: 'player.whitelist.remove', group: 'players', label: 'Remove from whitelist', description: 'whitelist remove <player>', risk: 'change', scope: 'servers' },
  { id: 'server.whitelist.on', group: 'players', label: 'Turn the whitelist on', description: 'whitelist on', risk: 'change', scope: 'servers' },
  { id: 'server.whitelist.off', group: 'players', label: 'Turn the whitelist off', description: 'whitelist off – everyone may join again.', risk: 'change', scope: 'servers' },
  { id: 'player.kick', group: 'players', label: 'Kick', description: 'kick <player> [reason]', risk: 'change', scope: 'servers' },
  { id: 'player.ban', group: 'players', label: 'Ban', description: 'ban <player> [reason]', risk: 'change', scope: 'servers' },
  { id: 'player.pardon', group: 'players', label: 'Unban', description: 'pardon <player>', risk: 'change', scope: 'servers' },
  { id: 'player.op', group: 'players', label: 'Make operator', description: 'op <player> – an operator can run every command on that server.', risk: 'high', scope: 'servers' },
  { id: 'player.deop', group: 'players', label: 'Remove operator', description: 'deop <player>', risk: 'change', scope: 'servers' },
  { id: 'player.gamemode', group: 'players', label: 'Game mode', description: 'gamemode <mode> <player>', risk: 'change', scope: 'servers' },
  { id: 'player.send', group: 'players', label: 'Send to a server', description: 'Move a player to group:NAME or service:NAME through the proxy. Limited to targets: the destinations, e.g. group:lobby.', risk: 'change', scope: 'destinations' },
  // cloud
  { id: 'cloud.launch', group: 'cloud', label: 'Start one more service', description: 'Start another service of a task (within its max. services and the RAM budget).', risk: 'change', scope: 'tasks' },
  { id: 'cloud.scale', group: 'cloud', label: 'Min/max services', description: 'Change minServices and maxServices of a task.', risk: 'change', scope: 'tasks' },
  { id: 'cloud.maintenance.on', group: 'cloud', label: 'Turn maintenance on', description: 'Maintenance of the network, a group or a task. Limited to targets: network, group:NAME, task:NAME.', risk: 'change', scope: 'maintenance' },
  { id: 'cloud.maintenance.off', group: 'cloud', label: 'Turn maintenance off', description: 'End maintenance of the network, a group or a task. Limited to targets: network, group:NAME, task:NAME.', risk: 'change', scope: 'maintenance' },
  // worlds
  { id: 'world.read', group: 'worlds', label: 'Read worlds and gamerules', description: 'World folders, dimensions, sizes and gamerules.', risk: 'read', scope: 'servers' },
  { id: 'world.gamerule', group: 'worlds', label: 'Set gamerules', description: 'gamerule <rule> <value> in a dimension.', risk: 'change', scope: 'servers' },
  { id: 'world.time_weather', group: 'worlds', label: 'Time and weather', description: 'time set / weather in a dimension.', risk: 'change', scope: 'servers' },
  // modules
  { id: 'module.read', group: 'modules', label: 'Read modules', description: 'Modules, their actions, settings and status. Limited to targets: module ids.', risk: 'read', scope: 'modules' },
  { id: 'module.action', group: 'modules', label: 'Run module actions', description: 'Run actions a plugin offers. Limited to targets: module/action, e.g. my-plugin/reload or my-plugin/*.', risk: 'change', scope: 'actions' },
  { id: 'module.settings', group: 'modules', label: 'Change module settings', description: 'Change settings of a module (pushed live to the services). Limited to targets: module ids.', risk: 'high', scope: 'modules' },
  // automation
  { id: 'automation.read', group: 'automation', label: 'Read rules', description: 'Automation rules with their triggers, actions and last results.', risk: 'read' },
  { id: 'automation.run', group: 'automation', label: 'Run rules', description: 'Run an existing rule now – it does everything its actions say, whatever else this token may do. Limited to targets: rule ids or names.', risk: 'high', scope: 'rules' },
  { id: 'automation.toggle', group: 'automation', label: 'Enable/disable rules', description: 'Switch existing rules on or off. Limited to targets: rule ids or names.', risk: 'change', scope: 'rules' },
  // LuckPerms
  { id: 'lp.read', group: 'luckperms', label: 'Read groups and players', description: 'LuckPerms groups, tracks and the groups and nodes of a player.', risk: 'read' },
  { id: 'lp.user.group.add', group: 'luckperms', label: 'Add a player to a group', description: 'Give a player a LuckPerms group (optionally temporary or for one server). Limited to targets: group names – without a limit this includes your admin groups.', risk: 'high', scope: 'lpgroups' },
  { id: 'lp.user.group.remove', group: 'luckperms', label: 'Remove a player from a group', description: 'Take a LuckPerms group away from a player. Limited to targets: group names.', risk: 'change', scope: 'lpgroups' },
  // files
  { id: 'files.read', group: 'files', label: 'Read files', description: 'List and read text files of a server. Secret files are never readable; values of keys like password, secret or token are replaced with ********. Plugin configs may still contain credentials under other names – limit the paths.', risk: 'high', scope: 'servers', patterns: 'paths' }
]

const BY_ID = new Map(MCP_PERMISSIONS.map(p => [p.id, p]))

export function mcpPermission (id: string): McpPermissionDef | undefined {
  return BY_ID.get(id)
}

// ---------------------------------------------------------------- validation of what the panel/CLI sends

function bad (msg: string): Error {
  return Object.assign(new Error(msg), { statusCode: 400, statusMessage: msg })
}

const TARGET = /^[\w .:*?/@-]{1,80}$/

function patternList (v: unknown, what: string, re: RegExp, max: number): string[] | undefined {
  if (v === undefined || v === null) return undefined
  const list = typeof v === 'string' ? v.split(/[\n,]/) : v
  if (!Array.isArray(list)) throw bad(`${what}: list`)
  const out = [...new Set(list.map(x => String(x ?? '').trim()).filter(Boolean))]
  if (out.length > max) throw bad(`${what}: at most ${max} entries`)
  for (const x of out) if (!re.test(x)) throw bad(`${what}: invalid entry "${x.slice(0, 80)}"`)
  return out.length ? out : undefined
}

/** Checks and normalises the permissions of a token: only known permissions, only the limits they support. */
export function normalizePermissions (input: unknown): McpPermissions {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw bad('permissions: object {permission: {targets?, commands?, paths?}}')
  const out: McpPermissions = {}
  for (const [id, raw] of Object.entries(input as Record<string, unknown>)) {
    const def = BY_ID.get(id)
    if (!def) throw bad(`unknown permission: ${id}`)
    if (raw === false || raw === null) continue
    const g = (raw === true ? {} : raw) as Record<string, unknown>
    if (typeof g !== 'object' || Array.isArray(g)) throw bad(`${id}: {targets?, commands?, paths?}`)
    for (const k of Object.keys(g)) if (!['targets', 'commands', 'paths'].includes(k)) throw bad(`${id}: unknown field ${k}`)
    const grant: McpGrant = {}
    if (g.targets !== undefined) {
      if (!def.scope) throw bad(`${id} cannot be limited to targets`)
      const t = patternList(g.targets, `${id} targets`, TARGET, 100)
      if (t && !t.includes('*')) grant.targets = t
    }
    if (g.commands !== undefined && def.patterns !== 'commands') throw bad(`${id} has no command patterns`)
    if (g.paths !== undefined && def.patterns !== 'paths') throw bad(`${id} has no path patterns`)
    if (def.patterns === 'commands') {
      const c = patternList(g.commands, `${id} commands`, /^[^\0-\x1f\x7f]{1,200}$/, 100)
      if (!c) throw bad(`${id}: at least one command pattern (e.g. "say *", "list"; "*" = every command)`)
      grant.commands = c
    }
    if (def.patterns === 'paths') {
      const p = patternList(g.paths, `${id} paths`, /^[^\0-\x1f\x7f\\]{1,200}$/, 100)
      if (p) {
        for (const x of p) if (x.split('/').includes('..')) throw bad(`${id} paths: ".." is not allowed`)
        if (!p.includes('**') && !p.includes('*')) grant.paths = p.map(x => x.replace(/^\/+/, ''))
      }
    }
    out[id] = grant
  }
  // always in the order of the catalogue (stable output and audit entries)
  return Object.fromEntries(MCP_PERMISSIONS.filter(p => out[p.id]).map(p => [p.id, out[p.id]!]))
}

// ---------------------------------------------------------------- matching

function escape (s: string): string {
  return s.replace(/[.+^${}()|[\]\\]/g, '\\$&')
}

/** "*" = any text, "?" = one character; the whole value must match. */
export function globMatch (pattern: string, value: string, caseInsensitive = true): boolean {
  const re = '^' + pattern.split('').map(ch => (ch === '*' ? '.*' : ch === '?' ? '.' : escape(ch))).join('') + '$'
  return new RegExp(re, caseInsensitive ? 'is' : 's').test(value)
}

/** Targets that are plain values or globs (tasks, modules, LuckPerms groups, destinations …). Empty = all. */
export function targetAllowed (targets: string[] | undefined, ...values: string[]): boolean {
  if (!targets || !targets.length) return true
  return targets.some(t => values.some(v => globMatch(t, v)))
}

/** Module actions: "module/action" (globs), or only a module id for all of its actions. Empty = all. */
export function actionAllowed (targets: string[] | undefined, module: string, action: string): boolean {
  if (!targets || !targets.length) return true
  return targets.some(t => (t.includes('/') ? globMatch(t, `${module}/${action}`) : globMatch(t, module)))
}

export interface ScopedServer { id: string; task?: string; groups?: string[] }

/** Server targets: an id or glob ("lobby-*"), "task:NAME", "group:NAME" (globs too). Empty = all servers. */
export function serverAllowed (targets: string[] | undefined, s: ScopedServer): boolean {
  if (!targets || !targets.length) return true
  return targets.some((t) => {
    if (t === '*') return true
    if (/^task:/i.test(t)) return !!s.task && globMatch(t.slice(5), s.task)
    if (/^group:/i.test(t)) return (s.groups || []).some(g => globMatch(t.slice(6), g))
    return globMatch(t, s.id)
  })
}

/** The command as Minecraft reads it: without a leading "/", trimmed. Null for anything that is not one line. */
export function normalizeCommand (cmd: string): string | null {
  if (typeof cmd !== 'string' || /[\0-\x1f\x7f]/.test(cmd)) return null
  const c = cmd.trim().replace(/^\/+/, '').trim()
  return c ? c : null
}

/** A console command must match one of the patterns as a whole ("say *", "list", "whitelist add *"). */
export function commandAllowed (patterns: string[] | undefined, cmd: string): boolean {
  const c = normalizeCommand(cmd)
  if (!c || !patterns || !patterns.length) return false
  return patterns.some(p => globMatch(normalizeCommand(p) || '\0', c))
}

/** A relative path inside a server: no "..", no absolute paths, no backslashes. Null when invalid. */
export function normalizePath (rel: string): string | null {
  if (typeof rel !== 'string' || /[\0-\x1f\x7f\\]/.test(rel)) return null
  const p = rel.replace(/^\.?\/+/, '').replace(/\/+$/, '').replace(/\/{2,}/g, '/')
  if (p.split('/').some(seg => seg === '..' || seg === '.')) return null
  return p
}

function segRegex (seg: string): RegExp {
  return new RegExp('^' + seg.split('').map(ch => (ch === '*' ? '[^/]*' : ch === '?' ? '[^/]' : escape(ch))).join('') + '$', 's')
}

/** Does the pattern match exactly this path? Segments: "*" within one name, "**" any number of folders. */
function pathPatternMatches (pattern: string, path: string): boolean {
  const ps = pattern.split('/').filter(Boolean)
  const xs = path.split('/').filter(Boolean)
  const go = (i: number, j: number): boolean => {
    if (i === ps.length) return j === xs.length
    if (ps[i] === '**') {
      for (let k = j; k <= xs.length; k++) if (go(i + 1, k)) return true
      return false
    }
    return j < xs.length && segRegex(ps[i]!).test(xs[j]!) && go(i + 1, j + 1)
  }
  return go(0, 0)
}

/** A path is readable when a pattern matches it or one of its folders ("plugins/LuckPerms" = that folder). Empty = all. */
export function pathAllowed (patterns: string[] | undefined, rel: string): boolean {
  const p = normalizePath(rel)
  if (p === null) return false
  if (!patterns || !patterns.length) return true
  const segs = p.split('/').filter(Boolean)
  for (let n = segs.length; n >= 1; n--) {
    const sub = segs.slice(0, n).join('/')
    if (patterns.some(x => pathPatternMatches(x, sub))) return true
  }
  return false
}

/** A folder is listed when something below it may be readable (so a client can walk to "plugins/LuckPerms"). */
export function folderVisible (patterns: string[] | undefined, rel: string): boolean {
  const p = normalizePath(rel)
  if (p === null) return false
  if (!patterns || !patterns.length || pathAllowed(patterns, p)) return true
  const xs = p.split('/').filter(Boolean)
  return patterns.some((pattern) => {
    const ps = pattern.split('/').filter(Boolean)
    for (let i = 0; i < xs.length; i++) {
      if (i >= ps.length) return false
      if (ps[i] === '**') return true
      if (!segRegex(ps[i]!).test(xs[i]!)) return false
    }
    return ps.length > xs.length
  })
}

/** Values of keys that look like credentials are replaced (password, secret, token, api key, private key). */
export function maskCredentials (text: string): string {
  return text.replace(/^([ \t]*-?[ \t]*["']?[\w.\-]*(?:password|passwd|secret|token|api[-_]?key|private[-_]?key)[\w.\-]*["']?[ \t]*[:=][ \t]*)(\S.*)$/gim, (_m, k: string, v: string) => {
    const t = v.trim()
    if (t === '{' || t === '[' || t === '|' || t === '>' || t === '""' || t === "''") return k + v
    return k + '********'
  })
}
