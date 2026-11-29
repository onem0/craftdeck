#!/usr/bin/env bash
# craftdeck installer – any Linux with systemd (x86_64 or ARM64; Debian, Ubuntu, Fedora, Arch, …), runs as your normal user.
#
#   scripts/install.sh [--port 8420] [--bind "127.0.0.1,eth0,tailscale0"] [--skip-build] [--no-service]
#
# --bind: IP addresses and/or interface names (default 127.0.0.1 only). The panel is meant for your LAN or VPN,
# not for the internet – the settings page lists the detected interfaces.
#
# Run it from a git checkout (builds the panel) or from an unpacked release archive (already built).
# What it does:
#   1. builds the panel (skipped for release archives, which contain panel/.prebuilt)
#   2. copies it to $CRAFTDECK_HOME/app (default ~/.craftdeck/app)
#   3. writes ~/.config/systemd/user/craftdeck.service and starts it (autostart with the user manager;
#      enable lingering so it also starts without a login: sudo loginctl enable-linger $USER)
#   4. links the CLI to ~/.local/bin/craftdeck
#   5. copies the bridge plugins (Paper + Velocity) to $CRAFTDECK_HOME/bridge (new services get the Paper bridge automatically)
# Your Minecraft servers are not touched. Register them in the panel ("Register an existing server")
# or with: craftdeck server register --id main --type paper --dir ~/minecraft
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
CRAFTDECK_HOME="${CRAFTDECK_HOME:-$HOME/.craftdeck}"
APP="$CRAFTDECK_HOME/app"
PORT=""; BIND=""; SERVICE=1; SKIP_BUILD=0
while [ $# -gt 0 ]; do
  case "$1" in
    --skip-build) SKIP_BUILD=1; shift ;;
    --port) PORT="$2"; shift 2 ;;
    --bind) BIND="$2"; shift 2 ;;
    --no-service) SERVICE=0; shift ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    *) echo "unknown option $1" >&2; exit 1 ;;
  esac
done

NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "Node.js >= 22.13 is required (e.g. via nvm)" >&2; exit 1; }
"$NODE" -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)' || { echo "Node.js >= 22.13 is required (node:sqlite)" >&2; exit 1; }
for t in tmux systemctl taskset; do command -v "$t" >/dev/null || echo "warning: $t not found" >&2; done

mkdir -p "$CRAFTDECK_HOME" && chmod 700 "$CRAFTDECK_HOME"
SRC="$REPO/panel"
if [ "$SKIP_BUILD" = 1 ] || [ -f "$SRC/.prebuilt" ]; then
  echo "Using the prebuilt panel in $SRC"
else
  echo "Building the panel …"
  (cd "$SRC" && { if command -v pnpm >/dev/null; then pnpm install --frozen-lockfile; else npm install; fi; } && npx nuxt build)
fi
[ -f "$SRC/.output/server/index.mjs" ] || { echo "build output missing in $SRC" >&2; exit 1; }
rm -rf "$APP.new" && mkdir -p "$APP.new"
cp -r "$SRC/.output" "$SRC/bin" "$SRC/cli" "$SRC/package.json" "$APP.new/"
rm -rf "$APP.old"; [ -d "$APP" ] && mv "$APP" "$APP.old"
mv "$APP.new" "$APP"
echo "Installed to $APP"

# first-time config tweaks
if [ -n "$PORT$BIND" ]; then
  "$NODE" - "$CRAFTDECK_HOME/config.json" "$PORT" "$BIND" <<'EOF'
const fs = require('fs')
const [file, port, bind] = process.argv.slice(2)
const c = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { version: 1, panel: {} }
c.panel = c.panel || {}
if (port) c.panel.port = Number(port)
if (bind) c.panel.bind = bind.split(',').map(s => s.trim()).filter(Boolean)
fs.writeFileSync(file, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 })
EOF
fi

# bridge plugins (built by ./build.sh, or shipped in dist/ of a release)
mkdir -p "$CRAFTDECK_HOME/bridge"
if ls "$REPO"/dist/CraftdeckBridge-*.jar "$REPO"/dist/craftdeck-bridge-velocity-*.jar >/dev/null 2>&1; then
  rm -f "$CRAFTDECK_HOME"/bridge/*.jar
  cp "$REPO"/dist/CraftdeckBridge-*.jar "$REPO"/dist/craftdeck-bridge-velocity-*.jar "$CRAFTDECK_HOME/bridge/"
  echo "Bridge plugins: $CRAFTDECK_HOME/bridge"
else
  echo "warning: no bridge jars in $REPO/dist – run ./build.sh (Java 21+) to build them" >&2
fi

mkdir -p "$HOME/.local/bin"
chmod +x "$APP/cli/craftdeck.mjs" "$APP/bin/server.mjs"
# small wrapper with the absolute node path (works without nvm in PATH, e.g. over ssh)
printf '#!/bin/sh\n# craftdeck CLI (installed by craftdeck scripts/install.sh)\nexec %s "%s/cli/craftdeck.mjs" "$@"\n' "$NODE" "$APP" > "$HOME/.local/bin/craftdeck.new"
chmod +x "$HOME/.local/bin/craftdeck.new" && mv -f "$HOME/.local/bin/craftdeck.new" "$HOME/.local/bin/craftdeck"
echo "CLI: $HOME/.local/bin/craftdeck"

if [ "$SERVICE" = 1 ]; then
  UNIT_DIR="$HOME/.config/systemd/user"
  mkdir -p "$UNIT_DIR"
  sed -e "s#@NODE@#$NODE#g" -e "s#@APP@#$APP#g" -e "s#@HOME_DIR@#$CRAFTDECK_HOME#g" "$REPO/scripts/craftdeck.service.in" > "$UNIT_DIR/craftdeck.service"
  systemctl --user daemon-reload
  systemctl --user enable craftdeck.service >/dev/null
  systemctl --user restart craftdeck.service
  sleep 2
  systemctl --user --no-pager --lines=5 status craftdeck.service || true
  loginctl show-user "$USER" -p Linger 2>/dev/null | grep -q yes || echo "Hint: sudo loginctl enable-linger $USER  (start the panel at boot without logging in)"
fi
echo "Done. API token: $CRAFTDECK_HOME/api-token (created on first start) – try: craftdeck status"
