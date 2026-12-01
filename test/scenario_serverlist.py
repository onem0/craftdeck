#!/usr/bin/env python3
"""
Server list of the proxy end to end: icons uploaded to the panel, texts and icons with conditions and priorities,
the modes of change, maintenance icon – checked with real status pings against a TEST proxy.

  CRAFTDECK_HOME=<test home> PROXY_PORT=25599 python3 test/scenario_serverlist.py

The proxy must run the bridge of this checkout and be bound to 127.0.0.1. The test changes the bridge settings
(server list) and the network maintenance of that test network and puts them back at the end.
"""
import base64
import hashlib
import json
import os
import random
import socket
import struct
import sys
import time
import urllib.error
import urllib.request
import zlib
from datetime import datetime, timedelta, timezone

sys.stdout.reconfigure(line_buffering=True)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from mctest import Reader, string, varint, PROTOCOL  # noqa: E402

HOME = os.environ.get("CRAFTDECK_HOME") or sys.exit("CRAFTDECK_HOME of a test network is needed")
PORT = int(os.environ.get("PROXY_PORT", "25599"))
CFG = json.load(open(os.path.join(HOME, "config.json")))
API = "http://127.0.0.1:%d/api/v1" % CFG["panel"]["port"]
TOKEN = open(os.path.join(HOME, "api-token")).read().strip()
bad = 0


def check(name, ok, got=None):
    global bad
    if not ok:
        bad += 1
    print(("OK   " if ok else "FAIL ") + name + ("" if ok else " -> %r" % (got,)))


def api(method, path, body=None, raw=None, query=""):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(API + path + query, data=data, method=method)
    req.add_header("authorization", "Bearer " + TOKEN)
    req.add_header("x-craftdeck-client", "cli")
    req.add_header("content-type", "application/octet-stream" if raw is not None else "application/json")
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"null")
        except ValueError:
            return e.code, None


def png(w, h, pixel, extra=b""):
    raw = b"".join(b"\x00" + b"".join(bytes(pixel(x, y)) for x in range(w)) for y in range(h))

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)) + extra
            + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


def status(host="127.0.0.1", protocol=PROTOCOL):
    s = socket.create_connection(("127.0.0.1", PORT), timeout=5)

    def send(pid, payload):
        d = varint(pid) + payload
        s.sendall(varint(len(d)) + d)
    send(0, varint(protocol) + string(host) + struct.pack(">H", PORT) + varint(1))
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
    if isinstance(c, str):
        return c
    if isinstance(c, list):
        return "".join(flat(x) for x in c)
    return c.get("text", "") + "".join(flat(x) for x in c.get("extra", []))


def line1(st):
    return flat(st["description"]).split("\n")[0]


def favicon(st):
    f = st.get("favicon") or ""
    return base64.b64decode(f.split(",", 1)[1]) if f.startswith("data:image/png;base64,") else None


def settings(values):
    code, r = api("PUT", "/modules/bridge/settings", {"scope": "network", "scopeId": "", "values": values})
    if code != 200:
        print("settings refused:", code, r)
        sys.exit(1)


def until(pred, timeout=8.0, **kw):
    end = time.time() + timeout
    st = None
    while time.time() < end:
        st = status(**kw)
        if pred(st):
            return st
        time.sleep(0.3)
    return st


# ---------------------------------------------------------------- icons in the panel
red = png(64, 64, lambda x, y: (220, 40, 40, 255))
blue = png(64, 64, lambda x, y: (40, 80, 220, 255 if (x + y) % 2 else 200))
for leftover in (red, blue):  # from an earlier run (unused icons stay a day)
    api("DELETE", "/proxy/icons/" + hashlib.sha256(leftover).hexdigest()[:32])
code, a = api("PUT", "/proxy/icons", raw=red, query="?name=red.png")
check("upload a 64x64 PNG", code == 200 and len(a["id"]) == 32 and a["name"] == "red" and not a["existed"], (code, a))
code, b = api("PUT", "/proxy/icons", raw=blue, query="?name=blue")
check("upload a second icon", code == 200 and b["id"] != a["id"], (code, b))
code, again = api("PUT", "/proxy/icons", raw=red, query="?name=other")
check("the same picture is stored once", code == 200 and again["id"] == a["id"] and again["existed"] and again["name"] == "red", again)
code, r = api("PUT", "/proxy/icons", raw=png(32, 32, lambda x, y: (0, 0, 0, 255)))
check("32x32 is refused", code == 400 and "64" in r["statusMessage"], (code, r))
code, r = api("PUT", "/proxy/icons", raw=b"GIF89a not a png")
check("no PNG is refused", code == 400, (code, r))
rnd = random.Random(7)
code, r = api("PUT", "/proxy/icons", raw=png(64, 64, lambda x, y: (rnd.randrange(256), rnd.randrange(256), rnd.randrange(256), 255),
                                              extra=struct.pack(">I", 9000) + b"tEXt" + b"x" * 9000 + b"\0\0\0\0"))
