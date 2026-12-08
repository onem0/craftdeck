# Permissions

craftdeck gives the whole network the same permissions with [LuckPerms](https://luckperms.net): switch on
**Network permissions** (panel → Permissions, or `craftdeck perms enable`) and craftdeck

- installs the official LuckPerms jar into **every service** of the cloud – proxies and Paper servers, static and
  dynamic – (downloaded once from Modrinth, sha512 verified, cached on the node; a LuckPerms jar that comes with a
  template is replaced);
- gives all of them **one configuration**: the shared SQL storage, the messaging service and the **server context**,
  which is the service's main group – all `lobby-N` services share `server=lobby`, the proxy has `server=proxy`;
- lets you manage groups, players, nodes and tracks in the panel, the CLI and the API – always **through the LuckPerms
  API on the proxy**, never around LuckPerms into the database. LuckPerms' messaging tells the other servers.

Changes to the setup (switching it on, storage, version) apply on the **next start** of each service; dynamic services
get them when they are created. Restart the proxy first (the panel talks to LuckPerms there).

## Storage

| Setting | Default | |
|---|---|---|
| type | `postgresql` | `postgresql`, `mysql` or `mariadb` |
| address | `127.0.0.1:5432` | `host:port` of the database |
| database / user | `luckperms` / `luckperms` | |
| password file | `secrets/permissions.env` | a `KEY=value` file (mode 600) with `LUCKPERMS_DATA_PASSWORD` – the password never goes into `config.json`; the file must be inside the `secrets/` folder of the network (no symlinks) |
| messaging | `pluginmsg` | `pluginmsg` (through the proxy), `sql` or `none` |
| sync | `2` minutes | how often LuckPerms re-reads everything (`-1` = off) |

**Create a database container:** with Docker on the machine, *Create a PostgreSQL container* (panel) or
`craftdeck perms container [--port 5432]` starts `postgres:17-alpine` on `127.0.0.1` with a random password in the
password file and points the settings to it. Any other PostgreSQL/MySQL/MariaDB works as well – enter its address and
`craftdeck perms password` (reads stdin).

## How the configuration reaches the services

Before every start craftdeck writes `<service>/.craftdeck/env` (mode 600):

```sh
LUCKPERMS_SERVER='lobby'
LUCKPERMS_STORAGE_METHOD='postgresql'
LUCKPERMS_DATA_ADDRESS='127.0.0.1:5432'
LUCKPERMS_DATA_DATABASE='luckperms'
LUCKPERMS_DATA_USERNAME='luckperms'
LUCKPERMS_MESSAGING_SERVICE='pluginmsg'
LUCKPERMS_SYNC_MINUTES='2'
[ -f '/…/network/secrets/permissions.env' ] && . '/…/network/secrets/permissions.env'
```

LuckPerms reads `LUCKPERMS_*` environment variables in place of its config file values. Services created by craftdeck
load the file in their `start.sh`. **Static servers with their own `start.sh`** need this line before `java …`:

```sh
[ -f .craftdeck/env ] && { set -a; . ./.craftdeck/env; set +a; }
```

The Permissions page warns about services that do not load it.

## In the panel

- **Overview:** on/off, storage, password, LuckPerms version (*Check for a newer LuckPerms* → *Use x.y.z*), and per
  service: the jar, the server context and what the running LuckPerms reports (version, `server=`).
- **Groups:** create/delete, inheritance, weight, prefix/suffix, nodes with value, contexts (`server`, `world`) and
  expiry (1 h … 30 days).
- **Players:** players LuckPerms knows (they joined once): groups (also temporary), own nodes, primary group.
- **Who has what:** groups and players that have a node directly, groups that inherit it.
- **Check:** the effective value of a node for a player on **every running service** – each service asks its own
  LuckPerms with its own server context. The same result everywhere means the same permissions everywhere.
- **Tracks:** create, append groups; promote/demote players from the CLI.

## CLI

```sh
craftdeck perms status
craftdeck perms enable
craftdeck perms storage address=db.lan:5432 database=luckperms username=luckperms
printf '%s' 'secret' | craftdeck perms password
craftdeck perms container --port 5432
craftdeck perms luckperms 5.5.71              # pin a version (default: newest)
craftdeck perms groups
craftdeck perms group mod create
craftdeck perms group mod parent add default
craftdeck perms group mod set craftdeck.maintenance.bypass true
craftdeck perms group mod set some.lobby.node true --server lobby
craftdeck perms user Alex group add mod --duration 7d
craftdeck perms who craftdeck.maintenance.bypass
craftdeck perms check Alex craftdeck.maintenance.bypass
craftdeck perms track staff create && craftdeck perms track staff append mod
craftdeck perms track staff insert admin 1     # put admin at position 1 (the lowest group) – moved if it is in the track
```

API: `/api/v1/permissions/*` – see [api.md](api.md).

## Permissions of the core

| Node | Default | |
|---|---|---|
| `craftdeck.maintenance.bypass` | – | join during maintenance (network, group, task); configurable on the Proxy page |
| `craftdeck.command.cloud` | – | the in-game admin command `/cloud` (aliases `/craftdeck`, `/cd`) – needed for every sub command, see [commands.md](commands.md) |
| `craftdeck.command.cloud.<sub>` | – | one sub command: `list` (also `services`), `service`, `tasks`, `task`, `groups`, `start`, `stop`, `restart`, `send`, `connect`, `find`, `players`, `cmd`, `copy`, `maintenance`, `exec` |
| `craftdeck.command.cloud.notify` | – | live messages about services (starting, online, stopped, crashed); `/cloud notify on\|off` |
| `craftdeck.bridge.status` | op | `/craftdeck` on Paper services (for players with `craftdeck.command.cloud` the proxy's `/craftdeck` alias answers instead – use `/cloud`, or remove the alias in the bridge settings) |
| hub command | everyone | set *hub.permission* (Proxy settings) to require a node |

An admin group gets everything with `craftdeck.command.cloud` + `craftdeck.command.cloud.*` (or `*`). A helper who may
only look: `craftdeck.command.cloud`, `.list`, `.service`, `.find`, `.players`.
`exec` and `cmd` reach far into the network – give them only to people you trust like a panel user.

Velocity's own commands (`velocity.command.*`, `/server`, …) follow LuckPerms as usual.
