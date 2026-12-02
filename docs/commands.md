# In-game admin command `/cloud`

Everything the panel and the CLI can do with the cloud also works in the game: start services, move players, run
console commands, maintenance, and more. The command lives in the Velocity bridge, so it works on **every server of
the network** and in the **proxy console** (type it without the slash).

```
/cloud start Lobby 2          two more lobby services – "lobby-3 is online – [click to join]"
/cloud send all lobby-2       everyone to lobby-2
/cloud send here group:lobby  everyone on my server to the emptiest lobby
/cloud find Alex              where is Alex – [send] [join]
/cloud stop lobby-2           asks for /cloud confirm when players are on it
/cloud exec cloud task show Lobby
```

Name and aliases come from the bridge settings (Panel → Proxy or Modules → bridge, section **Admin command**):
`command.name` (default `cloud`) and `command.aliases` (default `craftdeck`, `cd`). A name that another plugin
already owns is skipped (with a warning in the proxy log) – choose another one there.

Output is English and uses one style: a prefix (`command.prefix`), hover texts with details, and click actions. Clicks
**never run dangerous actions**: `[join]`, `[details]` and `[list]` run, while `[stop]`, `[restart]`, `[send]` and
`[confirm]` only put the command into the chat line for you to check and send.

Tab completion works everywhere (tasks, groups, services, players of the whole network, templates). It answers from
the proxy's memory, so it never waits for the panel.

## Sub commands

