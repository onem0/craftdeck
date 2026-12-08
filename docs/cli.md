# CLI

`craftdeck` talks to the panel's local HTTP API (default `http://127.0.0.1:8420`) with the token from
`~/.craftdeck/api-token`. Everything the web panel can do is available here, which also makes it easy to automate
(cron jobs, scripts, assistants with shell access).

- `--json` prints machine-readable output.
- `--actor NAME` (or `CRAFTDECK_ACTOR`) is written to the audit log, e.g. `--actor backup-script`.
- `CRAFTDECK_URL`, `CRAFTDECK_TOKEN`, `CRAFTDECK_HOME` override the defaults (with `CRAFTDECK_HOME` the CLI reads the
  port and token of that node).
- Long actions (start/stop/restart, launches, updates, installs, template copies) run as background jobs; the CLI
  follows the job and prints its log. Stopping or restarting a service with players online announces it and waits
  (`--warn 0` skips that).
- `key=value` arguments are parsed as JSON when they look like JSON (`minServices=2`, `static=true`,
  `'groups=["lobby"]'`, `'restart={"mode":"always"}'`), otherwise as strings.

```text
craftdeck – manage the Minecraft network (panel CLI, talks to http://127.0.0.1:8420)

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

Global: --json (machine readable), --actor NAME (shown in the audit log), CRAFTDECK_URL, CRAFTDECK_TOKEN, CRAFTDECK_HOME
```

In the game, `/cloud exec <arguments>` runs this CLI for admins (with an allowlist) – see [commands.md](commands.md).

## Examples

```sh
# overview
craftdeck status
craftdeck cloud status
craftdeck network

# a dynamic task with autoscaling
craftdeck cloud group create lobby fallback=true
craftdeck cloud template create lobby/default --from-server mylobby
craftdeck cloud task create Lobby type=paper version=26.3 memory=1G 'groups=["lobby"]' 'templates=["lobby/default"]' \
  minServices=1 maxServices=4 'autoscale={"enabled":true,"playersPerService":25}' --eula
craftdeck cloud task launch Lobby                       # one more service right now
craftdeck cloud service restart lobby-2                 # dynamic: replaced by a fresh one

# restart policies
craftdeck cloud group set lobby 'restart={"mode":"always","delaySeconds":3}'
craftdeck cloud task set Main 'restart={"mode":"on-crash","maxRestarts":3,"windowMinutes":10}'

# plugin settings and actions (modules)
craftdeck module list
craftdeck module show bridge
craftdeck module set bridge 'hub.commands=["hub","lobby"]'
craftdeck module set my-plugin max-players=50 --scope task:Lobby
craftdeck module unset my-plugin max-players --scope task:Lobby
craftdeck module action my-plugin reload --service lobby-1

# players
craftdeck send <player-uuid> group:main

# updates of craftdeck itself (docs/updates.md)
craftdeck update status
craftdeck update apply
craftdeck update bridges

# automation: a weekly restart and a module action at a fixed time
craftdeck rules add --name "Weekly restart" --cron "0 5 * * 1" --action '{"type":"restart","server":"main"}' --enabled
craftdeck rules add --name "Open the event" --at 2030-06-01T18:00:00Z --action '{"type":"module","module":"my-plugin","action":"open"}'
```
