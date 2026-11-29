#!/usr/bin/env python3
"""v0.5 scenario on a TEST network (never production): the in-game admin command /cloud.

Players: Pleb1 (no permission), Helper1 (only craftdeck.command.cloud.list), Admin1 (craftdeck.command.cloud.*).
Checks every sub command against the real network (services really start/stop, players really move), the
confirmation for services with players, maintenance + bypass list, notifications, exec + its policy, the audit log
(actor player:<name>), the proxy console, and that a Paper service token cannot run admin actions.

Needs: a test node set up by test/v05-test.sh (proxy in OFFLINE mode on TEST_PORT, lobby running, LuckPerms storage).
  CRAFTDECK_HOME=<test home> TEST_PORT=25593 python3 test/scenario_v05.py"""
import json, os, re, subprocess, sys, time, urllib.error, urllib.parse, urllib.request
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from mctest import Client  # noqa: E402
sys.stdout.reconfigure(line_buffering=True)

HOME = os.environ["CRAFTDECK_HOME"]
CFG = json.load(open(os.path.join(HOME, "config.json")))
BASE = f"http://127.0.0.1:{CFG['panel']['port']}/api/v1"
TOKEN = open(os.path.join(HOME, "api-token")).read().strip()
PORT = int(os.environ.get("TEST_PORT", "25593"))
ok_all = True


def check(name, ok, info=""):
    global ok_all
    ok_all &= bool(ok)
    print(("OK   " if ok else "FAIL ") + name + (("  -> " + str(info)[:400]) if info and not ok else ""))
    return ok


def api(method, path, body=None, query=None, token=None, client="cli"):
    url = BASE + path + ("?" + urllib.parse.urlencode(query) if query else "")
    req = urllib.request.Request(url, method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={"authorization": "Bearer " + (token or TOKEN), "content-type": "application/json", "x-craftdeck-client": client})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"null")
        except Exception:
            return e.code, None


def A(method, path, body=None, query=None):
    return api(method, path, body, query)[1]


def wait(pred, timeout=30, step=1):
    end = time.time() + timeout
    while time.time() < end:
        try:
            v = pred()
        except Exception:
            v = None
        if v:
            return v
        time.sleep(step)
    return None


def where(name):
    p = next((p for p in A("GET", "/cloud/network")["players"] if p["name"] == name), None)
    return p["service"] if p else None


def services():
    return {s["id"]: s for s in A("GET", "/cloud/services")}


def run(c, cmd, pattern, timeout=20):
    """Sends a command and waits for a chat line matching pattern; returns the line (or None)."""
    c.drain()
    c.command(cmd)
    rx = re.compile(pattern)
    r = c.wait(lambda k, d: k == "chat" and rx.search(d), timeout)
    return r[1] if r else None


def chat_since(c, n0):
    return "\n".join(c.chat[n0:])


def perm(user, node, value=True):
    return A("POST", "/permissions/apply", {"op": "user.node.set", "user": user, "node": node, "value": value})


# ---------------------------------------------------------------- players and permissions
def join(name, tries=4):
    for _ in range(tries):
        c = Client(name, port=PORT)
        if c.wait(lambda k, d: k == "joined", 60):
            return c
        c.close()
        time.sleep(10)
    return None


# a lobby must be running and registered at the proxy (the bridge syncs every 10 s)
check("a lobby service is running", wait(lambda: any(x["state"] == "running" and x["type"] == "paper" for x in A("GET", "/cloud/network")["services"]), 180, 3))
time.sleep(12)
clients = {}
for n in ("Admin1", "Helper1", "Pleb1"):
    clients[n] = join(n)
    if not check(f"{n} joined", clients[n]):
        sys.exit(1)
    time.sleep(4)  # Velocity's login rate limit
adm, hlp, pleb = clients["Admin1"], clients["Helper1"], clients["Pleb1"]
wait(lambda: all(where(n) for n in clients), 30)
perm("Admin1", "craftdeck.command.cloud")
perm("Admin1", "craftdeck.command.cloud.*")
perm("Helper1", "craftdeck.command.cloud")
perm("Helper1", "craftdeck.command.cloud.list")
time.sleep(2)