| Command | Permission (`craftdeck.command.cloud.…`) | What it does |
|---|---|---|
| `help` (or just `/cloud`) | – | the sub commands **you** may use |
| `list [group\|task]`, `services …` | `list` | services: state, players/max, RAM, node, uptime; hover = details, click = join; `[stop]` `[restart]` |
| `service <name>` | `service` | details: state, player list, TPS/MSPT (Paper bridge), RAM, port, task, templates, uptime |
| `tasks` | `tasks` | tasks with running services and min/max |
| `task <name>` | `task` | details of a task and its services |
| `task <name> set min\|max <n>`, `task <name> enable\|disable` | `task` | change the minimum/maximum, switch the task on/off |
| `groups` | `groups` | groups (fallback, maintenance, services, players) |
| `start <task> [count]` | `start` | start 1–10 new services, one after the other (task maximum and RAM budget are checked); each one is reported when it is online |
| `stop <service> [--no-restart] [--warn <s>]` | `stop` | stop a service (see below) |
| `restart <service> [--warn <s>]` | `restart` | restart; a dynamic service is replaced by a fresh one from the templates |
| `confirm` | – | confirm the last action that asked for it |
| `send <who> <target>` | `send` | move players (see below) |
| `connect <service\|group:NAME>` | `connect` | go there yourself |
| `find <player>` | `find` | where is a player (service, proxy, since when); `[send]` `[join]` |
| `players [service]` | `players` | who is where; click a name = `/cloud send <name> ` |
| `cmd <service> <command…>` | `cmd` | console command on a service: Paper through RCON **with output** (shortened), Velocity through its console |
| `copy <service> [group/template]` | `copy` | copy a service into a template (default: the first template of its task) – asks for confirmation |
| `maintenance` | `maintenance` | state: network, groups, tasks, bypass list |
| `maintenance on\|off [group:NAME\|task:NAME]` | `maintenance` | switch maintenance (the [proxy features](proxy.md#maintenance)); players who are online stay |
| `maintenance bypass add\|remove\|list [player]` | `maintenance` | the bypass list (`maintenance.bypass-players`) |
| `notify [on\|off]` | `notify` | live messages about services (below) |
| `exec <CLI arguments…>` | `exec` | the craftdeck CLI for everything else (below) |

Every sub command also needs the base permission `craftdeck.command.cloud`. Players without it do not even see the
command; they don't see sub commands they lack the permission for (also not in `help` and the tab completion). The
proxy console may use everything. All permissions: [permissions.md](permissions.md#permissions-of-the-core).

### Stop, restart and confirmation

- If players are on the service, `stop`/`restart` first ask: *"Stop lobby-2 – 3 players are on it …. Type
  /cloud confirm within 30 s"* (`command.confirm-seconds`). Then the usual stop warning runs (the service's
  `stopWarningSeconds`, or `--warn <seconds>`), like in the panel; players are moved to a fallback service.
- **Dynamic services** are deleted when they stop. If the task would drop below its `minServices`, a fresh service
  starts (the restart policy of the cloud) – the answer says so. `--no-restart` keeps it down: it lowers the task's
  `minServices` by one first (and says so). **Static services** stay stopped until they are started again.
- `restart` of a dynamic service replaces it with a fresh one from the templates (it may get the same name again).

### Moving players

`who`: a player name, `all` (everyone on this proxy), `here` (everyone on your server), `service:NAME` or
`group:NAME` (everyone on that service/group). `target`: a service name, `service:NAME` or `group:NAME` (the service
of the group with the fewest players – the same load balancing as the fallback). Connection guards still apply
(maintenance of a service, gates of other plugins): those players are not moved and the answer shows why.

### Notifications

Players with `craftdeck.command.cloud.notify` get live messages like in CloudNet: *lobby-3 is starting*, *lobby-3 is
online [join]*, *lobby-3 stopped*, *lobby-3 crashed (restarting)*. Each player switches them with `/cloud notify
off|on` (kept in the bridge's data folder); `command.notify = false` switches them off for the network.

### exec – the CLI in the game

`/cloud exec <arguments>` runs the [craftdeck CLI](cli.md) on the panel machine with these arguments – as an
argument list, **without a shell**, with a time limit (`command.exec-timeout-seconds`, default 60 s); its output
comes back shortened and without colours. The player is the actor in the audit log. Example:
`/cloud exec rules list`, `/cloud exec module list`, `/cloud exec perms user Alex group add mod`.

Not available through exec (use the panel or the CLI on the machine), because these reveal or change secrets, decide
what runs on the machine, or change the program:

| Refused | Why |
|---|---|
| `password`, `token`, `settings`, `panel-restart` | panel password, API token, bind addresses/allowlist; a restart would end the command |
| `mcp` | MCP server and its tokens ([mcp.md](mcp.md)) |
| `api` | raw API access would bypass this list |
| `setup` | first-run setup (EULA, interactive) |
| `file`, `server props`, `server set-prop` | server files hold secrets (RCON password in `server.properties`) |
| `server jvm`, `server create`, `server register`/`unregister`/`remove` | JVM flags and folders decide what runs on the machine; removing a server |
| `cloud task/group create\|set` with `jvmFlags`, `env`, `envFiles`, `staticDir`, `staticServiceId`, `node`; `cloud node …` | the same: JVM flags, environment, folders, the machine a task runs on |
| `plugin install`/`upload`, `cloud template modrinth` | new plugin code runs on the machine |
| `cloud template put/upload/unzip/world/download`, `plugin upload`, `proxy icon add` | read or write files of the panel machine |
| `perms password`/`storage`/`container` | database credentials |
| `update` (except `status`, `check`, `bridges`) | installing or rolling back the program |
| `kv` | raw storage of modules |
| `backup` (except `status`, `list`, `runs`, `run`, `plans`, `targets`, `files`) | restores, downloads (files of the panel machine), recovery kits (keys), targets and plans ([backups.md](backups.md)) |
| the flags `--actor`, `--password` | the actor is always the player; no secrets in chat |

The check parses the arguments exactly like the CLI (flags with values, aliases like `updates`), and it is a list of
what is **allowed** – a new CLI command is refused until it is added there (`panel/server/utils/ingame.ts`).

## How it works (security)

1. The proxy checks the player's permission (LuckPerms on the proxy, see [permissions.md](permissions.md)).
2. It sends the action with its **service token** to `POST /api/v1/sdk/admin` – always with the actor
   (`{kind: "player", name}` or `{kind: "console"}`). The panel accepts this **only from proxy services**; a token of a
   Paper service is refused (403), and so is a request without an actor (400).
3. The panel allows only a fixed list of API routes there (reading the cloud, task min/max/enabled/maintenance, launch,
   start/stop/restart, console command, copy into a template, maintenance and its bypass list) and only the listed
   fields; it runs them through the normal API (same checks and jobs). Everything else goes through `exec` and its
   allowlist.
4. Every changing action is in the **audit log** with source `ingame`, actor `player:<name>` (or `console`), target and
   result: `ingame.command` (the typed command), the normal entry of the action (e.g. `service.stop` when its job is
   done), `ingame.send`, `ingame.exec`.
5. Nothing blocks the proxy: node requests run on their own threads, the tab completion answers from memory.

Who has `craftdeck.command.cloud.exec` (or `cmd`) can do a lot in the network – give these only to admins you trust
like a panel user.
