# MCP server

craftdeck has a built-in **MCP server** (Model Context Protocol) at `/mcp`. AI assistants and tools that speak MCP
(Claude Code, Claude Desktop, IDEs, your own bots) connect to it with a **token** and can then look at the network
and act on it – but only with the tools that token was given. Every tool is its own permission, most of them can be
limited to certain servers, tasks, modules … and by limits on what each call does – e.g. *only the gamerule
`keep_inventory`*, *only the module setting `motd.*`*, *never kick the owners*, *only temporary VIP groups*,
*only `say …` commands*.

It is **off** by default. Switch it on in the panel (**MCP**) or with `craftdeck mcp on`.

## Tokens and permissions

Create one token per assistant or tool and give it only what it needs. A token has

- a **name** (shown in the audit log as `mcp:<name>`),
- **permissions** – nothing is allowed that is not granted,
- optionally an **expiry**, and it can be **disabled** at any time.

Only the sha256 hash of a token is stored; the token itself (`cdm_…`) is shown once when it is created or when you
create a new secret for it. Changing the permissions of a token applies to its next request.

### Permissions

Each permission enables one or a few tools. The panel shows the risk of each one: *read*, *change* or *high risk*
(it can do more than its name suggests, or reach credentials). Most permissions can be narrowed in two ways:

- **targets** – which servers, tasks, modules, rules, LuckPerms groups … (an empty list = all), and
- **limits** – what a single call may do with its arguments: *which* gamerule with *which* value, which players,
  which game modes, how long, how far, … A limit that is not set does not restrict.

| Permission | Tools | Targets | Limits |
|---|---|---|---|
| `overview.read` | `get_overview` | servers (only those are listed) | – |
| `players.read` | `list_players` | – | – |
| `cloud.read` | `get_cloud` | – | – |
| `audit.read` | `read_audit_log` | – | – |
| `server.start` | `start_server` | servers | – |
| `server.stop`, `server.restart` | `stop_server`, `restart_server` | servers | `minWarnSeconds`, `onlyWhenEmpty` |
| `server.logs` | `list_log_files`, `read_server_log` | servers | `files`, `maxLines` |
| `server.command` ⚠ | `run_command` | servers | `commands` (**required**) |
| `network.broadcast` | `broadcast_message` | – | `messages`, `maxLength` |
| `plugins.read` | `list_plugins` | servers | – |
| `player.lists.read` | `get_player_lists` (whitelist, ops, bans) | servers | – |
| `player.whitelist.add`, `player.whitelist.remove` | `whitelist_add`, `whitelist_remove` | servers | `players`, `protectedPlayers` |
| `server.whitelist.on` / `server.whitelist.off` | `enable_whitelist` / `disable_whitelist` | servers | – |
| `player.kick`, `player.ban` | `kick_player`, `ban_player` | servers | `players`, `protectedPlayers`, `reasonRequired` |
| `player.pardon`, `player.deop`, `player.op` ⚠ | `pardon_player`, `deop_player`, `op_player` | servers | `players`, `protectedPlayers` |
| `player.gamemode` | `set_gamemode` | servers | `modes`, `players`, `protectedPlayers` |
| `player.send` | `send_player` | destinations (`group:lobby`, `service:*`) | `players`, `protectedPlayers` |
| `player.message` | `message_player` (private message) | servers | `players`, `protectedPlayers`, `maxLength` |
| `cloud.launch` | `launch_service` | tasks | – |
| `cloud.scale` | `set_task_scaling` | tasks | `minServices`, `maxServices` (ranges) |
| `cloud.maintenance.on` / `cloud.maintenance.off` | `enable_maintenance` / `disable_maintenance` | `network`, `group:NAME`, `task:NAME` | – |
| `world.read` | `get_worlds`, `get_gamerules`, `get_world_border` | servers | – |
| `world.gamerule` | `set_gamerule` | servers | `changes`, `dimensions` |
| `world.time` | `set_time` | servers | `times`, `dimensions` |
| `world.weather` | `set_weather` | servers | `weathers`, `dimensions` |
| `world.border` | `set_world_border` | servers | `maxSize`, `minSize`, `dimensions` |
| `module.read` | `list_modules`, `get_module` | module ids | – |
| `module.action` | `run_module_action` | `module/action` or a module id | `params`, `services` |
| `module.settings` ⚠ | `set_module_settings` | module ids | `keys`, `scopes` |
| `automation.read` | `list_automation_rules` | – | – |
| `automation.run` ⚠ | `run_automation_rule` | rule ids or names | – |
| `automation.toggle` | `set_automation_rule_enabled` | rule ids or names | – |
| `backups.read` | `list_backups`, `list_backup_runs` | – | – |
| `backups.run` | `run_backup` | plan ids or names | – |
| `lp.read` | `get_permission_groups`, `get_player_permissions` | – | – |
| `lp.user.group.add` ⚠ | `add_player_to_group` | LuckPerms groups | `contexts`, `maxDurationSeconds`, `players`, `protectedPlayers` |
| `lp.user.group.remove` | `remove_player_from_group` | LuckPerms groups | `contexts`, `players`, `protectedPlayers` |
| `lp.user.node.set` ⚠ | `set_player_permission` | – | `nodes` (**required**), `values`, `contexts`, `maxDurationSeconds`, `players`, `protectedPlayers` |
| `lp.user.node.unset` | `unset_player_permission` | – | `nodes`, `contexts`, `players`, `protectedPlayers` |
| `files.read` ⚠ | `list_files`, `read_file` | servers | `paths` |

