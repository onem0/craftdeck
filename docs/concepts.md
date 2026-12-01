# Concepts

craftdeck is a small, self-hosted Minecraft cloud in the spirit of CloudNet: it runs **services** (Minecraft servers –
Paper, Purpur, Folia, Fabric or vanilla – and the Velocity proxy) from **tasks** and **templates** on a **node**, keeps them running, scales them with the player
count and gives plugins an API to the whole network. It has no game rules of its own: who may join what, lobbies,
countdowns, permissions and so on are plugins that talk to the cloud through the [SDK](sdk.md).

```
                         ┌──────────────── node (craftdeck panel) ────────────────┐
  browser ── panel UI ──►│ REST API · event stream · scheduler · audit log         │
  CLI ───── local API ──►│ cloud manager: tasks → services, restart policies,      │
                         │ autoscaling, templates, RAM budget, ports               │
                         └───────▲──────────────────▲──────────────────▲───────────┘
                                 │ SDK (HTTP + SSE) │                  │
                    ┌────────────┴───┐   ┌──────────┴─────┐   ┌────────┴───────┐
  players ────────► │ Velocity proxy │──►│ lobby-1 (Paper)│   │ main (Paper)   │ …
                    │ + bridge       │──►│ + bridge       │   │ + bridge       │
                    └────────────────┘   └────────────────┘   └────────────────┘
```

## Building blocks

