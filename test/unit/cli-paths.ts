// Unit test: what the CLI puts into API paths cannot lead to another route. Every value is encoded as one segment or
// query value ("/", "?", "#", "%", "\" in an id), and "." / ".." ids are refused (fetch would resolve them).
// The CLI talks to a small local server that records the requests and answers 404:
//   node --experimental-strip-types --no-warnings test/unit/cli-paths.ts
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cli = join(import.meta.dirname, '../../panel/cli/craftdeck.mjs')
const home = mkdtempSync(join(tmpdir(), 'craftdeck-cli-paths-'))
const upload = join(home, 'f.txt')
writeFileSync(upload, 'x')
const ICON = '0123456789abcdef0123456789abcdef'

let seen: string[] = []
const server = createServer((req, res) => {
  seen.push(`${req.method} ${req.url}`)
  req.resume()
  req.on('end', () => { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"statusMessage":"recorded"}') })
})
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

const run = (args: string[]) => new Promise<string>(resolve => {
  execFile(process.execPath, [cli, ...args], {
    timeout: 20_000,
    env: { PATH: process.env.PATH, HOME: home, CRAFTDECK_HOME: home, CRAFTDECK_URL: url, CRAFTDECK_TOKEN: 'test' }
  }, (_e, stdout, stderr) => resolve((stderr + stdout).trim()))
})

// [arguments, the request the CLI must send – or, starting with "!", the message it refuses with (and sends nothing)]
const cases: [string[], string][] = [
  // ids with / ? # stay one segment
  [['server', 'logs', 'main/properties?'], 'GET /api/v1/servers/main%2Fproperties%3F/logs/latest.log?tail=100'],
  [['server', 'info', 'main#x'], 'GET /api/v1/servers/main%23x'],
  [['server', 'stop', 'a?b'], 'POST /api/v1/servers/a%3Fb/stop'],
  [['server', 'cmd', 'main/jvm?', 'say', 'hi?'], 'POST /api/v1/servers/main%2Fjvm%3F/command'],
  [['server', 'logs', 'main', '--file', '../../settings', '--tail', '5&x=1'], 'GET /api/v1/servers/main/logs/..%2F..%2Fsettings?tail=5%26x%3D1'],
  [['plugin', 'enable', 'main', 'x.jar/../../y'], 'POST /api/v1/servers/main/plugins/x.jar%2F..%2F..%2Fy/enable'],
  [['player', 'main', 'Bob?x', 'kick'], 'POST /api/v1/servers/main/players/Bob%3Fx/kick'],
  [['world', 'info', 'main/files#'], 'GET /api/v1/servers/main%2Ffiles%23/worlds'],
  [['cloud', 'task', 'show', 'Lobby/x?'], 'GET /api/v1/cloud/tasks/Lobby%2Fx%3F'],
  [['cloud', 'service', 'stop', 'lobby-1/../x'], 'POST /api/v1/cloud/services/lobby-1%2F..%2Fx/stop'],
  [['module', 'show', 'bridge/settings'], 'GET /api/v1/modules/bridge%2Fsettings'],
  [['perms', 'group', 'admin#'], 'GET /api/v1/permissions/groups/admin%23'],
  [['job', 'x/../../settings'], 'GET /api/v1/jobs/x%2F..%2F..%2Fsettings'],
  [['server', 'info', '%2e%2E'], 'GET /api/v1/servers/%252e%252E'],
  [['server', 'stop', '..\\..\\mcp'], 'POST /api/v1/servers/..%5C..%5Cmcp/stop'],
  [['server', 'stop', '.\t.'], 'POST /api/v1/servers/.%09./stop'],
  [['cloud', 'template', 'upload', 'lobby/default', upload, '--path', 'a&b=c'], 'PUT /api/v1/cloud/templates/lobby/default/upload?mode=file&path=a%26b%3Dc&name=f.txt'],
  // ordinary ids
  [['server', 'start', 'lobby-1'], 'POST /api/v1/servers/lobby-1/start'],
  [['server', 'info', 'a..b'], 'GET /api/v1/servers/a..b'],
  [['proxy', 'icon', 'rm', ICON], `DELETE /api/v1/proxy/icons/${ICON}`],
  [['proxy', 'icon', 'rename', ICON, 'my', 'logo'], `PUT /api/v1/proxy/icons/${ICON}`],
  // refused before anything is sent
  [['server', 'start', '..'], '!invalid path'],
  [['server', 'info', '.'], '!invalid path'],
  [['module', 'show', '..'], '!invalid path'],
  [['proxy', 'icon', 'rm', '../../mcp/tokens/x'], '!not an icon id'],
  [['proxy', 'icon', 'rename', '..%2F..%2Fsettings', 'x'], '!not an icon id'],
  [['proxy', 'icon', 'delete', ICON.toUpperCase()], '!not an icon id'],
  [['cloud', 'template', 'ls', 'lobby/../x'], '!template: group/name']
]
let bad = 0
for (const [args, want] of cases) {
  seen = []
  const got = await run(args)
  const ok = want.startsWith('!') ? !seen.length && got.includes(want.slice(1)) : seen[0] === want
  if (!ok) bad++
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${JSON.stringify(args)} -> ${ok ? want : `${seen.join(', ') || '(nothing sent)'} | ${got}`}`)
}
server.close()
rmSync(home, { recursive: true, force: true })
console.log(bad ? `RESULT: ${bad} FAILED` : 'RESULT: all OK')
process.exit(bad ? 1 : 0)
