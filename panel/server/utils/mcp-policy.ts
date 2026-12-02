// MCP tokens: what a token may do (docs/mcp.md). Every tool of the MCP server needs exactly one permission of the
// catalogue below. A granted permission can be limited to targets (servers, tasks, modules …) and by limits on the
// arguments of each call (which gamerule, which players, which game modes, how long, …). Nothing is allowed that is
// not granted; a limit that is not set does not restrict.
// Pure functions without Nitro auto-imports, unit tested in test/unit/mcp-policy.ts.

export type McpRisk = 'read' | 'change' | 'high'

/** What the targets of a permission are matched against. */
export type McpScope = 'servers' | 'tasks' | 'maintenance' | 'modules' | 'actions' | 'rules' | 'lpgroups' | 'destinations' | 'plans'

/**
 * A limit on the arguments of a call:
 *  - list: patterns ("*" any text, "?" one character); the value of the call must match one (deny: none)
 *  - number: the value of the call must be at most (compare "max") or at least (compare "min") this
 *  - flag: when set, the condition must hold (e.g. a reason is given, nobody is online)
 *  - range: the value of the call must lie between min and max
 */
export interface McpLimitDef {
  key: string
  type: 'list' | 'number' | 'flag' | 'range'
  label: string
  hint?: string
  placeholder?: string
  options?: string[] // list: choices offered in the panel
  strict?: boolean // list: only the options are valid entries
  deny?: boolean // list: matching values are refused
  required?: boolean // list: the permission needs at least one entry
  match?: 'command' | 'path' | 'keyvalue' | 'modulekey' | 'scope' // list: how entries are matched (default: glob, case-insensitive)
  entry?: RegExp // list: what an entry must look like (besides no control characters)
  compare?: 'max' | 'min' // number
  min?: number // number/range: bounds of the limit itself
  max?: number
}

export interface McpPermissionDef {
  id: string
  group: string // section in the panel
  label: string
  description: string
  risk: McpRisk
  scope?: McpScope // the permission can be limited to targets (empty = all)
  limits?: McpLimitDef[]
}

export interface McpRange { min?: number; max?: number }
export type McpLimitValue = string[] | number | boolean | McpRange
export interface McpGrant { targets?: string[]; limits?: Record<string, McpLimitValue> }
export type McpPermissions = Record<string, McpGrant>

/** Format of the stored permissions (mcp_tokens.grants). 1 = 0.6.x ({targets, commands, paths}, world.time_weather). */
export const MCP_GRANTS_FORMAT = 2

export const MCP_GROUPS: { id: string; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'servers', label: 'Servers & services' },
  { id: 'players', label: 'Players' },
  { id: 'cloud', label: 'Cloud' },
  { id: 'worlds', label: 'Worlds' },
  { id: 'modules', label: 'Modules (plugins with the SDK)' },
  { id: 'automation', label: 'Automation' },
  { id: 'backups', label: 'Backups' },
  { id: 'luckperms', label: 'Permissions (LuckPerms)' },
  { id: 'files', label: 'Files' }
]

// ---------------------------------------------------------------- limits used by several permissions

const PLAYERS: McpLimitDef = { key: 'players', type: 'list', label: 'Only these players', hint: 'Player names, * as wildcard. Empty = every player.', placeholder: 'Steve; Alex; Builder*' }
const PROTECTED: McpLimitDef = { key: 'protectedPlayers', type: 'list', deny: true, label: 'Never these players', hint: 'Refused even if they match above – e.g. owners and admins.', placeholder: 'Owner; Admin*' }
const DIMENSIONS: McpLimitDef = { key: 'dimensions', type: 'list', label: 'Only in these dimensions', hint: 'Empty = every dimension.', options: ['minecraft:overworld', 'minecraft:the_nether', 'minecraft:the_end'] }
const CONTEXTS: McpLimitDef = { key: 'contexts', type: 'list', label: 'Only these server contexts', hint: '"global" = without a server context, otherwise group names like lobby. Empty = any.', placeholder: 'global; lobby' }
const MAX_DURATION: McpLimitDef = { key: 'maxDurationSeconds', type: 'number', compare: 'max', min: 60, max: 31_536_000, label: 'Only temporary, at most … seconds', hint: 'Empty = also permanent. 86400 = one day.' }
const WARN: McpLimitDef = { key: 'minWarnSeconds', type: 'number', compare: 'min', min: 0, max: 600, label: 'Warn online players at least … seconds', hint: 'Shorter warnings are refused; without a value in the call this is used.' }
const EMPTY: McpLimitDef = { key: 'onlyWhenEmpty', type: 'flag', label: 'Only while nobody is online' }
const REASON: McpLimitDef = { key: 'reasonRequired', type: 'flag', label: 'A reason is required' }
const who = [PLAYERS, PROTECTED]

