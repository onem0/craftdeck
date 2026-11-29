#!/usr/bin/env bash
# v0.4 end-to-end test on FRESH test installations (own program folder, network folder, systemd service, ports,
# database container) – it never touches another installation.
#   test/v04-test.sh <step> ...   steps: release fresh setup offline scenario noproxy cleanup
# Env: T4_BASE (/var/tmp/craftdeck-v04-test), T4_PANEL (8424), T4_PROXY (25590), T4_DB (5499),
#      PAPER_LIBS / VELOCITY_JAR (Java build), PLAYWRIGHT (noproxy step)
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
BASE="${T4_BASE:-/var/tmp/craftdeck-v04-test}"
PANEL="${T4_PANEL:-8424}"; PROXY="${T4_PROXY:-25590}"; DB="${T4_DB:-5499}"
HOME_T="$BASE/home"; PREFIX="$BASE/prog"; SVC=craftdeck-t4
HOME_B="$BASE/home-b"; PREFIX_B="$BASE/prog-b"; SVC_B=craftdeck-t4b; PANEL_B="${T4_PANEL_B:-8434}"
PASS=0; FAIL=0
ok() { PASS=$((PASS+1)); echo "OK   $*"; }
bad() { FAIL=$((FAIL+1)); echo "FAIL $*"; }
check() { local n="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$n"; else bad "$n"; fi; }
cd4() { CRAFTDECK_HOME="$HOME_T" CRAFTDECK_URL="http://127.0.0.1:$PANEL" node "$PREFIX/current/panel/cli/craftdeck.mjs" "$@"; }
jq1() { python3 -I -c "import json,sys; d=json.load(sys.stdin); print($1)"; }
export HOME_T PREFIX PANEL

step_release() {
  rm -rf "$BASE/rel" && mkdir -p "$BASE"
  (cd "$REPO" && CRAFTDECK_RELEASE_OUT="$BASE/rel" timeout 900 scripts/release.sh >/dev/null 2>&1) && ok "release package built" || bad "release package built"
  (cd "$BASE/rel" && sha256sum -c --quiet SHA256SUMS) && ok "checksums" || bad "checksums"
}

step_fresh() {
  rm -rf "$BASE/pkg" "$HOME_T" "$PREFIX" && mkdir -p "$BASE/pkg"
  tar -xzf "$BASE"/rel/craftdeck-*.tar.gz -C "$BASE/pkg"
  "$BASE"/pkg/craftdeck-*/scripts/install.sh --home "$HOME_T" --prefix "$PREFIX" --service "$SVC" --no-cli --port "$PANEL" --bind 127.0.0.1 | tail -n 2
  local st
  for _ in $(seq 1 90); do st="$(cd4 setup --json 2>/dev/null)"; echo "$st" | grep -q '"running": true' && break; sleep 3; done
  echo "$st" | jq1 '{k: d[k] for k in ("done","noProxy","proxy","lobby","bootstrapError")}'
  check "fresh install: the default proxy was created and runs" bash -c "echo '$st' | grep -q '\"running\": true'"
  check "fresh install: proxy is a static task \"Proxy\" in group proxy" bash -c "$(declare -f cd4); cd4 cloud task show Proxy --json | grep -q '\"static\": true'"
  check "fresh install: the forwarding secret is in secrets/ (600)" test "$(stat -c %a "$HOME_T/secrets/forwarding.secret")" = 600
  check "fresh install: setup not done yet, no lobby (EULA)" bash -c "echo '$st' | grep -q '\"done\": false'"
}

step_setup() {
  cd4 setup --eula --proxy-port "$PROXY" --lobby-memory 768M | tail -n 4
  for _ in $(seq 1 100); do cd4 cloud service list | grep -q "^lobby-1 .*running" && break; sleep 3; done
  check "setup: proxy moved to port $PROXY" bash -c "$(declare -f cd4 jq1); cd4 setup --json | jq1 'd[\"proxy\"][\"port\"]' | grep -qx $PROXY"
  check "setup: lobby-1 runs (after the EULA)" bash -c "$(declare -f cd4); cd4 cloud service list | grep -q '^lobby-1 .*running'"
  check "setup: done" bash -c "$(declare -f cd4); cd4 setup --json | grep -q '\"done\": true'"
}

