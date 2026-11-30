// Unit test of the MCP token permissions (what a token may do, docs/mcp.md):
//   node --experimental-strip-types --no-warnings test/unit/mcp-policy.ts
import * as policy from '../../panel/server/utils/mcp-policy.ts'
const {
  normalizePermissions, serverAllowed, targetAllowed, actionAllowed, commandAllowed, pathAllowed, folderVisible, maskCredentials, MCP_PERMISSIONS,
  limitsViolation, mcpGrantsFromV1, mcpPermission, limitText, NULL_VALUE
} = policy
const N = NULL_VALUE // a reset (null) as limits see it
// mcp-tokens.ts uses the policy through Nitro's auto-imports – provide them as globals for this test
Object.assign(globalThis, policy)
const { storedPermissions, grantsColumn } = await import('../../panel/server/utils/mcp-tokens.ts')

let bad = 0
function check (name: string, got: unknown, want: unknown): void {
  const pass = JSON.stringify(got) === JSON.stringify(want)
  if (!pass) bad++
  console.log((pass ? 'OK   ' : 'FAIL ') + name + (pass ? '' : ` -> got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`))
}
function throws (name: string, fn: () => unknown, re: RegExp): void {
  try { fn(); bad++; console.log(`FAIL ${name} -> no error`) } catch (e: any) {
    const pass = re.test(String(e.message)) && e.statusCode === 400
    if (!pass) bad++
    console.log((pass ? 'OK   ' : 'FAIL ') + name + (pass ? '' : ` -> ${e.statusCode} ${e.message}`))
  }
}

// ---- the catalogue
check('permission ids are unique', new Set(MCP_PERMISSIONS.map(p => p.id)).size, MCP_PERMISSIONS.length)
check('whitelist add and remove are separate permissions', ['player.whitelist.add', 'player.whitelist.remove'].every(id => MCP_PERMISSIONS.some(p => p.id === id)), true)

// ---- normalising what the panel sends
check('only the granted permission', Object.keys(normalizePermissions({ 'player.whitelist.add': {} })), ['player.whitelist.add'])
check('true = no limits', normalizePermissions({ 'player.whitelist.add': true }), { 'player.whitelist.add': {} })
check('false/null = not granted', normalizePermissions({ 'player.kick': false, 'player.ban': null }), {})
check('targets as text', normalizePermissions({ 'server.start': { targets: 'lobby-*, task:Lobby\nmain' } }), { 'server.start': { targets: ['lobby-*', 'task:Lobby', 'main'] } })
check('targets with "*" = all', normalizePermissions({ 'server.start': { targets: ['*', 'main'] } }), { 'server.start': {} })
check('limits', normalizePermissions({ 'world.gamerule': { targets: ['main'], limits: { changes: ['keep_inventory', 'advance_time=false'], dimensions: 'minecraft:overworld' } } }), { 'world.gamerule': { targets: ['main'], limits: { changes: ['keep_inventory', 'advance_time=false'], dimensions: ['minecraft:overworld'] } } })
check('list limits as text (";" or lines)', normalizePermissions({ 'player.kick': { limits: { protectedPlayers: 'Owner; Admin*\nMod' } } }), { 'player.kick': { limits: { protectedPlayers: ['Owner', 'Admin*', 'Mod'] } } })
check('fixed choices are normalised, all of them = no limit', [normalizePermissions({ 'player.gamemode': { limits: { modes: ['Survival', 'adventure'] } } }), normalizePermissions({ 'world.weather': { limits: { weathers: ['clear', 'rain', 'thunder'] } } })], [{ 'player.gamemode': { limits: { modes: ['survival', 'adventure'] } } }, { 'world.weather': {} }])
check('numbers, flags, ranges (also as text)', normalizePermissions({ 'server.stop': { limits: { minWarnSeconds: '30', onlyWhenEmpty: 'true' } }, 'cloud.scale': { limits: { maxServices: '1..5', minServices: { max: 2 } } }, 'player.ban': { limits: { reasonRequired: false } } }), { 'server.stop': { limits: { minWarnSeconds: 30, onlyWhenEmpty: true } }, 'player.ban': {}, 'cloud.scale': { limits: { minServices: { max: 2 }, maxServices: { min: 1, max: 5 } } } })
throws('unknown limit', () => normalizePermissions({ 'player.kick': { limits: { modes: ['survival'] } } }), /unknown limit modes/)
throws('not one of the choices', () => normalizePermissions({ 'player.gamemode': { limits: { modes: ['hardcore'] } } }), /not one of/)
throws('number out of bounds', () => normalizePermissions({ 'server.stop': { limits: { minWarnSeconds: 9999 } } }), /between 0 and 600/)
throws('range min > max', () => normalizePermissions({ 'cloud.scale': { limits: { maxServices: '5..1' } } }), /min is larger/)
throws('flag must be a boolean', () => normalizePermissions({ 'player.ban': { limits: { reasonRequired: 'yes' } } }), /true or false/)
throws('nodes are required', () => normalizePermissions({ 'lp.user.node.set': {} }), /at least one entry/)
check('rule names with spaces', normalizePermissions({ 'automation.run': { targets: ['Daily restart'] } }), { 'automation.run': { targets: ['Daily restart'] } })
throws('unknown permission', () => normalizePermissions({ 'server.delete': {} }), /unknown permission/)
throws('targets on a permission without scope', () => normalizePermissions({ 'players.read': { targets: ['main'] } }), /cannot be limited/)
throws('console commands need patterns', () => normalizePermissions({ 'server.command': {} }), /at least one entry/)
throws('commands only for console commands', () => normalizePermissions({ 'player.kick': { commands: ['kick *'] } }), /no command patterns/)
throws('paths only for files', () => normalizePermissions({ 'server.logs': { paths: ['logs'] } }), /no path patterns/)
throws('no ".." in path patterns', () => normalizePermissions({ 'files.read': { limits: { paths: ['plugins/../..'] } } }), /"\.\."/)
throws('unknown field', () => normalizePermissions({ 'player.kick': { servers: ['main'] } }), /unknown field/)
throws('invalid target', () => normalizePermissions({ 'server.start': { targets: ['main;rm'] } }), /invalid entry/)
throws('not an object', () => normalizePermissions(['player.kick']), /object/)
check('path patterns: leading "/" removed, "**" = all', [normalizePermissions({ 'files.read': { limits: { paths: ['/plugins/LuckPerms'] } } }), normalizePermissions({ 'files.read': { limits: { paths: ['**'] } } })], [{ 'files.read': { limits: { paths: ['plugins/LuckPerms'] } } }, { 'files.read': {} }])

