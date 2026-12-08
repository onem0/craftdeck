#!/usr/bin/env node
// craftdeck CLI – everything the panel can do, through the local HTTP API (token in ~/.craftdeck/api-token).
// Usage: craftdeck help
import { readFileSync, existsSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, basename, resolve as resolvePath } from 'node:path'

const HOME = process.env.CRAFTDECK_HOME || join(homedir(), '.craftdeck')
const cfg = existsSync(join(HOME, 'config.json')) ? JSON.parse(readFileSync(join(HOME, 'config.json'), 'utf8')) : {}
const BASE = process.env.CRAFTDECK_URL || `http://127.0.0.1:${cfg.panel?.port || 8420}`
const argv = process.argv.slice(2)
const flags = {}
const args = []
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (a.startsWith('--')) {
    const [k, v] = a.slice(2).split('=', 2)
    if (v !== undefined) flags[k] = v
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) flags[k] = argv[++i]
    else flags[k] = true
    if (k === 'action') (flags.actions ||= []).push(flags[k])
    if (k === 'allow') (flags.allows ||= []).push(flags[k])
    if (k === 'limit') (flags.limits ||= []).push(flags[k])
    if (['source', 'target', 'include', 'exclude', 'opt', 'secret', 'path'].includes(k)) (flags[k + 's'] ||= []).push(flags[k])
  } else args.push(a)
}
const JSON_OUT = !!flags.json

function token () {
  if (process.env.CRAFTDECK_TOKEN) return process.env.CRAFTDECK_TOKEN
  const f = join(HOME, 'api-token')
  if (!existsSync(f)) die(`No API token at ${f} – is the panel installed and started once?`)
  return readFileSync(f, 'utf8').trim()
}

function die (msg, code = 1) { console.error('craftdeck: ' + msg); process.exit(code) }

// Ids typed by a user – or by a player through /cloud exec – end up in API paths. Every value put into a path is
// encoded with P`/servers/${id}/logs?tail=${n}` (one segment or query value each), so "/", "?", "#" in an id cannot
// lead to another route or cut the path short. fetch still resolves "." and ".." segments (also %2e, backslashes,
// tabs), so api() refuses paths with them – such a path would reach routes /cloud exec does not allow.
const P = (parts, ...values) => parts.reduce((path, part, i) => path + part + (i < values.length ? encodeURIComponent(String(values[i])) : ''), '')
const DOT_SEGMENT = /^(\.|%2e){1,2}$/i
function checkPath (path) {
  const p = String(path).replace(/[\t\n\r]/g, '').split(/[?#]/, 1)[0]
  if (p.split(/[/\\]/).some(s => DOT_SEGMENT.test(s))) die(`invalid path ${p} – an id must not be "." or ".."`)
}

async function api (method, path, body, raw = false, soft = false) {
  checkPath(path)
  let res
  try {
    res = await fetch(BASE + '/api/v1' + path, {
      method,
      headers: {
        authorization: 'Bearer ' + token(),
        'x-craftdeck-client': 'cli',
        'x-craftdeck-actor': String(flags.actor || process.env.CRAFTDECK_ACTOR || 'cli'),
        ...(body && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {})
      },
      body: body instanceof FormData ? body : body !== undefined ? JSON.stringify(body) : undefined
    })
  } catch (e) {
    if (soft) throw e
    die(`panel not reachable at ${BASE} (${e.cause?.code || e.message}) – systemctl --user status craftdeck`)
  }
  const text = await res.text()
  if (!res.ok) {
    if (soft) throw new Error(`HTTP ${res.status}`)
    let m = text
    try { const j = JSON.parse(text); m = j.statusMessage || j.message || text } catch {}
    die(`${res.status} ${m}`)
  }
  if (raw) return text
  try { return JSON.parse(text) } catch { return text }
}

const get = (p, q) => api('GET', p + (q ? '?' + new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== false).map(([k, v]) => [k, String(v)])) : ''))
const post = (p, b = {}) => api('POST', p, b)
const put = (p, b = {}) => api('PUT', p, b)
const del = (p, b = {}) => api('DELETE', p, b)

function out (v, human) {
  if (JSON_OUT || !human) { console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2)); return }
  human(v)
}

/** Follows a background job, prints its log, exits non-zero on failure. */
async function job (j) {
  if (!j?.id || !j.state) return out(j)
  let seen = 0
  while (true) {
    const s = await get(P`/jobs/${j.id}`)
    for (const l of s.log.slice(seen)) console.log(`  ${l.msg}`)
    seen = s.log.length
    if (s.state !== 'running') {
      if (s.state === 'failed') die(`${s.title} failed: ${s.error}`)
      console.log(`✔ ${s.title} done`)
      if (s.result !== undefined && JSON_OUT) console.log(JSON.stringify(s.result, null, 2))
      return s
    }
    await new Promise(r => setTimeout(r, 1000))
  }
}

function kv (list) {
  const o = {}
  for (const x of list) {
    const i = x.indexOf('=')
    if (i < 1) die(`expected key=value, got "${x}"`)
    const k = x.slice(0, i)
    const v = x.slice(i + 1)
    try { o[k] = JSON.parse(v) } catch { o[k] = v }
  }
  return o
}

const need = (v, what) => (v === undefined || v === '' ? die(`missing ${what}`) : v)
const table = (rows, cols) => {
  const w = cols.map(c => Math.max(c.length, ...rows.map(r => String(r[c] ?? '').length)))
  console.log(cols.map((c, i) => c.toUpperCase().padEnd(w[i])).join('  '))
  for (const r of rows) console.log(cols.map((c, i) => String(r[c] ?? '').padEnd(w[i])).join('  '))
}

