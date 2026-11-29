#!/usr/bin/env bash
# Builds the Java parts of craftdeck with plain javac + jar (no Gradle needed):
#   sdk              sdk/dist/craftdeck-sdk-<version>.jar         (API for plugins, compile against it)
#   bridge-paper     dist/CraftdeckBridge-<version>.jar           (Paper plugin, contains the SDK runtime)
#   bridge-velocity  dist/craftdeck-bridge-velocity-<version>.jar (Velocity plugin, contains the SDK runtime)
#
#   ./build.sh [sdk|bridge-paper|bridge-velocity ...]   (default: all)
#
# Compile classpath: PAPER_LIBS (libraries/ folder of a Paper server) and VELOCITY_JAR (a Velocity jar). Without them
# a Paper and a Velocity jar are downloaded once into .cache/ (PaperMC Fill API, sha256 verified).
set -euo pipefail
cd "$(dirname "$0")"
MC_VERSION="${MC_VERSION:-26.3}"
VELOCITY_VERSION="${VELOCITY_VERSION:-4.3.1}"
SDK_VERSION="$(sed -nE 's/^version=(.*)$/\1/p' sdk/version.properties)"
UA="craftdeck-build/0.2"
CACHE="${CRAFTDECK_BUILD_CACHE:-$PWD/.cache}"
mkdir -p dist sdk/dist "$CACHE"

fill_download() { # $1 project, $2 version, $3 target file
  local json url sha
  json="$(curl -fsSL -A "$UA" "https://fill.papermc.io/v3/projects/$1/versions/$2/builds/latest")"
  url="$(printf '%s' "$json" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["downloads"]["server:default"]["url"])')"
  sha="$(printf '%s' "$json" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["downloads"]["server:default"]["checksums"]["sha256"])')"
  echo "Downloading $1 $2 …" >&2
  curl -fsSL -A "$UA" -o "$3.part" "$url"
  echo "$sha  $3.part" | sha256sum -c --quiet || { rm -f "$3.part"; echo "sha256 mismatch for $1" >&2; exit 1; }
  mv "$3.part" "$3"
}

if [ -z "${PAPER_LIBS:-}" ]; then
  PAPER_LIBS="$CACHE/paper/libraries"
  if [ ! -d "$PAPER_LIBS" ]; then
    mkdir -p "$CACHE/paper"
    fill_download paper "$MC_VERSION" "$CACHE/paper/paper.jar"
    (cd "$CACHE/paper" && java -Dpaperclip.patchonly=true -jar paper.jar >/dev/null)
  fi
fi
if [ -z "${VELOCITY_JAR:-}" ]; then
  VELOCITY_JAR="$CACHE/velocity.jar"
  [ -f "$VELOCITY_JAR" ] || fill_download velocity "$VELOCITY_VERSION" "$VELOCITY_JAR"
fi

paper_cp() {
  local api
  api="$(find "$PAPER_LIBS/io/papermc/paper/paper-api" -name "paper-api-$MC_VERSION.build.*.jar" | sort -V | tail -n1)"
  [ -n "$api" ] || { echo "No paper-api-$MC_VERSION in $PAPER_LIBS" >&2; exit 1; }
  find "$PAPER_LIBS" -name '*.jar' | grep -v '/io/papermc/paper/paper-api/' | tr '\n' ':'
  printf '%s' "$api"
}
gson_jar() { find "$PAPER_LIBS" -name 'gson-*.jar' | sort -V | tail -n1; }

JAVAC=(javac --release 21 -encoding UTF-8 -Xlint:deprecation)

# Maven Central jar, verified against Central's sha1 and a pinned sha256 -> prints the path
maven_fetch() { # $1 g:a:v, $2 sha256
  local g a v path file sha1
  IFS=: read -r g a v <<<"$1"
  path="${g//.//}/$a/$v/$a-$v.jar"
  file="$CACHE/maven/$a-$v.jar"
  if [ ! -f "$file" ]; then
    mkdir -p "$CACHE/maven"
    echo "Downloading $a $v …" >&2
    curl -fsSL -A "$UA" -o "$file.part" "https://repo1.maven.org/maven2/$path"
    sha1="$(curl -fsSL -A "$UA" "https://repo1.maven.org/maven2/$path.sha1" | cut -c1-40)"
    echo "$sha1  $file.part" | sha1sum -c --quiet || { rm -f "$file.part"; echo "sha1 mismatch for $a" >&2; exit 1; }
    mv "$file.part" "$file"
  fi
  echo "$2  $file" | sha256sum -c --quiet || { echo "sha256 mismatch for $a (pinned)" >&2; exit 1; }
  printf '%s' "$file"
}
# LuckPerms API (compile only – provided by the LuckPerms plugin at runtime; the bridges work without it)
LP_API="$(maven_fetch net.luckperms:api:5.4 086e3971ea63c0b5ad567881b2dfd955acbbffa24fe85ceac8abf54b114ce986)"

