#!/usr/bin/env bash
# v0.5 end-to-end test of the in-game admin command /cloud on a FRESH test installation (own program folder,
# network folder, systemd service, ports, database container) – it never touches another installation.
#   test/v05-test.sh <step> ...   steps: release fresh setup offline unit scenario panelrestart cleanup
# Env: T5_BASE (/var/tmp/craftdeck-v05-test), T5_PANEL (8428), T5_PROXY (25593), T5_DB (5497),
#      PAPER_LIBS / VELOCITY_JAR (Java build)
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
BASE="${T5_BASE:-/var/tmp/craftdeck-v05-test}"
PANEL="${T5_PANEL:-8428}"; PROXY="${T5_PROXY:-25593}"; DB="${T5_DB:-5497}"
HOME_T="$BASE/home"; PREFIX="$BASE/prog"; SVC=craftdeck-t5
PASS=0; FAIL=0
ok() { PASS=$((PASS+1)); echo "OK   $*"; }
bad() { FAIL=$((FAIL+1)); echo "FAIL $*"; }
check() { local n="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$n"; else bad "$n"; fi; }
cd5() { CRAFTDECK_HOME="$HOME_T" CRAFTDECK_URL="http://127.0.0.1:$PANEL" node "$PREFIX/current/panel/cli/craftdeck.mjs" "$@"; }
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
  "$BASE"/pkg/craftdeck-*/scripts/install.sh --home "$HOME_T" --prefix "$PREFIX" --service "$SVC" --no-cli --port "$PANEL" --bind 127.0.0.1 | tail -n 1
  for _ in $(seq 1 90); do cd5 setup --json 2>/dev/null | grep -q '"running": true' && break; sleep 3; done
  check "fresh install: the default proxy runs" bash -c "$(declare -f cd5); cd5 setup --json | grep -q '\"running\": true'"
}

step_setup() {
  cd5 setup --eula --proxy-port "$PROXY" --lobby-memory 768M | tail -n 2
  for _ in $(seq 1 100); do cd5 cloud service list | grep -q "^lobby-1 .*running" && break; sleep 3; done
  check "setup: lobby-1 runs" bash -c "$(declare -f cd5); cd5 cloud service list | grep -q '^lobby-1 .*running'"
}

step_offline() {
  # test only: offline mode so that the test client can join; permissions (LuckPerms) with an own database container
  sed -i 's/^online-mode = true/online-mode = false/' "$HOME_T/services/static/proxy/velocity.toml"
  cd5 perms container --port "$DB" | tail -n 1
  cd5 perms enable >/dev/null
  cd5 server restart proxy --warn 0 | tail -n 1
  for s in $(cd5 cloud service list --json | jq1 '" ".join(x["id"] for x in d if x.get("task")=="Lobby")'); do cd5 cloud service stop "$s" --warn 0 | tail -n 1; done
  for _ in $(seq 1 100); do cd5 cloud service list | grep -q "^lobby-[0-9]* .*running" && break; sleep 3; done
  for _ in $(seq 1 40); do cd5 perms status 2>/dev/null | grep -q "^proxy .*server=proxy" && break; sleep 3; done
  check "LuckPerms runs on the proxy" bash -c "$(declare -f cd5); cd5 perms status | grep -q '^proxy .*server=proxy'"
  check "the /cloud command is registered on the proxy" grep -q "Admin command /cloud registered" "$HOME_T/services/static/proxy/logs/latest.log"
}

step_unit() {
  VJ="$(ls "$HOME_T"/services/static/proxy/velocity*.jar | head -n1)"
  "$REPO/test/cloudtree/run.sh" "$VJ" | tail -n 1 | grep -q "all OK" && ok "unit: /cloud tree (permissions, tab completion, arguments)" || bad "unit: /cloud tree"
  node --experimental-strip-types --no-warnings "$REPO/test/unit/exec-policy.ts" | tail -n 1 | grep -q "all OK" && ok "unit: exec policy" || bad "unit: exec policy"
}

step_scenario() {
  CRAFTDECK_HOME="$HOME_T" CRAFTDECK_PROGRAM="$PREFIX/current" TEST_PORT="$PROXY" timeout 1500 python3 "$REPO/test/scenario_v05.py" && ok "scenario_v05" || bad "scenario_v05"
}

step_panelrestart() {
  # a panel restart (also an update) never stops services
  local before after
  before="$(cd5 cloud service list --json | jq1 '" ".join(sorted("%s:%s" % (x["id"], x["pid"]) for x in d if x.get("pid")))')"
  cd5 panel-restart >/dev/null
  sleep 5
  for _ in $(seq 1 60); do cd5 version >/dev/null 2>&1 && break; sleep 2; done
  sleep 3
  after="$(cd5 cloud service list --json | jq1 '" ".join(sorted("%s:%s" % (x["id"], x["pid"]) for x in d if x.get("pid")))')"
  echo "  before: $before"; echo "  after:  $after"
  [ -n "$before" ] && [ "$before" = "$after" ] && ok "panel restart: all services kept running (same processes)" || bad "panel restart: services kept running"
}

step_cleanup() {
  if [ -f "$PREFIX/current/panel/cli/craftdeck.mjs" ]; then
    cd5 cloud task set Lobby enabled=false autostart=false minServices=0 >/dev/null 2>&1
    for s in $(cd5 cloud service list --json 2>/dev/null | jq1 '" ".join(x["id"] for x in d)'); do cd5 cloud service stop "$s" --warn 0 >/dev/null 2>&1; done
  fi
  systemctl --user disable --now "$SVC" 2>/dev/null; rm -f "$HOME/.config/systemd/user/$SVC.service"; systemctl --user daemon-reload
  local name; name="$(python3 -I -c 'import json,sys; print((json.load(open(sys.argv[1])).get("permissions") or {}).get("storage",{}).get("container") or "")' "$HOME_T/config.json" 2>/dev/null)"
  [ -n "$name" ] && { docker rm -f "$name" >/dev/null 2>&1; docker volume rm "$name-data" >/dev/null 2>&1; }
  # tmux sessions only when they provably belong to this test folder
  for t in $(tmux ls -F '#{session_name}' 2>/dev/null); do
    case "$(tmux display -p -t "=$t:" '#{pane_current_path}' 2>/dev/null)" in "$BASE"/*) tmux kill-session -t "=$t:" && echo "  removed tmux $t";; esac
  done
  rm -rf "$BASE"
  ok "test installation removed"
}

for s in "$@"; do echo "=== $s"; "step_$s"; done
echo "--- result: $PASS ok, $FAIL failed"
[ "$FAIL" = 0 ]