# ---------------------------------------------------------------- permissions
n0 = len(pleb.chat)
pleb.drain()
pleb.command("cloud list")
time.sleep(3)
txt = chat_since(pleb, n0)
check("no permission: /cloud list is refused (no service list)", "services" not in txt and "lobby-1" not in txt, txt)
line = run(hlp, "cloud list", r"\d+ services")
check("only list permission: /cloud list works", line, hlp.chat[-3:])
n0 = len(hlp.chat)
hlp.command("cloud stop lobby-1")
time.sleep(3)
check("only list permission: /cloud stop is refused", "Stopping" not in chat_since(hlp, n0) and services()["lobby-1"]["state"] == "running", chat_since(hlp, n0))
n0 = len(hlp.chat)
hlp.command("cloud help")
time.sleep(2)
h = chat_since(hlp, n0)
check("help shows only permitted sub commands", "/cloud list" in h and "/cloud stop" not in h and "/cloud exec" not in h, h)
n0 = len(adm.chat)
adm.command("cloud help")
time.sleep(2)
h = chat_since(adm, n0)
check("help for an admin shows all sub commands", all("/cloud " + s in h for s in ("list", "service", "tasks", "start", "stop", "restart", "send", "find", "cmd", "copy", "maintenance", "notify", "exec")), h)

# ---------------------------------------------------------------- list, service, tasks, task, groups
line = run(adm, "cloud list", r"\d+ services")
time.sleep(1)
check("list: services with state, players, RAM", line and any("lobby-1" in x and "running" in x and "MB" in x for x in adm.chat[-6:]), adm.chat[-6:])
check("list: alias /cd and /craftdeck", run(adm, "cd list lobby", r"\d+ services in lobby") and run(adm, "craftdeck services", r"\d+ services"), adm.chat[-3:])
n0 = len(adm.chat)
run(adm, "cloud service lobby-1", r"lobby-1 running")
time.sleep(2)
t = chat_since(adm, n0)
check("service: details (task, players, TPS, RAM, port, templates)", all(x in t for x in ("task Lobby", "players", "TPS", "RAM", "port", "templates lobby/default")), t)
check("service: unknown name gives a clear error", run(adm, "cloud service nope-9", r"Unknown service nope-9"), adm.chat[-2:])
check("tasks", run(adm, "cloud tasks", r"\d+ tasks") and wait(lambda: any(x.startswith("  Lobby") or " Lobby " in x for x in adm.chat[-5:]), 5), adm.chat[-5:])
check("task: details", run(adm, "cloud task Lobby", r"Task Lobby") , adm.chat[-3:])
check("task set max", run(adm, "cloud task Lobby set max 4", r"Task Lobby changed .*max 4") and A("GET", "/cloud/tasks/Lobby")["maxServices"] == 4, adm.chat[-2:])
check("groups", run(adm, "cloud groups", r"\d+ groups") and wait(lambda: any("lobby" in x and "fallback" in x for x in adm.chat[-5:]), 5), adm.chat[-5:])

# ---------------------------------------------------------------- start + notifications
n0 = len(adm.chat)
line = run(adm, "cloud start Lobby 1", r"lobby-\d+ is online", 240)
new = re.search(r"(lobby-\d+) is online", line or "")
lob2 = new.group(1) if new else None
check("start: a new service is created and reported online", lob2 and services().get(lob2, {}).get("state") == "running", chat_since(adm, n0))
check("notify: 'is starting' message for the admin", re.search(r"lobby-\d+ is starting", chat_since(adm, n0)), chat_since(adm, n0))
check("notify: nothing for players without permission", "is starting" not in "\n".join(pleb.chat), pleb.chat[-3:])
wait(lambda: lob2 in [x["name"] for x in A("GET", "/cloud/network")["services"] if x["state"] == "running"], 20)
time.sleep(5)  # the proxy registers the new service (network push / every 10 s)

