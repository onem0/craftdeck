// Unit test: what `craftdeck perms track …` sends to the panel, and that a refusal of the proxy is printed.
// The CLI talks to a small local server that records the requests:
//   node --experimental-strip-types --no-warnings test/unit/cli-tracks.ts
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const cli = join(import.meta.dirname, '../../panel/cli/craftdeck.mjs')
const home = mkdtempSync(join(tmpdir(), 'craftdeck-cli-tracks-'))

let seen: string[] = []
let answer: { status: number; body: unknown } = { status: 200, body: { message: 'done' } }
const server = createServer((req, res) => {
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    seen.push(`${req.method} ${req.url} ${body}`)
    res.writeHead(answer.status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(answer.body))
  })
})
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

const run = (args: string[]) => new Promise<{ out: string; code: number }>(resolve => {
  execFile(process.execPath, [cli, ...args], {
    timeout: 20_000,
    env: { PATH: process.env.PATH, HOME: home, CRAFTDECK_HOME: home, CRAFTDECK_URL: url, CRAFTDECK_TOKEN: 'test' }
  }, (e: any, stdout, stderr) => resolve({ out: (stderr + stdout).trim(), code: e ? (e.code ?? 1) : 0 }))
})

const apply = (body: object) => `POST /api/v1/permissions/apply ${JSON.stringify(body)}`
// [arguments, the request the CLI must send – or, starting with "!", the message it refuses with (and sends nothing)]
const cases: [string[], string][] = [
  [['perms', 'track', 'staff', 'create'], apply({ op: 'track.create', track: 'staff' })],
  [['perms', 'track', 'staff', 'delete'], apply({ op: 'track.delete', track: 'staff' })],
  [['perms', 'track', 'staff', 'append', 'mod'], apply({ op: 'track.append', track: 'staff', group: 'mod' })],
  [['perms', 'track', 'staff', 'remove', 'mod'], apply({ op: 'track.remove', track: 'staff', group: 'mod' })],
  [['perms', 'track', 'staff', 'insert', 'mod', '1'], apply({ op: 'track.insert', track: 'staff', group: 'mod', position: 1 })],
  [['perms', 'track', 'staff', 'insert', 'admin', '12'], apply({ op: 'track.insert', track: 'staff', group: 'admin', position: 12 })],
  [['perms', 'track', 'staff', 'insert', 'mod'], '!position: 1 = the lowest group'],
  [['perms', 'track', 'staff', 'insert', 'mod', '0'], '!position: 1 = the lowest group'],
  [['perms', 'track', 'staff', 'insert', 'mod', '-1'], '!position: 1 = the lowest group'],
  [['perms', 'track', 'staff', 'insert', 'mod', '1.5'], '!position: 1 = the lowest group'],
  [['perms', 'track', 'staff', 'insert', 'mod', 'top'], '!position: 1 = the lowest group'],
  [['perms', 'track', 'staff', 'move', 'mod', '1'], '!insert <g> <position>']
]
let bad = 0
function report (ok: boolean, name: string, detail: string): void {
  if (!ok) bad++
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : ` -> ${detail}`}`)
}
for (const [args, want] of cases) {
  seen = []
  const got = await run(args)
  const ok = want.startsWith('!') ? !seen.length && got.out.includes(want.slice(1)) && got.code !== 0 : seen.length === 1 && seen[0] === want
  report(ok, JSON.stringify(args), `${seen.join(', ') || '(nothing sent)'} | ${got.out}`)
}

// the message of the proxy is printed: on success, and on a refusal with exit code 1
answer = { status: 200, body: { message: 'group mod is now at position 1 of track staff: mod > default' } }
let r = await run(['perms', 'track', 'staff', 'insert', 'mod', '1'])
report(r.code === 0 && r.out.includes('mod > default'), 'success: the message of the proxy is printed', r.out)
answer = { status: 400, body: { statusCode: 400, statusMessage: 'error: unknown group nope' } }
r = await run(['perms', 'track', 'staff', 'insert', 'nope', '1'])
report(r.code !== 0 && r.out.includes('unknown group nope'), 'refusal: the reason is printed, exit code not 0', `${r.code} ${r.out}`)

server.close()
rmSync(home, { recursive: true, force: true })
console.log(bad ? `RESULT: ${bad} FAILED` : 'RESULT: all OK')
process.exit(bad ? 1 : 0)
