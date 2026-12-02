# HTTP API

Base URL: `http://<panel>/api/v1` (the CLI uses `http://127.0.0.1:8420/api/v1`).

**Authentication**
- Scripts and the CLI: `Authorization: Bearer <token>` with the token from `~/.craftdeck/api-token` (mode 600).
  Optional headers: `x-craftdeck-client: cli`, `x-craftdeck-actor: <name>` (shown in the audit log).
  In-game actions (`/cloud`) reach the API through `POST /api/v1/sdk/admin` of the proxy and are recorded with source
  `ingame` and actor `player:<name>` or `console` ([commands.md](commands.md)).
- Browsers: same-origin requests with the `x-craftdeck-csrf` header (value of the `craftdeck_csrf` cookie) and, if a
  password is enabled, the session cookie from `POST /api/v1/auth/login`.
- Services (bridge plugins): their own service token from `.craftdeck/service.json`; accepted only on `/api/v1/sdk/*`
  (see [SDK](sdk.md) and the [trust model](concepts.md#trust-model)).
- MCP clients (AI assistants): an MCP token with its own permissions, accepted only on the MCP endpoint `/mcp` – not
  on `/api/v1` ([mcp.md](mcp.md)). Their changes appear in the audit log with source `mcp` and actor
  `mcp:<token name>`.

**Conventions**
- JSON in, JSON out. Errors: `{ "statusCode": 4xx/5xx, "statusMessage": "…" }`.
- Long actions return a **job** (`{ id, state: "running", log: [] }`); poll `GET /api/v1/jobs/:id` until `state` is
  `done` or `failed`.
- Every changing request is written to the audit log.
- Live data: `GET /api/v1/events?stream=1` (network events) and `GET /api/v1/servers/:id/console/stream` are
  server-sent event streams.
- `GET /api/v1/routes` returns this list.
- The [web pages of the servers](web.md) are not part of this API: they are served on the web port
  (`/<server or task>/<port>/`); here are only their settings (`/servers/:id/web`, `/webs`, `web` in `/settings`).
- Server routes of a service on a [remote node](nodes.md) (`/servers/:id/files`, `…/plugins`, `…/worlds`, logs,
  console stream …) are answered by that node's agent; the panel passes them on, also jobs and streams.

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/auth/status` | Is a password required, is this browser logged in? |
| `POST` | `/api/v1/auth/login` | Log in with the panel password |
| `POST` | `/api/v1/auth/logout` | Log out |
| `GET` | `/api/v1/overview` | Status of all servers, host values, network summary |
| `GET` | `/api/v1/host` | Host values (CPU, temperature, fan, RAM, disk; sensors only when available) |
| `GET` | `/api/v1/jobs` | Recent background jobs |
| `GET` | `/api/v1/jobs/:job` | One background job (state + log) |
| `GET` | `/api/v1/audit` | Audit log (query: limit, before, q) |
| `GET` | `/api/v1/routes` | This list of API routes |
| `GET` | `/api/v1/settings/interfaces` | Network interfaces of this machine (to choose bind addresses): loopback, private LAN, Tailscale/CGNAT, public |
| `GET` | `/api/v1/settings` | Panel settings (without secrets) |
| `PUT` | `/api/v1/settings` | Change panel settings (bind/allowlist need a panel restart) |
| `POST` | `/api/v1/settings/password` | Enable/change ({password}) or disable ({enabled:false}) the optional panel password |
| `POST` | `/api/v1/settings/token` | Create a new API token for the CLI (the old one stops working) |
| `POST` | `/api/v1/settings/restart-panel` | Restart the panel service (servers keep running) |
| `PUT` | `/api/v1/settings/extra-priority` | Priorities of other tmux sessions (e.g. heavy programs that should get less CPU) |
| `GET` | `/api/v1/servers` | All servers with status |
| `GET` | `/api/v1/servers/:id` | One server with status, JVM and priority |
| `POST` | `/api/v1/servers/:id/start` | Start (job) |
| `POST` | `/api/v1/servers/:id/stop` | Stop; with players online: announce + wait (body: warnSeconds) (job) |
| `POST` | `/api/v1/servers/:id/kill` | Force stop: kills the process at once (SIGKILL) – for a server that does not react to stop; unsaved data is lost. A waiting stop/restart job goes on |
| `POST` | `/api/v1/servers/:id/restart` | Restart; with players online: announce + wait (body: warnSeconds) (job) |
| `POST` | `/api/v1/servers/:id/command` | Run a console command (Paper: RCON with output, Velocity: console) |
| `GET` | `/api/v1/servers/:id/logs` | Log files (archive) |
| `GET` | `/api/v1/servers/:id/logs/:name` | Content of a log file (gz is unpacked; query tail=N lines) |
| `GET` | `/api/v1/servers/:id/console/stream` | Live console (server-sent events, follows logs/latest.log) |
| `POST` | `/api/v1/servers/:id/players/:player/:action` | Player action: kick\|ban\|pardon\|op\|deop\|whitelist-add\|whitelist-remove\|gamemode (body: reason, mode) |
| `GET` | `/api/v1/servers/:id/access` | Ops, whitelist, bans (from the JSON files) |
| `POST` | `/api/v1/servers/:id/whitelist` | Whitelist on/off (body: enabled) |
| `GET` | `/api/v1/servers/:id/properties` | server.properties as key/value + raw text |
| `PUT` | `/api/v1/servers/:id/properties` | Change server.properties keys (body: {changes:{key:value}}) – restart needed |
| `GET` | `/api/v1/servers/:id/files` | List a directory inside the server (query: path) |
| `GET` | `/api/v1/servers/:id/file` | Read a text file (query: path) |
| `PUT` | `/api/v1/servers/:id/file` | Write a text file (body: path, content, expectedMtime) – backup is made first |
| `POST` | `/api/v1/servers/:id/mkdir` | Create a folder (body: path) |
| `POST` | `/api/v1/servers/:id/delete` | Delete a file or folder (body: path) – it is moved to ~/.craftdeck/backups/files |
| `POST` | `/api/v1/servers/:id/rename` | Rename or move a file or folder (body: from, to) |
| `PUT` | `/api/v1/servers/:id/upload` | Upload a file: raw body; query path (folder), name – an existing file is backed up first |
| `GET` | `/api/v1/servers/:id/download` | Download a file, or a folder as ZIP, from the server directory (query: path) |
| `PUT` | `/api/v1/servers/:id/jvm` | JVM settings in start.sh (body: xms, xmx, flags[]) – restart needed |
| `PUT` | `/api/v1/servers/:id/priority` | CPU cores / weight / MemoryLow (body: cpus, weight, memoryLow) – applied immediately |
| `POST` | `/api/v1/priority/apply` | Apply all CPU/RAM priorities (servers and extra tmux sessions) |
| `PUT` | `/api/v1/servers/:id/settings` | Panel settings of a server (body: name, autostart, stopWarningSeconds) |
| `GET` | `/api/v1/servers/:id/update` | Build check of the server jar (Paper, Purpur, Folia, Velocity) |
| `POST` | `/api/v1/servers/:id/update` | Install the latest stable build of the same version (old jar kept) (job) |
| `POST` | `/api/v1/servers/register` | Register an existing server directory (body: id, name, type paper\|purpur\|folia\|fabric\|vanilla\|velocity, role, dir, tmux, port, velocityName?) |
| `DELETE` | `/api/v1/servers/:id/registry` | Unregister a server from the panel (files and process are not touched) |
| `GET` | `/api/v1/wizard/options` | Data for the new-server wizard (server software, Paper versions, free ports) |
| `GET` | `/api/v1/software` | Server software craftdeck can run (type, label, proxy support, bridge, plugins/mods) |
| `GET` | `/api/v1/software/:type/versions` | Versions of a server software, newest first (Vanilla/Fabric: releases) |
| `POST` | `/api/v1/servers` | Create a new server (wizard; body: id, name, type paper\|purpur\|folia\|fabric\|vanilla, mcVersion, memory, …) (job) |
| `DELETE` | `/api/v1/servers/:id` | Remove a server: stop, unregister, archive the directory (body: confirm = id) (job) |
| `GET` | `/api/v1/servers/:id/plugins` | Installed plugins (enabled + plugins-disabled) |
| `POST` | `/api/v1/servers/:id/plugins/:file/enable` | Enable a plugin (move from plugins-disabled) – restart needed |
| `POST` | `/api/v1/servers/:id/plugins/:file/disable` | Disable a plugin (move to plugins-disabled) – restart needed |
| `DELETE` | `/api/v1/servers/:id/plugins/:file` | Remove a plugin jar (moved to ~/.craftdeck/backups/plugins) |
| `POST` | `/api/v1/servers/:id/plugins/upload` | Upload a plugin jar (multipart field "file") |
| `GET` | `/api/v1/servers/:id/modrinth/search` | Search Modrinth for fitting plugins (query: q, offset) |
| `GET` | `/api/v1/servers/:id/modrinth/:project/versions` | Fitting versions of a Modrinth project |
| `POST` | `/api/v1/servers/:id/modrinth/install` | Install from Modrinth incl. required dependencies (body: project, version?) (job) |
| `GET` | `/api/v1/servers/:id/plugins-updates` | Update check of installed jars against Modrinth (sha512) |
| `POST` | `/api/v1/servers/:id/plugins/:file/update` | Update a jar to the latest fitting Modrinth version (job) |
| `GET` | `/api/v1/servers/:id/worlds` | Worlds and dimensions (size) |
| `GET` | `/api/v1/servers/:id/worlds/gamerules` | Gamerules of a dimension (query: dim) via RCON |
| `PUT` | `/api/v1/servers/:id/worlds/gamerule` | Set a gamerule (body: dim, rule, value) |
| `GET` | `/api/v1/servers/:id/worlds/border` | World border of a dimension (query: dim) |
| `PUT` | `/api/v1/servers/:id/worlds/border` | Set the world border (body: dim, size, centerX?, centerZ?) |
| `POST` | `/api/v1/servers/:id/worlds/time-weather` | Set time and/or weather (body: dim, time, weather) |
| `POST` | `/api/v1/servers/:id/worlds/new` | New world (server stopped): body name, seed, type, generatorSettings, archiveOld |
| `POST` | `/api/v1/servers/:id/worlds/switch` | Switch level-name to an existing world (server stopped): body name |
| `POST` | `/api/v1/servers/:id/worlds/archive` | Archive a world folder (server stopped; moved to world-archive/, never deleted): body name |
| `GET` | `/api/v1/automation` | All rules with next run, last result, missed state |
| `POST` | `/api/v1/automation` | Create a rule (body: name, enabled, trigger, actions, catchUp) |
| `PUT` | `/api/v1/automation/:rule` | Update a rule |
| `POST` | `/api/v1/automation/:rule/enable` | Enable a rule |
| `POST` | `/api/v1/automation/:rule/disable` | Disable a rule |
| `POST` | `/api/v1/automation/:rule/run` | Run a rule now (job) |
| `DELETE` | `/api/v1/automation/:rule` | Delete a rule |
| `GET` | `/api/v1/cloud` | Cloud overview: nodes (RAM use), groups, tasks, services with state and players, recent events |
| `PUT` | `/api/v1/cloud/maintenance` | Network maintenance flag on/off (body: enabled) – pushed to all services; enforced by a plugin (e.g. a maintenance module) |
| `GET` | `/api/v1/cloud/nodes` | Nodes with RAM budget and use, connection of remote nodes |
| `PUT` | `/api/v1/cloud/nodes/:id` | Change a node (body: name, address, bindAddress, ramBudgetMb, portRange, rconPortRange, maxServices, servicesDir, tmuxPrefix; remote nodes: remote {host, sshPort, user, keyFile}) |
| `POST` | `/api/v1/cloud/nodes` | Add a remote node (body: id, host, sshPort, user (root: a user "craftdeck" is created), address (for the proxy), name, ramBudgetMb, portRange, rconPortRange, maxServices, dir, keyFile, bindAddress) – then put the public key on the node and install it |
| `GET` | `/api/v1/cloud/nodes/:id` | One node: settings, RAM use, connection, public key of the panel for it |
| `POST` | `/api/v1/cloud/nodes/:id/install` | Install or repair the craftdeck agent on a remote node over SSH (job) – running services are not touched |
| `POST` | `/api/v1/cloud/nodes/:id/update` | Give a remote node the program version of the panel (job; happens on its own after a panel update) |
| `POST` | `/api/v1/cloud/nodes/:id/reconnect` | Open the SSH connection of a remote node again now |
| `POST` | `/api/v1/cloud/nodes/:id/reset-host-key` | Forget the pinned SSH host key of a remote node (after it was reinstalled) – the next connection pins the new one |
| `DELETE` | `/api/v1/cloud/nodes/:id` | Remove a remote node (no tasks or services on it; body: uninstall – also stop and remove its agent, the folder on the node stays) |
| `GET` | `/api/v1/cloud/groups` | Groups |
| `POST` | `/api/v1/cloud/groups` | Create a group (body: name, templates, jvmFlags, properties, fallback, maintenance, env, restart) |
| `PUT` | `/api/v1/cloud/groups/:name` | Change a group (same fields as create) |
| `DELETE` | `/api/v1/cloud/groups/:name` | Delete a group (not used by a task) |
| `GET` | `/api/v1/cloud/tasks` | Tasks |
| `GET` | `/api/v1/cloud/tasks/:name` | One task with its services |
| `POST` | `/api/v1/cloud/tasks` | Create a task (body: TaskEntry fields; Minecraft server tasks need eula: true) |
| `PUT` | `/api/v1/cloud/tasks/:name` | Change a task (fields of TaskEntry; applies to new services and on the next start) |
| `DELETE` | `/api/v1/cloud/tasks/:name` | Delete a task (its dynamic services must be gone; static servers stay as plain servers) |
| `POST` | `/api/v1/cloud/tasks/:name/launch` | Start one more service of the task (job) – within maxServices and the RAM budget |
| `POST` | `/api/v1/cloud/tasks/:name/stop-all` | Stop all services of the task (job; dynamic ones are deleted; minServices is still enforced unless you set it to 0) |
| `GET` | `/api/v1/cloud/services` | Services with state |
| `POST` | `/api/v1/cloud/services/:id/start` | Start a service (job) |
| `POST` | `/api/v1/cloud/services/:id/stop` | Stop a service (job; dynamic services are deleted afterwards; body: warnSeconds) |
| `POST` | `/api/v1/cloud/services/:id/restart` | Restart a service (job; a dynamic service is replaced by a fresh one) |
| `POST` | `/api/v1/cloud/services/:id/delete` | Delete a stopped service (dynamic: folder removed, static: folder archived) (job) |
| `POST` | `/api/v1/cloud/services/:id/copy-to-template` | Copy a service into a template (body: template, includes[], excludes[]) (job) |
| `GET` | `/api/v1/cloud/templates` | Templates with size and use |
| `POST` | `/api/v1/cloud/templates` | Create a template (body: template "group/name", from: {serverId} \| {template}) – copies are cleaned of secrets |
| `DELETE` | `/api/v1/cloud/templates/:group/:name` | Delete a template (moved to ~/.craftdeck/archive/templates) |
| `GET` | `/api/v1/cloud/templates/:group/:name/files` | List a folder of a template (query: path) |
| `GET` | `/api/v1/cloud/templates/:group/:name/file` | Read a text file of a template (query: path) |
| `PUT` | `/api/v1/cloud/templates/:group/:name/file` | Write a text file of a template (body: path, content, expectedMtime) – backup first |
| `POST` | `/api/v1/cloud/templates/:group/:name/mkdir` | Create a folder in a template (body: path) |
| `POST` | `/api/v1/cloud/templates/:group/:name/delete` | Delete a file or folder of a template (body: path) – moved to the template backups |
| `POST` | `/api/v1/cloud/templates/:group/:name/rename` | Rename/move inside a template (body: from, to) |
| `PUT` | `/api/v1/cloud/templates/:group/:name/upload` | Upload into a template: raw body; query mode=file\|extract\|world, path, name |
| `GET` | `/api/v1/cloud/templates/:group/:name/download` | Download a template (or query path) as ZIP |
| `POST` | `/api/v1/cloud/templates/:group/:name/modrinth` | Install a Modrinth plugin into a template (body: project, version?) (job) |
| `GET` | `/api/v1/cloud/templates/:group/:name/world-check` | Check the worlds of a template (level.dat, version, layout) |
| `POST` | `/api/v1/sdk/hello` | SDK: a service connects (body: platform, modules[]) – returns its identity, network, kv and settings |
| `GET` | `/api/v1/sdk/stream` | SDK: event stream for a service (network, settings, action, kv, event, channel, send) |
| `POST` | `/api/v1/sdk/module` | SDK: register/update a module (settings schema, actions) – returns its current values |
| `POST` | `/api/v1/sdk/status` | SDK: status of the service and its modules |
| `POST` | `/api/v1/sdk/actions/:request` | SDK: result of an action |
| `POST` | `/api/v1/sdk/kv` | SDK: set a key-value entry (body: scope, scopeId, key, value) – only scopes of the service |
| `POST` | `/api/v1/sdk/event` | SDK: report an event (player.join/switch/quit from the proxy, or a plugin event) |
| `POST` | `/api/v1/sdk/channel` | SDK: publish a channel message (body: channel, data) |
| `POST` | `/api/v1/sdk/subscribe` | SDK: listen to a channel (body: channel) |
| `POST` | `/api/v1/sdk/send` | SDK: send a player to group:NAME or service:NAME (body: uuid, target) |
| `POST` | `/api/v1/sdk/setting` | SDK: change one module setting from the game (body: module, scope, key, value) |
| `POST` | `/api/v1/sdk/admin` | SDK (proxy services only): an in-game admin action of /cloud (body: actor {kind: player\|console, name}, op request {method, path, query, body} \| exec {args[]} \| audit {action, target, ok, message}, command) – recorded in the audit log |
| `POST` | `/api/v1/sdk/icons` | SDK (proxy services only): server list icons by id (body: ids[], at most 100) – returns {icons: {id: base64 PNG}} |
| `POST` | `/api/v1/sdk/bye` | SDK: the service shuts down |
| `GET` | `/api/v1/modules` | Modules reported by connected services (settings, actions, status) |
| `GET` | `/api/v1/modules/:id` | A module: descriptor (schema, actions), stored values per scope, status per service |
| `PUT` | `/api/v1/modules/:id/providers` | Set which tasks may provide the module (body: providers ["task:<name>" \| "service:<id>"]) – the first task that registers a module owns it |
| `GET` | `/api/v1/modules/:id/resolved/:service` | Values a service gets for a module (all scopes merged) |
| `PUT` | `/api/v1/modules/:id/settings` | Set module settings (body: scope network\|group\|task\|service, scopeId, values {key: value\|null}) – pushed live |
| `POST` | `/api/v1/modules/:id/actions/:action` | Run a module action (body: params, service?) – on one or all services that run it |
| `DELETE` | `/api/v1/modules/:id` | Forget a module that no service runs any more (body: settings: true also removes its stored values) |
| `GET` | `/api/v1/modules/:id/status` | Status of a module per service |
| `GET` | `/api/v1/kv/:scope` | Key-value entries of a scope (query: id) |
| `PUT` | `/api/v1/kv/:scope` | Set a key-value entry (body: id, key, value; null removes) |
| `GET` | `/api/v1/cloud/network` | Network view: services, groups, players (as the SDK sees it) |
| `GET` | `/api/v1/events` | Recent network events (query: since) – or a live stream with ?stream=1 (server-sent events) |
| `POST` | `/api/v1/players/:uuid/send` | Send a player to group:NAME or service:NAME (body: target) |
| `GET` | `/api/v1/system/version` | Running craftdeck version (id, commit) and whether its startup went through – used as health check |
| `GET` | `/api/v1/updates` | Update status: installed version, channel, available update (notes / commits), installed versions, bridges |
| `POST` | `/api/v1/updates/check` | Check the update channel now |
| `POST` | `/api/v1/updates/apply` | Install and switch to the available update (or body: version – a release tag, a commit or an installed id); restarts only the panel service (job) |
| `POST` | `/api/v1/updates/rollback` | Switch back to the previous (or body: version) installed version and restart the panel service (job) |
| `POST` | `/api/v1/updates/skip` | Do not offer this update (body: version, default the available one) |
| `PUT` | `/api/v1/updates/settings` | Update settings (body: channel, repo, repoUrl, apiBase, sourceDir, branch, intervalMinutes, autoInstall, window, prerelease, keep, skip) |
| `GET` | `/api/v1/updates/bridges` | Bridge plugin of every service compared with the one this craftdeck version ships |
| `POST` | `/api/v1/updates/bridges/:id` | Update the bridge of a service (body: mode now\|on-restart\|cancel, warnSeconds) – "now" restarts it with the usual warning (job) |
| `POST` | `/api/v1/updates/rolling/:task` | Replace the dynamic services of a task that run an outdated bridge (empty first, new service before the old one stops; body: warnSeconds) (job) |
| `GET` | `/api/v1/setup` | Setup state: done, EULA accepted, proxy (port, addresses), lobby, what is still missing |
| `POST` | `/api/v1/setup/proxy` | Create and start the default proxy (body: port, default 25565 or the next free one) – only when there is no proxy (job) |
| `POST` | `/api/v1/setup` | Finish the setup (body: eula: true, proxyPort, lobbyMemory, createProxy) – creates what is missing: default proxy, lobby group/template/task (job) |
| `GET` | `/api/v1/permissions` | Permissions status: enabled, LuckPerms version, storage (without password), per service: jar, context, LuckPerms live |
| `PUT` | `/api/v1/permissions/settings` | Change permission settings (body: enabled, storage {type, address, database, username, credentialsFile}, messaging, syncMinutes, password) – applied on the next start of each service |
| `GET` | `/api/v1/permissions/luckperms/latest` | Newest LuckPerms releases on Modrinth (paper, velocity) |
| `POST` | `/api/v1/permissions/luckperms` | Use a LuckPerms version (body: version, default the newest) – downloaded (sha512) and installed on the next start of each service |
| `POST` | `/api/v1/permissions/container` | Create a PostgreSQL container (Docker) for LuckPerms on 127.0.0.1 (body: port, default 5432 or the next free one) (job) |
| `GET` | `/api/v1/permissions/overview` | LuckPerms on the proxy: server, version, messaging, groups (weight, prefix, parents), tracks |
| `GET` | `/api/v1/permissions/groups/:group` | A group: nodes with contexts and expiry, weight, display name |
| `GET` | `/api/v1/permissions/users` | Players with groups or own nodes |
| `GET` | `/api/v1/permissions/users/:user` | A player (name or UUID): primary group, groups, own nodes |
| `GET` | `/api/v1/permissions/who` | Who has a node (query: node) – groups and players with it, groups that inherit it |
| `GET` | `/api/v1/permissions/check` | Effective value of a node for a player on every running service (query: user, node) – proxy and each Paper service ask their own LuckPerms |
| `POST` | `/api/v1/permissions/apply` | Change permissions through LuckPerms on the proxy (body: op + fields, e.g. {op:"group.node.set", group, node, value, contexts:{server}, duration}) |
| `GET` | `/api/v1/proxy/placeholders` | Placeholders for server list, tab list and maintenance texts: built-in ones and the ones plugins report |
| `GET` | `/api/v1/proxy/icons` | Server list icons (id, name, bytes, created, used by the stored settings, data = base64 PNG); icons nothing uses are removed after a day |
| `PUT` | `/api/v1/proxy/icons` | Upload a server list icon: raw body, a 64×64 PNG of at most 20 KB (the panel scales other images before); query name – returns its id for motd.icons, motd.variants[].icon and maintenance.icon |
| `PUT` | `/api/v1/proxy/icons/:id` | Rename a server list icon (body: name) |
| `DELETE` | `/api/v1/proxy/icons/:id` | Delete a server list icon (refused while a stored setting uses it) |
| `GET` | `/api/v1/mcp` | MCP server: on/off, endpoint URLs, the permission catalogue (with tools and limits), tokens (without secrets), known targets |
| `PUT` | `/api/v1/mcp` | Switch the MCP server on or off (body: enabled) |
| `POST` | `/api/v1/mcp/tokens` | Create an MCP token (body: name, permissions {id: {targets?, limits?}}, expires?, enabled?) – the token is returned once |
| `PUT` | `/api/v1/mcp/tokens/:id` | Change an MCP token (body: name, permissions, expires, enabled) – applies to its next request |
| `POST` | `/api/v1/mcp/tokens/:id/regenerate` | New secret for an MCP token (same permissions; the old one stops working) – returned once |
| `DELETE` | `/api/v1/mcp/tokens/:id` | Delete an MCP token (it stops working at once) |
| `GET` | `/api/v1/backups` | Backups: targets, plans (next and last run), safety settings, recent runs, warnings |
| `GET` | `/api/v1/backups/types` | Kinds of targets and their fields, include shortcuts, default excludes, the retention preset |
| `POST` | `/api/v1/backups/targets` | New target (body: name, type, path, options, secrets, key?): tested, repository created (job) |
| `PUT` | `/api/v1/backups/targets/:id` | Change a target (body: name, path, options, secrets – empty secrets are kept) (job) |
| `DELETE` | `/api/v1/backups/targets/:id` | Remove a target from craftdeck (its backups stay where they are; the key is kept in the archive) |
| `POST` | `/api/v1/backups/targets/:id/test` | Write, read and delete a test file at the target |
| `POST` | `/api/v1/backups/targets/:id/check` | Check the repository of a target (body: readData – also read 5 % of the data) (job) |
| `POST` | `/api/v1/backups/targets/:id/refresh` | List the backups at the target again |
| `GET` | `/api/v1/backups/targets/:id/kit` | Recovery kit of a target: settings, credentials and the key of its repository (keep it somewhere else!) |
| `POST` | `/api/v1/backups/targets/:id/kit-confirmed` | Mark the recovery kit of a target as stored safely |
| `POST` | `/api/v1/backups/targets/:id/reset-host-key` | SFTP: forget the pinned host key (the next test pins the new one) |
| `POST` | `/api/v1/backups/kit` | Import a recovery kit (body: the kit) – the target with its key, e.g. on a new installation (job) |
| `POST` | `/api/v1/backups/plans` | New plan (body: name, sources, include, exclude, mode, compression, targets, schedule, retention, consistency) |
| `PUT` | `/api/v1/backups/plans/:id` | Change a plan |
| `DELETE` | `/api/v1/backups/plans/:id` | Delete a plan (its backups stay at the targets) |
| `POST` | `/api/v1/backups/plans/:id/run` | Run a plan now (body: sources – only these of its sources) (job) |
| `POST` | `/api/v1/backups/retention-preview` | What a retention keeps with a schedule (body: retention, cron, timezone): number of backups and the oldest |
| `GET` | `/api/v1/backups/runs` | Backup and restore runs (query: plan, source, target, kind, limit, before) |
| `GET` | `/api/v1/backups/snapshots` | Backups at the targets as last listed (query: source, target, refresh=1 lists the targets again) |
| `GET` | `/api/v1/backups/files` | One folder of an incremental backup (query: target, snapshot, path) |
| `GET` | `/api/v1/backups/download` | Download a backup: an incremental one (or a folder/file of it) as ZIP, an archive as it is (query: target, snapshot, path) |
| `POST` | `/api/v1/backups/restore` | Restore a backup (body: target, snapshot, paths, start, warnSeconds, safety, into): servers are stopped, backed up first and started again (job) |
| `PUT` | `/api/v1/backups/safety` | Safety backups before risky actions (body: enabled, target, keepLast, minIntervalMinutes, on) |
| `POST` | `/api/v1/backups/safety/seed` | A first safety backup of every static server now (body: servers – only these) (job) |
| `POST` | `/api/v1/backups/oauth/start` | Sign in to a cloud drive (body: type drive\|onedrive\|dropbox, clientId, clientSecret): the address to open |
| `POST` | `/api/v1/backups/oauth/finish` | Finish the sign-in (body: session, redirect – the address the browser was sent to): the token for the new target |
| `POST` | `/api/v1/backups/oauth/cancel` | Cancel a sign-in |
| `GET` | `/api/v1/servers/:id/web` | Web pages of a server: the TCP ports its process listens on (besides game/RCON), whether they answer HTTP, who may open them, and the web port settings |
| `PUT` | `/api/v1/servers/:id/web/:port` | Who may open a web page of the server (body: auth panel\|password\|public\|off\|default, password (for auth password), for: server\|task – a setting for the task applies to all its services) |
| `POST` | `/api/v1/web/ticket` | A one-time link (60 s) that logs the browser in for web pages with "panel password" access and opens one (body: to = /<server or task>/<port>/…; answer: url, relative to the web port) |
| `GET` | `/api/v1/webs` | Web pages of all servers (ports, HTTP, who may open them) and the web port settings |
