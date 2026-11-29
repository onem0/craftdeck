#!/usr/bin/env bash
# craftdeck installer – any Linux with systemd (x86_64 or ARM64), runs as your normal user.
#
#   scripts/install.sh [--home DIR] [--prefix DIR] [--service NAME] [--cli NAME] [--port 8420] [--bind "127.0.0.1,eth0"]
#                      [--no-service] [--no-cli]
#
# craftdeck keeps the PROGRAM and the NETWORK apart:
#   program  --prefix  (default ~/.local/share/<service>): versions/<id>/ with panel, bridge and SDK jars, scripts;
#                      current -> versions/<id>. Updates (docs/updates.md) add versions here and switch "current".
#   network  --home    (default $CRAFTDECK_HOME or ~/.craftdeck) = CRAFTDECK_HOME: config, database, secrets,
#                      templates, services, caches, backups. Updates never touch it.
# Several networks on one machine: one install per network with its own --home, --service, --cli and --port, e.g.
#   scripts/install.sh --home ~/net-b --service craftdeck-net-b --cli craftdeck-net-b --port 8422
#
# --bind: IP addresses and/or interface names (default 127.0.0.1 only). The panel is meant for your LAN or VPN,
# not for the internet – the settings page lists the detected interfaces.
# Run it from an unpacked release archive (prebuilt) or from a git checkout (builds a package first: Java 21+,
# pnpm or npm). Your Minecraft servers are not touched; register them in the panel or with
#   craftdeck server register --id main --type paper --dir ~/minecraft
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
HOME_DIR="${CRAFTDECK_HOME:-$HOME/.craftdeck}"
SERVICE_NAME="craftdeck"; CLI_NAME=""; PREFIX=""
PORT=""; BIND=""; SERVICE=1; CLI=1
while [ $# -gt 0 ]; do
  case "$1" in
    --home) HOME_DIR="$2"; shift 2 ;;
    --prefix) PREFIX="$2"; shift 2 ;;
    --service) SERVICE_NAME="$2"; shift 2 ;;
    --cli) CLI_NAME="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --bind) BIND="$2"; shift 2 ;;
    --no-service) SERVICE=0; shift ;;
    --no-cli) CLI=0; shift ;;
    --skip-build) shift ;; # kept for compatibility (release archives are never rebuilt)
    -h|--help) sed -n '2,21p' "$0"; exit 0 ;;
    *) echo "unknown option $1" >&2; exit 1 ;;
  esac
done
[[ "$SERVICE_NAME" =~ ^[A-Za-z0-9_.@-]{1,60}$ ]] || { echo "invalid --service name" >&2; exit 1; }
CLI_NAME="${CLI_NAME:-$SERVICE_NAME}"
[[ "$CLI_NAME" =~ ^[A-Za-z0-9_.-]{1,60}$ ]] || { echo "invalid --cli name" >&2; exit 1; }
PREFIX="${PREFIX:-${XDG_DATA_HOME:-$HOME/.local/share}/$SERVICE_NAME}"
HOME_DIR="$(mkdir -p "$HOME_DIR" && cd "$HOME_DIR" && pwd)"
mkdir -p "$PREFIX/versions" "$PREFIX/build"
PREFIX="$(cd "$PREFIX" && pwd)"
case "$PREFIX/" in "$HOME_DIR/"*) echo "--prefix must not be inside the network folder ($HOME_DIR)" >&2; exit 1 ;; esac
case "$HOME_DIR/" in "$PREFIX/"*) echo "--home must not be inside the program folder ($PREFIX)" >&2; exit 1 ;; esac

NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "Node.js >= 22.13 is required (e.g. via nvm)" >&2; exit 1; }
"$NODE" -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)' || { echo "Node.js >= 22.13 is required (node:sqlite)" >&2; exit 1; }
for t in tmux systemctl taskset; do command -v "$t" >/dev/null || echo "warning: $t not found" >&2; done
chmod 700 "$HOME_DIR"

# ---------------------------------------------------------------- the package to install
PKG="$REPO"
if [ ! -f "$REPO/panel/.prebuilt" ]; then
  echo "== building a package from the checkout (scripts/release.sh) …"
  OUT="$PREFIX/build/out-install"
  CRAFTDECK_RELEASE_OUT="$OUT" CRAFTDECK_BUILD_CACHE="${CRAFTDECK_BUILD_CACHE:-$PREFIX/build/cache}" "$REPO/scripts/release.sh" >/dev/null
  rm -rf "$PREFIX/build/unpack-install" && mkdir -p "$PREFIX/build/unpack-install"
  tar -xzf "$(ls "$OUT"/craftdeck-*.tar.gz | head -n1)" -C "$PREFIX/build/unpack-install"
  PKG="$(ls -d "$PREFIX"/build/unpack-install/craftdeck-* | head -n1)"
fi
[ -f "$PKG/panel/.output/server/index.mjs" ] && [ -f "$PKG/build.json" ] || { echo "not a craftdeck package: $PKG" >&2; exit 1; }
ID="$("$NODE" -p "require('$PKG/build.json').id")"
[[ "$ID" =~ ^[0-9A-Za-z.+_-]{1,64}$ ]] || { echo "invalid build id $ID" >&2; exit 1; }

