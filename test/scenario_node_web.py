#!/usr/bin/env python3
"""Web pages of a service on a remote node (docs/web.md), end to end on ONE machine – nothing of a production network:
a private sshd plays the node (as in scenario_nodes.py), a test panel installs the agent over SSH, a small java process
(test/fixtures/WebEcho.java) plays a server of that node with a web page. Checked: the agent reports the page's port
(not the game port), the panel's web port reaches it through the SSH tunnel (HTTP and WebSocket), and the agent's
CONNECT only works with its token and only to ports of its services.

Needs: a built panel (cd panel && npx nuxt build), /usr/sbin/sshd, ssh, rsync, Java, systemd --user with linger.
  python3 test/scenario_node_web.py [--keep]"""
import base64, http.client, json, os, shutil, signal, socket, subprocess, sys, tempfile, time, urllib.request, urllib.error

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


BASE = tempfile.mkdtemp(prefix="cdw-", dir="/var/tmp")
HEAD, NODE, SSHD = f"{BASE}/head", f"{BASE}/node", f"{BASE}/sshd"
PANEL_PORT, SSH_PORT, AGENT, SDK, DB = free_port(), free_port(), free_port(), free_port(), free_port()
WEB_PORT = PANEL_PORT + 1
ECHO, GAME = free_port(), free_port()
NODE_ID = "w" + os.urandom(3).hex()
UNIT = f"craftdeck-node-{NODE_ID}.service"
SRV = f"{NODE}/services/static/nweb"  # the agent only takes servers inside its services folder
procs = []


def cleanup():
    for p in procs:
        try: p.terminate(); p.wait(10)
        except Exception: pass
    subprocess.run(["systemctl", "--user", "disable", "--now", UNIT], capture_output=True)
    unit = os.path.expanduser(f"~/.config/systemd/user/{UNIT}")
    if os.path.exists(unit): os.remove(unit)
    subprocess.run(["systemctl", "--user", "daemon-reload"], capture_output=True)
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


def node_link():
    return next(n for n in api("GET", "/cloud/nodes") if n["id"] == NODE_ID).get("link") or {}


def start_panel():
    p = subprocess.Popen(["node", f"{REPO}/panel/bin/server.mjs"], env={**os.environ, "CRAFTDECK_HOME": HEAD}, stdout=open(f"{BASE}/head.log", "a"), stderr=subprocess.STDOUT)
    procs.append(p)
    wait(lambda: api("GET", "/cloud"), 60, 1)
    return p


def web_get(path):
    c = http.client.HTTPConnection("127.0.0.1", WEB_PORT, timeout=15)
    c.request("GET", path)
    r = c.getresponse()
    body = r.read()
    c.close()
    try: j = json.loads(body)
    except Exception: j = None
    return r.status, j, body


def raw(port, data, until=b"\r\n\r\n", timeout=10):
    s = socket.create_connection(("127.0.0.1", port), timeout=timeout)
    s.sendall(data)
    buf = b""
    try:
        while until not in buf:
            d = s.recv(4096)
            if not d: break
            buf += d
    except socket.timeout:
        pass
    return s, buf


