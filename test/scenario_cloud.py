#!/usr/bin/env python3
"""craftdeck cloud end-to-end test against a TEST node (never a production one):
join -> fallback service of the lobby group (dynamic), player tracking, sending a player to a group, a crashed
static service (restart policy, fallback of its players), /stop in a dynamic service (replaced by a fresh one from
the templates), autoscaling up and down.

Needs: a test node (craftdeck panel with its own CRAFTDECK_HOME), a test proxy with the craftdeck Velocity bridge
in offline mode on 127.0.0.1, a static task "Main" (group main) and a dynamic task "Lobby" (group lobby, fallback).
  CRAFTDECK_HOME=/path/to/test-home TEST_PORT=25599 python3 test/scenario_cloud.py"""
import json, os, signal, subprocess, sys, time, urllib.request
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from mctest import Client  # noqa: E402
sys.stdout.reconfigure(line_buffering=True)

HOME = os.environ["CRAFTDECK_HOME"]
CFG = json.load(open(os.path.join(HOME, "config.json")))
BASE = f"http://127.0.0.1:{CFG['panel']['port']}/api/v1"
TOKEN = open(os.path.join(HOME, "api-token")).read().strip()
PORT = int(os.environ.get("TEST_PORT", "25599"))
ok_all = True


def check(name, ok, info=""):
    global ok_all
    ok_all &= bool(ok)
    print(("OK   " if ok else "FAIL ") + name + (("  -> " + str(info)) if info else ""))
    return ok


def api(method, path, body=None):
    req = urllib.request.Request(BASE + path, method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={"authorization": "Bearer " + TOKEN, "content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read() or b"null")


def services():
    return {s["id"]: s for s in api("GET", "/cloud")["services"]}


def wait(pred, timeout=120, step=2):
    end = time.time() + timeout
    while time.time() < end:
        v = pred()
        if v:
            return v
        time.sleep(step)
    return None


def running(task):
    return [s for s in services().values() if s["task"] == task and s["state"] == "running"]


# --- setup: one lobby service running
lobbies = wait(lambda: running("Lobby"), 180)
check("a dynamic lobby service is running", lobbies, [s["id"] for s in lobbies or []])
check("the static main service is running", wait(lambda: running("Main"), 60))

c = Client("Tester1", port=PORT)
check("joined through the proxy", c.wait(lambda k, d: k == "joined", 15))
time.sleep(3)
net = api("GET", "/cloud/network")
me = next((p for p in net["players"] if p["name"] == "Tester1"), None)
check("player tracking: Tester1 is on a lobby service", me and me["service"].startswith("lobby-"), me)
first_lobby = me["service"] if me else None

# --- send to the group main
r = api("POST", f"/players/{me['uuid']}/send", {"target": "group:main"}) if me else {}
check("send to group:main accepted", r.get("ok"), r)
on_main = wait(lambda: next((p for p in api("GET", "/cloud/network")["players"] if p["name"] == "Tester1" and p["service"] == "main"), None), 30)
check("Tester1 is on main now", on_main, on_main)

# --- crash of the static main: player falls back to a lobby, main is restarted by its restart policy
main = services()["main"]
pid = main["pid"]
os.kill(pid, signal.SIGKILL)
back = wait(lambda: next((p for p in api("GET", "/cloud/network")["players"] if p["name"] == "Tester1" and p["service"].startswith("lobby-")), None), 30, 1)
check("main crashed: Tester1 is back on a lobby service (fallback)", back, back)
restarted = wait(lambda: (lambda s: s if s["state"] == "running" and s["pid"] != pid else None)(services()["main"]), 180, 3)
check("main restarted by the restart policy (on-crash)", restarted, restarted and restarted["pid"])

# --- autoscaling: 1 player per service, scale up at 50 %
api("PUT", "/cloud/tasks/Lobby", {"autoscale": {"enabled": True, "playersPerService": 1, "scaleUpAt": 0.5, "scaleDownAfterMinutes": 1}})
two = wait(lambda: (lambda r: r if len(r) >= 2 else None)(running("Lobby")), 240, 3)
check("autoscaling started a second lobby service", two, [s["id"] for s in two or []])

# --- /stop in a dynamic lobby: it is replaced by a fresh service (restart policy "always")
c.close()
time.sleep(2)
victim = sorted(running("Lobby"), key=lambda s: s["id"])[0]
# the tmux session name comes from the test node (it contains a hash of CRAFTDECK_HOME) – never build it here,
# "cd-<id>" may be a service of another node on the same machine
sess = api("GET", f"/servers/{victim['id']}")["tmux"]
assert victim["dir"].startswith(os.path.realpath(HOME)) or victim["dir"].startswith(HOME), "victim is not a service of the test node"
subprocess.run(["tmux", "send-keys", "-t", f"={sess}:", "-l", "stop"], check=True)
subprocess.run(["tmux", "send-keys", "-t", f"={sess}:", "Enter"], check=True)
# the replacement may get the same (lowest free) id – compare the folders, they have a random suffix
gone = wait(lambda: all(s["dir"] != victim["dir"] for s in services().values()), 90, 2)
check(f"/stop in {victim['id']}: the dynamic service is removed", gone)
check("its folder is deleted", wait(lambda: not os.path.exists(victim["dir"]), 30, 1), victim["dir"])
replaced = wait(lambda: (lambda r: r if len(r) >= 2 or any(s["dir"] != victim["dir"] for s in r) else None)(running("Lobby")), 240, 3)
check("a fresh lobby service replaces it (fresh folder from the templates)", replaced, [(s["id"], s["dir"][-6:]) for s in replaced or []])

# --- scale down: nobody online, extra services stop after 1 minute
down = wait(lambda: (lambda r: r if len(r) == 1 else None)(running("Lobby")), 240, 5)
check("autoscaling stopped the empty extra service (back to minServices 1)", down, [s["id"] for s in down or []])
api("PUT", "/cloud/tasks/Lobby", {"autoscale": {"enabled": False}})

print("RESULT:", "all OK" if ok_all else "FAILURES")
os._exit(0 if ok_all else 1)
