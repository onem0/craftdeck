#!/usr/bin/env python3
"""Remote nodes end to end on ONE machine, without touching anything of a production network:
a private sshd (as this user, own port, own host key and authorized_keys) plays the remote machine, a test panel with
its own CRAFTDECK_HOME and port adds it as a node and installs the agent over SSH, then: a dynamic service on the node
(templates by rsync, jar downloaded by the agent, bridge connected through the tunnel), RCON/console/files/console
stream through the agent, what a node may reach on the panel (SDK only) and who may talk to the agent (token only),
a crash (restart policy replaces the service), the agent away (services keep running, the panel decides nothing,
same process afterwards), a restart of the panel, a stop with a deployment back into the panel's template, removal of
the node (agent unit gone). One small Paper service at a time (512 MB).

Needs: a built panel (cd panel && npx nuxt build), /usr/sbin/sshd, ssh, rsync, tmux, Java for Paper, systemd --user
with linger, network (the agent downloads Paper). Run from the repository:
  python3 test/scenario_nodes.py [--keep]"""
import json, os, shutil, signal, socket, subprocess, sys, tempfile, time, urllib.request, urllib.error

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KEEP = "--keep" in sys.argv
sys.stdout.reconfigure(line_buffering=True)
ok_all = True


def check(name, ok, info=""):
    global ok_all
    ok_all &= bool(ok)
    print(("OK   " if ok else "FAIL ") + name + (("  -> " + str(info)[:300]) if info else ""))
    return ok


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


BASE = tempfile.mkdtemp(prefix="cdn-", dir="/var/tmp")
HEAD, NODE, SSHD = f"{BASE}/head", f"{BASE}/node", f"{BASE}/sshd"
PANEL_PORT, SSH_PORT, AGENT, SDK, DB, FAKEDB = free_port(), free_port(), free_port(), free_port(), free_port(), free_port()
NODE_ID = "t" + os.urandom(3).hex()
UNIT = f"craftdeck-node-{NODE_ID}.service"
procs = []


def cleanup():
    for p in procs:
        try: p.terminate(); p.wait(10)
        except Exception: pass
    subprocess.run(["systemctl", "--user", "disable", "--now", UNIT], capture_output=True)
    unit = os.path.expanduser(f"~/.config/systemd/user/{UNIT}")
    if os.path.exists(unit): os.remove(unit)
    subprocess.run(["systemctl", "--user", "daemon-reload"], capture_output=True)
    # test servers (tmux sessions "cdtn<id>-…", java processes in the test folders)
    for line in subprocess.run(["tmux", "ls", "-F", "#{session_name}"], capture_output=True, text=True).stdout.split():
        if line.startswith(f"cd{NODE_ID}-") or line.startswith(f"cdh{NODE_ID}-"):
            subprocess.run(["tmux", "kill-session", "-t", f"={line}"], capture_output=True)
    for pid in os.listdir("/proc"):
        if pid.isdigit():
            try:
                if os.readlink(f"/proc/{pid}/cwd").startswith(BASE): os.kill(int(pid), signal.SIGKILL)
            except Exception: pass
    import hashlib
    run = os.path.join(os.environ.get("XDG_RUNTIME_DIR") or tempfile.gettempdir(), "craftdeck-" + hashlib.sha1(HEAD.encode()).hexdigest()[:8])
    shutil.rmtree(run, ignore_errors=True)
    if not KEEP: shutil.rmtree(BASE, ignore_errors=True)
    else: print(f"kept {BASE}")


