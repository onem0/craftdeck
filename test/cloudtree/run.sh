#!/usr/bin/env bash
# Unit test of the /cloud command tree: test/cloudtree/run.sh [velocity.jar]  (needs dist/craftdeck-bridge-velocity-*.jar from ./build.sh)
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
VJ="${1:-${VELOCITY_JAR:-$REPO/.cache/build/velocity.jar}}"
BJ="$(ls "$REPO"/dist/craftdeck-bridge-velocity-*.jar | head -n1)"
OUT="$(mktemp -d)"; trap 'rm -rf "$OUT"' EXIT
javac -q -d "$OUT" -cp "$VJ:$BJ" "$REPO/test/cloudtree/CloudTreeTest.java" 2>/dev/null || javac -d "$OUT" -cp "$VJ:$BJ" "$REPO/test/cloudtree/CloudTreeTest.java"
java -cp "$OUT:$BJ:$VJ" dev.craftdeck.bridge.velocity.CloudTreeTest
