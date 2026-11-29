#!/usr/bin/env bash
# Builds the placeholder test plugin: build.sh <paper libraries folder> <out.jar>
set -euo pipefail
cd "$(dirname "$0")"
LIBS="$1"; OUT="$2"
sdk="$(ls ../../../sdk/dist/craftdeck-sdk-*.jar | sort -V | tail -n1)"
cls="$(mktemp -d)"
javac --release 21 -proc:none -cp "$(find "$LIBS" -name '*.jar' | tr '\n' ':')$sdk" -d "$cls" $(find src -name '*.java')
cp plugin.yml "$cls/"
jar cf "$OUT" -C "$cls" .
rm -rf "$cls"
