#!/usr/bin/env python3
"""Backups of a service on a remote node, end to end on ONE machine (nothing of a production network):
a private sshd plays the node (like scenario_nodes.py), a test panel installs the agent, a static Paper service runs
on the node. Then: a plan to an SFTP target (a fake server of "rclone serve sftp" – the node writes to it directly,
the agent gets the credentials only for the run) and to a local folder of the panel (the service is copied into a
mirror on the panel first); saving paused and resumed on the running server; no credentials left on the node;
restores from both (agent restore, and rsync back from the panel); the safety backup before a restore.
One small Paper service (512 MB).

Needs what scenario_nodes.py needs, plus rclone (RCLONE=<binary>, default: rclone on PATH) and network (the agent
downloads restic/rclone). Run from the repository:
  python3 test/scenario_node_backups.py [--keep]"""
import json, os, shutil, signal, socket, subprocess, sys, tempfile, time, urllib.request, urllib.error, hashlib

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KEEP = "--keep" in sys.argv
RCLONE = os.environ.get("RCLONE") or shutil.which("rclone")
sys.stdout.reconfigure(line_buffering=True)
ok_all = True


def check(name, ok, info=""):
    global ok_all
    ok_all &= bool(ok)
    print(("OK   " if ok else "FAIL ") + name + (("  -> " + str(info)[:400]) if info and not ok else ""))
    return ok


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


BASE = tempfile.mkdtemp(prefix="cdb-", dir="/var/tmp")
HEAD, NODE, SSHD = f"{BASE}/head", f"{BASE}/node", f"{BASE}/sshd"
PANEL_PORT, SSH_PORT, AGENT, SDK, DB, SFTP = free_port(), free_port(), free_port(), free_port(), free_port(), free_port()
NODE_ID = "b" + os.urandom(3).hex()
UNIT = f"craftdeck-node-{NODE_ID}.service"
PASS = "sftp-" + os.urandom(6).hex()
procs = []


def cleanup():
    for p in procs:
        try: p.terminate(); p.wait(10)
        except Exception: pass
    subprocess.run(["systemctl", "--user", "disable", "--now", UNIT], capture_output=True)
    unit = os.path.expanduser(f"~/.config/systemd/user/{UNIT}")
    if os.path.exists(unit): os.remove(unit)
    subprocess.run(["systemctl", "--user", "daemon-reload"], capture_output=True)
    for line in subprocess.run(["tmux", "ls", "-F", "#{session_name}"], capture_output=True, text=True).stdout.split():
        if line.startswith(f"cd{NODE_ID}-") or line.startswith(f"cdh{NODE_ID}-"):
            subprocess.run(["tmux", "kill-session", "-t", f"={line}"], capture_output=True)
    for pid in os.listdir("/proc"):
        if pid.isdigit():
            try:
                if os.readlink(f"/proc/{pid}/cwd").startswith(BASE): os.kill(int(pid), signal.SIGKILL)
            except Exception: pass
    run = os.path.join(os.environ.get("XDG_RUNTIME_DIR") or tempfile.gettempdir(), "craftdeck-" + hashlib.sha1(HEAD.encode()).hexdigest()[:8])
    shutil.rmtree(run, ignore_errors=True)
    if not KEEP: shutil.rmtree(BASE, ignore_errors=True)
    else: print(f"kept {BASE}")


