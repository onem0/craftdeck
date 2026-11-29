# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versions follow [Semantic Versioning](https://semver.org/).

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
