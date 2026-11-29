#!/usr/bin/env bash
# End-to-end test of craftdeck's self-update on a TEST instance (own program folder, own network folder, own systemd
# user service, own port, own scratch git repository) – it never touches another installation.
#
#   test/update-test.sh <step> ...      steps: setup source bridges broken crash ui rollback release branch cleanup
#
# Env: UTEST_BASE (default /var/tmp/craftdeck-update-test), UTEST_PORT (8423), UTEST_SERVICE (craftdeck-utest),
#      UTEST_PORTS (30400) first game port of the test node, SEED_JARS (folder with paper-<v>-<build>.jar to copy
#      into the test cache, optional), PAPER_LIBS / VELOCITY_JAR (Java build dependencies, see build.sh),
#      PLAYWRIGHT (for the "ui" step), MC_VERSION (26.3), MC_BUILD (pinned Paper build, optional)
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
BASE="${UTEST_BASE:-/var/tmp/craftdeck-update-test}"
PORT="${UTEST_PORT:-8423}"
SVC="${UTEST_SERVICE:-craftdeck-utest}"
GP="${UTEST_PORTS:-30400}"
HOME_T="$BASE/home"; PREFIX="$BASE/prog"; SRC="$BASE/src"
MCV="${MC_VERSION:-26.3}"
export HOME_T PREFIX PORT
PASS=0; FAIL=0
ok() { PASS=$((PASS+1)); echo "OK   $*"; }
bad() { FAIL=$((FAIL+1)); echo "FAIL $*"; }
check() { local name="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$name"; else bad "$name"; fi; }
cdu() { CRAFTDECK_HOME="$HOME_T" CRAFTDECK_URL="http://127.0.0.1:$PORT" node "$PREFIX/current/panel/cli/craftdeck.mjs" "$@"; }
cdt() { local t="$1"; shift; CRAFTDECK_HOME="$HOME_T" CRAFTDECK_URL="http://127.0.0.1:$PORT" timeout "$t" node "$PREFIX/current/panel/cli/craftdeck.mjs" "$@"; }
vid() { cdu version --json | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["id"])'; }
jq1() { python3 -I -c "import json,sys; d=json.load(sys.stdin); print($1)"; }
lobby_pid() { cdu cloud service list --json | jq1 '([str(x.get("pid") or "") for x in d if x.get("task")=="Lobby" and x.get("state")=="running"] or [""])[0]'; }
commit() { (cd "$SRC" && git add -A && git commit -qm "$1" && git rev-parse --short=7 HEAD); }
pkgver() { node -p "require('$SRC/panel/package.json').version"; }

step_setup() {
  systemctl --user stop "$SVC" 2>/dev/null; rm -rf "$BASE"; mkdir -p "$BASE"
  git clone -q --branch main "$REPO" "$SRC" && (cd "$SRC" && git config user.name "craftdeck test" && git config user.email "test@example.invalid")
  mkdir -p "$HOME_T"
  "$SRC/scripts/install.sh" --home "$HOME_T" --prefix "$PREFIX" --service "$SVC" --no-cli --port "$PORT" --bind 127.0.0.1 | tail -n 3
  check "version A is running" test "$(vid)" = "$(pkgver)"
  # a small dynamic task so that there is a running service during the updates (autostart: no proxy needed)
  mkdir -p "$HOME_T/cache/jars"; [ -n "${SEED_JARS:-}" ] && cp -a "$SEED_JARS"/paper-"$MCV"-*.jar "$HOME_T/cache/jars/" 2>/dev/null
  cdu cloud node set local "portRange=[$GP,$((GP+49))]" "rconPortRange=[$((GP+50)),$((GP+99))]" ramBudgetMb=3000 >/dev/null
  cdu cloud group create lobby fallback=true >/dev/null
  cdu cloud template create lobby/test >/dev/null
  printf 'motd=update test\n' > "$BASE/sp.properties" && cdu cloud template put lobby/test server.properties "$BASE/sp.properties" >/dev/null
  cdu cloud task create Lobby type=paper "version=$MCV" ${MC_BUILD:+build=$MC_BUILD} memory=768M 'groups=["lobby"]' 'templates=["lobby/test"]' minServices=1 maxServices=2 autostart=true --eula >/dev/null
  for _ in $(seq 1 60); do [ -n "$(lobby_pid)" ] && break; sleep 5; done
  check "a dynamic service is running" test -n "$(lobby_pid)"
  check "it got the shipped bridge" bash -c "$(declare -f cdu); cdu update bridges | grep -q 'current'"
}