// ---- what 0.6 sent and stored (format 1) – accepted by the API, converted by the migration
const v1 = { 'server.command': { targets: ['main'], commands: ['list', 'say *'] }, 'files.read': { targets: ['main'], paths: ['server.properties'] }, 'world.time_weather': { targets: ['main'] }, 'player.kick': {} }
const v2 = { 'server.command': { targets: ['main'], limits: { commands: ['list', 'say *'] } }, 'player.kick': {}, 'world.time': { targets: ['main'] }, 'world.weather': { targets: ['main'] }, 'files.read': { targets: ['main'], limits: { paths: ['server.properties'] } } }
check('0.6 input is accepted (commands/paths, world.time_weather)', normalizePermissions(v1), v2)
check('migration: 0.6 permissions keep what they allowed', mcpGrantsFromV1(v1), v2)
check('migration: what is invalid is dropped (fail closed), the rest stays', mcpGrantsFromV1({ 'server.command': { targets: ['main'] }, 'no.such': {}, 'player.ban': { targets: ['main'] }, 'player.kick': { servers: 1 } }), { 'player.ban': { targets: ['main'] } })
check('migration: garbage', [mcpGrantsFromV1(null), mcpGrantsFromV1('x'), mcpGrantsFromV1([1])], [{}, {}, {}])
// stored rows: grants count only while "updated" matches (0.6 may have changed the row after a downgrade)
const at = '2026-12-01T10:00:00.000Z'
check('stored: format 2', storedPermissions({ permissions: '{}', grants: grantsColumn(v2, at), updated: at }), v2)
check('stored: changed by 0.6 after a downgrade -> what 0.6 stored', storedPermissions({ permissions: JSON.stringify({ 'player.kick': {} }), grants: grantsColumn(v2, at), updated: '2026-12-02T10:00:00.000Z' }), { 'player.kick': {} })
check('stored: written by 0.6 (no grants)', storedPermissions({ permissions: JSON.stringify(v1), grants: null, updated: at }), v2)
check('stored: unreadable -> nothing', [storedPermissions({ permissions: 'x', grants: 'y', updated: at }), storedPermissions({ permissions: '{}', grants: '{"format":9}', updated: at })], [{}, {}])