def api(method, path, body=None, raw=False, timeout=120):
    tok = open(f"{HEAD}/api-token").read().strip()
    req = urllib.request.Request(f"http://127.0.0.1:{PANEL_PORT}/api/v1" + path, method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={"authorization": "Bearer " + tok, "content-type": "application/json", "x-craftdeck-client": "cli"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            data = r.read()
            return (r.status, data) if raw else json.loads(data or b"null")
    except urllib.error.HTTPError as e:
        if raw: return e.code, e.read()
        raise RuntimeError(f"{method} {path}: {e.code} {e.read()[:300]!r}")


def job(j, timeout=900):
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


try:
    if not RCLONE: raise SystemExit("rclone needed (RCLONE=<binary>)")
    # ---- the "remote machine" and the SFTP target
    os.makedirs(SSHD)
    subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", f"{SSHD}/host"], check=True)
    open(f"{SSHD}/authorized_keys", "w").close(); os.chmod(f"{SSHD}/authorized_keys", 0o600)
    open(f"{SSHD}/config", "w").write(f"Port {SSH_PORT}\nListenAddress 127.0.0.1\nHostKey {SSHD}/host\nPidFile {SSHD}/pid\nAuthorizedKeysFile {SSHD}/authorized_keys\n"
                                      "PasswordAuthentication no\nKbdInteractiveAuthentication no\nUsePAM no\nStrictModes no\nAllowTcpForwarding yes\n")
    procs.append(subprocess.Popen(["/usr/sbin/sshd", "-D", "-f", f"{SSHD}/config", "-E", f"{SSHD}/log"]))
    os.makedirs(f"{BASE}/sftp")
    procs.append(subprocess.Popen([RCLONE, "serve", "sftp", f"{BASE}/sftp", "--addr", f"127.0.0.1:{SFTP}", "--user", "bk", "--pass", PASS], env={**os.environ, "RCLONE_CONFIG": "/dev/null"}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))

    # ---- the test panel and the node
    os.makedirs(HEAD)
    json.dump({"version": 1, "panel": {"port": PANEL_PORT, "bind": ["127.0.0.1"]}, "setup": {"done": True},
               "updates": {"channel": "off", "branch": "main", "intervalMinutes": 0, "autoInstall": False, "window": "04:00-05:00", "prerelease": False, "keep": 2},
               "cloud": {"nodes": [{"id": "local", "name": "test", "address": "127.0.0.1", "ramBudgetMb": 1024, "portRange": [31600, 31619], "rconPortRange": [31620, 31639],
                                    "maxServices": 2, "servicesDir": f"{HEAD}/services", "tmuxPrefix": f"cdh{NODE_ID}"}], "groups": [], "tasks": [], "maintenance": False},
               "servers": []}, open(f"{HEAD}/config.json", "w"))
    p = subprocess.Popen(["node", f"{REPO}/panel/bin/server.mjs"], env={**os.environ, "CRAFTDECK_HOME": HEAD}, stdout=open(f"{BASE}/head.log", "a"), stderr=subprocess.STDOUT)
    procs.append(p)
    wait(lambda: api("GET", "/cloud"), 60, 1)
    n = api("POST", "/cloud/nodes", {"id": NODE_ID, "host": "127.0.0.1", "sshPort": SSH_PORT, "user": os.environ.get("USER", "neo"), "address": "127.0.0.1", "dir": NODE,
                                     "tmuxPrefix": f"cd{NODE_ID}", "portRange": [31700, 31719], "rconPortRange": [31720, 31739], "ramBudgetMb": 1024,
                                     "remote": {"agentPort": AGENT, "sdkPort": SDK, "dbPort": DB}})
    open(f"{SSHD}/authorized_keys", "a").write(n["publicKey"] + "\n")
    r = job(api("POST", f"/cloud/nodes/{NODE_ID}/install"))
    check("node installed", r["state"] == "done", r.get("error"))
    wait(lambda: next(x for x in api("GET", "/cloud/nodes") if x["id"] == NODE_ID)["link"]["status"] == "online", 30)

    # ---- a static Paper service on the node
    api("POST", "/cloud/groups", {"name": "games"})
    api("POST", "/cloud/tasks", {"name": "Survival", "groups": ["games"], "type": "paper", "version": "26.3", "memory": "512M", "static": True, "minServices": 0, "maxServices": 1,
                                 "node": NODE_ID, "eula": True, "restart": {"mode": "never"}})
    r = job(api("POST", "/cloud/tasks/Survival/launch"))
    sid = (r.get("result") or {}).get("id")
    check("static service started on the node", r["state"] == "done" and sid, r.get("error") or r["log"][-3:])
    s = services()[sid]
    check("its folder is on the node", s["dir"].startswith(NODE), s["dir"])
    check("world generated", wait(lambda: os.path.exists(f"{s['dir']}/world/level.dat"), 120, 2))
    api("PUT", f"/servers/{sid}/file", {"path": "notes.txt", "content": "original\n"})

    # ---- targets and a plan
    t1 = job(api("POST", "/backups/targets", {"id": "sftp", "name": "SFTP", "type": "sftp", "path": "bk", "options": {"host": "127.0.0.1", "port": str(SFTP), "user": "bk"}, "secrets": {"pass": PASS}}))
    check("SFTP target created", t1["state"] == "done", t1.get("error"))
    t2 = job(api("POST", "/backups/targets", {"id": "here", "name": "Panel disk", "type": "local", "path": f"{BASE}/local-target"}))
    check("local target created", t2["state"] == "done", t2.get("error"))
    api("POST", "/backups/plans", {"id": "nodeplan", "name": "Node plan", "sources": [f"server:{sid}"], "targets": ["sftp", "here"], "schedule": None, "retention": {"last": 5}})
    r = job(api("POST", "/backups/plans/nodeplan/run", {}), 1800)
    log = "\n".join(l["msg"] for l in r["log"])
    check("plan run on the node service", r["state"] == "done", r.get("error") or log[-800:])
    check("the node backed up directly to SFTP", f"node {NODE_ID} backs up" in log, log[-600:])
    check("… and the panel copied it for the local target", "copying" in log and os.path.exists(f"{HEAD}/backups/mirror/{NODE_ID}/{sid}/server.properties"))
    check("saving paused and resumed on the running server", "saved, saving paused while its files are read" in log and "saving on again" in log, log[-600:])
    left = [f for f in os.listdir(f"{NODE}/secrets") if f.startswith("backup-run-")] if os.path.exists(f"{NODE}/secrets") else []
    check("no credentials left on the node", not left, left)
    snaps = api("GET", f"/backups/snapshots?source=server:{sid}")
    check("a snapshot on both targets", {x["target"] for x in snaps} >= {"sftp", "here"}, snaps)
    check("the node's snapshots are in a repository of its own", all(x["repo"] == NODE_ID for x in snaps if x["target"] == "sftp") and os.path.isdir(f"{BASE}/sftp/bk/restic-node-{NODE_ID}"), [(x["target"], x["repo"]) for x in snaps])
    check("… with a key of its own (the node never gets the panel's key)", os.path.exists(f"{HEAD}/secrets/backup/sftp.node-{NODE_ID}.key") and open(f"{HEAD}/secrets/backup/sftp.node-{NODE_ID}.key").read() != open(f"{HEAD}/secrets/backup/sftp.key").read())
    kit = api("GET", "/backups/targets/sftp/kit")
    check("the recovery kit has the node's key too", NODE_ID in (kit.get("nodeKeys") or {}))

    # an archive written by the node: signed with the node's key, checked by the node on restore
    api("POST", "/backups/plans", {"id": "nodearc", "name": "Node archive", "sources": [f"server:{sid}"], "targets": ["sftp"], "mode": "archive", "include": ["notes.txt"], "schedule": None})
    r = job(api("POST", "/backups/plans/nodearc/run", {}), 1800)
    check("archive written by the node", r["state"] == "done", r.get("error"))
    arcs = [x for x in api("GET", f"/backups/snapshots?source=server:{sid}&target=sftp") if x["kind"] == "archive"]
    check("… and signed", arcs and os.path.exists(f"{BASE}/sftp/bk/archives/{arcs[0]['id']}.sig"), arcs)
    api("PUT", f"/servers/{sid}/file", {"path": "notes.txt", "content": "changed before the archive restore\n"})
    r = job(api("POST", "/backups/restore", {"target": "sftp", "snapshot": arcs[0]["id"], "warnSeconds": 0, "safety": False}), 1800)
    check("restore of the node's archive (signature checked on the node)", r["state"] == "done" and open(f"{s['dir']}/notes.txt").read() == "original\n" and any("signature of the archive checked" in l["msg"] for l in r["log"]), r.get("error") or [l["msg"] for l in r["log"]][-4:])
    check("… the server runs again", wait(lambda: services()[sid]["state"] == "running", 120, 3))

    # what the node wrote never goes into a server of the panel (restore "into" another server)
    os.makedirs(f"{BASE}/panelsrv")
    open(f"{BASE}/panelsrv/server.properties", "w").write("server-port=31690\n")
    open(f"{BASE}/panelsrv/notes.txt", "w").write("panel side\n")
    api("POST", "/servers/register", {"id": "panelsrv", "type": "paper", "dir": f"{BASE}/panelsrv", "port": 31690})
    for snap in [arcs[0], next(x for x in api("GET", f"/backups/snapshots?source=server:{sid}&target=sftp") if x["kind"] == "restic")]:
        r = job(api("POST", "/backups/restore", {"target": "sftp", "snapshot": snap["id"], "into": "server:panelsrv", "safety": False}))
        check(f"a {snap['kind']} backup the node wrote cannot be restored into a server of the panel", r["state"] == "failed" and "written by node" in (r.get("error") or "") and open(f"{BASE}/panelsrv/notes.txt").read() == "panel side\n", r.get("error"))
    api("DELETE", "/servers/panelsrv/registry")

    # ---- restores (server running: stopped, safety backup, restored, started)
    for tgt in ["sftp", "here"]:
        api("PUT", f"/servers/{sid}/file", {"path": "notes.txt", "content": f"changed before restore from {tgt}\n"})
        snap = next(x for x in api("GET", f"/backups/snapshots?source=server:{sid}&target={tgt}") if x["plan"] == "nodeplan")
        r = job(api("POST", "/backups/restore", {"target": tgt, "snapshot": snap["id"], "paths": ["notes.txt"], "warnSeconds": 0}), 1800)
        log = "\n".join(l["msg"] for l in r["log"])
        check(f"restore from {tgt}", r["state"] == "done", r.get("error") or log[-800:])
        check(f"… notes.txt is back ({tgt})", open(f"{s['dir']}/notes.txt").read() == "original\n")
        check(f"… {'the node restored directly' if tgt == 'sftp' else 'restored through the panel'}", (f"node {NODE_ID} restores" in log) if tgt == "sftp" else ("restored on node" in log), log[-500:])
        check(f"… a safety backup first ({tgt})", "safety backup of" in log)
        check(f"… the server runs again ({tgt})", wait(lambda: services()[sid]["state"] == "running", 120, 3))
    left = [f for f in os.listdir(f"{NODE}/secrets") if f.startswith("backup-run-")]
    check("still no credentials left on the node", not left, left)
    r = job(api("POST", f"/cloud/services/{sid}/stop", {"warnSeconds": 0}))
finally:
    cleanup()

print("ALL OK" if ok_all else "SOME CHECKS FAILED")
sys.exit(0 if ok_all else 1)
