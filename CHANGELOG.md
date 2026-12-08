# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **Web pages of the servers** (server tab *Web*, Settings → *Web pages*, `craftdeck web`, [docs/web.md](docs/web.md)):
  every TCP port a server's own process listens on (BlueMap, Dynmap, Plan …) is reachable at
  `http://<host>:<web port>/<server>/<port>/` – the web port is the panel port + 1 by default (8421), on the panel's
  bind addresses. `/<task>/<port>/` leads to the first running service of a task (stable for dynamic services).
  - Who may open a page, per port (or for all services of a task): panel users (default – *Open* in the panel logs
    the browser in with a one-time link; the web port never asks for the panel password), an own password,
    everybody, or nobody. Logins are signed grants in HttpOnly cookies, throttled, audited.
  - Services on remote nodes through the SSH tunnel (the agent connects only to ports of its services); WebSockets
    are passed through; redirects and cookies of the pages get the prefix.
  - A public address for tunnels/reverse proxies (`web.publicUrl`) and an own IP allowlist (`web.allowlist`).
  - Security: another origin than the panel, so scripts of a page cannot use the panel; the cookies of the panel
    never reach a page; never the game/RCON port or anything else on the machine.
- **Backups** (Backups page, server tab *Backups*, `craftdeck backup`, [docs/backups.md](docs/backups.md)):
  - **Targets:** a local folder, S3 (AWS, Cloudflare R2, Wasabi, MinIO, Backblaze, Hetzner …), Samba/SMB, SFTP (host
    key pinned), WebDAV/Nextcloud, Google Drive, OneDrive, Dropbox (sign-in from the panel, also when the browser runs
    on another machine). Every target is tested when it is added.
  - **Plans:** servers, templates (all or single ones), craftdeck's own data (config, database, secrets, node keys)
    and the LuckPerms database to one to three targets.
  - **Two modes:** incremental (restic: the first backup copies everything, later ones only what changed,
    deduplicated across servers, encrypted, every backup restorable and deletable on its own) or a complete
    `.tar.gz`/`.tar.zst` archive every time (opens without craftdeck).
  - **Which files:** everything, `@worlds`, `@plugins`, `@configs` or your own paths/globs, with excludes (defaults
    leave out logs, caches, libraries).
  - **Schedules:** hourly, every 6 hours, daily, weekly or cron; a run missed while the panel was off is made up.
  - **Retention (GFS):** last N plus N hours/days/weeks/months/years, every value free (e.g. 14 days, 8 weeks), with
    a preview of how many backups that keeps. The same rules as restic, also for archives.
  - Running servers: saving is paused while their files are read (or stop → back up → start).
  - One backup at a time; weekly `restic check`, daily `prune`, used space per target.
  - **Restore:** of whole servers or chosen folders/files (incremental backups can be browsed), with stop, a safety
    backup first and a start afterwards. Only what the backup holds is replaced. Templates, LuckPerms (with
    networksync) and craftdeck itself (applied on a panel restart) can be restored too.
  - **Downloads** as ZIP or archive.
  - **Recovery kit** per target (settings, credentials, key) with a reminder until it is stored somewhere else;
    importing a kit brings a target and its backups back (e.g. on a new machine).
  - **Safety backups** before restores, server software updates, plugin updates and Modrinth installs (optionally
    world changes): incremental into `backups/safety`, the last 5 per server, not again within 10 minutes. If one
    fails, the action does not run. The same for the panel, CLI, automation, MCP and `/cloud exec`.
  - Services on **remote nodes**: to S3/SMB/SFTP/WebDAV the node writes directly into a repository of its own
    (`restic-node-<node>`, own key – it never gets the panel's key; the agent gets the credentials for one run only);
    for local folders and cloud drives the panel copies them into a mirror first.
  - Archives are signed over path and content (`.sig` next to them) and checked before a restore; what a node wrote
    is only restored into that node's servers; "craftdeck itself" is only backed up incrementally (encrypted);
    recovery kits only bring the rclone options craftdeck uses.
  - Automation action *Backup plan*.
  - MCP permissions *Read backups* and *Back up now* (limited to plans) with the tools `list_backups`,
    `list_backup_runs` and `run_backup`.
  - `/cloud exec backup status|list|runs|run|plans|targets|files`.
  - API `/api/v1/backups/*`.
  - restic 0.20.0 and rclone 1.76.0 are downloaded on first use (SHA-256 fixed in craftdeck).
- The node installation also installs `bzip2` and `zstd` (needed for backups) when it may.
- **Remote nodes:** more machines for services (a VPS, another Pi) next to the panel machine – Cloud → Nodes → Add
  node, put the shown key into `authorized_keys` on the machine, Install. The panel installs a craftdeck agent over
  SSH: its own key per node, the host key pinned at the first connection, as root a user `craftdeck` for the agent and
  the servers, tmux/rsync/curl from the package manager, Java (Eclipse Temurin) and Node.js into the node folder when
  the machine has none (SHA-256 checked), the agent as a systemd user unit. See [docs/nodes.md](docs/nodes.md).
- One SSH connection per node, kept up by the panel: the agent's API (no open port on the node), the SDK of the
  node's services and the LuckPerms database (while permissions are on) go through it. From a node only
  `/api/v1/sdk/*` with the token of one of its own services is reachable – never the panel's API or UI.
- A task chooses its node (task editor, `node=`): dynamic and static services, templates (rsync to the node),
  server jars (downloaded on the node), deployments and "copy into template" (back with rsync), restart policies,
  autoscaling, the RAM budget and ports of the node. The proxy reaches the services at the node's `address`; their
  bind address is a node setting (`bindAddress`).
- Server pages of services on a node work as usual – console, logs, players, properties, files, uploads/downloads,
  plugins and Modrinth, worlds, JVM – the panel passes them to the agent; jobs started there are followed in the
  panel. The overview shows the node of a server and **unreachable** while its node does not answer.
- A node that does not answer: its services keep running and are shown as unreachable; the panel decides nothing
  about them until the node is back. After a panel update the agent gets the same version (services keep running).
- API: `POST /api/v1/cloud/nodes`, `GET/DELETE /api/v1/cloud/nodes/:id`, `POST /api/v1/cloud/nodes/:id/install|update|reconnect|reset-host-key`.
  CLI: `craftdeck cloud node list|show|add|install|update|reconnect|reset-host-key|remove`.
- **Remove a group from a track in the panel** (Permissions → Tracks): every group of a track has a remove button
  (`track.remove`, as `craftdeck perms track <t> remove <g>` already did).
- **Change the order of a track.** New op `track.insert` (`{op, track, group, position}`, position 1 = the lowest group):
  the Velocity bridge puts the group at that position through the LuckPerms API (`Track#removeGroup` +
  `Track#insertGroup`); a group that is already in the track is moved, a new one inserted, a position outside the
  track is refused and changes nothing. In the panel (Permissions → Tracks) every track is a list with its highest
  group on top (marked *highest* / *lowest*), each group has ↑ / ↓ and a remove button, and the *add as highest* list
  only offers groups that are not in the track. CLI: `craftdeck perms track <t> insert <g> <position>`. Needs the new
  Velocity bridge.

### Changed
- The Velocity bridge also registers the static services of remote nodes (static services of the panel machine stay
  in `velocity.toml`).
- Before every start of a service behind the proxy, Velocity forwarding in its `paper-global.yml` is switched on
  again – Paper switches it off for good when the service once started without the forwarding secret (e.g. before the
  proxy existed).

### Fixed
- **Static services on the panel machine are registered at the proxy.** The Velocity bridge left out static services
  of the panel machine, assuming they are in `velocity.toml` – but a static task that craftdeck creates itself (e.g. a
  static Paper task) is in no `velocity.toml`, so players could not reach it. Now every running service with
  `proxied` (Paper, Purpur, Folia, Fabric – not vanilla, not the proxy) is registered and unregistered, dynamic or
  static, on this machine or a remote node. A server that is already in `velocity.toml` under its name is not
  registered a second time; neither is a static service of the panel machine that `velocity.toml` lists under another
  name with the same address (127.0.0.1, `localhost` and the machine's own addresses count as the same host). Dynamic
  services are registered as before, even on a port an old `velocity.toml` entry names. The bridge never changes or
  removes entries of `velocity.toml`. Why a service is left out is logged once. Needs the new Velocity bridge.
- Remote nodes: LuckPerms on a node got the database address of the panel machine when the credentials file sets
  `LUCKPERMS_DATA_ADDRESS` (as the one of `setup-luckperms-db.sh` does) – players were kicked with "A database error
  occurred whilst loading permissions data". On a node the tunnel address now always wins.
- Restarting a dynamic service of a task with `minServices` could register two services with the same id: while the
  replacement was being prepared, the cloud manager started one more and both took the first free id (likely on a
  remote node, where preparing takes longer). Ids are now reserved while a service is prepared, the manager starts
  nothing for a task with a service being prepared, and such services count against `maxServices`.
- **`craftdeck send` (API `POST /players/:uuid/send`, `/cloud exec send`, MCP `send_player`) reports errors.** It
  answered `{"ok": true}` as soon as the request was queued for the proxy, also for targets the proxy does not know.
  The panel now asks the proxy bridge (`player.send`) and waits for the result: an unknown or stopped target, a denied
  or refused connection or no answer within 10 s is an error (HTTP 422 with the reason; `/sdk/send` answers
  `{ok: false, message}`). The player sees why, as before: a guard's reason, "unreachable", or the reason of the server
  that refused them (new message `messages.refused` of the proxy bridge). A proxy bridge from before this change still
  sends the old way, without confirmation (`confirmed: false`, with a hint to update the bridge), until the proxy is
  restarted with the new bridge.
- **SDK: requests of the node no longer wait for each other.** Requests of the panel to a service (`perms.*` on the
  proxy, `player.send`) ran on the SDK's two stream threads, one of which holds the event stream – a slow request held
  up the next one, the status push and its own answer. They run on their own thread now (still one after another;
  `player.send` waits without holding it), and `Craftdeck.sendPlayer` for a player on another proxy no longer waits on
  the proxy that asks.
- Removing a service of a remote node from its server page was refused; it now stops the service and deletes it like
  the cloud does (dynamic: folder removed, static: folder archived on the node).
- Deleting a group or a track on the *Permissions* page did nothing ("confirm is not a function" in the browser
  console, no request): the delete buttons called `confirm()` in the Vue template, where names resolve on the
  component, not on `window`. The confirmation now runs in the page's script like everywhere else in the panel. A
  new unit test compiles every template of the panel and fails when one calls a browser global (`confirm`, `alert`,
  `window` …).
- Track changes from the panel, the CLI and the API (create, delete, append, remove, insert) are pushed to the other
  servers through LuckPerms' messaging right away, like group changes – before, Paper services saw them only at their
  next sync.
- **Track changes that LuckPerms refuses are errors.** The Velocity bridge ignored the result of
  `Track#appendGroup` / `Track#removeGroup`: appending a group that is already in the track or removing one that is not
  answered "group appended" / "group removed". Now these are errors with the reason and the track's order (HTTP 400 in
  the API, a toast in the panel, exit code 1 in the CLI); `track.create` of an existing track is an error too instead of
  "track created". After a refused change the panel loads the tracks again, so it shows what LuckPerms has. Needs the
  new Velocity bridge.

### Security
- Remote nodes: RCON listened on all interfaces of a node whose services bind to a public address (Minecraft binds RCON
  to `server-ip`). It is now off there – also switched off in existing folders at the next start – and the agent
  answers commands through the console and the log. RCON stays on for loopback and private bind addresses.

## [0.8.4] – 2026-12-01

### Security
- `/cloud exec` in game could still reach routes it does not allow through ids with `/`, `?` or `#`: the CLI put ids
  into API paths as they were typed, so e.g. `server logs main/properties?` reached the route of `server props` (the
  `server.properties` with the RCON password), which is not allowed in game. The CLI now encodes every value it puts
  into an API path or query – an id is always one segment.

## [0.8.3] – 2026-12-01

### Added
- **Server list icons:** upload pictures on the Proxy page (PNG, JPEG, GIF, WebP, SVG … – scaled to 64×64 in the
  browser, small pixel art stays sharp; drag and drop works) or with `craftdeck proxy icon add <64x64.png>`. Several
  icons take turns like the texts. A text can bring its own icon, and network maintenance can have its own icon.
  The proxy fetches the icons once and keeps them on disk, so they also work while the panel is down.
- **Conditions for every server list text and icon:** days of the week, time of day (also past midnight), dates
  (every year, also across new year, or once with a time – e.g. a launch at 18:00), players online (min/max), the
  address the player uses (`*.example.net`), the client version (min/max) and placeholder conditions with
  comparisons (`state=running`, `count>5`, `a && b`). Entries can be switched off without deleting them.
- **Priorities:** of the entries that hold, only those with the highest priority are shown – holiday texts pause
  the usual ones; a negative priority is a fallback.
- **Ways to take turns,** for texts and icons each: every few seconds (the same for everybody), the next one on every
  refresh of a player, or random.
- Per text: its own version text and hover lines.
- **Time zone** of the server list (`motd.timezone`; also used by `{date}` and `{time}`).
- **Preview with a simulation** on the Proxy page: choose a date and time, players online, address, client version or
  maintenance and see the text and icon the proxy would show; every entry has a badge (shown, takes turns,
  outranked, not now – and why, switched off, written wrongly). Wrongly written conditions are marked and not saved.
- API: `GET/PUT /api/v1/proxy/icons`, `PUT/DELETE /api/v1/proxy/icons/:id`, `POST /api/v1/sdk/icons` (proxies).
  CLI: `craftdeck proxy icons`, `proxy icon add|rename|rm`.

### Changed
- The server list setting `motd.enabled` now covers texts and icons. When no text holds, the proxy keeps Velocity's
  own text but still sets the icon, version text, max players and hover.
- Bridge settings `motd.variants` take the new fields; `if` keeps working as before.

### Security
- `/cloud exec` in game could reach API routes it does not allow: the CLI put ids into API paths as they were typed,
  and a `..` (also `%2e`, `\`) led to another route – e.g. `server info ../settings`. The CLI now refuses ids that are
  `.` or `..`; icon ids are checked (32 hex characters) in the CLI and in game.

### Updating
- Icons, conditions and priorities need the new proxy bridge: replace it on the Updates page (*Bridge plugins*) or
  restart the proxy. Until then the Proxy page shows a hint and the texts work as before.

## [0.8.2] – 2026-12-01

### Changed
- **Module permissions of an MCP token are ticked, not typed:** for *Read modules*, *Run module actions* and *Change
  module settings* the token editor shows the same list as the Modules page – every module with its sections and
  settings (or its actions) – with a box per setting, per action and per module, and one box for everything. Where a
  token may change settings (the whole network, every group or single groups, tasks, services) and on which
  services it may run actions is ticked too. No text fields.
  - Rules a token got through the API/CLI that the list cannot show are kept and listed, each removable; rules of
    0.7/0.8 with module targets and setting keys are shown and saved as ticks with the same meaning.
  - A list with nothing ticked cannot be saved (an empty list would mean "everything").
- The panel gets the sections, settings and actions of every module with `GET /api/v1/mcp`.

## [0.8.1] – 2026-12-01

### Security
- MCP limits of the form `key=value` (module settings, module action parameters, gamerules) compared `key=value` as
  one text, so a `*` in the key could reach into the value: `motd.*=x` also allowed `motd.line1` = `"y=x"`. Key and
  value are now matched separately.
- A reset (`null`) and the text `"null"` looked the same to the limits, so `*=null` ("only resets") also allowed
  setting a text to `null`. A reset now has its own form: the value `null` in a pattern matches only resets, `*`
  matches values and resets. Text values with a NUL character are refused.

## [0.8.0] – 2026-12-01

### Added
- **Module settings through MCP in detail** (docs/mcp.md#module-settings): the limit `keys` of `module.settings` takes
  `key=value` (only that value, e.g. `maintenance.enabled=false`) and `module/key` (only in that module, e.g.
  `shop/prices.*`, `bridge/motd.*`); `scopes` takes concrete scopes (`group:lobby`, `task:Lobby`,
  `service:lobby-*`) besides `network`/`group`/`task`/`service`. `null` resets a value (`*=null` = only resets).
- `get_module` shows, with `service`, the values that service gets (all scopes merged); `set_module_settings`
  answers with the scope and the changed keys.
- Module actions: limits `params` (every parameter must match, e.g. `amount=?`) and `services` (only on these
  services; the call must name one).
- The token editor suggests the setting keys of the known modules, concrete scopes, services and LuckPerms contexts.

### Changed
- Existing limits keep their meaning (`keys` without `=` or `/` = any value in any module; `scopes` like `task` =
  every task) – no migration needed.

## [0.7.0] – 2026-12-01

### Added
- **Limits for MCP permissions** – on top of the targets (servers, tasks, …), a permission can now restrict what each
  call does with its arguments (docs/mcp.md#limits). 26 kinds of limits, e.g.:
  - gamerules: only `keep_inventory`, or only `advance_time=false`; only in some dimensions
  - players: only some players, never the **protected players** (owners, admins); kick/ban only with a reason
  - game modes, times and weather, world border size
  - stop/restart only with at least *N* seconds of warning, or only while nobody is online
  - min/max services only within a range
  - module settings only for some keys and scopes
  - LuckPerms: only some server contexts, only temporary (at most …)
  - broadcasts only like `[Event] *` and up to a length; logs only some files and up to some lines
  - console commands and file paths, as before
  A refusal names the limit and what is allowed (so an assistant can correct itself) and is audited as `mcp.denied`.
- New MCP permissions and tools: `lp.user.node.set` / `lp.user.node.unset` (`set_player_permission`,
  `unset_player_permission` – only the nodes you list), `world.border` (`set_world_border`), `get_world_border`,
  `player.message` (`message_player`, a private message), `plugins.read` (`list_plugins`).
- The token editor in the panel shows the limits of each permission (patterns, choices, numbers, ranges, switches);
  `craftdeck mcp token create|set … --limit PERM:KEY=VALUE`; `get_my_permissions` tells the assistant its limits.

### Changed
- `world.time_weather` is split into `world.time` and `world.weather`; the tool `set_time_weather` into `set_time`
  and `set_weather`.
- The permissions of a token in the API are `{targets?, limits?}`; command and path patterns are the limits
  `commands` and `paths`. The API still accepts the 0.6 form (`commands`/`paths` next to `targets`,
  `world.time_weather`).
- **Migration:** tokens of 0.6 keep exactly what they could do (patterns moved into the limits,
  `world.time_weather` → `world.time` + `world.weather`). They are stored in a new column; after a rollback to 0.6
  tokens have no permissions (fail closed) instead of misreading the new format – going back to 0.7 restores them,
  unless they were changed in 0.6 (then what 0.6 stored counts). Database migrations now run in a transaction.

### Fixed
- `read_file` opens a file once and checks the path of the opened file, so a symlink cannot be swapped between the
  check and the read; `list_files` lists the folder it checked.
- The "last used" line of a token showed no space before "from".

## [0.6.0] – 2026-11-30

### Added
- **MCP server** at `/mcp` (Model Context Protocol, Streamable HTTP) for AI assistants and tools – off by default,
  switched on in the panel (**MCP**), with `craftdeck mcp on` or `PUT /api/v1/mcp`. See docs/mcp.md.
  - **Tokens** (`Authorization: Bearer cdm_…`), as many as you like, each with a name, its own permissions, an
    optional expiry; disable, regenerate or delete them at any time. Only the sha256 hash is stored, the token is
    shown once. The panel shows when and from where each token was last used.
  - **One permission per tool** (39 of them, 46 tools): overview, players, cloud, audit log; start/stop/restart, logs, console
    commands, broadcast; whitelist add and remove (separately), whitelist on/off, kick, ban, pardon, op, deop, game
    mode, send; launch services, min/max services, maintenance on/off; worlds, gamerules, time/weather; module
    settings and actions; automation rules; LuckPerms groups of players; reading files.
  - **Limits per permission:** servers (`main`, `lobby-*`, `task:Lobby`, `group:lobby`), tasks, maintenance targets,
    modules and `module/action`, rules, LuckPerms groups, send destinations; console commands only by patterns
    (`say *`, `list`, `whitelist add *`); files only by paths (checked on the path and on the file a symlink points
    to), secret files never, credential values masked.
  - A tool a token may not use is not listed and cannot be called; refusals are audited as `mcp.denied`. Changes go
    through the normal API and are audited with source `mcp` and actor `mcp:<token name>`.
  - Panel page **MCP** (switch, endpoints, tokens, a permission editor with risk levels, limits, suggestions and
    presets, the token with ready-made client configs), `craftdeck mcp …`, `GET/PUT /api/v1/mcp`,
    `/api/v1/mcp/tokens…`.
  - Not available through MCP on purpose: writing files, plugins, JVM flags, templates, settings, tokens, updates.
    `/cloud exec mcp …` is refused in game.

### Fixed
- The file editor does not open a secret file (`forwarding.secret`, `*.env`, `.craftdeck/`) through a symlink that
  points to it.

## [0.5.1] – 2026-11-30

### Added
- **More server software:** tasks and the new-server wizard run **Paper, Purpur, Folia, Fabric or vanilla** (plus
  Velocity as the proxy). One registry (`software.ts`) says where each jar comes from and what works on it – see
  docs/concepts.md#server-software.
  - Purpur from api.purpurmc.org (md5), vanilla from Mojang's version manifest (sha1), Folia from the PaperMC Fill API
    (sha256), Fabric through its installer from maven.fabricmc.net (sha256) on top of the vanilla jar; the Fabric
    loader and its libraries are prepared once per loader version and linked into services like the Paper runtime.
  - Fabric services behind the proxy get FabricProxy-Lite and the Fabric API (Modrinth, sha512) and the forwarding
    secret through the environment; their extensions are **mods** (`mods/`, Modrinth search for Fabric mods).
  - Vanilla has no proxy forwarding: vanilla servers and services are servers of their own (online mode, all
    interfaces, not registered at the proxy, not allowed in a fallback group, no autoscaling). Servers on all
    interfaces get no RCON (Minecraft binds it to the game address) – the panel uses their console, so RCON still
    only ever listens on 127.0.0.1.
  - Software that cannot load the craftdeck bridge (Folia, Fabric, vanilla) runs without SDK modules on the service;
    behind the proxy its players are still tracked by the proxy bridge. LuckPerms goes into Paper, Purpur, Folia and
    Velocity. RCON, console, players, worlds and `server.properties` work on every Minecraft server.
  - `GET /api/v1/software`, `GET /api/v1/software/:type/versions`, `craftdeck software [<type>]`,
    `craftdeck server create --type …`; version suggestions per software in the task editor and the wizard.
- SDK: `ServiceInfo.type` names the software, `ServiceInfo.proxied()` says whether a service is reachable through the
  proxy. The Velocity bridge registers every dynamic service that is (before: only Paper) – update the bridge of the
  proxy after the update (Updates page) so that dynamic Purpur, Folia and Fabric services are registered.
- **YAML editor** in the panel's file editor (servers, templates, plugin configs): `.yml`/`.yaml` files open as a
  tree of keys with a fitting input per value – switches for booleans, number fields, text fields, collapsible
  sections and lists, the file's comments as help, search, add/remove keys and list items, undo. A switch next to
  Save goes back to the plain text; the choice is kept in the browser (default: YAML editor). Changes touch only the
  edited spot of the text: comments, blank lines, quoting and indentation of everything else stay byte for byte.
  Values are read like SnakeYAML reads them (`yes`/`no`/`on`/`off` are booleans, `y`/`n` are text), and text that
  would be read as something else is quoted. A file that is not valid YAML opens as text.
- **File manager** in the panel: new folder, new file, upload files and whole folders (buttons or drag & drop, with
  progress; existing files are backed up before they are replaced), rename, delete (also several at once), download
  a folder as ZIP. Deleted files and folders are moved to the backups, not deleted for good.
  - New routes for servers: `POST /api/v1/servers/:id/mkdir`, `POST /api/v1/servers/:id/delete`,
    `POST /api/v1/servers/:id/rename`, `PUT /api/v1/servers/:id/upload`; `GET /api/v1/servers/:id/download`
    returns a ZIP for a folder (secret files are left out).

### Changed
- **Memory is typed, not picked:** the new-server wizard and the setup dialog take any size like `512M`, `1536M`
  or `2G` (also `2g`, `512 MB`) instead of a list of whole gigabytes – the same as the task editor; whole MB/GB,
  at least 128M.
- A wizard server that is not behind the proxy is created with online mode and listens on all interfaces (before:
  online mode off and 127.0.0.1 when no proxy existed).
- The update check of a server works for every software with builds (Paper, Purpur, Folia, Velocity) and shows the
  hash of the source.
- File uploads into templates accept any file name that is a plain name (before: only letters, digits, `.`, `-`, `_`
  and spaces); new folders and rename targets are checked the same way. Deleting or moving the template folder
  itself through the file routes is refused, and so is moving a folder into itself.

## [0.5.0] – 2026-11-29

### Added
- **In-game admin command `/cloud`** (aliases `/craftdeck`, `/cd`; names configurable, names of other plugins are
  skipped) in the Velocity bridge – on every server of the network and in the proxy console: `list`/`services`,
  `service`, `tasks`, `task` (set min/max, enable/disable), `groups`, `start <task> [count]` (reported when online,
  click to join), `stop`/`restart` (confirmation with `/cloud confirm` when players are on the service, the usual
  stop warning, `--no-restart`, `--warn`), `send` (player, `all`, `here`, `service:`, `group:` with load balancing),
  `connect`, `find`, `players`, `cmd` (console command with output), `copy` (into a template), `maintenance`
  (network/group/task, bypass list), `notify` (live messages about services, per player), `exec` (the CLI, without a
  shell, with an allowlist). Permission `craftdeck.command.cloud` plus one per sub command; tab completion from live
  data; MiniMessage output with hover details and click actions (dangerous ones only as suggestions).
  See docs/commands.md.
- `POST /api/v1/sdk/admin`: admin actions of a proxy service, only with an actor, only listed routes and fields;
  audit log entries with source `ingame` and actor `player:<name>`/`console`.
- Network events `service.starting`, `service.online`, `service.stopped`, `service.crashed` (SDK `on(...)`,
  `GET /api/v1/events`).
- `GET /api/v1/cloud/services` also returns RAM, uptime, max players and TPS of each service.

### Fixed
- The database password file of the permissions must be inside `secrets/` and is never written through a symlink
  (an absolute path set through the API could write elsewhere – needed the admin API token).
- The setup right after the first start waits for the default proxy that is still starting, instead of failing.
- `sendPlayer` of the SDK on a proxy hands players of another proxy to the node instead of returning `false`.

## [0.4.0] – 2026-11-29

### Added
- **A fresh installation is a working network:** on the first start of an empty network craftdeck creates and starts
  a default proxy (Velocity, newest stable, static task "Proxy", port 25565 or the next free one, online mode, modern
  forwarding with a generated secret in `secrets/`, the bridge). The **setup dialog** (and `craftdeck setup`) asks
  for the Minecraft EULA, the proxy port and the lobby memory, creates a lobby (fallback group, template
  `lobby/default`, dynamic task) and shows the address to connect to. Networks without a proxy get a banner with the
  same dialog – nothing is changed without the admin.
- **Permissions in the core:** LuckPerms (Modrinth, sha512) is installed into every service; all services get the same
  storage, messaging and a server context per group through `.craftdeck/env` (password only in `secrets/`). Optional
  PostgreSQL container. Panel page, `craftdeck perms …` and `/api/v1/permissions/*`: groups, inheritance, weight,
  prefix/suffix/meta, nodes with contexts and expiry, players, tracks, who has what, and a check on every service.
  Changes go through the LuckPerms API on the proxy.
- **Proxy features in the core** (like SyncProxy): maintenance for the network, groups and tasks with bypass
  permission and bypass list, kick text, own server list and version text; server list variants (rotate/random,
  conditions), hover list, max players; animated tab list header/footer, per group. Panel page with previews,
  `craftdeck proxy …`.
- **Placeholders:** `{online}`, `{max}`, `{player}`, `{server}`, `{group}`, … and plugin placeholders through the SDK
  (`Craftdeck.placeholder(name, supplier)`), also from other services.

### Changed
- Static servers load `.craftdeck/env` from their `start.sh` (see docs/permissions.md); services created by craftdeck do
  so automatically.
- The forwarding secret of the proxy is read from `forwarding-secret-file` in `velocity.toml`.

## [0.3.0] – 2026-11-29

### Added
- **Self-update** of craftdeck from the panel, the CLI (`craftdeck update …`) and the API (`/api/v1/updates`):
  - channels `release` (GitHub releases, verified with `SHA256SUMS`), `source` (every new commit on a branch of a local
    git checkout, built on the machine) and `branch` (a GitHub branch, mirrored and built on the machine);
  - periodic check and *Check now*; a banner with *Update & restart*, *Details*, *Later*, *Skip this version*;
  - every update is installed into its own version folder, smoke-tested against copies of config and database,
    switched atomically, and only the panel service restarts – Minecraft services keep running; a failed health check
    switches back automatically (and restores the database snapshot if the schema changed); failed versions are marked;
  - rollback to any installed version, the last versions are kept; optional automatic installation of panel updates
    in a time window; audit entries for every step.
- **Bridge updates:** bridge jars carry a fingerprint of their sources; the panel shows outdated bridges per service and
  swaps them now (restart with warning), on the next restart, or rolling for dynamic tasks (empty services first,
  a new service before an old one stops). New dynamic services always get the shipped bridge, also when a template
  brings an older one.
- `craftdeck version`, `/api/v1/system/version` (health check).
- Node setting `tmuxPrefix` for the tmux session names of services.

### Changed
- **Program and network are separate folders:** the program lives in `~/.local/share/<service>/versions/<id>` with
  `current` pointing to the active version; the network folder (`CRAFTDECK_HOME`) only holds data. The installer
  (`--home`, `--prefix`, `--service`, `--cli`) supports several networks per machine and moves an old installation
  out of the network folder. Bridge jars come from the program folder (no more `CRAFTDECK_HOME/bridge`).
- Paths inside the network folder are stored relative to it in `config.json` – the folder can be moved as a whole.
- `scripts/release.sh` writes a `build.json` manifest (version, build id, commit, repository, bridge fingerprints) and
  can build any commit (`CRAFTDECK_BUILD_ID`, `CRAFTDECK_RELEASE_OUT`).

### Fixed
- `craftdeck status` printed "throttled undefined".

## [0.2.0] – 2026-11-29

craftdeck becomes a small Minecraft cloud. The core no longer contains any game logic: lobbies, gates, permissions
and similar features are plugins that use the new SDK. The repository history was rewritten for this release; it
starts with 0.2.0.

### Added
- **Cloud:** nodes (RAM budget, port ranges, max services), templates (file browser, ZIP and world upload with checks,
  Modrinth install, copy from a server, secrets always excluded), groups (templates, JVM flags, properties, env,
  fallback, maintenance, default restart policy), tasks (static / dynamic, min/max services, start order, autoscaling,
  maintenance, env files) and services (dynamic ones from templates in temporary folders, with deployments back into
  templates; static ones in existing folders, adopted in place).
- **Restart policies:** `always` / `on-crash` / `never`, delay, max restarts per window, behaviour in maintenance;
  defaults < group < task < service. Dynamic services are replaced, static ones restarted; exits are detected from
  `start.sh` or the log.
- **Autoscaling** of dynamic tasks by players per service, with scale-down of empty extra services.
- Shared jar cache (PaperMC Fill API, sha256) and a shared Paper runtime per build.
- **Bridge plugins:** Velocity (dynamic registration, fallback groups with load balancing, kick → fallback, `/hub`
  commands as a live setting, player tracking, connect guards) and Paper (service identity, SDK runtime,
  `/craftdeck`). Both cache the network state and reconnect on their own.
- **Plugin SDK** (Java 21): settings schemas with 17 field types, sections and translations, `fromTree` for existing
  `config.yml` files, merged settings per network/group/task/service with live reload, in-game setting changes,
  actions with parameter forms, status values and tables, key-value store per scope, network events, channels,
  sending players.
- **Network API:** `/api/v1/cloud/*`, `/api/v1/modules/*`, `/api/v1/kv/*`, `/api/v1/events` (also as a live stream),
  `/api/v1/players/:uuid/send`, and the service endpoints `/api/v1/sdk/*` (per-service tokens, stored hashed).
- **Panel:** cloud page (services, tasks, groups, nodes, templates, events), generic module pages rendered from
  plugin schemas (settings per scope with inheritance, actions, status), detected network interfaces in the settings.
- **Automation:** new action `module` (run any module action), e.g. at a date or by cron.
- **CLI:** `cloud …`, `module …` (incl. `forget`), `kv …`, `network`, `events [--follow]`, `send`.
- Docs: concepts (incl. a comparison with CloudNet and the trust model), quickstart, SDK, development.

### Changed
- English only (UI, CLI, API messages, docs); the UI keeps its i18n structure.
- Generic installer for any systemd Linux (x86_64 / ARM64); binds to 127.0.0.1 unless interfaces are chosen.
- Host sensors (temperature, fan) are optional and read from the standard sysfs interfaces only.
- tmux session names of services include a hash of `CRAFTDECK_HOME`, so several nodes can share a machine.
- Paperclip patching runs in its own systemd scope (the panel service is memory limited).

### Removed
- All plugin-specific pages and commands (gate, lobby, jump & run, permissions, Chunky, DimensionLock) and the
  bundled plugins. Equivalent features can be built as plugins with the SDK.
- The `gated` flag of groups (access rules belong into plugins, see connect guards).
- Firmware throttling flags and other board-specific host data.

### Fixed
- Dynamic services start with `white-list=false` unless a template, group or task sets it – new Paper versions write
  `white-list=true` into a fresh `server.properties`, which locked everyone out of services built from small templates.

### Security
- Secret files (`forwarding.secret`, `*.env`, `.craftdeck/`) can no longer be opened or edited in the panel's file
  editor (downloading them was already blocked); the check runs on the normalised path.
- Service tokens are only accepted on `/api/v1/sdk/*`; services may only write their own scopes.
- Modules are bound to their provider tasks (first registration; admins can add more with `module providers`), so a
  plugin on another task cannot take over a module's schema, actions, status or in-game settings.

## [0.1.0] – 2026-11-29

First preview: a web panel and CLI for a static Velocity network (server registry, console, files, plugins,
worlds, automation, audit log). Superseded by 0.2.0; its release was withdrawn.