try:
    # ---- the "remote machine": a private sshd as this user
    os.makedirs(SSHD)
    subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", f"{SSHD}/host"], check=True)
    open(f"{SSHD}/authorized_keys", "w").close()
    os.chmod(f"{SSHD}/authorized_keys", 0o600)
    open(f"{SSHD}/config", "w").write(f"Port {SSH_PORT}\nListenAddress 127.0.0.1\nHostKey {SSHD}/host\nPidFile {SSHD}/pid\nAuthorizedKeysFile {SSHD}/authorized_keys\n"
                                      "PasswordAuthentication no\nKbdInteractiveAuthentication no\nUsePAM no\nStrictModes no\nAllowTcpForwarding yes\n")
    procs.append(subprocess.Popen(["/usr/sbin/sshd", "-D", "-f", f"{SSHD}/config", "-E", f"{SSHD}/log"]))

    # ---- the test panel (no password: the web pages need no login here)
    os.makedirs(HEAD)
    json.dump({"version": 1, "panel": {"port": PANEL_PORT, "bind": ["127.0.0.1"]}, "setup": {"done": True},
               "updates": {"channel": "off", "branch": "main", "intervalMinutes": 0, "autoInstall": False, "window": "04:00-05:00", "prerelease": False, "keep": 2},
               "cloud": {"nodes": [{"id": "local", "name": "test", "address": "127.0.0.1", "ramBudgetMb": 1024, "portRange": [31800, 31809], "rconPortRange": [31810, 31819],
                                    "maxServices": 2, "servicesDir": f"{HEAD}/services", "tmuxPrefix": f"cdh{NODE_ID}"}], "groups": [], "tasks": [], "maintenance": False},
               "servers": []}, open(f"{HEAD}/config.json", "w"))
    panel = start_panel()

    # ---- add and install the node
    n = api("POST", "/cloud/nodes", {"id": NODE_ID, "host": "127.0.0.1", "sshPort": SSH_PORT, "user": os.environ.get("USER", "neo"), "address": "127.0.0.1", "dir": NODE,
                                     "tmuxPrefix": f"cd{NODE_ID}", "portRange": [31820, 31829], "rconPortRange": [31830, 31839], "ramBudgetMb": 1024,
                                     "remote": {"agentPort": AGENT, "sdkPort": SDK, "dbPort": DB}})
    open(f"{SSHD}/authorized_keys", "a").write(n["publicKey"] + "\n")
    r = job(api("POST", f"/cloud/nodes/{NODE_ID}/install"))
    check("node installed over SSH", r["state"] == "done", r.get("error") or r["log"][-3:])
    check("node online", wait(lambda: node_link().get("status") == "online", 30), node_link())

    # ---- a server of the node with a web page (registered in the panel's config while the panel is stopped)
    panel.terminate(); panel.wait(20); procs.remove(panel)
    os.makedirs(SRV)
    shutil.copy(f"{REPO}/test/fixtures/WebEcho.java", SRV)
    open(f"{SRV}/server.properties", "w").write(f"server-port={GAME}\n")
    cfg = json.load(open(f"{HEAD}/config.json"))
    cfg["servers"].append({"id": "nweb", "name": "Node web", "type": "paper", "role": "server", "dir": SRV, "tmux": f"cd{NODE_ID}-nweb", "port": GAME, "node": NODE_ID})
    json.dump(cfg, open(f"{HEAD}/config.json", "w"), indent=2)
    procs.append(subprocess.Popen(["java", "-Xmx64m", "WebEcho.java", str(ECHO), str(GAME)], cwd=SRV, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
    start_panel()
    check("node online again", wait(lambda: node_link().get("status") == "online", 60), node_link())

    v = wait(lambda: (lambda x: x if x.get("ports") else None)(api("GET", "/servers/nweb/web")), 60, 2) or api("GET", "/servers/nweb/web")
    check("the agent reports the page port, not the game port", [p["port"] for p in v.get("ports", [])] == [ECHO] and v["ports"][0]["http"] is True, v)

    # ---- through the panel's web port and the SSH tunnel
    st, j, body = web_get(f"/nweb/{ECHO}/hello?x=1")
    check("page of the node service through the tunnel", st == 200 and j and j["path"] == "/hello?x=1" and j["port"] == ECHO, (st, body[:200]))
    st, j, body = web_get(f"/nweb/{GAME}/")
    check("game port of the node service not reachable", st == 502 and not j, st)
    st, j, body = web_get(f"/nweb/{SSH_PORT}/")
    check("other ports of the node not reachable", st == 502 and not j, st)
    s, buf = raw(WEB_PORT, f"GET /nweb/{ECHO}/live HTTP/1.1\r\nHost: 127.0.0.1:{WEB_PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n".encode())
    echo = b""
    if b" 101 " in buf.split(b"\r\n")[0]:
        s.sendall(b"ping-over-ssh")
        try:
            while b"ping-over-ssh" not in echo:
                d = s.recv(4096)
                if not d: break
                echo += d
        except socket.timeout: pass
    s.close()
    check("WebSocket through the tunnel", b"ping-over-ssh" in echo, buf[:80])

    # ---- the agent's CONNECT: token, and only ports of its services
    tok = open(f"{NODE}/agent-token").read().strip()
    s, buf = raw(AGENT, f"CONNECT 127.0.0.1:{ECHO} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n".encode())
    s.close()
    check("agent CONNECT without token refused", buf.startswith(b"HTTP/1.1 401"), buf[:40])
    s, buf = raw(AGENT, f"CONNECT 127.0.0.1:{SSH_PORT} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {tok}\r\n\r\n".encode())
    s.close()
    check("agent CONNECT to a port of no service refused", buf.startswith(b"HTTP/1.1 403"), buf[:40])
    s, buf = raw(AGENT, f"CONNECT 127.0.0.1:{GAME} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {tok}\r\n\r\n".encode())
    s.close()
    check("agent CONNECT to the game port refused", buf.startswith(b"HTTP/1.1 403"), buf[:40])
    s, buf = raw(AGENT, f"CONNECT 127.0.0.1:{ECHO} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {tok}\r\n\r\n".encode())
    ok = buf.startswith(b"HTTP/1.1 200")
    if ok:
        s.sendall(b"GET /direct HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
        data = b""
        try:
            while True:
                d = s.recv(4096)
                if not d: break
                data += d
        except socket.timeout: pass
        ok = b'"path":"/direct"' in data
    s.close()
    check("agent CONNECT with token to the page port", ok, buf[:60])

finally:
    cleanup()

print("ALL OK" if ok_all else "SOME CHECKS FAILED")
sys.exit(0 if ok_all else 1)