# ---------------------------------------------------------------- program: versions/<id> + current
TARGET="$PREFIX/versions/$ID"
rm -rf "$TARGET.new" && mkdir -p "$TARGET.new"
cp -a "$PKG/." "$TARGET.new/"
if [ -d "$TARGET" ]; then mv "$TARGET" "$PREFIX/versions/.replaced-$ID-$$"; fi
mv "$TARGET.new" "$TARGET"
rm -rf "$PREFIX/versions/.replaced-$ID-$$" "$PREFIX/build/unpack-install" "$PREFIX/build/out-install"
FROM="$(basename "$(readlink "$PREFIX/current" 2>/dev/null || echo none)")"
ln -sfn "versions/$ID" "$PREFIX/.current-install"
mv -Tf "$PREFIX/.current-install" "$PREFIX/current"
"$NODE" - "$PREFIX/history.json" "$FROM" "$ID" <<'EOF'
const fs = require('fs')
const [file, from, to] = process.argv.slice(2)
const h = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []
h.push({ at: new Date().toISOString(), from: from === 'none' ? null : from, to, reason: 'scripts/install.sh' })
fs.writeFileSync(file, JSON.stringify(h.slice(-100), null, 2) + '\n')
EOF
chmod +x "$TARGET/panel/cli/craftdeck.mjs" "$TARGET/panel/bin/server.mjs" "$TARGET/panel/bin/update-helper.mjs"
echo "Program: $PREFIX/current -> versions/$ID"

# the layout before 0.3 kept the program inside the network folder – move it out
if [ -e "$HOME_DIR/app" ] || [ -e "$HOME_DIR/app.old" ] || [ -e "$HOME_DIR/bridge" ]; then
  OLD="$PREFIX/old-layout-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$OLD"
  for d in app app.old app.new bridge; do [ -e "$HOME_DIR/$d" ] && mv "$HOME_DIR/$d" "$OLD/"; done
  echo "Program files from the old layout moved out of $HOME_DIR to $OLD (delete it when everything works)"
fi

# ---------------------------------------------------------------- network folder: first-time config tweaks
if [ -n "$PORT$BIND" ]; then
  "$NODE" - "$HOME_DIR/config.json" "$PORT" "$BIND" <<'EOF'
const fs = require('fs')
const [file, port, bind] = process.argv.slice(2)
const c = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { version: 1, panel: {} }
c.panel = c.panel || {}
if (port) c.panel.port = Number(port)
if (bind) c.panel.bind = bind.split(',').map(s => s.trim()).filter(Boolean)
fs.writeFileSync(file, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 })
EOF
fi

# ---------------------------------------------------------------- CLI wrapper
if [ "$CLI" = 1 ]; then
  mkdir -p "$HOME/.local/bin"
  # small wrapper with the absolute node path (works without nvm in PATH, e.g. over ssh) and this network's folder
  printf '#!/bin/sh\n# craftdeck CLI for the network in %s (installed by craftdeck scripts/install.sh)\nexport CRAFTDECK_HOME="${CRAFTDECK_HOME:-%s}"\nexec %s "%s/current/panel/cli/craftdeck.mjs" "$@"\n' \
    "$HOME_DIR" "$HOME_DIR" "$NODE" "$PREFIX" > "$HOME/.local/bin/$CLI_NAME.new"
  chmod +x "$HOME/.local/bin/$CLI_NAME.new" && mv -f "$HOME/.local/bin/$CLI_NAME.new" "$HOME/.local/bin/$CLI_NAME"
  echo "CLI: $HOME/.local/bin/$CLI_NAME"
fi

# ---------------------------------------------------------------- systemd user service
if [ "$SERVICE" = 1 ]; then
  UNIT_DIR="$HOME/.config/systemd/user"
  mkdir -p "$UNIT_DIR"
  sed -e "s#@NODE@#$NODE#g" -e "s#@PREFIX@#$PREFIX#g" -e "s#@HOME_DIR@#$HOME_DIR#g" -e "s#@SERVICE@#$SERVICE_NAME#g" \
    "$TARGET/scripts/craftdeck.service.in" > "$UNIT_DIR/$SERVICE_NAME.service"
  systemctl --user daemon-reload
  systemctl --user enable "$SERVICE_NAME.service" >/dev/null
  systemctl --user restart "$SERVICE_NAME.service"
  # wait until the panel answers as the new version
  ok=0
  for _ in $(seq 1 40); do
    sleep 1.5
    if CRAFTDECK_HOME="$HOME_DIR" "$NODE" "$PREFIX/current/panel/cli/craftdeck.mjs" version --json 2>/dev/null | grep -q "\"id\": \"$ID\""; then ok=1; break; fi
  done
  [ "$ok" = 1 ] && echo "Panel $ID is running (service $SERVICE_NAME)" || { echo "warning: the panel did not answer as $ID yet – systemctl --user status $SERVICE_NAME" >&2; }
  loginctl show-user "$USER" -p Linger 2>/dev/null | grep -q yes || echo "Hint: sudo loginctl enable-linger $USER  (start the panel at boot without logging in)"
fi
echo "Done. Network folder: $HOME_DIR · API token: $HOME_DIR/api-token · try: $CLI_NAME status"
