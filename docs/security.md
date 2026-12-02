# Security model

craftdeck controls game servers – whoever can use it can run console commands. It is built for a private network
(your LAN and/or a VPN such as Tailscale) and is **not meant to be exposed to the internet**.

## Network

- **Bind addresses:** the panel only listens on the addresses in `panel.bind` (IPs or interface names such as
  `wlan0`, `eth0`, `tailscale0`; interfaces that come up later are picked up within 15 s). Never use `0.0.0.0` on a
  machine with a public address or port forwarding.
- **IP allowlist:** a second check on every request (`panel.allowlist`, CIDR). Default: loopback, the private ranges
  (10/8, 172.16/12, 192.168/16), the carrier-grade NAT range used by Tailscale (100.64/10), IPv6 ULA and link-local.
- **Host header check:** requests must use a known host (bind IPs, local addresses, `allowedHosts`) – this blocks DNS
  rebinding attacks from websites you visit.
- Do not route the panel through game tunnels (e.g. playit.gg) or public reverse proxies.

## Requests

- **CSRF:** every API request from a browser must carry the `x-craftdeck-csrf` header matching the `craftdeck_csrf`
  cookie (double submit, `SameSite=Strict`). Cross-site pages can neither read the cookie nor send the header. Only
  read-only endpoints that EventSource/links must open (console stream, download) are exempt. Requests with an
  `Origin` header from another host are rejected.
- **Optional password:** off by default (access is limited by the network rules above). When enabled, the password is
  stored as a bcrypt hash (cost 12) in `~/.craftdeck/config.json`; logins create an HttpOnly, `SameSite=Strict`
  session cookie; 5 wrong attempts per minute and IP are throttled.
- **API token:** the CLI uses `Authorization: Bearer <token>` from `~/.craftdeck/api-token` (mode 600). Rotating it in
  the settings invalidates the old one.