// ---- limits of a call
const lim = (id: string, limits: object, call: object) => limitsViolation(mcpPermission(id)!, normalizePermissions({ [id]: { limits } })[id]!, call as any)
const gr = { changes: ['keep_inventory', 'advance_time=false', 'random_tick_speed=?'] }
check('gamerule: only the listed ones', ['keep_inventory=true', 'keep_inventory=false', 'advance_time=false', 'random_tick_speed=3'].map(c => lim('world.gamerule', gr, { changes: c })), [null, null, null, null])
check('gamerule: others refused', ['advance_time=true', 'mob_griefing=false', 'random_tick_speed=30', 'keep_inventoryx=true'].map(c => lim('world.gamerule', gr, { changes: c }) !== null), [true, true, true, true])
check('gamerule: message names what is allowed', lim('world.gamerule', gr, { changes: 'mob_griefing=false' }), '"mob_griefing=false" is not allowed – only these gamerules: keep_inventory | advance_time=false | random_tick_speed=?')
check('dimensions', [lim('world.time', { dimensions: ['minecraft:overworld'] }, { times: 'day', dimensions: 'minecraft:overworld' }), lim('world.time', { dimensions: ['minecraft:overworld'] }, { times: 'day', dimensions: 'minecraft:the_end' }) !== null], [null, true])
check('players and protected players', [lim('player.kick', { players: ['Guest*'] }, { players: 'Guest42', protectedPlayers: 'Guest42' }), lim('player.kick', { players: ['Guest*'] }, { players: 'Steve' }) !== null, lim('player.kick', { protectedPlayers: ['Owner'] }, { players: 'owner', protectedPlayers: 'owner' }), lim('player.kick', { protectedPlayers: ['Owner'] }, { protectedPlayers: 'Steve' })], [null, true, '"owner" is protected – never these players: Owner', null])
check('reason required', [lim('player.ban', { reasonRequired: true }, { reasonRequired: false }), lim('player.ban', { reasonRequired: true }, { reasonRequired: true })], ['A reason is required', null])
check('game modes', [lim('player.gamemode', { modes: ['survival', 'adventure'] }, { modes: 'adventure' }), lim('player.gamemode', { modes: ['survival', 'adventure'] }, { modes: 'creative' }) !== null], [null, true])
check('warning time and empty servers', [lim('server.stop', { minWarnSeconds: 30 }, { minWarnSeconds: 10 }), lim('server.stop', { minWarnSeconds: 30 }, { minWarnSeconds: 60 }), lim('server.restart', { onlyWhenEmpty: true }, { onlyWhenEmpty: false }), lim('server.restart', { onlyWhenEmpty: true }, { onlyWhenEmpty: true })], ['Warn online players at least 30 seconds (asked for 10)', null, 'Only while nobody is online', null])
check('ranges', [lim('cloud.scale', { maxServices: '1..5' }, { maxServices: 3 }), lim('cloud.scale', { maxServices: '1..5' }, { maxServices: 6 }), lim('cloud.scale', { maxServices: '1..5' }, { minServices: 50 })], [null, 'maxServices only between 1 and 5 (asked for 6)', null])
check('temporary only (permanent = unlimited)', [lim('lp.user.group.add', { maxDurationSeconds: 86400 }, { maxDurationSeconds: 3600 }), lim('lp.user.group.add', { maxDurationSeconds: 86400 }, { maxDurationSeconds: Infinity }) !== null, lim('lp.user.group.add', { maxDurationSeconds: 86400 }, { maxDurationSeconds: 90000 }) !== null], [null, true, true])
check('server contexts ("global" = none)', [lim('lp.user.group.add', { contexts: ['lobby'] }, { contexts: 'lobby' }), lim('lp.user.group.add', { contexts: ['lobby'] }, { contexts: 'global' }) !== null], [null, true])
check('nodes and values', [lim('lp.user.node.set', { nodes: ['essentials.fly', 'essentials.home*'] }, { nodes: 'essentials.homes.multiple', values: 'true' }), lim('lp.user.node.set', { nodes: ['essentials.fly'] }, { nodes: '*' }) !== null, lim('lp.user.node.set', { nodes: ['essentials.fly'], values: ['true'] }, { nodes: 'essentials.fly', values: 'false' }) !== null], [null, true, true])
check('module setting keys: every key of a change', [lim('module.settings', { keys: ['motd.*'] }, { keys: ['motd.line1', 'motd.line2'] }), lim('module.settings', { keys: ['motd.*'] }, { keys: ['motd.line1', 'maintenance.enabled'] }) !== null, lim('module.settings', { scopes: ['task'] }, { scopes: 'network' }) !== null], [null, true, true])
const ms = { keys: ['motd.*', 'maintenance.enabled=false', 'shop/prices.*', 'motd.link=https://*'] }
check('module settings: key, key=value, module/key', [
  lim('module.settings', ms, { keys: ['bridge/motd.line1=Hello'] }), lim('module.settings', ms, { keys: ['bridge/maintenance.enabled=false'] }),
  lim('module.settings', ms, { keys: ['shop/prices.apple=5'] }), lim('module.settings', ms, { keys: ['bridge/motd.link=https://example.org/a'] }),
  lim('module.settings', ms, { keys: ['bridge/motd.line1=null'] })
], [null, null, null, null, null])
check('module settings: refused', [
  lim('module.settings', ms, { keys: ['bridge/maintenance.enabled=true'] }), lim('module.settings', ms, { keys: ['bridge/prices.apple=5'] }),
  lim('module.settings', ms, { keys: ['shop/stock=5'] }), lim('module.settings', ms, { keys: ['bridge/motd.line1=x', 'bridge/slots=5'] })
].map(x => x !== null), [true, true, true, true])
check('module settings: "*=null" = only resets', [lim('module.settings', { keys: ['*=null'] }, { keys: [`shop/prices.apple=${N}`, `bridge/motd.line1=${N}`] }), lim('module.settings', { keys: ['*=null'] }, { keys: ['shop/prices.apple=5'] }) !== null], [null, true])
check('module settings: only a reset', [lim('module.settings', { keys: ['motd.line1=null'] }, { keys: [`m/motd.line1=${N}`] }), lim('module.settings', { keys: ['motd.line1=null'] }, { keys: ['m/motd.line1=x'] }) !== null], [null, true])
// regressions: the key wildcard must not reach into the value, the text "null" is no reset
check('a "*" in the key does not reach into the value', [lim('module.settings', { keys: ['motd.*=x'] }, { keys: ['bridge/motd.line1=y=x'] }) !== null, lim('module.settings', { keys: ['motd.*=x'] }, { keys: ['bridge/motd.line1=x'] }), lim('module.action', { params: ['a*=1'] }, { params: ['ab=c=1'] }) !== null, lim('world.gamerule', { changes: ['keep_*=true'] }, { changes: 'keep_inventory=x=true' }) !== null], [true, null, true, true])
check('the text "null" is not a reset', [lim('module.settings', { keys: ['*=null'] }, { keys: ['bridge/motd.line1=null'] }) !== null, lim('module.settings', { keys: ['motd.line1=null'] }, { keys: ['m/motd.line1=null'] }) !== null, lim('module.action', { params: ['target=null'] }, { params: ['target=null'] }) !== null], [true, true, true])
check('"=*" allows values and resets, "=n*" no reset', [lim('module.settings', { keys: ['motd.line1=*'] }, { keys: [`m/motd.line1=${N}`, 'm/motd.line1=text'] }), lim('module.settings', { keys: ['motd.line1=n*'] }, { keys: [`m/motd.line1=${N}`] }) !== null, lim('module.settings', { keys: ['motd.line1=n*'] }, { keys: ['m/motd.line1=null'] })], [null, true, null])
check('a refused reset reads as such', lim('module.settings', { keys: ['motd.*=x'] }, { keys: [`m/motd.line1=${N}`] }), '"m/motd.line1=null (reset)" is not allowed – only these settings: motd.*=x')
const sc = { scopes: ['network', 'group', 'task:Lob*', 'service:lobby-?'] }
check('module settings: scopes with ids', [lim('module.settings', sc, { scopes: 'network' }), lim('module.settings', sc, { scopes: 'group:anything' }), lim('module.settings', sc, { scopes: 'task:Lobby' }), lim('module.settings', sc, { scopes: 'service:lobby-1' })], [null, null, null, null])
check('module settings: other scopes refused', [lim('module.settings', sc, { scopes: 'task:Main' }), lim('module.settings', sc, { scopes: 'service:lobby-10' }), lim('module.settings', { scopes: ['task'] }, { scopes: 'network' })].map(x => x !== null), [true, true, true])
throws('module settings: invalid scope entry', () => normalizePermissions({ 'module.settings': { limits: { scopes: ['world:x'] } } }), /invalid entry/)
check('module settings: 0.7 scopes still valid', normalizePermissions({ 'module.settings': { limits: { scopes: ['task', 'service'] } } }), { 'module.settings': { limits: { scopes: ['task', 'service'] } } })
check('module actions: parameters and services', [
  lim('module.action', { params: ['amount=?', 'reason'] }, { params: ['amount=5', 'reason=late'] }), lim('module.action', { params: ['amount=?'] }, { params: ['amount=50'] }) !== null,
  lim('module.action', { params: ['amount=?'] }, { params: ['target=Steve'] }) !== null, lim('module.action', { params: ['amount=?'] }, { params: [] }),
  lim('module.action', { services: ['lobby-*'] }, { services: 'lobby-2' }), lim('module.action', { services: ['lobby-*'] }, { services: 'main' }) !== null
], [null, true, true, null, null, true])
check('values as limits see them', [limitText('x'), limitText(5), limitText(false), limitText(null), limitText(['a', 1]), limitText({ x: 1 }), limitText('null') === limitText(null)], ['x', '5', 'false', N, '["a",1]', '{"x":1}', false])
check('messages and length', [lim('network.broadcast', { messages: ['[Event] *'], maxLength: 50 }, { messages: '[Event] Start!', maxLength: 14 }), lim('network.broadcast', { messages: ['[Event] *'] }, { messages: 'Free stuff' }) !== null, lim('network.broadcast', { maxLength: 5 }, { maxLength: 6 }) !== null], [null, true, true])
check('log files and lines', [lim('server.logs', { files: ['latest.log'], maxLines: 200 }, { files: 'latest.log', maxLines: 100 }), lim('server.logs', { files: ['latest.log'] }, { files: '2026-11-30-1.log.gz' }) !== null, lim('server.logs', { maxLines: 200 }, { maxLines: 201 }) !== null], [null, true, true])
check('console commands through limits', [lim('server.command', { commands: ['say *'] }, { commands: 'say hi' }), lim('server.command', { commands: ['say *'] }, { commands: 'op x' }) !== null], [null, true])
check('a required limit that is missing refuses (fail closed)', limitsViolation(mcpPermission('server.command')!, {}, { commands: 'list' }), 'Allowed commands: none allowed')
check('a value the call does not name is not checked', lim('player.kick', { players: ['Guest*'] }, {}), null)
check('every limit key belongs to its permission', MCP_PERMISSIONS.every(p => new Set((p.limits || []).map(l => l.key)).size === (p.limits || []).length), true)