def api(method, path, body=None, raw=False, token=None, url=None, timeout=60):
    tok = token if token is not None else open(f"{HEAD}/api-token").read().strip()
    req = urllib.request.Request((url or f"http://127.0.0.1:{PANEL_PORT}/api/v1") + path, method=method,
                                 data=None if body is None else json.dumps(body).encode(),
                                 headers={**({"authorization": "Bearer " + tok} if tok else {}), "content-type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = r.read()
            return (r.status, data) if raw else json.loads(data or b"null")
    except urllib.error.HTTPError as e:
        if raw: return e.code, e.read()
        raise RuntimeError(f"{method} {path}: {e.code} {e.read()[:300]!r}")


def job(j, timeout=600):
    end = time.time() + timeout
    while time.time() < end:
        s = api("GET", f"/jobs/{j['id']}")
        if s["state"] != "running": return s
        time.sleep(2)
    return {"state": "timeout", "log": [], "error": "timeout"}


def wait(pred, timeout=120, step=2):
    end = time.time() + timeout
    while time.time() < end:
        try:
            v = pred()
            if v: return v
        except Exception: pass
        time.sleep(step)
    return None


def services():
    return {s["id"]: s for s in api("GET", "/cloud")["services"]}


def node_link():
    return next(n for n in api("GET", "/cloud/nodes") if n["id"] == NODE_ID).get("link") or {}


def start_panel():
    p = subprocess.Popen(["node", f"{REPO}/panel/bin/server.mjs"], env={**os.environ, "CRAFTDECK_HOME": HEAD}, stdout=open(f"{BASE}/head.log", "a"), stderr=subprocess.STDOUT)
    procs.append(p)
    wait(lambda: api("GET", "/cloud"), 60, 1)
    return p


try:
    # ---- the "remote machine": a private sshd as this user
    os.makedirs(SSHD)
    subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", f"{SSHD}/host"], check=True)
    open(f"{SSHD}/authorized_keys", "w").close()
    os.chmod(f"{SSHD}/authorized_keys", 0o600)
    open(f"{SSHD}/config", "w").write(f"Port {SSH_PORT}\nListenAddress 127.0.0.1\nHostKey {SSHD}/host\nPidFile {SSHD}/pid\nAuthorizedKeysFile {SSHD}/authorized_keys\n"
                                      "PasswordAuthentication no\nKbdInteractiveAuthentication no\nUsePAM no\nStrictModes no\nAllowTcpForwarding yes\n")
    sshd = subprocess.Popen(["/usr/sbin/sshd", "-D", "-f", f"{SSHD}/config", "-E", f"{SSHD}/log"])
    procs.append(sshd)

    # ---- a stand-in for the LuckPerms database on the panel machine (answers every connection with a banner)
    import threading
    dbsock = socket.socket()
    dbsock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    dbsock.bind(("127.0.0.1", FAKEDB))
    dbsock.listen(8)
    def fake_db():
        while True:
            try:
                c, _ = dbsock.accept()
                c.sendall(b"FAKEDB\n")
                c.close()
            except OSError:
                return
    threading.Thread(target=fake_db, daemon=True).start()

    # ---- the test panel (network permissions on; the credentials file sets an address of its own, like the one of
    #      setup-luckperms-db.sh – on the node the tunnel address has to win)
    os.makedirs(f"{HEAD}/secrets")
    open(f"{HEAD}/secrets/luckperms.env", "w").write(f"LUCKPERMS_DATA_ADDRESS='127.0.0.1:{FAKEDB}'\nLUCKPERMS_DATA_PASSWORD='test'\n")
    os.chmod(f"{HEAD}/secrets/luckperms.env", 0o600)
    json.dump({"version": 1, "panel": {"port": PANEL_PORT, "bind": ["127.0.0.1"]}, "setup": {"done": True},
               "updates": {"channel": "off", "branch": "main", "intervalMinutes": 0, "autoInstall": False, "window": "04:00-05:00", "prerelease": False, "keep": 2},
               "cloud": {"nodes": [{"id": "local", "name": "test", "address": "127.0.0.1", "ramBudgetMb": 2048, "portRange": [31400, 31449], "rconPortRange": [31450, 31499],
                                    "maxServices": 4, "servicesDir": f"{HEAD}/services", "tmuxPrefix": f"cdh{NODE_ID}"}], "groups": [], "tasks": [], "maintenance": False},
               "servers": [],
               "permissions": {"enabled": True, "luckperms": {}, "messaging": "pluginmsg", "syncMinutes": 2,
                               "storage": {"type": "postgresql", "address": f"127.0.0.1:{FAKEDB}", "database": "luckperms", "username": "luckperms", "credentialsFile": "secrets/luckperms.env", "container": None}}},
              open(f"{HEAD}/config.json", "w"))
    start_panel()

    # ---- add and install the node
    # bindAddress "": the services listen on all interfaces, as on a VPS with a public address (RCON must stay off)
    n = api("POST", "/cloud/nodes", {"id": NODE_ID, "host": "127.0.0.1", "sshPort": SSH_PORT, "user": os.environ.get("USER", "neo"), "address": "127.0.0.1", "bindAddress": "", "dir": NODE,
                                     "tmuxPrefix": f"cd{NODE_ID}", "portRange": [31500, 31549], "rconPortRange": [31550, 31599], "ramBudgetMb": 2048,
                                     "remote": {"agentPort": AGENT, "sdkPort": SDK, "dbPort": DB}})
    check("node added, public key and authorized_keys line", n.get("publicKey", "").startswith("ssh-ed25519 ") and "authorized_keys" in n.get("authorize", ""))
    r = job(api("POST", f"/cloud/nodes/{NODE_ID}/install"))
    check("install without the key is refused by the node", r["state"] == "failed" and "refused" in (r.get("error") or ""), r.get("error"))
    open(f"{SSHD}/authorized_keys", "a").write(n["publicKey"] + "\n")
    r = job(api("POST", f"/cloud/nodes/{NODE_ID}/install"))
    check("install over SSH", r["state"] == "done", r.get("error") or r["log"][-3:])
    check("host key pinned", api("GET", f"/cloud/nodes/{NODE_ID}")["remote"].get("hostKey", "").startswith("SHA256:"))
    check("node online", wait(lambda: node_link().get("status") == "online", 30), node_link())
    check("agent unit active", subprocess.run(["systemctl", "--user", "is-active", UNIT], capture_output=True, text=True).stdout.strip() == "active")

    # ---- what may talk to whom
    st, _ = api("GET", "/agent/state", raw=True, token="", url=f"http://127.0.0.1:{AGENT}/api/v1")
    check("agent: no token → 401", st == 401, st)
    st, _ = api("GET", "/cloud", raw=True, token=open(f"{NODE}/agent-token").read().strip(), url=f"http://127.0.0.1:{AGENT}/api/v1")
    check("agent: panel routes do not exist there", st == 404, st)
    st, _ = api("GET", "/servers", raw=True, url=f"http://127.0.0.1:{SDK}/api/v1")
    check("from the node: panel API refused even with the API token", st == 403, st)

    # ---- a dynamic service on the node
    api("POST", "/cloud/groups", {"name": "games"})
    os.makedirs(f"{HEAD}/templates/games/base")
    open(f"{HEAD}/templates/games/base/readme.txt", "w").write("from the template\n")
    api("POST", "/cloud/tasks", {"name": "Game", "groups": ["games"], "type": "paper", "version": "26.3", "memory": "512M", "minServices": 0, "maxServices": 1,
                                 "node": NODE_ID, "templates": ["games/base"], "eula": True, "deployments": [{"template": "games/saved", "includes": ["readme.txt"]}],
                                 "properties": {"white-list": "true"},  # it listens on all interfaces of this machine for the test – nobody may join
                                 "restart": {"mode": "always", "delaySeconds": 1}})
    r = job(api("POST", "/cloud/tasks/Game/launch"))
    sid = (r.get("result") or {}).get("id")
    check("service prepared and started on the node", r["state"] == "done" and sid, r.get("error") or r["log"][-3:])
    s = services().get(sid, {})
    check("service runs in the node folder", s.get("state") == "running" and s.get("dir", "").startswith(NODE) and s.get("node") == NODE_ID, s)
    props = dict(l.split("=", 1) for l in open(f"{s['dir']}/server.properties").read().splitlines() if "=" in l and not l.startswith("#"))
    check("public bind: RCON off, server on all interfaces", props.get("enable-rcon") == "false" and props.get("server-ip") == "", (props.get("enable-rcon"), props.get("server-ip")))
    check("public bind: no RCON listener", "RCON running" not in open(f"{s['dir']}/logs/latest.log").read())
    out = api("POST", f"/servers/{sid}/command", {"command": "list"}).get("output") or ""
    check("command output through the agent (console + log)", "players online" in out, out)
    env = open(f"{s['dir']}/.craftdeck/env").read()
    addr = [l.split("=", 1)[1].strip("'") for l in env.splitlines() if l.startswith("LUCKPERMS_DATA_ADDRESS=")]
    check("LuckPerms: the tunnel address wins over the credentials file", addr and addr[-1] == f"127.0.0.1:{DB}", addr)
    with socket.create_connection(("127.0.0.1", DB), timeout=10) as c:
        banner = c.recv(16)
    check("LuckPerms database reached through the node's tunnel", banner == b"FAKEDB\n", banner)
    check("file of the template, read through the agent", api("GET", f"/servers/{sid}/file?path=readme.txt")["content"] == "from the template\n")
    api("PUT", f"/servers/{sid}/file", {"path": "readme.txt", "content": "changed on the node\n"})
    st, body = api("GET", f"/servers/{sid}/download?path=readme.txt", raw=True)
    check("download through the agent", st == 200 and b"changed on the node" in body, (st, body[:60]))
    req = urllib.request.Request(f"http://127.0.0.1:{PANEL_PORT}/api/v1/servers/{sid}/console/stream", headers={"authorization": "Bearer " + open(f"{HEAD}/api-token").read().strip()})
    with urllib.request.urlopen(req, timeout=20) as resp:
        first = resp.read(200)
    check("console stream through the agent", b"event: log" in first, first[:80])
    svc = json.load(open(next(os.path.join(dp, "service.json") for dp, _, fs in os.walk(s["dir"]) if "service.json" in fs and dp.endswith(".craftdeck"))))
    check("bridge uses the tunnel", svc["api"] == f"http://127.0.0.1:{SDK}", svc["api"])
    check("bridge connected to the panel", wait(lambda: "Connected to the craftdeck node" in open(f"{s['dir']}/logs/latest.log").read(), 60), "")
    st, _ = api("GET", "/servers", raw=True, token=svc["token"], url=f"http://127.0.0.1:{SDK}/api/v1")
    check("from the node: a service token only reaches the SDK", st == 403, st)

    # ---- crash → the restart policy replaces it
    pid = s["pid"]
    os.kill(pid, signal.SIGKILL)
    new = wait(lambda: next((x for x in services().values() if x["task"] == "Game" and x["state"] == "running" and x["pid"] != pid and not x["busy"]), None), 240, 3)
    wait(lambda: not any(j["state"] == "running" for j in api("GET", "/jobs")), 120, 2)
    check("crash on the node: replaced by a fresh service", new, [e["msg"] for e in api("GET", "/cloud")["events"][-3:]])
    sid, pid = new["id"], new["pid"]

    # ---- the agent away: nothing is decided, the service keeps running
    subprocess.run(["systemctl", "--user", "stop", UNIT], check=True)
    t0 = time.time()
    gone = wait(lambda: services()[sid]["state"] == "unreachable", 90, 3)
    check("agent away: service shown as unreachable", gone, {"state": services()[sid]["state"], "link": node_link(), "after_s": round(time.time() - t0)})
    try: os.kill(pid, 0); alive = True
    except OSError: alive = False
    check("agent away: the service process still runs", alive)
    subprocess.run(["systemctl", "--user", "start", UNIT], check=True)
    back = wait(lambda: services()[sid]["state"] == "running" and services()[sid]["pid"] == pid, 60, 3)
    check("agent back: same process, nothing restarted", back, services().get(sid))

    # ---- panel restart
    procs[-1].terminate(); procs[-1].wait(20); procs.pop()
    start_panel()
    check("panel restarted: node online again, same process", wait(lambda: services()[sid]["state"] == "running" and services()[sid]["pid"] == pid, 60, 2), services().get(sid))

    # ---- restart of a dynamic service while the task keeps one running: the manager must not start a second one
    #      with the same id while the replacement is being prepared
    api("PUT", "/cloud/tasks/Game", {"minServices": 1})
    r = job(api("POST", f"/cloud/services/{sid}/restart", {"warnSeconds": 0}))
    check("restart replaces the service", r["state"] == "done" and (r.get("result") or {}).get("replacedBy"), r.get("error"))
    time.sleep(15)
    mine = [x for x in api("GET", "/cloud")["services"] if x["task"] == "Game"]
    check("restart with minServices 1: one service, no id twice", len(mine) == 1 and mine[0]["state"] == "running", [(x["id"], x["state"], x["dir"]) for x in mine])
    api("PUT", "/cloud/tasks/Game", {"minServices": 0})
    sid = mine[0]["id"] if mine else sid
    s = services().get(sid, s)

    # ---- stop with a deployment
    api("PUT", f"/servers/{sid}/file", {"path": "readme.txt", "content": "deployed back\n"})
    r = job(api("POST", f"/cloud/services/{sid}/stop", {"warnSeconds": 0}))
    check("stop of the dynamic service", r["state"] == "done", r.get("error"))
    saved = f"{HEAD}/templates/games/saved/readme.txt"
    check("deployment back in the panel's template", os.path.exists(saved) and open(saved).read() == "deployed back\n")
    check("service folder deleted on the node", wait(lambda: not os.path.exists(s["dir"]) and sid not in services(), 30, 2))

    # ---- remove a service of the node from its server page (stop, then delete like the cloud does)
    r = job(api("POST", "/cloud/tasks/Game/launch"))
    sid2 = (r.get("result") or {}).get("id")
    d2 = services().get(sid2, {}).get("dir", "")
    r = job(api("DELETE", f"/servers/{sid2}", {"confirm": sid2}))
    check("remove a node service from its server page", r["state"] == "done" and sid2 not in services() and d2 and not os.path.exists(d2), r.get("error") or r["log"][-2:])

    # ---- remove the node
    api("DELETE", "/cloud/tasks/Game")
    r = api("DELETE", f"/cloud/nodes/{NODE_ID}", {"uninstall": True})
    r = job(r) if r.get("id") else r
    check("node removed, agent stopped", r.get("state", "done") == "done" and subprocess.run(["systemctl", "--user", "is-active", UNIT], capture_output=True, text=True).stdout.strip() != "active", r.get("error"))
finally:
    cleanup()

print("ALL OK" if ok_all else "SOME CHECKS FAILED")
sys.exit(0 if ok_all else 1)