Every token also gets `get_my_permissions` (what it may do, its limits, and the server ids it may use right now), and
tokens that can start or stop something get `get_job` (only for jobs they started themselves).

`craftdeck mcp permissions` prints the same list from the running version.

### Targets

A list of names; `*` and `?` work as wildcards.

- **Servers:** a server or service id (`main`), a glob (`lobby-*`), `task:NAME` (all services of a task, also the
  ones that start later) or `group:NAME`. So "whitelist add only on the lobby services" is `player.whitelist.add`
  limited to `task:Lobby`.
- **Tasks, modules, LuckPerms groups, rules, backup plans:** their names (rules also by id, plans by id). `module.action` takes
  `module/action` (`shop/reload`, `shop/*`) or a module id for all of its actions.
- **Maintenance:** `network`, `group:NAME`, `task:NAME`.
- **Destinations** of `send_player`: `group:NAME` or `service:NAME`.

### Limits

| Limit | Kind | Meaning |
|---|---|---|
| `changes` | patterns | gamerules: `rule` = this rule with any value, `rule=value` = only that value (`keep_inventory`, `advance_time=false`, `random_tick_speed=?`) |
| `dimensions` | patterns | only these dimensions (`minecraft:overworld`, …) |
| `times` / `weathers` | names | only these times (`day`, `noon`, ticks) / this weather (`clear`, `rain`, `thunder`) |
| `maxSize` / `minSize` | number | world border diameter at most / at least … blocks |
| `players` | patterns | only these players (`Guest*`) |
| `protectedPlayers` | patterns | never these players, even if they match `players` – owners, admins |
| `reasonRequired` | yes/no | kick/ban only with a reason |
| `modes` | names | only these game modes |
| `minWarnSeconds` | number | stop/restart with at least this warning for online players (shorter is refused; without a value in the call this one is used) |
| `onlyWhenEmpty` | yes/no | stop/restart only while nobody is online |
| `minServices` / `maxServices` | range | the new value must lie in `min..max` |
| `keys` | patterns | module settings: `key` = any value, `key=value` = only that value, `module/key[=value]` = only in that module; every key of a change must match (see below) |
| `scopes` | patterns | module settings only on these scopes: `network`, `group` (every group), `group:lobby`, `task:Lobby`, `service:lobby-*` |
| `params` / `services` | patterns | module actions: every parameter must match (`amount=?`, `reason`); only on these services (the call must name one) |
| `contexts` | patterns | LuckPerms server contexts; `global` = without one |
| `maxDurationSeconds` | number | LuckPerms: only temporary, at most this long (permanent is refused) |
| `nodes` / `values` | patterns / names | LuckPerms nodes the token may set (`essentials.fly`, `essentials.home*`); only `true` or `false` |
| `messages` / `maxLength` | patterns / number | broadcast: only messages like `[Event] *`; at most this many characters |
| `files` / `maxLines` | patterns / number | logs: only these files (`latest.log`); at most this many lines per call |
| `commands` | patterns | console commands, **required** – see below |
| `paths` | path patterns | files – see below |

Patterns match the whole value, case does not matter, `*` is any text and `?` one character.

- **Console commands** (`commands`): every command must match one pattern as a whole, without the leading `/`:
  `say *`, `list`, `whitelist add *`. `whitelist add *` does **not** allow `whitelist remove …`,
  `minecraft:whitelist …` or `execute … run …`. A single `*` allows every command – a console command can do
  everything an operator can, so prefer the dedicated tools and their limits.