const HELP = `craftdeck – manage the Minecraft network (panel CLI, talks to ${BASE})

  status                                   all servers, host, network summary
  server list | info <id>
  server start|stop|restart <id> [--warn S] stop/restart warn players and wait S seconds (default from settings)
  server kill <id>                         force stop: kills a server that does not react to stop (unsaved data is lost)
  server cmd <id> "<command>"              Minecraft servers: RCON with output, Velocity: console
  server console <id> "<command>"          type into the console (output goes to the log)
  server logs <id> [--tail N] [--file F]   latest.log (or an archived log)
  server props <id> [key]                  server.properties
  server set-prop <id> key=value ...       change server.properties (restart needed)
  server jvm <id> [--xms 512M] [--xmx 2G] [--flags "-XX:+UseG1GC ..."]
  server priority <id> [--cpus 0,1] [--weight 400] [--memlow 10G]
  server autostart <id> on|off
  server update-check <id> | update <id>   build of Paper/Purpur/Folia/Velocity (hash verified, old jar kept)
  server create --id ID --name N [--type paper|purpur|folia|fabric|vanilla] --version 26.3 --memory 2G|512M
                [--port P] [--no-velocity] [--try] [--autostart] --eula      (vanilla is never behind the proxy)
  software [<type>]                        server software craftdeck runs, or the versions of one
  server remove <id> --confirm <id>        stops, unregisters, archives the directory
  server register --id ID --type paper|purpur|folia|fabric|vanilla|velocity --dir PATH [--name N] [--role proxy|lobby|main|server] [--tmux S] [--port P] [--velocity-name N]
  server unregister <id>                   only removes it from the panel (nothing on disk changes)
  priority apply                           apply all CPU/RAM priorities (servers and extra tmux sessions)
  file list <id> [path] | file get <id> <path> | file put <id> <path> <localfile>
  player <id> <name> kick|ban|pardon|op|deop|whitelist-add|whitelist-remove [--reason R]
  player <id> <name> gamemode <survival|creative|adventure|spectator>
  whitelist <id> on|off
  plugin list <id> | search <id> <query> | install <id> <modrinth-project> [--version V]
  plugin enable|disable|remove|update <id> <jar> | updates <id> | upload <id> <file.jar>
  world info <id> | gamerules <id> [--dim D] | gamerule <id> <rule> <value> [--dim D]
  world border <id> <size> [--dim D] | time <id> <day|noon|night|N> | weather <id> <clear|rain|thunder>
  world new <id> <name> [--seed S] [--type minecraft:normal] [--generator JSON] [--archive-old]
  world switch <id> <name> | world archive <id> <name>          (server must be stopped)
  module list | show <id> | status <id>              modules (plugins using the craftdeck SDK): settings, actions, status
  module providers <id> [task:NAME|service:ID ...]   show / set which tasks may provide a module (first one owns it)
  module forget <id> [--settings]                     remove a module no service runs any more (--settings: also its values)
  module get <id> [--scope network|group:G|task:T|service:S]   stored values of a scope (default: network)
  module set <id> key=value ... [--scope ...]          change settings (pushed live to the services)
  module unset <id> key ... [--scope ...]              remove values (the next scope / default applies again)
  module action <id> <action> [key=value ...] [--service S]   run an action (default: on every service with the module)
  kv get <network|group|task|service> [--id ID] | kv set <scope> key=value [--id ID] | kv unset <scope> key [--id ID]
  network                                             services, groups and players as the SDK sees them
  events [--follow]                                   recent network events (service/player/plugin events)
  send <player-uuid> <group:NAME|service:NAME>        send a player through the proxy
  cloud status                                        nodes (RAM), tasks, services, recent manager events
  cloud maintenance on|off                             network maintenance flag (enforced by a plugin, e.g. a maintenance module)
  cloud node list | show <id> | set <id> key=value ...   e.g. ramBudgetMb=12000 portRange=[30000,30099] address=203.0.113.7
  cloud node add <id> host=<ip|name> [user=root] [sshPort=22] [address=..] [ramBudgetMb=..] [dir=~/craftdeck-node]
                                                       a remote machine (docs/nodes.md) – prints the line for its authorized_keys
  cloud node install <id> | update <id> | reconnect <id> | reset-host-key <id> | remove <id> [--keep-agent]
  cloud group list | create <name> [key=value ...] | set <name> key=value ... | delete <name>
                                                       keys: templates=[..] jvmFlags=[..] properties={..} env={..} fallback maintenance restart={..}
  cloud task list | show <name> | create <name> key=value ... [--eula] | set <name> key=value ... | delete <name>
                                                       keys: type version memory groups=[..] templates=[..] static minServices maxServices
                                                       autostart enabled startOrder maintenance properties={..} env={..} envFiles=[..] node
                                                       restart={"mode":"always|on-crash|never","delaySeconds":5,"maxRestarts":3,"windowMinutes":10,"inMaintenance":"restart|stay-down"}
                                                       autoscale={"enabled":true,"playersPerService":20,"scaleUpAt":0.8} staticDir staticServiceId ...
  cloud task launch <name> | stop-all <name>           one more service / stop all services of a task
  cloud service list | start|stop|restart|delete <id> | copy <id> <group/name> [--include glob] [--exclude glob]
  cloud template list | create <group/name> [--from-server ID | --from-template G/N] | delete <group/name>
  cloud template ls <group/name> [path] | cat <group/name> <path> | put <group/name> <path> <local-file>
  cloud template upload <group/name> <local-file> [--path P]          file into folder P
  cloud template unzip <group/name> <file.zip> [--path P]             unpack a ZIP (zip-slip safe)
  cloud template world <group/name> <world.zip> [--name world]       world upload with level.dat/version check
  cloud template download <group/name> <out.zip> [--path P] | rm <group/name> <path> | mkdir <group/name> <path>
  cloud template modrinth <group/name> <project> [--version ID] [--mc 26.3]
  web [list] | show <server>               web pages of the servers (maps, statistics …): ports, HTTP, who may open them, addresses (docs/web.md)
  web set <server> <port> panel|password|public|off|default [--for task] [--password P]
                                           who may open a page (password: --password or stdin; --for task: all services of its task)
  web link <server|task> <port> [path]     one-time link (60 s) that logs a browser in for "panel password" pages
  mcp status | on | off                    MCP server at /mcp for AI assistants (docs/mcp.md): on/off, endpoints, tokens
  mcp permissions                          what a token can be allowed: permission ids, risk, limits, tools
  mcp token list | show <token>            <token> = name or id
  mcp token create <name> --allow PERM[=TARGET,...] [--allow ...] [--limit PERM:KEY=VALUE ...] [--perms JSON]
                   [--expires ISO] [--disabled]                   prints the token once
  mcp token set <token> [--allow ... | --perms JSON] [--name N] [--expires ISO|never] [--enable|--disable]
                                           --allow/--perms replace all permissions of the token
  mcp token regenerate <token> | delete <token>
       limits (craftdeck mcp permissions): lists with ";" between entries, numbers, true, ranges MIN..MAX, e.g.
       --allow world.gamerule=main --limit "world.gamerule:changes=keep_inventory;advance_time=false"
       --allow player.kick --limit "player.kick:protectedPlayers=Owner;Admin*" --limit player.kick:reasonRequired=true
       --allow server.command=main --commands "say *;list"   (= --limit "server.command:commands=say *;list")
  rules list | show <id> | enable|disable|run|delete <id>
  rules add --name N (--at ISO | --cron "0 4 * * *") --action '{"type":"broadcast","message":"Hi"}' [--action ...] [--enabled] [--no-catch-up]
                                           actions: command {server,command} | broadcast {message} | start|stop|restart {server}
                                                    | module {module,action,params,service?} (e.g. {"type":"module","module":"my-plugin","action":"reload"})
  audit [--limit N] [--q text]
  jobs | job <id>
  settings get | set key=value ... | password set (reads stdin) | password off | token rotate | panel-restart
  api <GET|POST|PUT|DELETE> <path> [json]   raw API access, e.g. craftdeck api GET /servers/main
  routes                                    list all API routes
  version                                   running craftdeck version (id, commit) and this CLI's version
  setup                                     first-run state (proxy, lobby, EULA) – asks interactively when needed
  setup --eula [--proxy-port P] [--lobby-memory 1G]   accept the Minecraft EULA (https://aka.ms/MinecraftEULA), create what is missing
  setup proxy [--port P]                    create the default proxy (only when there is none)
  perms status | enable | disable           network permissions (LuckPerms on every service, docs/permissions.md)
  perms storage key=value ... | password (stdin) | luckperms [version] | container [--port 5432]
  perms groups | group <g> [create|delete|set <node> [true|false]|unset <node>|parent add|remove <p>|weight <n>
                 |prefix|suffix <text> [--priority N]|meta set <k> <v>|meta unset <k>|displayname <text>]
  perms users | user <name> [group add|remove <g>|set <node> [true|false]|unset <node>|primary <g>|promote|demote <track>]
       node options: --server S --world W --duration 7d|12h|30m (temporary)
  perms who <node> | check <player> <node>  who has a node | effective value on every service
  perms tracks | track <t> [create|delete|append <g>|remove <g>|insert <g> <position>]   position 1 = the lowest group
  proxy get | set key=value ...             server list, tab list and maintenance texts (bridge settings, docs/proxy.md)
  proxy placeholders                        placeholders usable in those texts
  proxy icons                               server list icons (id, name, size, in use)
  proxy icon add <file.png> [--name N]      upload a server list icon (64x64 PNG, at most 20 KB) – prints its id
  proxy icon rename <id> <name> | rm <id>   rename or delete an icon (only when the settings do not use it)
  update status | check                     craftdeck updates: installed version, channel, available update, versions
  update apply [version]                    install + switch + restart ONLY the panel (release tag, commit or installed id)
  update rollback [version] | skip [version]   back to the previous/an installed version | do not offer a version
  update channel release|source|branch|off [--repo owner/name] [--dir PATH] [--branch NAME]
  update set key=value ...                  intervalMinutes autoInstall window=04:00-05:00 prerelease keep apiBase repoUrl
  update bridges                            bridge plugin of every service: current / outdated
  update bridge <service> now|on-restart|cancel [--warn S]   swap it (now = restart with the usual warning)
  update rolling <task> [--warn S]          replace dynamic services with an outdated bridge (empty ones first)
  backup [status]                           targets, plans (next/last run), warnings (docs/backups.md)
  backup target list | test <id> | check <id> [--read-data] | remove <id> | reset-host-key <id>
  backup target add <id> --type local|s3|smb|sftp|webdav --path P [--name N] [--opt key=value ...] [--secret key=value ...]
                    [--key K]               options/secrets per type: craftdeck api GET /backups/types (cloud drives: panel only)
  backup target set <id> [--name N] [--path P] [--opt key=value ...] [--secret key=value ...]
  backup kit <target> [--out file.json]     recovery kit (settings, credentials, key) – keep it somewhere else
  backup kit-done <target>                  mark the kit as stored safely
  backup kit import <file.json>             a target from a recovery kit (e.g. on a new installation)
  backup plan list | show <id> | remove <id> | enable|disable <id>
  backup plan add <name> --source server:ID|template:G/N|templates|craftdeck|luckperms [--source ...] --target ID [--target ...]
                    [--mode incremental|archive] [--compression gzip|zstd] [--include @worlds|PATH|GLOB ...] [--exclude GLOB ...]
                    [--cron "0 3 * * *" | --manual] [--keep last=0,hourly=0,daily=7,weekly=4,monthly=12,yearly=3] [--stop]
  backup plan set <id> [same options; --source/--target/--include/--exclude replace the lists]
  backup run <plan> [--source S ...]        back up now (only these sources of the plan)
  backup list [--source S] [--target ID] [--refresh]   backups at the targets
  backup runs [--plan ID] [--source S] [--limit N]     history of backups and restores
  backup files <target> <snapshot> [path]   one folder of an incremental backup
  backup restore <target> <snapshot> [--path P ...] [--start] [--no-safety] [--warn S] [--into SOURCE]
                                           servers are stopped, backed up first (safety backup) and started again
  backup download <target> <snapshot> [--path P] [--out FILE]
  backup safety [on|off] [--keep N] [--interval MIN] [--target ID] [--before restore,serverUpdate,pluginUpdate,pluginInstall,worldChange]
  backup seed [--server ID ...]             a first safety backup of every (or these) server(s)

Global: --json (machine readable), --actor NAME (shown in the audit log), CRAFTDECK_URL, CRAFTDECK_TOKEN, CRAFTDECK_HOME`

async function main () {
  const [g, c, ...r] = args
  switch (g) {
    case undefined: case 'help': case '-h': console.log(HELP); return
    case 'software': {
      if (c) return out(await get(P`/software/${c}/versions`), v => console.log(v.versions.join('\n')))
      return out(await get('/software'), l => table(l.map(x => ({ type: x.id, name: x.label, kind: x.kind, proxy: x.kind === 'proxy' ? '-' : x.proxied ? 'behind proxy' : 'own server', bridge: x.bridge ? 'yes' : 'no', luckperms: x.luckperms ? 'yes' : 'no', addons: x.addons?.dir || '-', source: x.source })), ['type', 'name', 'kind', 'proxy', 'bridge', 'luckperms', 'addons', 'source']))
    }
    case 'status': {
      const o = await get('/overview')
      return out(o, (o) => {
        table(o.servers.map(s => ({ id: s.id, name: s.name, state: s.running ? (s.ready ? 'running' : 'starting') : 'stopped', players: s.players ? s.players.length : '-', tps: s.tps ? s.tps[0] : '-', mspt: s.mspt ?? '-', ram: s.stats ? s.stats.rssMb + 'M' : '-', cpu: s.stats?.cpuPct ?? '-', version: s.version || '-', restart: s.pendingRestart ? 'pending' : '' })), ['id', 'name', 'state', 'players', 'tps', 'mspt', 'ram', 'cpu', 'version', 'restart'])
        const h = o.host
        console.log(`\nhost ${h.hostname}: cpu ${h.cpuPct ?? '-'}% (${h.cpuCount} cores) load ${h.load.join(' ')} ram ${Math.round((h.memory.totalMb - h.memory.availableMb) / 102.4) / 10}/${Math.round(h.memory.totalMb / 1024)}G` + (h.cpuTempC !== null ? ` temp ${h.cpuTempC}°C` : '') + (h.fanRpm ? ` fan ${h.fanRpm}rpm` : ''))
        if (o.network) console.log(`network: ${o.network.running}/${o.network.services} services running, ${o.network.players} players${o.network.maintenance ? ', MAINTENANCE' : ''}`)
      })
    }
    case 'server': return server(c, r)
    case 'priority': if (c === 'apply') return out(await post('/priority/apply')); break
    case 'file': return file(c, r)
    case 'player': {
      const [name, action, mode] = r
      need(c, 'server id'); need(name, 'player'); need(action, 'action')
      return out((await post(P`/servers/${c}/players/${name}/${action}`, { reason: flags.reason, mode })).output)
    }
    case 'whitelist': return out((await post(P`/servers/${need(c, 'server id')}/whitelist`, { enabled: r[0] === 'on' })).output)
    case 'plugin': case 'plugins': return plugin(c, r)
    case 'world': return world(c, r)
    case 'cloud': return cloudCmd(c, r)
    case 'module': case 'modules': return moduleCmd(c, r)
    case 'kv': return kvCmd(c, r)
    case 'network': return out(await get('/cloud/network'), n => {
      table(n.services.map(s => ({ service: s.name, task: s.task, groups: s.groups.join(','), state: s.state, players: s.players, maintenance: s.maintenance ? 'yes' : '' })), ['service', 'task', 'groups', 'state', 'players', 'maintenance'])
      console.log('')
      table(n.players.map(p => ({ player: p.name, uuid: p.uuid, service: p.service })), ['player', 'uuid', 'service'])
    })
    case 'events': {
      if (!flags.follow) return out(await get('/events'), l => l.forEach(e => console.log(`${new Date(e.time).toISOString().slice(11, 19)} ${e.type} ${JSON.stringify(e.data)}`)))
      const res = await fetch(BASE + '/api/v1/events?stream=1', { headers: { authorization: 'Bearer ' + token() } })
      const dec = new TextDecoder()
      for await (const chunk of res.body) process.stdout.write(dec.decode(chunk).replace(/^data: /gm, '').replace(/^event: .*\n/gm, ''))
      return
    }
    case 'send': return out(await post(P`/players/${need(c, 'player uuid')}/send`, { target: need(r[0], 'group:NAME or service:NAME') }))
    case 'rules': return rules(c, r)
    case 'audit': {
      const rows = await get('/audit', { limit: flags.limit || 30, q: flags.q })
      return out(rows, rows => table(rows.reverse().map(x => ({ time: x.ts.replace('T', ' ').slice(0, 19), source: x.source, actor: x.actor, action: x.action, target: x.target || '', ok: x.ok ? 'ok' : 'FAIL', msg: (x.message || x.details || '').slice(0, 60) })), ['time', 'source', 'actor', 'action', 'target', 'ok', 'msg']))
    }
    case 'jobs': return out(await get('/jobs'), js => table(js.map(j => ({ id: j.id, title: j.title, target: j.target, state: j.state, started: j.started })), ['id', 'title', 'target', 'state', 'started']))
    case 'job': return out(await get(P`/jobs/${need(c, 'job id')}`))
    case 'settings': {
      if (!c || c === 'get') return out(await get('/settings'))
      if (c === 'set') return out(await put('/settings', kv(r)))
      break
    }
    case 'password': {
      if (c === 'off') return out(await post('/settings/password', { enabled: false }))
      if (c === 'set') {
        const pw = flags.password || readFileSync(0, 'utf8').trim()
        return out(await post('/settings/password', { password: pw }))
      }
      break
    }
    case 'token': if (c === 'rotate') return out(await post('/settings/token')); break
    case 'panel-restart': return out(await post('/settings/restart-panel'))
    case 'api': {
      const method = need(c, 'method').toUpperCase()
      const path = need(r[0], 'path').replace(/^\/api\/v1/, '')
      const body = r[1] ? JSON.parse(r[1]) : undefined
      const res = await api(method, path, method === 'GET' ? undefined : (body || {}))
      if (res && res.id && res.state === 'running') return job(res)
      return out(res)
    }
    case 'version': {
      const cliVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
      return out({ ...(await get('/system/version')), cli: cliVersion }, v => console.log(`craftdeck ${v.id}${v.commit ? ` (${v.commit.slice(0, 7)})` : ''}${v.startupOk ? '' : ' – startup failed: ' + v.startupError} · CLI ${v.cli}`))
    }
    case 'update': case 'updates': return updateCmd(c, r)
    case 'setup': return setupCmd(c, r)
    case 'perms': case 'permissions': return permsCmd(c, r)
    case 'proxy': return proxyCmd(c, r)
    case 'mcp': return mcpCmd(c, r)
    case 'web': return webCmd(c, r)
    case 'backup': case 'backups': return backupCmd(c, r)
    case 'routes': return out(await get('/routes'), rs => rs.forEach(x => console.log(`${x.method.padEnd(6)} ${x.path.padEnd(52)} ${x.summary}`)))
  }
  die(`unknown command – craftdeck help`)
}