export const MCP_PERMISSIONS: McpPermissionDef[] = [
  // overview
  { id: 'overview.read', group: 'overview', label: 'Overview', description: 'Servers with state, players, TPS and RAM; network summary; host values (CPU, RAM, disk). Limited to servers: only those are listed.', risk: 'read', scope: 'servers' },
  { id: 'players.read', group: 'overview', label: 'Players online', description: 'Players in the network: name, UUID, service.', risk: 'read' },
  { id: 'cloud.read', group: 'overview', label: 'Cloud structure', description: 'Nodes, groups, tasks and services with their state.', risk: 'read' },
  { id: 'audit.read', group: 'overview', label: 'Audit log', description: 'Who changed what – entries contain commands, player names and IP addresses.', risk: 'read' },
  // servers
  { id: 'server.start', group: 'servers', label: 'Start', description: 'Start a server or service.', risk: 'change', scope: 'servers' },
  { id: 'server.stop', group: 'servers', label: 'Stop', description: 'Stop a server or service (players are warned; a dynamic service is deleted afterwards).', risk: 'change', scope: 'servers', limits: [WARN, EMPTY] },
  { id: 'server.restart', group: 'servers', label: 'Restart', description: 'Restart a server (a dynamic service is replaced by a fresh one).', risk: 'change', scope: 'servers', limits: [WARN, EMPTY] },
  {
    id: 'server.logs', group: 'servers', label: 'Read logs', description: 'Read latest.log and archived logs (they contain player names and IP addresses).', risk: 'read', scope: 'servers',
    limits: [{ key: 'files', type: 'list', label: 'Only these log files', placeholder: 'latest.log', hint: 'Empty = all logs.' }, { key: 'maxLines', type: 'number', compare: 'max', min: 1, max: 2000, label: 'At most … lines per call' }]
  },
  {
    id: 'server.command', group: 'servers', label: 'Console commands', description: 'Run console commands that match one of the patterns. A console command can do everything an operator can – keep the patterns narrow.', risk: 'high', scope: 'servers',
    limits: [{ key: 'commands', type: 'list', required: true, match: 'command', label: 'Allowed commands', placeholder: 'say *; list; whitelist add *', hint: '* = any text. Every command must match one pattern as a whole – "*" alone allows every command.' }]
  },
  {
    id: 'network.broadcast', group: 'servers', label: 'Message to everyone', description: 'Send a chat message to all players of the network.', risk: 'change',
    limits: [{ key: 'messages', type: 'list', label: 'Only messages like', placeholder: '[Event] *', hint: 'Patterns for the whole message. Empty = any text.' }, { key: 'maxLength', type: 'number', compare: 'max', min: 1, max: 300, label: 'At most … characters' }]
  },
  { id: 'plugins.read', group: 'servers', label: 'List plugins', description: 'Installed plugins or mods of a server (name, version, enabled).', risk: 'read', scope: 'servers' },
  // players
  { id: 'player.lists.read', group: 'players', label: 'Read whitelist, ops and bans', description: 'The whitelist, operators and banned players of a server.', risk: 'read', scope: 'servers' },
  { id: 'player.whitelist.add', group: 'players', label: 'Add to whitelist', description: 'whitelist add <player>', risk: 'change', scope: 'servers', limits: who },
  { id: 'player.whitelist.remove', group: 'players', label: 'Remove from whitelist', description: 'whitelist remove <player>', risk: 'change', scope: 'servers', limits: who },
  { id: 'server.whitelist.on', group: 'players', label: 'Turn the whitelist on', description: 'whitelist on', risk: 'change', scope: 'servers' },
  { id: 'server.whitelist.off', group: 'players', label: 'Turn the whitelist off', description: 'whitelist off – everyone may join again.', risk: 'change', scope: 'servers' },
  { id: 'player.kick', group: 'players', label: 'Kick', description: 'kick <player> [reason]', risk: 'change', scope: 'servers', limits: [...who, REASON] },
  { id: 'player.ban', group: 'players', label: 'Ban', description: 'ban <player> [reason]', risk: 'change', scope: 'servers', limits: [...who, REASON] },
  { id: 'player.pardon', group: 'players', label: 'Unban', description: 'pardon <player>', risk: 'change', scope: 'servers', limits: who },
  { id: 'player.op', group: 'players', label: 'Make operator', description: 'op <player> – an operator can run every command on that server.', risk: 'high', scope: 'servers', limits: who },
  { id: 'player.deop', group: 'players', label: 'Remove operator', description: 'deop <player>', risk: 'change', scope: 'servers', limits: who },
  {
    id: 'player.gamemode', group: 'players', label: 'Game mode', description: 'gamemode <mode> <player>', risk: 'change', scope: 'servers',
    limits: [{ key: 'modes', type: 'list', strict: true, options: ['survival', 'creative', 'adventure', 'spectator'], label: 'Only these game modes', hint: 'Empty = every mode.' }, ...who]
  },
  { id: 'player.send', group: 'players', label: 'Send to a server', description: 'Move a player to group:NAME or service:NAME through the proxy. Limited to targets: the destinations, e.g. group:lobby.', risk: 'change', scope: 'destinations', limits: who },
  { id: 'player.message', group: 'players', label: 'Private message', description: 'Send a chat message to one player (on the server they are on).', risk: 'change', scope: 'servers', limits: [...who, { key: 'maxLength', type: 'number', compare: 'max', min: 1, max: 300, label: 'At most … characters' }] },
  // cloud
  { id: 'cloud.launch', group: 'cloud', label: 'Start one more service', description: 'Start another service of a task (within its max. services and the RAM budget).', risk: 'change', scope: 'tasks' },
  {
    id: 'cloud.scale', group: 'cloud', label: 'Min/max services', description: 'Change minServices and maxServices of a task.', risk: 'change', scope: 'tasks',
    limits: [{ key: 'minServices', type: 'range', min: 0, max: 100, label: 'minServices only between' }, { key: 'maxServices', type: 'range', min: 0, max: 100, label: 'maxServices only between' }]
  },
  { id: 'cloud.maintenance.on', group: 'cloud', label: 'Turn maintenance on', description: 'Maintenance of the network, a group or a task. Limited to targets: network, group:NAME, task:NAME.', risk: 'change', scope: 'maintenance' },
  { id: 'cloud.maintenance.off', group: 'cloud', label: 'Turn maintenance off', description: 'End maintenance of the network, a group or a task. Limited to targets: network, group:NAME, task:NAME.', risk: 'change', scope: 'maintenance' },
  // worlds
  { id: 'world.read', group: 'worlds', label: 'Read worlds and gamerules', description: 'World folders, dimensions, sizes, gamerules and the world border.', risk: 'read', scope: 'servers' },
  {
    id: 'world.gamerule', group: 'worlds', label: 'Set gamerules', description: 'gamerule <rule> <value> in a dimension.', risk: 'change', scope: 'servers',
    limits: [{ key: 'changes', type: 'list', match: 'keyvalue', label: 'Only these gamerules', placeholder: 'keep_inventory; advance_time=false', hint: '"rule" = any value, "rule=value" = only that value (* works in both). Empty = every gamerule.' }, DIMENSIONS]
  },
  {
    id: 'world.time', group: 'worlds', label: 'Set the time', description: 'time set <day|noon|night|midnight|ticks> in a dimension.', risk: 'change', scope: 'servers',
    limits: [{ key: 'times', type: 'list', options: ['day', 'noon', 'night', 'midnight'], label: 'Only these times', hint: 'Names or ticks (e.g. 1000). Empty = any time.' }, DIMENSIONS]
  },
  {
    id: 'world.weather', group: 'worlds', label: 'Set the weather', description: 'weather <clear|rain|thunder> in a dimension.', risk: 'change', scope: 'servers',
    limits: [{ key: 'weathers', type: 'list', strict: true, options: ['clear', 'rain', 'thunder'], label: 'Only this weather', hint: 'Empty = any weather.' }, DIMENSIONS]
  },
  { id: 'world.border', group: 'worlds', label: 'Set the world border', description: 'worldborder set <size> (and its centre) in a dimension.', risk: 'change', scope: 'servers', limits: [{ key: 'maxSize', type: 'number', compare: 'max', min: 1, max: 59_999_968, label: 'Diameter at most … blocks' }, { key: 'minSize', type: 'number', compare: 'min', min: 1, max: 59_999_968, label: 'Diameter at least … blocks' }, DIMENSIONS] },
  // modules
  { id: 'module.read', group: 'modules', label: 'Read modules', description: 'Modules, their settings, actions and status – of the modules you tick.', risk: 'read', scope: 'modules' },
  {
    id: 'module.action', group: 'modules', label: 'Run module actions', description: 'Run the actions you tick (as on the Modules page), optionally only on some services.', risk: 'change', scope: 'actions',
    limits: [
      { key: 'params', type: 'list', match: 'keyvalue', label: 'Only these parameters', placeholder: 'amount=?; reason', hint: '"name" = any value, "name=value" = only that value (* and ? work). Every parameter of a call must match. Empty = any parameters.' },
      { key: 'services', type: 'list', label: 'Only on these services', placeholder: 'lobby-*', hint: 'The call must name a matching service (it does not run on all services at once). Empty = any.' }
    ]
  },
  {
    id: 'module.settings', group: 'modules', label: 'Change module settings', description: 'Change the settings you tick (the same list as on the Modules page) – for the network, a group, a task or a service. Pushed live to the services; the module checks types and ranges.', risk: 'high', scope: 'modules',
    limits: [
      { key: 'keys', type: 'list', match: 'modulekey', label: 'Only these settings', placeholder: 'motd.*; maintenance.enabled=false; shop/prices.*', hint: '"key" = any value, "key=value" = only that value, "module/key" = only in that module (* and ? work; null = reset). Every key of a change must match. Empty = every setting.' },
      { key: 'scopes', type: 'list', match: 'scope', entry: /^(network|(group|task|service)(:[\w.*?-]{1,48})?)$/i, options: ['network', 'group', 'task', 'service'], label: 'Only on these scopes', hint: '"group" = every group, "group:lobby", "task:Lobby", "service:lobby-*". Empty = every scope.' }
    ]
  },
  // automation
  { id: 'automation.read', group: 'automation', label: 'Read rules', description: 'Automation rules with their triggers, actions and last results.', risk: 'read' },
  { id: 'automation.run', group: 'automation', label: 'Run rules', description: 'Run an existing rule now – it does everything its actions say, whatever else this token may do. Limited to targets: rule ids or names.', risk: 'high', scope: 'rules' },
  { id: 'automation.toggle', group: 'automation', label: 'Enable/disable rules', description: 'Switch existing rules on or off. Limited to targets: rule ids or names.', risk: 'change', scope: 'rules' },
  { id: 'backups.read', group: 'backups', label: 'Read backups', description: 'Backup plans, targets (never their credentials or keys), the history of backups and restores, and which backups exist of each source.', risk: 'read' },
  { id: 'backups.run', group: 'backups', label: 'Back up now', description: 'Run a backup plan now (all or some of its sources). Restores are not possible through MCP. Limited to targets: plan ids or names.', risk: 'change', scope: 'plans' },
  // LuckPerms
  { id: 'lp.read', group: 'luckperms', label: 'Read groups and players', description: 'LuckPerms groups, tracks and the groups and nodes of a player.', risk: 'read' },
  { id: 'lp.user.group.add', group: 'luckperms', label: 'Add a player to a group', description: 'Give a player a LuckPerms group (optionally temporary or for one server). Limited to targets: group names – without a limit this includes your admin groups.', risk: 'high', scope: 'lpgroups', limits: [CONTEXTS, MAX_DURATION, ...who] },
  { id: 'lp.user.group.remove', group: 'luckperms', label: 'Remove a player from a group', description: 'Take a LuckPerms group away from a player. Limited to targets: group names.', risk: 'change', scope: 'lpgroups', limits: [CONTEXTS, ...who] },
  {
    id: 'lp.user.node.set', group: 'luckperms', label: 'Give a player a permission', description: 'Set a permission node of a player (true/false, optionally temporary or for one server). Only the nodes you list.', risk: 'high',
    limits: [{ key: 'nodes', type: 'list', required: true, label: 'Allowed nodes', placeholder: 'essentials.fly; worldedit.wand', hint: '* as wildcard ("essentials.home*"). "*" alone allows every node – including "*" itself, i.e. everything.' }, { key: 'values', type: 'list', strict: true, options: ['true', 'false'], label: 'Only these values', hint: 'Empty = true and false.' }, CONTEXTS, MAX_DURATION, ...who]
  },
  {
    id: 'lp.user.node.unset', group: 'luckperms', label: 'Remove a permission of a player', description: 'Remove a permission node a player has.', risk: 'change',
    limits: [{ key: 'nodes', type: 'list', label: 'Only these nodes', placeholder: 'essentials.fly', hint: 'Empty = every node.' }, CONTEXTS, ...who]
  },
  // files
  {
    id: 'files.read', group: 'files', label: 'Read files', description: 'List and read text files of a server. Secret files are never readable; values of keys like password, secret or token are replaced with ********. Plugin configs may still contain credentials under other names – limit the paths.', risk: 'high', scope: 'servers',
    limits: [{ key: 'paths', type: 'list', match: 'path', label: 'Readable paths', placeholder: 'server.properties; plugins/LuckPerms', hint: 'A file or folder (everything below it), * within a name, ** for any folders. A symlink counts as what it points to. Empty = all files.' }]
  }
]