check("more than 20 KB is refused", code == 413, (code, r))
code, lst = api("GET", "/proxy/icons")
ids = {i["id"]: i for i in lst}
check("list has both, with data, unused", a["id"] in ids and b["id"] in ids and not ids[a["id"]]["used"] and base64.b64decode(ids[a["id"]]["data"]) == red, lst)
code, r = api("PUT", "/proxy/icons/" + b["id"], {"name": "Blue sky"})
check("rename", code == 200 and r["name"] == "Blue sky", (code, r))

# ---------------------------------------------------------------- texts and icons
now = datetime.now(timezone.utc)
other_day = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"][(now.weekday() + 3) % 7]
window_now = "%s-%s" % ((now - timedelta(minutes=5)).strftime("%H:%M"), (now + timedelta(minutes=5)).strftime("%H:%M"))
window_later = "%s-%s" % ((now + timedelta(hours=2)).strftime("%H:%M"), (now + timedelta(hours=3)).strftime("%H:%M"))
settings({
    "motd.enabled": True,
    "motd.timezone": "UTC",
    "motd.mode": "sequence",
    "motd.icon-mode": "sequence",
    "motd.variants": [
        {"line1": "Normal A", "line2": "<gray>{online} online"},
        {"line1": "Normal B", "line2": ""},
        {"line1": "Host text", "line2": "", "hosts": ["*.example.net"], "priority": 5, "icon": b["id"], "version": "<red>Host version", "hover": ["Hover {online}"]},
        {"line1": "Old client", "line2": "", "maxVersion": "1.20.4", "priority": 6},
        {"line1": "Switched off", "line2": "", "enabled": False, "priority": 99},
        {"line1": "Crowd", "line2": "", "minOnline": 5, "priority": 7},
        {"line1": "Later today", "line2": "", "time": window_later, "priority": 8},
        {"line1": "Other day", "line2": "", "days": [other_day], "priority": 9},
        {"line1": "Fallback", "line2": "", "priority": -1},
    ],
    "motd.icons": [{"icon": a["id"], "name": "red"}, {"icon": b["id"], "days": [other_day], "priority": 3}],
})
st = until(lambda s: favicon(s) is not None)
seen = {line1(status()) for _ in range(4)}
check("sequence: the two normal texts take turns (conditions and priorities hold the others back)", seen == {"Normal A", "Normal B"}, seen)
st = status()
check("the icon of the list is shown (fetched by the bridge)", favicon(st) == red, favicon(st) and favicon(st)[:16])
check("placeholders in texts are filled", "0 online" in flat(st["description"]) or line1(st) == "Normal B", flat(st["description"]))
cached = os.path.join(HOME, "services", "static", "proxy", "plugins", "craftdeck-bridge", "icons", a["id"] + ".png")
check("the bridge keeps the icon on disk", os.path.isfile(cached) and open(cached, "rb").read() == red, cached)

st = status(host="eu.example.net")
check("address condition, priority, own icon of the text", line1(st) == "Host text" and favicon(st) == blue, (line1(st), favicon(st) and favicon(st)[:8]))
check("own hover lines of the text", [p["name"] for p in st["players"].get("sample", [])] == ["Hover 0"], st["players"])
st = status(host="EU.Example.NET.")
check("address: case and trailing dot", line1(st) == "Host text", line1(st))
st = status(host="example.net")
check("*.example.net does not match example.net", line1(st) in ("Normal A", "Normal B"), line1(st))
st = status(protocol=765)  # 1.20.4
check("client version condition (1.20.4 <= 1.20.4)", line1(st) == "Old client", line1(st))
st = status(protocol=769)  # 1.21.4
check("newer client gets the normal texts", line1(st) in ("Normal A", "Normal B"), line1(st))