// ---------------------------------------------------------------- backups

function keepOpt (v) {
  const out = {}
  for (const part of String(v).split(',')) {
    const [k, n] = part.split('=')
    if (!['last', 'hourly', 'daily', 'weekly', 'monthly', 'yearly'].includes(k) || !/^\d+$/.test(n || '')) die(`--keep: e.g. daily=7,weekly=4,monthly=12 (got "${part}")`)
    out[k] = Number(n)
  }
  return out
}

function planBody (name) {
  const b = {}
  if (name !== undefined) b.name = name
  if (flags.name) b.name = flags.name
  if (flags.sources) b.sources = flags.sources
  if (flags.targets) b.targets = flags.targets
  if (flags.includes) b.include = flags.includes.filter(x => x !== '.')
  if (flags.excludes) b.exclude = flags.excludes
  if (flags.mode) b.mode = flags.mode
  if (flags.compression) b.compression = flags.compression
  if (flags.cron) b.schedule = { cron: flags.cron }
  if (flags.manual) b.schedule = null
  if (flags.keep) b.retention = keepOpt(flags.keep)
  if (flags.stop) b.consistency = 'stop'
  if (flags.save) b.consistency = 'save'
  if (flags.enabled) b.enabled = true
  if (flags.disabled) b.enabled = false
  return b
}

const fmtSize = n => n === null || n === undefined ? '' : n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.round(n / 1e3) + ' kB'

async function backupCmd (c, r) {
  switch (c) {
    case undefined: case 'status': return out(await get('/backups'), (d) => {
      console.log('Targets')
      table(d.targets.map(t => ({ id: t.id, name: t.name, type: t.type, path: t.path, kit: t.auto ? '–' : t.state.kitConfirmedAt ? 'stored' : 'NOT STORED', check: t.state.lastCheck ? (t.state.lastCheck.ok ? 'ok' : 'PROBLEM') : '' })), ['id', 'name', 'type', 'path', 'kit', 'check'])
      console.log('\nPlans')
      table(d.plans.map(p => ({ id: p.id, name: p.name, sources: p.sources.join(','), targets: p.targets.join(','), mode: p.mode, next: p.nextRun || (p.schedule ? '' : 'manual'), last: p.lastRun ? `${p.lastRun.started} ${p.lastRun.state}` : '' })), ['id', 'name', 'sources', 'targets', 'mode', 'next', 'last'])
      console.log(`\nSafety backups: ${d.safety.enabled ? 'on' : 'off'} (target ${d.safety.target}, keep ${d.safety.keepLast}, before: ${Object.entries(d.safety.on).filter(([, v]) => v).map(([k]) => k).join(', ')})`)
      if (d.queue.current) console.log(`Running: ${d.queue.current} (${d.queue.waiting} waiting)`)
      for (const w of d.warnings) console.log(`! ${w.message}`)
    })
    case 'target': case 'targets': {
      const [sub, id] = c === 'targets' ? ['list'] : r
      switch (sub) {
        case undefined: case 'list': return out((await get('/backups')).targets, ts => table(ts.map(t => ({ id: t.id, name: t.name, type: t.type, path: t.path, initialized: t.state.initialized ? 'yes' : 'no', usage: t.state.usage ? fmtSize(t.state.usage.bytes) : '' })), ['id', 'name', 'type', 'path', 'initialized', 'usage']))
        case 'add': return job(await post('/backups/targets', { id: need(id, 'target id'), name: flags.name || id, type: need(flags.type, '--type'), path: need(flags.path, '--path'), options: kv(flags.opts || []), secrets: Object.fromEntries(Object.entries(kv(flags.secrets || [])).map(([k, v]) => [k, String(v)])), key: flags.key }))
        case 'set': return job(await put(P`/backups/targets/${need(id, 'target id')}`, { ...(flags.name ? { name: flags.name } : {}), ...(flags.path ? { path: flags.path } : {}), ...(flags.opts ? { options: kv(flags.opts) } : {}), secrets: Object.fromEntries(Object.entries(kv(flags.secrets || [])).map(([k, v]) => [k, String(v)])) }))
        case 'test': return out(await post(P`/backups/targets/${need(id, 'target id')}/test`), x => console.log(`✔ ${x.message}`))
        case 'check': return job(await post(P`/backups/targets/${need(id, 'target id')}/check`, { readData: !!flags['read-data'] }))
        case 'remove': return out(await del(P`/backups/targets/${need(id, 'target id')}`), () => console.log(`✔ target ${id} removed (its backups stay where they are)`))
        case 'reset-host-key': return out(await post(P`/backups/targets/${need(id, 'target id')}/reset-host-key`))
      }
      break
    }
    case 'kit': {
      if (r[0] === 'import') {
        const f = need(r[1], 'kit file')
        if (!existsSync(f)) die(`${f} not found`)
        return job(await post('/backups/kit', JSON.parse(readFileSync(f, 'utf8'))))
      }
      const kit = await get(P`/backups/targets/${need(r[0], 'target id')}/kit`)
      if (flags.out) { writeFileSync(flags.out, JSON.stringify(kit, null, 2) + '\n', { mode: 0o600 }); console.log(`✔ recovery kit written to ${flags.out} (mode 600) – keep it somewhere else, then: craftdeck backup kit-done ${r[0]}`); return }
      return console.log(JSON.stringify(kit, null, 2))
    }
    case 'kit-done': return out(await post(P`/backups/targets/${need(r[0], 'target id')}/kit-confirmed`), () => console.log('✔ marked as stored'))
    case 'plan': case 'plans': {
      const [sub, id] = c === 'plans' ? ['list'] : r
      switch (sub) {
        case undefined: case 'list': return out((await get('/backups')).plans, ps => table(ps.map(p => ({ id: p.id, name: p.name, enabled: p.enabled ? 'yes' : 'no', sources: p.sources.join(','), targets: p.targets.join(','), mode: p.mode, schedule: p.schedule?.cron || 'manual', next: p.nextRun || '' })), ['id', 'name', 'enabled', 'sources', 'targets', 'mode', 'schedule', 'next']))
        case 'show': return out((await get('/backups')).plans.find(p => p.id === id) || die(`unknown plan ${id}`))
        case 'add': return out(await post('/backups/plans', { ...planBody(need(id, 'plan name')), ...(flags.id ? { id: flags.id } : {}) }), p => console.log(`✔ plan ${p.id} created${p.schedule ? ` (cron ${p.schedule.cron})` : ''}`))
        case 'set': return out(await put(P`/backups/plans/${need(id, 'plan id')}`, planBody()), p => console.log(`✔ plan ${p.id} saved`))
        case 'enable': case 'disable': return out(await put(P`/backups/plans/${need(id, 'plan id')}`, { enabled: sub === 'enable' }), p => console.log(`✔ plan ${p.id} ${p.enabled ? 'enabled' : 'disabled'}`))
        case 'remove': return out(await del(P`/backups/plans/${need(id, 'plan id')}`), () => console.log(`✔ plan ${id} removed (its backups stay at the targets)`))
      }
      break
    }
    case 'run': return job(await post(P`/backups/plans/${need(r[0], 'plan id')}/run`, flags.sources ? { sources: flags.sources } : {}))
    case 'list': {
      const src = flags.sources?.[0], tg = flags.targets?.[0]
      return out(await get('/backups/snapshots', { source: src, target: tg, refresh: flags.refresh ? 1 : undefined }), ss => table(ss.map(s => ({ time: s.time, target: s.target, id: s.kind === 'restic' ? s.id.slice(0, 8) : s.id, kind: s.kind + (s.safety ? ' (safety)' : ''), source: s.source || '', plan: s.plan || '', size: fmtSize(s.size) })), ['time', 'target', 'id', 'kind', 'source', 'plan', 'size']))
    }
    case 'runs': return out(await get('/backups/runs', { plan: flags.plan, source: flags.sources?.[0], limit: flags.limit }), rs => table(rs.map(x => ({ id: x.id, started: x.started, kind: x.kind, source: x.source, target: x.target, reason: x.reason, state: x.state, size: fmtSize(x.bytes_total), added: fmtSize(x.bytes_added), message: (x.message || '').slice(0, 60) })), ['id', 'started', 'kind', 'source', 'target', 'reason', 'state', 'size', 'added', 'message']))
    case 'files': return out(await get('/backups/files', { target: need(r[0], 'target'), snapshot: need(r[1], 'snapshot'), path: r[2] || '.' }), es => es.forEach(e => console.log(`${e.type === 'dir' ? 'd' : '-'} ${String(e.size ?? '').padStart(12)}  ${e.path}`)))
    case 'restore': return job(await post('/backups/restore', { target: need(r[0], 'target'), snapshot: need(r[1], 'snapshot'), paths: flags.paths || ['.'], start: !!flags.start, safety: !flags['no-safety'], warnSeconds: flags.warn !== undefined ? Number(flags.warn) : undefined, into: flags.into }))
    case 'download': {
      const q = new URLSearchParams({ target: need(r[0], 'target'), snapshot: need(r[1], 'snapshot'), ...(flags.paths ? { path: flags.paths[0] } : {}) })
      const res = await fetch(`${BASE}/api/v1/backups/download?${q}`, { headers: { authorization: 'Bearer ' + token(), 'x-craftdeck-client': 'cli', 'x-craftdeck-actor': String(flags.actor || process.env.CRAFTDECK_ACTOR || 'cli') } })
      if (!res.ok) { let m = await res.text(); try { m = JSON.parse(m).statusMessage || m } catch {} die(`${res.status} ${m}`) }
      const name = flags.out || /filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '')?.[1] || 'backup'
      writeFileSync(name, Buffer.from(await res.arrayBuffer()), { mode: 0o600 })
      return console.log(`✔ ${name}`)
    }
    case 'safety': {
      if (!r[0] && !flags.keep && !flags.interval && !flags.target && !flags.before) return out((await get('/backups')).safety)
      const b = {}
      if (r[0] === 'on' || r[0] === 'off') b.enabled = r[0] === 'on'
      if (flags.keep) b.keepLast = Number(flags.keep)
      if (flags.interval !== undefined) b.minIntervalMinutes = Number(flags.interval)
      if (flags.targets) b.target = flags.targets[0]
      if (flags.before) { const on = String(flags.before).split(',').map(x => x.trim()); b.on = Object.fromEntries(['restore', 'serverUpdate', 'pluginUpdate', 'pluginInstall', 'worldChange'].map(k => [k, on.includes(k)])) }
      return out(await put('/backups/safety', b))
    }
    case 'seed': return job(await post('/backups/safety/seed', flags.server ? { servers: [flags.server] } : {}))
  }
  die('unknown backup command – craftdeck help')
}