- **Service tokens:** every service gets its own random token in `.craftdeck/service.json` (mode 600) on every start;
  the node only stores its sha256 hash. Service tokens are accepted on `/api/v1/sdk/*` only – a service can never
  call the admin API. What a service may do there is described in the [trust model](concepts.md#trust-model).
- **MCP tokens:** the MCP server at `/mcp` (off by default) only accepts MCP tokens – never the API token or a browser
  session – and MCP tokens are refused everywhere else. Each token has its own permissions (one per tool, optionally
  limited to servers, tasks, modules … and by limits on each call: which gamerule and value, which players, game
  modes, durations, console command and path patterns); a tool it may not use is not even listed. Limits fail closed
  (a required limit that is missing or permissions that cannot be read allow nothing). Files are opened once and
  checked on the path of the opened file, so a symlink cannot lead outside the allowed paths. Only the
  sha256 hash is stored; tokens can expire and be disabled, regenerated or deleted. Refused calls are audited as
  `mcp.denied`. Writing files, plugins, JVM flags, templates, settings, tokens and updates are not available through
  MCP. See [mcp.md](mcp.md).
- **Module ownership:** a module id is bound to the task that registered it first (stored on the node). Services of
  other tasks cannot take it over; an admin has to add their task as a provider.
- **Security headers:** `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, same-origin COOP/CORP.

## Web pages of the servers

- Web pages of plugins (maps, statistics …) are served on a **port of their own** (`web.port`, default panel port + 1,
  on the panel's bind addresses), never below the panel's address: a script of a page cannot read the panel or use
  its API (other origin; the panel refuses foreign `Origin`s, answers no CORS, the CSRF header cannot be sent
  cross-origin, the session cookie is HttpOnly). See [web.md](web.md).
- Only TCP ports the server's own java process listens on, never its game or RCON port, nothing else on the machine;
  services on remote nodes through the agent (agent token, only ports of its services).
- Who may open a page is set per port: panel users (default; without a panel password only the addresses of the
  panel's allowlist, whatever `web.allowlist` says), an own password (bcrypt), everybody, or nobody.
- The panel password is never asked for on the web port: panel users get a one-time link from the panel (60 s, once).
  Logins are signed grants for the web pages only (never a panel session; a new password ends them) in HttpOnly,
  `SameSite=Lax` cookies; the panel's session cookie is not accepted there. Login pages cannot be framed and keep no
  opener (`X-Frame-Options: DENY`, `frame-ancestors 'none'`, COOP `same-origin`); 5 wrong page passwords per minute
  and address are refused.
- Cookies of the panel and of the web port never reach a page; a page cannot set them, and `Clear-Site-Data` /
  `Service-Worker-Allowed` of pages are dropped. Host check and IP allowlist (`web.allowlist`, default the panel's) as
  on the panel. All pages share the web port's origin and are not isolated from each other – give pages of untrusted
  plugins "Nobody".

## What the panel may touch

- **Files:** only inside registered server directories, resolved with `realpath` (no `..`, no symlinks pointing
  outside), only text/config files, max 2 MB. Every write makes a backup in `~/.craftdeck/backups/files/…` first.
  `forwarding.secret`, `*.env` files and `.craftdeck/service.json` cannot be read or downloaded through the panel.
  The file manager (upload, new folder, rename, delete) works under the same rules: secret files cannot be
  uploaded, renamed or deleted, the server directory itself cannot be deleted or moved, a replaced file is backed up
  first, and a deleted file or folder is moved to `~/.craftdeck/backups/files/<server>/` instead of being removed.
  The world of a running server cannot be deleted or moved. A folder downloaded as ZIP leaves out secret files.
- **Templates** never contain secrets: copying a server into a template skips `*.env`, `forwarding.secret` and
  `.craftdeck/`, uploads with such names are refused, and ZIP/world uploads are unpacked zip-slip safe with size and
  entry limits.
- **No shell:** the console sends Minecraft commands to the server (tmux `send-keys -l`, literal text) or to RCON.
  Line breaks are rejected, so one request is always one command.
- **Inputs that become commands** (player names, gamerules, world names, JVM flags, task/group/template names,
  module settings) are validated with strict patterns or against the module's settings schema.
- **Downloads** (server jars, Modrinth plugins and mods – also into templates) only from `fill-data.papermc.io`,
  `api.purpurmc.org`, `piston-data.mojang.com`, `maven.fabricmc.net` and `cdn.modrinth.com`, with mandatory
  verification against the hash the source publishes (Fill and the Fabric installer: sha256, Modrinth: sha512,
  Mojang: sha1, Purpur: md5 – Purpur publishes nothing stronger) before the file is moved into place. The shared jar
  cache is only filled with verified files. The Fabric installer then fetches the loader libraries from Fabric's own
  maven itself. The User-Agent contains no personal data.
- **Destructive actions** never delete your data: removed servers, templates, worlds and plugins are moved to
  `~/.craftdeck/archive`, `world-archive/` or `~/.craftdeck/backups`. Only dynamic services (fresh copies of their
  templates) are deleted when they stop – use deployments to keep files from them.

## Game servers

- Backend servers bind to `127.0.0.1` and require Velocity's modern-forwarding secret; the secret lives in
  `forwarding.secret` (mode 600) and reaches Paper through `PAPER_VELOCITY_SECRET` (Paper copies it into
  `paper-global.yml`, keep that file at mode 600 – the generated `start.sh` does).
- RCON only listens on `127.0.0.1`; its password stays in `server.properties` (mode 600). Minecraft binds RCON to the
  same address as the game port, so servers that players reach directly on all interfaces (vanilla, wizard servers
  outside the proxy) get **no RCON** – the panel sends commands to their console (tmux), the output is in their log.
- Services of dynamic tasks get a fresh random RCON password per service (in their `server.properties`, mode 600).
- The bridge's plugin channel `craftdeck:bridge` is only used between backend and proxy; messages sent by clients on
  it are dropped by the proxy.
- Credentials your plugins need (databases …) belong into environment files referenced by a task's `envFiles`
  (mode 600, sourced by `start.sh`), never into templates, settings or the key-value store.

## Permissions

- The LuckPerms database password lives only in the password file (`secrets/…`, mode 600); services get it by
  sourcing that file from `.craftdeck/env` (mode 600) – it is never written into `config.json`, templates or plugin
  configs. The optional database container listens on `127.0.0.1` only.
- Permission changes from the panel/CLI/API go through the LuckPerms API on the proxy (audited as
  `permissions.change`); craftdeck never writes into the LuckPerms tables itself.
- LuckPerms jars come from Modrinth with sha512 verification.

## Updates

- craftdeck only updates its own program folder (`versions/<id>`, `current`); the network folder is never changed by
  an update except for the database snapshot in `backups/updates/` that makes an automatic rollback possible.
- Release packages must match the `SHA256SUMS` of their release; downloads only from the GitHub API host and GitHub's
  asset hosts. `source` / `branch` builds run code from the checkout or branch the admin configured – only use code
  you trust. Builds run as your user in their own systemd scope.
- A new version is smoke-tested against copies of config and database before it becomes active; the restart helper
  only restarts the panel's own systemd service and goes back automatically when the health check fails.
- Bridge jars in static services are never swapped while they run and never without the admin's decision.
  See [updates](updates.md).

## Remote nodes

- The panel reaches a [remote node](nodes.md) only over SSH: its own ed25519 key per node, the node's host key pinned
  at the first connection and checked on every one after (`StrictHostKeyChecking=yes`, no user SSH config, no SSH
  agent). As root, the installation creates a user `craftdeck` for the agent and the servers.
- The node agent listens on `127.0.0.1` only and accepts nothing without its agent token (mode 600 on both machines);
  it answers only its own routes and the server pages of its services, and opens connections (CONNECT) only to ports
  its services listen on (web pages).
- From a node, the panel machine is reachable only through the node's tunnel, and there only `/api/v1/sdk/*` with
  the token of a service of that node. A compromised node cannot use the panel's API, UI or API token.
- A node gets what its services need: the forwarding secret, the LuckPerms database credentials (while permissions
  are on; the database is reached through the tunnel, it is not opened to the network) and the `envFiles` of its
  tasks. Answers of an agent are data for the panel: paths it reports are checked, files it stages come back without
  symlinks or devices.
- Downloads of the installation (Node.js, Eclipse Temurin) are checked against the SHA-256 that nodejs.org and the
  Adoptium API publish.

## Backups

- Credentials of backup targets are only in `secrets/backup/rclone.conf` (mode 600; passwords in rclone's obscured
  form), the keys of the restic repositories in `secrets/backup/<target>.key` (mode 600) – never in `config.json`, API
  answers, the audit log or MCP. The recovery kit (credentials and key of one target) is only given out on request,
  each download is in the audit log.
- Incremental backups are encrypted with the target's key (restic, AES-256); archives are not. "craftdeck itself"
  (secrets, API token, node keys, backup keys) can therefore only be backed up incrementally.
- restic and rclone are downloaded from GitHub / downloads.rclone.org and checked against a SHA-256 fixed in craftdeck;
  they run with an environment of their own (the key only as an environment variable, never on a command line).
- SFTP targets: the host key is pinned on the first connection (`ssh-keyscan`) and checked on every one after.
- Services on remote nodes back up directly to S3/SMB/SFTP/WebDAV targets into a repository of their own
  (`restic-node-<node>`, own key): the agent gets the target's credentials and that key for one run only and removes
  them afterwards (also left-overs after a restart). A node never gets the key of the panel's repository – it can
  neither read the panel's backups (`craftdeck` holds the API token and node keys) nor add snapshots the panel would
  restore. With the target's credentials it can still delete files there and read unencrypted archives: give
  less-trusted nodes their own target. Local folders and cloud drives are written only by the panel.
- Archives are signed (HMAC-SHA256 over path and content, key derived from the writer's repository key) and checked
  before a restore; changed, foreign or moved archives are refused. Backups a node wrote are only restored into that
  node's servers; the panel's backups reach node servers through the panel, so no panel key goes to a node. A recovery kit is checked on import: only the rclone options craftdeck
  itself uses for that kind of target are taken over (no command options like `ssh` or `bearer_token_command`).
- Restores replace only what the backup holds, after a safety backup of the current state (or the replaced files go to
  `archive/restore-replaced/`). Paths of restores are relative and checked to stay inside the server folder.
- Safety backups before updates, plugin installs and restores are checked in the API itself – the same for panel,
  CLI, automation, MCP and `/cloud exec`; when the safety backup fails, the action does not run.

## Processes

- The panel runs as your user (systemd user service, `NoNewPrivileges`, 400 MB memory limit).
- Servers run in tmux sessions outside the panel's cgroup (`systemd-run --scope`), so restarting or crashing the panel
  never stops a server. Heavy one-off work (Paperclip patching) also runs in its own scope.

## Reporting

Please report vulnerabilities privately through GitHub's security advisories of this repository.
