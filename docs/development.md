# Development

```
panel/      Nuxt 4 app: UI (app/), API and cloud manager (server/), CLI (cli/craftdeck.mjs)
sdk/        Java SDK for plugins (API only, no dependencies besides Gson at runtime)
bridge/     bridge plugins: paper/ (CraftdeckBridge) and velocity/ (craftdeck-bridge), both contain the SDK runtime
scripts/    install.sh, systemd unit template, release.sh
test/       CLI test, panel E2E test, screenshots, a tiny Minecraft test client and a cloud scenario
docs/       documentation
```

## Building

```sh
cd panel && pnpm install && pnpm dev          # UI + API on http://localhost:3000 (uses ~/.craftdeck unless CRAFTDECK_HOME is set)
npx nuxt build                                # production build in panel/.output (started by panel/bin/server.mjs)
node cli/craftdeck.mjs help

scripts/install.sh --home /tmp/net --prefix /tmp/prog --service craftdeck-dev --no-cli --port 8430   # a full install of the checkout
./build.sh                                    # sdk/dist/craftdeck-sdk-<v>.jar, dist/CraftdeckBridge-<v>.jar, dist/craftdeck-bridge-velocity-<v>.jar
PAPER_LIBS=/path/to/paper/libraries VELOCITY_JAR=/path/to/velocity.jar ./build.sh bridge-paper   # use existing jars
scripts/release.sh                            # release/: tarball with the prebuilt panel, jars, SHA256SUMS
```

The Java parts are built with plain `javac --release 21` and `jar` – no Gradle. Without `PAPER_LIBS` /
`VELOCITY_JAR`, `build.sh` downloads Paper and Velocity once into `.cache/` (PaperMC Fill API, sha256 verified).

## A test node

Never test against a production network. A second node on the same machine is cheap – it only needs its own
`CRAFTDECK_HOME`, panel port and port ranges:

```sh
export CRAFTDECK_HOME=/var/tmp/cd-test/home
mkdir -p $CRAFTDECK_HOME
# first start creates config.json and the API token; then set the port and a separate port range
(cd panel && node bin/server.mjs) &         # stop it again after the first start
node panel/cli/craftdeck.mjs settings get   # works with CRAFTDECK_HOME set
```

In `$CRAFTDECK_HOME/config.json` set `panel.port` (e.g. `8421`), `panel.bind: ["127.0.0.1"]` and give the node
(`cloud.nodes[0]`) its own `portRange` / `rconPortRange` and `servicesDir`. tmux session names of services include a
short hash of `CRAFTDECK_HOME`, so two nodes on one machine never collide. Then set up a test proxy (offline mode,
`bind = "127.0.0.1:25599"`, modern forwarding with its own secret, the Velocity bridge), a static `Main` task and a
dynamic `Lobby` task as in the [quickstart](quickstart.md). Copy `dist/*.jar` into `$CRAFTDECK_HOME/bridge/` so new
services get the Paper bridge.

## Tests

