// Unit test of the MCP token permissions (what a token may do, docs/mcp.md):
//   node --experimental-strip-types --no-warnings test/unit/mcp-policy.ts
import {
  normalizePermissions, serverAllowed, targetAllowed, actionAllowed, commandAllowed, pathAllowed, folderVisible, maskCredentials, MCP_PERMISSIONS
} from '../../panel/server/utils/mcp-policy.ts'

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
check('rule names with spaces', normalizePermissions({ 'automation.run': { targets: ['Daily restart'] } }), { 'automation.run': { targets: ['Daily restart'] } })
throws('unknown permission', () => normalizePermissions({ 'server.delete': {} }), /unknown permission/)
throws('targets on a permission without scope', () => normalizePermissions({ 'players.read': { targets: ['main'] } }), /cannot be limited/)
throws('console commands need patterns', () => normalizePermissions({ 'server.command': {} }), /at least one command pattern/)
throws('commands only for console commands', () => normalizePermissions({ 'player.kick': { commands: ['kick *'] } }), /no command patterns/)
throws('paths only for files', () => normalizePermissions({ 'server.logs': { paths: ['logs'] } }), /no path patterns/)
throws('no ".." in path patterns', () => normalizePermissions({ 'files.read': { paths: ['plugins/../..'] } }), /"\.\."/)
throws('unknown field', () => normalizePermissions({ 'player.kick': { servers: ['main'] } }), /unknown field/)
throws('invalid target', () => normalizePermissions({ 'server.start': { targets: ['main;rm'] } }), /invalid entry/)
throws('not an object', () => normalizePermissions(['player.kick']), /object/)
check('path patterns: leading "/" removed, "**" = all', [normalizePermissions({ 'files.read': { paths: ['/plugins/LuckPerms'] } }), normalizePermissions({ 'files.read': { paths: ['**'] } })], [{ 'files.read': { paths: ['plugins/LuckPerms'] } }, { 'files.read': {} }])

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