async function server (c, r) {
  const id = r[0]
  switch (c) {
    case 'list': return out(await get('/servers'), ss => table(ss.map(s => ({ id: s.id, name: s.name, type: s.type, role: s.role, state: s.running ? 'running' : 'stopped', port: s.port, tmux: s.tmux, autostart: s.autostart ? 'on' : 'off', dir: s.dir })), ['id', 'name', 'type', 'role', 'state', 'port', 'tmux', 'autostart', 'dir']))
    case 'info': return out(await get(P`/servers/${need(id, 'server id')}`))
    case 'start': return job(await post(P`/servers/${need(id, 'server id')}/start`))
    case 'stop': case 'restart': return job(await post(P`/servers/${need(id, 'server id')}/${c}`, flags.warn !== undefined ? { warnSeconds: Number(flags.warn) } : {}))
    case 'kill': return out(await post(P`/servers/${need(id, 'server id')}/kill`), r => console.log(`✔ ${id} force stopped (pid ${r.pid} killed)`))
    case 'cmd': { const o = await post(P`/servers/${need(id, 'server id')}/command`, { command: need(r.slice(1).join(' '), 'command') }); return out(o.output ?? '(sent to the console)') }
    case 'console': return out(await post(P`/servers/${need(id, 'server id')}/command`, { command: need(r.slice(1).join(' '), 'command'), console: true }))
    case 'logs': return out(await api('GET', P`/servers/${need(id, 'server id')}/logs/${flags.file || 'latest.log'}?tail=${flags.tail || 100}`, undefined, true))
    case 'props': { const p = await get(P`/servers/${need(id, 'server id')}/properties`); return out(r[1] ? p.values[r[1]] : p.values, v => typeof v === 'string' ? console.log(v) : Object.entries(v).forEach(([k, x]) => console.log(`${k}=${x}`))) }
    case 'set-prop': return out(await put(P`/servers/${need(id, 'server id')}/properties`, { changes: Object.fromEntries(Object.entries(kv(r.slice(1))).map(([k, v]) => [k, String(v)])) }))
    case 'jvm': {
      const s = await get(P`/servers/${need(id, 'server id')}`)
      if (!flags.xmx && !flags.xms && !flags.flags) return out(s.jvm)
      return out(await put(P`/servers/${id}/jvm`, { xms: flags.xms ?? s.jvm?.xms, xmx: flags.xmx ?? s.jvm?.xmx, flags: flags.flags !== undefined ? String(flags.flags).split(/\s+/).filter(Boolean) : s.jvm?.flags || [] }))
    }
    case 'priority': return out(await put(P`/servers/${need(id, 'server id')}/priority`, { cpus: flags.cpus, weight: flags.weight !== undefined ? Number(flags.weight) : undefined, memoryLow: flags.memlow }))
    case 'autostart': return out(await put(P`/servers/${need(id, 'server id')}/settings`, { autostart: r[1] === 'on' }))
    case 'update-check': return out(await get(P`/servers/${need(id, 'server id')}/update`))
    case 'update': return job(await post(P`/servers/${need(id, 'server id')}/update`, flags.build ? { build: Number(flags.build) } : {}))
    case 'create': return job(await post('/servers', {
      id: need(flags.id, '--id'), name: need(flags.name, '--name'), type: flags.type && !String(flags.type).includes(':') ? flags.type : undefined, mcVersion: need(flags.version, '--version'), memory: flags.memory || '2G',
      port: flags.port ? Number(flags.port) : undefined, motd: flags.motd, maxPlayers: flags['max-players'] ? Number(flags['max-players']) : undefined,
      gamemode: flags.gamemode, difficulty: flags.difficulty, seed: flags.seed, levelType: flags['level-type'] || (String(flags.type || '').includes(':') ? flags.type : undefined), viewDistance: flags['view-distance'] ? Number(flags['view-distance']) : undefined,
      registerVelocity: !flags['no-velocity'], addToTry: !!flags.try, autostart: !!flags.autostart, eula: !!flags.eula
    }))
    case 'remove': return job(await del(P`/servers/${need(id, 'server id')}`, { confirm: flags.confirm }))
    case 'register': return out(await post('/servers/register', { id: need(flags.id, '--id'), name: flags.name, type: need(flags.type, '--type paper|purpur|folia|fabric|vanilla|velocity'), role: flags.role, dir: need(flags.dir, '--dir'), tmux: flags.tmux, port: flags.port ? Number(flags.port) : undefined, velocityName: flags['velocity-name'] }))
    case 'unregister': return out(await del(P`/servers/${need(id, 'server id')}/registry`))
  }
  die('unknown server command – craftdeck help')
}

async function file (c, r) {
  const [id, path, local] = r
  switch (c) {
    case 'list': return out(await get(P`/servers/${need(id, 'server id')}/files`, { path: path || '' }), d => d.entries.forEach(e => console.log(`${e.type === 'dir' ? 'd' : '-'} ${String(e.size).padStart(10)}  ${e.path}`)))
    case 'get': return out((await get(P`/servers/${need(id, 'server id')}/file`, { path: need(path, 'path') })).content, v => process.stdout.write(v))
    case 'put': {
      const cur = await get(P`/servers/${need(id, 'server id')}/file`, { path: need(path, 'path') }).catch(() => null)
      const content = readFileSync(need(local, 'local file') === '-' ? 0 : local, 'utf8')
      return out(await put(P`/servers/${id}/file`, { path, content, expectedMtime: cur?.mtime }))
    }
  }
  die('unknown file command')
}

async function plugin (c, r) {
  const id = r[0]
  switch (c) {
    case 'list': case undefined: { const d = await get(P`/servers/${need(id ?? c, 'server id')}/plugins`); return out(d, d => table(d.plugins.map(p => ({ name: p.meta?.name || '?', version: p.meta?.version || '', file: p.file, enabled: p.enabled ? 'yes' : 'no' })), ['name', 'version', 'file', 'enabled'])) }
    case 'search': { const d = await get(P`/servers/${need(id, 'server id')}/modrinth/search`, { q: r.slice(1).join(' ') }); return out(d, d => table(d.hits.map(h => ({ project: h.slug, title: h.title, downloads: h.downloads, author: h.author })), ['project', 'title', 'downloads', 'author'])) }
    case 'install': return job(await post(P`/servers/${need(id, 'server id')}/modrinth/install`, { project: need(r[1], 'project'), version: flags.version }))
    case 'enable': case 'disable': return out(await post(P`/servers/${need(id, 'server id')}/plugins/${need(r[1], 'jar')}/${c}`))
    case 'remove': return out(await del(P`/servers/${need(id, 'server id')}/plugins/${need(r[1], 'jar')}`))
    case 'updates': return out(await get(P`/servers/${need(id, 'server id')}/plugins-updates`), us => table(us.map(u => ({ name: u.name, file: u.file, current: u.current || '', latest: u.latest || '', update: u.updateAvailable ? 'YES' : '' })), ['name', 'file', 'current', 'latest', 'update']))
    case 'update': return job(await post(P`/servers/${need(id, 'server id')}/plugins/${need(r[1], 'jar')}/update`))
    case 'upload': {
      const f = need(r[1], 'jar file')
      const fd = new FormData()
      fd.append('file', new Blob([readFileSync(f)]), basename(f))
      return out(await api('POST', P`/servers/${need(id, 'server id')}/plugins/upload`, fd))
    }
  }
  if (c && !r.length) return plugin('list', [c])
  die('unknown plugin command')
}