const BY_ID = new Map(MCP_PERMISSIONS.map(p => [p.id, p]))

export function mcpPermission (id: string): McpPermissionDef | undefined {
  return BY_ID.get(id)
}

/** Permissions of 0.6 that were split: old id -> new ids (same targets). */
const RENAMED: Record<string, string[]> = { 'world.time_weather': ['world.time', 'world.weather'] }

// ---------------------------------------------------------------- validation of what the panel/CLI sends

function bad (msg: string): Error {
  return Object.assign(new Error(msg), { statusCode: 400, statusMessage: msg })
}

const TARGET = /^[\w .:*?/@-]{1,80}$/
const ENTRY = /^[^\0-\x1f\x7f]{1,200}$/

function textList (v: unknown, what: string, re: RegExp, max: number, sep: RegExp): string[] | undefined {
  if (v === undefined || v === null || v === '') return undefined
  const list = typeof v === 'string' ? v.split(sep) : v
  if (!Array.isArray(list)) throw bad(`${what}: list`)
  const out = [...new Set(list.map(x => String(x ?? '').trim()).filter(Boolean))]
  if (out.length > max) throw bad(`${what}: at most ${max} entries`)
  for (const x of out) if (!re.test(x)) throw bad(`${what}: invalid entry "${x.slice(0, 80)}"`)
  return out.length ? out : undefined
}

