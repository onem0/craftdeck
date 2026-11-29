# Quickstart

A fresh installation is a working network: a **proxy** starts by itself, and after you accept the Minecraft EULA a
**lobby** starts behind it. It works on any Linux machine with systemd (x86_64 or ARM64). The terms are explained in
the [concepts](concepts.md).

```
players ─► proxy (Velocity, static task "Proxy", :25565) ──► lobby-1, lobby-2 … (dynamic task "Lobby", fallback)
                                                        └──► your other servers (optional, step 5)
```

## 1. Requirements

- Node.js ≥ 22.13 (24 recommended), `tmux`, `curl`, `python3`
- Java 25 for Paper 26.x / Velocity 4.x (`java -version`)
- Optional: Docker (a database container for [permissions](permissions.md)), `pnpm` when you build from source

## 2. Install

From a release (prebuilt):

```sh
sha256sum -c SHA256SUMS --ignore-missing          # next to the downloaded files
tar -xzf craftdeck-0.4.0.tar.gz && cd craftdeck-0.4.0
scripts/install.sh --home ~/network --bind "127.0.0.1"   # add a LAN interface (e.g. eth0) or tailscale0 if you need it
```

From source: `git clone … && cd craftdeck && scripts/install.sh --home ~/network`.

`--home` is the network folder (`CRAFTDECK_HOME`: config, database, templates, services …; default `~/.craftdeck`);
the program goes to `~/.local/share/craftdeck` (see [updates](updates.md)). The installer creates the systemd user
service `craftdeck` and the CLI `~/.local/bin/craftdeck`. To start it at boot without a login:
`sudo loginctl enable-linger $USER`. The panel is for your LAN/VPN only – never bind it to a public address.

## 3. Open the panel – the proxy is already starting

Open `http://127.0.0.1:8420` (or the address you bound). On the first start of an empty network craftdeck creates
the **default proxy** by itself:

- Velocity, newest stable version (PaperMC Fill API, sha256 verified), in `services/static/proxy`
- port **25565** – or the next free port if 25565 is taken (the panel shows which one)
- online mode, modern forwarding with a generated secret in `secrets/forwarding.secret` (mode 600), the craftdeck bridge
- a **static** task `Proxy` (group `proxy`, 1 service, autostart): its `velocity.toml`, secret and plugin data stay
  where they are across restarts and updates.

## 4. Finish the setup: EULA, port, lobby → connect

The dashboard shows **Finish the setup**. The dialog asks for

- the **Minecraft EULA** (https://aka.ms/MinecraftEULA) – craftdeck never accepts it for you,
- the proxy port (change it here if you need another one),
- the memory of a lobby service,

and then creates the **lobby**: group `lobby` (fallback – players land there), template `lobby/default` and a dynamic
task `Lobby` (Paper, newest stable version, min. 1 service, more when it gets full). It shows the address players
connect to, e.g. `192.168.1.20:25565`.

The same from the command line:

```sh
craftdeck setup                        # asks for the EULA, port and memory
craftdeck setup --eula --proxy-port 25565 --lobby-memory 1G
```

Join with Minecraft: you land on `lobby-1`. `/hub` brings you back from anywhere. Fill the lobby with your own
plugins and world in the template (panel → Cloud → Templates: file browser, ZIP/world upload, Modrinth); new lobby
services are built from it.

**Networks without a proxy** (installed before 0.4, or the proxy was removed): the panel shows **No proxy configured**
with a button that opens the same dialog. Nothing is created without you.

## 5. Optional: your main server, permissions, proxy texts

**Adopt an existing Paper server** in place (nothing is moved or copied) or create one with the wizard
(panel → Servers → New):

```sh
craftdeck server register --id main --type paper --role main --dir ~/minecraft --tmux main --port 25567
craftdeck cloud group create main
craftdeck cloud task create Main type=paper version=26.3 memory=4G 'groups=["main"]' static=true staticServiceId=main \
  'restart={"mode":"on-crash","maxRestarts":3,"windowMinutes":10}' --eula
```

Behind the proxy it needs `online-mode=false`, `server-ip=127.0.0.1` and Velocity forwarding in
`config/paper-global.yml` (`proxies.velocity.enabled: true`, the secret from `PAPER_VELOCITY_SECRET`); the wizard
does that. Add it to the `[servers]` of the proxy's `velocity.toml` under its id, copy
`~/.local/share/craftdeck/current/dist/CraftdeckBridge-*.jar` into its `plugins/`, and add
`[ -f .craftdeck/env ] && { set -a; . ./.craftdeck/env; set +a; }` to its `start.sh` (network settings such as
permissions).

- **The same permissions everywhere:** panel → Permissions → switch on, database (or *Create a PostgreSQL
  container*) – see [permissions](permissions.md).
- **Server list, tab list, maintenance:** panel → Proxy – see [proxy](proxy.md).

## 6. Next steps

- Restart policies and autoscaling: [concepts](concepts.md#restart-policies)
- Schedule things (broadcasts, restarts, module actions): panel → Automation or `craftdeck rules add …`
- Your own plugins with panel settings: [SDK](sdk.md)
- Updates of craftdeck: [updates](updates.md)