# ---------------------------------------------------------------- send, connect, find, players
check("send all <service>", run(adm, f"cloud send all {lob2}", r"Sent \d+ players? to " + lob2, 40), adm.chat[-2:])
check("send all: every player is really on the target", wait(lambda: all(where(n) == lob2 for n in clients), 20), {n: where(n) for n in clients})
check("send service:<from> <to>", run(adm, f"cloud send service:{lob2} lobby-1", r"Sent 3 players to lobby-1", 40) and wait(lambda: all(where(n) == "lobby-1" for n in clients), 20), {n: where(n) for n in clients})
check("send <player> group:lobby (load balancing: the emptier lobby)", run(adm, "cloud send Pleb1 group:lobby", r"Sent 1 player to " + lob2, 40) and wait(lambda: where("Pleb1") == lob2, 20), where("Pleb1"))
check("send here <service> (everyone on my server)", run(adm, f"cloud send here {lob2}", r"Sent 2 players to " + lob2, 40) and wait(lambda: where("Admin1") == lob2 and where("Helper1") == lob2, 20), {n: where(n) for n in clients})
check("send group:lobby <service>", run(adm, "cloud send group:lobby lobby-1", r"Sent 3 players to lobby-1", 40) and wait(lambda: all(where(n) == "lobby-1" for n in clients), 20), {n: where(n) for n in clients})
check("send: unknown target", run(adm, "cloud send Pleb1 nowhere-1", r"Unknown or offline service nowhere-1"), adm.chat[-2:])
check("connect <service> (myself)", (adm.command(f"cloud connect {lob2}") or True) and wait(lambda: where("Admin1") == lob2, 20), where("Admin1"))
check("find <player>", run(adm, "cloud find Pleb1", r"Pleb1 is on lobby-1"), adm.chat[-2:])
n0 = len(adm.chat)
run(adm, "cloud players", r"3 players")
time.sleep(1)
check("players: who is where", re.search(r"lobby-1 \(2\):.*Helper1.*Pleb1", chat_since(adm, n0)) and re.search(lob2 + r" \(1\):.*Admin1", chat_since(adm, n0)), chat_since(adm, n0))

# ---------------------------------------------------------------- cmd
n0 = len(adm.chat)
run(adm, "cloud cmd lobby-1 list", r"lobby-1 ›")
time.sleep(2)
check("cmd: console command with output", re.search(r"There are 2 of a max", chat_since(adm, n0)), chat_since(adm, n0))

# ---------------------------------------------------------------- stop with players (confirmation), restart, --no-restart
n0 = len(adm.chat)
line = run(adm, "cloud stop lobby-1 --warn 0", r"Stop lobby-1 – 2 players are on it", 20)
check("stop: a service with players asks for /cloud confirm", line and services()["lobby-1"]["state"] == "running", chat_since(adm, n0))
check("confirm: runs the stop", run(adm, "cloud confirm", r"lobby-1 stopped", 120), chat_since(adm, n0))
check("stop: the players moved to the other lobby", wait(lambda: where("Pleb1") == lob2 and where("Helper1") == lob2, 30), {n: where(n) for n in clients})
check("stop: lobby-1 is gone (dynamic service, minimum still met)", wait(lambda: "lobby-1" not in services(), 30), list(services()))
check("confirm: nothing left to confirm", run(adm, "cloud confirm", r"Nothing to confirm"), adm.chat[-2:])
line = run(adm, "cloud start Lobby", r"lobby-\d+ is online", 240)
lob3 = re.search(r"(lobby-\d+) is online", line or "")
lob3 = lob3.group(1) if lob3 else None
check("start (count 1 by default)", lob3 and lob3 != lob2, line)
pid3 = services()[lob3]["pid"]
line = run(adm, f"cloud restart {lob3}", rf"{lob3} was replaced by (a fresh )?lobby-\d+", 240)
lob4 = re.search(r"replaced by (?:a fresh )?(lobby-\d+)", line or "")
lob4 = lob4.group(1) if lob4 else None
check("restart: an empty dynamic service is replaced by a fresh one (no confirmation)", lob4 and services().get(lob4, {}).get("state") == "running" and services()[lob4]["pid"] != pid3, (line, pid3))
run(adm, "cloud task Lobby set min 2", r"Task Lobby changed")
line = run(adm, f"cloud stop {lob4} --no-restart", rf"{lob4} stopped", 120)
time.sleep(25)  # the manager would start a replacement within this time
t = A("GET", "/cloud/tasks/Lobby")
check("stop --no-restart: minServices lowered, no replacement", line and t["minServices"] == 1 and len([s for s in services().values() if s["task"] == "Lobby"]) == 1, (line, t["minServices"], list(services())))

