# Updates

craftdeck updates itself – the program, never your network. The panel shows when a new version is available and
installs it on request; only the panel service restarts, the Minecraft services keep running.

![Update banner](screenshots/update-banner.png)

## Program folder and network folder

```
~/.local/share/craftdeck/          PROGRAM (--prefix, one per installation)
├── versions/
│   ├── 0.3.0/                     panel (bin, cli, .output), dist/ (bridge jars), sdk/, scripts/, docs/, build.json
│   └── 0.3.1/
├── current -> versions/0.3.1      the systemd unit starts current/panel/bin/server.mjs
├── history.json                   which version was active when (rollback target)
└── build/                         build workspace + caches (source/branch channels)

~/.craftdeck/  (CRAFTDECK_HOME)    NETWORK (--home)
├── config.json  data/  secrets/  api-token
├── templates/  services/{tmp,static}/  cache/
└── backups/  archive/
```

- Updates only write into the program folder. The network folder is only read (smoke test copies) and the database
  is snapshotted before a switch (`backups/updates/`).
- Paths inside the network folder are stored relative to it in `config.json`, so the whole folder can be moved.
  Static services may live inside it (`services/static/<id>`) or anywhere else.
- Several networks on one machine: install once per network with its own `--home`, `--service`, `--cli` and
  `--port` (see `scripts/install.sh --help`); each installation updates independently.

## Channels

| Channel | What is an update | How it is installed |
|---|---|---|
| `release` (default) | a newer GitHub release of the repository (default: the one this build came from; pre-releases optional) | `craftdeck-<version>.tar.gz` is downloaded and verified against the release's `SHA256SUMS` |
| `source` | a new commit on a branch of a **local git checkout** (`sourceDir`, `branch`). Uncommitted changes do not count. | the commit is exported (`git archive`) and built on this machine with `scripts/release.sh` |
| `branch` | a new commit on a GitHub branch | a bare mirror in `<prefix>/build/mirror.git` is fetched; then built like `source` |
| `off` | – | – |

Builds run in their own systemd scope (not limited by the panel's memory limit) with `node`, `pnpm`/`npm` and Java
from the machine. Java build dependencies come from the node's caches (Paper runtime, Velocity jar) when possible.

## What happens on "Update & restart"

1. **Get or build** the version (see above), **verify** the package against `SHA256SUMS`.
2. **Install** it into `versions/<id>` (never over a running version).
3. **Smoke test:** the new build starts on a free loopback port against *copies* of `config.json` and the database
   in a temporary folder (cloud manager, scheduler and autostart off). It must migrate the database copy, answer the
   API, serve the UI and its CLI must work. Nothing else is touched.
4. **Database snapshot** (`VACUUM INTO backups/updates/…`), then `current` is switched **atomically**.
5. A **helper** outside of the panel service (`systemd-run`) restarts **only the panel service**. Minecraft services
   run in their own scopes and keep running; the bridges reconnect on their own.
6. **Health check:** the new version must answer `/api/v1/system/version` with its id and a successful start-up.
7. If not, the helper switches `current` back, restores the database snapshot if the schema changed, restarts the
   previous version and records the failure. The failed version is marked and never offered as a rollback target.

Every step is in the job log, the result in the audit log (`update.apply`, `update.result`, `update.rollback`,
`update.skip`, `update.settings`). The last versions are kept (`keep`, at least 2); **Rollback** switches to any
installed version (the database is kept).

## In the panel

- A **banner** on every page when an update is available: version, release notes or new commits, and
  **Update & restart**, **Details**, **Later** (hidden until tomorrow) and **Skip this version**.
- **Updates** page: installed version and channel, *Check now*, the available update with its commits/notes,
  installed versions with *Switch to*, settings, and the bridge of every service.
- During an update the page follows the job and the restart and reloads when the new version answers.

## Bridges

Each bridge jar carries a fingerprint of its sources (`craftdeck-build.properties`). The Updates page compares the
bridge in every service with the one the running craftdeck version ships:

- **dynamic services** get the shipped bridge whenever they are created (a bridge from a template is replaced), so
  new services are always current. *Replace (rolling)* swaps the running ones: empty services first, a new service
  is started before an old one stops, players get the usual warning.
- **static services** are never restarted without you: *Restart now* (with the usual warning and waiting time) or
  *On next restart* (the jar is swapped the next time the service starts). The old jar goes to `backups/plugins/`.

## Settings

| Key | Default | |
|---|---|---|
| `channel` | `release` | `release`, `source`, `branch`, `off` |
| `repo` | repository of the build | `owner/name` on GitHub (release, branch) |
| `sourceDir`, `branch` | –, `main` | source channel: local checkout and branch; branch channel: branch |
| `repoUrl` | `https://github.com/<repo>.git` | branch channel: other git URL |
| `intervalMinutes` | `360` | automatic check, `0` = only *Check now* |
| `autoInstall`, `window` | `false`, `04:00-05:00` | install **panel** updates automatically inside the window (panel time zone); bridges and services are never restarted automatically |
| `prerelease` | `false` | release channel: offer pre-releases |
| `keep` | `3` | installed versions to keep |

```sh
craftdeck update status
craftdeck update check
craftdeck update apply                  # or: apply 0.3.1 | apply <commit> | apply <installed id>
craftdeck update rollback               # previous version (or: rollback <id>)
craftdeck update skip
craftdeck update channel source --dir ~/src/craftdeck --branch main
craftdeck update channel release --repo owner/name
craftdeck update set intervalMinutes=60 autoInstall=true window=03:00-04:00
craftdeck update bridges
craftdeck update bridge main on-restart  # or: now | cancel
craftdeck update rolling Lobby
```

## Security

- Release packages are only accepted if their sha256 matches `SHA256SUMS` of the same release; downloads only from
  the GitHub API host and GitHub's asset hosts, with a neutral User-Agent. (The checksum file comes from the same
  release – it protects against broken or altered downloads, TLS protects the source.)
- `source` and `branch` build code from a checkout or branch **you** choose – only point them at code you trust.
- Updates need the API token or a logged-in admin; every action is audited. The helper only restarts the panel's
  own systemd service.
- The program folder should be writable by the panel user only.

## Installations without a versions folder

Development builds (`pnpm dev`) and installations from before 0.3 have no `versions/` folder; the Updates page then
explains how to reinstall. `scripts/install.sh` moves an old installation (`app/`, `bridge/` inside the network
folder) out of the way.