step_source() {
  cdu update channel source --dir "$SRC" --branch main >/dev/null
  # B changes the Paper bridge (new fingerprint) and the changelog
  sed -i '0,/^package /s//\/\/ update test B\npackage /' "$SRC/bridge/paper/src/main/java/dev/craftdeck/bridge/BridgePlugin.java"
  echo "- update test B" >> "$SRC/CHANGELOG.md"
  local b; b="$(commit "test: update B")"
  cdu update check | sed -n '1,12p'
  check "update B offered" bash -c "$(declare -f cdu); cdu update status --json | grep -q '\"id\": \"$(pkgver)+$b\"'"
  local pid; pid="$(lobby_pid)"
  cdt 900 update apply | tail -n 6
  check "B is running" test "$(vid)" = "$(pkgver)+$b"
  check "the service kept running (same pid $pid)" test "$(lobby_pid)" = "$pid"
  check "last result ok" bash -c "$(declare -f cdu); cdu update status --json | grep -q '\"ok\": true'"
  check "the bridge of the old service is outdated now" bash -c "$(declare -f cdu); cdu update bridges | grep -q outdated"
}

step_bridges() {
  cdt 600 update rolling Lobby | tail -n 5
  check "all bridges current after the rolling replace" bash -c "$(declare -f cdu); ! cdu update bridges | grep -q outdated"
  check "a service is running" test -n "$(lobby_pid)"
}

step_broken() {
  local before; before="$(vid)"
  printf '\nexport const BROKEN = (\n' >> "$SRC/panel/server/utils/version.ts"
  commit "test: broken build" >/dev/null
  cdu update check >/dev/null
  cdt 900 update apply 2>&1 | tail -n 3
  check "a broken build is not installed (still $before)" test "$(vid)" = "$before"
  check "the current version is unchanged" test "$(basename "$(readlink "$PREFIX/current")")" = "$before"
  (cd "$SRC" && git reset -q --hard HEAD~1)
}

step_crash() {
  local before pid; before="$(vid)"; pid="$(lobby_pid)"
  # D: a database migration + a failure that only happens outside of the smoke test (cloud manager start)
  python3 - "$SRC" <<'PY'
import sys
src = sys.argv[1]
p = src + "/panel/server/utils/db.ts"; s = open(p).read()
s = s.replace("  `ALTER TABLE modules ADD COLUMN providers TEXT;`\n]", "  `ALTER TABLE modules ADD COLUMN providers TEXT;`,\n  `ALTER TABLE settings ADD COLUMN update_test TEXT;`\n]")
open(p, "w").write(s)
p = src + "/panel/server/plugins/startup.ts"; s = open(p).read()
s = s.replace("      startCloudManager()\n", "      startCloudManager()\n      throw new Error('update test: failure outside of the smoke test')\n", 1)
open(p, "w").write(s)
PY
  local d; d="$(commit "test: crash after restart")"
  cdu update check >/dev/null
  cdt 900 update apply 2>&1 | tail -n 3
  check "D was rolled back automatically (running $before again)" test "$(vid)" = "$before"
  check "result: failed + rolled back + database restored" bash -c "$(declare -f cdu); cdu update status --json | python3 -I -c 'import json,sys; r=json.load(sys.stdin)[\"lastResult\"]; sys.exit(0 if (not r[\"ok\"]) and r[\"rolledBack\"] and r[\"restoredDb\"] and r[\"to\"].endswith(\"$d\") else 1)'"
  check "the database schema is the old one again" bash -c "$(declare -f cdu); cdu api GET /updates >/dev/null && node -e \"const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync('$HOME_T/data/craftdeck.db',{readOnly:true}); process.exit(db.prepare('PRAGMA table_info(settings)').all().some(c=>c.name==='update_test')?1:0)\""
  check "the service kept running" test "$(lobby_pid)" = "$pid"
  (cd "$SRC" && git reset -q --hard HEAD~1)
}

step_ui() {
  echo "- update test E" >> "$SRC/CHANGELOG.md"
  local e; e="$(commit "test: update E (ui)")"
  cdu update check >/dev/null
  PLAYWRIGHT="${PLAYWRIGHT:-playwright}" node "$REPO/test/update-ui.mjs" "http://127.0.0.1:$PORT" "$(pkgver)+$e" && ok "banner, buttons and restart in the browser" || bad "banner, buttons and restart in the browser"
  check "E is running" test "$(vid)" = "$(pkgver)+$e"
}

