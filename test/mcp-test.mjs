#!/usr/bin/env node
// End-to-end test of the MCP server (docs/mcp.md) against a TEST node – never a production network:
//   CRAFTDECK_HOME=<test home> node test/mcp-test.mjs [server] [other-server]
// <server>: a Paper server of the test node (default: the first one); it is started if it is not running and stopped
// again afterwards. <other-server>: a second registered server, used to check the server limits.
// It switches the MCP server on, creates tokens with different permissions, talks MCP (JSON-RPC over HTTP) to /mcp
// like a client, checks what is allowed and what is refused (and that refusals are audited), then deletes the tokens
// and restores the MCP switch. It adds and removes the player "McpTestPlayer" on the whitelist of <server>, and
// creates (and removes again) a few files and symlinks named mcp-test-* in its directory when it runs on that machine.
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const HOME = process.env.CRAFTDECK_HOME || join(homedir(), '.craftdeck')
const cfg = JSON.parse(readFileSync(join(HOME, 'config.json'), 'utf8'))
const BASE = process.env.CRAFTDECK_URL || `http://127.0.0.1:${cfg.panel?.port || 8420}`
const API_TOKEN = readFileSync(join(HOME, 'api-token'), 'utf8').trim()
const PLAYER = 'McpTestPlayer'

let pass = 0, fail = 0
function check (name, cond, info = '') {
  if (cond) { pass++; console.log(`OK   ${name}`) } else { fail++; console.log(`FAIL ${name}${info ? ' -> ' + String(info).slice(0, 400) : ''}`) }
}