function num (v: unknown, what: string, min: number, max: number): number | undefined {
  if (v === undefined || v === null || v === '') return undefined
  const n = typeof v === 'string' ? Number(v.trim()) : v
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) throw bad(`${what}: a whole number between ${min} and ${max}`)
  return n
}

/** Checks one limit value; returns undefined when it does not restrict anything. */
function normalizeLimit (def: McpLimitDef, v: unknown, what: string): McpLimitValue | undefined {
  switch (def.type) {
    case 'list': {
      let list = textList(v, what, ENTRY, 100, /[\n;]/)
      if (!list) return undefined
      if (def.entry) for (const x of list) if (!def.entry.test(x)) throw bad(`${what}: invalid entry "${x.slice(0, 80)}"`)
      if (def.strict) {
        list = list.map((x) => {
          const o = def.options!.find(y => y.toLowerCase() === x.toLowerCase())
          if (!o) throw bad(`${what}: "${x}" is not one of ${def.options!.join(', ')}`)
          return o
        })
        if (!def.deny && def.options!.every(o => list!.includes(o))) return undefined // all of them = no limit
      }
      if (def.match === 'path') {
        list = list.map(x => x.replace(/^\/+/, ''))
        for (const x of list) if (x.includes('\\') || x.split('/').includes('..')) throw bad(`${what}: "${x}" – no ".." or "\\"`)
        if (list.includes('**') || list.includes('*')) return undefined
      } else if (!def.deny && !def.required && list.includes('*')) return undefined
      return [...new Set(list)]
    }
    case 'number': return num(v, what, def.min ?? 0, def.max ?? Number.MAX_SAFE_INTEGER)
    case 'flag': {
      if (v === true || v === 'true') return true
      if (v === false || v === 'false' || v === undefined || v === null || v === '') return undefined
      throw bad(`${what}: true or false`)
    }
    case 'range': {
      if (v === undefined || v === null || v === '') return undefined
      let r: McpRange
      if (typeof v === 'string') {
        const m = /^\s*(\d*)\s*\.\.\s*(\d*)\s*$/.exec(v)
        if (!m) throw bad(`${what}: "min..max", e.g. 1..5`)
        r = { min: m[1] ? Number(m[1]) : undefined, max: m[2] ? Number(m[2]) : undefined }
      } else if (typeof v === 'object' && !Array.isArray(v)) {
        r = v as McpRange
        for (const k of Object.keys(r)) if (k !== 'min' && k !== 'max') throw bad(`${what}: {min, max}`)
      } else throw bad(`${what}: {min, max}`)
      const min = num(r.min, `${what} min`, def.min ?? 0, def.max ?? Number.MAX_SAFE_INTEGER)
      const max = num(r.max, `${what} max`, def.min ?? 0, def.max ?? Number.MAX_SAFE_INTEGER)
      if (min !== undefined && max !== undefined && min > max) throw bad(`${what}: min is larger than max`)
      if (min === undefined && max === undefined) return undefined
      return { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) }
    }
  }
}

