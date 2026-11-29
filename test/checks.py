#!/usr/bin/env python3
"""Security/status checks: MOTD ping on the proxy, online mode on the proxy, backends reject direct connections."""
import json
import sys as _sys
_sys.stdout.reconfigure(line_buffering=True)
import os
import socket
import struct
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from mctest import Client, Reader, varint, string, PROTOCOL  # noqa: E402


def status(host, port):
    s = socket.create_connection((host, port), timeout=5)
    def send(pid, payload):
        d = varint(pid) + payload
        s.sendall(varint(len(d)) + d)
    send(0, varint(PROTOCOL) + string(host) + struct.pack(">H", port) + varint(1))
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


def flat(c):
    if isinstance(c, str): return c
    if isinstance(c, list): return "".join(flat(x) for x in c)
    return c.get("text", "") + "".join(flat(x) for x in c.get("extra", []))


port = int(os.environ.get("PROXY_PORT", "25565"))
st = status("127.0.0.1", port)
print("MOTD Proxy :%d:" % port, repr(flat(st["description"])), "| Version:", st["version"], "| Players:", st["players"]["online"], "/", st["players"]["max"])

c = Client("CheckOnline", port=port)
r = c.wait(lambda k, d: k in ("disconnect", "login", "closed"), 8)
print("Proxy :%d login without a Mojang account ->" % port, r)
c.close()

# backends to probe: BACKEND_PORTS="25567,30000" (default: all running Paper services of the node, read from
# CRAFTDECK_HOME/config.json)
if os.environ.get("BACKEND_PORTS"):
    backends = [int(x) for x in os.environ["BACKEND_PORTS"].split(",") if x]
else:
    home = os.environ.get("CRAFTDECK_HOME", os.path.expanduser("~/.craftdeck"))
    cfg = json.load(open(os.path.join(home, "config.json")))
    backends = [s["port"] for s in cfg["servers"] if s["type"] == "paper"]
for bp in backends:
    c = Client("DirectTest", port=bp)
    r = c.wait(lambda k, d: k in ("disconnect", "login", "joined", "closed"), 8)
    print("Direct to backend :%d ->" % bp, r)
    c.close()
time.sleep(0.3)
os._exit(0)