async function api (method, path, body) {
  const res = await fetch(`${BASE}/api/v1${path}`, { method, headers: { authorization: `Bearer ${API_TOKEN}`, 'x-craftdeck-client': 'cli', 'x-craftdeck-actor': 'mcp-test', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  let data = text
  try { data = JSON.parse(text) } catch {}
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${data?.statusMessage || text}`)
  return data
}

let rpcId = 0
async function raw (token, body, headers = {}, method = 'POST') {
  const res = await fetch(`${BASE}/mcp`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), accept: 'application/json, text/event-stream', 'content-type': 'application/json', ...headers },
    body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined
  })
  const text = await res.text()
  let data = null
  try { data = JSON.parse(text) } catch {}
  return { status: res.status, headers: res.headers, data, text }
}
const rpc = (token, method, params) => raw(token, { jsonrpc: '2.0', id: ++rpcId, method, params }, { 'mcp-protocol-version': '2025-06-18' })
async function call (token, name, args = {}) {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  if (r.data?.error) return { protocolError: r.data.error }
  const res = r.data?.result
  const text = res?.content?.[0]?.text ?? ''
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { isError: !!res?.isError, text, json }
}
async function tools (token) {
  const r = await rpc(token, 'tools/list', {})
  return (r.data?.result?.tools || []).map(t => t.name).sort()
}

const created = []
async function token (name, permissions, extra = {}) {
  const t = await api('POST', '/mcp/tokens', { name, permissions, ...extra })
  created.push(t.id)
  return t
}

const before = await api('GET', '/mcp')
const servers = await api('GET', '/servers')
const SERVER = process.argv[2] || servers.find(s => s.type === 'paper')?.id
const OTHER = process.argv[3] || servers.find(s => s.id !== SERVER)?.id
if (!SERVER) { console.error('no Paper server on this node'); process.exit(1) }
console.log(`--- test node ${BASE}, server ${SERVER}${OTHER ? `, other ${OTHER}` : ''}`)

try {
  // ---- switch and authentication
  await api('PUT', '/mcp', { enabled: false })
  const t0 = await token('mcp-test-probe', { 'overview.read': {} })
  check('MCP off: /mcp answers 404', (await rpc(t0.secret, 'ping')).status === 404)
  await api('PUT', '/mcp', { enabled: true })
  check('MCP on: ping', (await rpc(t0.secret, 'ping')).data?.result !== undefined)
  const noAuth = await rpc(null, 'ping')
  check('no token: 401 with WWW-Authenticate', noAuth.status === 401 && /Bearer/.test(noAuth.headers.get('www-authenticate') || ''))
  check('wrong token: 401', (await rpc('cdm_' + 'x'.repeat(43), 'ping')).status === 401)
  check('API token does not work on /mcp', (await rpc(API_TOKEN, 'ping')).status === 401)
  const onApi = await fetch(`${BASE}/api/v1/settings`, { headers: { authorization: `Bearer ${t0.secret}` } })
  check('MCP token does not work on the admin API', onApi.status === 401)
  const onSdk = await fetch(`${BASE}/api/v1/sdk/hello`, { method: 'POST', headers: { authorization: `Bearer ${t0.secret}`, 'content-type': 'application/json' }, body: '{}' })
  check('MCP token does not work on the SDK endpoints', onSdk.status === 401)
  const tDis = await token('mcp-test-disabled', { 'overview.read': {} }, { enabled: false })
  check('disabled token: 401', (await rpc(tDis.secret, 'ping')).status === 401)
  const tExp = await token('mcp-test-expired', { 'overview.read': {} }, { expires: new Date(Date.now() - 60_000).toISOString() })
  check('expired token: 401', (await rpc(tExp.secret, 'ping')).status === 401)

  // ---- protocol
  const init = await raw(t0.secret, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'mcp-test', version: '1' } } })
  check('initialize: version, server info, tools capability', init.data?.result?.protocolVersion === '2025-06-18' && init.data.result.serverInfo?.name === 'craftdeck' && !!init.data.result.capabilities?.tools && /get_my_permissions/.test(init.data.result.instructions))
  const initNew = await raw(t0.secret, { jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01' } })
  check('initialize with an unknown version: the newest supported one', /^\d{4}-\d{2}-\d{2}$/.test(initNew.data?.result?.protocolVersion) && initNew.data.result.protocolVersion !== '2099-01-01')
  check('notification: 202 without body', (await raw(t0.secret, { jsonrpc: '2.0', method: 'notifications/initialized' })).status === 202)
  check('GET /mcp: 405 (no server stream)', (await raw(t0.secret, null, {}, 'GET')).status === 405)
  check('unsupported MCP-Protocol-Version header: 400', (await raw(t0.secret, { jsonrpc: '2.0', id: 3, method: 'ping' }, { 'mcp-protocol-version': '1999-01-01' })).status === 400)
  const parse = await raw(t0.secret, '{nope')
  check('parse error: 400 / -32700', parse.status === 400 && parse.data?.error?.code === -32700)
  check('unknown method: -32601', (await rpc(t0.secret, 'sampling/whatever')).data?.error?.code === -32601)
  const batch = await raw(t0.secret, [{ jsonrpc: '2.0', id: 'a', method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 'b', method: 'ping' }])
  check('batch: one answer per request', Array.isArray(batch.data) && batch.data.length === 2 && batch.data[0].id === 'a')

  // ---- whitelist add, but not remove
  const wl = await token('mcp-test-whitelist', { 'player.whitelist.add': { targets: [SERVER] }, 'player.lists.read': { targets: [SERVER] } })
  check('tools of "whitelist add only"', JSON.stringify(await tools(wl.secret)) === JSON.stringify(['get_my_permissions', 'get_player_lists', 'whitelist_add']), (await tools(wl.secret)).join(','))
  const mine = await call(wl.secret, 'get_my_permissions')
  check('get_my_permissions names the allowed server', mine.json?.permissions?.find(p => p.permission === 'player.whitelist.add')?.servers?.join() === SERVER, mine.text)
  const rm = await call(wl.secret, 'whitelist_remove', { server: SERVER, player: PLAYER })
  check('whitelist_remove is refused (not granted)', rm.protocolError?.code === -32602, JSON.stringify(rm))
  if (OTHER) {
    const otherSrv = await call(wl.secret, 'whitelist_add', { server: OTHER, player: PLAYER })
    check('whitelist_add on a server outside the limit is refused', otherSrv.isError && /Not allowed for this token: server/.test(otherSrv.text), otherSrv.text)
  }
  const badArgs = await call(wl.secret, 'whitelist_add', { server: SERVER, player: 'no such name!' })
  check('invalid arguments are refused', badArgs.isError && /Invalid arguments/.test(badArgs.text), badArgs.text)
  const extraArg = await call(wl.secret, 'whitelist_add', { server: SERVER, player: PLAYER, command: 'op x' })
  check('unknown arguments are refused', extraArg.isError && /unknown argument/.test(extraArg.text), extraArg.text)
  const unknownSrv = await call(wl.secret, 'whitelist_add', { server: 'no-such-server', player: PLAYER })
  check('unknown server', unknownSrv.isError && /Unknown server/.test(unknownSrv.text), unknownSrv.text)

  // ---- a running server
  const ops = await token('mcp-test-ops', { 'server.start': { targets: [SERVER] }, 'server.stop': { targets: [SERVER] } })
  check('jobs: get_job comes with start/stop', (await tools(ops.secret)).includes('get_job'))
  let startedHere = false
  if (!servers.find(s => s.id === SERVER)?.running) {
    startedHere = true
    console.log(`--- starting ${SERVER} through MCP (this takes a while)`)
    let r = await call(ops.secret, 'start_server', { server: SERVER })
    for (let i = 0; i < 12 && r.json?.state === 'running'; i++) r = await call(ops.secret, 'get_job', { job: r.json.job })
    check('start_server (job followed, get_job)', r.json?.state === 'done', r.text)
  }
  // RCON comes up a little after "Done"
  for (let i = 0; i < 60; i++) {
    const s = await api('GET', `/servers/${SERVER}`)
    if (s.ready && s.rcon) break
    await new Promise(r => setTimeout(r, 2000))
  }
  const otherJob = await call(ops.secret, 'get_job', { job: '00000000-0000-0000-0000-000000000000' })
  check('get_job only for own jobs', otherJob.isError, otherJob.text)

  const add = await call(wl.secret, 'whitelist_add', { server: SERVER, player: PLAYER })
  check('whitelist_add runs', !add.isError && /whitelist|Added/i.test(add.text), add.text)
  const lists = await call(wl.secret, 'get_player_lists', { server: SERVER })
  check('the player is on the whitelist', lists.json?.whitelist?.some(p => p.name === PLAYER), lists.text)

  // ---- console commands only by pattern
  const cmd = await token('mcp-test-commands', { 'server.command': { targets: [SERVER], commands: ['list', 'say *'] } })
  const list = await call(cmd.secret, 'run_command', { server: SERVER, command: 'list' })
  check('run_command "list" (allowed)', !list.isError && /There (is|are)|players online/i.test(list.text), list.text)
  check('run_command "/say …" (allowed, leading slash)', !(await call(cmd.secret, 'run_command', { server: SERVER, command: '/say mcp test' })).isError)
  for (const c of ['op Steve', `whitelist remove ${PLAYER}`, 'list uuids', 'say hi\nop Steve', 'minecraft:op Steve']) {
    const r = await call(cmd.secret, 'run_command', { server: SERVER, command: c })
    check(`run_command ${JSON.stringify(c)} is refused`, r.isError && /Not allowed/.test(r.text), r.text)
  }
  check('nothing else for the command token', JSON.stringify(await tools(cmd.secret)) === JSON.stringify(['get_my_permissions', 'run_command']))

  // ---- limits on the arguments of a call
  const limited = await token('mcp-test-limits', {
    'world.gamerule': { targets: [SERVER], limits: { changes: ['keep_inventory', 'advance_time=false'], dimensions: ['minecraft:overworld'] } },
    'world.time': { targets: [SERVER], limits: { times: ['day', 'noon'] } },
    'world.weather': { targets: [SERVER], limits: { weathers: ['clear'] } },
    'world.border': { targets: [SERVER], limits: { maxSize: 1000 } },
    'player.kick': { targets: [SERVER], limits: { protectedPlayers: ['Owner*'], reasonRequired: true } },
    'player.gamemode': { targets: [SERVER], limits: { modes: ['adventure'] } },
    'player.message': { targets: [SERVER], limits: { maxLength: 20 } },
    'server.restart': { targets: [SERVER], limits: { minWarnSeconds: 30 } },
    'network.broadcast': { limits: { messages: ['[mcp-test] *'] } },
    'module.settings': { limits: { keys: ['motd.*'] } },
    'lp.user.group.add': { targets: ['vip'], limits: { contexts: ['lobby'], maxDurationSeconds: 86400 } },
    'lp.user.node.set': { limits: { nodes: ['essentials.fly'] } },
    'plugins.read': { targets: [SERVER] }
  })
  const refused = async (name, tool, args) => { const r = await call(limited.secret, tool, args); check(`${name} is refused`, r.isError && /Not allowed/.test(r.text), r.text || JSON.stringify(r)) }
  const passes = async (name, tool, args) => { const r = await call(limited.secret, tool, args); check(`${name} passes`, !/Not allowed/.test(r.text || '') && !r.protocolError, r.text || JSON.stringify(r)); return r }
  const lim = (await call(limited.secret, 'get_my_permissions')).json?.permissions?.find(p => p.permission === 'world.gamerule')?.limits
  check('get_my_permissions shows the limits', lim?.changes?.value?.join() === 'keep_inventory,advance_time=false', JSON.stringify(lim))
  const kept = await passes('gamerule keep_inventory=true', 'set_gamerule', { server: SERVER, rule: 'keep_inventory', value: 'true' })
  check('gamerule really set', /keep_inventory|Gamerule|now set/i.test(kept.text), kept.text)
  await passes('gamerule keep_inventory=false (any value)', 'set_gamerule', { server: SERVER, rule: 'keep_inventory', value: 'false' })
  await passes('gamerule advance_time=false (that value)', 'set_gamerule', { server: SERVER, rule: 'advance_time', value: 'false' })
  await refused('gamerule advance_time=true (other value)', 'set_gamerule', { server: SERVER, rule: 'advance_time', value: 'true' })
  await refused('gamerule mob_griefing (other rule)', 'set_gamerule', { server: SERVER, rule: 'mob_griefing', value: 'false' })
  await refused('gamerule in the End (other dimension)', 'set_gamerule', { server: SERVER, rule: 'keep_inventory', value: 'true', dimension: 'minecraft:the_end' })
  await passes('time day', 'set_time', { server: SERVER, time: 'day' })
  await refused('time night', 'set_time', { server: SERVER, time: 'night' })
  await passes('weather clear', 'set_weather', { server: SERVER, weather: 'clear' })
  await refused('weather rain', 'set_weather', { server: SERVER, weather: 'rain' })
  await passes('world border 800', 'set_world_border', { server: SERVER, size: 800 })
  await refused('world border 5000 (max 1000)', 'set_world_border', { server: SERVER, size: 5000 })
  await refused('kick a protected player', 'kick_player', { server: SERVER, player: 'Owner1', reason: 'x' })
  await refused('kick without a reason', 'kick_player', { server: SERVER, player: PLAYER })
  await passes('kick with a reason', 'kick_player', { server: SERVER, player: PLAYER, reason: 'test' })
  await refused('game mode creative', 'set_gamemode', { server: SERVER, player: PLAYER, mode: 'creative' })
  await passes('game mode adventure', 'set_gamemode', { server: SERVER, player: PLAYER, mode: 'adventure' })
  await refused('message longer than 20', 'message_player', { server: SERVER, player: PLAYER, message: 'x'.repeat(21) })
  await passes('short message', 'message_player', { server: SERVER, player: PLAYER, message: 'hi' })
  await refused('restart with 0 s warning (min 30)', 'restart_server', { server: SERVER, warnSeconds: 0 })
  await passes('broadcast "[mcp-test] …"', 'broadcast_message', { message: '[mcp-test] limits' })
  await refused('other broadcast', 'broadcast_message', { message: 'free diamonds' })
  await refused('module setting outside the keys', 'set_module_settings', { module: 'bridge', values: { 'maintenance.enabled': true } })
  await passes('LuckPerms vip on lobby for an hour (policy)', 'add_player_to_group', { user: PLAYER, group: 'vip', server: 'lobby', durationSeconds: 3600 })
  await refused('LuckPerms vip globally', 'add_player_to_group', { user: PLAYER, group: 'vip', durationSeconds: 3600 })
  await refused('LuckPerms vip permanently', 'add_player_to_group', { user: PLAYER, group: 'vip', server: 'lobby' })
  await refused('LuckPerms admin', 'add_player_to_group', { user: PLAYER, group: 'admin', server: 'lobby', durationSeconds: 60 })
  await passes('LuckPerms node essentials.fly (policy)', 'set_player_permission', { user: PLAYER, node: 'essentials.fly' })
  await refused('LuckPerms node "*"', 'set_player_permission', { user: PLAYER, node: '*' })
  const plugins = await call(limited.secret, 'list_plugins', { server: SERVER })
  check('list_plugins', !plugins.isError && Array.isArray(plugins.json), plugins.text)

  // ---- reading: overview limited to one server, files by path, credentials masked
  const reader = await token('mcp-test-reader', { 'overview.read': { targets: [SERVER] }, 'server.logs': { targets: [SERVER] }, 'files.read': { targets: [SERVER], paths: ['server.properties'] } })
  const ov = await call(reader.secret, 'get_overview')
  check('get_overview lists only the allowed server', ov.json?.servers?.length === 1 && ov.json.servers[0].id === SERVER, ov.text.slice(0, 300))
  const props = await call(reader.secret, 'read_file', { server: SERVER, path: 'server.properties' })
  check('read_file server.properties', !props.isError && /server-port=/.test(props.json?.content), props.text.slice(0, 200))
  check('credentials are masked', /rcon\.password=\*{8}/.test(props.json?.content || '') && !/rcon\.password=(?!\*)/.test(props.json?.content || ''))
  for (const p of ['start.sh', 'eula.txt', '../other/server.properties', '.craftdeck/service.json']) {
    const r = await call(reader.secret, 'read_file', { server: SERVER, path: p })
    check(`read_file ${p} is refused`, r.isError, r.text)
  }
  const ls = await call(reader.secret, 'list_files', { server: SERVER })
  check('list_files shows only readable entries', ls.json?.entries?.map(e => e.path).join() === 'server.properties', ls.text.slice(0, 300))
  const log = await call(reader.secret, 'read_server_log', { server: SERVER, lines: 50 })
  check('read_server_log', !log.isError && log.text.length > 0, log.text.slice(0, 200))

  // ---- symlinks cannot lead out of the path limits or to secret files
  const dir = (await api('GET', `/servers/${SERVER}`)).dir
  if (dir && existsSync(dir)) {
    const made = []
    const at = n => { made.push(join(dir, n)); return join(dir, n) }
    const secretMade = !existsSync(join(dir, '.craftdeck', 'service.json'))
    try {
      writeFileSync(at('mcp-test-plain.txt'), 'plain\n')
      mkdirSync(at('mcp-test-hidden'))
      writeFileSync(join(dir, 'mcp-test-hidden', 'x.txt'), 'hidden\n')
      symlinkSync('start.sh', at('mcp-test-notes.txt'))
      symlinkSync('mcp-test-hidden', at('mcp-test-docs'))
      if (secretMade) { mkdirSync(join(dir, '.craftdeck'), { recursive: true }); writeFileSync(join(dir, '.craftdeck', 'service.json'), '{"token":"x"}') }
      symlinkSync('.craftdeck/service.json', at('mcp-test-leak.txt'))
      const links = await token('mcp-test-links', { 'files.read': { targets: [SERVER], paths: ['mcp-test-plain.txt', 'mcp-test-notes.txt', 'mcp-test-docs'] } })
      check('read_file of a plain allowed file', !(await call(links.secret, 'read_file', { server: SERVER, path: 'mcp-test-plain.txt' })).isError)
      const viaLink = await call(links.secret, 'read_file', { server: SERVER, path: 'mcp-test-notes.txt' })
      check('read_file through a symlink to a file outside the limits is refused', viaLink.isError && /Not allowed/.test(viaLink.text), viaLink.text)
      const dirLink = await call(links.secret, 'list_files', { server: SERVER, path: 'mcp-test-docs' })
      check('list_files through a symlinked folder outside the limits is refused', dirLink.isError, dirLink.text)
      const inDirLink = await call(links.secret, 'read_file', { server: SERVER, path: 'mcp-test-docs/x.txt' })
      check('read_file below a symlinked folder outside the limits is refused', inDirLink.isError, inDirLink.text)
      const all = await token('mcp-test-allfiles', { 'files.read': { targets: [SERVER] } })
      const leak = await call(all.secret, 'read_file', { server: SERVER, path: 'mcp-test-leak.txt' })
      check('read_file through a symlink to a secret file is refused', leak.isError && !/"token"/.test(leak.text), leak.text)
    } finally {
      for (const f of made) rmSync(f, { recursive: true, force: true })
      if (secretMade) rmSync(join(dir, '.craftdeck', 'service.json'), { force: true })
    }
  } else console.log('--- symlink checks skipped (server directory not on this machine)')

  // ---- changes apply at once; a new secret replaces the old one
  await api('PUT', `/mcp/tokens/${wl.id}`, { permissions: { 'player.whitelist.add': { targets: [SERVER] }, 'player.whitelist.remove': { targets: [SERVER] }, 'player.lists.read': {} } })
  check('changed permissions apply to the next request', (await tools(wl.secret)).includes('whitelist_remove'))
  const del = await call(wl.secret, 'whitelist_remove', { server: SERVER, player: PLAYER })
  check('whitelist_remove after it was granted', !del.isError, del.text)
  const regen = await api('POST', `/mcp/tokens/${wl.id}/regenerate`)
  check('regenerated: old secret stops working', (await rpc(wl.secret, 'ping')).status === 401)
  check('regenerated: new secret works with the same permissions', (await tools(regen.secret)).includes('whitelist_remove'))

  // ---- audit log
  const audit = await api('GET', '/audit?limit=200&q=mcp')
  check('changes are audited with source mcp and the token name', audit.some(a => a.source === 'mcp' && a.actor === 'mcp:mcp-test-whitelist' && a.action === 'player.whitelist-add' && a.ok))
  check('refusals are audited as mcp.denied', audit.some(a => a.action === 'mcp.denied' && a.actor === 'mcp:mcp-test-commands' && !a.ok) && audit.some(a => a.action === 'mcp.denied' && a.target === 'whitelist_remove'))
  check('token changes are audited', audit.some(a => a.action === 'mcp.token.create') && audit.some(a => a.action === 'mcp.token.regenerate'))

  if (startedHere) {
    const r = await call(ops.secret, 'stop_server', { server: SERVER, warnSeconds: 0 })
    check('stop_server', r.json?.state === 'done' || r.json?.state === 'running', r.text)
  }

  // ---- deleting a token
  await api('DELETE', `/mcp/tokens/${t0.id}`)
  created.splice(created.indexOf(t0.id), 1)
  check('deleted token: 401', (await rpc(t0.secret, 'ping')).status === 401)
} catch (e) {
  fail++
  console.log('FAIL ' + e.message)
} finally {
  for (const id of created) await api('DELETE', `/mcp/tokens/${id}`).catch(() => {})
  await api('PUT', '/mcp', { enabled: before.enabled }).catch(() => {})
}

console.log(fail ? `RESULT: ${fail} FAILURES (${pass} OK)` : `RESULT: all OK (${pass})`)
process.exit(fail ? 1 : 0)