// ---- servers
const lobby1 = { id: 'lobby-1', task: 'Lobby', groups: ['lobby'] }
const main = { id: 'main', task: 'Main', groups: ['main'] }
const plain = { id: 'creative' }
check('no targets = every server', [lobby1, main, plain].map(s => serverAllowed(undefined, s)), [true, true, true])
check('exact id', [lobby1, main, plain].map(s => serverAllowed(['main'], s)), [false, true, false])
check('glob', [lobby1, main, plain].map(s => serverAllowed(['lobby-*'], s)), [true, false, false])
check('task:', [lobby1, main, plain].map(s => serverAllowed(['task:lobby'], s)), [true, false, false])
check('group:', [lobby1, main, plain].map(s => serverAllowed(['group:main'], s)), [false, true, false])
check('no prefix trick ("task:*" does not match servers without task)', serverAllowed(['task:*'], plain), false)
check('"main" does not match "main2"', serverAllowed(['main'], { id: 'main2' }), false)

// ---- other targets
check('tasks', [targetAllowed(['Lobby'], 'lobby'), targetAllowed(['Lobby'], 'Main'), targetAllowed(undefined, 'Main')], [true, false, true])
check('maintenance targets', [targetAllowed(['network'], 'network'), targetAllowed(['group:*'], 'group:lobby'), targetAllowed(['group:*'], 'network'), targetAllowed(['task:Lobby'], 'task:Main')], [true, true, false, false])
check('LuckPerms groups: vip but not admin', [targetAllowed(['vip', 'vip-*'], 'vip'), targetAllowed(['vip', 'vip-*'], 'vip-plus'), targetAllowed(['vip', 'vip-*'], 'admin')], [true, true, false])
check('rules by id or name', [targetAllowed(['3'], '3', 'Restart'), targetAllowed(['Restart*'], '4', 'Restart lobby'), targetAllowed(['3'], '4', 'Other')], [true, true, false])
check('module actions', [actionAllowed(['shop/reload'], 'shop', 'reload'), actionAllowed(['shop/reload'], 'shop', 'wipe'), actionAllowed(['shop'], 'shop', 'wipe'), actionAllowed(['shop/*'], 'other', 'reload'), actionAllowed(undefined, 'x', 'y')], [true, false, true, false, true])

