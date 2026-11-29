#!/usr/bin/env python3
"""v0.4 scenario on a TEST network (never production): join through the default proxy into the lobby, server list
variants + placeholders (built-in and from a plugin), tab list, maintenance with kick + bypass list, network
permissions (LuckPerms on every service, same result everywhere, a temporary test group that is removed again).

Needs: a test node set up by test/v04-test.sh (proxy in OFFLINE mode on TEST_PORT, lobby running, LuckPerms storage).
  CRAFTDECK_HOME=<test home> TEST_PORT=25590 python3 test/scenario_v04.py"""
import json, os, socket, struct, sys, time, urllib.parse, urllib.request
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from mctest import Client, Reader, varint, string, PROTOCOL  # noqa: E402
sys.stdout.reconfigure(line_buffering=True)

HOME = os.environ["CRAFTDECK_HOME"]
CFG = json.load(open(os.path.join(HOME, "config.json")))
BASE = f"http://127.0.0.1:{CFG['panel']['port']}/api/v1"
TOKEN = open(os.path.join(HOME, "api-token")).read().strip()
PORT = int(os.environ.get("TEST_PORT", "25590"))
ok_all = True


def check(name, ok, info=""):
    global ok_all
    ok_all &= bool(ok)
    print(("OK   " if ok else "FAIL ") + name + (("  -> " + str(info)[:300]) if info else ""))
    return ok