- **Paths** (`paths`): a file or a folder (everything below it), `*` inside one name, `**` for any number of
  folders: `server.properties`, `plugins/LuckPerms`, `config/*.yml`. Empty = all files. A symlink counts as what it
  points to: the file is opened once and both the given path and the path of the opened file must be allowed.
  Secret files (`forwarding.secret`, `*.env`, `.craftdeck/`) are never readable, and values of keys that look like
  credentials (`password`, `secret`, `token`, `api-key`, `private-key` …) are replaced with `********` – but plugin
  configs may hold credentials under other names, so limit the paths.
- A refusal names the limit and what is allowed, e.g. `"advance_time=true" is not allowed – only these gamerules:
  keep_inventory | advance_time=false`, so an assistant can correct itself.

### Module settings

Plugins that use the craftdeck SDK declare their settings (keys, types, ranges, choices); the panel shows them under
**Modules**, and a token with `module.settings` can change them – for the whole network, a group, a task or one
service (the more specific scope wins: service > task > group > network). `null` removes a value at a scope, so the
next one applies again. The module's schema still checks every value (types, minimum/maximum, choices), and the
change is pushed live to the services. In `keys`, the key and the value of a pattern are matched separately; the
value `null` matches only a reset (never the text "null"), `*` matches every value and resets.

**In the panel you tick it:** the token editor shows, for *Read modules*, *Run module actions* and *Change module
settings*, the same list as the Modules page – every module with its sections and settings (or actions) – and you tick
what the token may use; a module's box ticks all of it, the first box everything (also modules that register later).
Below the list you tick where it may change settings (the whole network, every group or single groups, tasks,
services) or on which services it may run actions. There is nothing to type. Rules a token got through the API or the
CLI that the list cannot show (patterns such as `prices.*` or `maintenance.enabled=false`) are kept and listed under
the boxes, each with a button to remove it. A list with nothing ticked cannot be saved.

Through the API and the CLI the same is written as limits:

| Token may … | Targets | `keys` | `scopes` |
|---|---|---|---|
| change the server list texts of the proxy | `bridge` | `motd.*` | `network` |
| only end the maintenance of a plugin | `my-plugin` | `maintenance.enabled=false` | |
| set prices in the shop and the MOTD of the lobby | `shop`, `bridge` | `shop/prices.*`, `bridge/motd.*` | `network`, `task:Lobby` |
| only reset settings of one service | | `*=null` | `service:lobby-1` |

`get_module` shows the settings with their types and the values stored per scope; with `service` also what that
service gets. In the panel the token editor suggests the setting keys of the modules the network knows.

### Examples

| Token | Permissions |
|---|---|
| A whitelist bot | `player.whitelist.add` → `task:Main`; `player.lists.read` → `task:Main` |
| Keep inventory, nothing else | `world.gamerule` → `main`, `changes`: `keep_inventory`, `dimensions`: `minecraft:overworld` |
| A moderation assistant | `players.read`, `server.logs` (`maxLines` 500), `player.kick`/`player.ban` (`protectedPlayers`: `Owner; Admin*`, `reasonRequired`), `player.pardon` |
| A VIP shop bot | `lp.user.group.add` → `vip` with `maxDurationSeconds` 2592000 (30 days); `lp.user.node.set` with `nodes`: `essentials.fly`, `contexts`: `lobby` |
| An ops assistant | `overview.read`, `cloud.read`, `server.restart` → `lobby-*` with `onlyWhenEmpty`, `cloud.scale` → `Lobby` with `maxServices` `1..4` |
| Announcements | `network.broadcast` with `messages`: `[Event] *`, `maxLength` 120 |
| Shop helper | `module.settings` → `shop` with `keys`: `prices.*`; `module.action` → `shop/reward` with `params`: `amount=?`, `services`: `lobby-*` |
| Config help (read only) | `files.read` → `main` with `paths`: `server.properties`, `plugins/LuckPerms`, `config/*.yml` |

### Updating from 0.6

Tokens keep exactly what they could do: the update moves the command and path patterns of 0.6 into the limits and
splits `world.time_weather` into `world.time` and `world.weather` (with the same targets); `set_time_weather` became
`set_time` and `set_weather`. The API still takes the 0.6 form (`commands`/`paths` next to `targets`,
`world.time_weather`) and converts it; it answers with the new form (`limits`). After a rollback to 0.6 the tokens
have **no** permissions (they keep working only for `get_my_permissions`) instead of misreading the new limits;
going back to 0.7 restores them – unless they were changed in 0.6, then what 0.6 stored counts.

