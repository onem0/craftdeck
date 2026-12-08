#!/usr/bin/env python3
"""End to end, against a TEST node – never a production one: a static Paper task that craftdeck created itself is
registered at the proxy by the bridge (velocity.toml stays as it is), players can be sent there, it is unregistered
when it stops and registered again when it starts.

Needs: a test node (craftdeck panel with its own CRAFTDECK_HOME), its proxy with the craftdeck Velocity bridge in
offline mode on 127.0.0.1, a dynamic fallback task "Lobby" and a static Paper task (default "smp", service "smp-1")
created by craftdeck (cloud task create smp type=paper … static=true, then cloud task launch smp).
  CRAFTDECK_HOME=/path/to/test-home TEST_PORT=25565 [STATIC_TASK=smp] python3 test/scenario_static_proxy.py"""
import json, os, re, sys, time, urllib.error, urllib.request
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from mctest import Client  # noqa: E402
sys.stdout.reconfigure(line_buffering=True)

HOME = os.environ["CRAFTDECK_HOME"]
CFG = json.load(open(os.path.join(HOME, "config.json")))
BASE = f"http://127.0.0.1:{CFG['panel']['port']}/api/v1"
TOKEN = open(os.path.join(HOME, "api-token")).read().strip()
PORT = int(os.environ.get("TEST_PORT", "25599"))
TASK = os.environ.get("STATIC_TASK", "smp")
ok_all = True


def check(name, ok, info=""):
    global ok_all
    ok_all &= bool(ok)
    print(("OK   " if ok else "FAIL ") + name + (("  -> " + str(info)) if info else ""))
    return ok


def api(method, path, body=None):
    """(status, json) – errors are answers here, not exceptions."""
    req = urllib.request.Request(BASE + path, method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={"authorization": "Bearer " + TOKEN, "content-type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"null")
        except ValueError:
            return e.code, None


def wait(fn, timeout, every=2):
    end = time.time() + timeout
    while time.time() < end:
        v = fn()
        if v:
            return v
        time.sleep(every)
    return None


def services():
    return {s["id"]: s for s in api("GET", "/cloud")[1]["services"]}


def player(name):
    return next((p for p in api("GET", "/cloud/network")[1]["players"] if p["name"] == name), None)


def job_done(j):
    jid = (j or {}).get("id") or (j or {}).get("job")
    return wait(lambda: (lambda s: s if s["state"] != "running" else None)(api("GET", f"/jobs/{jid}")[1]), 300, 2) if jid else None


proxy = next(s for s in CFG["servers"] if s["type"] == "velocity")
log_file = os.path.join(HOME, proxy["dir"]) if not os.path.isabs(proxy["dir"]) else proxy["dir"]
log_file = os.path.join(log_file, "logs", "latest.log")
toml_file = os.path.join(os.path.dirname(os.path.dirname(log_file)), "velocity.toml")
toml_before = open(toml_file).read()


def proxy_log():
    return open(log_file, errors="replace").read()


# --- the static service: created by craftdeck, static, Paper, behind the proxy
svc = wait(lambda: next((s for s in services().values() if s["task"] == TASK and s["state"] == "running"), None), 180)
check(f"static task {TASK} has a running service", svc, svc and svc["id"])
if not svc:
    sys.exit(1)
sid = svc["id"]
check(f"{sid} is static (not dynamic), Paper", not svc["dynamic"] and svc["type"] == "paper", svc)
servers_table = re.search(r"^\[servers\](.*?)^\[", toml_before, re.S | re.M)
check(f"velocity.toml does not list {sid}", servers_table and sid not in servers_table.group(1), servers_table and servers_table.group(1).strip())

# --- a) the bridge registers it
reg = wait(lambda: re.search(rf"Service {re.escape(sid)} registered \(127\.0\.0\.1:{svc['port']}, group ", proxy_log()), 30)
check(f"proxy log: Service {sid} registered (127.0.0.1:{svc['port']})", reg, reg and reg.group(0))

c = Client("Tester1", port=PORT)
check("joined through the proxy", c.wait(lambda k, d: k == "joined", 15))
me = wait(lambda: (lambda p: p if p and p["service"] else None)(player("Tester1")), 20, 1)
check("Tester1 landed on a lobby service", me and me["service"].startswith("lobby-"), me)

# --- b) players can be sent to the static service
st, r = api("POST", f"/players/{me['uuid']}/send", {"target": f"service:{sid}"})
check(f"send service:{sid}: 200", st == 200, (st, r))
on = wait(lambda: (lambda p: p if p and p["service"] == sid else None)(player("Tester1")), 20, 1)
check(f"Tester1 is on {sid} now", on, on)
st, r = api("POST", f"/players/{me['uuid']}/send", {"target": "group:lobby"})
check("send group:lobby: 200", st == 200, (st, r))
check("Tester1 is on a lobby again", wait(lambda: (lambda p: p if p and p["service"].startswith("lobby-") else None)(player("Tester1")), 20, 1))

# --- c) stopped: unregistered; started again: registered again
job_done(api("POST", f"/cloud/services/{sid}/stop", {"warnSeconds": 0})[1])
unreg = wait(lambda: re.search(rf"Service {re.escape(sid)} unregistered", proxy_log()), 30)
check(f"{sid} stopped: proxy log 'Service {sid} unregistered'", unreg)
n_before = len(re.findall(rf"Service {re.escape(sid)} registered", proxy_log()))
job_done(api("POST", f"/cloud/services/{sid}/start", {})[1])
again = wait(lambda: len(re.findall(rf"Service {re.escape(sid)} registered", proxy_log())) > n_before, 60)
check(f"{sid} started again: registered again", again)
st, r = api("POST", f"/players/{me['uuid']}/send", {"target": f"service:{sid}"})
check(f"send to {sid} after the restart: 200", st == 200, (st, r))
check(f"Tester1 is on {sid} again", wait(lambda: (lambda p: p if p and p["service"] == sid else None)(player("Tester1")), 20, 1))

c.close()
check("velocity.toml unchanged by the bridge", open(toml_file).read() == toml_before)
print("RESULT:", "all OK" if ok_all else "FAILURES")
sys.exit(0 if ok_all else 1)