build_sdk() {
  local cls; cls="$(mktemp -d)"
  "${JAVAC[@]}" -proc:none -cp "$(gson_jar)" -d "$cls" $(find sdk/src/main/java -name '*.java')
  rm -f sdk/dist/craftdeck-sdk-*.jar
  jar cf "sdk/dist/craftdeck-sdk-$SDK_VERSION.jar" -C "$cls" .
  rm -rf "$cls"
  echo "OK: sdk/dist/craftdeck-sdk-$SDK_VERSION.jar"
}

# Fingerprint of a bridge: sha256 over its sources (and the SDK's), independent of compiler and build time.
# It goes into the jar (craftdeck-build.properties) and dist/bridges.json; the panel compares it with the bridge jars
# of the services to show which ones are outdated.
fingerprint() { # dirs/files ...
  find "$@" -type f | LC_ALL=C sort | while read -r f; do printf '%s %s\n' "$f" "$(sha256sum < "$f" | cut -d' ' -f1)"; done | sha256sum | cut -c1-16
}

bridges_json() {
  python3 -I - "$@" <<'PY'
import json, os, sys
out = {}
for spec in sys.argv[1:]:
    platform, name, fp = spec.split(":")
    out[platform] = {"file": name, "fingerprint": fp}
f = "dist/bridges.json"
cur = json.load(open(f)) if os.path.exists(f) else {}
cur.update(out)
json.dump(cur, open(f, "w"), indent=2)
PY
}

build_bridge() { # $1 paper|velocity
  local dir="bridge/$1" cls ver name
  cls="$(mktemp -d)"
  if [ "$1" = paper ]; then
    ver="$(sed -nE 's/^version: *([^ ]+).*/\1/p' "$dir/src/main/resources/plugin.yml" | head -n1)"
    name="CraftdeckBridge-$ver.jar"
    "${JAVAC[@]}" -proc:none -cp "$(paper_cp):$LP_API" -d "$cls" $(find sdk/src/main/java "$dir/src/main/java" -name '*.java')
  else
    ver="$(grep -rhoE 'version = "[^"]+"' "$dir/src/main/java" | head -n1 | sed -E 's/version = "([^"]+)"/\1/')"
    name="craftdeck-bridge-velocity-$ver.jar"
    # -proc:full: Velocity's annotation processor writes velocity-plugin.json
    "${JAVAC[@]}" -proc:full -cp "$VELOCITY_JAR:$LP_API" -d "$cls" $(find sdk/src/main/java "$dir/src/main/java" -name '*.java')
    [ -f "$cls/velocity-plugin.json" ] || { echo "velocity-plugin.json missing" >&2; exit 1; }
  fi
  [ -d "$dir/src/main/resources" ] && cp -r "$dir/src/main/resources/." "$cls/"
  local fp; fp="$(fingerprint sdk/src sdk/version.properties "$dir/src")"
  printf 'component=bridge-%s\nversion=%s\nfingerprint=%s\n' "$1" "$ver" "$fp" > "$cls/craftdeck-build.properties"
  rm -f "dist/$name"
  jar cf "dist/$name" -C "$cls" .
  rm -rf "$cls"
  bridges_json "$1:$name:$fp"
  echo "OK: dist/$name (fingerprint $fp)"
}

targets=("$@")
[ ${#targets[@]} -gt 0 ] || targets=(sdk bridge-paper bridge-velocity)
for t in "${targets[@]}"; do
  case "$t" in
    sdk) build_sdk ;;
    bridge-paper) build_bridge paper ;;
    bridge-velocity) build_bridge velocity ;;
    *) echo "Unknown target: $t" >&2; exit 1 ;;
  esac
done
