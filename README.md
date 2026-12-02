<div align="center">

# craftdeck

**A small, self-hosted Minecraft cloud – nodes, templates, tasks and services for Paper, Purpur, Folia, Fabric,
vanilla and Velocity – with a web panel, a CLI, a network API and a plugin SDK.**

Static and dynamic services · restart policies · autoscaling · fallback groups · plugin settings in the panel · any
systemd Linux (x86_64 / ARM64)

</div>

![Dashboard](docs/screenshots/dashboard.png)

## What it is

craftdeck runs your Minecraft network the way CloudNet does, without the cluster: **tasks** describe services
(type, version, memory, templates, min/max count), the **node** starts them from **templates**, keeps them running
according to their **restart policy**, scales dynamic tasks with the player count, and registers them at the proxy.
Existing servers are adopted in place as static services – nothing has to be moved.

It is deliberately **bare metal**: craftdeck has no lobby, gate, permission or minigame logic. Everything like that
is a plugin of your own that talks to the cloud through the [SDK](docs/sdk.md) – and the panel renders the plugin's
settings, actions and status from the schema the plugin declares, per network, group, task or service, with live
reload.

| Core (this repository) | Your plugins (not part of craftdeck) |
|---|---|
| node, templates, groups, tasks, static + dynamic services | lobbies, countdowns, NPCs, minigames |
| restart policies, autoscaling, RAM budget, ports, CPU priorities | who may join what (gates, whitelists, maintenance rules) |
| console, logs, files, plugins (Modrinth), worlds, automation, audit log | permissions integration, MOTD / tab list |
| REST API, event stream, key-value store, channels | anything that uses the network state |
| bridge for Velocity + Paper (registration, fallback, `/hub`, player tracking) | |
| proxy: maintenance with bypass, server list texts and icons with conditions (days, times, dates, players, address, client version) and priorities, tab list, placeholders | |
| permissions: LuckPerms on every service, same storage, panel/CLI/API | |
| SDK: settings schemas, actions, status, kv, events, placeholders, connect guards | |

## Features

- **Cloud** – nodes with RAM budget and port ranges; templates (file browser, ZIP and world upload with checks,
  Modrinth install, copy from a running server, never containing secrets); groups with shared templates, JVM flags,
  `server.properties`, environment and fallback flag; tasks with min/max services, start order, autoscaling and
  maintenance; dynamic services from templates with deployments back into templates; static services in existing
  folders. Server software per task: Paper, Purpur, Folia, Fabric (behind the proxy through FabricProxy-Lite) or
  vanilla (its own server) – see [server software](docs/concepts.md#server-software). Shared jar cache (every jar
  checked against the hash its project publishes) and a shared Paperclip/Fabric runtime per build – a new service
  starts in seconds.
- **Remote nodes** – more machines for services (a VPS, another Pi): the panel installs its agent over SSH (own key,
  pinned host key, a `craftdeck` user, Java/Node.js if missing) and runs their services like local ones – templates
  by rsync, jars downloaded on the node, console/files/plugins/worlds in the panel, restart policies and autoscaling;
  the proxy reaches them directly. A node only reaches the SDK of the panel, never its API ([docs/nodes.md](docs/nodes.md)).
- **Backups** – servers, templates, craftdeck's own data and the LuckPerms database to a local folder, S3, Samba,
  SFTP, WebDAV/Nextcloud, Google Drive, OneDrive or Dropbox (1–3 targets per plan): incremental (restic –
  deduplicated, encrypted, every backup restorable on its own) or complete archives, schedules, GFS retention
  (days/weeks/months/years, freely set), worlds/plugins/configs or your own globs, saving paused while running
  servers are read. Automatic safety backups before updates, plugin installs and restores; restore of whole servers or
  single folders and files, downloads, a recovery kit for the keys; services on remote nodes back up directly
  ([docs/backups.md](docs/backups.md)).
- **Restart policies** like CloudNet – `always` / `on-crash` / `never`, delay, maximum restarts per time window,
  behaviour in maintenance; per group, task and service. Dynamic services are replaced by fresh ones, static ones
  restarted. Deliberate stops are always respected.