## Connecting a client

Endpoint: `http://<panel address>:<port>/mcp` (the panel lists them under **MCP**). Transport: **Streamable HTTP**
(stateless, JSON responses), header `Authorization: Bearer <token>`.

```sh
# Claude Code
claude mcp add --transport http craftdeck http://192.168.1.10:8420/mcp --header "Authorization: Bearer cdm_…"
```

```json
{
  "mcpServers": {
    "craftdeck": {
      "type": "http",
      "url": "http://192.168.1.10:8420/mcp",
      "headers": { "Authorization": "Bearer cdm_…" }
    }
  }
}
```

The MCP endpoint follows the network rules of the panel: the client's address must be in the IP allowlist and it
must use a known host name or address (Settings → Access). It is meant for your LAN or VPN, like the panel.

## CLI

```sh
craftdeck mcp on
craftdeck mcp token create whitelist-bot --allow player.whitelist.add=task:Main --allow player.lists.read=task:Main
craftdeck mcp token create announcer --allow network.broadcast --allow server.command=main --commands "say *;list"
craftdeck mcp token create config-reader --allow files.read=main --paths "server.properties;plugins/LuckPerms"
craftdeck mcp token create inventory --allow world.gamerule=main --limit "world.gamerule:changes=keep_inventory" \
  --limit "world.gamerule:dimensions=minecraft:overworld"
craftdeck mcp token create mod --allow player.kick --limit "player.kick:protectedPlayers=Owner;Admin*" \
  --limit player.kick:reasonRequired=true --allow server.restart=lobby-* --limit server.restart:onlyWhenEmpty=true
craftdeck mcp token create vip-shop --allow lp.user.group.add=vip --limit lp.user.group.add:maxDurationSeconds=2592000
craftdeck mcp token set whitelist-bot --expires 2027-01-01T00:00:00Z
craftdeck mcp token set whitelist-bot --disable
craftdeck mcp token regenerate whitelist-bot
craftdeck mcp status
```

`--limit PERM:KEY=VALUE` (repeatable) sets a limit of a permission given with `--allow`: lists with `;` between the
entries, numbers, `true`, ranges as `MIN..MAX`. `--commands` and `--paths` are short for the limits of
`server.command` and `files.read`. `--allow` and `--perms '{"player.kick":{"targets":["main"],"limits":{"reasonRequired":true}}}'`
replace all permissions of a token on `set`.

## Security

- MCP tokens only work on `/mcp`; the admin API (`/api/v1`) and the SDK endpoints refuse them, and the API token
  and browser sessions do not work on `/mcp`. MCP tokens cannot be managed through MCP or the in-game
  `/cloud exec`.
- A tool the token may not use is not listed and cannot be called. A refused call (tool or limit) is written to the
  audit log as `mcp.denied`.
- Every change goes through the normal HTTP API (the same validation and background jobs as the panel and the
  CLI) and is recorded in the audit log with source `mcp` and actor `mcp:<token name>`. The token list shows when
  and from which address each token was last used.
- Not available through MCP, on purpose: writing files, plugins and mods, JVM flags, templates, tasks and groups
  beyond min/max services and maintenance, panel settings, tokens and updates – they decide what code runs on the
  machine.
- `automation.run` runs an existing rule with all of its actions, whatever else the token may do; limit it to the
  rules you mean. `lp.user.group.add` without targets can hand out your admin groups, `lp.user.node.set` with the
  node pattern `*` can hand out every permission.
- Limits fail closed: a required limit that is missing, or stored permissions that cannot be read, allow nothing.

## Protocol

- JSON-RPC 2.0 over `POST /mcp`; `initialize`, `ping`, `tools/list`, `tools/call` (plus empty `resources/list` and
  `prompts/list`). Notifications are answered with `202`. `GET` and `DELETE` answer `405`: no server-sent stream,
  no sessions.
- Protocol versions `2025-11-25`, `2025-06-18`, `2025-03-26` and `2024-11-05`.
- Tools carry annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`). Results are JSON text; refused calls
  and API errors come back as tool errors (`isError: true`) with the reason.
- Long actions (start/stop/restart, launches, rule runs) wait up to 45 s; a job that is still running is returned
  with its id for `get_job`.