# ---------------------------------------------------------------- copy
n0 = len(adm.chat)
run(adm, f"cloud copy {lob2}", rf"Copy {lob2} into the template lobby/default")
check("copy: asks first, then copies into the task's template", run(adm, "cloud confirm", rf"{lob2} copied into lobby/default", 120), chat_since(adm, n0))

# ---------------------------------------------------------------- maintenance + bypass list
check("maintenance: status", run(adm, "cloud maintenance", r"Maintenance network: off"), adm.chat[-2:])
check("maintenance on", run(adm, "cloud maintenance on", r"Maintenance on .*for the network") and A("GET", "/cloud")["maintenance"] is True, adm.chat[-2:])
time.sleep(3)
late = Client("Late1", port=PORT)
denied = late.wait(lambda k, d: k in ("disconnect", "login_disconnect", "closed"), 15)
check("maintenance: a player without bypass is refused", denied, denied)
check("maintenance bypass add", run(adm, "cloud maintenance bypass add Late1", r"Late1 added to the maintenance bypass list"), adm.chat[-2:])
time.sleep(5)
late = Client("Late1", port=PORT)
check("maintenance: a player on the bypass list may join", late.wait(lambda k, d: k == "joined", 30))
late.close()
check("maintenance bypass list", run(adm, "cloud maintenance bypass list", r"bypass list.*Late1"), adm.chat[-2:])
check("maintenance bypass remove", run(adm, "cloud maintenance bypass remove Late1", r"Late1 removed from"), adm.chat[-2:])
check("maintenance on task:Lobby / off", run(adm, "cloud maintenance on task:Lobby", r"Maintenance on .*task Lobby") and A("GET", "/cloud/tasks/Lobby")["maintenance"] is True
      and run(adm, "cloud maintenance off task:Lobby", r"Maintenance off") and A("GET", "/cloud/tasks/Lobby")["maintenance"] is False, adm.chat[-3:])
check("maintenance off", run(adm, "cloud maintenance off", r"Maintenance off .*the network") and A("GET", "/cloud")["maintenance"] is False, adm.chat[-2:])

# ---------------------------------------------------------------- notify off/on
check("notify off", run(adm, "cloud notify off", r"Notifications off"), adm.chat[-2:])
n0 = len(adm.chat)
line = run(adm, "cloud start Lobby", r"lobby-\d+ is online", 240)
lob5 = re.search(r"(lobby-\d+) is online", line or "").group(1) if line else None
check("notify off: no 'is starting' message", lob5 and "is starting" not in chat_since(adm, n0), chat_since(adm, n0))
check("notify on", run(adm, "cloud notify on", r"Notifications on"), adm.chat[-2:])
n0 = len(adm.chat)
run(adm, f"cloud stop {lob5}", rf"{lob5} stopped", 120)
time.sleep(2)
check("notify on: 'stopped' message (besides the answer of the command)", len(re.findall(rf"{lob5} stopped", chat_since(adm, n0))) >= 2, chat_since(adm, n0))

# ---------------------------------------------------------------- exec
n0 = len(adm.chat)
run(adm, "cloud exec cloud task list", r"craftdeck cloud task list")
time.sleep(6)
check("exec: CLI output in the chat", "Lobby" in chat_since(adm, n0) and "Proxy" in chat_since(adm, n0), chat_since(adm, n0))
check("exec: denylist (token)", run(adm, "cloud exec token rotate", r"not available in game"), adm.chat[-2:])
check("exec: denylist (alias + flag trick)", run(adm, "cloud exec --x status updates apply", r"not available in game"), adm.chat[-2:])
check("exec: JVM flags stay in the panel", run(adm, 'cloud exec cloud task set Lobby jvmFlags=["-Dx=1"]', r"decides what runs on the machine"), adm.chat[-2:])