- **Bridge** – Velocity: dynamic registration, fallback groups with load balancing, kick → fallback, configurable
  `/hub` commands, player tracking, connect guards for plugins. Paper: service identity and the SDK runtime. Both keep
  working from a cache while the node restarts.
- **In-game admin command** – `/cloud` (like CloudNet's commands) on every server and the proxy console: list and
  start services (`/cloud start Lobby 2`), stop/restart with confirmation, move players (`/cloud send all lobby-2`,
  `group:`/`service:`/`here`), find players, console commands with output, maintenance and its bypass list, live
  notifications, and the whole CLI through `/cloud exec` – with a permission per sub command, tab completion from
  live data, and every action in the audit log as `player:<name>` ([docs/commands.md](docs/commands.md)).
- **Plugin SDK** – declare settings with types (bool, numbers, strings, MiniMessage, colors, blocks, durations,
  date-times, time zones, positions, lists, maps, JSON), sections and translations; or derive them from your
  `config.yml`. Actions with parameter forms, status values and tables, key-value store per scope, network events,
  channels, sending players.
- **Panel** – dashboard, cloud view, per-server console (live), logs, players, `server.properties` form with
  explanations, file manager and editor (upload of files and folders, YAML editor that keeps comments, backups
  before every write and delete), JVM and CPU priorities, plugin management with Modrinth
  (sha512) and update checks, worlds (gamerules, border, new/switch/archive), modules (generic pages rendered from
  plugin schemas), automation (date/time or cron → commands, broadcasts, restarts, module actions), audit log.
  Works on phones, dark mode.
- **Web pages of the servers** – maps, statistics and other plugin web servers through one port of craftdeck
  (`http://<host>:8421/<server>/<port>/`, also for services on remote nodes, WebSockets included) for panel users,
  with an own password or without login per page – on another origin than the panel, so a page can never act as you
  there ([docs/web.md](docs/web.md)).
- **MCP server** – AI assistants (Claude, IDEs, your own bots) connect to `/mcp` with a token. Every tool is its own
  permission – e.g. *add to whitelist* without *remove from whitelist* – limited to servers, tasks, modules or
  LuckPerms groups and by limits on each call: *only the gamerule `keep_inventory`*, *only the module setting
  `motd.*` on the lobby*, *never kick the owners*, *a reason is required*, *only temporary VIP groups*, *only
  `say …` commands*, *only these files*. Tokens expire, can be disabled, and every call and refusal is in the audit
  log. Off by default ([docs/mcp.md](docs/mcp.md)).
- **CLI and API** – everything the panel does, scriptable (`craftdeck help`, [docs/cli.md](docs/cli.md),
  [docs/api.md](docs/api.md)).
- **Safe by default** – binds to 127.0.0.1 unless you choose interfaces (LAN, Tailscale), IP allowlist, Host header
  check, CSRF protection, optional bcrypt password, API token in a 0600 file, per-service tokens that only work on the
  SDK endpoints, no shell, hash-verified downloads. Servers run outside the panel's cgroup – restarting the panel never
  stops a server. See [docs/security.md](docs/security.md).

| | |
|---|---|
| ![Cloud](docs/screenshots/cloud.png) | ![Module settings](docs/screenshots/module.png) |
| ![Console](docs/screenshots/server-console.png) | ![Templates](docs/screenshots/templates.png) |
| ![Proxy: server list](docs/screenshots/proxy.png) | ![Permissions](docs/screenshots/permissions.png) |
| ![Backups](docs/screenshots/backups.png) | ![Automation](docs/screenshots/automation.png) |

## Install

Requirements: Linux with systemd (x86_64 or ARM64), **Node.js ≥ 22.13** (24 recommended), `tmux`, Java for your
servers (Paper 26.x and Velocity 4.x need Java 25).

```sh
# from a release (prebuilt panel, bridge and SDK jars)
sha256sum -c SHA256SUMS --ignore-missing
tar -xzf craftdeck-0.3.0.tar.gz && cd craftdeck-0.3.0
scripts/install.sh                            # binds to 127.0.0.1; e.g. --bind "127.0.0.1,eth0,tailscale0"

# from source (builds a package first: Java 21+, pnpm or npm)
git clone <this repository> craftdeck && cd craftdeck
scripts/install.sh
```

craftdeck keeps the **program** and your **network** apart:

| | Default | Contents |
|---|---|---|
| program (`--prefix`) | `~/.local/share/craftdeck` | `versions/<id>/` (panel, CLI, bridge and SDK jars), `current` → the active version |
| network (`--home`, `CRAFTDECK_HOME`) | `~/.craftdeck` | `config.json`, database, secrets, templates, services, caches, backups |

The installer creates the systemd user service `craftdeck` and the CLI `~/.local/bin/craftdeck`. Several networks
on one machine: one install per network with its own `--home`, `--service`, `--cli` and `--port`.

**After the installation:** open the panel (`http://127.0.0.1:8420`) – the default **proxy** (Velocity, port 25565
or the next free one) is already starting. Accept the **Minecraft EULA** in the setup dialog (or `craftdeck setup`),
which creates the **lobby**, and connect to the address it shows. Details: **[quickstart](docs/quickstart.md)**.

**Updates** come through the panel: it checks a channel (GitHub releases, a local git checkout or a GitHub branch),
shows a banner when a new version is available, and on *Update & restart* verifies, tests and switches to it and
restarts only the panel – Minecraft services keep running, a failed health check goes back automatically.
See [docs/updates.md](docs/updates.md).

![Update banner](docs/screenshots/update-banner.png)

## Documentation

- [Concepts](docs/concepts.md) – nodes, templates, groups, tasks, services, restart policies, autoscaling, bridge,
  comparison with CloudNet, trust model
- [Quickstart](docs/quickstart.md) – a network from scratch, or adopt existing servers
- [Remote nodes](docs/nodes.md) – more machines for services: installation over SSH, network and firewall, security
- [Plugin SDK](docs/sdk.md) – settings API, actions, status, kv, events, connect guards
- [Permissions](docs/permissions.md) – LuckPerms on every service, storage, groups/players/nodes, check across services
- [Proxy](docs/proxy.md) – server list texts and icons with conditions, tab list, maintenance, placeholders
- [MCP server](docs/mcp.md) – tokens with per-tool permissions for AI assistants, limits, connecting clients
- [In-game commands](docs/commands.md) – `/cloud`: sub commands, permissions, exec allowlist, security
- [Backups](docs/backups.md) – targets, plans, incremental vs. archive, retention, safety backups, restores, recovery kit
- [Web pages](docs/web.md) – plugin web servers (maps, statistics) through the web port: addresses, logins, tunnels, security
- [Updates](docs/updates.md) – channels, what happens on an update, rollback, bridges, program vs. network folder
- [CLI](docs/cli.md) · [HTTP API](docs/api.md) · [Security](docs/security.md) · [Development](docs/development.md)

## Configuration

`~/.craftdeck/config.json` (mostly edited from the panel):

| Key | Meaning |
|---|---|
| `panel.port` / `panel.bind` | port and bind addresses (IPs or interface names; the settings page lists detected interfaces) |
| `panel.allowlist` / `panel.allowedHosts` | allowed client networks (CIDR) and extra host names |
| `panel.auth` | optional password (bcrypt hash), session length |
| `servers[]` | registered servers and services: id, type, role, directory, tmux session, port, priority, autostart |
| `cloud.nodes[]` / `cloud.groups[]` / `cloud.tasks[]` | the cloud: see [concepts](docs/concepts.md) |
| `extraPriority[]` | other tmux sessions that should get less CPU (e.g. a heavy background job) |
| `updates` | update channel and settings, see [docs/updates.md](docs/updates.md) |
| `mcp.enabled` | MCP server at `/mcp` on/off (tokens are in the database), see [docs/mcp.md](docs/mcp.md) |
| `backups` | backup targets (without credentials – those are in `secrets/backup/`), plans and safety backups, see [docs/backups.md](docs/backups.md) |

Paths inside the network folder are stored relative to it, so the folder can be moved as a whole.

Module settings, key-value entries, rules, sessions, MCP tokens (hashed) and the audit log are in `~/.craftdeck/data/craftdeck.db`
(SQLite), templates in `~/.craftdeck/templates/`, services in `~/.craftdeck/services/`.

## License

[MIT](LICENSE) © 2026 Neo Karbach. Minecraft is a trademark of Mojang AB; this project is not affiliated with Mojang,
Microsoft, PaperMC or CloudNet.