async function world (c, r) {
  const id = need(r[0], 'server id')
  const dim = flags.dim || 'minecraft:overworld'
  switch (c) {
    case 'info': return out(await get(P`/servers/${id}/worlds`))
    case 'gamerules': return out(await get(P`/servers/${id}/worlds/gamerules`, { dim }))
    case 'gamerule': return out((await put(P`/servers/${id}/worlds/gamerule`, { dim, rule: need(r[1], 'rule'), value: need(r[2], 'value') })).output)
    case 'border': return r[1] ? out((await put(P`/servers/${id}/worlds/border`, { dim, size: Number(r[1]) })).output) : out(await get(P`/servers/${id}/worlds/border`, { dim }))
    case 'time': return out((await post(P`/servers/${id}/worlds/time-weather`, { dim, time: need(r[1], 'time') })).output)
    case 'weather': return out((await post(P`/servers/${id}/worlds/time-weather`, { dim, weather: need(r[1], 'weather') })).output)
    case 'new': return out(await post(P`/servers/${id}/worlds/new`, { name: need(r[1], 'name'), seed: flags.seed, type: flags.type, generatorSettings: flags.generator, archiveOld: !!flags['archive-old'] }))
    case 'switch': return out(await post(P`/servers/${id}/worlds/switch`, { name: need(r[1], 'name') }))
    case 'archive': return out(await post(P`/servers/${id}/worlds/archive`, { name: need(r[1], 'name') }))
  }
  die('unknown world command')
}






function tref (ref) {
  if (!/^[a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_.-]*$/.test(ref || '')) die('template: group/name')
  return `/cloud/templates/${ref}`
}

async function rawUpload (path, file) {
  const { createReadStream, statSync } = await import('node:fs')
  if (!existsSync(file)) die(`${file} not found`)
  checkPath(path)
  let res
  try {
    res = await fetch(BASE + '/api/v1' + path, {
      method: 'PUT',
      headers: { authorization: 'Bearer ' + token(), 'x-craftdeck-client': 'cli', 'x-craftdeck-actor': String(flags.actor || process.env.CRAFTDECK_ACTOR || 'cli'), 'content-type': 'application/octet-stream', 'content-length': String(statSync(file).size) },
      body: createReadStream(file),
      duplex: 'half'
    })
  } catch (e) { die(`panel not reachable at ${BASE} (${e.cause?.code || e.message})`) }
  const text = await res.text()
  if (!res.ok) { let m = text; try { m = JSON.parse(text).statusMessage || m } catch {} die(`${res.status} ${m}`) }
  try { return JSON.parse(text) } catch { return text }
}

async function cloudCmd (c, r) {
  const [a, b, ...rest] = r
  switch (c) {
    case 'status': case undefined: return out(await get('/cloud'), o => {
      console.log(`network maintenance: ${o.maintenance ? 'ON' : 'off'}, proxy ${o.proxyRunning ? 'running' : 'stopped'}`)
      for (const n of o.nodes) console.log(`node ${n.id} (${n.address}): ${n.usage.usedMb}/${n.ramBudgetMb} MB, ${n.usage.services}/${n.maxServices} services, ports ${n.portRange.join('-')}`)
      table(o.tasks.map(t => ({ task: t.name, type: t.type + ' ' + t.version, mode: t.static ? 'static' : 'dynamic', groups: t.groups.join(','), min: t.minServices, max: t.maxServices, mem: t.memory, services: t.services.join(' ') || '-', flags: [t.maintenance ? 'maintenance' : '', t.autoscale?.enabled ? 'autoscale' : '', t.autostart ? 'autostart' : ''].filter(Boolean).join(',') })), ['task', 'type', 'mode', 'groups', 'min', 'max', 'mem', 'services', 'flags'])
      if (o.services.length) { console.log(''); table(o.services.map(s => ({ service: s.id, task: s.task, state: s.state, desired: s.desired, port: s.port, players: s.players, dynamic: s.dynamic ? 'yes' : 'no' })), ['service', 'task', 'state', 'desired', 'port', 'players', 'dynamic']) }
      if (o.events.length) { console.log(''); for (const e of o.events.slice(-8)) console.log(`${new Date(e.t).toISOString().slice(11, 19)} ${e.level === 'warn' ? '!' : ' '} ${e.msg}`) }
    })
    case 'maintenance': return out(await put('/cloud/maintenance', { enabled: need(a, 'on|off') === 'on' }))
    case 'node': switch (a) {
      case 'list': case undefined: return out(await get('/cloud/nodes'), l => table(l.map(n => ({ node: n.id, where: n.remote ? `${n.remote.serviceUser || n.remote.user}@${n.remote.host}:${n.remote.sshPort}` : 'this machine', address: n.address, state: n.remote ? (n.remote.installedAt ? n.link?.status : 'not installed') : '-', ram: `${n.usage.usedMb}/${n.ramBudgetMb} MB`, services: `${n.usage.services}/${n.maxServices}`, agent: n.link?.agentBuild || '' })), ['node', 'where', 'address', 'state', 'ram', 'services', 'agent']))
      case 'show': return out(await get(P`/cloud/nodes/${need(b, 'node id')}`))
      case 'set': return out(await put(P`/cloud/nodes/${need(b, 'node id')}`, kv(rest)))
      case 'add': return out(await post('/cloud/nodes', { id: need(b, 'node id'), ...kv(rest) }), n => {
        console.log(`node ${n.id} added (${n.remote.user}@${n.remote.host}:${n.remote.sshPort}, not installed yet)`)
        console.log(`\n1. on the node, as ${n.remote.user}:\n\n  ${n.authorize}\n\n2. craftdeck cloud node install ${n.id}`)
      })
      case 'install': return job(await post(P`/cloud/nodes/${need(b, 'node id')}/install`))
      case 'update': return job(await post(P`/cloud/nodes/${need(b, 'node id')}/update`))
      case 'reconnect': return out(await post(P`/cloud/nodes/${need(b, 'node id')}/reconnect`))
      case 'reset-host-key': return out(await post(P`/cloud/nodes/${need(b, 'node id')}/reset-host-key`))
      case 'remove': { const r = await del(P`/cloud/nodes/${need(b, 'node id')}`, { uninstall: !flags['keep-agent'] }); return r?.id ? job(r) : out(r) }
    } break
    case 'group': switch (a) {
      case 'list': case undefined: return out(await get('/cloud/groups'), l => table(l.map(g => ({ group: g.name, templates: g.templates.join(' '), fallback: g.fallback, maintenance: g.maintenance, restart: g.restart ? JSON.stringify(g.restart) : '' })), ['group', 'templates', 'fallback', 'maintenance', 'restart']))
      case 'create': return out(await post('/cloud/groups', { name: need(b, 'name'), ...kv(rest) }))
      case 'set': return out(await put(P`/cloud/groups/${need(b, 'name')}`, kv(rest)))
      case 'delete': return out(await del(P`/cloud/groups/${need(b, 'name')}`))
    } break
    case 'task': switch (a) {
      case 'list': case undefined: return out(await get('/cloud/tasks'), l => table(l.map(t => ({ task: t.name, type: t.type, version: t.version, mode: t.static ? 'static' : 'dynamic', min: t.minServices, max: t.maxServices, memory: t.memory, templates: t.templates.join(' ') })), ['task', 'type', 'version', 'mode', 'min', 'max', 'memory', 'templates']))
      case 'show': return out(await get(P`/cloud/tasks/${need(b, 'name')}`))
      case 'create': return out(await post('/cloud/tasks', { name: need(b, 'name'), ...kv(rest), eula: !!flags.eula }))
      case 'set': return out(await put(P`/cloud/tasks/${need(b, 'name')}`, kv(rest)))
      case 'delete': return out(await del(P`/cloud/tasks/${need(b, 'name')}`))
      case 'launch': return job(await post(P`/cloud/tasks/${need(b, 'name')}/launch`))
      case 'stop-all': return job(await post(P`/cloud/tasks/${need(b, 'name')}/stop-all`, { warnSeconds: flags.warn !== undefined ? Number(flags.warn) : undefined }))
    } break
    case 'service': switch (a) {
      case 'list': case undefined: return out(await get('/cloud/services'), l => table(l.map(s => ({ service: s.id, task: s.task, state: s.state, desired: s.desired, port: s.port, players: s.players, dir: s.dir })), ['service', 'task', 'state', 'desired', 'port', 'players', 'dir']))
      case 'start': case 'stop': case 'restart': case 'delete':
        return job(await post(P`/cloud/services/${need(b, 'service id')}/${a}`, { warnSeconds: flags.warn !== undefined ? Number(flags.warn) : undefined }))
      case 'copy': return job(await post(P`/cloud/services/${need(b, 'service id')}/copy-to-template`, { template: need(rest[0], 'group/name'), includes: [].concat(flags.include || []), excludes: [].concat(flags.exclude || []) }))
    } break
    case 'template': {
      const ref = b
      switch (a) {
        case 'list': case undefined: return out(await get('/cloud/templates'), l => table(l.map(t => ({ template: t.ref, files: t.files, size: (t.bytes / 1048576).toFixed(1) + 'M', world: t.hasWorld ? 'yes' : '', usedBy: t.usedBy.join(' ') })), ['template', 'files', 'size', 'world', 'usedBy']))
        case 'create': return out(await post('/cloud/templates', { template: need(ref, 'group/name'), from: flags['from-server'] ? { serverId: flags['from-server'] } : flags['from-template'] ? { template: flags['from-template'] } : undefined }))
        case 'delete': tref(ref); return out(await del(tref(ref)))
        case 'ls': return out(await get(tref(ref) + '/files', { path: rest[0] || '' }), x => x.entries.forEach(e => console.log(`${e.type === 'dir' ? 'd' : '-'} ${String(e.size).padStart(10)}  ${e.path}`)))
        case 'cat': { const f = await get(tref(ref) + '/file', { path: need(rest[0], 'path') }); return JSON_OUT ? out(f) : process.stdout.write(f.content) }
        case 'put': { const content = readFileSync(need(rest[1], 'local file'), 'utf8'); return out(await put(tref(ref) + '/file', { path: need(rest[0], 'path'), content })) }
        case 'upload': { const f = need(rest[0], 'local file'); return out(await rawUpload(tref(ref) + P`/upload?mode=file&path=${flags.path || ''}&name=${basename(f)}`, f)) }
        case 'unzip': return out(await rawUpload(tref(ref) + P`/upload?mode=extract&path=${flags.path || ''}`, need(rest[0], 'zip file')))
        case 'world': return out(await rawUpload(tref(ref) + P`/upload?mode=world&path=${flags.name || 'world'}`, need(rest[0], 'zip file')))
        case 'download': {
          const target = need(rest[0], 'output file')
          checkPath(tref(ref))
          const res = await fetch(BASE + '/api/v1' + tref(ref) + '/download' + (flags.path ? '?path=' + encodeURIComponent(flags.path) : ''), { headers: { authorization: 'Bearer ' + token() } })
          if (!res.ok) die(`${res.status} ${await res.text()}`)
          writeFileSync(target, Buffer.from(await res.arrayBuffer()))
          return console.log(`saved ${target}`)
        }
        case 'rm': return out(await post(tref(ref) + '/delete', { path: need(rest[0], 'path') }))
        case 'mkdir': return out(await post(tref(ref) + '/mkdir', { path: need(rest[0], 'path') }))
        case 'modrinth': return job(await post(tref(ref) + '/modrinth', { project: need(rest[0], 'project'), version: flags.version, mcVersion: flags.mc }))
      }
      break
    }
  }
  die('unknown cloud command – craftdeck help')
}