step_rollback() {
  local cur prev; cur="$(vid)"; prev="$(cdu update status --json | jq1 'd["previous"]')"
  cdt 300 update rollback | tail -n 2
  check "rollback to the previous version ($prev)" test "$(vid)" = "$prev"
  cdt 300 update apply "$cur" | tail -n 2
  check "back to $cur (installed version, no rebuild)" test "$(vid)" = "$cur"
}

step_release() {
  local pid; pid="$(lobby_pid)"
  # F: version 0.0.1 higher, packaged like a GitHub release and served by a fake GitHub API on 127.0.0.1
  local v; v="$(node -p "const v=require('$SRC/panel/package.json').version.split('.').map(Number); v[2]++; v.join('.')")"
  node -e "const f='$SRC/panel/package.json'; const p=require(f); p.version='$v'; require('fs').writeFileSync(f, JSON.stringify(p, null, 2) + '\n')"
  commit "test: release $v" >/dev/null
  rm -rf "$BASE/rel-src" "$BASE/gh" && mkdir -p "$BASE/rel-src" "$BASE/gh"
  (cd "$SRC" && git archive --format=tar HEAD | tar -x -C "$BASE/rel-src")
  (cd "$BASE/rel-src" && CRAFTDECK_RELEASE_OUT="$BASE/gh/assets" CRAFTDECK_BUILD_REPO=test/craftdeck CRAFTDECK_BUILD_COMMIT="$(cd "$SRC" && git rev-parse HEAD)" timeout 900 scripts/release.sh >/dev/null 2>&1) && ok "release package $v built" || bad "release package $v built"
  cp "$BASE/gh/assets/craftdeck-$v.tar.gz" "$BASE/gh/assets/good.tar.gz"
  tmux kill-session -t "=$SVC-gh" 2>/dev/null
  tmux new-session -d -s "$SVC-gh" "node '$REPO/test/fake-github.mjs' 8499 '$BASE/gh' '$v'"
  sleep 1
  cdu update set apiBase=http://127.0.0.1:8499 >/dev/null
  cdu update channel release --repo test/craftdeck >/dev/null
  check "release $v offered" bash -c "$(declare -f cdu); cdu update check --json | grep -q '\"id\": \"$v\"'"
  # tampered package: one byte changed -> sha256 mismatch
  python3 -I -c "import sys; p=sys.argv[1]; b=bytearray(open(p,'rb').read()); b[-100]^=1; open(p,'wb').write(b)" "$BASE/gh/assets/craftdeck-$v.tar.gz"
  local before; before="$(vid)"
  cdt 300 update apply 2>&1 | tail -n 2
  check "a tampered release is rejected (still $before)" test "$(vid)" = "$before"
  cp "$BASE/gh/assets/good.tar.gz" "$BASE/gh/assets/craftdeck-$v.tar.gz"
  cdt 300 update apply | tail -n 2
  check "release $v is running" test "$(vid)" = "$v"
  check "the service kept running" test "$(lobby_pid)" = "$pid"
  tmux kill-session -t "=$SVC-gh" 2>/dev/null
}

step_branch() {
  # the scratch repository plays the remote: the panel mirrors it (bare clone) and builds the branch head
  echo "- update test G (branch)" >> "$SRC/CHANGELOG.md"
  local g; g="$(commit "test: update G (branch channel)")"
  cdu update set "repoUrl=$SRC" >/dev/null
  cdu update channel branch --repo test/craftdeck --branch main >/dev/null
  check "branch update offered" bash -c "$(declare -f cdu); cdu update check --json | grep -q '\"id\": \"$(pkgver)+$g\"'"
  cdt 900 update apply | tail -n 2
  check "branch build $(pkgver)+$g is running" test "$(vid)" = "$(pkgver)+$g"
  check "the mirror is inside the program folder" test -d "$PREFIX/build/mirror.git"
}

step_cleanup() {
  cdu cloud task set Lobby enabled=false autostart=false minServices=0 >/dev/null 2>&1
  for s in $(cdu cloud service list --json 2>/dev/null | jq1 '" ".join(x["id"] for x in d)'); do cdu cloud service stop "$s" --warn 0 >/dev/null 2>&1; done
  systemctl --user disable --now "$SVC" 2>/dev/null
  rm -f "$HOME/.config/systemd/user/$SVC.service"; systemctl --user daemon-reload
  tmux kill-session -t "=$SVC-gh" 2>/dev/null
  rm -rf "$BASE"
  ok "test instance removed"
}

for s in "$@"; do
  echo "=== $s"
  "step_$s"
done
echo "--- result: $PASS ok, $FAIL failed"
[ "$FAIL" = 0 ]
