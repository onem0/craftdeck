#!/usr/bin/env bash
# CLI test: every core command once. Run it against a TEST node (its own CRAFTDECK_HOME, see docs/development.md),
# never against a production network. Read-only on the existing services; everything it changes it creates itself
# (group/template/task "clitest", server "clitest", a rule, a kv key) and removes again.
#   CRAFTDECK_HOME=/path/to/test-home test/cli-test.sh [path/to/craftdeck]
set -uo pipefail
CD="${1:-craftdeck}"
export CRAFTDECK_ACTOR="cli-test"
PASS=0; FAIL=0
t() { # name, command...
  local name="$1"; shift
  local out
  if out="$("$@" 2>&1)"; then PASS=$((PASS+1)); echo "OK   $name"; else FAIL=$((FAIL+1)); echo "FAIL $name: $(echo "$out" | tail -n 2)"; fi
}
expect() { # name, pattern, command...
  local name="$1" pat="$2"; shift 2
  local out
  out="$("$@" 2>&1)"
  if echo "$out" | grep -qE "$pat"; then PASS=$((PASS+1)); echo "OK   $name"; else FAIL=$((FAIL+1)); echo "FAIL $name: $(echo "$out" | tail -n 3)"; fi
}
json() { python3 -I -c "import json,sys; d=json.load(sys.stdin); print($1)"; }
PAPER=$($CD server list --json | json '([x["id"] for x in d if x["type"]=="paper" and x.get("running")] or [""])[0]')
[ -n "$PAPER" ] || { echo "no running Paper service on this node" >&2; exit 1; }

echo "--- read-only (on $PAPER)"
expect "status" "ID +NAME" $CD status
expect "server list" "running" $CD server list
t "server info" $CD server info "$PAPER"
expect "server cmd (RCON list)" "There (is|are) [0-9]+" $CD server cmd "$PAPER" list
expect "server logs" "INFO" $CD server logs "$PAPER" --tail 5
expect "server props" "server-port=" $CD server props "$PAPER"
expect "server jvm" "xmx" $CD server jvm "$PAPER"
expect "plugin list" "NAME" $CD plugin list "$PAPER"
expect "plugin search (Modrinth)" "chunky" $CD plugin search "$PAPER" chunky
expect "plugin updates (Modrinth sha512)" "NAME|name|\[\]" $CD plugin updates "$PAPER"
expect "world info" "levelName" $CD world info "$PAPER"
expect "world gamerules" "advance_time|keep_inventory" $CD world gamerules "$PAPER"
expect "update check" "latestBuild" $CD server update-check "$PAPER"
expect "cloud status" "NODE|node" $CD cloud status
expect "cloud group list" "GROUP" $CD cloud group list
expect "cloud task list" "TASK" $CD cloud task list
expect "cloud service list" "SERVICE" $CD cloud service list
expect "cloud template list" "TEMPLATE|\[\]" $CD cloud template list
expect "network" "services|SERVICE" $CD network
t "events" $CD events
t "module list" $CD module list
expect "kv get network" "\{" $CD kv get network --json
expect "audit" "TIME" $CD audit --limit 5
t "jobs" $CD jobs
expect "settings get" "allowlist" $CD settings get
expect "routes" "/api/v1/cloud/tasks" $CD routes
expect "raw api" "\"id\"" $CD api GET "/servers/$PAPER"

echo "--- kv + automation"
expect "kv set" "\"ok\": true" $CD kv set network clitest.key=42 --json
expect "kv value" "42" $CD kv get network --json
t "kv unset" $CD kv unset network clitest.key
RID=$($CD rules add --name "cli test rule" --at "2099-01-01T00:00:00Z" --action '{"type":"broadcast","message":"never"}' --json | json 'd["id"]')
expect "rules add" "cli test rule" $CD rules list
expect "rules enable" "\"enabled\": true" $CD rules enable "$RID"
expect "rules disable" "\"enabled\": false" $CD rules disable "$RID"
t "rules delete" $CD rules delete "$RID"

echo "--- backups (a local target in a temp folder, a plan with the configs of $PAPER)"
BKDIR=$(mktemp -d /var/tmp/cli-backup-XXXXXX)
expect "backup target add" "done" $CD backup target add clitest-bk --type local --path "$BKDIR/target" --name "CLI test target"
expect "backup target test" "writing, reading" $CD backup target test clitest-bk
expect "backup plan add" "plan clitest-bk created" $CD backup plan add "CLI test plan" --id clitest-bk --source "server:$PAPER" --target clitest-bk --include @configs --manual --keep last=2
expect "backup plan set" "saved" $CD backup plan set clitest-bk --keep last=3,daily=7
expect "backup run (save-off while it runs)" "done" $CD backup run clitest-bk
expect "backup list" "restic" $CD backup list --source "server:$PAPER" --target clitest-bk
SNAP=$($CD backup list --source "server:$PAPER" --target clitest-bk --json | json 'd[0]["id"]')
expect "backup files" "server.properties" $CD backup files clitest-bk "$SNAP"
expect "backup download" "✔" $CD backup download clitest-bk "$SNAP" --path server.properties --out "$BKDIR/dl.zip"
expect "backup runs" "clitest-bk" $CD backup runs --plan clitest-bk
expect "backup kit" "kit written" $CD backup kit clitest-bk --out "$BKDIR/kit.json"
expect "backup kit-done" "stored" $CD backup kit-done clitest-bk
expect "backup status" "CLI test plan" $CD backup
expect "backup plan disable" "disabled" $CD backup plan disable clitest-bk
t "backup plan remove" $CD backup plan remove clitest-bk
t "backup target remove" $CD backup target remove clitest-bk
rm -rf "$BKDIR"