| Test | What it covers |
|---|---|
| `CRAFTDECK_HOME=<test home> test/cli-test.sh "node panel/cli/craftdeck.mjs"` | every CLI command once; creates and removes its own group, template, task, service and a standalone server |
| `PLAYWRIGHT=<path to playwright> node test/panel-e2e.mjs http://127.0.0.1:8421` | the panel in a headless browser: dashboard, cloud, module settings, console, files, plugins, wizard, automation |
| `CRAFTDECK_HOME=<test home> TEST_PORT=25599 python3 test/scenario_cloud.py` | with the Minecraft test client (`test/mctest.py`, protocol of Minecraft 26.3, offline mode only): join → fallback lobby, player tracking, sending, crash of a static service (restart policy, fallback of its players), `/stop` in a dynamic service (replacement), autoscaling up and down, panel restart without stopping servers |
| `node test/web-test.mjs [--keep]` | web pages of the servers on an own test panel (a small java process plays a server with a web page): offered ports (never game/RCON), logins (panel password, panel session of the same host, own password, public, off), what reaches the page (no panel cookies, forwarded headers, bodies) and what comes back (cookies and redirects with the prefix, dropped headers), WebSockets, task addresses, host/allowlist checks, the panel API refusing the web port's origin |
| `python3 test/scenario_node_web.py [--keep]` | web pages of a server on a remote node (private sshd as in `scenario_nodes.py`): ports reported by the agent, HTTP and WebSocket through the SSH tunnel, the agent's CONNECT only with its token and only to ports of its services |
| `python3 test/scenario_nodes.py [--keep]` | remote nodes on one machine (a private sshd plays the node, own test panel, nothing of a production network): installation over SSH (refused without the key, host key pinned), what may reach the agent and what a node may reach on the panel, a dynamic service on the node bound to all interfaces (templates by rsync, RCON off and command output from the console, LuckPerms address and database through the tunnel, files, download, console stream, bridge through the tunnel), a crash (replaced), the agent away (unreachable, nothing decided, same process afterwards), a panel restart, a deployment back into the template, removal of the node |
| `CRAFTDECK_HOME=<test home> TEST_PORT=25599 python3 test/scenario_static_proxy.py` | a static Paper task created by craftdeck is registered at the proxy (velocity.toml untouched), a player is sent there, unregistered on stop, registered again on start |
| `CRAFTDECK_HOME=<home> PROXY_PORT=25565 python3 test/checks.py` | MOTD ping, online mode of the proxy, every Paper backend refuses direct connections |
| `test/update-test.sh setup source bridges broken crash ui rollback release branch cleanup` | the self-update end to end on its own test installation (own program folder, network folder, systemd service and port, scratch git clone): source update with the service running on, rolling bridge replacement, a broken build, a version that fails after the restart (automatic rollback + database restore), banner and buttons in the browser, manual rollback, a release from a fake GitHub (tampered package rejected), the branch channel |
| `node test/screenshots.mjs http://127.0.0.1:8421 docs/screenshots` | README screenshots (personal data is replaced before the shot) |
| `node --experimental-strip-types --no-warnings test/unit/yaml-edit.ts [folder with .yml files]` | the edits of the panel's YAML editor change only the edited spot (comments, quoting, indentation stay), SnakeYAML booleans, CRLF; with a folder also every key, value and list of real config files |
| `node --experimental-strip-types --no-warnings test/unit/template-globals.ts` (after `pnpm install` in `panel/`) | no template of the panel calls a browser global (`confirm`, `alert`, `window` …) that Vue resolves on the component instead of `window` – the check itself is tested with small components first |
| `node --experimental-strip-types --no-warnings test/unit/cli-tracks.ts` | what `perms track … create/delete/append/remove/insert` sends, refused positions, the proxy's message and a refusal (exit code) are printed |
| `node --experimental-strip-types --no-warnings test/unit/exec-policy.ts` | which CLI commands `/cloud exec` may run in game |
| `node --experimental-strip-types --no-warnings test/unit/cli-paths.ts` | what the CLI puts into API paths cannot lead to another route: every id is one encoded segment (`/`, `?`, `#`, `%`, `\` in it), `.`/`..` ids and wrong icon ids are refused – the CLI talks to a local server that records the requests |
| `node --experimental-strip-types --no-warnings test/unit/mcp-modules.ts` | the module checklist of the MCP token editor: ticks are stored with the same meaning (also rules of 0.7/0.8 with targets and keys), rules the list cannot show are kept, nothing ticked is never stored |
| `node --experimental-strip-types --no-warnings test/unit/mcp-policy.ts` | MCP token permissions: validation of what the panel sends (also the 0.6 form), targets, every kind of limit on a call (gamerules, players, protected players, durations, ranges, console command and path patterns …), the conversion of 0.6 permissions and how stored rows are read after a rollback, masked credentials |
| `./build.sh bridge-velocity && java -cp "dist/craftdeck-bridge-velocity-1.0.0.jar:.cache/velocity.jar" test/unit/SendRequestTest.java` | the proxy bridge's answer to `player.send` for every Velocity connection status – only an arrived player is ok – and what the player sees |
| `./build.sh bridge-velocity && java -cp "dist/craftdeck-bridge-velocity-1.0.0.jar:.cache/velocity.jar" test/unit/SdkRequestThreadsTest.java` | the SDK against a fake node: slow requests (`player.send`) run side by side and never hold up others, other requests run in order, `sendPlayer` does not stall when the node asks the same proxy, unknown ops and failing handlers are answered |
| `node --experimental-strip-types --no-warnings test/unit/player-send.ts` | the panel's decision when sending a player: the proxy that has the player decides, unknown/unreachable targets, a bridge from before `player.send` gets the old send (unconfirmed), no proxy and timeouts are never ok |
| `CRAFTDECK_HOME=<test home> node test/mcp-test.mjs [server] [other-server]` | the MCP server end to end as a client: on/off, which tokens are accepted where, the protocol (initialize, notifications, batches, errors), tools per token, refused tools/servers/commands/files (and their audit entries), limits on a real server (gamerules, time, weather, world border, kick, game mode, warnings, LuckPerms, broadcasts), start/stop with jobs, whitelist add/remove, masked credentials, symlinks, changed and regenerated tokens |
| `node --experimental-strip-types --no-warnings test/unit/server-list.ts` | the server list rules of the panel's preview (days, times, dates also across new year, players, addresses, client versions, placeholder conditions, priorities) against `test/fixtures/server-list-cases.json` |
| `./build.sh bridge-velocity && java -cp "dist/craftdeck-bridge-velocity-1.0.0.jar:.cache/velocity.jar" test/unit/ServerListRulesTest.java` | the same cases against the rules of the proxy bridge – both must give the same answers |
| `./build.sh bridge-velocity && java -cp "dist/craftdeck-bridge-velocity-1.0.0.jar:.cache/maven/api-5.4.jar" test/unit/TrackOpsTest.java` | changes of LuckPerms tracks in the proxy bridge (`track.insert`/`append`/`remove`) with a fake track: moving up/down/to the ends, inserting new groups, positions outside the track change nothing, a failed insert restores the order, appending a group that is in the track and removing one that is not are errors, the position of a request (JSON doubles, strings, refused values) |
| `CRAFTDECK_HOME=<test home> PROXY_PORT=25599 python3 test/scenario_serverlist.py` | the server list end to end with real status pings against a test proxy (bound to 127.0.0.1): icon uploads (size, format, duplicates), texts and icons with conditions and priorities, own icon/hover of a text, addresses, client versions, time windows and the time zone, the three modes, maintenance icon, icons cached by the bridge, deleting |
| `node --experimental-strip-types --no-warnings test/unit/software.ts` | memory sizes the node and the panel accept (`512M`, `2g`, `1536 MB` …), the server software registry (proxy support, bridge, plugins/mods per type) |
| `./build.sh bridge-velocity && java -cp "dist/craftdeck-bridge-velocity-1.0.0.jar:.cache/velocity.jar" test/unit/ServiceSyncTest.java` | which services the proxy bridge registers: static like dynamic, also those of remote nodes (with the node's address), not vanilla/the proxy/stopped or unreachable ones, never twice when velocity.toml has them (same name, same address under another name, other case), velocity.toml entries never changed or removed, re-registering after a stop or a port change |
| `CRAFTDECK_HOME=<test home> RCLONE=<rclone> [SMB=user:pass@host:port/share] node test/backup-test.mjs` | backups end to end on a test panel: targets (local, S3/WebDAV/SFTP as fake servers of `rclone serve`, optionally SMB), wrong credentials refused, both modes, only changes stored, retention, browsing, downloads, partial/full restores ("only what the backup holds is replaced"), safety backups before restores and world switches, MCP (allowed/refused plans, no restore tool), recovery kit export/import (wrong key refused), no credentials in config.json/API/audit log |
| `python3 test/scenario_node_backups.py [--keep]` | backups of a static Paper service on a remote node (private sshd as in `scenario_nodes.py`): directly from the node to SFTP, through the panel's mirror to a local folder, saving paused on the running server, no credentials left on the node, restores both ways with safety backups and the server started again |
| `RESTIC=<restic> node --experimental-strip-types --no-warnings test/unit/backup-retention.ts` | GFS retention: fixed cases (ISO weeks, new year, time zones, gaps, the oldest backup) and the same decisions as `restic forget` on a scratch repository with 90 backups at chosen times |
| `RESTIC=<restic> node --experimental-strip-types --no-warnings test/unit/backup-select.ts` | what a backup takes: `@worlds`/`@plugins`/`@configs`, globs, excludes, refused paths; restic (paths + `--exclude`) and archives (tar list) take exactly the same files |

`mctest.py` speaks just enough of the protocol for these tests (login, configuration, play: chat, commands, entity
and block updates, boss bars). Use it only against a proxy in offline mode that is bound to 127.0.0.1.

## Conventions

- English everywhere: code, comments, logs, error messages, UI, docs. UI strings live in
  `panel/app/locales/messages.ts`.
- Conventional commits (`feat(cloud): …`, `fix(bridge): …`, `docs: …`).
- No personal data in the repository: no real player names, UUIDs, IP addresses, home paths, host names or tokens –
  also not in screenshots, tests or examples.
- The core has no game logic. If a feature only makes sense for one kind of network, it belongs into a plugin that
  uses the SDK.