| Term | Meaning |
|---|---|
| **Node** | A machine that runs services. It has a RAM budget (the sum of `-Xmx` of its services may not exceed it), a game port range and an RCON port range for dynamic services, a maximum service count and a services folder. The machine of the panel is the node `local`; further machines are [remote nodes](nodes.md) with a craftdeck agent that the panel installs and controls over SSH. |
| **Template** | A folder `~/.craftdeck/templates/<group>/<name>/` with files that are copied into a service before it starts (plugins, configs, a world). Templates are applied in order; later ones overwrite earlier ones. They can be created from a running server, edited in the panel (file browser, ZIP upload, world upload with checks, Modrinth install) and never contain secrets (`*.env`, `forwarding.secret`, `.craftdeck/` are excluded when copying and refused when uploading). |
| **Group** | A set of tasks that share templates, JVM flags, `server.properties` overrides, environment variables and a default restart policy. A group can be a **fallback** group: players join it first and land on it when they are kicked from elsewhere. Group names are what the proxy and plugins use (`group:lobby`). |
| **Task** | The recipe for services: type (the [server software](#server-software): `paper`, `purpur`, `folia`, `fabric`, `vanilla`, `velocity`), version and build, memory, groups (the first is the main group), templates, min/max services, start order, restart policy, autoscaling, environment, maintenance flag. |
| **Service** | A running (or stopped) instance of a task, e.g. `lobby-1`. Each service has its own tmux session, port, RCON port, `start.sh` and `.craftdeck/service.json` (identity and SDK token, mode 600). |
| **Static task** | Exactly one service in a persistent folder. An existing server can be adopted as a static task without moving or copying anything (`staticServiceId` = the registered server id, or `staticDir` = its folder). Typical: the proxy and a survival world. |
| **Dynamic task** | Services are created fresh from the templates in `services/tmp/<id>-<random>/`, started, and deleted when they stop. Optional **deployments** copy selected paths back into a template when a dynamic service stops. Typical: lobbies, mini games. |

### Lifecycle of a dynamic service

1. The manager sees that a task needs another service (`minServices`, autoscaling or a replacement).
2. It checks the node's RAM budget and the task's `maxServices`, picks free ports and a new id (`lobby-2`).
3. The server jar comes from the shared cache (`~/.craftdeck/cache/jars`, hash-verified – see
   [server software](#server-software)). For Paperclip jars (Paper, Purpur, Folia) the patched runtime (libraries,
   versions) is prepared once per build, for Fabric the loader and its libraries once per loader version; both are
   linked into each service, so a new service starts in seconds.
4. Group templates, then task templates are copied in; `server.properties` gets the port, RCON on 127.0.0.1 and the
   overrides; the bridge plugin is added (where the software can load it); `start.sh` is written with the JVM flags
   and environment.
5. The service starts in its own tmux session in its own systemd scope (outside the panel's cgroup), registers at
   the node through the bridge and is added to the proxy.
6. When it stops (panel, CLI, `/stop`, crash), its players are moved to a fallback service, deployments are copied
   back and the folder is removed. The restart policy decides whether a fresh one is started.

## Server software

A task (and a server made with the wizard) runs one of these. The jar is always downloaded from the project itself
and checked against the hash the project publishes before it is used.

| Type | Behind the proxy | Bridge on the service (SDK) | LuckPerms | Plugins / mods | Jar from |
|---|---|---|---|---|---|
| `paper` | yes (Paper config, modern forwarding) | yes | yes | plugins (Modrinth) | PaperMC Fill API, sha256 |
| `purpur` | yes (Paper config) | yes | yes | plugins (Modrinth) | api.purpurmc.org, md5 (the only hash Purpur publishes) |
| `folia` | yes (Paper config) | no – Folia only loads plugins marked for it | yes | plugins (Modrinth, Folia only) | PaperMC Fill API, sha256 |
| `fabric` | yes – craftdeck adds FabricProxy-Lite + Fabric API (Modrinth, sha512) | no | no | mods (Modrinth) | Fabric installer from maven.fabricmc.net (sha256) + the vanilla jar from Mojang (sha1) |
| `vanilla` | **no** – vanilla has no proxy forwarding | no | no | – | Mojang version manifest, sha1 |
| `velocity` | is the proxy | yes | yes | plugins (Modrinth) | PaperMC Fill API, sha256 |

- **Vanilla services are servers of their own:** online mode, `server-ip` empty (all interfaces), their port from the
  node's game port range, not registered at the proxy and not allowed in a fallback group. Players connect to them
  directly (`host:port`). The proxy does not see their players, so a vanilla task cannot autoscale. They have no RCON
  (it would listen on all interfaces too): the panel sends commands to their console, so command output, the live
  player list and the gamerule values are only in the log.
- **Without the bridge on the service** (Folia, Fabric) it still runs, restarts, is registered at the proxy and its
  players are tracked by the proxy (fallback, `/cloud send`, autoscaling work), but plugins on it cannot use the SDK
  (no modules, settings or status from that service).
- The software of a task is chosen when it is created. Paper, Purpur, Folia and Velocity builds can be pinned
  (`build`); Fabric always takes the newest stable loader, vanilla has no builds.
- Versions per software: `GET /api/v1/software/<type>/versions`, `craftdeck software <type>`.

## Restart policies

A restart policy says what happens when a service stops **without** being stopped through the panel, the CLI or the
API (a crash, `/stop` in its console, an out-of-memory kill). A deliberate stop is always respected.

| Field | Values | Meaning |
|---|---|---|
| `mode` | `always` · `on-crash` · `never` | `on-crash` ignores clean exits (exit code 0, e.g. `/stop`) |
| `delaySeconds` | e.g. `5` | wait before the restart |
| `maxRestarts` / `windowMinutes` | e.g. `3` / `10` | at most N restarts in the window, then the service stays down (no restart loops) |
| `inMaintenance` | `restart` · `stay-down` | behaviour while the network, the task or its main group is in maintenance |

Policies are resolved **defaults < main group < task < service** – set a default on a group, override it on a task,
and exceptionally on a single service. Dynamic services are **replaced** by a fresh one from the templates; static
services are restarted in place. The exit is detected from `.craftdeck/last-exit` (written by `start.sh`) or, for
servers with their own start script, from the end of the log.

```sh
craftdeck cloud group set lobby 'restart={"mode":"always","delaySeconds":3}'
craftdeck cloud task set Main 'restart={"mode":"on-crash","maxRestarts":3,"windowMinutes":10}'
```

## Autoscaling

Per task: `playersPerService` (capacity used for the calculation), `scaleUpAt` (0..1, start another service when the
average load reaches it), `scaleDownAfterMinutes` (stop an extra service after it was empty that long and the rest
has room). `minServices` are always kept while the proxy runs (or always, with `autostart`); `maxServices` and the
node's RAM budget are hard limits.

## Bridge

The bridge is the only plugin craftdeck needs on its servers. It is generic: it knows nothing about lobbies, gates or
permissions.

- **Velocity** (`craftdeck-bridge`): registers dynamic services at the proxy and removes them when they stop;
  **fallback groups with load balancing** (first join and kicks go to the fallback service with the fewest players);
  `/hub` (command names are a setting and change live); sending players (`group:NAME` picks the best service);
  player tracking (join/switch/quit events to the node); **connect guards** so that other plugins can deny
  connections (see [SDK](sdk.md#velocity-connect-guards)).
- **Paper** (`CraftdeckBridge`): identity of the service, SDK runtime, `/craftdeck [services|players]`
  (permission `craftdeck.bridge.status`), sending players through the proxy.
- Both keep a cache of the last network state, settings and key-value entries, so servers keep working while the node
  restarts; they reconnect on their own.

Its own settings appear in the panel like those of any plugin (module `bridge`): fallback groups, hub commands and
messages. Every craftdeck version ships its bridge jars; the Updates page shows which services run an older bridge
and swaps them without surprises (see [updates](updates.md#bridges)).

## Network state for plugins

- **Settings** per module, edited in the panel per scope: `network` < `group:<name>` < `task:<name>` <
  `service:<id>`. A service gets the merged values and is notified on every change.
- **Actions** (buttons with a parameter form) and **status** (values and tables) per module.
- **Key-value store** per scope (network, group, task, service). Services may only write their own scopes.
- **Events** (`service.connected`, `service.disconnected`, `player.join`, `player.switch`, `player.quit`, and
  `plugin.<type>` events reported by plugins) and
  **channels** (publish/subscribe between services).
- **Maintenance:** a network flag and a flag per task/group. craftdeck only stores and distributes them; enforcing
  them (who may still join) is the job of a plugin.

## Compared with CloudNet

| | CloudNet v4 | craftdeck |
|---|---|---|
| Nodes / cluster | many nodes, cluster sync | the panel machine plus [remote nodes](nodes.md): agents installed and controlled over SSH by the one panel (no cluster of equal heads) |
| Templates, groups, tasks, static/dynamic services | yes | yes (same ideas, plain folders on disk) |
| Restart behaviour | auto-delete-on-stop, static restart | explicit restart policies with limits, per group/task/service |
| Autoscaling | smart module | built in (players per service, scale up/down thresholds) |
| Bridge (proxy registration, fallback, /hub, player tracking) | bridge module | bridge plugins for Velocity and Paper |
| Plugin API | driver API | SDK with settings schemas, actions, status, kv, events, channels |
| Web UI | separate (rest module + 3rd-party UIs) | built in, renders plugin settings from their schema |
| Existing servers | usually migrated into templates | adopted in place as static tasks |
| Permissions | permission module | LuckPerms on every service, managed through the core ([permissions](permissions.md)) |
| SyncProxy (MOTD, tab list, maintenance) | syncproxy module | in the core's proxy bridge ([proxy](proxy.md)) |
| Setup | console setup | a fresh network starts its proxy by itself; the lobby after the EULA in the setup dialog |
| Game logic (signs, NPCs, lobbies, gates …) | official modules | always plugins of your own – craftdeck ships none |

## Trust model

- The **panel and the API** are for administrators only (LAN/VPN, optional password, API token). Everything they can
  do is logged in the audit log.
- **Services** authenticate with a per-service token (random, written to `.craftdeck/service.json` with mode 600,
  stored as a sha256 hash on the node, renewed on every start). A service token is only accepted on
  `/api/v1/sdk/*`.
- A service may read the network state and its merged settings, write key-value entries and in-game settings only in
  its own scopes, report status for the modules it provides, and send players. Player lists are only accepted from
  proxies.
- **Proxies administer in the game.** Only a proxy service may send admin actions of `/cloud` (`/api/v1/sdk/admin`):
  always with the player (or the console) as actor, only a fixed list of routes and fields, the CLI only with an
  allowlist; the proxy checks the player's permission first (LuckPerms). A plugin on the proxy therefore has admin
  rights over the cloud – install only plugins you trust there. Paper service tokens are refused.
  See [commands.md](commands.md#how-it-works-security).
- **Modules belong to tasks.** The first task whose service registers a module id becomes its provider; every service
  of that task (`lobby-1`, `lobby-2`, …) may run it. A service of another task that registers the same id is refused
  – it cannot replace the schema or actions, report status or change settings of that module – until an admin adds
  its task as a provider (panel → module page → Allow, or `craftdeck module providers <id> task:A task:B`).
- **Remote nodes** reach the panel only through their SSH tunnel and only with the tokens of their own services on
  `/api/v1/sdk/*` – a node cannot administer the cloud ([nodes](nodes.md#security)).
- Plugins on a service run with the rights of that service. Install only plugins you trust on services that share a
  node – they can read the service's token and act as that service.