# ---------------------------------------------------------------- audit log
aud = A("GET", "/audit", query={"limit": 300, "q": "player:Admin1"})
acts = [(r["action"], r["target"], r["ok"], r["source"]) for r in aud]
check("audit: in-game actions with actor player:Admin1 (source ingame)", all(r["actor"] == "player:Admin1" for r in aud) and all(r["source"] == "ingame" for r in aud) and len(aud) > 10, acts[:5])
check("audit: stop with target and result", any(a == "ingame.command" and t == "lobby-1" and ok for a, t, ok, _ in acts), acts)
check("audit: the job itself is recorded with the player", any(a == "service.stop" and t == "lobby-1" for a, t, ok, _ in acts), acts)
check("audit: send", any(a == "ingame.send" for a, t, ok, _ in acts), acts)
check("audit: exec (allowed and refused)", any(a == "ingame.exec" and ok for a, t, ok, _ in acts) and any(a == "ingame.exec" and not ok for a, t, ok, _ in acts), acts)

# ---------------------------------------------------------------- security of /sdk/admin
lobby_dir = A("GET", f"/servers/{lob2}")["dir"]
paper_token = json.load(open(os.path.join(lobby_dir, ".craftdeck", "service.json")))["token"]
st, body = api("POST", "/sdk/admin", {"actor": {"kind": "player", "name": "Admin1"}, "op": "request", "method": "PUT", "path": "/cloud/maintenance", "body": {"enabled": True}}, token=paper_token, client="sdk")
check("a Paper service token cannot run admin actions (403)", st == 403 and A("GET", "/cloud")["maintenance"] is False, (st, body))
proxy_dir = A("GET", "/servers/proxy")["dir"]
proxy_token = json.load(open(os.path.join(proxy_dir, ".craftdeck", "service.json")))["token"]
st, body = api("POST", "/sdk/admin", {"op": "request", "method": "GET", "path": "/cloud"}, token=proxy_token, client="sdk")
check("the proxy token needs an actor (400)", st == 400, (st, body))
st, body = api("POST", "/sdk/admin", {"actor": {"kind": "console"}, "op": "request", "method": "PUT", "path": "/settings", "body": {}}, token=proxy_token, client="sdk")
check("the proxy token cannot reach routes outside the allowlist (403)", st == 403, (st, body))
st, body = api("POST", "/sdk/admin", {"actor": {"kind": "console"}, "op": "request", "method": "PUT", "path": "/cloud/tasks/Lobby", "body": {"jvmFlags": ["-Dx"]}}, token=proxy_token, client="sdk")
check("the proxy token cannot change other task fields (400)", st == 400, (st, body))

# ---------------------------------------------------------------- proxy console
info = A("GET", "/servers/proxy")
log = os.path.join(info["dir"], "logs", "latest.log")
size = os.path.getsize(log)
subprocess.run(["tmux", "send-keys", "-t", "=" + info["tmux"] + ":", "-l", "cloud task Lobby set max 3"], check=True)
subprocess.run(["tmux", "send-keys", "-t", "=" + info["tmux"] + ":", "Enter"], check=True)
got = wait(lambda: "Task Lobby changed" in open(log, errors="replace").read()[size:], 20)
check("proxy console: /cloud works (cloud task … set)", got and A("GET", "/cloud/tasks/Lobby")["maxServices"] == 3)
check("audit: console actor", any(r["actor"] == "console" and r["action"] == "ingame.command" for r in A("GET", "/audit", query={"limit": 50, "q": "console"})))

for c in clients.values():
    c.close()
print("RESULT:", "all OK" if ok_all else "FAILURES")
os._exit(0 if ok_all else 1)
