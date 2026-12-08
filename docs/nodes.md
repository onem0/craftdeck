# Remote nodes

A **node** is a machine that runs services. The panel's own machine is the node `local`. Further machines – a VPS, a
second Raspberry Pi, a server in the basement – are **remote nodes**: the panel installs a small craftdeck agent on
them over SSH and from then on starts, stops and watches their services like its own. The proxy, the cloud manager,
the SDK, permissions and the panel stay on the panel machine.

```
                      panel machine (node "local")                         remote node "contabo"
            ┌───────────────────────────────────────────────┐    SSH    ┌──────────────────────────────────┐
 players ──►│ Velocity proxy ──► lobby-1, main (local)      │══════════►│ craftdeck agent (127.0.0.1 only) │
            │ craftdeck panel: cloud manager, SDK, UI ──────┼─ tunnel ─►│   tmux: game-1, game-2, build-1  │
            │ LuckPerms database                            │◄─ tunnel ─┤   bridge of the services → SDK   │
            │                                               │           │                                  │
            │ proxy ───────────── game traffic (TCP) ───────┼──────────►│ game ports of the node           │
            └───────────────────────────────────────────────┘           └──────────────────────────────────┘
```

- **One SSH connection per node**, opened and watched by the panel (with back-off when the node is away). It carries
  the agent's API (the panel → `127.0.0.1:agentPort` on the node), the SDK for the node's services (`127.0.0.1:sdkPort`
  on the node → the panel) and, while network permissions are on, the LuckPerms database
  (`127.0.0.1:dbPort` on the node → the database of the panel machine). The agent has **no open port** of its own.
- **Players are not moved through SSH.** The proxy connects to the services of a node directly, at the node's
  `address` and the service's port – exactly as it connects to local services. Every packet of a player goes
  player → proxy → node → proxy → player, so the node should be close to the proxy (same LAN or data center), and
  servers where latency matters belong next to the proxy.
- **Templates** go to the node with rsync before a service is prepared there (only what changed). The node
  downloads the server jars itself (hash-checked, like the panel), so they do not cross the panel's upload.
  Deployments and "copy into template" come back the same way.

## What you need

- On the panel machine: `ssh`, `ssh-keygen` and `rsync` (OpenSSH client, usually installed).
- The node: Linux with systemd (x86_64 or arm64), reachable over SSH, and either
  - **root** – craftdeck creates a user `craftdeck` that runs the agent and the servers, installs `tmux`, `rsync`, `bzip2`, `zstd` and
    `curl` with the package manager (apt, dnf, yum, pacman, zypper) and enables linger for it, or
  - **another user** with `tmux`, `rsync`, `curl` installed (or passwordless `sudo`) and linger enabled
    (`loginctl enable-linger <user>` as root), so the agent keeps running when nobody is logged in.
