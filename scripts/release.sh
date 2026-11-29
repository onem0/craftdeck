#!/usr/bin/env bash
# Builds the release artifacts into release/:
#   craftdeck-<version>.tar.gz   prebuilt panel + CLI + bridge jars + SDK jar + scripts + docs
#                                (unpack, then scripts/install.sh – the panel is not rebuilt)
#   CraftdeckBridge-<v>.jar, craftdeck-bridge-velocity-<v>.jar, craftdeck-sdk-<v>.jar
#   SHA256SUMS
# Java build: set PAPER_LIBS and VELOCITY_JAR (see build.sh) or let build.sh download them (sha256 verified).
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="$(node -p "require('./panel/package.json').version")"
NAME="craftdeck-$VERSION"
OUT="release"
rm -rf "$OUT" && mkdir -p "$OUT/$NAME"

echo "== sdk + bridges"
./build.sh

echo "== panel"
(cd panel && pnpm install --frozen-lockfile && npx nuxt build)

echo "== package"
P="$OUT/$NAME"
mkdir -p "$P/panel" "$P/dist" "$P/sdk/dist" "$P/scripts"
cp -r panel/.output panel/bin panel/cli panel/package.json "$P/panel/"
touch "$P/panel/.prebuilt"
cp dist/CraftdeckBridge-*.jar dist/craftdeck-bridge-velocity-*.jar "$P/dist/"
cp sdk/dist/craftdeck-sdk-*.jar "$P/sdk/dist/"
cp scripts/install.sh scripts/craftdeck.service.in "$P/scripts/"
cp -r docs README.md LICENSE CHANGELOG.md "$P/"
tar -C "$OUT" --owner=0 --group=0 --numeric-owner -czf "$OUT/$NAME.tar.gz" "$NAME"
cp dist/CraftdeckBridge-*.jar dist/craftdeck-bridge-velocity-*.jar sdk/dist/craftdeck-sdk-*.jar "$OUT/"
rm -rf "$P"
(cd "$OUT" && sha256sum ./*.tar.gz ./*.jar | sed 's# \./# #' > SHA256SUMS && sha256sum -c --quiet SHA256SUMS)
ls -la "$OUT"
cat "$OUT/SHA256SUMS"