// ---- console commands
const cmds = ['say *', 'list', 'whitelist add *', 'tps']
check('allowed commands', ['say Hello all', 'list', '/list', '  whitelist add Steve ', 'SAY hi', 'tps'].map(c => commandAllowed(cmds, c)), [true, true, true, true, true, true])
check('denied commands', ['whitelist remove Steve', 'list uuids', 'op Steve', 'minecraft:whitelist add Steve', 'execute run op Steve', 'whitelist addSteve', 'say'].map(c => commandAllowed(cmds, c)), [false, false, false, false, false, false, false])
check('no line breaks or control characters', ['say a\nop Steve', 'say a\rb', 'say \u0000', 'list\t'].map(c => commandAllowed(cmds, c)), [false, false, false, false])
check('no patterns = nothing', commandAllowed(undefined, 'list'), false)
check('"*" = every command', commandAllowed(['*'], 'op Steve'), true)
check('empty command', commandAllowed(['*'], '  / '), false)

// ---- files
const paths = ['plugins/LuckPerms', 'server.properties', 'config/*.yml', 'logs/**/*.log']
check('readable files', ['plugins/LuckPerms/config.yml', 'plugins/LuckPerms/sub/x.yml', 'server.properties', 'config/paper-global.yml', 'logs/latest.log', 'logs/a/b/old.log', '/server.properties', './server.properties'].map(p => pathAllowed(paths, p)), [true, true, true, true, true, true, true, true])
check('other files', ['plugins/Other/config.yml', 'plugins/LuckPermsX/a.yml', 'server.properties.bak', 'config/sub/a.yml', 'logs/latest.txt', 'start.sh', 'plugins/LuckPerms/../../start.sh', 'plugins\\LuckPerms\\x'].map(p => pathAllowed(paths, p)), [false, false, false, false, false, false, false, false])
check('folders on the way are visible', ['', 'plugins', 'config', 'logs', 'logs/2026'].map(p => folderVisible(paths, p)), [true, true, true, true, true])
check('other folders are not', ['world', 'plugins/Other', 'cache', 'plugins/LuckPerms/../../world'].map(p => folderVisible(paths, p)), [false, false, false, false])
check('no path patterns = all (secret files are checked separately)', [pathAllowed(undefined, 'start.sh'), folderVisible(undefined, 'world')], [true, true])
check('"*" matches one name only', [pathAllowed(['*.yml'], 'a.yml'), pathAllowed(['*.yml'], 'plugins/a.yml')], [true, false])

// ---- credentials in files
check('masked values', maskCredentials('rcon.password=hunter2\nserver-port=25565\nmanagement-server-secret=abc'), 'rcon.password=********\nserver-port=25565\nmanagement-server-secret=********')
check('yaml', maskCredentials('database:\n  password: "pw"\n  user: mc\n  api-key: k\nproxies:\n  velocity:\n    secret: s3cr3t\ntoken:\n  - a'), 'database:\n  password: ********\n  user: mc\n  api-key: ********\nproxies:\n  velocity:\n    secret: ********\ntoken:\n  - a')
check('json', maskCredentials('{\n  "botToken": "abc",\n  "name": "x"\n}'), '{\n  "botToken": ********\n  "name": "x"\n}')

console.log(bad ? `RESULT: ${bad} FAILURES` : 'RESULT: all OK')
process.exit(bad ? 1 : 0)