def api(method, path, body=None, query=None):
    url = BASE + path + ("?" + urllib.parse.urlencode(query) if query else "")
    req = urllib.request.Request(url, method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={"authorization": "Bearer " + TOKEN, "content-type": "application/json", "x-craftdeck-client": "cli"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read() or b"null")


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


def flat(c):
    if isinstance(c, str):
        return c
    if isinstance(c, list):
        return "".join(flat(x) for x in c)
    return c.get("text", "") + "".join(flat(x) for x in c.get("extra", []))


def ping():
    s = socket.create_connection(("127.0.0.1", PORT), timeout=5)
    def send(pid, payload):
        d = varint(pid) + payload
        s.sendall(varint(len(d)) + d)
    send(0, varint(PROTOCOL) + string("127.0.0.1") + struct.pack(">H", PORT) + varint(1))
    send(0, b"")
    buf = b""
    while True:
        chunk = s.recv(65536)
        if not chunk:
            break
        buf += chunk
        try:
            r = Reader(buf)
            n = r.varint()
            if len(buf) - r.p >= n:
                break
        except IndexError:
            pass
    s.close()
    r = Reader(buf)
    r.varint()
    r.varint()
    return json.loads(r.string())


def bridge_set(values):
    api("PUT", "/modules/bridge/settings", {"scope": "network", "scopeId": "", "values": values})
    time.sleep(2)


def where(name):
    p = next((p for p in api("GET", "/cloud/network")["players"] if p["name"] == name), None)
    return p["service"] if p else None


# ---------------------------------------------------------------- placeholders from a plugin
ph = wait(lambda: api("GET", "/proxy/placeholders")["network"].get("test_hello") and api("GET", "/proxy/placeholders"), 120, 3)
check("placeholder {test_hello} from the test plugin reaches the node", ph and ph["network"]["test_hello"] == "world", ph)

# ---------------------------------------------------------------- server list
bridge_set({"motd.enabled": True, "motd.mode": "rotate", "motd.rotate-seconds": 1, "motd.max-players": 77, "motd.version-text": "",
            "motd.variants": [{"line1": "<green>Test network</green>", "line2": "<gray>{online} online · hello {test_hello}</gray>"},
                              {"line1": "<red>never</red>", "line2": "x", "if": "!test_hello"}]})
p = wait(lambda: (lambda x: x if "hello world" in flat(x["description"]) else None)(ping()), 20)
check("MOTD variant with built-in and plugin placeholders", p, p and flat(p["description"]))
check("MOTD: a variant whose condition is false is never shown", p and all("never" not in flat(ping()["description"]) for _ in range(4)))
check("MOTD: max players override", p and p["players"]["max"] == 77, p and p["players"])

# ---------------------------------------------------------------- join + tab list
bridge_set({"tablist.enabled": True, "tablist.interval-ms": 500, "tablist.header": ["<gold>Header A {player}</gold>", "<gold>Header B {player}</gold>"],
            "tablist.footer": ["on {server} ({group}) · {online} online"]})
c = Client("Tester1", port=PORT)
check("Tester1 joined through the proxy", c.wait(lambda k, d: k == "joined", 20))
lobby = wait(lambda: (where("Tester1") or "").startswith("lobby-") and where("Tester1"), 20)
check("join -> lands on a lobby service", lobby, lobby)
frames = set()
end = time.time() + 6
while time.time() < end:
    c.wait(lambda k, d: k == "tablist", 2)
    if c.tablist:
        frames.add(c.tablist[0])
check("tab list header with {player}", any("Tester1" in f for f in frames), frames)
check("tab list animation (two header frames)", any("Header A" in f for f in frames) and any("Header B" in f for f in frames), frames)
check("tab list footer with {server} and {group}", c.tablist and lobby in c.tablist[1] and "(lobby)" in c.tablist[1], c.tablist)

# ---------------------------------------------------------------- permissions
st = wait(lambda: (lambda s: s if s.get("proxy") and all(x["luckperms"] for x in s["services"] if x["running"]) else None)(api("GET", "/permissions")), 60, 3)
check("permissions: LuckPerms runs on every service", st, st and [(x["service"], x["luckperms"]) for x in st["services"]])
check("permissions: server context = group of each service", st and all(x["contextOk"] for x in st["services"] if x["running"]), st and [(x["service"], x["context"], (x["luckperms"] or {}).get("server")) for x in st["services"]])
api("POST", "/permissions/apply", {"op": "group.create", "group": "v04test"})
api("POST", "/permissions/apply", {"op": "group.node.set", "group": "v04test", "node": "craftdeck.v04.test", "value": True})
api("POST", "/permissions/apply", {"op": "group.node.set", "group": "v04test", "node": "craftdeck.v04.lobbyonly", "value": True, "contexts": {"server": "lobby"}})
api("POST", "/permissions/apply", {"op": "user.group.add", "user": "Tester1", "group": "v04test"})
g = api("GET", "/permissions/groups/v04test")
check("permissions: group with nodes and a context", len([n for n in g["nodes"] if n["type"] == "permission"]) == 2, g["nodes"])
chk = wait(lambda: (lambda r: r if r and all(x.get("result") == "true" for x in r) else None)(api("GET", "/permissions/check", query={"user": "Tester1", "node": "craftdeck.v04.test"})), 30, 2)
check("permissions: same result on every service (proxy + Paper)", chk and len(chk) >= 2, chk)
ctx = api("GET", "/permissions/check", query={"user": "Tester1", "node": "craftdeck.v04.lobbyonly"})
check("permissions: server context – true on the lobby, not on the proxy", any(x["service"].startswith("lobby-") and x["result"] == "true" for x in ctx) and any(x["service"] == "proxy" and x["result"] != "true" for x in ctx), ctx)
who = api("GET", "/permissions/who", query={"node": "craftdeck.v04.test"})
check("permissions: who has what", any(h["type"] == "group" and h["name"] == "v04test" for h in who), who)
api("POST", "/permissions/apply", {"op": "user.group.remove", "user": "Tester1", "group": "v04test"})
api("POST", "/permissions/apply", {"op": "group.delete", "group": "v04test"})
gone = wait(lambda: (lambda r: r if r and all(x.get("result") != "true" for x in r) else None)(api("GET", "/permissions/check", query={"user": "Tester1", "node": "craftdeck.v04.test"})), 90, 3)
check("permissions: test group removed again – node gone everywhere", gone, gone)

# ---------------------------------------------------------------- maintenance
c.close()
time.sleep(1)
bridge_set({"maintenance.bypass-players": [], "maintenance.kick": "<red>Maintenance test</red>", "maintenance.version-text": "<red>Maintenance</red>"})
api("PUT", "/cloud/maintenance", {"enabled": True})
time.sleep(3)
p = ping()
check("maintenance: server list shows the maintenance text and version", p["version"]["protocol"] == -1 and "Maintenance" in p["version"]["name"], p["version"])
d = Client("Tester2", port=PORT)
denied = d.wait(lambda k, dd: k in ("disconnect", "login_disconnect", "closed"), 10)
check("maintenance: player without bypass is kicked", denied and "Maintenance test" in str(denied), denied)
bridge_set({"maintenance.bypass-players": ["Tester2"]})
time.sleep(4)  # Velocity's login rate limit (3 s per address)
d = Client("Tester2", port=PORT)
check("maintenance: player on the bypass list may join", d.wait(lambda k, dd: k == "joined", 20))
d.close()
api("PUT", "/cloud/maintenance", {"enabled": False})
bridge_set({"maintenance.bypass-players": None, "motd.enabled": None, "motd.variants": None, "motd.mode": None, "motd.rotate-seconds": None, "motd.max-players": None,
            "motd.version-text": None, "tablist.enabled": None, "tablist.interval-ms": None, "tablist.header": None, "tablist.footer": None, "maintenance.kick": None, "maintenance.version-text": None})
print("RESULT:", "all OK" if ok_all else "FAILURES")
os._exit(0 if ok_all else 1)
