# MCP server

craftdeck has a built-in **MCP server** (Model Context Protocol) at `/mcp`. AI assistants and tools that speak MCP
(Claude Code, Claude Desktop, IDEs, your own bots) connect to it with a **token** and can then look at the network
and act on it – but only with the tools that token was given. Every tool is its own permission, and most of them
can be limited further to certain servers, tasks, modules, commands or files.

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
(it can do more than its name suggests, or reach credentials).

| Permission | Tools | Can be limited to |
|---|---|---|
| `overview.read` | `get_overview` | servers (only those are listed) |
| `players.read` | `list_players` | – |
| `cloud.read` | `get_cloud` | – |
| `audit.read` | `read_audit_log` | – |
| `server.start` | `start_server` | servers |
| `server.stop` | `stop_server` | servers |
| `server.restart` | `restart_server` | servers |
| `server.logs` | `list_log_files`, `read_server_log` | servers |
| `server.command` ⚠ | `run_command` | servers **and command patterns (required)** |
| `network.broadcast` | `broadcast_message` | – |
| `player.lists.read` | `get_player_lists` (whitelist, ops, bans) | servers |
| `player.whitelist.add` | `whitelist_add` | servers |
| `player.whitelist.remove` | `whitelist_remove` | servers |
| `server.whitelist.on` / `server.whitelist.off` | `enable_whitelist` / `disable_whitelist` | servers |
| `player.kick`, `player.ban`, `player.pardon`, `player.deop`, `player.gamemode` | `kick_player`, `ban_player`, `pardon_player`, `deop_player`, `set_gamemode` | servers |
| `player.op` ⚠ | `op_player` | servers |
| `player.send` | `send_player` | destinations (`group:lobby`, `service:*`) |
| `cloud.launch` | `launch_service` | tasks |
| `cloud.scale` | `set_task_scaling` (min/max services) | tasks |
| `cloud.maintenance.on` / `cloud.maintenance.off` | `enable_maintenance` / `disable_maintenance` | `network`, `group:NAME`, `task:NAME` |
| `world.read` | `get_worlds`, `get_gamerules` | servers |
| `world.gamerule` | `set_gamerule` | servers |
| `world.time_weather` | `set_time_weather` | servers |
| `module.read` | `list_modules`, `get_module` | module ids |
| `module.action` | `run_module_action` | `module/action` or a module id |
| `module.settings` ⚠ | `set_module_settings` | module ids |
| `automation.read` | `list_automation_rules` | – |
| `automation.run` ⚠ | `run_automation_rule` | rule ids or names |
| `automation.toggle` | `set_automation_rule_enabled` | rule ids or names |
| `lp.read` | `get_permission_groups`, `get_player_permissions` | – |
| `lp.user.group.add` ⚠ | `add_player_to_group` | LuckPerms groups |
| `lp.user.group.remove` | `remove_player_from_group` | LuckPerms groups |
| `files.read` ⚠ | `list_files`, `read_file` | servers **and path patterns** |

Every token also gets `get_my_permissions` (what it may do, and the server ids it may use right now), and tokens that
can start or stop something get `get_job` (only for jobs they started themselves).

`craftdeck mcp permissions` prints the same list from the running version.

### Limits

A limit is a list of targets; an empty list means *all*. `*` and `?` work as wildcards.

- **Servers:** a server or service id (`main`), a glob (`lobby-*`), `task:NAME` (all services of a task, also the
  ones that start later) or `group:NAME`. So "whitelist add only on the lobby services" is `player.whitelist.add`
  limited to `task:Lobby`.
- **Tasks, modules, LuckPerms groups, rules:** their names (rules also by id). `module.action` takes
  `module/action` (`shop/reload`, `shop/*`) or a module id for all of its actions.
- **Maintenance:** `network`, `group:NAME`, `task:NAME`.
- **Destinations** of `send_player`: `group:NAME` or `service:NAME`.
- **Console commands** (`server.command`, required): every command must match one pattern as a whole, without the
  leading `/`. `*` matches any text: `say *`, `list`, `whitelist add *`. `whitelist add *` does **not** allow
  `whitelist remove …`, `minecraft:whitelist …` or `execute … run …`. A single `*` allows every command – a console
  command can do everything an operator can, so prefer the dedicated tools above.
- **Paths** (`files.read`): a file or a folder (everything below it), `*` inside one name, `**` for any number of
  folders: `server.properties`, `plugins/LuckPerms`, `config/*.yml`. Empty = all files. A symlink counts as what it
  points to: both the given path and the real one must be allowed. Secret files
  (`forwarding.secret`, `*.env`, `.craftdeck/`) are never readable, and values of keys that look like credentials
  (`password`, `secret`, `token`, `api-key`, `private-key` …) are replaced with `********` – but plugin configs may
  hold credentials under other names, so limit the paths.

### Examples

| Token | Permissions |
|---|---|
| A whitelist bot | `player.whitelist.add` → `task:Main`; `player.lists.read` → `task:Main` |
| A moderation assistant | `players.read`, `server.logs`, `player.kick`, `player.ban`, `player.pardon` |
| An ops assistant | `overview.read`, `cloud.read`, `server.start`/`stop`/`restart` → `lobby-*`, `cloud.launch` → `Lobby` |
| Announcements | `network.broadcast`; `server.command` → `main` with `say *` |
| Config help (read only) | `files.read` → `main` with `server.properties`, `plugins/LuckPerms`, `config/*.yml` |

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
craftdeck mcp token set whitelist-bot --expires 2027-01-01T00:00:00Z
craftdeck mcp token set whitelist-bot --disable
craftdeck mcp token regenerate whitelist-bot
craftdeck mcp status
```

`--allow` and `--perms '{"player.kick":{"targets":["main"]}}'` replace all permissions of a token on `set`.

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
  rules you mean. `lp.user.group.add` without a limit can hand out your admin groups.

## Protocol

- JSON-RPC 2.0 over `POST /mcp`; `initialize`, `ping`, `tools/list`, `tools/call` (plus empty `resources/list` and
  `prompts/list`). Notifications are answered with `202`. `GET` and `DELETE` answer `405`: no server-sent stream,
  no sessions.
- Protocol versions `2025-11-25`, `2025-06-18`, `2025-03-26` and `2024-11-05`.
- Tools carry annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`). Results are JSON text; refused calls
  and API errors come back as tool errors (`isError: true`) with the reason.
- Long actions (start/stop/restart, launches, rule runs) wait up to 45 s; a job that is still running is returned
  with its id for `get_job`.
