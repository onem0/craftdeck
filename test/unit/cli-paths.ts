// Unit test: ids the CLI puts into API paths cannot lead to another route ("." / ".." segments, also %2e, backslashes,
// tabs – fetch resolves them). Runs the CLI against an address nothing listens on, so nothing is sent anywhere:
//   node --experimental-strip-types --no-warnings test/unit/cli-paths.ts
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cli = join(import.meta.dirname, '../../panel/cli/craftdeck.mjs')
const home = mkdtempSync(join(tmpdir(), 'craftdeck-cli-paths-'))
const ICON = '0123456789abcdef0123456789abcdef'
// [arguments, what the CLI must answer with]
const cases: [string[], string][] = [
  [['proxy', 'icon', 'rm', '../../mcp/tokens/x'], 'not an icon id'],
  [['proxy', 'icon', 'rename', '..%2F..%2Fsettings', 'x'], 'not an icon id'],
  [['proxy', 'icon', 'delete', ICON.toUpperCase()], 'not an icon id'],
  [['server', 'start', '..'], 'invalid path'],
  [['server', 'logs', '../../settings'], 'invalid path'],
  [['server', 'info', '%2e%2E'], 'invalid path'],
  [['server', 'info', '.%2e'], 'invalid path'],
  [['server', 'stop', '..\\..\\mcp'], 'invalid path'],
  [['server', 'stop', '.\t.'], 'invalid path'],
  [['server', 'info', '.'], 'invalid path'],
  // ordinary ids are sent (and the panel is not there)
  [['proxy', 'icon', 'rm', ICON], 'panel not reachable'],
  [['proxy', 'icon', 'rename', ICON, 'my', 'logo'], 'panel not reachable'],
  [['server', 'start', 'lobby-1'], 'panel not reachable'],
  [['server', 'info', 'a..b'], 'panel not reachable'],
  [['server', 'info', '...'], 'panel not reachable']
]
let bad = 0
for (const [args, want] of cases) {
  const r = spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    timeout: 20_000,
    env: { PATH: process.env.PATH, HOME: home, CRAFTDECK_HOME: home, CRAFTDECK_URL: 'http://127.0.0.1:9', CRAFTDECK_TOKEN: 'test' }
  })
  const got = (r.stderr + r.stdout).trim()
  const ok = r.status !== 0 && got.includes(want)
  if (!ok) bad++
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${JSON.stringify(args)} -> ${ok ? want : got || `exit ${r.status}`}`)
}
rmSync(home, { recursive: true, force: true })
console.log(bad ? `RESULT: ${bad} FAILED` : 'RESULT: all OK')
process.exit(bad ? 1 : 0)