# a time window that holds now, a placeholder condition, the switched-off entry stays off
settings({"motd.variants": [
    {"line1": "Normal A", "line2": ""},
    {"line1": "Right now", "line2": "", "time": window_now, "priority": 2},
    {"line1": "Nobody here", "line2": "", "if": "online=0 && services>=0", "priority": 3},
    {"line1": "Switched off", "line2": "", "enabled": False, "priority": 99},
]})
st = until(lambda s: line1(s) == "Nobody here")
check("placeholder condition with && wins by priority", line1(st) == "Nobody here", line1(st))
settings({"motd.variants": [
    {"line1": "Normal A", "line2": ""},
    {"line1": "Right now", "line2": "", "time": window_now, "priority": 2},
    {"line1": "Not now", "line2": "", "time": window_later, "priority": 2},
]})
st = until(lambda s: line1(s) == "Right now")
check("time window of now (UTC) holds, a later one does not", {line1(status()) for _ in range(3)} == {"Right now"}, line1(st))
settings({"motd.timezone": "Etc/GMT-5"})  # 5 hours ahead: the window of now is past there
st = until(lambda s: line1(s) == "Normal A")
check("time zone setting moves the window", line1(st) == "Normal A", line1(st))
settings({"motd.timezone": "UTC", "motd.variants": [
    {"line1": "Christmas", "line2": "", "from": "12-24", "until": "12-26", "priority": 10},
    {"line1": "Today", "line2": "", "from": now.strftime("%m-%d"), "until": now.strftime("%m-%d")},
]})
st = until(lambda s: line1(s) in ("Christmas", "Today"))
want = "Christmas" if (now.month, now.day) in ((12, 24), (12, 25), (12, 26)) else "Today"
check("yearly date ranges", line1(st) == want, line1(st))

# icons: the conditions of the icon list
settings({"motd.variants": [{"line1": "Plain", "line2": ""}], "motd.icons": [{"icon": a["id"]}, {"icon": b["id"], "minOnline": 1, "priority": 5}]})
st = until(lambda s: line1(s) == "Plain")
check("icon with a condition that does not hold is skipped", {favicon(status()) for _ in range(3)} == {red}, None)
settings({"motd.icons": [{"icon": a["id"]}, {"icon": b["id"]}], "motd.icon-mode": "sequence"})
time.sleep(1)
seq = [favicon(status()) for _ in range(4)]
check("icons take turns (sequence)", set(seq) == {red, blue} and seq[0] != seq[1] and seq[0] == seq[2], [x and x[:4] for x in seq])
settings({"motd.icons": [{"icon": a["id"], "enabled": False}]})
st = until(lambda s: favicon(s) is None)
check("no icon holds: Velocity's (none here)", favicon(st) is None, favicon(st) and favicon(st)[:8])
settings({"motd.mode": "random", "motd.variants": [{"line1": "R1", "line2": ""}, {"line1": "R2", "line2": ""}]})
until(lambda s: line1(s) in ("R1", "R2"))
check("random mode shows the texts", {line1(status()) for _ in range(20)} == {"R1", "R2"}, None)

# ---------------------------------------------------------------- maintenance icon
settings({"maintenance.icon": b["id"], "motd.icons": [{"icon": a["id"]}]})
code, _ = api("PUT", "/cloud/maintenance", {"enabled": True})
st = until(lambda s: favicon(s) == blue)
check("maintenance: own icon and texts", favicon(st) == blue and "Maintenance" in flat(st["description"]), (flat(st["description"]), favicon(st) and favicon(st)[:8]))
settings({"maintenance.icon": None})
st = until(lambda s: favicon(s) == red)
check("maintenance without own icon: the usual icon", favicon(st) == red and "Maintenance" in flat(st["description"]), flat(st["description"]))
api("PUT", "/cloud/maintenance", {"enabled": False})
st = until(lambda s: "Maintenance" not in flat(s["description"]))
check("maintenance off again", "Maintenance" not in flat(st["description"]), flat(st["description"]))

# ---------------------------------------------------------------- deleting
code, lst = api("GET", "/proxy/icons")
check("used flag follows the stored settings", {i["id"]: i["used"] for i in lst}.get(a["id"]) is True and {i["id"]: i["used"] for i in lst}.get(b["id"]) is False, lst)
code, r = api("DELETE", "/proxy/icons/" + a["id"])
check("an icon in use cannot be deleted", code == 409, (code, r))
code, r = api("DELETE", "/proxy/icons/" + b["id"])
check("an unused icon can be deleted", code == 200, (code, r))
code, r = api("DELETE", "/proxy/icons/" + "0" * 32)
check("unknown icon: 404", code == 404, code)
code, r = api("DELETE", "/proxy/icons/..%2Fx")
check("bad id: 400", code == 400, code)

# back to the defaults
settings({k: None for k in ["motd.enabled", "motd.timezone", "motd.mode", "motd.icon-mode", "motd.variants", "motd.icons", "maintenance.icon"]})
st = until(lambda s: favicon(s) is None)
check("settings reset: Velocity's server list again", favicon(st) is None, flat(st["description"]))
time.sleep(1)
check("the bridge removed the icons it no longer needs", not os.path.exists(cached), cached)

print("\n%d FAILED" % bad if bad else "\nall passed")
os._exit(1 if bad else 0)
