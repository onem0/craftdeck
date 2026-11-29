#!/usr/bin/env bash
# Builds a craftdeck package (prebuilt panel + CLI + bridge and SDK jars + scripts + docs) and its checksums:
#   <out>/craftdeck-<id>.tar.gz, the jars, SHA256SUMS
#
#   scripts/release.sh                 release build into release/ (id = version from panel/package.json)
#
# The updater uses the same script to build the "source" and "branch" channels from a git commit:
#   CRAFTDECK_BUILD_ID       id of the build, e.g. 0.3.0+1a2b3c4 (default: the version)
#   CRAFTDECK_BUILD_COMMIT   commit the tree was exported from (default: git rev-parse HEAD, if this is a checkout)
#   CRAFTDECK_BUILD_REPO     owner/name of the GitHub repository (default: from the "origin" remote, if it is GitHub)
#   CRAFTDECK_RELEASE_OUT    output folder (default: release)
#   CRAFTDECK_BUILD_CACHE    cache for Java build dependencies (see build.sh)
# Java build: set PAPER_LIBS and VELOCITY_JAR (see build.sh) or let build.sh download them (sha256 verified).
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="$(node -p "require('./panel/package.json').version")"
ID="${CRAFTDECK_BUILD_ID:-$VERSION}"
[[ "$ID" =~ ^[0-9A-Za-z.+_-]{1,64}$ ]] || { echo "invalid build id: $ID" >&2; exit 1; }
COMMIT="${CRAFTDECK_BUILD_COMMIT:-$(git rev-parse HEAD 2>/dev/null || true)}"
REPO="${CRAFTDECK_BUILD_REPO:-}"
if [ -z "$REPO" ]; then
  url="$(git remote get-url origin 2>/dev/null || true)"
  REPO="$(printf '%s' "$url" | sed -E 's#\.git$##' | sed -nE 's#^(https://github\.com/|git@github\.com:)([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)$#\2#p')"
fi
NAME="craftdeck-$ID"
OUT="${CRAFTDECK_RELEASE_OUT:-release}"
rm -rf "$OUT" && mkdir -p "$OUT/$NAME"

echo "== sdk + bridges"
rm -f dist/bridges.json
./build.sh

echo "== panel"
if command -v pnpm >/dev/null; then (cd panel && pnpm install --frozen-lockfile --prefer-offline && npx nuxt build)
else (cd panel && npm install --no-audit --no-fund && npx nuxt build); fi

echo "== package"
P="$OUT/$NAME"
mkdir -p "$P/panel" "$P/dist" "$P/sdk/dist" "$P/scripts"
cp -r panel/.output panel/bin panel/cli panel/package.json "$P/panel/"
touch "$P/panel/.prebuilt"
cp dist/CraftdeckBridge-*.jar dist/craftdeck-bridge-velocity-*.jar dist/bridges.json "$P/dist/"
cp sdk/dist/craftdeck-sdk-*.jar "$P/sdk/dist/"
cp scripts/install.sh scripts/craftdeck.service.in "$P/scripts/"
cp -r docs README.md LICENSE CHANGELOG.md "$P/"
node -e '
const [file, version, id, commit, repo, bridges] = process.argv.slice(1)
require("fs").writeFileSync(file, JSON.stringify({ name: "craftdeck", version, id, commit, repo, builtAt: new Date().toISOString(), bridges: JSON.parse(require("fs").readFileSync(bridges, "utf8")) }, null, 2) + "\n")
' "$P/build.json" "$VERSION" "$ID" "$COMMIT" "$REPO" dist/bridges.json
tar -C "$OUT" --owner=0 --group=0 --numeric-owner -czf "$OUT/$NAME.tar.gz" "$NAME"
cp dist/CraftdeckBridge-*.jar dist/craftdeck-bridge-velocity-*.jar sdk/dist/craftdeck-sdk-*.jar "$OUT/"
rm -rf "$P"
(cd "$OUT" && sha256sum ./*.tar.gz ./*.jar | sed 's# \./# #' > SHA256SUMS && sha256sum -c --quiet SHA256SUMS)
ls -la "$OUT"
cat "$OUT/SHA256SUMS"
