// Unit test of the /cloud exec policy (which CLI commands may run in game):
//   node --experimental-strip-types --no-warnings test/unit/exec-policy.ts
import { execDenied } from '../../panel/server/utils/ingame.ts'
const cases: [string[], boolean][] = [
  [['cloud', 'service', 'list'], true], [['status'], true], [['cloud', 'task', 'set', 'Lobby', 'minServices=2'], true],
  [['--x', 'status', 'password', 'set'], false], [['updates', 'apply'], false], [['update', 'status'], true], [['update', 'apply'], false],
  [['permissions', 'password'], false], [['plugins', 'upload', 'main', '/etc/passwd'], false], [['plugin', 'list', 'main'], true],
  [['server', 'jvm', 'main', '--flags', 'x'], false], [['cloud', 'task', 'set', 'Lobby', 'jvmFlags=["-XX:OnError=x"]'], false],
  [['cloud', 'group', 'create', 'x', 'env={"LD_PRELOAD":"/x"}'], false], [['cloud', 'node', 'set', 'local', 'servicesDir=/tmp'], false],
  [['cloud', 'template', 'upload', 'lobby/default', '/etc/passwd'], false], [['cloud', 'template', 'modrinth', 'a/b', 'x'], false],
  [['api', 'GET', '/settings'], false], [['file', 'get', 'main', 'server.properties'], false], [['server', 'props', 'main'], false],
  [['cloud', 'service', 'restart', 'lobby-1', '--actor', 'x'], false], [['--json', 'cloud', 'status'], true], [['perms', 'user', 'Bob', 'group', 'add', 'mod'], true],
  [['perms', 'storage', 'address=x'], false], [['setup'], false], [['settings', 'get'], false], [['kv', 'network'], false], [['token', 'rotate'], false],
  [['mcp', 'token', 'create', 'x', '--allow', 'server.command'], false], [['mcp', 'on'], false], [['server', 'remove', 'main'], false], [['plugin', 'install', 'main', 'x'], false], [['cloud', 'task', 'create', 'T', 'staticDir=/home'], false]
]
let bad = 0
for (const [a, ok] of cases) {
  const r = execDenied(a)
  const pass = (r === null) === ok
  if (!pass) bad++
  console.log((pass ? 'OK   ' : 'FAIL ') + a.join(' ') + ' -> ' + (r ?? 'allowed'))
}
console.log(bad ? `RESULT: ${bad} FAILURES` : 'RESULT: all OK')
process.exit(bad ? 1 : 0)