function normalizeGrant (def: McpPermissionDef, raw: unknown): McpGrant {
  const id = def.id
  const g = (raw === true ? {} : raw) as Record<string, unknown>
  if (!g || typeof g !== 'object' || Array.isArray(g)) throw bad(`${id}: {targets?, limits?}`)
  // 0.6 put the patterns of console commands and files next to the targets
  const limitsIn: Record<string, unknown> = { ...(g.limits && typeof g.limits === 'object' && !Array.isArray(g.limits) ? g.limits as Record<string, unknown> : {}) }
  if (g.limits !== undefined && (typeof g.limits !== 'object' || g.limits === null || Array.isArray(g.limits))) throw bad(`${id}: limits must be an object`)
  for (const k of ['commands', 'paths']) {
    if (g[k] === undefined) continue
    if (!def.limits?.some(l => l.key === k)) throw bad(`${id} has no ${k === 'commands' ? 'command' : 'path'} patterns`)
    if (limitsIn[k] === undefined) limitsIn[k] = typeof g[k] === 'string' ? String(g[k]).split(/[\n,;]/) : g[k]
  }
  for (const k of Object.keys(g)) if (!['targets', 'limits', 'commands', 'paths'].includes(k)) throw bad(`${id}: unknown field ${k}`)
  const grant: McpGrant = {}
  if (g.targets !== undefined && g.targets !== null && g.targets !== '') {
    if (!def.scope) throw bad(`${id} cannot be limited to targets`)
    const t = textList(g.targets, `${id} targets`, TARGET, 100, /[\n,;]/)
    if (t && !t.includes('*')) grant.targets = t
  }
  const limits: Record<string, McpLimitValue> = {}
  for (const k of Object.keys(limitsIn)) if (!def.limits?.some(l => l.key === k)) throw bad(`${id}: unknown limit ${k}`)
  for (const l of def.limits || []) {
    const v = normalizeLimit(l, limitsIn[l.key], `${id} ${l.key}`)
    if (v !== undefined) limits[l.key] = v
    else if (l.required) throw bad(`${id}: ${l.label.toLowerCase()} – at least one entry${l.key === 'commands' ? ' (e.g. "say *", "list"; "*" = every command)' : ''}`)
  }
  if (Object.keys(limits).length) grant.limits = limits
  return grant
}

