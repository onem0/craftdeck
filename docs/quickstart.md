# Quickstart: a small network

This sets up a network with a Velocity proxy, a dynamic lobby (one or more services from a template) and a static
main server. It works on any Linux machine with systemd (x86_64 or ARM64). Read the [concepts](concepts.md) first if
the terms are new.

```
players ─► proxy (Velocity, static, :25565) ─┬─► lobby-1, lobby-2 … (dynamic, from template lobby/default)
                                              └─► main (static, your world)
```

## 1. Requirements

- Node.js ≥ 22.13 (24 recommended), `tmux`, `curl`, `python3`
- Java 25 for Paper 26.x / Velocity 4.x (`java -version`)
- Optional: `pnpm` when you build from source

## 2. Install craftdeck

From a release (prebuilt):

```sh
sha256sum -c SHA256SUMS --ignore-missing          # next to the downloaded files
tar -xzf craftdeck-0.3.0.tar.gz && cd craftdeck-0.3.0
scripts/install.sh --home ~/network --bind "127.0.0.1"   # add a LAN interface (e.g. eth0) or tailscale0 if you need it
```

From source: `git clone … && cd craftdeck && scripts/install.sh --home ~/network`.

`--home` is the network folder (`CRAFTDECK_HOME`: config, database, templates, services …; default `~/.craftdeck`);
the program goes to `~/.local/share/craftdeck` (`versions/` + `current`, see [updates](updates.md)). The installer
creates the systemd user service `craftdeck` and the CLI `~/.local/bin/craftdeck`. Open `http://127.0.0.1:8420` (or the address you bound). To start it at boot
without a login: `sudo loginctl enable-linger $USER`. The settings page lists the detected network interfaces
(loopback, private LAN, Tailscale) – the panel is for your LAN/VPN only, never bind it to a public address.

## 3. The proxy

The proxy is a static task with its own folder. Download Velocity with a checksum check:

```sh
mkdir -p ~/network/services/static/proxy/plugins && cd ~/network/services/static/proxy   # static services may live inside the network folder
J=$(curl -fsSL https://fill.papermc.io/v3/projects/velocity/versions/4.3.1/builds/latest)
URL=$(echo "$J" | python3 -c 'import json,sys; print(json.load(sys.stdin)["downloads"]["server:default"]["url"])')
SHA=$(echo "$J" | python3 -c 'import json,sys; print(json.load(sys.stdin)["downloads"]["server:default"]["checksums"]["sha256"])')
curl -fsSL -o velocity.jar "$URL" && echo "$SHA  velocity.jar" | sha256sum -c
cp ~/.local/share/craftdeck/current/dist/craftdeck-bridge-velocity-*.jar plugins/
printf '#!/usr/bin/env bash\ncd "$(dirname "$0")"\nexec java -Xms256M -Xmx512M -jar velocity.jar\n' > start.sh && chmod +x start.sh
```

Start it once in tmux to create `velocity.toml` and `forwarding.secret`, then stop it and set:

```toml
bind = "0.0.0.0:25565"
online-mode = true
player-info-forwarding-mode = "modern"

[servers]
main = "127.0.0.1:25567"     # static services by their service id; dynamic services are added by the bridge
try = []                     # the bridge picks the server on join (fallback groups)
```

`chmod 600 forwarding.secret`. Register it and make it a static task:

```sh
craftdeck server register --id proxy --type velocity --role proxy --dir ~/network/services/static/proxy --tmux proxy --port 25565
craftdeck cloud group create proxy
craftdeck cloud task create Proxy type=velocity version=4.3.1 memory=512M 'groups=["proxy"]' static=true staticServiceId=proxy
```

## 4. The main server

Either adopt an existing Paper server in place (nothing is moved or copied):

```sh
craftdeck server register --id main --type paper --role main --dir ~/minecraft --tmux main --port 25567
```

…or create one with the wizard (panel → Servers → New, or `craftdeck server create --id main … --eula`). Behind
the proxy it needs `online-mode=false`, `server-ip=127.0.0.1` and Velocity forwarding enabled in
`config/paper-global.yml` (`proxies.velocity.enabled: true`, `online-mode: true`, secret from the environment
`PAPER_VELOCITY_SECRET`); the wizard does all of that. Copy `~/.local/share/craftdeck/current/dist/CraftdeckBridge-*.jar` into its
`plugins/`, then:

```sh
craftdeck cloud group create main
craftdeck cloud task create Main type=paper version=26.3 memory=4G 'groups=["main"]' static=true staticServiceId=main \
  'restart={"mode":"on-crash","maxRestarts":3,"windowMinutes":10}' --eula
```

## 5. A dynamic lobby

Create the group (as fallback) and a template. A template can start empty and be filled in the panel (Cloud →
Templates: file browser, ZIP/world upload, Modrinth), or be copied from a server you prepared:

```sh
craftdeck cloud group create lobby fallback=true
craftdeck cloud template create lobby/default                       # empty
# or: craftdeck cloud template create lobby/default --from-server mylobby
craftdeck cloud template world lobby/default ./lobby-world.zip      # optional: a world (level.dat/version checked)
craftdeck cloud template modrinth lobby/default <project>           # optional: plugins (sha512 verified)

craftdeck cloud task create Lobby type=paper version=26.3 memory=1G 'groups=["lobby"]' 'templates=["lobby/default"]' \
  minServices=1 maxServices=3 'autoscale={"enabled":true,"playersPerService":20,"scaleUpAt":0.8}' --eula
```

The bridge plugin is added to every dynamic service automatically.

## 6. Start

```sh
craftdeck server start main
craftdeck server start proxy        # with the proxy running, the cloud keeps minServices lobbies up
craftdeck cloud status
craftdeck network                   # services, groups, players as plugins see them
```

Join `your-host:25565`: you land on `lobby-1`. `/hub` brings you back from anywhere; kicks from `main` (restart,
crash) move players to a lobby. Fill the lobby with your own plugins – settings of plugins that use the
[SDK](sdk.md) show up under **Modules** in the panel.

## 7. Next steps

- Restart policies and autoscaling: [concepts](concepts.md#restart-policies)
- Schedule things (broadcasts, restarts, module actions): panel → Automation or `craftdeck rules add …`
- CPU cores / weights per service: panel → server → JVM & CPU, or `priority=` on a task
- Security model: [security](security.md)