function scopeOf () {
  const sc = String(flags.scope || 'network')
  const [scope, ...rest] = sc.split(':')
  if (!['network', 'group', 'task', 'service'].includes(scope)) die('--scope network|group:NAME|task:NAME|service:ID')
  return { scope, scopeId: rest.join(':') }
}

async function moduleCmd (c, r) {
  const [id, ...rest] = r
  switch (c) {
    case 'list': case undefined: return out(await get('/modules'), l => table(l.map(m => ({ module: m.id, name: m.name, settings: m.fields, actions: m.actions.join(' '), services: m.services.join(' '), online: m.online.join(' ') })), ['module', 'name', 'settings', 'actions', 'services', 'online']))
    case 'show': return out(await get(P`/modules/${need(id, 'module id')}`), m => {
      for (const sec of m.descriptor.schema.sections) {
        console.log(`[${sec.label.en || sec.id}]`)
        for (const f of sec.fields) console.log(`  ${f.key} (${f.type}) default ${JSON.stringify(f.default)} – ${f.label.en || ''}`)
      }
      if (m.descriptor.actions.length) console.log('actions: ' + m.descriptor.actions.map(a => a.id).join(', '))
      for (const [scope, vals] of Object.entries(m.values)) console.log(`values ${scope}: ${JSON.stringify(vals)}`)
    })
    case 'providers': {
      const mid = need(id, 'module id')
      if (!rest.length) return out(await get(P`/modules/${mid}`), m => { console.log('providers: ' + (m.providers.join(' ') || '-')); if (m.refused.length) console.log('refused:   ' + m.refused.join(' ')) })
      return out(await put(P`/modules/${mid}/providers`, { providers: rest }))
    }
    case 'forget': return out(await del(P`/modules/${need(id, 'module id')}`, { settings: !!flags.settings }))
    case 'status': return out(await get(P`/modules/${need(id, 'module id')}/status`), st => {
      for (const [svc, s] of Object.entries(st)) {
        console.log(`== ${svc}`)
        for (const [k, v] of Object.entries(s.values || {})) console.log(`  ${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`)
        for (const t of s.tables || []) { console.log(`  -- ${t.title}`); for (const row of t.rows.slice(0, 30)) console.log('    ' + row.join(' | ')) }
      }
    })
    case 'get': {
      const { scope, scopeId } = scopeOf()
      const m = await get(P`/modules/${need(id, 'module id')}`)
      return out(m.values[scope === 'network' ? 'network' : `${scope}:${scopeId}`] || {})
    }
    case 'set': return out(await put(P`/modules/${need(id, 'module id')}/settings`, { ...scopeOf(), values: kv(rest) }))
    case 'unset': return out(await put(P`/modules/${need(id, 'module id')}/settings`, { ...scopeOf(), values: Object.fromEntries(rest.map(k => [k, null])) }))
    case 'action': {
      const [action, ...params] = rest
      const res = await post(P`/modules/${need(id, 'module id')}/actions/${need(action, 'action')}`, { params: kv(params), service: flags.service })
      return out(res, l => l.forEach(x => console.log(`${x.ok ? 'OK  ' : 'FAIL'} ${x.service}: ${x.message}`)))
    }
  }
  die('unknown module command – craftdeck help')
}

async function kvCmd (c, r) {
  const scope = need(r[0], 'scope (network|group|task|service)')
  switch (c) {
    case 'get': return out(await get(P`/kv/${scope}`, { id: flags.id }))
    case 'set': { const v = kv(r.slice(1)); const [k] = Object.keys(v); return out(await put(P`/kv/${scope}`, { id: flags.id, key: k, value: v[k] })) }
    case 'unset': return out(await put(P`/kv/${scope}`, { id: flags.id, key: need(r[1], 'key'), value: null }))
  }
  die('kv get|set|unset')
}


function printUpdateStatus (s) {
  const i = s.installed
  console.log(`installed  ${i.id}${i.commit ? ` (${i.commit.slice(0, 7)})` : ''}${s.managed ? '' : '  – not installed with a versions folder, updates disabled'}`)
  console.log(`channel    ${s.config.channel}${s.config.channel === 'source' ? ` ${s.config.sourceDir} @ ${s.config.branch}` : s.config.channel === 'branch' ? ` ${s.config.repo || '(repo of the build)'} @ ${s.config.branch}` : s.config.channel === 'release' ? ` ${s.config.repo || '(repo of the build)'}` : ''}`)
  console.log(`checked    ${s.checkedAt || 'never'}${s.config.intervalMinutes ? ` (every ${s.config.intervalMinutes} min)` : ''}${s.config.autoInstall ? `, auto-install ${s.config.window}` : ''}`)
  if (s.error) console.log(`error      ${s.error}`)
  if (s.available) {
    const a = s.available
    console.log(`\nUPDATE AVAILABLE: ${a.id}${a.tag ? ` (${a.tag})` : ''}${a.diverged ? '  (history diverged)' : ''}`)
    for (const cm of (a.commits || []).slice(0, 20)) console.log(`  ${cm.short} ${cm.subject}`)
    if (a.notes) console.log(a.notes.split('\n').slice(0, 20).map(l => '  ' + l).join('\n'))
    console.log('  -> craftdeck update apply   (or: update skip)')
  } else console.log(`\nno update available${s.skipped ? ` (skipped: ${s.skipped})` : ''}`)
  if (s.lastResult) console.log(`last update ${s.lastResult.from} -> ${s.lastResult.to}: ${s.lastResult.ok ? 'ok' : `FAILED (${s.lastResult.error})${s.lastResult.rolledBack ? ', rolled back' : ''}`} ${s.lastResult.at}`)
  if (s.versions.length) { console.log(''); table(s.versions.map(v => ({ version: v.id, commit: (v.commit || '').slice(0, 7), built: v.builtAt.slice(0, 16), state: [v.current && 'current', v.running && 'running', v.id === s.previous && 'previous', v.failed && 'FAILED health check'].filter(Boolean).join(', ') })), ['version', 'commit', 'built', 'state']) }
  const old = s.bridges.filter(b => b.state !== 'current')
  if (old.length) console.log(`\nbridge not current on: ${old.map(b => `${b.service} (${b.state})`).join(', ')}  -> craftdeck update bridges`)
}

/** Follows an update job and then the panel restart, prints the result. */
async function followUpdate (j) {
  const s = await job(j)
  const res = s?.result
  if (!res?.restarting) return
  console.log(`  waiting for the panel to come back as ${res.to} …`)
  for (let i = 0; i < 90; i++) {
    await new Promise(r => setTimeout(r, 2000))
    try {
      const v = await api('GET', '/system/version', undefined, false, true)
      if (v.id === res.to && v.startupOk) { console.log(`✔ craftdeck ${v.id} is running`); return }
      if (v.id === res.from && i > 5) {
        const st = await get('/updates')
        if (st.lastResult?.to === res.to && !st.lastResult.ok) die(`update to ${res.to} failed (${st.lastResult.error}) – rolled back to ${res.from}`)
      }
    } catch {}
  }
  die('the panel did not report the new version within 3 minutes – check: craftdeck update status, journalctl --user -u craftdeck')
}

async function updateCmd (c, r) {
  switch (c) {
    case 'status': case undefined: return out(await get('/updates'), printUpdateStatus)
    case 'check': return out(await post('/updates/check'), printUpdateStatus)
    case 'apply': return followUpdate(await post('/updates/apply', r[0] ? { version: r[0] } : {}))
    case 'rollback': return followUpdate(await post('/updates/rollback', r[0] ? { version: r[0] } : {}))
    case 'skip': return out(await post('/updates/skip', r[0] ? { version: r[0] } : {}))
    case 'channel': {
      const b = { channel: need(r[0], 'release|source|branch|off') }
      if (flags.repo !== undefined) b.repo = flags.repo === true ? '' : flags.repo
      if (flags.dir !== undefined) b.sourceDir = flags.dir === true ? '' : resolvePath(flags.dir)
      if (flags.branch !== undefined) b.branch = flags.branch
      return out(await put('/updates/settings', b))
    }
    case 'set': return out(await put('/updates/settings', kv(r)))
    case 'bridges': return out(await get('/updates/bridges'), l => table(l.map(b => ({ service: b.service, type: b.type, task: b.task || '', running: b.running ? 'yes' : 'no', players: b.players, jar: b.jar || '-', bridge: b.state + (b.onRestart ? ' (swap on restart)' : '') })), ['service', 'type', 'task', 'running', 'players', 'jar', 'bridge']))
    case 'bridge': {
      const mode = need(r[1], 'now|on-restart|cancel')
      const res = await post(P`/updates/bridges/${need(r[0], 'service id')}`, { mode, warnSeconds: flags.warn !== undefined ? Number(flags.warn) : undefined })
      return mode === 'now' ? job(res) : out(res)
    }
    case 'rolling': return job(await post(P`/updates/rolling/${need(r[0], 'task')}`, flags.warn !== undefined ? { warnSeconds: Number(flags.warn) } : {}))
    default: die('craftdeck update status|check|apply|rollback|skip|channel|set|bridges|bridge|rolling')
  }
}

// ---------------------------------------------------------------- setup

async function ask (question, def = '') {
  const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout })
  const a = (await rl.question(`${question}${def ? ` [${def}]` : ''}: `)).trim()
  rl.close()
  return a || def
}

function printSetup (st) {
  console.log(`setup      ${st.done ? 'done' : 'not finished'}${st.eulaAccepted ? ' (EULA accepted)' : ''}`)
  console.log(`proxy      ${st.proxy ? `${st.proxy.id} port ${st.proxy.port} ${st.proxy.running ? 'running' : 'stopped'}` : st.bootstrapping ? 'being created …' : 'none'}`)
  console.log(`lobby      ${st.lobby ? `group ${st.lobby.group}, task ${st.lobby.task || '-'}, ${st.lobby.running} running` : 'none'}`)
  if (st.bootstrapError) console.log(`error      ${st.bootstrapError}`)
  if (st.proxy) console.log(`connect    ${st.proxy.addresses.join('  ')}`)
}