- Java and Node.js do not have to be there: when the node has no Java of the configured version (default 25) or no
  Node.js ≥ 22.13, the installation puts Eclipse Temurin and Node.js (the panel's version) into the node folder –
  downloads checked against the SHA-256 that Adoptium and nodejs.org publish.

## Adding a node

Panel → **Cloud → Nodes → Add node**: an id (e.g. `contabo`), the SSH host and port, the user for the installation,
the address the proxy uses for its services (default: the SSH host), a RAM budget. The panel makes a key pair for
this node (`~/.craftdeck/nodes/<id>/id_ed25519`) and shows the line for the node:

```sh
# on the node, as the SSH user (e.g. root)
mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo 'ssh-ed25519 AAAA… craftdeck@pi:contabo' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys
```

Then **Install**. The log shows each step: the first connection pins the node's SSH host key, packages and the user
`craftdeck` (as root), Java/Node.js if needed, the craftdeck program, the agent as a systemd user unit
(`craftdeck-node-<id>.service`), the connection. The same with the CLI:

```sh
craftdeck cloud node add contabo host=203.0.113.7 user=root ramBudgetMb=12000
craftdeck cloud node install contabo
craftdeck cloud node list
```

**Install** on an installed node repairs it: program, unit and agent are put in place again; its services keep
running, its folder (services, templates, cache) stays.

## Services on a node

A task chooses its node (task editor → *Node*, or `craftdeck cloud task set Minigame node=contabo`). Its services are
prepared and run there; everything else is the same as on the panel machine:

- dynamic and static tasks, templates, deployments, restart policies, autoscaling, maintenance, the RAM budget and
  port ranges of the node,
- the bridge on the services (SDK, modules, settings, player tracking), LuckPerms with the network database,
- the server pages: console, logs, players, `server.properties`, files, plugins and Modrinth, worlds, JVM,
- [web pages](web.md) of the services (maps, statistics …) through the panel's web port – the agent connects to them on
  the node, no port of the node has to be opened,
- the proxy registers the services of the node – dynamic ones, and static ones once the proxy runs the current
  bridge (**Updates** page; like the services of the panel machine – a server that is already in `velocity.toml` under
  its name is not registered a second time),
- [backups](backups.md) of static services: to S3, SMB, SFTP and WebDAV the node writes directly (the agent gets the
  target's credentials for one run only); for local folders and cloud drives the panel copies the service into a
  mirror first. Restores the same way. Backups need `bzip2` on the node (installed with the packages when the
  installation may).

Not on a remote node: the proxy itself, and adopting an existing server folder (`staticDir`, `staticServiceId`) –
both only on the panel machine. A task with services cannot move to another node; delete its services first.
`envFiles` of a task are copied to the node (mode 600) with its configuration. The MCP tools `list_files` and
`read_file` work for services of the panel machine only.

### When a node is away

Services on a node that does not answer are shown as **unreachable**. The panel decides nothing about them – no
restart policy, no replacement, no new services of tasks on that node – because they may well still run. When the
node is back, the panel takes up where it was; a restart of the panel or of the agent does not stop a service.

## Network and firewall

- `address` – how the proxy reaches the node: its public IP, or better an IP of a private network between the two
  machines (Tailscale, WireGuard). `bindAddress` – where the services behind the proxy listen on the node: empty means
  all interfaces; with a private network set it to the node's IP in that network, then nothing is public.
- With a public address, allow the node's game port range only from the proxy's IP in the node's firewall. Services
  behind the proxy refuse players that do not come through it (Velocity modern forwarding), but they need not be
  visible at all.
- RCON: Minecraft binds it to the same address as the game port. On a node whose services listen on a public
  address (the default without `bindAddress`) RCON stays **off**; the agent types commands into the console and reads
  their answer from the log, so command output, TPS and gamerules still work. With a loopback or private
  `bindAddress` (Tailscale, WireGuard, LAN) RCON is on. The panel always uses it through the agent.
- LuckPerms on a node reaches the database through the tunnel; an address in the credentials file (written for the
  panel machine) does not count there.
- Vanilla services are servers of their own (online mode, all interfaces, port from the node's range) – as on the
  panel machine.

## Updates

The agent runs the same craftdeck version as the panel. After an update of the panel the panel copies its program to
every node and restarts the agent (**Cloud → Nodes** shows the version, `node.update` jobs in the audit log); the
services keep running. A failed attempt is repeated after 10 minutes.

## Security

- The panel logs in with its own key per node and checks the pinned host key on every connection
  (`StrictHostKeyChecking`); a changed host key stops the connection until you reset it
  (`craftdeck cloud node reset-host-key <id>`, after reinstalling the node).
- The agent listens on `127.0.0.1` of the node only and wants its agent token (mode 600 on both sides).
- **What a node can reach on the panel machine:** only the SDK routes (`/api/v1/sdk/*`) through its tunnel, and only
  with the token of a service that runs on that node. The panel API, the UI, the API token and the services of other
  nodes are not reachable from a node, so a compromised node cannot take over the panel.
- **What a node gets:** the proxy's forwarding secret, the LuckPerms database credentials (while permissions are on –
  plugins with database access can change permissions, as on every service), the `envFiles` of its tasks. Everyone
  with access to the node's service user can read them, and plugins on its services run with that user's rights –
  as on the panel machine, install only plugins you trust.

## Removing a node

Delete or move its tasks and services first, then **Remove** in the node's card (or
`craftdeck cloud node remove <id>`): the agent is stopped and its unit removed; the node folder stays on the machine.
`--keep-agent` removes the node only from the panel.

## Troubleshooting

| What you see | What to do |
|---|---|
| `SSH login refused` | the panel's key is not in `authorized_keys` of that user (**SSH key** shows the line) |
| `the SSH host key of the node changed` | expected after reinstalling the machine: `craftdeck cloud node reset-host-key <id>`, then **Install** |
| node `no connection` with a forward error | another program uses `agentPort`/`sdkPort`/`dbPort` on the node – remove and add the node with other ports |
| the agent does not answer | on the node: `journalctl --user -u craftdeck-node-<id>` (as the service user) |
| services unreachable, node online | the node's state is older than 30 s – see the node's card for the error |