step_offline() {
  # test only: offline mode so that the test client can join; placeholder test plugin into the lobby template;
  # permissions with an own PostgreSQL container
  sed -i 's/^online-mode = true/online-mode = false/' "$HOME_T/services/static/proxy/velocity.toml"
  "$REPO/test/fixtures/placeholder-plugin/build.sh" "$(ls -d "$HOME_T"/cache/paper/*/libraries | head -n1)" "$BASE/PlaceholderTest.jar"
  cd4 cloud template upload lobby/default "$BASE/PlaceholderTest.jar" --path plugins >/dev/null
  cd4 perms container --port "$DB" | tail -n 2
  cd4 perms enable >/dev/null
  cd4 server restart proxy --warn 0 | tail -n 1
  for s in $(cd4 cloud service list --json | jq1 '" ".join(x["id"] for x in d if x.get("task")=="Lobby")'); do cd4 cloud service stop "$s" --warn 0 | tail -n 1; done
  for _ in $(seq 1 100); do cd4 cloud service list | grep -q "^lobby-1 .*running" && break; sleep 3; done
  check "LuckPerms installed in the proxy" bash -c "ls '$HOME_T/services/static/proxy/plugins' | grep -q LuckPerms-Velocity"
  check "LuckPerms installed in the new lobby service" bash -c "ls $HOME_T/services/tmp/lobby-1-*/plugins | grep -q LuckPerms-Bukkit"
  check ".craftdeck/env of the lobby has the context lobby" bash -c "grep -q \"LUCKPERMS_SERVER='lobby'\" $HOME_T/services/tmp/lobby-1-*/.craftdeck/env"
  check "the env file has no password (only sources secrets/)" bash -c "! grep -q LUCKPERMS_DATA_PASSWORD= $HOME_T/services/tmp/lobby-1-*/.craftdeck/env"
}

step_scenario() {
  CRAFTDECK_HOME="$HOME_T" TEST_PORT="$PROXY" timeout 590 python3 "$REPO/test/scenario_v04.py" && ok "scenario_v04" || bad "scenario_v04"
}

step_noproxy() {
  # an existing network without a proxy (e.g. installed before 0.4): nothing happens on its own, the banner offers it
  rm -rf "$HOME_B" "$PREFIX_B" && mkdir -p "$HOME_B"
  printf '{"version":1,"panel":{"port":%s,"bind":["127.0.0.1"]},"servers":[],"cloud":{"groups":[{"name":"lobby","templates":[],"jvmFlags":[],"properties":{},"fallback":true,"maintenance":false}],"tasks":[]}}\n' "$PANEL_B" > "$HOME_B/config.json"
  "$BASE"/pkg/craftdeck-*/scripts/install.sh --home "$HOME_B" --prefix "$PREFIX_B" --service "$SVC_B" --no-cli --port "$PANEL_B" --bind 127.0.0.1 | tail -n 1
  sleep 8
  local cdb="CRAFTDECK_HOME=$HOME_B CRAFTDECK_URL=http://127.0.0.1:$PANEL_B node $PREFIX_B/current/panel/cli/craftdeck.mjs"
  check "existing network without proxy: nothing created on its own" bash -c "$cdb server list --json | grep -q '^\[\]'"
  check "existing network without proxy: setup reports noProxy" bash -c "$cdb setup --json | grep -q '\"noProxy\": true'"
  PLAYWRIGHT="${PLAYWRIGHT:-playwright}" timeout 400 node "$REPO/test/noproxy-ui.mjs" "http://127.0.0.1:$PANEL_B" && ok "banner -> click -> setup dialog -> proxy runs" || bad "banner -> click -> setup dialog -> proxy runs"
  check "the proxy runs afterwards" bash -c "$cdb setup --json | grep -q '\"running\": true'"
}

step_cleanup() {
  for h in "$HOME_T:$PANEL:$PREFIX" "$HOME_B:$PANEL_B:$PREFIX_B"; do
    IFS=: read -r hh pp pf <<<"$h"
    [ -f "$pf/current/panel/cli/craftdeck.mjs" ] || continue
    local c="node $pf/current/panel/cli/craftdeck.mjs"
    CRAFTDECK_HOME="$hh" CRAFTDECK_URL="http://127.0.0.1:$pp" $c cloud task set Lobby enabled=false autostart=false minServices=0 >/dev/null 2>&1
    for s in $(CRAFTDECK_HOME="$hh" CRAFTDECK_URL="http://127.0.0.1:$pp" $c cloud service list --json 2>/dev/null | jq1 '" ".join(x["id"] for x in d)'); do
      CRAFTDECK_HOME="$hh" CRAFTDECK_URL="http://127.0.0.1:$pp" $c cloud service stop "$s" --warn 0 >/dev/null 2>&1
    done
  done
  for s in "$SVC" "$SVC_B"; do systemctl --user disable --now "$s" 2>/dev/null; rm -f "$HOME/.config/systemd/user/$s.service"; done
  systemctl --user daemon-reload
  local name; name="$(python3 -I -c 'import json,sys; print((json.load(open(sys.argv[1])).get("permissions") or {}).get("storage",{}).get("container") or "")' "$HOME_T/config.json" 2>/dev/null)"
  [ -n "$name" ] && { docker rm -f "$name" >/dev/null 2>&1; docker volume rm "$name-data" >/dev/null 2>&1; }
  rm -rf "$BASE"
  ok "test installations removed"
}

for s in "$@"; do echo "=== $s"; "step_$s"; done
echo "--- result: $PASS ok, $FAIL failed"
[ "$FAIL" = 0 ]