async function setupCmd (c, r) {
  if (c === 'proxy') return job(await post('/setup/proxy', flags.port ? { port: Number(flags.port) } : {}))
  const st = await get('/setup')
  let eula = !!flags.eula
  if (!eula && (st.done || !process.stdin.isTTY || JSON_OUT)) return out(st, printSetup)
  if (!eula) {
    printSetup(st)
    console.log('\nMinecraft servers need the Minecraft EULA: https://aka.ms/MinecraftEULA')
    eula = /^y(es)?$/i.test(await ask('Do you accept it? (yes/no)', 'no'))
    if (!eula) die('not accepted – nothing changed')
    if (!flags['proxy-port']) flags['proxy-port'] = await ask('Proxy port', String(st.proxy?.port || st.suggestedPort))
    if (!flags['lobby-memory']) flags['lobby-memory'] = await ask('Lobby memory (e.g. 1G)', '1G')
  }
  const res = await job(await post('/setup', { eula: true, proxyPort: flags['proxy-port'] ? Number(flags['proxy-port']) : undefined, lobbyMemory: flags['lobby-memory'] }))
  if (!JSON_OUT && res?.result?.addresses?.length) console.log(`\nPlayers connect to: ${res.result.addresses.join('  ')}`)
}

// ---------------------------------------------------------------- permissions

function nodeOpts () {
  const contexts = {}
  if (flags.server) contexts.server = flags.server
  if (flags.world) contexts.world = flags.world
  const o = { contexts }
  if (flags.duration) {
    const m = /^(\d+)([smhdw])$/.exec(String(flags.duration))
    if (!m) die('--duration like 30m, 12h, 7d, 2w')
    o.duration = Number(m[1]) * { s: 1, m: 60, h: 3600, d: 86400, w: 604800 }[m[2]]
  }
  return o
}
const pval = v => v === undefined ? true : !/^(false|0|no)$/i.test(v)

async function permsCmd (c, r) {
  const apply = async b => out(await post('/permissions/apply', b), x => console.log(x.message || 'ok'))
  switch (c) {
    case 'status': case undefined: return out(await get('/permissions'), s => {
      console.log(`permissions ${s.enabled ? 'ON' : 'off'} · LuckPerms ${s.luckperms.paper?.version || '(newest on first use)'} · storage ${s.storage.type} ${s.storage.address}/${s.storage.database} as ${s.storage.username} (password file ${s.storage.credentialsExists ? 'ok' : 'MISSING'}) · messaging ${s.messaging} · proxy ${s.proxy || '-'}`)
      table(s.services.map(x => ({ service: x.service, context: x.context, jar: x.jar || '-', current: x.current ? 'yes' : 'no', env: x.envSourced ? 'yes' : 'NO', live: x.luckperms ? `${x.luckperms.version} server=${x.luckperms.server}` : '-' })), ['service', 'context', 'jar', 'current', 'env', 'live'])
    })
    case 'enable': case 'disable': return out(await put('/permissions/settings', { enabled: c === 'enable' }), () => console.log(`permissions ${c}d – applied on the next start of each service`))
    case 'storage': {
      const kvs = kv(r)
      return out(await put('/permissions/settings', { storage: kvs }))
    }
    case 'password': return out(await put('/permissions/settings', { password: flags.password || readFileSync(0, 'utf8').trim() }), () => console.log('password stored (mode 600)'))
    case 'luckperms': return out(await post('/permissions/luckperms', r[0] ? { version: r[0] } : {}), s => console.log(`LuckPerms ${s.luckperms.paper?.version} – installed on the next start of each service`))
    case 'container': return job(await post('/permissions/container', flags.port ? { port: Number(flags.port) } : {}))
    case 'groups': return out(await get('/permissions/overview'), o => table(o.groups.map(g => ({ group: g.name, weight: g.weight, prefix: g.prefix, parents: g.parents.join(','), nodes: g.nodes })), ['group', 'weight', 'prefix', 'parents', 'nodes']))
    case 'group': {
      const [g, a, x, y] = r
      need(g, 'group')
      switch (a) {
        case undefined: case 'info': return out(await get(P`/permissions/groups/${g}`), d => { console.log(`${d.name} weight ${d.weight}${d.displayName ? ' (' + d.displayName + ')' : ''}`); table(d.nodes.map(n => ({ type: n.type, node: n.key, value: n.value, contexts: JSON.stringify(n.contexts), expiry: n.expiry ? new Date(n.expiry * 1000).toISOString() : '' })), ['type', 'node', 'value', 'contexts', 'expiry']) })
        case 'create': case 'delete': return apply({ op: `group.${a}`, group: g })
        case 'set': return apply({ op: 'group.node.set', group: g, node: need(x, 'node'), value: pval(y), ...nodeOpts() })
        case 'unset': return apply({ op: 'group.node.unset', group: g, node: need(x, 'node'), ...nodeOpts() })
        case 'parent': return apply({ op: `group.parent.${need(x, 'add|remove')}`, group: g, parent: need(y, 'parent group'), ...nodeOpts() })
        case 'weight': return apply({ op: 'group.weight', group: g, weight: Number(need(x, 'weight')) })
        case 'prefix': case 'suffix': return apply({ op: `group.${a}`, group: g, value: x || '', priority: Number(flags.priority || 100), ...nodeOpts() })
        case 'displayname': return apply({ op: 'group.displayname', group: g, value: x || '' })
        case 'meta': return apply({ op: `group.meta.${need(x, 'set|unset')}`, group: g, key: need(y, 'key'), value: r[4] || '', ...nodeOpts() })
        default: die('perms group <g> [info|create|delete|set|unset|parent|weight|prefix|suffix|displayname|meta]')
      }
      break
    }
    case 'users': return out(await get('/permissions/users'), l => table(l.map(u => ({ player: u.name, uuid: u.uuid, groups: u.groups.join(', ') })), ['player', 'uuid', 'groups']))
    case 'user': {
      const [u, a, x, y] = r
      need(u, 'player')
      switch (a) {
        case undefined: case 'info': return out(await get(P`/permissions/users/${u}`), d => { console.log(`${d.name} (${d.uuid}) primary group ${d.primaryGroup}`); table(d.nodes.map(n => ({ type: n.type, node: n.key, value: n.value, contexts: JSON.stringify(n.contexts), expiry: n.expiry ? new Date(n.expiry * 1000).toISOString() : '' })), ['type', 'node', 'value', 'contexts', 'expiry']) })
        case 'group': return apply({ op: `user.group.${need(x, 'add|remove')}`, user: u, group: need(y, 'group'), ...nodeOpts() })
        case 'set': return apply({ op: 'user.node.set', user: u, node: need(x, 'node'), value: pval(y), ...nodeOpts() })
        case 'unset': return apply({ op: 'user.node.unset', user: u, node: need(x, 'node'), ...nodeOpts() })
        case 'primary': return apply({ op: 'user.primary', user: u, group: need(x, 'group') })
        case 'promote': case 'demote': return apply({ op: `user.${a}`, user: u, track: need(x, 'track'), ...nodeOpts() })
        default: die('perms user <name> [info|group add|remove|set|unset|primary|promote|demote]')
      }
      break
    }
    case 'who': return out(await get('/permissions/who', { node: need(r[0], 'node') }), l => table(l.map(h => ({ type: h.type, name: h.name, value: h.value, contexts: JSON.stringify(h.contexts || {}), how: h.inherited ? 'inherited' : 'direct' })), ['type', 'name', 'value', 'contexts', 'how']))
    case 'check': return out(await get('/permissions/check', { user: need(r[0], 'player'), node: need(r[1], 'node') }), l => table(l.map(x => ({ service: x.service, context: x.server || '', result: x.ok ? x.result : 'error: ' + x.message })), ['service', 'context', 'result']))
    case 'tracks': return out(await get('/permissions/overview'), o => table(o.tracks.map(t => ({ track: t.name, groups: t.groups.join(' > ') })), ['track', 'groups']))
    case 'track': {
      const [t, a, x, y] = r
      need(t, 'track')
      if (['create', 'delete'].includes(a)) return apply({ op: `track.${a}`, track: t })
      if (['append', 'remove'].includes(a)) return apply({ op: `track.${a}`, track: t, group: need(x, 'group') })
      if (a === 'insert') { // put a group at a position (1 = lowest), a group already in the track is moved
        if (!/^[1-9]\d{0,4}$/.test(String(y ?? ''))) die('perms track <t> insert <g> <position>   position: 1 = the lowest group of the track')
        return apply({ op: 'track.insert', track: t, group: need(x, 'group'), position: Number(y) })
      }
      die('perms track <t> create|delete|append <g>|remove <g>|insert <g> <position>')
      break
    }
    default: die('craftdeck perms status|enable|disable|storage|password|luckperms|container|groups|group|users|user|who|check|tracks|track')
  }
}

// ---------------------------------------------------------------- proxy

async function proxyCmd (c, r) {
  switch (c) {
    case 'get': case undefined: return out(await get('/modules/bridge'), m => {
      const v = { ...(m.values?.network || {}) }
      for (const sec of m.descriptor.schema.sections) {
        if (!['maintenance', 'motd', 'tablist', 'hub'].includes(sec.id)) continue
        console.log(`[${sec.label.en || sec.id}]`)
        for (const f of sec.fields) console.log(`  ${f.key} = ${JSON.stringify(f.key in v ? v[f.key] : f.default)}${f.key in v ? '' : '  (default)'}`)
      }
    })
    case 'set': return out(await put('/modules/bridge/settings', { scope: 'network', scopeId: '', values: kv(r) }), () => console.log('saved – the proxy applies it now'))
    case 'placeholders': return out(await get('/proxy/placeholders'), p => { console.log('built-in: ' + p.builtin.map(x => `{${x}}`).join(' ')); for (const [k, v] of Object.entries(p.network)) console.log(`{${k}} = ${v}`) })
    case 'icons': return out(await get('/proxy/icons'), l => table(l.map(i => ({ id: i.id, name: i.name, size: `${(i.bytes / 1024).toFixed(1)} KB`, used: i.used ? 'yes' : 'no', uploaded: i.created.slice(0, 16).replace('T', ' ') })), ['id', 'name', 'size', 'used', 'uploaded']))
    case 'icon': {
      const [sub, arg] = r
      if (sub === 'add' && arg) return out(await rawUpload(`/proxy/icons?${new URLSearchParams({ name: String(flags.name || basename(arg)) })}`, arg), x => console.log(`${x.existed ? 'already there' : 'uploaded'}: ${x.id} (${x.name}) – use it in motd.icons, e.g. craftdeck proxy set 'motd.icons=[{"icon":"${x.id}"}]'`))
      const id = () => (/^[0-9a-f]{32}$/.test(arg) ? arg : die(`not an icon id: ${arg} – the ids are listed by craftdeck proxy icons`))
      if (sub === 'rename' && arg && r[2]) return out(await put(P`/proxy/icons/${id()}`, { name: r.slice(2).join(' ') }), () => console.log('renamed'))
      if ((sub === 'rm' || sub === 'delete') && arg) return out(await del(P`/proxy/icons/${id()}`), () => console.log('deleted'))
      return die('craftdeck proxy icon add <64x64.png> [--name N] | rename <id> <name> | rm <id>')
    }
    default: die('craftdeck proxy get|set key=value ...|placeholders|icons|icon add|rename|rm')
  }
}