/**
 * Checks and normalises the permissions of a token: only known permissions, only the targets and limits they have.
 * Also takes what 0.6 sent ({targets, commands, paths}, world.time_weather). With lenient, invalid entries are
 * dropped instead of refused (used for stored data – what cannot be read is not granted).
 */
export function normalizePermissions (input: unknown, opts: { lenient?: boolean } = {}): McpPermissions {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    if (opts.lenient) return {}
    throw bad('permissions: object {permission: {targets?, limits?}}')
  }
  const out: McpPermissions = {}
  for (const [id, raw] of Object.entries(input as Record<string, unknown>)) {
    if (raw === false || raw === null) continue
    const ids = RENAMED[id] || [id]
    for (const nid of ids) {
      const def = BY_ID.get(nid)
      try {
        if (!def) throw bad(`unknown permission: ${id}`)
        out[nid] = normalizeGrant(def, raw)
      } catch (e) {
        if (!opts.lenient) throw e
      }
    }
  }
  // always in the order of the catalogue (stable output and audit entries)
  return Object.fromEntries(MCP_PERMISSIONS.filter(p => out[p.id]).map(p => [p.id, out[p.id]!]))
}

/** Stored permissions of 0.6 (format 1) in the current format; what is invalid is dropped. Used by the migration. */
export function mcpGrantsFromV1 (v1: unknown): McpPermissions {
  return normalizePermissions(v1, { lenient: true })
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

/** "rule" matches the rule with any value, "rule=value" only that value (globs in both parts). */
/** How a reset (null) appears in limit values – tools refuse text values with a NUL character, so no text equals it. */
export const NULL_VALUE = '\u0000null'

/**
 * "rule" matches the rule with any value, "rule=value" only that value (globs in both parts). Key and value are matched
 * separately (keys never contain "="), so a "*" in the key cannot reach into the value. A reset (null) is matched only
 * by "*" or by the value "null" – and the value "null" never matches the text "null".
 */
function keyValueMatches (pattern: string, value: string): boolean {
  const i = value.indexOf('=')
  const key = i < 0 ? value : value.slice(0, i)
  const j = pattern.indexOf('=')
  if (j < 0) return globMatch(pattern, key)
  if (i < 0 || !globMatch(pattern.slice(0, j), key)) return false
  const vp = pattern.slice(j + 1)
  const val = value.slice(i + 1)
  if (val === NULL_VALUE) return vp === '*' || vp.toLowerCase() === 'null'
  return vp.toLowerCase() !== 'null' && globMatch(vp, val)
}

/**
 * Module settings: the value of a call is "module/key=value". "key[=value]" matches in every module,
 * "module/key[=value]" only in that module (a "/" after the "=" belongs to the value).
 */
function moduleKeyMatches (pattern: string, value: string): boolean {
  const slash = pattern.indexOf('/'), eq = pattern.indexOf('=')
  if (slash >= 0 && (eq < 0 || slash < eq)) return keyValueMatches(pattern, value)
  return keyValueMatches(pattern, value.slice(value.indexOf('/') + 1))
}

/** Scopes: "group" matches every group, "group:lobby" / "task:Lob*" one (globs); the value is "network" or "kind:id". */
function scopeMatches (pattern: string, value: string): boolean {
  return pattern.includes(':') ? globMatch(pattern, value) : globMatch(pattern, value.split(':')[0]!)
}

/** A value as limits see it: text as is, numbers and booleans as text, null as NULL_VALUE, anything else as JSON. */
export function limitText (v: unknown): string {
  return typeof v === 'string' ? v : v === null || v === undefined ? NULL_VALUE : typeof v === 'number' || typeof v === 'boolean' ? String(v) : JSON.stringify(v)
}

function listMatches (def: McpLimitDef, patterns: string[], value: string): boolean {
  switch (def.match) {
    case 'command': return commandAllowed(patterns, value)
    case 'path': return pathAllowed(patterns, value)
    case 'keyvalue': return patterns.some(p => keyValueMatches(p, value))
    case 'modulekey': return patterns.some(p => moduleKeyMatches(p, value))
    case 'scope': return patterns.some(p => scopeMatches(p, value))
    default: return patterns.some(p => globMatch(p, value))
  }
}

export type McpCallValue = string | string[] | number | boolean | undefined

/** The list of entries of a list limit (undefined = not limited). */
export function limitList (grant: McpGrant | undefined, key: string): string[] | undefined {
  const v = grant?.limits?.[key]
  return Array.isArray(v) ? v : undefined
}

/**
 * Checks the values of a call against the limits of the grant. `call` maps limit keys to what the call does
 * (e.g. {changes: "keep_inventory=true", dimensions: "minecraft:overworld", players: "Steve"}); a key the call does
 * not name is not checked. Returns the reason when something is not allowed, otherwise null.
 */
export function limitsViolation (def: McpPermissionDef, grant: McpGrant, call: Record<string, McpCallValue>): string | null {
  for (const l of def.limits || []) {
    const lim = grant.limits?.[l.key]
    if (lim === undefined) {
      if (l.required) return `${l.label}: none allowed`
      continue
    }
    const v = call[l.key]
    if (v === undefined) continue
    switch (l.type) {
      case 'list': {
        const patterns = lim as string[]
        for (const x of Array.isArray(v) ? v : [String(v)]) {
          const hit = listMatches(l, patterns, String(x))
          if (l.deny ? hit : !hit) return `${JSON.stringify(String(x)).replaceAll('\\u0000null', 'null (reset)')} is ${l.deny ? 'protected' : 'not allowed'} – ${l.label.toLowerCase()}: ${patterns.join(' | ')}`
        }
        break
      }
      case 'number': {
        const n = Number(v)
        if (l.compare === 'max' ? !(n <= (lim as number)) : !(n >= (lim as number))) return `${l.label.replace('…', String(lim))} (asked for ${Number.isFinite(n) ? n : 'unlimited'})`
        break
      }
      case 'flag': if (!v) return l.label; break
      case 'range': {
        const r = lim as McpRange
        const n = Number(v)
        if ((r.min !== undefined && !(n >= r.min)) || (r.max !== undefined && !(n <= r.max))) return `${l.label} ${r.min ?? 0} and ${r.max ?? '∞'} (asked for ${n})`
        break
      }
    }
  }
  return null
}

/** Values of keys that look like credentials are replaced (password, secret, token, api key, private key). */
export function maskCredentials (text: string): string {
  return text.replace(/^([ \t]*-?[ \t]*["']?[\w.\-]*(?:password|passwd|secret|token|api[-_]?key|private[-_]?key)[\w.\-]*["']?[ \t]*[:=][ \t]*)(\S.*)$/gim, (_m, k: string, v: string) => {
    const t = v.trim()
    if (t === '{' || t === '[' || t === '|' || t === '>' || t === '""' || t === "''") return k + v
    return k + '********'
  })
}