echo "--- MCP: switch and tokens (created and removed again; the switch is restored)"
MCP_WAS=$($CD mcp status --json | json 'd["enabled"]')
expect "mcp permissions" "player.whitelist.add" $CD mcp permissions
expect "mcp on" "MCP server on" $CD mcp on
expect "mcp token create" "whitelist_add" $CD mcp token create clitest-mcp --allow player.whitelist.add="$PAPER" --allow server.command="$PAPER" --commands "say *;list"
expect "mcp token list" "clitest-mcp" $CD mcp token list
expect "mcp token show (limits)" "say \\*" $CD mcp token show clitest-mcp
expect "mcp token set (disable)" "disabled" $CD mcp token set clitest-mcp --disable
expect "mcp token set (permissions replaced)" "player.kick" $CD mcp token set clitest-mcp --allow player.kick --enable
expect "mcp token regenerate" "cdm_" $CD mcp token regenerate clitest-mcp
expect "mcp token refuses unknown permissions" "unknown permission" $CD mcp token set clitest-mcp --allow server.delete
expect "mcp token set (limits)" "changes:keep_inventory;advance_time=false" $CD mcp token set clitest-mcp --allow world.gamerule="$PAPER" --limit "world.gamerule:changes=keep_inventory;advance_time=false" --allow player.kick --limit "player.kick:protectedPlayers=Owner" --limit player.kick:reasonRequired=true --allow cloud.scale --limit cloud.scale:maxServices=1..5
expect "mcp token show (limits stored)" "reasonRequired" $CD mcp token show clitest-mcp
expect "mcp token refuses unknown limits" "unknown limit" $CD mcp token set clitest-mcp --allow player.kick --limit player.kick:modes=survival
t "mcp token delete" $CD mcp token delete clitest-mcp
if [ "$MCP_WAS" = "False" ]; then t "mcp off (as before)" $CD mcp off; fi

echo "--- cloud: group, template, task, service (created and removed again)"
VERSION=$($CD api GET /wizard/options | json 'd["paperVersions"][0]')
printf 'motd=cli test template\n' > /tmp/cli-tpl.properties
expect "group create" "clitest" $CD cloud group create clitest fallback=false --json
t "template create" $CD cloud template create clitest/default
t "template put" $CD cloud template put clitest/default server.properties /tmp/cli-tpl.properties
t "template mkdir" $CD cloud template mkdir clitest/default plugins
expect "template ls" "server.properties" $CD cloud template ls clitest/default
expect "template cat" "cli test template" $CD cloud template cat clitest/default server.properties
t "template download" $CD cloud template download clitest/default /tmp/cli-tpl.zip
expect "template zip" "server.properties" python3 -I -c 'import zipfile,sys; print(zipfile.ZipFile(sys.argv[1]).namelist())' /tmp/cli-tpl.zip
expect "task create (dynamic, min 0)" "CliTest" $CD cloud task create CliTest type=paper "version=$VERSION" memory=512M 'groups=["clitest"]' 'templates=["clitest/default"]' minServices=0 maxServices=1 --eula --json
expect "task show" "clitest/default" $CD cloud task show CliTest
expect "task launch" "done" $CD cloud task launch CliTest
SID=$($CD cloud service list --json | json '([x["id"] for x in d if x.get("task")=="CliTest"] or [""])[0]')
expect "service is running" "running" $CD cloud service list
expect "service got the template" "motd=cli test template" $CD server props "$SID"
expect "cmd on the service" "There (is|are) 0" $CD server cmd "$SID" list
expect "module scope: task" "\{" $CD module get bridge --scope task:CliTest --json
expect "task stop-all (dynamic service deleted)" "done" $CD cloud task stop-all CliTest --warn 0
expect "service gone" "^0$" bash -c "$CD cloud service list | grep -c '^$SID ' || true"
t "task delete" $CD cloud task delete CliTest
t "template delete" $CD cloud template delete clitest/default
t "group delete" $CD cloud group delete clitest
rm -f /tmp/cli-tpl.properties /tmp/cli-tpl.zip

echo "--- standalone server (created and removed again)"
expect "server create (no velocity)" "done" $CD server create --id clitest --name "CLI test" --version "$VERSION" --memory 1G --no-velocity --eula
expect "server set-prop" "restartRequired" $CD server set-prop clitest motd=cli-test max-players=5
expect "server jvm set" "1G" $CD server jvm clitest --xmx 1G --xms 256M
expect "server start" "done" $CD server start clitest
expect "server cmd on test server" "There (is|are) 0" $CD server cmd clitest list
expect "world gamerule set" "set to|Gamerule|gamerule" $CD world gamerule clitest keep_inventory true
expect "world time" "time|Set" $CD world time clitest noon
expect "plugin install (Modrinth)" "done" $CD plugin install clitest chunky
expect "file get" "max-players=5" $CD file get clitest server.properties
printf '# cli test\nsettings:\n  allow-end: true\n' > /tmp/cli-bukkit.yml
t "file put (yaml checked)" $CD file put clitest bukkit.yml /tmp/cli-bukkit.yml
expect "server stop" "done" $CD server stop clitest --warn 0
expect "world new (archive old)" "archived" $CD world new clitest world --seed 42 --archive-old
expect "server autostart" "\"autostart\": true" $CD server autostart clitest on
expect "server remove" "done" $CD server remove clitest --confirm clitest
rm -f /tmp/cli-bukkit.yml

echo "--- result: $PASS ok, $FAIL failed"
[ "$FAIL" = 0 ]