/**
 * --allow PERM[=targets] (repeatable), --limit PERM:KEY=VALUE (repeatable; the panel checks and converts the value),
 * --commands "a;b" (server.command) and --paths "a;b" (files.read) as before – or everything as --perms JSON.
 */
function mcpPermissions () {
  if (flags.perms) { try { return JSON.parse(flags.perms) } catch (e) { die(`--perms: ${e.message}`) } }
  if (!flags.allows) { if (flags.limits) die('--limit needs the permission in --allow too'); return undefined }
  const perms = {}
  for (const a of flags.allows) {
    if (a === true) die('--allow needs a permission (craftdeck mcp permissions)')
    const i = a.indexOf('=')
    const id = i < 0 ? a : a.slice(0, i)
    perms[id] = i > 0 ? { targets: a.slice(i + 1).split(',').map(x => x.trim()).filter(Boolean) } : {}
  }
  const limit = (id, key, value) => {
    if (!perms[id]) die(`--limit ${id}:${key}: ${id} is not in --allow`)
    ;(perms[id].limits ||= {})[key] = value
  }
  for (const l of flags.limits || []) {
    const m = l === true ? null : /^([\w.]+):(\w+)=([\s\S]*)$/.exec(l)
    if (!m) die('--limit PERM:KEY=VALUE, e.g. --limit "world.gamerule:changes=keep_inventory;advance_time=false"')
    limit(m[1], m[2], m[3])
  }
  if (flags.commands) limit('server.command', 'commands', flags.commands)
  if (flags.paths) limit('files.read', 'paths', flags.paths)
  return perms
}

/** "perm=targets{key:value,...}" for tables. */
function grantText (p, g) {
  const lim = Object.entries(g.limits || {}).map(([k, v]) => `${k}:${Array.isArray(v) ? v.join(';') : typeof v === 'object' ? `${v.min ?? ''}..${v.max ?? ''}` : v}`)
  return p + (g.targets ? `=${g.targets.join(',')}` : '') + (lim.length ? `{${lim.join(' ')}}` : '')
}

function printSecret (t, endpoints) {
  const url = (endpoints || []).find(u => !u.includes('127.0.0.1')) || (endpoints || [])[0] || `${BASE}/mcp`
  if (JSON_OUT) return console.log(JSON.stringify(t, null, 2))
  console.log(`token for "${t.name}" (shown only once):\n\n  ${t.secret}\n`)
  console.log(`${t.tools.length} tools: ${t.tools.join(', ')}\n`)
  console.log(`Claude Code:\n  claude mcp add --transport http craftdeck ${url} --header "Authorization: Bearer ${t.secret}"`)
}

// ---------------------------------------------------------------- web pages

function webBase (d) {
  if (d.publicUrl) return d.publicUrl
  let host = '127.0.0.1'
  try { host = new URL(BASE).hostname } catch {}
  return `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${d.port}`
}

function webRows (d, v) {
  const base = webBase(d)
  return v.ports.map(p => ({ server: v.server, port: p.port, http: p.http ? 'yes' : 'no', access: p.auth + (p.auth === 'password' && !p.hasPassword ? ' (no password!)' : ''), from: p.from, url: `${base}${v.path}${p.port}/` }))
}

async function webCmd (c, r) {
  switch (c) {
    case undefined: case 'list': return out(await get('/webs'), d => {
      console.log(`web port ${d.port}: ${d.enabled ? (d.listening.length ? `listening on ${d.listening.join(', ')}` : 'not open (port in use?)') : 'off'}${d.publicUrl ? ` · public address ${d.publicUrl}` : ''}`)
      const rows = d.servers.flatMap(v => webRows(d, v))
      if (rows.length) table(rows, ['server', 'port', 'http', 'access', 'from', 'url'])
      else console.log('no server listens on a web port right now')
      for (const v of d.servers.filter(x => !x.known)) console.log(`${v.server}: ports unknown (node not connected or its agent needs an update)`)
    })
    case 'show': {
      const d = await get(P`/servers/${need(r[0], 'server id')}/web`)
      return out(d, d => {
        if (!d.known) return console.log('ports unknown: the node is not connected or its agent needs an update')
        if (!d.running) console.log(`${d.server} is not running`)
        if (d.ports.length) table(webRows(d, d), ['port', 'http', 'access', 'from', 'url'])
        else if (d.running) console.log('no other port than the game/RCON port')
        if (d.taskPath) console.log(`task address (first running service of ${d.task}): ${webBase(d)}${d.taskPath}<port>/`)
        for (const x of d.saved) console.log(`saved for port ${x.port} (not open now): ${x.auth}${x.from === 'task' ? ' (task)' : ''}`)
      })
    }
    case 'set': {
      const [id, port, auth] = r
      need(id, 'server id'); need(port, 'port')
      if (!['panel', 'password', 'public', 'off', 'default'].includes(auth)) die('access: panel|password|public|off|default')
      const b = { auth, for: flags.for === 'task' ? 'task' : 'server' }
      if (auth === 'password') b.password = typeof flags.password === 'string' ? flags.password : (process.stdin.isTTY ? '' : readFileSync(0, 'utf8').trim())
      const v = await put(P`/servers/${id}/web/${port}`, b)
      return out(v, v => { const p = v.ports.find(x => String(x.port) === String(port)); console.log(`port ${port} of ${id}: ${p ? p.auth : auth}${p && !p.http ? ' (no HTTP answer right now)' : ''}`) })
    }
    case 'link': {
      const [target, port, path = ''] = r
      need(target, 'server or task'); need(port, 'port')
      const d = await get('/webs')
      const v = await post('/web/ticket', { to: `/${target}/${port}/${String(path).replace(/^\/+/, '')}` })
      return out(v, v => console.log(webBase(d) + v.url))
    }
  }
  die('web list | show <server> | set <server> <port> panel|password|public|off|default [--for task] | link <server> <port>')
}

async function mcpCmd (c, r) {
  const info = () => get('/mcp')
  const find = async (ref) => {
    const d = await info()
    return d.tokens.find(x => x.id === ref || x.name.toLowerCase() === String(ref).toLowerCase()) || die(`unknown MCP token: ${ref}`)
  }
  const tokenRow = x => ({ name: x.name, id: x.id, state: x.expired ? 'expired' : x.enabled ? 'enabled' : 'disabled', expires: x.expires || 'never', 'last used': x.lastUsed ? `${x.lastUsed} ${x.lastIp || ''}` : '-', permissions: Object.entries(x.permissions).map(([p, g]) => grantText(p, g)).join(' ') || '-' })
  switch (c) {
    case 'status': case undefined: return out(await info(), d => {
      console.log(`MCP server: ${d.enabled ? 'on' : 'off'}`)
      for (const u of d.endpoints) console.log(`  ${u}`)
      console.log('')
      if (d.tokens.length) table(d.tokens.map(tokenRow), ['name', 'id', 'state', 'expires', 'last used', 'permissions'])
      else console.log('no tokens – craftdeck mcp token create <name> --allow ...')
    })
    case 'on': case 'off': return out(await put('/mcp', { enabled: c === 'on' }), v => console.log(`MCP server ${v.enabled ? 'on' : 'off'}`))
    case 'permissions': return out((await info()).catalog.permissions, ps => table(ps.map(p => ({ permission: p.id, risk: p.risk, targets: p.scope || '', limits: (p.limits || []).map(l => `${l.key}(${l.type}${l.required ? ',required' : ''})`).join(' '), tools: p.tools.map(x => x.name).join(' ') })), ['permission', 'risk', 'targets', 'limits', 'tools']))
    case 'token': {
      const [sub, ref] = r
      switch (sub) {
        case 'list': case undefined: return out((await info()).tokens, ts => table(ts.map(tokenRow), ['name', 'id', 'state', 'expires', 'last used', 'permissions']))
        case 'show': return out(await find(need(ref, 'token name or id')))
        case 'create': {
          const t = await post('/mcp/tokens', { name: need(ref, 'name'), permissions: mcpPermissions() || {}, expires: flags.expires, enabled: !flags.disabled })
          return printSecret(t, (await info()).endpoints)
        }
        case 'set': {
          const t = await find(need(ref, 'token name or id'))
          const b = {}
          const perms = mcpPermissions()
          if (perms) b.permissions = perms
          if (flags.name) b.name = flags.name
          if (flags.expires) b.expires = flags.expires === 'never' ? null : flags.expires
          if (flags.enable) b.enabled = true
          if (flags.disable) b.enabled = false
          if (!Object.keys(b).length) die('nothing to change: --allow/--perms, --name, --expires, --enable, --disable')
          return out(await put(P`/mcp/tokens/${t.id}`, b), x => table([tokenRow(x)], ['name', 'id', 'state', 'expires', 'last used', 'permissions']))
        }
        case 'regenerate': { const t = await find(need(ref, 'token name or id')); return printSecret(await post(P`/mcp/tokens/${t.id}/regenerate`), (await info()).endpoints) }
        case 'delete': { const t = await find(need(ref, 'token name or id')); return out(await del(P`/mcp/tokens/${t.id}`), () => console.log(`deleted ${t.name}`)) }
      }
      die('craftdeck mcp token list|show|create|set|regenerate|delete')
    }
  }
  die('craftdeck mcp status|on|off|permissions|token ...')
}

async function rules (c, r) {
  switch (c) {
    case 'list': case undefined: return out(await get('/automation'), d => table(d.rules.map(x => ({ id: x.id, name: x.name, enabled: x.enabled ? 'yes' : 'no', trigger: x.trigger.type === 'at' ? x.trigger.at : x.trigger.type === 'cron' ? 'cron ' + x.trigger.cron : `(${x.trigger.type} – unsupported)`, next: x.lastRun && x.trigger.type !== 'cron' ? '(done)' : x.nextRun || '-', last: x.lastRun || '-', missed: x.missed || '' })), ['id', 'name', 'enabled', 'trigger', 'next', 'last', 'missed']))
    case 'show': return out((await get('/automation')).rules.find(x => String(x.id) === r[0]) || die('unknown rule'))
    case 'enable': case 'disable': return out(await post(P`/automation/${need(r[0], 'rule id')}/${c}`))
    case 'run': return job(await post(P`/automation/${need(r[0], 'rule id')}/run`))
    case 'delete': return out(await del(P`/automation/${need(r[0], 'rule id')}`))
    case 'add': {
      const trigger = flags.at ? { type: 'at', at: new Date(flags.at).toISOString() } : flags.cron ? { type: 'cron', cron: flags.cron } : die('--at or --cron required')
      const actions = (flags.actions || []).map(a => JSON.parse(a))
      return out(await post('/automation', { name: need(flags.name, '--name'), enabled: !!flags.enabled, catchUp: !flags['no-catch-up'], trigger, actions }))
    }
  }
  die('unknown rules command')
}

main().catch(e => die(e.message))
